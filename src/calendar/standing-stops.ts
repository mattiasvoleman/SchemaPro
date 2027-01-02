import type { PrismaClient } from '@prisma/client';
import { DATE_LESSON_ORDER, DATE_LESSON_SELECT, directReadsOf, type DatedContext, type DatedReads } from '../class-teacher/dated-conflicts';
import type { GradeNumbering } from '../common/grade-numbering';
import { timeOfDayInZone } from '../common/utils/time';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { ConflictReads } from './conflict-reads';
import { judgeDayMove, readMovingLesson, type DayMoveStop, type DayMoveTarget, type MovingLesson } from './day-move-rules';
import type { MasterLessonsService } from './master-lessons.service';

/** A lesson and what stands against the time and the room it has. */
export interface LessonStops {
  lessonId: string;
  status: string;
  stops: DayMoveStop[];
  /** A teacher of the lesson is absent when it is held (the move's BECOMES_OPEN): reinstated, it is an open pass until a vikarie is put on it. */
  open?: true;
}

/** What a lesson that was never moved for its date already met in the published schedule, when the judge finds it where the lesson stands. */
const STOOD_SO: ReadonlySet<DayMoveStop['kind']> = new Set(['CHANGEOVER', 'GRADE_RULE']);

/** Where the lesson stands now, said as a move to it is said: what the judge of a date is asked. */
export function placeOf(lesson: MovingLesson): DayMoveTarget {
  const time = (instant: Date): string => timeOfDayInZone(instant, lesson.timezone).toISOString().slice(11, 16);
  return { date: lesson.date, startTime: time(lesson.startsAt), endTime: time(lesson.endsAt), roomId: lesson.roomId };
}

/** What the clash rule and the board read a year through (as the klasslärare's engine builds it). */
export async function dayMoveContextOf(tx: PrismaClient, masters: MasterLessonsService, academicYearId: string): Promise<DatedContext> {
  const year = await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { gradeNumbering: true } });
  return {
    masters,
    basis: await rostersOfYear(tx, { role: 'SCHOOL_ADMIN' }, academicYearId),
    gradeNumbering: (year?.gradeNumbering ?? 'NIOARIG') as GradeNumbering,
  };
}

/**
 * The move's judge asked about lessons WHERE THEY STAND: a moved lesson that something has come to stand against, and a cancelled one that is, or has just been, reinstated. Only
 * the stops: a ramtid or a lunch is not said of a time the lesson already has, and neither is a changeover or a rule for the year of a lesson that has not been moved for its date
 * (it stood so in the published schedule; an extra lesson, G6, never did). A lesson that has ended is not asked about, and one with nothing against it and all its teachers there is not answered.
 *
 * A date's lessons, what the clash rule reads and each year's pupils are read once for all of them: the caller writes nothing between the first and the last.
 */
export async function standingStopsIn(tx: PrismaClient, masters: MasterLessonsService, schoolId: string, lessonIds: readonly string[], now: Date): Promise<LessonStops[]> {
  const days = new Map<string, ReturnType<DatedReads['lessonsOfDate']>>();
  const reads: DatedReads = {
    ...directReadsOf(tx, schoolId),
    conflictReads: new ConflictReads(),
    lessonsOfDate: async (date, lessonId) => {
      let rows = days.get(date);
      if (!rows) {
        rows = tx.calendarLesson.findMany({
          where: { schoolId, date: new Date(`${date}T00:00:00.000Z`), status: { in: ['SCHEDULED', 'COMPLETED'] } },
          select: DATE_LESSON_SELECT,
          orderBy: DATE_LESSON_ORDER,
        });
        days.set(date, rows);
      }
      return (await rows).filter((row) => row.id !== lessonId);
    },
  };
  const contexts = new Map<string, DatedContext>();
  const found: LessonStops[] = [];
  for (const id of lessonIds) {
    const lesson = await readMovingLesson(tx, id, now);
    if (!lesson || lesson.schoolId !== schoolId || lesson.endsAt <= now) continue;
    const context = contexts.get(lesson.academicYearId) ?? (await dayMoveContextOf(tx, masters, lesson.academicYearId));
    contexts.set(lesson.academicYearId, context);
    const { stops, notices } = await judgeDayMove(tx, context, lesson, placeOf(lesson), reads);
    const said = lesson.movedFrom === null && !lesson.added ? stops.filter((stop) => !STOOD_SO.has(stop.kind)) : stops;
    const open = notices.includes('BECOMES_OPEN');
    if (said.length > 0 || open) found.push({ lessonId: id, status: lesson.status, stops: said, ...(open ? { open: true as const } : {}) });
  }
  return found;
}
