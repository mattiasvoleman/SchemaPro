import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import type { ConflictView } from '../class-teacher/class-teacher.types';
import { datedConflicts, directReadsOf, localMinutes, type DatedContext, type DatedPlacement, type DatedReads, type DateLessonRow } from '../class-teacher/dated-conflicts';
import { zonedTimeToUtc } from '../common/utils/time';
import { otherSchoolClashes, type BusyLesson, type LoanWindow } from '../publication/other-school-clashes';
import { boardCodeOf, type BoardCode, type BoardFacts } from '../swaps/board-rules';
import type { SwapSlot } from '../swaps/swap-types';
import { isExemptable, type ExemptableRule } from './lesson-exemption';
import { corridorOfYear } from './lesson-judge';
import type { MasterLessonConflict, MasterLessonsService } from './master-lessons.service';
import { isoWeekday } from './publish-days';

/**
 * A LESSON MOVED FOR ITS DAY BY THE SCHEDULER (V1b): what stops the move, what may be passed with Flytta ändå, and what is only said. The preview and the write both ask this, so that the
 * two cannot say different things.
 *
 * The rules are the ones a hand move on the board is held to, asked of one date: datedConflicts (the klasslärare's move), the corridor between two lessons and the day's edge (the board's),
 * every rule of the board that is broken and not only the first, and the other schools of the huvudman (which the klasslärare's frame refuses before datedConflicts is ever asked).
 * FRAME and LUNCH may be passed, as Undantag med flit passes them; nothing else may.
 */

export interface DayMoveTarget {
  /** YYYY-MM-DD, on the school's clock. */
  date: string;
  /** HH:MM, on the school's clock. */
  startTime: string;
  endTime: string;
  roomId: string | null;
}

/** The lesson as it stands, with what of it decides whether it may be moved at all. */
export interface MovingLesson {
  id: string;
  schoolId: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  status: string;
  /** YYYY-MM-DD. */
  date: string;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
  /** Where it stood before its first move (moved-from.ts), or null. */
  movedFrom: { startsAt: Date; endsAt: Date } | null;
  timezone: string;
  /** The läsår of its class, YYYY-MM-DD, both days counted. */
  year: { startDate: string; endDate: string };
  teachers: ReadonlyArray<{ teacherId: string; role: 'LEAD' | 'ASSISTANT' | 'SUBSTITUTE' }>;
  extraGroupIds: readonly string[];
  participantIds: readonly string[];
  /** Pupils moved for the day to or from it (LessonPupilMoves). */
  pupilMoves: number;
  /** Vikarie requests about it that are still waiting for an answer. */
  openCoverRequests: number;
  /** A replacement lesson of an activity (ScheduleActivityLessons). */
  activityLesson: boolean;
}

export type DayMoveRefusal = 'NOT_SCHEDULED' | 'END_BEFORE_START' | 'STARTED' | 'NOT_A_SCHOOL_DAY' | 'OTHER_WEEK' | 'OUTSIDE_YEAR' | 'NOTHING_CHANGES' | 'PUPIL_MOVED' | 'COVER_REQUEST' | 'ACTIVITY';

export interface DayMoveStop {
  kind: ConflictView['kind'] | 'OTHER_SCHOOL' | 'SUBSTITUTE_ABSENT';
  other?: ConflictView['other'];
  /** OTHER_SCHOOL: what the two schools share, and the other schools by name (none for a borrowed room outside its window). */
  resource?: 'TEACHER' | 'ROOM';
  schools?: string[];
}

/**
 * BECOMES_OPEN: a teacher of the lesson is absent at the new time. LEAVES_ABSENCE: the lesson leaves an absence; what was decided about it for that absence stands (a
 * vikarie stays on the lesson, and the ordinary teacher comes back when the decision is undone on the cover board).
 * REGULAR_TEACHER_BUSY: a teacher a decision has taken off the lesson has another lesson then, so the decision cannot be undone while it stands there. SUPERVISION: a teacher
 * of the lesson has rastvakt then.
 */
export type DayMoveNotice = 'BECOMES_OPEN' | 'LEAVES_ABSENCE' | 'REGULAR_TEACHER_BUSY' | 'SUPERVISION';

export interface DayMoveVerdict {
  stops: DayMoveStop[];
  rules: ExemptableRule[];
  notices: DayMoveNotice[];
}

/** The rules broken that the request has not accepted. */
export const unacceptedRules = (rules: readonly ExemptableRule[], accepted: readonly ExemptableRule[] | undefined): ExemptableRule[] => rules.filter((rule) => !accepted?.includes(rule));

const mondayOf = (date: string): string => {
  const monday = new Date(`${date}T00:00:00.000Z`);
  monday.setUTCDate(monday.getUTCDate() - (isoWeekday(date) - 1));
  return monday.toISOString().slice(0, 10);
};

export const targetSpan = (target: DayMoveTarget, timezone: string): { startsAt: Date; endsAt: Date } => ({
  startsAt: zonedTimeToUtc(target.date, target.startTime, timezone),
  endsAt: zonedTimeToUtc(target.date, target.endTime, timezone),
});

/** Why the lesson is not moved there at all, whatever stands at the new time, or null. */
export function dayMoveRefusal(lesson: MovingLesson, target: DayMoveTarget, now: Date): DayMoveRefusal | null {
  if (lesson.status !== 'SCHEDULED') return 'NOT_SCHEDULED';
  if (target.endTime <= target.startTime) return 'END_BEFORE_START';
  const { startsAt, endsAt } = targetSpan(target, lesson.timezone);
  if (lesson.startsAt <= now || startsAt <= now) return 'STARTED';
  if (isoWeekday(target.date) > 5) return 'NOT_A_SCHOOL_DAY';
  // Back to where it stood is always the same move undone, whatever week that was.
  const back = lesson.movedFrom !== null && startsAt.getTime() === lesson.movedFrom.startsAt.getTime() && endsAt.getTime() === lesson.movedFrom.endsAt.getTime();
  if (!back && mondayOf(target.date) !== mondayOf(lesson.date)) return 'OTHER_WEEK';
  if (!back && (target.date < lesson.year.startDate || target.date > lesson.year.endDate)) return 'OUTSIDE_YEAR';
  // A change of the room alone is Byt sal's.
  if (startsAt.getTime() === lesson.startsAt.getTime() && endsAt.getTime() === lesson.endsAt.getTime()) return 'NOTHING_CHANGES';
  if (lesson.pupilMoves > 0) return 'PUPIL_MOVED';
  if (lesson.openCoverRequests > 0) return 'COVER_REQUEST';
  if (lesson.activityLesson) return 'ACTIVITY';
  return null;
}

export async function readMovingLesson(tx: PrismaClient, id: string, now: Date): Promise<MovingLesson | null> {
  const lesson = await tx.calendarLesson.findUnique({
    where: { id },
    select: {
      id: true,
      schoolId: true,
      status: true,
      date: true,
      startsAt: true,
      endsAt: true,
      roomId: true,
      subjectId: true,
      studentGroupId: true,
      movedFromStartsAt: true,
      movedFromEndsAt: true,
      school: { select: { timezone: true } },
      studentGroup: { select: { academicYearId: true, academicYear: { select: { startDate: true, endDate: true } } } },
      teachers: { select: { teacherId: true, role: true } },
      extraGroups: { select: { studentGroupId: true } },
      participants: { select: { studentId: true } },
      movesFrom: { select: { studentId: true } },
      movesTo: { select: { studentId: true } },
      activityLinks: { select: { activityId: true } },
    },
  });
  if (!lesson) return null;
  const openCoverRequests = await tx.coverRequestLesson.count({ where: { calendarLessonId: id, open: true, request: { status: 'OPEN', expiresAt: { gt: now } } } });
  return {
    id: lesson.id,
    schoolId: lesson.schoolId,
    academicYearId: lesson.studentGroup.academicYearId,
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    status: lesson.status,
    date: lesson.date.toISOString().slice(0, 10),
    startsAt: lesson.startsAt,
    endsAt: lesson.endsAt,
    roomId: lesson.roomId,
    movedFrom: lesson.movedFromStartsAt && lesson.movedFromEndsAt ? { startsAt: lesson.movedFromStartsAt, endsAt: lesson.movedFromEndsAt } : null,
    timezone: lesson.school.timezone,
    year: { startDate: day(lesson.studentGroup.academicYear.startDate), endDate: day(lesson.studentGroup.academicYear.endDate) },
    teachers: lesson.teachers,
    extraGroupIds: lesson.extraGroups.map((row) => row.studentGroupId),
    participantIds: lesson.participants.map((row) => row.studentId),
    pupilMoves: lesson.movesFrom.length + lesson.movesTo.length,
    openCoverRequests,
    activityLesson: lesson.activityLinks.length > 0,
  };
}

const NO_SITTINGS: BoardFacts['sittings'] = new Map();

/** Every rule of the board broken at `slot`: boardCodeOf names the first only, so each is asked with the facts of the others taken away. */
export function everyBoardCode(facts: BoardFacts, groups: readonly string[], slot: SwapSlot): BoardCode[] {
  return [
    boardCodeOf({ ...facts, sittings: NO_SITTINGS, gradeRules: [] }, groups, slot),
    boardCodeOf({ ...facts, frames: [], gradeRules: [] }, groups, slot),
    boardCodeOf({ ...facts, frames: [], sittings: NO_SITTINGS }, groups, slot),
  ].filter((code): code is BoardCode => code !== null);
}

const clock = (instant: Date, timezone: string): string => {
  const minutes = localMinutes(instant, timezone);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

const BOARD_KINDS: ReadonlySet<DayMoveStop['kind']> = new Set(['FRAME', 'LUNCH', 'GRADE_RULE']);

/** The stops and the rules of the new time, without what the other schools and the absences say. */
async function clashesAt(tx: PrismaClient, context: DatedContext, placement: DatedPlacement, reads: DatedReads): Promise<{ stops: DayMoveStop[]; codes: BoardCode[] }> {
  const rows = new Map<string, DateLessonRow>();
  const facts: BoardFacts[] = [];
  const corridorOnly: MasterLessonConflict[] = [];
  // The clash rule as the board asks it, with the corridor: a hit the corridor alone makes is told apart, so that two lessons that meet by the clock are still named for what they share.
  const corridor = corridorOfYear(tx, { academicYearId: placement.academicYearId, schoolId: placement.schoolId, basis: context.basis, gradeNumbering: context.gradeNumbering });
  const masters = {
    findConflicts: async (...[client, basis, lesson, candidate, options]: Parameters<MasterLessonsService['findConflicts']>) => {
      const hits = await context.masters.findConflicts(client, basis, lesson, candidate, { ...options, corridor });
      corridorOnly.push(...hits.filter((hit) => hit.corridorMinutes !== undefined));
      return hits.filter((hit) => hit.corridorMinutes === undefined);
    },
  } as unknown as MasterLessonsService;
  const watched: DatedReads = {
    ...reads,
    lessonsOfDate: async (date, lessonId) => {
      const found = await reads.lessonsOfDate(date, lessonId);
      for (const row of found) rows.set(row.id, row);
      return found;
    },
    boardFacts: async (input) => {
      const found = await reads.boardFacts(input);
      facts.push(found);
      return found;
    },
  };

  // The clash rule holds two teachers of a candidate: a third and a fourth are asked after them, two at a time.
  const stops: DayMoveStop[] = [];
  for (let at = 0; at === 0 || at < placement.teacherIds.length; at += 2) {
    const found = await datedConflicts(tx, { ...context, masters }, { ...placement, teacherIds: placement.teacherIds.slice(at, at + 2) }, watched);
    // A third teacher's own answers: another lesson and their closures, weekly or for the date. The rest is the lesson's and was said by the first round.
    stops.push(...found.filter((view) => !BOARD_KINDS.has(view.kind) && (at === 0 || view.kind === 'TEACHER' || view.kind === 'AVAILABILITY')));
  }
  for (const hit of corridorOnly) {
    if (hit.kind === 'DAY') {
      stops.push({ kind: 'DAY' });
      continue;
    }
    const other = hit.masterLessonId ? rows.get(hit.masterLessonId) : undefined;
    stops.push({
      kind: 'CHANGEOVER',
      ...(other
        ? { other: { className: other.studentGroup.name, subjectName: other.subject.name, date: placement.date, start: clock(other.startsAt, placement.timezone), end: clock(other.endsAt, placement.timezone) } }
        : {}),
    });
  }

  const slot: SwapSlot = { dayOfWeek: isoWeekday(placement.date), startMinutes: localMinutes(placement.startsAt, placement.timezone), endMinutes: localMinutes(placement.endsAt, placement.timezone) };
  const codes = facts[0] ? everyBoardCode(facts[0], [placement.studentGroupId, ...placement.extraGroupIds], slot) : [];
  return { stops, codes };
}

const day = (value: Date): string => value.toISOString().slice(0, 10);
const timeText = (value: Date): string => value.toISOString().slice(11, 16);

/** A shared teacher busy at the other school (the walk counted), a room lent out, or a borrowed one outside its window: the publish's rule (other-school-clashes.ts), asked of the one date. */
async function otherSchoolStops(tx: PrismaClient, lesson: MovingLesson, target: DayMoveTarget): Promise<DayMoveStop[]> {
  const siblings = await tx.$queryRaw<Array<{ school_id: string; name: string }>>(Prisma.sql`SELECT school_id, name FROM app.sibling_schools()`);
  const loans = await tx.roomLoan.findMany({
    select: { id: true, status: true, ownerSchoolId: true, borrowerSchoolId: true, roomId: true, localRoomId: true, dayOfWeek: true, startTime: true, endTime: true, startDate: true, endDate: true },
  });
  if (siblings.length === 0 && loans.length === 0) return [];
  const rows = siblings.length === 0 ? [] : await tx.$queryRaw<
    Array<{ teacher_id: string; school_id: string; day_of_week: number; start_time: Date; end_time: Date; recurrence: LessonRecurrence; start_date: Date; end_date: Date; travel_minutes: number | null }>
  >(Prisma.sql`SELECT teacher_id, school_id, day_of_week, start_time, end_time, recurrence, start_date, end_date, travel_minutes
                 FROM app.shared_teacher_busy(${target.date}::date, ${target.date}::date)`);

  const busy: BusyLesson[] = rows.map((row) => ({
    teacherId: row.teacher_id,
    schoolId: row.school_id,
    dayOfWeek: row.day_of_week,
    startTime: timeText(row.start_time),
    endTime: timeText(row.end_time),
    recurrence: row.recurrence,
    startDate: day(row.start_date),
    endDate: day(row.end_date),
    travelMinutes: row.travel_minutes,
  }));
  const windowOf = (loan: (typeof loans)[number], roomId: string, otherSchool: string): LoanWindow => ({
    loanId: loan.id,
    roomId,
    schoolId: otherSchool,
    dayOfWeek: loan.dayOfWeek,
    startTime: timeText(loan.startTime),
    endTime: timeText(loan.endTime),
    startDate: day(loan.startDate),
    endDate: day(loan.endDate),
  });
  const approved = loans.filter((loan) => loan.status === 'APPROVED');
  const mine = loans.flatMap((loan) => (loan.borrowerSchoolId === lesson.schoolId && loan.localRoomId !== null ? [{ ...loan, localRoomId: loan.localRoomId }] : []));

  const clashes = otherSchoolClashes({
    lessons: [
      {
        id: lesson.id,
        teacherIds: lesson.teachers.map((row) => row.teacherId),
        roomId: target.roomId,
        dayOfWeek: isoWeekday(target.date),
        startTime: target.startTime,
        endTime: target.endTime,
        recurrence: 'ALL_WEEKS',
        startDate: target.date,
        endDate: target.date,
      },
    ],
    busy,
    lent: approved.filter((loan) => loan.ownerSchoolId === lesson.schoolId).map((loan) => windowOf(loan, loan.roomId, loan.borrowerSchoolId)),
    borrowed: mine.filter((loan) => loan.status === 'APPROVED').map((loan) => windowOf(loan, loan.localRoomId, loan.ownerSchoolId)),
    localRoomIds: new Set(mine.map((loan) => loan.localRoomId)),
  });

  const names = new Map(siblings.map((row) => [row.school_id, row.name]));
  const named = (ids: readonly string[]): string[] => [...new Set(ids.flatMap((id) => names.get(id) ?? []))].sort((a, b) => a.localeCompare(b, 'sv'));
  return clashes.map((clash): DayMoveStop => ({
    kind: 'OTHER_SCHOOL',
    resource: clash.kind === 'TEACHER' ? 'TEACHER' : 'ROOM',
    schools: named(clash.kind === 'TEACHER' ? clash.busies.map((row) => row.schoolId) : clash.kind === 'LENT_ROOM' ? clash.windows.map((window) => window.schoolId) : []),
  }));
}

/** What the teachers' absences say of the move: a substitute absent at the new time stops it; the rest is said. */
async function absencesOf(tx: PrismaClient, lesson: MovingLesson, to: { startsAt: Date; endsAt: Date }): Promise<{ stops: DayMoveStop[]; notices: DayMoveNotice[] }> {
  const meets = (absence: { startsAt: Date; endsAt: Date }, span: { startsAt: Date; endsAt: Date }): boolean => absence.startsAt < span.endsAt && absence.endsAt > span.startsAt;
  const teacherIds = lesson.teachers.map((row) => row.teacherId);
  const absences =
    teacherIds.length === 0
      ? []
      : await tx.teacherAbsence.findMany({
          where: {
            status: 'ACTIVE',
            userId: { in: teacherIds },
            OR: [
              { startsAt: { lt: to.endsAt }, endsAt: { gt: to.startsAt } },
              { startsAt: { lt: lesson.endsAt }, endsAt: { gt: lesson.startsAt } },
            ],
          },
          select: { userId: true, startsAt: true, endsAt: true },
        });
  const decisions = await tx.teacherAbsenceCover.findMany({ where: { calendarLessonId: lesson.id }, select: { absenceId: true, absentTeacherId: true } });
  const decidedFor =
    decisions.length === 0 ? [] : await tx.teacherAbsence.findMany({ where: { id: { in: decisions.map((row) => row.absenceId) }, status: 'ACTIVE' }, select: { startsAt: true, endsAt: true } });

  const substitutes = new Set(lesson.teachers.filter((row) => row.role === 'SUBSTITUTE').map((row) => row.teacherId));
  const there = absences.filter((absence) => meets(absence, to));
  const left = absences.some((absence) => meets(absence, lesson) && !there.some((other) => other.userId === absence.userId));
  const decided = decidedFor.some((absence) => !meets(absence, to));
  // A teacher a decision has taken off comes back by undoing it, which the cover board refuses while they teach elsewhere then (COVER_UNDO_CLASH).
  const takenOff = [...new Set(decisions.map((row) => row.absentTeacherId).filter((id) => !teacherIds.includes(id)))];
  const busy =
    takenOff.length > 0 &&
    Boolean(
      await tx.calendarLesson.findFirst({
        where: { schoolId: lesson.schoolId, id: { not: lesson.id }, status: { in: ['SCHEDULED', 'COMPLETED'] }, startsAt: { lt: to.endsAt }, endsAt: { gt: to.startsAt }, teachers: { some: { teacherId: { in: takenOff } } } },
        select: { id: true },
      }),
    );
  return {
    stops: there.some((absence) => substitutes.has(absence.userId)) ? [{ kind: 'SUBSTITUTE_ABSENT' }] : [],
    notices: [
      ...(there.some((absence) => !substitutes.has(absence.userId)) ? (['BECOMES_OPEN'] as const) : []),
      ...(left || decided ? (['LEAVES_ABSENCE'] as const) : []),
      ...(busy ? (['REGULAR_TEACHER_BUSY'] as const) : []),
    ],
  };
}

/**
 * Whether a teacher of the lesson has rastvakt then: a pass of their own that runs that date and that no decision of the date has relieved them of, or one they have taken as
 * vikarie. The cover board's reading (cover-context.ts), of the one date. Said and not stopped: a pass can be swapped.
 */
async function hasRastvakt(tx: PrismaClient, lesson: MovingLesson, target: DayMoveTarget, span: { startsAt: Date; endsAt: Date }): Promise<boolean> {
  const teacherIds = lesson.teachers.map((row) => row.teacherId);
  if (teacherIds.length === 0) return false;
  const date = new Date(`${target.date}T00:00:00.000Z`);
  const weekday = isoWeekday(target.date);
  const passes = await tx.supervisionShift.findMany({
    where: {
      OR: [
        { userId: { in: teacherIds }, academicYearId: lesson.academicYearId, dayOfWeek: weekday },
        { covers: { some: { date, decision: 'SUBSTITUTE', substituteId: { in: teacherIds } } } },
      ],
    },
    select: { id: true, userId: true, academicYearId: true, dayOfWeek: true, startTime: true, endTime: true, validFrom: true, validTo: true },
  });
  if (passes.length === 0) return false;
  const decided = await tx.supervisionCover.findMany({ where: { shiftId: { in: passes.map((pass) => pass.id) }, date }, select: { shiftId: true, decision: true, substituteId: true, startsAt: true, endsAt: true } });
  const own = passes.some(
    (pass) =>
      teacherIds.includes(pass.userId) &&
      pass.academicYearId === lesson.academicYearId &&
      pass.dayOfWeek === weekday &&
      (!pass.validFrom || day(pass.validFrom) <= target.date) &&
      (!pass.validTo || day(pass.validTo) >= target.date) &&
      timeText(pass.startTime) < target.endTime &&
      target.startTime < timeText(pass.endTime) &&
      !decided.some((row) => row.shiftId === pass.id),
  );
  const taken = decided.some((row) => row.decision === 'SUBSTITUTE' && row.substituteId !== null && teacherIds.includes(row.substituteId) && row.startsAt < span.endsAt && span.startsAt < row.endsAt);
  return own || taken;
}

const unlike = (stops: readonly DayMoveStop[]): DayMoveStop[] => [...new Map(stops.map((stop) => [JSON.stringify(stop), stop])).values()];

/** Everything the new time is held to. The caller has asked dayMoveRefusal first; a write holds the lesson's lock. Reads; writes nothing. */
export async function judgeDayMove(tx: PrismaClient, context: DatedContext, lesson: MovingLesson, target: DayMoveTarget, reads: DatedReads = directReadsOf(tx, lesson.schoolId)): Promise<DayMoveVerdict> {
  const span = targetSpan(target, lesson.timezone);
  const placement: DatedPlacement = {
    lessonId: lesson.id,
    academicYearId: lesson.academicYearId,
    schoolId: lesson.schoolId,
    subjectId: lesson.subjectId,
    date: target.date,
    ...span,
    roomId: target.roomId,
    studentGroupId: lesson.studentGroupId,
    teacherIds: lesson.teachers.map((row) => row.teacherId),
    extraGroupIds: lesson.extraGroupIds,
    participantIds: lesson.participantIds,
    timezone: lesson.timezone,
  };
  const clashes = await clashesAt(tx, context, placement, reads);
  const elsewhere = await otherSchoolStops(tx, lesson, target);
  const absences = await absencesOf(tx, lesson, span);
  const rastvakt = await hasRastvakt(tx, lesson, target, span);
  return {
    stops: unlike([...clashes.stops, ...clashes.codes.filter((code) => !isExemptable(code)).map((code): DayMoveStop => ({ kind: code })), ...elsewhere, ...absences.stops]),
    rules: clashes.codes.filter(isExemptable),
    notices: [...absences.notices, ...(rastvakt ? (['SUPERVISION'] as const) : [])],
  };
}
