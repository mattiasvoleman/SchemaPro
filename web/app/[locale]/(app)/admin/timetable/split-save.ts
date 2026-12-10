import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { seenOf } from "@/lib/lesson-expected";
import type { MasterLesson } from "@/lib/types";
import type { HistoryEntry, ScheduleHistory } from "@/lib/use-schedule-history";
import { snapshotOf, type LessonSnapshot } from "./timetable-helpers";

/*
 * ÄNDRA FRÅN VECKA N (E6-3): a save that applies from a week (or, of a drag on the board, in a period of weeks), and the putting together of two halves, with their
 * undo. Fetched with the first of either, so that the route's first load has none of it.
 *
 * The gateway cuts the lesson and writes the change on the part from the week in one transaction (POST /master-lessons/:id/split with `change`): a change the
 * judge refuses leaves no cut. The undo writes the part back to what the lesson held and puts the two together again; the redo cuts again, with a new part.
 */

interface Lesson {
  id: string;
  lockedByMove?: boolean;
}

export interface SplitResult {
  before: Lesson | null;
  middle: Lesson & { startDate: string | null };
  after: Lesson | null;
}

interface MergeResult {
  lesson: { id: string };
  mergedId: string;
}

/** The fields a change from a week may set: the weeks are the cut's own. */
const withoutWeeks = ({ recurrence: _recurrence, startDate: _startDate, endDate: _endDate, ...rest }: Partial<LessonSnapshot>): Partial<LessonSnapshot> => rest;

const readAgain = (queryClient: QueryClient | undefined): void => {
  for (const key of ["masterLessons", "calendarLessons", "teacherLessons", "boardTray"]) void queryClient?.invalidateQueries({ queryKey: [key] });
};

/** A step's undo is dropped, and not kept to be tried again, when the gateway's no is final: the judge's, somebody else's change of the lesson, or a cut or a merge that cannot be made. */
const final = (error: unknown): boolean => error instanceof ApiError && /^(MASTER_LESSON_REFUSED$|LESSON_CHANGED$|MERGE_|SPLIT_)/.test(error.code ?? "");

export interface SaveFromInput {
  lesson: MasterLesson;
  /** The Monday of the week the change applies from. */
  from: string;
  /** The Monday of the last week it applies to, of a period; absent or null: to the end of the lesson. */
  to?: string | null;
  /** What the dialog's save would write: the fields of the weeks are left out, since the cut sets them. */
  patch: Partial<LessonSnapshot>;
  history: Pick<ScheduleHistory, "write">;
  ask: <T>(run: () => Promise<T>) => Promise<T>;
  queryClient: QueryClient | undefined;
  t: Translate;
  locale: string;
}

type Translate = (key: "savedFrom" | "savedPeriod" | "merged", values?: Record<string, string>) => string;

export async function saveFrom({ lesson, from, to, patch, history, ask, queryClient, t, locale }: SaveFromInput): Promise<void> {
  const before = withoutWeeks(snapshotOf(lesson));
  const change = withoutWeeks(patch);
  const send = () => api.post<SplitResult>(`/api/v1/master-lessons/${lesson.id}/split`, { from, ...(to ? { to } : {}), change: { ...change, expected: seenOf(before, change) } });
  const write = async (push: (entry: HistoryEntry) => void) => {
    let result = await send();
    readAgain(queryClient);
    // What the part holds now of the fields written, the lock a move set among them: the undo is held to it.
    const written = () => seenOf({ ...before, ...change, ...(result.middle.lockedByMove ? { isLocked: true } : {}) }, before);
    push({
      label: "split",
      meta: { what: "split", lesson, from, ...(to ? { to } : {}) },
      refusedUndo: final,
      undo: async () => {
        await api.patch(`/api/v1/master-lessons/${result.middle.id}`, { ...before, expected: written() });
        // A part that was cut off is put back into the lesson; when nothing stood before the week the part is the lesson itself. A period has a part after it too.
        if (result.before !== null) await api.post<MergeResult>("/api/v1/master-lessons/merge", { firstId: lesson.id, secondId: result.middle.id });
        if (result.after !== null) await api.post<MergeResult>("/api/v1/master-lessons/merge", { firstId: lesson.id, secondId: result.after.id });
        readAgain(queryClient);
      },
      redo: async () => {
        result = await send();
        readAgain(queryClient);
      },
    });
    return result;
  };
  await ask(() => history.write(write));
  const day = (iso: string) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00.000Z`));
  // A period is said by the Monday it starts and the Friday it ends.
  toast.success(to ? t("savedPeriod", { from: day(from), to: day(new Date(Date.parse(`${to}T00:00:00.000Z`) + 4 * 86_400_000).toISOString().slice(0, 10)) }) : t("savedFrom", { date: day(from) }));
}

export interface MergeHalvesInput {
  lesson: MasterLesson;
  /** The other half: its id and its first day, which the undo cuts at again. */
  other: { id: string; startDate: string | null };
  history: Pick<ScheduleHistory, "write">;
  queryClient: QueryClient | undefined;
  t: Translate;
}

/** The two halves put together; the undo cuts the lesson again at the first day of the later one. */
export async function mergeHalves({ lesson, other, history, queryClient, t }: MergeHalvesInput): Promise<void> {
  const write = async (push: (entry: HistoryEntry) => void) => {
    // The one that begins first keeps its id (the gateway's rule), whichever the dialog was opened on.
    const later = (lesson.startDate ?? "") <= (other.startDate ?? "") ? other : { id: lesson.id, startDate: lesson.startDate };
    const earlier = later === other ? lesson.id : other.id;
    let second = later.id;
    const merge = () => api.post<MergeResult>("/api/v1/master-lessons/merge", { firstId: earlier, secondId: second });
    await merge();
    readAgain(queryClient);
    push({
      label: "merge",
      meta: { what: "merge", lesson },
      refusedUndo: final,
      undo: async () => {
        second = (await api.post<SplitResult>(`/api/v1/master-lessons/${earlier}/split`, { from: later.startDate })).middle.id;
        readAgain(queryClient);
      },
      redo: async () => {
        await merge();
        readAgain(queryClient);
      },
    });
  };
  await history.write(write);
  toast.success(t("merged"));
}
