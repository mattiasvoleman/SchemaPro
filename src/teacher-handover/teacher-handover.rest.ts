import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { localMinutes } from '../class-teacher/dated-conflicts';
import { liftWindow, localDateOf } from '../cover/cover-context';
import { holdsTime, overlaps, poolNotDeclared, type PersonClosure, type PersonDay, type PersonLesson, type Span } from '../cover/cover-rules';
import { lessonsBesideExam, teacherFreeFor, type SlotSpan } from '../exams/exam-availability';
import { schoolNames } from '../common/other-school-day';
import { readTeacherDays } from '../exams/exam-reads';
import { expandNamedGroups } from '../publication/activity-plan';
import { loadGroupFacts, memberHomes } from '../publication/activity-replacements';
import { dutyRunsOn } from '../staffing/duty-dates';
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

/** What the run gives the successor before it comes to the exams. Pröva lays it on their day; the step that asks in the run has it written already, and lays on nothing. */
export interface RunMoves {
  /** The dated lessons the steps put them on. */
  lessons: ReadonlyArray<PersonLesson>;
  /** The uppdrag that go over, with their fixed times and the dates they run as the successor's. */
  duties: ReadonlyArray<{ label: string; validFrom: string | null; validTo: string | null; times: ReadonlyArray<{ dayOfWeek: number | null; startTime: Date; endTime: Date }> }>;
  /** The rastvaktspass that go over, with the dates they hold as the successor's. */
  passes: ReadonlyArray<{ dayOfWeek: number; startTime: Date; endTime: Date; validFrom: string | null; validTo: string | null }>;
}

/** Names as a school reads a list of them: in Swedish order, and 9A before 10A. */
export const compareNames = new Intl.Collator('sv', { numeric: true }).compare;

/** A day of the successor's as it stands when the exams step comes to it. */
export function dayWithMoves(day: PersonDay, date: string, moves: RunMoves | undefined, timezone: string): PersonDay {
  if (!moves) return day;
  const weekday = weekdayOf(date);
  return {
    ...day,
    lessons: [...day.lessons, ...moves.lessons.filter((lesson) => lesson.date === date)],
    closures: [
      ...day.closures,
      ...moves.duties
        .filter((duty) => dutyRunsOn(duty, date))
        .flatMap((duty) => duty.times.filter((at) => at.dayOfWeek === weekday).map((at): PersonClosure => ({ span: liftWindow(date, at.startTime, at.endTime, timezone), kind: 'DUTY', label: duty.label }))),
    ],
    supervision: [
      ...(day.supervision ?? []),
      ...moves.passes.filter((pass) => pass.dayOfWeek === weekday && dutyRunsOn(pass, date)).map((pass, index) => ({ id: `moves:${index}`, date, ...liftWindow(date, pass.startTime, pass.endTime, timezone) })),
    ],
  };
}

/** A clash as the page names it; a lesson's names are read afterwards, for all of them at once. */
type Found = HandoverConflict & { lessonId?: string };

/** What of the day stands in a sitting. The verdict is teacherFreeFor's alone (exam-availability.ts, the question the exam page asks); this only says what it found. */
function inTheWay(day: PersonDay, slot: SlotSpan, affected: ReadonlySet<string>, timezone: string): Found[] {
  const dayOfWeek = weekdayOf(slot.date);
  // A time that does not begin and end on one date (a whole day, an absence of a week) is said without its clock.
  const times = (span: Span): { startTime?: string; endTime?: string } => {
    const [from, to] = [new Date(span.start), new Date(span.end)];
    return localDateOf(from, timezone) === localDateOf(to, timezone) ? { startTime: wall(from, timezone).clock, endTime: wall(to, timezone).clock } : {};
  };
  const at = (span: Span) => ({ dayOfWeek, startDate: slot.date, ...times(span) });
  const hit = (span: Span): boolean => overlaps(span, slot);
  // At another school: the school's name and the sitting's own time. The times there are never said (common/other-school-day.ts).
  const away = (day.elsewhere ?? []).filter(hit);
  return [
    ...day.absences.filter(hit).map((span): Found => ({ kind: 'ABSENT', ...at(span) })),
    ...lessonsBesideExam(day, slot.date, affected)
      .filter((lesson) => holdsTime(lesson) && hit(lesson))
      .map((lesson): Found => ({ kind: 'LESSON', lessonId: lesson.id, ...at(lesson) })),
    ...(day.supervision ?? []).filter(hit).map((pass): Found => ({ kind: 'SUPERVISION', ...at(pass) })),
    ...day.closures.filter((closure) => hit(closure.span)).map((closure): Found => (closure.kind === 'DUTY' ? { kind: 'DUTY', label: closure.label ?? '', ...at(closure.span) } : { kind: 'UNAVAILABLE', ...at(closure.span) })),
    ...day.bookings.filter(hit).map((span): Found => ({ kind: 'BOOKED', ...at(span) })),
    ...(away.length > 0 ? [{ kind: 'OTHER_SCHOOL' as const, label: schoolNames(away), ...at(slot) }] : []),
    ...(poolNotDeclared(day, slot) ? [{ kind: 'NOT_DECLARED' as const, ...at(slot) }] : []),
  ];
}

const calledOf = (conflict: HandoverConflict): string => conflict.label ?? `${conflict.groupName ?? ''} ${conflict.subjectName ?? ''}`;

/** The kinds in the order they are said, as inTheWay gives them after the other sittings; a duty's time and a closed one are said together. */
const RANK: Partial<Record<HandoverConflict['kind'], number>> = { EXAM: 0, ABSENT: 1, LESSON: 2, OTHER_SCHOOL: 2, SUPERVISION: 3, DUTY: 4, UNAVAILABLE: 4, BOOKED: 5, NOT_DECLARED: 6 };

/** What stands in one sitting: by kind, then by hour and name. The database's rows come in no order, and the list is a sentence. */
const inOrder = (a: HandoverConflict, b: HandoverConflict): number =>
  (RANK[a.kind] ?? 0) - (RANK[b.kind] ?? 0) || (a.startTime ?? '').localeCompare(b.startTime ?? '') || compareNames(calledOf(a), calledOf(b));

/**
 * The booked sittings from the date that the successor cannot watch, each with what is in the way. The question is the exam page's own (readTeacherDays and teacherFreeFor, as
 * exam-planner.service.ts applyOne asks it), so a handover names nobody the page would refuse; beside it, another sitting they already watch at that time is said by its name. A sitting
 * with no booking has no time yet, and the planner asks everything when it books.
 */
async function examBusyOf(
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
    moves?: () => Promise<RunMoves>;
  },
): Promise<Map<string, HandoverConflict[]>> {
  const out = new Map<string, HandoverConflict[]>();
  const timeOf = (row: Invigilation) => (row.sitting.bookingId === null ? undefined : args.times.get(row.sitting.bookingId));
  const ahead = args.invigilations.flatMap((row) => {
    const span = row.teacherId === args.fromId ? timeOf(row) : undefined;
    if (!span) return [];
    const date = localDateOf(span.startsAt, args.timezone);
    return date < args.fromDate ? [] : [{ row, span, date }];
  });
  if (ahead.length === 0) return out;
  const moves = await args.moves?.();
  const groups = await loadGroupFacts(tx, args.academicYearId);
  const homes = await memberHomes(tx, groups.filter((group) => group.kind === 'TEACHING_GROUP').map((group) => group.id));
  const standing = new Set(groups.map((group) => group.id));
  // Read here and not with the invigilators: a relation in that select is a statement of its own also where nothing is booked.
  const named = await tx.examGroup.findMany({ where: { examId: { in: [...new Set(ahead.map((entry) => entry.row.examId))] } }, select: { examId: true, studentGroupId: true } });
  const days = await readTeacherDays(tx, args.schoolId, [args.toId], [...new Set(ahead.map((entry) => entry.date))].sort(), args.timezone, args.academicYearId);
  const found = new Map<string, Found[]>();
  for (const { row, span, date } of ahead) {
    const read = days.get(date)?.get(args.toId);
    if (!read) continue;
    const day = dayWithMoves(read, date, moves, args.timezone);
    const slot: SlotSpan = { date, start: span.startsAt.getTime(), end: span.endsAt.getTime() };
    const affected = new Set(expandNamedGroups(named.flatMap((group) => (group.examId === row.examId && standing.has(group.studentGroupId) ? [group.studentGroupId] : [])), groups, homes));
    const sittings = args.invigilations.flatMap((other): Found[] => {
      const held = other.teacherId === args.toId && other.examId !== row.examId ? timeOf(other) : undefined;
      if (!held || !(held.startsAt < span.endsAt && span.startsAt < held.endsAt)) return [];
      return [{ kind: 'EXAM', label: other.sitting.exam.name, dayOfWeek: weekdayOf(date), startDate: date, startTime: wall(held.startsAt, args.timezone).clock, endTime: wall(held.endsAt, args.timezone).clock }];
    });
    if (sittings.length === 0 && teacherFreeFor(day, slot, affected)) continue;
    const said = [...sittings, ...inTheWay(day, slot, affected, args.timezone)];
    found.set(row.examId, said.length > 0 ? said : [{ kind: 'UNAVAILABLE', dayOfWeek: weekdayOf(date), startDate: date }]);
  }
  const lessonIds = [...new Set([...found.values()].flat().flatMap((entry) => (entry.lessonId ? [entry.lessonId] : [])))];
  const lessons = lessonIds.length === 0 ? [] : await tx.calendarLesson.findMany({ where: { id: { in: lessonIds } }, select: { id: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } } });
  const names = new Map(lessons.map((lesson) => [lesson.id, { subjectName: lesson.subject.name, groupName: lesson.studentGroup.name }]));
  for (const [examId, said] of found) out.set(examId, said.map(({ lessonId, ...conflict }) => ({ ...conflict, ...(lessonId ? names.get(lessonId) : {}) })).sort(inOrder));
  return out;
}

/** The select both askers read the invigilators by. */
const INVIGILATION = {
  teacherId: true,
  examId: true,
  roomId: true,
  sitting: {
    select: {
      bookingId: true,
      exam: { select: { name: true, windowFrom: true, windowTo: true, activity: { select: { removedAt: true, batch: { select: { reversedAt: true } } } } } },
    },
  },
} satisfies Prisma.ExamInvigilatorSelect;

const sittingTimes = async (tx: PrismaClient, rows: ReadonlyArray<{ sitting: { bookingId: string | null } }>) => {
  const bookingIds = [...new Set(rows.flatMap((row) => (row.sitting.bookingId ? [row.sitting.bookingId] : [])))];
  const bookings = bookingIds.length === 0 ? [] : await tx.roomBooking.findMany({ where: { id: { in: bookingIds } }, select: { id: true, startsAt: true, endsAt: true } });
  return new Map(bookings.map((booking) => [booking.id, booking]));
};

/** Which of `examIds`, watched by `holderId`, `toId` could not be given now, by the same question as Pröva's: what *Ångra allt* asks before it gives a vakt back. */
export async function busyToTakeBack(
  tx: PrismaClient,
  args: { schoolId: string; academicYearId: string; holderId: string; toId: string; fromDate: string; timezone: string; examIds: readonly string[] },
): Promise<Map<string, HandoverConflict[]>> {
  const rows = await tx.examInvigilator.findMany({ where: { teacherId: { in: [args.holderId, args.toId] }, sitting: { exam: { academicYearId: args.academicYearId } } }, select: INVIGILATION });
  const asked = new Set(args.examIds);
  const invigilations = rows.filter((row) => row.teacherId !== args.holderId || asked.has(row.examId));
  return examBusyOf(tx, { schoolId: args.schoolId, academicYearId: args.academicYearId, invigilations, fromId: args.holderId, toId: args.toId, fromDate: args.fromDate, timezone: args.timezone, times: await sittingTimes(tx, invigilations) });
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

/** Every exam of the year the leaving teacher watches whose window has not closed before the date, by exam (a teacher watches one room of an exam), in the order they are written. */
export async function readExamFacts(
  tx: PrismaClient,
  args: {
    schoolId: string;
    academicYearId: string;
    fromId: string;
    toId: string;
    fromDate: string;
    timezone: string;
    /** Pröva's: what the run will have given the successor when it asks. Asked only where there is a booked sitting to judge. */
    moves?: () => Promise<RunMoves>;
  },
): Promise<ExamFact[]> {
  const rows = await tx.examInvigilator.findMany({
    where: { teacherId: { in: [args.fromId, args.toId] }, sitting: { exam: { academicYearId: args.academicYearId, windowTo: { gte: new Date(`${args.fromDate}T00:00:00.000Z`) } } } },
    select: INVIGILATION,
  });
  const mine = rows.filter((row) => row.teacherId === args.fromId);
  if (mine.length === 0) return [];
  const times = await sittingTimes(tx, rows);
  const theirs = new Set(rows.filter((row) => row.teacherId === args.toId).map((row) => row.examId));
  const conflicts = await examBusyOf(tx, { schoolId: args.schoolId, academicYearId: args.academicYearId, invigilations: rows, fromId: args.fromId, toId: args.toId, fromDate: args.fromDate, timezone: args.timezone, times, moves: args.moves });
  const successorCannot = (await markedIds(tx, args.schoolId)).has(args.toId);
  const facts = mine.map((row): ExamFact => {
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
  // A sitting by its date, one not booked by where its window starts.
  return facts.sort((a, b) => (a.date ?? a.windowFrom).localeCompare(b.date ?? b.windowFrom) || compareNames(a.name, b.name) || a.examId.localeCompare(b.examId));
}

/**
 * The rows of the calendar that follow an exam `teacherId` invigilates: the exam's activity wrote them and they follow its teachers (activity-replacements.ts), so the other steps
 * leave them alone. A row of another exam's that they stand on as vikarie, or were added to by hand, is counted and taken as any other row.
 */
export const notTheirExamsRow = (teacherId: string): Prisma.CalendarLessonWhereInput => ({
  NOT: { activityLinks: { some: { activity: { exams: { some: { sittings: { some: { invigilators: { some: { teacherId } } } } } } } } } },
});
