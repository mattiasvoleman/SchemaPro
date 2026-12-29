import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { grundschemaState } from '../calendar/grundschema-state';
import { MasterLessonsService } from '../calendar/master-lessons.service';
import { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import { requireSchoolId } from '../common/utils/request-context';
import { isWriteConflict, writeConflict } from '../common/utils/prisma-errors';
import { PrismaService } from '../database/prisma.service';
import { abandonedAt } from '../optimization/generate-runs';
import { lockYearForRegeneration, scheduleBusyUnnamed } from '../optimization/regeneration-lock';
import { enterGrundschemaWrite, isLockTimeout } from '../publication/publish-mode';
import { stale } from './board-fill.service';
import { answeringTogether, releaseKeptReason, type ReleaseKeptReason } from './fill-release-kept';
import type { FillReleaseDto } from './dto/fill-release.dto';
import { ACADEMIC_YEAR_NOT_FOUND, REQUEST_NOT_VALID } from '../common/problems';

/*
 * LÅS UPP OMGÅNGEN (E13, a): the lessons a Ta in laid, handed to the engine.
 *
 * A lesson the fill lays is the school's: locked, and by hand (isGenerated false). Generera keeps every such lesson as a FIXED lesson (preserved-lessons.ts), and the
 * measurement (DEPLOYMENT §35.11 (b)) is that nothing the fill laid can be held: the engine is INFEASIBLE or runs out of its time with any part of it fixed. What the engine
 * can use is the same lessons as a START (start-schedule.ts: "Årets grundschema som det är"), which it keeps where they are until the week shows that they cannot stand
 * there; and a start is only ever what the machine itself laid and nobody has locked. A lock cleared by hand leaves a lesson the school's (isGenerated false is not changed
 * by anything the school can do), so the lessons of an omgång have to be HANDED OVER: unlocked, and the machine's.
 *
 * What this does is that and nothing else: isLocked false and isGenerated true on the lessons named, in one transaction under the year's lock and after a version, with a line
 * in the change log for each and one telling of the staff room. Nothing moves, so no rule is asked: no judge, no published row, no family told. It is not an edit of the
 * lesson, and no lesson stands anywhere else afterwards. What it gives away is what Generera may do with them: a run that begins from the start of the week replaces them.
 *
 * WHAT IS NOT HANDED OVER, and said by name: a lesson on the tray (it occupies nothing), one written from a förläggning (its post keeps it), one with an exemption (it stands
 * against a rule on purpose), one with another class or named pupils (preserved-lessons.ts keeps those whatever their flags say, so the flags would change and nothing else),
 * and one of several that run their post's weeks between them, a cut lesson's parts above all (let one go and Generera lays the post's lesson again beside the rest).
 * A lesson that is already the machine's and unlocked is counted and left as it is.
 */

/** The code of a hand-over while a Generera of the year goes: its answer is for the grundschema it read, and a hand-over would change which of its lessons it replaces. */
export const BOARD_RELEASE_GENERATE_RUNNING = 'BOARD_RELEASE_GENERATE_RUNNING';

export type { ReleaseKeptReason };

/** What a hand-over did with the lessons it was given. */
export type FillHandOver = Pick<FillReleaseResult, 'released' | 'already' | 'kept'>;

export interface FillReleaseResult {
  academicYearId: string;
  /** The version saved before the write, or null when nothing was handed over (no version is made for a write that changes nothing). */
  versionId: string | null;
  /** The lessons handed over now. */
  released: number;
  /** The lessons that were the machine's and unlocked already. */
  already: number;
  /** The lessons left as they were, each with why. */
  kept: Array<{ lessonId: string; reason: ReleaseKeptReason }>;
  /** What this left the year as: the Ångra restores the version before it only while the year still holds this (grundschema-state.ts). */
  after: string;
}

@Injectable()
export class FillReleaseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly masters: MasterLessonsService,
    private readonly versions: ScheduleVersionsService,
  ) {}

  async release(dto: FillReleaseDto, user: AuthenticatedUser): Promise<FillReleaseResult> {
    if (new Set(dto.lessonIds).size !== dto.lessonIds.length) throw new BadRequestException({ message: 'lessonIds: a lesson is named twice.', code: REQUEST_NOT_VALID, params: { reason: 'NAMED_TWICE' } });
    try {
      return await this.releaseIn(dto, user);
    } catch (error) {
      if (isWriteConflict(error)) throw writeConflict();
      // A lesson a writer holds past the year's lock's 5 s (which are the transaction's): 409 SCHEDULE_BUSY with nothing written, not a 500. The COMMIT asks the rule against a double booking
      // nothing here, since no column it reads is changed.
      if (isLockTimeout(error)) throw scheduleBusyUnnamed();
      throw error;
    }
  }

  private releaseIn(dto: FillReleaseDto, user: AuthenticatedUser): Promise<FillReleaseResult> {
    return this.prisma.withRls(user, async (tx) => {
      const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
      // The year is the school's before its lock is taken, as Ta in's is (a year that is nobody's here would queue the school that owns it behind a stranger).
      if (!(await tx.academicYear.findUnique({ where: { id: dto.academicYearId }, select: { id: true } }))) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
      await lockYearForRegeneration(tx, dto.academicYearId);
      const runs = await tx.optimizationJob.findMany({ where: { academicYearId: dto.academicYearId, status: { in: ['PENDING', 'RUNNING'] } }, select: { status: true, leaseUntil: true, createdAt: true } });
      if (runs.some((run) => abandonedAt(run, new Date()) === null)) {
        throw new ConflictException({ message: 'Generera pågår för läsåret. Lås upp när körningen är klar: annars ändras vilka lektioner den ersätter.', code: BOARD_RELEASE_GENERATE_RUNNING });
      }

      // Before the first write, in THIS transaction: a refused write leaves no version describing a change that never happened.
      let versionId: string | null = null;
      const handed = await this.handOver(tx, dto.academicYearId, dto.lessonIds, user, mode, async () => {
        versionId = (await this.versions.snapshotInTransaction(tx, dto.academicYearId, dto.versionName?.trim() || 'Före överlämning till motorn', user)).id;
      });
      return { academicYearId: dto.academicYearId, versionId, ...handed, after: await grundschemaState(tx, dto.academicYearId) };
    });
  }

  /**
   * The hand-over inside a write of a run (F1, `RunWrite.record`): the same lessons, the same rule of which are kept and the same lines in the change log as the button's, with no version of its
   * own. The caller's transaction has written them: it has entered the grundschema write and holds the year's lock (Ta in exclusively, Gör plats and Lägg shared), so nothing is locked or asked here.
   */
  async handOverIn(tx: PrismaClient, academicYearId: string, lessonIds: readonly string[], user: AuthenticatedUser): Promise<FillHandOver> {
    // The mode the change is announced in; the write's lock is the transaction's already.
    const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
    return this.handOver(tx, academicYearId, lessonIds, user, mode);
  }

  private async handOver(
    tx: PrismaClient,
    academicYearId: string,
    lessonIds: readonly string[],
    user: AuthenticatedUser,
    mode: 'DIRECT' | 'DRAFT',
    beforeWrite?: () => Promise<void>,
  ): Promise<FillHandOver> {
    const rows = await tx.masterLesson.findMany({
      where: { id: { in: [...lessonIds] }, academicYearId },
      select: {
        id: true,
        isLocked: true,
        isGenerated: true,
        isParked: true,
        fromPlacement: true,
        exemptFrom: true,
        extraGroups: { select: { studentGroupId: true }, take: 1 },
        participants: { select: { studentId: true }, take: 1 },
        studentGroupId: true,
        subjectId: true,
      },
    });
    // A lesson that is gone (a hand edit removed it, a Generera replaced it) is not the omgång the dialog was shown: nothing is written.
    if (rows.length !== lessonIds.length) throw stale();

    const together = await this.togetherAmong(tx, academicYearId, rows);
    const kept: FillReleaseResult['kept'] = [];
    const handedOver: typeof rows = [];
    let already = 0;
    for (const row of rows) {
      // The rule is `releaseKeptReason`'s, which Gör plats reads too when it says which locked lessons the button hands over (E20).
      const reason = releaseKeptReason({ ...row, answersWithOthers: together.has(row.id) });
      if (reason !== null) kept.push({ lessonId: row.id, reason });
      else if (!row.isLocked && row.isGenerated) already += 1;
      else handedOver.push(row);
    }
    if (handedOver.length === 0) return { released: 0, already, kept };

    await beforeWrite?.();
    await tx.masterLesson.updateMany({ where: { id: { in: handedOver.map((row) => row.id) }, academicYearId }, data: { isLocked: false, isGenerated: true } });
    await this.masters.handedOverIn(tx, requireSchoolId(user), academicYearId, handedOver, user, mode);
    return { released: handedOver.length, already, kept };
  }

  /** Which lessons of the named lessons' posts answer them only together (answeringTogether), from every lesson of those posts on the board and not from the named ones. */
  private async togetherAmong(tx: PrismaClient, academicYearId: string, named: ReadonlyArray<{ studentGroupId: string; subjectId: string }>): Promise<Set<string>> {
    const classes = [...new Set(named.map((row) => row.studentGroupId))];
    const where = { academicYearId, studentGroupId: { in: classes }, subjectId: { in: [...new Set(named.map((row) => row.subjectId))] } };
    // A post is answered by its class's own lessons and by those it is samläst in (lesson-posts.ts).
    const lessons = await tx.masterLesson.findMany({
      where: { academicYearId, subjectId: where.subjectId, isParked: false, OR: [{ studentGroupId: where.studentGroupId }, { extraGroups: { some: { studentGroupId: where.studentGroupId } } }] },
      select: {
        id: true,
        studentGroupId: true,
        subjectId: true,
        teacherId: true,
        startTime: true,
        endTime: true,
        recurrence: true,
        startDate: true,
        endDate: true,
        isLocked: true,
        isGenerated: true,
        fromPlacement: true,
        extraGroups: { select: { studentGroupId: true } },
        participants: { select: { studentId: true }, take: 1 },
      },
    });
    const posts = await tx.teachingRequirement.findMany({ where, select: { studentGroupId: true, subjectId: true, recurrence: true, startDate: true, endDate: true } });
    return answeringTogether(lessons, posts);
  }
}
