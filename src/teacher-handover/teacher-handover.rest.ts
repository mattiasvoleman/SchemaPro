import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { localMinutes } from '../class-teacher/dated-conflicts';
import { localDateOf } from '../cover/cover-context';
import { markedIds } from '../users/person-protections';
import { passSpan } from '../supervision/pass-days';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import type { HandoverConflict } from './teacher-handover.service';
import { datesMeet, weekdayOf } from './handover-plan';

/*
 * WHAT GOES BESIDE THE TEACHING (V2c2): uppdrag, rastvaktspass, klasslärarskap and tentamensvakt. Pröva and the job's step ask the same questions of the same rows, so what is
 * judged is what is written. A thing that cannot go over is left with the leaving teacher and named.
 */

/** The four kinds a run takes beside the posts and lessons: the ids it was started with. Judged again when they are written. */
export interface HandoverRest {
  duties: string[];
  shifts: string[];
  classes: string[];
  exams: string[];
}

export const restCount = (rest: HandoverRest | undefined): number => (rest ? rest.duties.length + rest.shifts.length + rest.classes.length + rest.exams.length : 0);

/** A klasslärare's appointment runs as the administrator who makes it, and runs only for one who writes these (app.class_teacher_actor). */
export const APPOINTER_AREAS = ['SCHEMALAGGNING', 'DRIFT', 'PUBLICERING'] as const;

export type ShiftBlock = 'BOARD_DECISION' | 'SUPERVISION';
export type ClassBlock = 'SUCCESSOR_NOT_CLASS_TEACHER' | 'APPOINTER_CANNOT_RUN';
export type ExamBlock = 'SUCCESSOR_ALREADY' | 'NOT_BOOKED' | 'SUCCESSOR_BUSY' | 'SUCCESSOR_CANNOT';
export type ExamStatus = 'GOES' | 'ENDED' | 'LEFT';

const asDay = (value: Date): string => value.toISOString().slice(0, 10);
const asDayOrNull = (value: Date | null): string | null => (value === null ? null : asDay(value));
const clock = (value: Date): string => value.toISOString().slice(11, 16);
const minutesOf = (value: Date): number => value.getUTCHours() * 60 + value.getUTCMinutes();

/** A row as the handover left it, told apart from a row somebody has changed since. Hashed: a note is free text and no item of the run holds it. */
const printOf = (values: unknown[]): string => createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32);

export interface DutyForPrint {
  kind: string;
  label: string;
  minutesPerWeek: number;
  countsAsTeaching: boolean;
  subjectId: string | null;
  studentGroupId: string | null;
  note: string | null;
  validFrom: Date | null;
  validTo: Date | null;
  slots: ReadonlyArray<{ availabilityConstraint: { dayOfWeek: number | null; startTime: Date; endTime: Date } }>;
}

export const dutyPrint = (duty: DutyForPrint): string =>
  printOf([
    duty.kind,
    duty.label,
    duty.minutesPerWeek,
    duty.countsAsTeaching,
    duty.subjectId,
    duty.studentGroupId,
    duty.note,
    asDayOrNull(duty.validFrom),
    asDayOrNull(duty.validTo),
    duty.slots.map(({ availabilityConstraint: at }) => `${at.dayOfWeek}|${clock(at.startTime)}|${clock(at.endTime)}`).sort(),
  ]);

export const shiftPrint = (shift: { areaId: string; dayOfWeek: number; startTime: Date; endTime: Date; validFrom: Date | null; validTo: Date | null; note: string | null }): string =>
  printOf([shift.areaId, shift.dayOfWeek, clock(shift.startTime), clock(shift.endTime), asDayOrNull(shift.validFrom), asDayOrNull(shift.validTo), shift.note]);

export interface SubstituteCover {
  date: Date;
  startsAt: Date;
  endsAt: Date;
}

/** The passes a teacher has been given as vikarie on the vikarietavla and that are still to come: nobody stands on two passes at once (supervision.service.ts assertOnePlace). */
export const readSubstituteCovers = (tx: PrismaClient, userId: string): Promise<SubstituteCover[]> =>
  tx.supervisionCover.findMany({ where: { substituteId: userId, decision: 'SUBSTITUTE', endsAt: { gt: new Date() } }, select: { date: true, startsAt: true, endsAt: true }, orderBy: { date: 'asc' } });

/** The first of those on a date of the pass's own, at its time: 'YYYY-MM-DD', or null. */
export function coverClashDate(
  shift: { dayOfWeek: number; startTime: Date; endTime: Date },
  from: string,
  to: string,
  covers: readonly SubstituteCover[],
  timezone: string,
): string | null {
  const rule = { start: minutesOf(shift.startTime), end: minutesOf(shift.endTime) };
  const hit = covers.find((row) => {
    const date = asDay(row.date);
    if (date < from || date > to || weekdayOf(date) !== shift.dayOfWeek) return false;
    const span = passSpan(rule, date, timezone);
    return span.startsAt < row.endsAt && row.startsAt < span.endsAt;
  });
  return hit ? asDay(hit.date) : null;
}

/** Another pass of `teacher`'s that meets this one in weekday, clock and dates. */
export const passesMeet = (
  a: { dayOfWeek: number; startTime: Date; endTime: Date; from: string | null; to: string | null },
  b: { dayOfWeek: number; startTime: Date; endTime: Date; validFrom: Date | null; validTo: Date | null },
): boolean =>
  a.dayOfWeek === b.dayOfWeek &&
  minutesOf(a.startTime) < minutesOf(b.endTime) &&
  minutesOf(b.startTime) < minutesOf(a.endTime) &&
  datesMeet({ from: a.from, to: a.to }, { from: asDayOrNull(b.validFrom), to: asDayOrNull(b.validTo) });

/** The teacher's own weekly unavailability in the year, the uppdrag's own times aside (they are asked as uppdrag). */
export const readWeeklyUnavailable = (tx: PrismaClient, academicYearId: string, userId: string) =>
  tx.availabilityConstraint.findMany({
    where: { resourceType: 'TEACHER', userId, type: 'UNAVAILABLE', date: null, dayOfWeek: { not: null }, teacherDutySlot: { is: null }, AND: [constraintsOfYear(academicYearId)] },
    select: { dayOfWeek: true, startTime: true, endTime: true },
    orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
  });

export const unavailableAmong =
  (rows: ReadonlyArray<{ dayOfWeek: number | null; startTime: Date; endTime: Date }>) =>
  (dayOfWeek: number, times: { startTime: Date; endTime: Date }): HandoverConflict[] =>
    rows
      .filter((row) => row.dayOfWeek === dayOfWeek && minutesOf(row.startTime) < minutesOf(times.endTime) && minutesOf(times.startTime) < minutesOf(row.endTime))
      .map((row) => ({ kind: 'UNAVAILABLE' as const, dayOfWeek, startTime: clock(row.startTime), endTime: clock(row.endTime) }));

/** A clock time in the school, as a time of day and as the text the page shows. */
export function wall(instant: Date, timezone: string): { clock: string; time: Date } {
  const minute = localMinutes(instant, timezone);
  const text = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  return { clock: text, time: new Date(`1970-01-01T${text}:00.000Z`) };
}

export interface Invigilation {
  teacherId: string;
  examId: string;
  sitting: { bookingId: string | null; exam: { name: string } };
}

/**
 * What stands in the way of the successor's tentamensvakt at the sittings already booked, by exam: their own other vakt, their own dated lesson, their weekly unavailability, at the booked
 * time. A sitting with no booking has no time yet, and the planner asks everything when it books. Their week is read here and not handed in: the preview and the run ask the same, whatever
 * else the leaving teacher has.
 */
async function examConflictsOf(
  tx: PrismaClient,
  args: {
    schoolId: string;
    academicYearId: string;
    invigilations: readonly Invigilation[];
    fromId: string;
    toId: string;
    fromDate: string;
    timezone: string;
    times: ReadonlyMap<string, { startsAt: Date; endsAt: Date }>;
  },
): Promise<Map<string, HandoverConflict[]>> {
  const out = new Map<string, HandoverConflict[]>();
  const timeOf = args.times;
  const leaving = args.invigilations.filter((row) => row.teacherId === args.fromId && row.sitting.bookingId !== null && timeOf.has(row.sitting.bookingId));
  const ahead = leaving.filter((row) => localDateOf(timeOf.get(row.sitting.bookingId!)!.startsAt, args.timezone) >= args.fromDate);
  if (ahead.length === 0) return out;
  const unavailable = unavailableAmong(await readWeeklyUnavailable(tx, args.academicYearId, args.toId));
  const theirs = args.invigilations.filter((row) => row.teacherId === args.toId && row.sitting.bookingId !== null && timeOf.has(row.sitting.bookingId));
  const spans = ahead.map((row) => timeOf.get(row.sitting.bookingId!)!);
  const lessons = await tx.calendarLesson.findMany({
    where: {
      schoolId: args.schoolId,
      status: { not: 'CANCELLED' },
      teachers: { some: { teacherId: args.toId } },
      OR: spans.map((span) => ({ startsAt: { lt: span.endsAt }, endsAt: { gt: span.startsAt } })),
    },
    select: { startsAt: true, endsAt: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } },
    orderBy: { startsAt: 'asc' },
  });
  for (const row of ahead) {
    const span = timeOf.get(row.sitting.bookingId!)!;
    const date = localDateOf(span.startsAt, args.timezone);
    const overlaps = (other: { startsAt: Date; endsAt: Date }): boolean => other.startsAt < span.endsAt && span.startsAt < other.endsAt;
    const found: HandoverConflict[] = [
      ...theirs
        .filter((other) => overlaps(timeOf.get(other.sitting.bookingId!)!))
        .map((other): HandoverConflict => {
          const held = timeOf.get(other.sitting.bookingId!)!;
          return { kind: 'EXAM', label: other.sitting.exam.name, startDate: date, startTime: wall(held.startsAt, args.timezone).clock, endTime: wall(held.endsAt, args.timezone).clock };
        }),
      ...lessons
        .filter(overlaps)
        .map((lesson): HandoverConflict => ({ kind: 'LESSON', subjectName: lesson.subject.name, groupName: lesson.studentGroup.name, startDate: date, startTime: wall(lesson.startsAt, args.timezone).clock, endTime: wall(lesson.endsAt, args.timezone).clock })),
      ...unavailable(weekdayOf(date), { startTime: wall(span.startsAt, args.timezone).time, endTime: wall(span.endsAt, args.timezone).time }).map((hit) => ({ ...hit, startDate: date })),
    ];
    out.set(row.examId, [...(out.get(row.examId) ?? []), ...found]);
  }
  return out;
}

/** One exam the leaving teacher watches, from the handover's date: whether the vakt goes over, and why not. */
export interface ExamFact {
  examId: string;
  name: string;
  windowFrom: string;
  windowTo: string;
  /** The day of the booked sitting; null before it is booked. */
  date: string | null;
  successorAlready: boolean;
  conflicts: HandoverConflict[];
  status: ExamStatus;
  blocked: ExamBlock | null;
  roomId: string;
}

/**
 * A booked sitting goes on the handover's date or later; one before it stays theirs (ENDED). A sitting not booked goes only when the whole window is on the date or later:
 * the planner may else book it before.
 */
export function examState(exam: { date: string | null; windowFrom: string; fromDate: string; successorAlready: boolean; successorCannot: boolean; busy: boolean }): { status: ExamStatus; blocked: ExamBlock | null } {
  if (exam.date !== null && exam.date < exam.fromDate) return { status: 'ENDED', blocked: null };
  const left = (blocked: ExamBlock) => ({ status: 'LEFT' as const, blocked });
  if (exam.date === null && exam.windowFrom < exam.fromDate) return left('NOT_BOOKED');
  if (exam.successorAlready) return left('SUCCESSOR_ALREADY');
  if (exam.successorCannot) return left('SUCCESSOR_CANNOT');
  if (exam.busy) return left('SUCCESSOR_BUSY');
  return { status: 'GOES', blocked: null };
}

/** Every exam of the year the leaving teacher watches whose window has not closed before the date, by exam (a teacher watches one room of an exam). */
export async function readExamFacts(
  tx: PrismaClient,
  args: {
    schoolId: string;
    academicYearId: string;
    fromId: string;
    toId: string;
    fromDate: string;
    timezone: string;
  },
): Promise<ExamFact[]> {
  const rows = await tx.examInvigilator.findMany({
    where: { teacherId: { in: [args.fromId, args.toId] }, sitting: { exam: { academicYearId: args.academicYearId, windowTo: { gte: new Date(`${args.fromDate}T00:00:00.000Z`) } } } },
    select: {
      teacherId: true,
      examId: true,
      roomId: true,
      sitting: { select: { bookingId: true, exam: { select: { name: true, windowFrom: true, windowTo: true, activity: { select: { removedAt: true, batch: { select: { reversedAt: true } } } } } } } },
    },
  });
  const mine = rows.filter((row) => row.teacherId === args.fromId);
  if (mine.length === 0) return [];
  const bookingIds = [...new Set(rows.flatMap((row) => (row.sitting.bookingId ? [row.sitting.bookingId] : [])))];
  const bookings = bookingIds.length === 0 ? [] : await tx.roomBooking.findMany({ where: { id: { in: bookingIds } }, select: { id: true, startsAt: true, endsAt: true } });
  const times = new Map(bookings.map((booking) => [booking.id, booking]));
  const theirs = new Set(rows.filter((row) => row.teacherId === args.toId).map((row) => row.examId));
  const conflicts = await examConflictsOf(tx, { schoolId: args.schoolId, academicYearId: args.academicYearId, invigilations: rows, fromId: args.fromId, toId: args.toId, fromDate: args.fromDate, timezone: args.timezone, times });
  const successorCannot = (await markedIds(tx, args.schoolId)).has(args.toId);
  return mine.map((row): ExamFact => {
    const exam = row.sitting.exam;
    const booking = row.sitting.bookingId === null ? undefined : times.get(row.sitting.bookingId);
    // An exam whose activity was removed or reversed is not laid any more: the planner clears its sittings, and there is nothing to watch.
    const dead = exam.activity !== undefined && exam.activity !== null && (exam.activity.removedAt !== null || exam.activity.batch.reversedAt !== null);
    const date = booking ? localDateOf(booking.startsAt, args.timezone) : null;
    const successorAlready = theirs.has(row.examId);
    const found = successorAlready ? [] : (conflicts.get(row.examId) ?? []);
    const windowFrom = asDay(exam.windowFrom);
    const state = dead ? { status: 'ENDED' as const, blocked: null } : examState({ date, windowFrom, fromDate: args.fromDate, successorAlready, successorCannot, busy: found.length > 0 });
    return { examId: row.examId, name: exam.name, windowFrom, windowTo: asDay(exam.windowTo), date, successorAlready, conflicts: found, ...state, roomId: row.roomId };
  });
}

/** The rows of the calendar an exam's activity wrote: they follow its teachers (activity-replacements.ts), so the handover's rows put on by hand leave them alone. */
export const NOT_AN_EXAMS_ROW: Prisma.CalendarLessonWhereInput = { NOT: { activityLinks: { some: { activity: { exams: { some: {} } } } } } };
