import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma, type PrismaClient, type PupilChangeKind } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { parseUtcDate, toDateString } from '../calendar/publish-days';
import { bulkTransaction, notFound as rowNotFound, runBulk, uniqueIds, type BulkRefusal, type BulkResult } from '../common/bulk';
import { holdTheSchoolsPeople, lockGroups } from '../common/lock-order';
import { rethrowPrismaError } from '../common/utils/prisma-errors';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { todayInZone } from '../common/utils/time';
import { schoolTimezone } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { tellNewMentors } from '../family/leave-notices';
import { NotificationsService } from '../notifications/notifications.service';
import { applyPupilChange, type PupilRow } from './apply';
import type { BulkPlanMoveDto, PlanPupilChangeDto } from './dto/pupil-change.dto';
import {
  PUPIL_CHANGE_ALREADY_IN_CLASS,
  PUPIL_CHANGE_CLASS_NOT_THIS_YEAR,
  PUPIL_CHANGE_DATE_OUTSIDE,
  PUPIL_CHANGE_START_DATE_OUTSIDE,
  PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS,
  PUPIL_CHANGE_MESSAGES,
  PUPIL_CHANGE_NEEDS_A_CLASS_NOW,
  PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL,
  PUPIL_CHANGE_NO_ACTIVE_YEAR,
  PUPIL_CHANGE_NOT_FOUND,
  PUPIL_CHANGE_START_HAS_A_CLASS,
  PUPIL_CHANGE_START_IN_TEACHING_GROUPS,
} from './pupil-changes';

export interface PupilChangeView {
  id: string;
  kind: PupilChangeKind;
  /** MOVE: the first day in the class. END: the last day at school. */
  date: string;
  /** Null for an END, and for a plan whose class has been deleted. */
  studentGroup: { id: string; name: string } | null;
  /** A rule's no the last time the change was tried; the job leaves it for a person. */
  refusedCode: string | null;
}

const VIEW = {
  id: true,
  kind: true,
  date: true,
  refusedCode: true,
  studentGroup: { select: { id: true, name: true } },
} satisfies Prisma.PupilChangeSelect;

const conflict = (code: string) => new ConflictException({ message: PUPIL_CHANGE_MESSAGES[code], code });
const badRequest = (code: string) => new BadRequestException({ message: PUPIL_CHANGE_MESSAGES[code], code });
const notFound = () => new NotFoundException({ message: PUPIL_CHANGE_MESSAGES[PUPIL_CHANGE_NOT_FOUND], code: PUPIL_CHANGE_NOT_FOUND });

/**
 * A pupil's planned class change and end (PupilChanges, 20270508090000), as PERSONAL plans them. The day comes in the job
 * (pupil-changes.job.ts); "Gör nu" makes one today. RLS holds the school, the area and the day: a day that has passed is
 * refused by the database too.
 */
/** What a class change planned for several answers besides the rows: what it replaces, who is in the class already, and of them who keeps a waiting change. */
export interface PlannedMovesConsequences {
  plannedChanges?: number;
  alreadyThere?: number;
  keptChanges?: number;
}

@Injectable()
export class PupilChangesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /** How many wait to start in each class, for the words before a class is deleted. A count per class, no pupil. */
  async arrivals(user: AuthenticatedUser): Promise<{ byClass: Record<string, number> }> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const rows = await tx.pupilChange.findMany({
        where: { schoolId, doneAt: null, studentGroupId: { not: null } },
        select: { studentGroupId: true },
      });
      const byClass: Record<string, number> = {};
      for (const row of rows) byClass[row.studentGroupId!] = (byClass[row.studentGroupId!] ?? 0) + 1;
      return { byClass };
    });
  }

  async list(studentId: string, user: AuthenticatedUser): Promise<PupilChangeView[]> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const pupil = await tx.user.findFirst({ where: { id: studentId, schoolId }, select: { id: true } });
      if (!pupil) throw new NotFoundException('The requested record does not exist.');
      const views = await waiting(tx, schoolId, studentId);
      await recordRead(tx, 'PEOPLE', [studentId], user.channel);
      return views;
    });
  }

  /** Plans a change, in place of a waiting one of the same sort (a class change, or an end). */
  async plan(studentId: string, dto: PlanPupilChangeDto, user: AuthenticatedUser): Promise<PupilChangeView[]> {
    const schoolId = requireSchoolId(user);
    const createdById = requireUserId(user);
    try {
      return await this.prisma.withRls(user, async (tx) => {
        await holdTheSchoolsPeople(tx, schoolId);
        // The class before the pupil, the one order of src/common/lock-order.ts: the plan's row holds both by their keys.
        if (dto.kind !== 'END') await lockGroups(tx, [dto.studentGroupId!], 'SHARE');
        const pupil = await lockPupil(tx, schoolId, studentId);
        if (!pupil) throw new NotFoundException('The requested record does not exist.');
        if (pupil.role !== 'STUDENT' || !pupil.isActive) throw conflict(PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL);

        const year = await activeYear(tx, schoolId);
        const date = await dayWithin(tx, schoolId, year, dto.kind, dto.date);

        const studentGroupId =
          dto.kind === 'END'
            ? null
            : dto.kind === 'MOVE'
              ? await classToMoveTo(tx, schoolId, year.id, pupil, dto.studentGroupId!)
              : await classToStartIn(tx, schoolId, year.id, studentId, pupil, dto.studentGroupId!);

        const other = await tx.pupilChange.findFirst({
          where: {
            schoolId,
            studentId,
            doneAt: null,
            ...(dto.kind === 'END' ? { kind: { in: ['START', 'MOVE'] }, date: { gt: date } } : { kind: 'END', date: { lt: date } }),
          },
          select: { id: true },
        });
        if (other) throw conflict(PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS);

        await tx.pupilChange.deleteMany({
          where: { schoolId, studentId, doneAt: null, kind: dto.kind === 'END' ? 'END' : { in: ['START', 'MOVE'] } },
        });
        await tx.pupilChange.create({ data: { schoolId, studentId, kind: dto.kind, date, studentGroupId, createdById } });
        await recordRead(tx, 'PEOPLE', [studentId], user.channel);
        return waiting(tx, schoolId, studentId);
      });
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  /**
   * Massflytt from a day: the same class change planned for many pupils, all or nothing (common/bulk.ts). Each pupil is
   * judged as the single plan judges them; one who is in the class already is left as they are, as the direct move leaves
   * them. The plans are written when no row is refused.
   */
  async planMoves(dto: BulkPlanMoveDto, user: AuthenticatedUser): Promise<BulkResult<PlannedMovesConsequences>> {
    const schoolId = requireSchoolId(user);
    const createdById = requireUserId(user);
    const ids = uniqueIds(dto.ids);
    const { studentGroupId } = dto;
    try {
      return await runBulk(bulkTransaction(this.prisma, user), dto.dryRun === true, async (tx) => {
        await holdTheSchoolsPeople(tx, schoolId);
        await lockGroups(tx, [studentGroupId], 'SHARE');
        const year = await activeYear(tx, schoolId);
        const date = await dayWithin(tx, schoolId, year, 'MOVE', dto.date);
        await classThisYear(tx, schoolId, year.id, studentGroupId);

        const rows = await tx.$queryRaw<Array<PupilRow & { id: string }>>`
          SELECT "id", "role"::text AS "role", "isActive", "studentGroupId"
            FROM "Users"
           WHERE "id" = ANY(${ids}::uuid[]) AND "schoolId" = ${schoolId}::uuid
           ORDER BY "id"
             FOR NO KEY UPDATE`;
        const byId = new Map(rows.map((row) => [row.id, row]));
        const homes = await tx.studentGroup.findMany({
          where: { schoolId, id: { in: [...new Set(rows.flatMap((row) => (row.studentGroupId ? [row.studentGroupId] : [])))] } },
          select: { id: true, academicYearId: true },
        });
        const yearOf = new Map(homes.map((group) => [group.id, group.academicYearId]));
        const ending = await tx.pupilChange.findMany({
          where: { schoolId, studentId: { in: ids }, doneAt: null, kind: 'END', date: { lt: date } },
          select: { studentId: true },
        });
        const endsFirst = new Set(ending.map((row) => row.studentId));

        const refused: BulkRefusal[] = [];
        const done: string[] = [];
        const writing: string[] = [];
        for (const id of ids) {
          const row = byId.get(id);
          const code = !row
            ? null
            : row.role !== 'STUDENT' || !row.isActive
              ? PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL
              : yearOf.get(row.studentGroupId ?? '') !== year.id
                ? PUPIL_CHANGE_NEEDS_A_CLASS_NOW
                : row.studentGroupId !== studentGroupId && endsFirst.has(id)
                  ? PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS
                  : null;
          if (!row) refused.push(rowNotFound(id));
          else if (code) refused.push({ id, code, message: PUPIL_CHANGE_MESSAGES[code]! });
          else {
            done.push(id);
            if (row.studentGroupId !== studentGroupId) writing.push(id);
          }
        }

        // How many of them have a waiting start or move that this one takes the place of.
        const waiting =
          writing.length === 0
            ? []
            : await tx.pupilChange.findMany({
                where: { schoolId, studentId: { in: writing }, doneAt: null, kind: { in: ['START', 'MOVE'] } },
                select: { studentId: true },
              });
        const replaced = new Set(waiting.map((row) => row.studentId)).size;
        // Those in the class already are written nothing and keep what waits for them: counted, so that the dialog says it.
        const there = done.filter((id) => byId.get(id)!.studentGroupId === studentGroupId);
        const keeping =
          there.length === 0
            ? []
            : await tx.pupilChange.findMany({
                where: { schoolId, studentId: { in: there }, doneAt: null, kind: { in: ['START', 'MOVE'] } },
                select: { studentId: true },
              });
        const kept = new Set(keeping.map((row) => row.studentId)).size;

        if (writing.length > 0 && refused.length === 0) {
          await tx.pupilChange.deleteMany({
            where: { schoolId, studentId: { in: writing }, doneAt: null, kind: { in: ['START', 'MOVE'] } },
          });
          await tx.pupilChange.createMany({
            data: writing.map((studentId) => ({ schoolId, studentId, kind: 'MOVE' as const, date, studentGroupId, createdById })),
          });
          await recordRead(tx, 'PEOPLE', writing, user.channel);
        }
        const consequences: PlannedMovesConsequences = {
          ...(replaced > 0 ? { plannedChanges: replaced } : {}),
          ...(there.length > 0 ? { alreadyThere: there.length } : {}),
          ...(kept > 0 ? { keptChanges: kept } : {}),
        };
        return { done, refused, ...(Object.keys(consequences).length > 0 ? { consequences } : {}) };
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      rethrowPrismaError(error);
    }
  }

  async remove(studentId: string, changeId: string, user: AuthenticatedUser): Promise<void> {
    const schoolId = requireSchoolId(user);
    try {
      await this.prisma.withRls(user, async (tx) => {
        const { count } = await tx.pupilChange.deleteMany({ where: { id: changeId, studentId, schoolId, doneAt: null } });
        if (count === 0) throw notFound();
      });
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  /**
   * "Gör nu": the change is made today, by the person who asks. The row's day is set to today first (an END: yesterday was
   * the last day), so the history says today without any caller naming a date to the database. A rule's no is answered,
   * and the row stays as it was.
   */
  async applyNow(studentId: string, changeId: string, user: AuthenticatedUser): Promise<PupilChangeView[]> {
    const schoolId = requireSchoolId(user);
    try {
      return await this.prisma.withRls(user, async (tx) => {
        await holdTheSchoolsPeople(tx, schoolId);
        const waitingChange = { where: { id: changeId, studentId, schoolId, doneAt: null }, select: { kind: true, studentGroupId: true } } as const;
        // The class before the pupil (src/common/lock-order.ts), so the change is read once to learn which class and again
        // under the pupil's row.
        const named = await tx.pupilChange.findFirst(waitingChange);
        if (named?.studentGroupId) await lockGroups(tx, [named.studentGroupId], 'SHARE');
        const pupil = await lockPupil(tx, schoolId, studentId);
        const change = await tx.pupilChange.findFirst(waitingChange);
        if (!change) throw notFound();
        const today = todayInZone(await schoolTimezone(tx, schoolId));
        if (change.kind === 'END') {
          // As an end by hand does: it takes the waiting class change with it.
          await tx.pupilChange.deleteMany({ where: { schoolId, studentId, doneAt: null, kind: { in: ['START', 'MOVE'] } } });
        }
        const date = change.kind === 'END' ? new Date(today.getTime() - 86_400_000) : today;
        await tx.pupilChange.update({ where: { id: changeId }, data: { date, refusedAt: null, refusedCode: null } });
        const outcome = await applyPupilChange(tx, schoolId, { studentId, ...change }, pupil);
        if (outcome.refused) throw conflict(outcome.refused);
        if (this.notifications) await tellNewMentors(this.notifications, tx, schoolId);
        await recordRead(tx, 'PEOPLE', [studentId], user.channel);
        return waiting(tx, schoolId, studentId);
      });
    } catch (error) {
      rethrowPrismaError(error);
    }
  }
}

/** The pupil's row, held for the write, after the school's people lock (src/common/lock-order.ts). */
async function lockPupil(tx: PrismaClient, schoolId: string, studentId: string): Promise<PupilRow | null> {
  const [row] = await tx.$queryRaw<PupilRow[]>`
    SELECT "role"::text AS "role", "isActive", "studentGroupId"
      FROM "Users"
     WHERE "id" = ${studentId}::uuid AND "schoolId" = ${schoolId}::uuid
       FOR NO KEY UPDATE`;
  return row ?? null;
}

async function activeYear(tx: PrismaClient, schoolId: string): Promise<{ id: string; endDate: Date }> {
  const year = await tx.academicYear.findFirst({ where: { schoolId, isActive: true }, select: { id: true, endDate: true } });
  if (!year) throw conflict(PUPIL_CHANGE_NO_ACTIVE_YEAR);
  return year;
}

/** The day of a plan, within the active läsår: a start and a class change from tomorrow, a last day from today. */
async function dayWithin(
  tx: PrismaClient,
  schoolId: string,
  year: { endDate: Date },
  kind: 'START' | 'MOVE' | 'END',
  day: string,
): Promise<Date> {
  const today = todayInZone(await schoolTimezone(tx, schoolId));
  const date = parseUtcDate(day);
  const tooSoon = kind === 'END' ? date < today : date <= today;
  if (tooSoon || date > year.endDate) throw badRequest(kind === 'START' ? PUPIL_CHANGE_START_DATE_OUTSIDE : PUPIL_CHANGE_DATE_OUTSIDE);
  return date;
}

/** A class of the active läsår, or the refusal of what the plan names. */
async function classThisYear(tx: PrismaClient, schoolId: string, yearId: string, studentGroupId: string): Promise<void> {
  const group = await tx.studentGroup.findFirst({ where: { id: studentGroupId, schoolId }, select: { kind: true, academicYearId: true } });
  if (!group) throw new NotFoundException('The requested record does not exist.');
  if (group.kind !== 'CLASS' || group.academicYearId !== yearId) throw badRequest(PUPIL_CHANGE_CLASS_NOT_THIS_YEAR);
}

/** The class a START names: a class of the active läsår, for a pupil who is in no class and no teaching group of the läsår. */
async function classToStartIn(
  tx: PrismaClient,
  schoolId: string,
  yearId: string,
  studentId: string,
  pupil: PupilRow,
  studentGroupId: string,
): Promise<string> {
  await classThisYear(tx, schoolId, yearId, studentGroupId);
  if (pupil.studentGroupId !== null) throw conflict(PUPIL_CHANGE_START_HAS_A_CLASS);
  // No lists name a pupil before the first day: one already in teaching groups of the läsår is taken out of them first.
  const groups = await tx.studentGroupMember.count({ where: { studentId, studentGroup: { academicYearId: yearId } } });
  if (groups > 0) {
    throw new ConflictException({
      message: PUPIL_CHANGE_MESSAGES[PUPIL_CHANGE_START_IN_TEACHING_GROUPS],
      code: PUPIL_CHANGE_START_IN_TEACHING_GROUPS,
      params: { count: groups },
    });
  }
  return studentGroupId;
}

/** The class a MOVE names: a class of the active läsår, other than the one the pupil is in, from one of that läsår. */
async function classToMoveTo(
  tx: PrismaClient,
  schoolId: string,
  yearId: string,
  pupil: PupilRow,
  studentGroupId: string,
): Promise<string> {
  await classThisYear(tx, schoolId, yearId, studentGroupId);
  const home = pupil.studentGroupId
    ? await tx.studentGroup.findFirst({ where: { id: pupil.studentGroupId, schoolId }, select: { academicYearId: true } })
    : null;
  if (home?.academicYearId !== yearId) throw conflict(PUPIL_CHANGE_NEEDS_A_CLASS_NOW);
  if (pupil.studentGroupId === studentGroupId) throw conflict(PUPIL_CHANGE_ALREADY_IN_CLASS);
  return studentGroupId;
}

async function waiting(tx: PrismaClient, schoolId: string, studentId: string): Promise<PupilChangeView[]> {
  const rows = await tx.pupilChange.findMany({
    where: { schoolId, studentId, doneAt: null },
    select: VIEW,
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.map((row) => ({ ...row, date: toDateString(row.date) }));
}
