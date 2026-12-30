import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { lunchLackingOnBoard, lunchTakenBy, lunchWorldOf, SCHOOL_WEEKDAYS, type LunchWarning } from '../calendar/lesson-judge';
import { toResult, type LessonRecord } from '../calendar/master-lessons.service';
import { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import { insertInPieces } from '../common/insert-pieces';
import { isWriteConflict, writeConflict } from '../common/utils/prisma-errors';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { calendarSweepWhere, regenerationSweepDay } from '../optimization/optimization-proxy.service';
import { lockYearForRegeneration, scheduleBusyUnnamed } from '../optimization/regeneration-lock';
import { requireDirectReachAnswered } from '../publication/direct-reach';
import type { PlacedPost } from '../optimization/placed-lessons';
import { enterGrundschemaWrite, isLockTimeout, publishModeOf, type PublishMode } from '../publication/publish-mode';
import { RealtimeService } from '../realtime/realtime.service';
import { roomRefusalsOf } from './placement-room-refusal';
import { planWriteIn, type NotWrittenRow, type WriteInPlan } from './placement-write-in';
import { tooCloseVerdict } from './placement-judge';
import { RequirementPlacementsService } from './requirement-placements.service';
import { ACADEMIC_YEAR_NOT_FOUND } from '../common/problems';
import { teacherHandoverRunning, yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';

/** What Skriv in förläggningarna says: what it wrote (or would), what it replaced, and what it left and why. */
export interface PlacementWriteInResult {
  academicYearId: string;
  /** true: nothing was written, this is what a write would do. */
  preview: boolean;
  /** Lessons made from förläggningar that hold and name a room. */
  lessonsWritten: number;
  /** Lessons an earlier run wrote from förläggningar that this write replaces. */
  lessonsReplaced: number;
  /** Dated lessons of the replaced ones taken off the published calendar (DIRECT mode, from today on); in a preview, the number a write would take now. */
  calendarLessonsRemoved: number;
  /** The posts that got a lesson. */
  postsWritten: number;
  /** Every förläggning left, with its reason: the week does not hold it, it leaves the room to the engine, or it is a block's. */
  notWritten: NotWrittenRow[];
  /** The version taken before anything was replaced, to put back; null for a preview and for a write that changed nothing. */
  safetyVersionId: string | null;
  /** The class-days that have no lunch break once the lessons are written and had one before (LUNCH_BREAK_TAKEN): absent when the write took none, and in a preview. */
  warnings?: LunchWarning[];
}

/** The lessons an earlier run wrote from förläggningar, read as a regeneration reads the ones it replaces. */
const EXISTING_SELECT = {
  id: true,
  academicYearId: true,
  subjectId: true,
  studentGroupId: true,
  teacherId: true,
  coTeacherId: true,
  roomId: true,
  dayOfWeek: true,
  startTime: true,
  endTime: true,
  isLocked: true,
  isParked: true,
  exemptFrom: true,
  recurrence: true,
  startDate: true,
  endDate: true,
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
} as const;

/** The scalar columns a created lesson comes back with (createManyAndReturn reads no relation). */
const CREATED_SELECT = {
  id: true,
  academicYearId: true,
  subjectId: true,
  studentGroupId: true,
  teacherId: true,
  coTeacherId: true,
  roomId: true,
  dayOfWeek: true,
  startTime: true,
  endTime: true,
  isLocked: true,
  isParked: true,
  recurrence: true,
  startDate: true,
  endDate: true,
} as const;

/**
 * SKRIV IN FÖRLÄGGNINGARNA (E4b, beslut 7): the year's förläggningar that hold and name a room are written to the grundschema as the lessons
 * Generera would write from them, and nothing is asked of the engine. A school that has placed lessons and cannot get Generera to finish
 * gets a week to work in; Generera then takes what is left (placement-write-in.ts says what is written, replaced and left, and why).
 *
 * THE ROWS ARE JUDGED AS GENERERA'S PRE-FLIGHT JUDGES THEM (RequirementPlacementsService.judgedYear, the week's own call), against the lessons
 * Generera keeps and each other, and the verdicts are read in the same transaction that writes. Generera refuses the whole run for a row the
 * week does not hold; the bridge writes the others and names that one.
 *
 * ONE REWRITE OF THE YEAR AT A TIME. It replaces lessons the way Generera does (the year's regeneration lock, exclusive and waited for at most
 * 5 s, then 409 SCHEDULE_BUSY), so it cannot land in the middle of a Generera's write or an apply, and a hand edit meeting it answers the same
 * 409. In DIRECT mode the dated lessons of the lessons it replaces are swept off the calendar from the school's today on, as a regeneration does
 * it; a publish writes the new ones. A restore point is taken first (a version, as a swap takes one).
 *
 * DIREKT ASKS FIRST (P5, beslut 8; granskaren g505, M-2). The dated lessons it takes off the calendar are published lessons that reach pupils and
 * guardians, so the write asks the question a hand edit asks (requireDirectReachAnswered) with the number it removed, after the sweep and inside the
 * transaction: 409 DIRECT_REACH_UNANSWERED, and nothing is written.
 *
 * WHAT IT WRITES IS THE RUN'S OWN: locked, `isGenerated` and `fromPlacement`, so the next Generera replaces it from the rows as they then stand
 * and a hand edit cannot move it (LESSON_IS_PLACED).
 */
@Injectable()
export class PlacementWriteInService {
  private readonly logger = new Logger(PlacementWriteInService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly placements: RequirementPlacementsService,
    private readonly versions: ScheduleVersionsService,
    private readonly realtime: RealtimeService,
  ) {}

  /** What a write would do now, written nowhere. A read every administrator may make. */
  async preview(academicYearId: string, user: AuthenticatedUser): Promise<PlacementWriteInResult> {
    return this.prisma.withRls(user, async (tx) => {
      const { plan } = await this.planOf(tx, user, academicYearId);
      const calendarLessonsRemoved = await this.wouldSweep(tx, requireSchoolId(user), academicYearId, plan.deleteIds);
      return this.resultOf(academicYearId, plan, { preview: true, calendarLessonsRemoved, safetyVersionId: null });
    });
  }

  /**
   * The dated lessons a write would take off the published calendar now: what its sweep deletes (calendarSweepWhere), counted and not deleted, so that the preview says it before anything is
   * written. None in a draft, which sweeps nothing, and none when nothing is replaced, and then nothing more is asked of the database.
   */
  private async wouldSweep(tx: PrismaClient, schoolId: string, academicYearId: string, ids: string[]): Promise<number> {
    if (ids.length === 0 || (await publishModeOf(tx, schoolId)) === 'DRAFT') return 0;
    return tx.calendarLesson.count({ where: calendarSweepWhere(schoolId, { kind: 'IDS', ids }, academicYearId, await regenerationSweepDay(tx, schoolId)) });
  }

  async write(academicYearId: string, user: AuthenticatedUser): Promise<PlacementWriteInResult> {
    let mode = 'DIRECT' as PublishMode;
    let result: PlacementWriteInResult;
    try {
      result = await this.prisma.withRls(user, async (tx) => {
        const schoolId = requireSchoolId(user);
        const year = await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { id: true } });
        if (!year) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
        mode = await enterGrundschemaWrite(tx, schoolId);
        await lockYearForRegeneration(tx, academicYearId);
        // It takes lessons away and writes them again: not between two steps of a handover.
        if (await yearHasRunningHandover(tx, academicYearId)) throw teacherHandoverRunning();
        const { plan, existing } = await this.planOf(tx, user, academicYearId);
        if (plan.creates.length === 0 && plan.deleteIds.length === 0) {
          return this.resultOf(academicYearId, plan, { preview: false, calendarLessonsRemoved: 0, safetyVersionId: null });
        }

        // No judge lays these lessons against a class's break (the rows were judged as förläggningar), so what the write takes of it is said by the lessons of the week after against those of the week before.
        const lunchWorld = await lunchWorldOf(tx, user, academicYearId, schoolId);
        const lackedBefore = lunchWorld === null ? [] : await lunchLackingOnBoard(tx, lunchWorld, SCHOOL_WEEKDAYS, true);

        // The restore point first, in this transaction: a refused write leaves no version of a change that never happened.
        const safety = await this.versions.snapshotInTransaction(tx, academicYearId, 'Före inskrivning av förläggningar', user);
        const sweepFrom = mode === 'DRAFT' ? null : await regenerationSweepDay(tx, schoolId);
        const { count: calendarLessonsRemoved } =
          sweepFrom === null || plan.deleteIds.length === 0
            ? { count: 0 }
            : await tx.calendarLesson.deleteMany({ where: calendarSweepWhere(schoolId, { kind: 'IDS', ids: plan.deleteIds }, academicYearId, sweepFrom) });
        // Direkt: the dated lessons taken off the published calendar are families' own (P5, beslut 8). The first write that reaches them in a published
        // period is asked of the school, once; the throw rolls the whole write back (the restore point included), so nothing has changed and nothing is lost.
        await requireDirectReachAnswered(tx, { academicYearId, mode, reached: calendarLessonsRemoved });
        if (plan.deleteIds.length > 0) {
          const { count } = await tx.masterLesson.deleteMany({ where: { academicYearId, fromPlacement: true, id: { in: plan.deleteIds } } });
          // The year's regeneration lock is held, so these rows are as they were read; one gone is a draft that moved.
          if (count !== plan.deleteIds.length) throw writeConflict();
        }
        // Written in pieces (common/insert-pieces.ts), the lessons as Generera's are: a whole school's förläggningar in one statement would hold the loop as its week did.
        const created = (await insertInPieces(plan.creates, (data) => tx.masterLesson.createManyAndReturn({ data, select: CREATED_SELECT }))).flat();

        const replaced = existing.filter((lesson) => plan.deleteIds.includes(lesson.id));
        await insertInPieces(
          [
            ...replaced.map((lesson) => ({
              schoolId,
              academicYearId,
              masterLessonId: lesson.id,
              actorId: user.userId ?? null,
              action: 'DELETE' as const,
              before: toResult(lesson as LessonRecord) as unknown as Prisma.InputJsonValue,
            })),
            ...created.map((lesson) => ({
              schoolId,
              academicYearId,
              masterLessonId: lesson.id,
              actorId: user.userId ?? null,
              action: 'CREATE' as const,
              after: toResult({ ...lesson, extraGroups: [], participants: [] } as LessonRecord) as unknown as Prisma.InputJsonValue,
            })),
          ],
          (data) => tx.scheduleChangeLog.createMany({ data }),
        );
        this.logger.log(
          `Förläggningar written to the grundschema [year=${academicYearId}, written=${created.length}, replaced=${plan.deleteIds.length}, notWritten=${plan.notWritten.length}, version=${safety.id}]`,
        );
        const warnings = lunchWorld === null ? [] : lunchTakenBy(lackedBefore, await lunchLackingOnBoard(tx, lunchWorld, SCHOOL_WEEKDAYS, true));
        return { ...this.resultOf(academicYearId, plan, { preview: false, calendarLessonsRemoved, safetyVersionId: safety.id }), ...(warnings.length > 0 ? { warnings } : {}) };
      });
    } catch (error) {
      if (isWriteConflict(error)) throw writeConflict();
      // The year's lock's 5 s hold to the COMMIT too, where the rule against a double booking takes the year's lesson lock (ML409): a wait past them ends the transaction with a 55P03 from the
      // commit, which no catch inside the body sees. 409 SCHEDULE_BUSY with nothing written, as a restore answers it (g675 I-3).
      if (isLockTimeout(error)) throw scheduleBusyUnnamed();
      throw error;
    }
    // After the commit, so a page that reads on hearing of it finds the lessons as they now are.
    if (result.lessonsWritten > 0 || result.lessonsReplaced > 0) {
      const schoolId = requireSchoolId(user);
      if (mode === 'DRAFT') this.realtime.notifyMasterTimetableChanged(schoolId, { draft: true });
      else this.realtime.notifyMasterTimetableChanged(schoolId);
    }
    return result;
  }

  /** The year's rows judged now, and what writing them would do. */
  private async planOf(tx: PrismaClient, user: AuthenticatedUser, academicYearId: string) {
    const judged = await this.placements.judgedYear(tx, user, academicYearId);
    // Skriv in writes lessons onto the grid, so it holds the ramtid's minutes as a save does: a row that stands too close is not written, and is named with CHANGEOVER (a lesson it was written
    // as before is left where it is, as for any row left out).
    const near = new Map(judged.tooClose.map((found) => [found.index, tooCloseVerdict(found)] as const));
    const verdicts = judged.verdicts.map((verdict) => near.get(verdict.index) ?? verdict);
    const existing = await tx.masterLesson.findMany({ where: { academicYearId, fromPlacement: true }, select: EXISTING_SELECT, orderBy: { id: 'asc' } });
    const posts = new Map<string, PlacedPost>(judged.posts.map((post) => [post.id, post]));
    // The rows the week holds and that name a room are asked whether the generator would put the lesson in it, as a lay is (BOARD_ROOM_NOT_ALLOWED).
    const holding = judged.rows.flatMap((row, index) => {
      const post = posts.get(row.requirementId);
      return verdicts[index]?.ok !== false && row.roomId !== null && post && judged.basis ? [{ id: row.id, roomId: row.roomId, studentGroupId: post.studentGroupId, subjectId: post.subjectId }] : [];
    });
    const roomRefusals = judged.basis ? await roomRefusalsOf(tx, { id: academicYearId, schoolId: requireSchoolId(user), gradeNumbering: judged.year.gradeNumbering }, judged.basis, holding) : new Map();
    const plan = planWriteIn({
      schoolId: requireSchoolId(user),
      academicYearId,
      rows: judged.rows,
      verdicts,
      posts,
      blockRows: judged.ofBlocks.flatMap((entry) => entry.block.rows.map((row) => ({ id: row.id, blockId: entry.block.id }))),
      existing,
      history: judged.history,
      roomRefusals,
    });
    return { plan, existing };
  }

  private resultOf(
    academicYearId: string,
    plan: WriteInPlan,
    facts: { preview: boolean; calendarLessonsRemoved: number; safetyVersionId: string | null },
  ): PlacementWriteInResult {
    return {
      academicYearId,
      preview: facts.preview,
      lessonsWritten: plan.creates.length,
      lessonsReplaced: plan.deleteIds.length,
      calendarLessonsRemoved: facts.calendarLessonsRemoved,
      postsWritten: plan.postsWritten,
      notWritten: plan.notWritten,
      safetyVersionId: facts.safetyVersionId,
    };
  }
}
