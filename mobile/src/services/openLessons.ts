import { withinTime } from './answerLimit';
import { ApiError, apiRequest } from './api';

/**
 * The signed-in teacher's lessons waiting for their register (Rapporteringsgrad,
 * 20270112090100) — GET /api/v1/reporting-rate/mine, the read the web's
 * /teacher/reporting-rate makes. The database answers for the caller alone: the
 * last 30 days' lessons they stand on where nobody has saved a register.
 *
 * Only the open lessons are kept here. The answer's shares (week, month,
 * läsår) are the web page's.
 */

export interface OpenLesson {
  readonly lessonId: string;
  /** The lesson's day in the school's dates, YYYY-MM-DD. */
  readonly date: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly subjectName: string;
  readonly groupName: string;
  /** Stood open longer than the school's limit. */
  readonly overdue: boolean;
}

export interface OpenLessons {
  /** The school's limit, for the sentence that says what "open for long" means. */
  readonly openAfterDays: number;
  /** Oldest first. */
  readonly open: readonly OpenLesson[];
}

/** By the instant it started, then by id, as the web orders them. */
function oldestFirst(lessons: readonly OpenLesson[]): OpenLesson[] {
  return [...lessons].sort(
    (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || (a.lessonId < b.lessonId ? -1 : a.lessonId > b.lessonId ? 1 : 0),
  );
}

/**
 * Null from a gateway that has no such route (a 404 without a code): the app
 * then says nothing about open lessons rather than failing on every load.
 */
export async function fetchOpenLessons(): Promise<OpenLessons | null> {
  try {
    // A gateway that does not answer is a failed read, said with a button to try again, not a list that spins.
    const answer = await withinTime((signal) => apiRequest<OpenLessons>('/api/v1/reporting-rate/mine', { noStore: true, signal }));
    return { openAfterDays: answer.openAfterDays, open: oldestFirst(answer.open ?? []) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && !error.code) return null;
    throw error;
  }
}
