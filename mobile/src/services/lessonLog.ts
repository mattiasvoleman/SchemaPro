import { ApiError, apiRequest } from './api';
import { withinTime } from './answerLimit';
import type { MessageKey } from '../i18n';

/**
 * Ämne och läxa from the lesson, through the gateway: the same two routes and
 * the same rules as the web's lesson page. The gateway says who may write
 * (`may.writeLog`) and refuses the rest.
 *
 * NOTHING IS QUEUED. The log is written whole against the version the form was
 * looking at (`basis`), so a write sent hours later would be refused when
 * nobody is looking: without a network the text stays in the form.
 *
 * NEVER "NOT SAVED" FOR A TEXT THAT IS THERE. A save that got no answer may
 * have gone in, and the next try then meets its own version as somebody
 * else's (409 LESSON_LOG_STALE). So the lesson is read again, and a log that
 * says what the form says is saved.
 */

/** The database's limits (20261203090000), in characters. */
export const TOPIC_MAX = 200;
export const HOMEWORK_MAX = 1000;

export interface LogText {
  readonly topic: string | null;
  readonly homework: string | null;
  /** The day the homework is due, YYYY-MM-DD. */
  readonly homeworkDueDate: string | null;
  readonly writtenBy: string | null;
  readonly updatedAt: string;
}

export interface LogLesson {
  readonly lesson: {
    readonly id: string;
    readonly date: string;
    /** HH:MM on the school's clock. */
    readonly start: string;
    readonly end: string;
    readonly subject: string;
    /** CANCELLED is a lesson that is not held. */
    readonly status: string;
    readonly groups: readonly string[];
    readonly room: string | null;
  };
  readonly may: { readonly writeLog: boolean };
  readonly log: LogText | null;
}

/** What the form holds. */
export interface LogFields {
  readonly topic: string;
  readonly homework: string;
  readonly due: string | null;
}

/** Trimmed, and null for nothing, as the gateway stores it. */
export function cleanText(value: string): string | null {
  const trimmed = value.replace(/\r\n?/g, '\n').replace(/^[ \t\n]+|[ \t\n]+$/g, '');
  return trimmed === '' ? null : trimmed;
}

/** Characters as the database counts them: a code point each. */
export function textLength(value: string): number {
  return [...value].length;
}

export function fieldsOfLog(log: LogText | null): LogFields {
  return { topic: log?.topic ?? '', homework: log?.homework ?? '', due: log?.homeworkDueDate ?? null };
}

/** What the fields would be stored as: a date goes with its homework text. */
function stored(fields: LogFields): Pick<LogText, 'topic' | 'homework' | 'homeworkDueDate'> {
  const homework = cleanText(fields.homework);
  return { topic: cleanText(fields.topic.replace(/[\r\n]+/g, ' ')), homework, homeworkDueDate: homework === null ? null : fields.due };
}

const sameText = (log: LogText | null, fields: LogFields): boolean => {
  const wanted = stored(fields);
  return (
    (log?.topic ?? null) === wanted.topic &&
    (log?.homework ?? null) === wanted.homework &&
    (log?.homeworkDueDate ?? null) === wanted.homeworkDueDate
  );
};

/** Whether the form says something other than what is saved. */
export function logChanged(saved: LogText | null, fields: LogFields): boolean {
  return !sameText(saved, fields);
}

// The id comes from the screen's address: encoded, it stays one segment of the path.
export function fetchLessonLog(lessonId: string): Promise<LogLesson> {
  return withinTime((signal) => apiRequest<LogLesson>(`/api/v1/lesson-logs/lessons/${encodeURIComponent(lessonId)}`, { noStore: true, signal }));
}

export type SaveOutcome =
  | { readonly kind: 'SAVED'; readonly log: LogText | null }
  /** Somebody else's text is there now; the form keeps its own. */
  | { readonly kind: 'STALE' }
  | { readonly kind: 'REFUSED'; readonly message: MessageKey }
  | { readonly kind: 'NOT_SAVED' }
  | { readonly kind: 'UNKNOWN' };

const REFUSALS: Readonly<Record<string, MessageKey>> = {
  LESSON_LOG_NOT_YOURS: 'lessonLog.notYours',
  LESSON_LOG_DUE_BEFORE_LESSON: 'lessonLog.dueBeforeLesson',
  LESSON_NOT_FOUND: 'lessonLog.notFound',
};

/** `saved` is the log the form was filled from: its version is the basis of the write. */
export async function saveLessonLog(lessonId: string, saved: LogText | null, fields: LogFields): Promise<SaveOutcome> {
  const { topic, homework, homeworkDueDate } = stored(fields);
  try {
    const answer = await withinTime((signal) =>
      apiRequest<{ log: LogText | null }>(`/api/v1/lesson-logs/lessons/${encodeURIComponent(lessonId)}`, {
        method: 'PUT',
        body: {
          topic,
          homework,
          // Named only when it is another date than the saved one: a request without it keeps the date.
          ...(homeworkDueDate !== (saved?.homeworkDueDate ?? null) ? { homeworkDueDate } : {}),
          basis: saved?.updatedAt ?? null,
        },
        signal,
      }),
    );
    return { kind: 'SAVED', log: answer.log };
  } catch (error) {
    const refused = error instanceof ApiError && error.status < 500 && error.status !== 408 ? error : null;
    // Refused for a reason that passes: the same save a moment later may be taken.
    if (refused && (refused.status === 429 || refused.code === 'PUBLISH_IN_PROGRESS' || refused.code === 'WRITE_CONFLICT')) {
      return { kind: 'REFUSED', message: 'lessonLog.notNow' };
    }
    if (refused && refused.code !== 'LESSON_LOG_STALE') {
      return { kind: 'REFUSED', message: REFUSALS[refused.code ?? ''] ?? 'lessonLog.refused' };
    }
    const now = await fetchLessonLog(lessonId).catch(() => null);
    // "Nobody knows" after a 409 too, and on purpose: this save was refused, but the version in the way may be an
    // earlier save of the same text that got no answer. Without the lesson that cannot be told.
    if (now === null) return { kind: 'UNKNOWN' };
    if (sameText(now.log, fields)) return { kind: 'SAVED', log: now.log };
    return { kind: refused ? 'STALE' : 'NOT_SAVED' };
  }
}
