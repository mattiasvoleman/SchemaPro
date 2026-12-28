import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { LessonWarning, MasterLessonResult } from '../calendar/master-lessons.service';
import { SwapContext, type WeekRuleBreach } from './swap-context';
import { readSwapData } from './swap-snapshot';
import type { SwapSlot } from './swap-types';

/*
 * WHAT A WRITE OF A PROPOSAL MADE WORSE OF A POST'S OR A TEACHER'S WEEK, ASKED OF THE FINISHED WEEK.
 *
 * Ta in and Gör plats write their lessons one at a time, and no write is refused for ämnesfördelningen or lärarens dag: a hand edit is warned (master-lessons.service.ts). The warnings
 * say when there is something to ask. Every week a proposal makes worse holds a lesson it wrote, and the last such write sees all of the week's lessons that the finished week has, so it
 * warns: no warning, no question, and a school without a rule sends the statements it sent. With a warning the week is read, the written lessons are taken back to where they stood
 * (`from`; a lesson that stood nowhere is taken out), and the board's own count (SwapContext.weekRulesPassedBy) says whether the write as ONE move made any week worse. A warning is
 * not an answer by itself: the week may have broken the rule before, in a place the write made no worse.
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
 * stood, and a lesson that stood nowhere has no entry. Reads nothing unless a write warned of one of the rules.
 */
export async function weekRulesBroughtByWrite(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  written: readonly WrittenLesson[],
  from: ReadonlyMap<string, SwapSlot>,
): Promise<WeekRuleBreach | null> {
  if (!warnsOfWeekRules(written)) return null;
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
