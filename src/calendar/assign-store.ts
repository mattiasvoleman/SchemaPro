import type { AccessChannel } from '../access-log/access-log';
import type { SiteMap } from '../common/site-travel';
import type { DecisionRow, writeDecision } from '../cover/cover-decisions';
import type { PersonDay } from '../cover/cover-rules';
import type { QualificationSource } from '../staffing/staffing-enforcement';
import type { GradeNumbering } from '../common/grade-numbering';
import type { LessonActionResult, LessonForAction } from './calendar-lessons.service';

/**
 * WHAT AN ASSIGNMENT READS AND WRITES, AS ONE INTERFACE.
 *
 * `CalendarLessonsService.assignInTransaction` (and the board's `decideInTransaction` above it) decides everything about
 * putting a vikarie on a lesson: the refusals, the warnings, the rows, the decision on the absence and whom to tell. It
 * reads and writes through one of these, so that the same code serves two ways of getting there:
 *
 *  - the transaction itself, one lesson at a time (`CalendarLessonsService.directStore`): the statements it has always
 *    sent, in the order it has always sent them;
 *  - a day's apply (cover/day-apply-store.ts): everything read once for all its lessons, the writes kept in memory so that
 *    each lesson sees the ones before it, and written as sets at the end.
 */
export interface AssignStore {
  /** The lesson as the day operations read it; throws NotFoundException when there is none. */
  lesson(id: string): Promise<LessonForAction>;
  substitute(userId: string): Promise<{ id: string; role: string; isActive: boolean } | null>;
  /** The per-person cover lock of the one put in. */
  lockSubstitute(userId: string): Promise<void>;
  /** Whether they teach another lesson (SCHEDULED or COMPLETED) over the same time. */
  hasClash(userId: string, lesson: { id: string; schoolId: string; startsAt: Date; endsAt: Date }): Promise<boolean>;
  /** ACTIVE absences of these people overlapping the lesson, by their start. */
  absences(
    userIds: readonly string[],
    lesson: { startsAt: Date; endsAt: Date },
  ): Promise<Array<{ id: string; userId: string; startsAt: Date; endsAt: Date }>>;
  year(studentGroupId: string): Promise<{ id: string; isActive: boolean; predecessorId: string | null; gradeNumbering: GradeNumbering } | null>;
  /** Where the behörighet check reads from; absent: the transaction (its default). */
  qualification?: QualificationSource;
  timezone(schoolId: string): Promise<string>;
  /** The substitute's day as the cover rules read it, without their absences (judged before). */
  personDay(args: {
    date: string;
    timezone: string;
    academicYearId: string | null;
    substitute: { id: string; role: string; isActive: boolean };
  }): Promise<PersonDay | undefined>;
  /** The läslogg's EMPLOYMENT row: a warning told from the post. */
  recordEmploymentRead(userIds: readonly string[], channel: AccessChannel | null | undefined): Promise<void>;
  siteMap(schoolId: string): Promise<SiteMap>;
  /** Takes these teachers (null: every teacher) off the lesson. */
  /** The pass stops following its lesson (held-passes.ts): asked before its teachers are touched. */
  rememberTeachers(lesson: LessonForAction): Promise<void>;
  removeTeachers(lesson: LessonForAction, teacherIds: readonly string[] | null): Promise<void>;
  addSubstitute(lesson: LessonForAction, teacherId: string): Promise<void>;
  /** The lesson's note, when the caller gave one, and the lesson as it then is. */
  updateLesson(id: string, note: string | undefined): Promise<LessonActionResult>;
  decisionsOn(lessonIds: readonly string[]): Promise<DecisionRow[]>;
  writeDecision(args: Parameters<typeof writeDecision>[1]): Promise<void>;
  /** A decision's vikarie replaced by another. */
  retargetDecision(decisionId: string, substituteId: string): Promise<void>;
}
