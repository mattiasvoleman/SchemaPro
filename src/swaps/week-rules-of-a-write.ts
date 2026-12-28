import type { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { LessonWarning, MasterLessonResult } from '../calendar/master-lessons.service';
import { wroteUnderWeekRules } from '../calendar/ruled-writes';
import type { PrismaService } from '../database/prisma.service';
import { SwapContext, type WeekRuleBreach } from './swap-context';
import { readSwapData } from './swap-snapshot';
import type { SwapSlot } from './swap-types';

/*
 * WHAT A WRITE OF A PROPOSAL MADE WORSE OF A POST'S OR A TEACHER'S WEEK, ASKED OF THE FINISHED WEEK.
 *
 * Ta in and Gör plats write their lessons one at a time, and no write is refused for ämnesfördelningen or lärarens dag: a hand edit is warned (master-lessons.service.ts). A write of which no
 * lesson stands under such a rule (calendar/ruled-writes.ts) asks nothing, so a school without one sends the statements it sent. Among the lessons, the warnings say when there is something
 * to ask: every week a proposal makes worse holds a lesson it wrote, and the last such write sees all of the week's LESSONS that the finished week has, so it warns. They do not see a
 * förläggning with a room that is not written in as a lesson, which the board counts (swap-context.ts), so in a year that has any, no warning is no answer. When there is something to ask,
 * the week is read, the written lessons are taken back to where they stood (`from`; a lesson that stood nowhere is taken out), and the board's own count (SwapContext.weekRulesPassedBy)
 * says whether the write as ONE move made any week worse. A warning is not an answer by itself either: the week may have broken the rule before, in a place the write made no worse.
 */

/** The warnings of a write that name a rule a proposal holds. Teaching in a row (TEACHER_CONSECUTIVE_*) is a wish and is none. */
const WEEK_RULE_WARNINGS: ReadonlySet<LessonWarning['code']> = new Set<LessonWarning['code']>([
  'DISTRIBUTION_TOO_MANY_ON_DAY',
  'DISTRIBUTION_DAYS_TOO_CLOSE',
  'TEACHER_DAY_TOO_LONG',
  'TEACHER_WEEK_TOO_MANY_DAYS',
  'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN',
]);

export type WrittenLesson = MasterLessonResult & { warnings?: readonly LessonWarning[] };

export const warnsOfWeekRules = (written: readonly WrittenLesson[]): boolean =>
  written.some((lesson) => lesson.warnings?.some((warning) => WEEK_RULE_WARNINGS.has(warning.code)) === true);

const clock = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export const slotOfWritten = (lesson: MasterLessonResult): SwapSlot => ({ dayOfWeek: lesson.dayOfWeek, startMinutes: clock(lesson.startTime), endMinutes: clock(lesson.endTime) });

/**
 * The first post or teacher whose week the written lessons make worse, or null. `written` is every lesson the write laid or moved, as it stands now; `from` holds where each moved one
 * stood, and a lesson that stood nowhere has no entry.
 */
export async function weekRulesBroughtByWrite(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  written: readonly WrittenLesson[],
  from: ReadonlyMap<string, SwapSlot>,
): Promise<WeekRuleBreach | null> {
  if (!wroteUnderWeekRules(tx)) return null;
  if (!warnsOfWeekRules(written) && (await tx.teachingRequirementPlacement.count({ where: { roomId: { not: null }, requirement: { academicYearId } } })) === 0) return null;
  const alsoTeacherIds = written.flatMap((lesson) => [lesson.teacherId, lesson.coTeacherId]).filter((id): id is string => id !== null);
  const data = await readSwapData(tx, user, academicYearId, { alsoTeacherIds });
  const ids = new Set(written.map((lesson) => lesson.id));
  const before = data.lessons.flatMap((lesson) => {
    if (!ids.has(lesson.id)) return [lesson];
    const stood = from.get(lesson.id);
    return stood ? [{ ...lesson, ...stood }] : [];
  });
  const context = new SwapContext({ ...data, lessons: before });
  return context.weekRulesPassedBy(
    written.map((lesson) => ({ lesson, to: slotOfWritten(lesson) })),
    ids,
  );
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
