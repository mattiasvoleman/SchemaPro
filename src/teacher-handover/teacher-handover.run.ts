import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { claimYearBesidePublication } from '../calendar/lesson-split.service';
import { lockYearForRegeneration, SCHEDULE_BUSY } from '../optimization/regeneration-lock';
import { enterGrundschemaWrite, type PublishMode } from '../publication/publish-mode';
import type { RowRoles } from './teacher-handover.rows';
import type { HandoverGroup } from './teacher-handover.groups';
import { restCount, type HandoverRest } from './teacher-handover.rest';

/*
 * WHAT A RUN OF THE HANDOVER IS, and the pieces its steps share: the step forward (teacher-handover.step.ts) and the step back (teacher-handover.undo.ts) take the
 * locks in one order, read the same rows, and write the row of the run last.
 */

/** The lease a sign of life gives: well over the longest step. */
export const HANDOVER_LEASE_SECONDS = 180;
/** A step holds the year's lock: it is one post's lessons, but a great block card writes many. */
export const HANDOVER_STEP_TIMEOUT_MS = 60_000;

export interface HandoverSelection {
  /** Each a step: written in one transaction. */
  groups: HandoverGroup[];
  /** The whole tjänst goes: a step takes the rows the leaving teacher was put on by hand. */
  hand: boolean;
  /** Uppdrag, rastvaktspass, klasslärarskap and tentamensvakter: the last step, when any is chosen. Absent in a run started before they could be. */
  rest?: HandoverRest;
}

export const stepsOf = (selection: HandoverSelection): number => selection.groups.length + (selection.hand ? 1 : 0) + (restCount(selection.rest) > 0 ? 1 : 0);

/** What a run carries from step to step. The row is what survives the process; this is what the steps between two writes of it need. */
export interface HandoverRun {
  runId: string;
  attempt: number;
  user: AuthenticatedUser;
  schoolId: string;
  academicYearId: string;
  fromId: string;
  toId: string;
  /** 'YYYY-MM-DD'. */
  fromDate: string;
  selection: HandoverSelection;
  /** The leaving teacher had an account in use when this attempt began: one ended meanwhile stops the run. */
  fromWasActive: boolean;
  /** The pupils and guardians this attempt has told, after their commit. */
  told: Set<string>;
}

/** A write found that the row is not this attempt's any more (given up, shut down, continued by another): the write is taken back with it. */
export class RunGone extends Error {
  constructor() {
    super('The run is no longer this attempt');
  }
}

/** A step that will not be written: nothing of it is saved, and the row says why (`code`) and where (`params`). */
export class StepRefused extends Error {
  constructor(
    readonly code: string,
    readonly params: Record<string, string | number> = {},
  ) {
    super(code);
  }
}

/** Where and when a lesson stood, as the items hold it: what tells a lesson nobody has moved since. No person is in it. */
export const placeOf = (lesson: { dayOfWeek: number; startTime: Date; endTime: Date; roomId: string | null; recurrence: string }): string =>
  `${lesson.dayOfWeek}|${lesson.startTime.toISOString().slice(11, 16)}|${lesson.endTime.toISOString().slice(11, 16)}|${lesson.roomId ?? ''}|${lesson.recurrence}`;

/** What the items table holds of a thing a step wrote or left. `wrote` names the step (`g`) and places on a row, never a person: the people are the run's. */
export interface ItemWrite {
  kind:
    | 'GROUP'
    | 'HAND'
    | 'REST'
    | 'POST'
    | 'LESSON'
    | 'CALENDAR_ROW'
    | 'ROW_HAD'
    | 'DUTY'
    | 'SHIFT'
    | 'CLASS'
    | 'EXAM'
    | 'POST_LEFT'
    | 'LESSON_LEFT'
    | 'CALENDAR_ROW_LEFT'
    | 'DUTY_LEFT'
    | 'SHIFT_LEFT'
    | 'CLASS_LEFT'
    | 'EXAM_LEFT'
    | 'CALENDAR_ROW_OPEN'
    | 'UNDO_LEFT'
    | 'TOLD_HANDOVER'
    | 'TOLD_UNDO';
  refId: string;
  newRefId?: string | null;
  wrote: Prisma.InputJsonObject;
  reason?: string | null;
}

export async function writeItems(tx: PrismaClient, run: HandoverRun, items: readonly ItemWrite[]): Promise<void> {
  if (items.length === 0) return;
  await tx.teacherHandoverItem.createMany({
    data: items.map((item) => ({
      schoolId: run.schoolId,
      handoverId: run.runId,
      kind: item.kind,
      refId: item.refId,
      newRefId: item.newRefId ?? null,
      wrote: item.wrote,
      reason: item.reason ?? null,
    })),
    skipDuplicates: true,
  });
}

/**
 * The locks every step takes first, in this order: the publication lock shared (a publication in progress is waited out), the läsår's claim beside a publication, then the
 * year's regeneration lock exclusive. No other writer of the grundschema runs beside a step, and the lunch day's locks would wait for nobody.
 */
export async function enterStep(tx: PrismaClient, run: HandoverRun): Promise<PublishMode> {
  const mode = await enterGrundschemaWrite(tx, run.schoolId);
  await claimYearBesidePublication(tx, run.schoolId, run.academicYearId);
  await lockYearForRegeneration(tx, run.academicYearId, SCHEDULE_BUSY);
  return mode;
}

/**
 * The run's row, written LAST in every step: a row that is not this attempt's any more (given up by the sweep, shut down, continued by somebody) takes the whole step back
 * with it. `done` is how many steps stand.
 */
export async function advance(tx: PrismaClient, run: HandoverRun, by: number, active: 'FORWARD' | 'UNDO'): Promise<void> {
  const statuses = active === 'FORWARD' ? Prisma.sql`('RUNNING', 'STOPPING')` : Prisma.sql`('UNDOING')`;
  const changed = await tx.$executeRaw(Prisma.sql`
    UPDATE "TeacherHandovers"
       SET "done" = "done" + ${by}, "heartbeatAt" = now(), "leaseUntil" = now() + make_interval(secs => ${HANDOVER_LEASE_SECONDS})
     WHERE "id" = ${run.runId}::uuid AND "attempt" = ${run.attempt} AND "status" IN ${statuses}`);
  if (changed !== 1) throw new RunGone();
}

/** The dated rows the two teachers' places are read from and written on, as Pröva reads them. */
export const ROW_SELECT = {
  id: true,
  date: true,
  // Which publication governs a moved pass (partDayOf, rowsAwaitingPublication).
  movedFromDate: true,
  startsAt: true,
  endsAt: true,
  status: true,
  masterLessonId: true,
  subjectId: true,
  studentGroupId: true,
  teachers: { select: { teacherId: true, role: true } },
  _count: { select: { attendanceRecords: true } },
  // What a locked pass keeps of its lesson's teachers (held-passes.ts): it moves with what a step writes on the pass.
  teachersWhenLeft: true,
} as const;

/** The rows held in id order before they are read for writing: a register saved and a vikarie booked meanwhile are what is then judged. */
export async function holdRows(tx: PrismaClient, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.$queryRaw`SELECT "id" FROM "CalendarLessons" WHERE "id" = ANY(${[...ids]}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;
}

/**
 * The two teachers' places on many rows, written together: both are taken off and put back where `roles` says. A row with a register keeps what it has (the statement asks
 * again, since a register can have been saved since the row was read).
 */
export async function writeRowRoles(
  tx: PrismaClient,
  run: Pick<HandoverRun, 'schoolId' | 'fromId' | 'toId'>,
  rows: ReadonlyArray<{ id: string; roles: RowRoles }>,
): Promise<void> {
  if (rows.length === 0) return;
  const ids = rows.map((row) => row.id);
  const noRegister = Prisma.sql`NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = v."id")`;
  await tx.$executeRaw(Prisma.sql`
    DELETE FROM "CalendarLessonTeachers" t
     USING unnest(${ids}::uuid[]) AS v("id")
     WHERE t."calendarLessonId" = v."id" AND t."teacherId" = ANY(${[run.fromId, run.toId]}::uuid[]) AND ${noRegister}
  `);
  const places = rows.flatMap((row) => [
    ...(row.roles.from === null ? [] : [{ id: row.id, teacherId: run.fromId, role: row.roles.from }]),
    ...(row.roles.to === null ? [] : [{ id: row.id, teacherId: run.toId, role: row.roles.to }]),
  ]);
  if (places.length === 0) return;
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
    SELECT ${run.schoolId}::uuid, v."id", v."teacherId", v."role"::"TeacherAssignmentRole"
      FROM unnest(${places.map((place) => place.id)}::uuid[], ${places.map((place) => place.teacherId)}::uuid[], ${places.map((place) => place.role)}::text[])
           AS v("id", "teacherId", "role")
     WHERE ${noRegister}
  `);
}
