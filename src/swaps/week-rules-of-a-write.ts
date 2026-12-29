import type { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { NO_LESSON_BEFORE_RAST, type DayRuleWarning } from '../calendar/day-rules-judge';
import type { LessonWarning, MasterLessonResult } from '../calendar/master-lessons.service';
import { askedTimesNoted, schoolAsksBefore, wroteUnderWeekRules } from '../calendar/ruled-writes';
import type { PrismaService } from '../database/prisma.service';
import { SwapContext, weekRuleParams, type RastBeforeBreach, type WeekLanding, type WeekRuleBreach } from './swap-context';
import { readSwapData } from './swap-snapshot';
import type { SwapLesson, SwapSlot } from './swap-types';

/*
 * WHAT A WRITE OF A PROPOSAL MADE WORSE OF A POST'S OR A TEACHER'S WEEK, ASKED OF THE FINISHED WEEK.
 *
 * Ta in and Gör plats write their lessons one at a time, and no write is refused for ämnesfördelningen or lärarens dag: a hand edit is warned (master-lessons.service.ts). A write of which no
 * lesson stands under such a rule (calendar/ruled-writes.ts) asks nothing, so a school without one sends the statements it sent. Among the lessons, the warnings say when there is something
 * to ask: every week a proposal makes worse holds a lesson it wrote, and the last such write sees all of the week that the finished week has, the förläggningar no lesson stands for with it
 * (calendar/week-placements.ts), so it warns. When there is something to ask, the week is read, the written lessons are taken back to where they stood (`from`; a lesson that stood nowhere
 * is taken out), and the board's own count (SwapContext.weekRulesPassedBy) says whether the write as ONE move made any week worse. A warning is not an answer by itself: the week may have
 * broken the rule before, in a place the write made no worse.
 *
 * A RAST THAT ASKS FOR A LESSON BEFORE IT (board-rast-before.ts) is asked here too, of the same reading: it is about a whole day, and no write of one lesson can be asked it. The judge
 * notes the times of a school that has one (ruled-writes.ts), and the week is read for it, whether or not there is anything else to ask, when a written lesson can have brought a day to miss
 * its lesson (mayLoseALessonBefore): a read of the whole year's week is some twenty statements, and a hand edit is one.
 */

/** The warnings of a write that name a rule a proposal holds. Teaching in a row (TEACHER_CONSECUTIVE_*) is a wish and is none. */
const WEEK_RULE_WARNINGS: ReadonlySet<LessonWarning['code']> = new Set<LessonWarning['code']>([
  'DISTRIBUTION_TOO_MANY_ON_DAY',
  'DISTRIBUTION_DAYS_TOO_CLOSE',
  'TEACHER_DAY_TOO_LONG',
  'TEACHER_WEEK_TOO_MANY_DAYS',
  'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN',
  'TEACHER_LUNCH_TAKEN',
  'TEACHER_REST_TOO_SHORT',
]);

export type WrittenLesson = MasterLessonResult & { warnings?: readonly LessonWarning[] };

export const warnsOfWeekRules = (written: readonly WrittenLesson[]): boolean =>
  written.some((lesson) => lesson.warnings?.some((warning) => WEEK_RULE_WARNINGS.has(warning.code)) === true);

const clock = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export const slotOfWritten = (lesson: MasterLessonResult): SwapSlot => ({ dayOfWeek: lesson.dayOfWeek, startMinutes: clock(lesson.startTime), endMinutes: clock(lesson.endTime) });

/** What the written lessons broke: a week rule made worse, or a class left with no lesson before a rast that asks for one. */
export type BroughtByWrite = WeekRuleBreach | ({ code: 'RAST_BEFORE'; className: string } & RastBeforeBreach);

/** The flat params a breach of a write is said with. */
export const broughtParams = (breach: BroughtByWrite): Record<string, string | number> =>
  breach.code === 'RAST_BEFORE' ? { className: breach.className, rast: breach.rast } : weekRuleParams(breach);

/**
 * Where a written lesson stood before the write: its day and clock, and, where a person edits it, the weeks, dates and other classes it had, so that a change of those where the lesson stands
 * is seen and undone in the week before.
 */
export type StoodAt = SwapSlot & Partial<Pick<SwapLesson, 'recurrence' | 'startDate' | 'endDate' | 'extraGroupIds'>>;

/** Whether the write changed which weeks or which classes the lesson is for. */
function otherWeeksOrClasses(lesson: MasterLessonResult, stood: StoodAt): boolean {
  return (
    (stood.recurrence !== undefined && stood.recurrence !== lesson.recurrence) ||
    (stood.startDate !== undefined && stood.startDate !== lesson.startDate) ||
    (stood.endDate !== undefined && stood.endDate !== lesson.endDate) ||
    (stood.extraGroupIds !== undefined && [...stood.extraGroupIds].sort().join() !== [...lesson.extraGroupIds].sort().join())
  );
}

/**
 * Whether the write can have brought a class's day to miss a lesson before a rast that asks for one, told from where its lessons stand and stood: one that moved, or stood nowhere, now starts
 * where a lesson is one AFTER a rast; one that moved or was lifted to the tray started where it could have been the lesson BEFORE one; or one stands in other weeks or for other classes than
 * it did. A lesson that moved within one day and was, and is, after every rast leaves that day as it was for this rule. So does any other write (the week before the write is this week with
 * each moved lesson where it stood), and no week need be read to say so. The times are the judge's (ruled-writes.ts); where it read no rast and the school has one that asks, none prunes.
 */
function mayLoseALessonBefore(tx: PrismaClient, written: readonly WrittenLesson[], from: ReadonlyMap<string, StoodAt>): boolean {
  const asked = askedTimesNoted(tx);
  if (asked === null && !schoolAsksBefore(tx)) return false;
  return written.some((lesson) => {
    const stood = from.get(lesson.id);
    // Lifted to the tray: a lesson is taken away and none arrives. One that was on the tray before is not the write's.
    if (lesson.isParked) return stood !== undefined && (asked === null || stood.startMinutes < asked.lastStart);
    if (stood && otherWeeksOrClasses(lesson, stood)) return true;
    const to = slotOfWritten(lesson);
    if (stood && stood.dayOfWeek === to.dayOfWeek) {
      if (stood.startMinutes === to.startMinutes && stood.endMinutes === to.endMinutes) return false;
      if (asked !== null && stood.startMinutes >= asked.lastEnd && to.startMinutes >= asked.lastEnd) return false;
    }
    return asked === null || to.startMinutes >= asked.firstEnd || (stood !== undefined && stood.startMinutes < asked.lastStart);
  });
}

/** A lesson lifted to the tray, as it stood: no reading of the week holds it. */
const liftedLessonOf = (lesson: MasterLessonResult, stood: StoodAt): SwapLesson => ({
  id: lesson.id,
  subjectId: lesson.subjectId,
  subjectName: '',
  studentGroupId: lesson.studentGroupId,
  groupName: '',
  teacherId: lesson.teacherId,
  coTeacherId: lesson.coTeacherId,
  roomId: lesson.roomId,
  recurrence: lesson.recurrence,
  startDate: lesson.startDate,
  endDate: lesson.endDate,
  extraGroupIds: lesson.extraGroupIds,
  studentIds: lesson.studentIds,
  isLocked: lesson.isLocked,
  isGenerated: false,
  ...stood,
});

/**
 * The year as it stood before the write, and the written lessons as landings on it. `written` is every lesson the write laid, moved or lifted to the tray, as it is now; `from` holds where
 * each stood, and a lesson that stood nowhere has no entry. A lifted lesson stands in the week before and lands nowhere. `rastOnly` reads what the rast rule asks and no more, of the weekdays
 * the write leaves and lands on.
 */
async function worldBeforeTheWrite(tx: PrismaClient, user: AuthenticatedUser, academicYearId: string, written: readonly WrittenLesson[], from: ReadonlyMap<string, StoodAt>, rastOnly: boolean) {
  const alsoTeacherIds = written.flatMap((lesson) => [lesson.teacherId, lesson.coTeacherId]).filter((id): id is string => id !== null);
  const rastDays = [...new Set([...written.map((lesson) => lesson.dayOfWeek), ...[...from.values()].map((slot) => slot.dayOfWeek)])];
  const data = await readSwapData(tx, user, academicYearId, rastOnly ? { rastDays } : { alsoTeacherIds });
  const ids = new Set(written.map((lesson) => lesson.id));
  const before = data.lessons.flatMap((lesson) => {
    if (!ids.has(lesson.id)) return [lesson];
    const stood = from.get(lesson.id);
    return stood ? [{ ...lesson, ...stood }] : [];
  });
  const read = new Set(data.lessons.map((lesson) => lesson.id));
  for (const lesson of written) {
    const stood = lesson.isParked && !read.has(lesson.id) ? from.get(lesson.id) : undefined;
    if (stood) before.push(liftedLessonOf(lesson, stood));
  }
  const context = new SwapContext({ ...data, lessons: before });
  const landings: WeekLanding[] = written.filter((lesson) => !lesson.isParked).map((lesson) => ({ lesson, to: slotOfWritten(lesson) }));
  return { context, landings, ids };
}

/** The first post or teacher whose week the written lessons make worse, or class they leave with no lesson before a rast that asks for one, or null. */
export async function weekRulesBroughtByWrite(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  written: readonly WrittenLesson[],
  from: ReadonlyMap<string, StoodAt>,
): Promise<BroughtByWrite | null> {
  const asks = mayLoseALessonBefore(tx, written, from);
  const ruled = wroteUnderWeekRules(tx) && warnsOfWeekRules(written);
  if (!ruled && !asks) return null;
  const { context, landings, ids } = await worldBeforeTheWrite(tx, user, academicYearId, written, from, !ruled);
  const worse = ruled ? context.weekRulesPassedBy(landings, ids) : null;
  if (worse !== null) return worse;
  const lost = asks ? context.rastBeforeLost(landings, ids) : null;
  return lost === null ? null : { code: 'RAST_BEFORE', ...lost, className: context.groupName(lost.groupId) };
}

/**
 * What a person's own edit is told when it leaves a class's day with no lesson before a rast that asks for one: every such class and day (the toast says three and counts
 * the rest). Silent, at no statement, where no rast asks and where the edit cannot have done it.
 */
export async function rastBeforeWarnings(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  written: readonly WrittenLesson[],
  from: ReadonlyMap<string, StoodAt>,
): Promise<DayRuleWarning[]> {
  if (!mayLoseALessonBefore(tx, written, from)) return [];
  const { context, landings, ids } = await worldBeforeTheWrite(tx, user, academicYearId, written, from, true);
  // Every class and day the write leaves without one, said once each (rastLosses has one entry for each stretch).
  const said = new Map<string, DayRuleWarning>();
  for (const { groupId, dayOfWeek, rast } of context.rastLosses(landings, ids)) {
    said.set(`${groupId}|${dayOfWeek}|${rast}`, { code: NO_LESSON_BEFORE_RAST, params: { className: context.groupName(groupId), day: dayOfWeek, rast } });
  }
  return [...said.values()];
}

/**
 * THE LÄSLOG ROW OF A NO THAT NAMED THE LIMIT OF DAYS. A teacher's number of days is a figure of their tjänst (HR data), and whoever is told that a write stopped at it has read that
 * much. The write's transaction is rolled back with its refusal, so the row is written in one of its own. Best effort, as Generera's refused write (logRolledBackReads): the refusal
 * is the answer, and a log that cannot be written is said and does not hide it.
 */
export async function logDaysRefusal(prisma: PrismaService, user: AuthenticatedUser, teacherIds: ReadonlySet<string>, logger: Logger): Promise<void> {
  if (teacherIds.size === 0) return;
  try {
    await prisma.withRls(user, (tx) => recordRead(tx, 'EMPLOYMENT', teacherIds, user.channel));
  } catch (error) {
    logger.warn(`The Läslogg row of a refusal at a teacher's days could not be written: ${error instanceof Error ? error.message : String(error)}`);
  }
}
