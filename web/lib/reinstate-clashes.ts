/**
 * What a reinstated lesson meets. Reinstating is never refused, but it tells the class and the guardians at once, so Dagsplanering asks first. A module of its own, fetched at
 * the click by Dagsplanering and the cover board: neither route carries the question before somebody asks it.
 */

import { toast } from "sonner";
import type { useTranslations } from "next-intl";
import { stopText } from "@/components/day-move/stop-text";
import { api } from "@/lib/api";
import type { DayMoveStop } from "@/lib/day-move";

/** One lesson that something stands against where it is, or, asked with `?open=1`, whose teacher is absent then (POST /calendar-lessons/standing-stops answers no other). */
export interface LessonStops {
  lessonId: string;
  status: "SCHEDULED" | "CANCELLED";
  stops: DayMoveStop[];
  /** A teacher of the lesson is absent then: reinstated, it is an open pass. */
  open?: true;
}

/** What Dagsplanering asks its reader about before it reinstates. */
export interface BeforeReinstating {
  stops: DayMoveStop[];
  teacherAway: boolean;
}

type DayMoveWords = ReturnType<typeof useTranslations<"dayMove">>;

// A bulk undo names up to 200 lessons and each is judged by itself, so they are asked a few at a time.
const AT_A_TIME = 25;

/** The longest *Återinsätt* waits for its question: a slower answer is as one that failed, and the write's own answer says what stands. */
export const REINSTATE_WAIT_MS = 5_000;

/** A signal that ends the wait; none in a browser that has no AbortSignal.timeout, where the question is waited for. */
const waitOf = (ms: number): AbortSignal | undefined => (typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined);

const STANDING_STOPS = "/api/v1/calendar-lessons/standing-stops";

/** A call that fails leaves its lessons unread, and the other calls' answers stand. */
async function fetchStandingStops(path: string, lessonIds: readonly string[], waitMs?: number): Promise<{ rows: LessonStops[]; unread: number }> {
  const rows: LessonStops[] = [];
  let unread = 0;
  for (let at = 0; at < lessonIds.length; at += AT_A_TIME) {
    const asked = lessonIds.slice(at, at + AT_A_TIME);
    try {
      rows.push(...(await api.post<LessonStops[]>(path, { lessonIds: asked }, waitMs === undefined ? undefined : waitOf(waitMs))));
    } catch {
      unread += asked.length;
    }
  }
  return { rows, unread };
}

const listed = (t: DayMoveWords, stops: readonly DayMoveStop[]): string => stops.map((stop) => stopText(t, stop)).join(" · ");

/** What one lesson meets before it is reinstated; null when the question cannot be asked: the reinstatement goes ahead, and its own answer says the stops. */
export async function askBeforeReinstating(lessonId: string): Promise<BeforeReinstating | null> {
  // `open=1`: also a lesson that has only an absent teacher. An API that does not know the parameter answers as before.
  const { rows, unread } = await fetchStandingStops(`${STANDING_STOPS}?open=1`, [lessonId], REINSTATE_WAIT_MS);
  if (unread > 0) return null;
  const row = rows.find((answered) => answered.lessonId === lessonId);
  return { stops: row?.stops ?? [], teacherAway: row?.open === true };
}

/** After the write: the stops it answered that nobody has been shown. True when there was something to say. */
export function sayUnshownStops(t: DayMoveWords, answered: readonly DayMoveStop[], shown: readonly DayMoveStop[]): boolean {
  const seen = new Set(shown.map((stop) => JSON.stringify(stop)));
  const unshown = answered.filter((stop) => !seen.has(JSON.stringify(stop)));
  if (unshown.length === 0) return false;
  toast.warning(t("reinstate.said"), { description: listed(t, unshown), duration: 20_000 });
  return true;
}

/** After an undo on the cover board has reinstated: what the lessons that go ahead again meet. The undo stands whatever the question answers. */
export async function sayReinstatedClashes(t: DayMoveWords, lessonIds: readonly string[], lessonText: (lessonId: string) => string): Promise<void> {
  if (lessonIds.length === 0) return;
  // Without `open=1`: a teacher who is absent is said by the board itself.
  const { rows, unread } = await fetchStandingStops(STANDING_STOPS, lessonIds);
  // One that is still cancelled was not reinstated by the undo, and meets nobody.
  const going = rows.filter((row) => row.status === "SCHEDULED");
  if (going.length > 0) {
    toast.warning(t("reinstate.saidMany", { count: going.length }), { description: going.map((row) => `${lessonText(row.lessonId)}: ${listed(t, row.stops)}`).join(" — "), duration: 20_000 });
  }
  if (unread > 0) toast.warning(t("reinstate.unknown", { count: unread }), { duration: 20_000 });
}
