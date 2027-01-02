/*
 * Elevens dag on the pupil page: the family's week for the lessons' times, teachers, rooms and marks, and the register's
 * answer for the same day (GET attendance/pupils/:id) for what the school holds about the pupil, joined on the lesson.
 * Either read may fail on its own; the other is still shown.
 */
import type { FamilyLesson } from "@/lib/family-schedule";

export type RegisterMark = "PRESENT" | "ABSENT" | "LATE" | "EXCUSED";

export interface PupilDayLesson {
  lessonId: string;
  subject: string;
  startsAt: string;
  endsAt: string;
  cancelled: boolean;
  status: RegisterMark | null;
  note: string | null;
  /** An absence report about the pupil covers the lesson. */
  covered: boolean;
  /** The lesson has ended and no register of it is saved. */
  registerMissing: boolean;
  /** The lesson has ended, by the gateway's clock. */
  ended: boolean;
  /** The pupil is on the lesson's class list now. For one who is not, the register's write takes only a correction of a mark already held. */
  onRoster: boolean;
}

export interface PupilDayResult {
  lessons: PupilDayLesson[];
  /** YYYY-MM-DD: the day the pupil's present class began, where that is after the day asked about; else null. */
  classSince: string | null;
}

export interface DayRow {
  lessonId: string;
  /** HH:MM on the school's clock. */
  start: string;
  end: string;
  subject: string;
  /** Null where the week was not read, or has no such lesson (one the pupil has left). */
  schedule: FamilyLesson | null;
  /** Null where the register was not read: nothing is said of the register then. */
  register: PupilDayLesson | null;
}

export function clockAt(instant: string, timezone: string): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(instant));
}

export function dayRows(schedule: readonly FamilyLesson[] | null, register: readonly PupilDayLesson[] | null, timezone: string): DayRow[] {
  const week = new Map((schedule ?? []).map((lesson) => [lesson.id, lesson]));
  const marks = new Map((register ?? []).map((lesson) => [lesson.lessonId, lesson]));
  return [...new Set([...week.keys(), ...marks.keys()])]
    .map((lessonId) => {
      const planned = week.get(lessonId) ?? null;
      const held = marks.get(lessonId) ?? null;
      return {
        lessonId,
        start: planned?.start ?? clockAt(held!.startsAt, timezone),
        end: planned?.end ?? clockAt(held!.endsAt, timezone),
        subject: planned?.subject ?? held!.subject,
        schedule: planned,
        register: held,
      };
    })
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.lessonId.localeCompare(b.lessonId));
}

const invalidAndReported = (lesson: PupilDayLesson) => lesson.status === "ABSENT" && lesson.covered;

/** The lessons *Gör giltiga* changes: invalid absence that an absence report covers. A mark that is held is changed also where the pupil has left the lesson. */
export function excusable(lessons: readonly PupilDayLesson[]): PupilDayLesson[] {
  return lessons.filter(invalidAndReported);
}

/** A lesson the pupil has left and is marked on: its register lists the pupil no longer, so the mark is changed on the pupil's page. */
export function leftWithMark(lesson: PupilDayLesson): boolean {
  return !lesson.onRoster && lesson.status !== null;
}

export type ExcuseOutcome =
  /** The register could not be read before anything was written. */
  | { kind: "unread" }
  /** Written or refused, and the register could not be read again. */
  | { kind: "unknown" }
  | {
      kind: "read";
      /** How many of those written are invalid absence no longer. */
      done: number;
      /** Were invalid, reported absence no longer when it was confirmed: not written. */
      changed: string[];
      /** Written for, and still invalid absence. */
      remaining: string[];
      /** The first refused write's error; null where none was. */
      error: unknown;
    };

/**
 * *Gör giltiga*: the register is read again at the moment of the confirmation and only the lessons that still are invalid,
 * reported absence are written, one at a time, by the register's own write. What became of them is read off the register
 * afterwards, so an answer that was lost is not guessed at.
 */
export async function excuseLessons(
  asked: readonly string[],
  read: () => Promise<readonly PupilDayLesson[]>,
  write: (lesson: PupilDayLesson) => Promise<unknown>,
): Promise<ExcuseOutcome> {
  let now: readonly PupilDayLesson[];
  try {
    now = await read();
  } catch {
    return { kind: "unread" };
  }
  const still = excusable(now).filter((lesson) => asked.includes(lesson.lessonId));
  const changed = asked.filter((id) => !still.some((lesson) => lesson.lessonId === id));
  let error: unknown = null;
  for (const lesson of still) {
    try {
      await write(lesson);
    } catch (refusal) {
      error ??= refusal;
    }
  }
  let after = now;
  if (still.length > 0) {
    try {
      after = await read();
    } catch {
      return { kind: "unknown" };
    }
  }
  const written = still.map((lesson) => lesson.lessonId);
  const markAfter = (id: string) => after.find((lesson) => lesson.lessonId === id)?.status;
  const remaining = written.filter((id) => markAfter(id) === "ABSENT");
  // Only what the register now holds as authorised counts as done: a refused write's lesson may have been given another mark since, or be the pupil's no longer.
  const other = written.filter((id) => markAfter(id) !== "ABSENT" && markAfter(id) !== "EXCUSED");
  return { kind: "read", done: written.length - remaining.length - other.length, changed: [...changed, ...other], remaining, error };
}
