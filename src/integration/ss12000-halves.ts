/**
 * The halves of a cut lesson, as SS12000 v1 shows them (E6-2b, M-4).
 *
 * A lesson that is cut at a week (lesson-split.service.ts) becomes two lessons, or three, with the same subject, class, weekday and clock: each of them runs for its own
 * weeks, and each is joined to the one it was cut from by a band (`MasterLesson.splitOfId`). A v1 activity says a weekday and a clock and nothing about weeks, so the
 * halves read as two (or three) activities that are the same lesson twice. The chain of halves is shown as ONE activity, the half that applies today, else the nearest
 * (the rule `snapshotFor` uses for a snapshot: the one valid today, else the next one ahead, else the last one before), and its events and the events of the others carry
 * that half's id as `activityId`, so that every event names an activity the list has. A lesson that was never cut is not touched: no band, nothing here.
 */

/** A lesson as the choice reads it: the band and the weeks. A parked lesson is no activity and joins the chain, but is never the one shown. */
export interface BandedLesson {
  id: string;
  splitOfId?: string | null;
  startDate?: Date | null;
  endDate?: Date | null;
  isParked?: boolean;
}

const OPEN_FROM = '0000-01-01';
const OPEN_TO = '9999-12-31';
const dayOf = (value: Date | null | undefined, open: string): string => (value ? value.toISOString().slice(0, 10) : open);

/** Whether any lesson of the list is cut from another (the common answer is no, and nothing else is asked then). */
export function hasBands(lessons: readonly BandedLesson[]): boolean {
  return lessons.some((lesson) => (lesson.splitOfId ?? null) !== null);
}

/**
 * For every chain of halves in `lessons` (the lessons joined by their bands), the half to show: the one whose weeks hold `today` (the one that began last, if the weeks
 * overlap), else the one that begins next, else the one that ended last (ties by id). The answer is each of the others, hidden, by the id of the half that stands for them.
 * A band to a lesson that is not in the list joins nothing. A chain with no lesson that is not parked has nothing to show and hides nothing.
 */
export function shownHalves(lessons: readonly BandedLesson[], today: string): Map<string, string> {
  const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  // The chain of each lesson, by the lesson at the foot of its bands (a band that is not in the list stops there; a ring of bands, which the table's keys do not make, stops at the first seen).
  const footOf = (lesson: BandedLesson): string => {
    const seen = new Set<string>([lesson.id]);
    let at = lesson;
    for (;;) {
      const parent = at.splitOfId ? byId.get(at.splitOfId) : undefined;
      if (!parent || seen.has(parent.id)) return at.id;
      seen.add(parent.id);
      at = parent;
    }
  };
  const chains = new Map<string, BandedLesson[]>();
  for (const lesson of lessons) {
    const foot = footOf(lesson);
    chains.set(foot, [...(chains.get(foot) ?? []), lesson]);
  }
  const hidden = new Map<string, string>();
  for (const members of chains.values()) {
    if (members.length < 2) continue;
    const candidates = members.filter((lesson) => !lesson.isParked);
    if (candidates.length < 2) continue;
    const from = (lesson: BandedLesson) => dayOf(lesson.startDate, OPEN_FROM);
    const to = (lesson: BandedLesson) => dayOf(lesson.endDate, OPEN_TO);
    const byIdThen = (a: BandedLesson, b: BandedLesson, order: number) => order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const now = candidates.filter((lesson) => from(lesson) <= today && today <= to(lesson)).sort((a, b) => byIdThen(a, b, from(b).localeCompare(from(a))));
    const ahead = candidates.filter((lesson) => from(lesson) > today).sort((a, b) => byIdThen(a, b, from(a).localeCompare(from(b))));
    const before = candidates.filter((lesson) => to(lesson) < today).sort((a, b) => byIdThen(a, b, to(b).localeCompare(to(a))));
    const shown = (now[0] ?? ahead[0] ?? before[0])!;
    for (const lesson of candidates) if (lesson.id !== shown.id) hidden.set(lesson.id, shown.id);
  }
  return hidden;
}
