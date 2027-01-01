import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma, type PrismaClient, type PupilChangeKind } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { parseUtcDate, toDateString } from '../calendar/publish-days';
import { holdTheSchoolsPeople, lockGroups } from '../common/lock-order';
import { rethrowPrismaError } from '../common/utils/prisma-errors';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { todayInZone } from '../common/utils/time';
import { schoolTimezone } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { tellNewMentors } from '../family/leave-notices';
import { NotificationsService } from '../notifications/notifications.service';
import { applyPupilChange, type PupilRow } from './apply';
import type { PlanPupilChangeDto } from './dto/pupil-change.dto';
import {
  PUPIL_CHANGE_ALREADY_IN_CLASS,
  PUPIL_CHANGE_CLASS_NOT_THIS_YEAR,
  PUPIL_CHANGE_DATE_OUTSIDE,
  PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS,
  PUPIL_CHANGE_MESSAGES,
  PUPIL_CHANGE_NEEDS_A_CLASS_NOW,
  PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL,
  PUPIL_CHANGE_NO_ACTIVE_YEAR,
  PUPIL_CHANGE_NOT_FOUND,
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
        if (dto.kind === 'MOVE') await lockGroups(tx, [dto.studentGroupId!], 'SHARE');
        const pupil = await lockPupil(tx, schoolId, studentId);
        if (!pupil) throw new NotFoundException('The requested record does not exist.');
        if (pupil.role !== 'STUDENT' || !pupil.isActive) throw conflict(PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL);

        const year = await tx.academicYear.findFirst({ where: { schoolId, isActive: true }, select: { id: true, endDate: true } });
        if (!year) throw conflict(PUPIL_CHANGE_NO_ACTIVE_YEAR);
        const today = todayInZone(await schoolTimezone(tx, schoolId));
        const date = parseUtcDate(dto.date);
        // A class change starts tomorrow at the soonest; today can be a pupil's last day.
        const tooSoon = dto.kind === 'MOVE' ? date <= today : date < today;
        if (tooSoon || date > year.endDate) throw badRequest(PUPIL_CHANGE_DATE_OUTSIDE);

        const studentGroupId = dto.kind === 'MOVE' ? await classToMoveTo(tx, schoolId, year.id, pupil, dto.studentGroupId!) : null;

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

/** The class a MOVE names: a class of the active läsår, other than the one the pupil is in, from one of that läsår. */
async function classToMoveTo(
  tx: PrismaClient,
  schoolId: string,
  yearId: string,
  pupil: PupilRow,
  studentGroupId: string,
): Promise<string> {
  const group = await tx.studentGroup.findFirst({ where: { id: studentGroupId, schoolId }, select: { kind: true, academicYearId: true } });
  if (!group) throw new NotFoundException('The requested record does not exist.');
  if (group.kind !== 'CLASS' || group.academicYearId !== yearId) throw badRequest(PUPIL_CHANGE_CLASS_NOT_THIS_YEAR);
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
