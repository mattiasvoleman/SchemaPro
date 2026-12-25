/**
 * Gives the event loop back in a long stretch of work. The API is one process (one replica in production): while a proposal counts, no other request of it is answered, and the planner's
 * awaits do not help, since the judge answers most of them from memory and a resolved promise never lets a waiting request in (measured, docs/DEPLOYMENT.md §5.5).
 *
 * `await breathe()` between units of work that each take far less than the limit (200 ms) lets everything that waits run once the process has held the loop for `sliceMs` since it last did, and
 * costs nothing otherwise. It changes no answer: nothing is reordered, only paused. One breather for one request, so that its stretches are measured from one clock.
 */
export type Breathe = (() => Promise<void>) & {
  /** Milliseconds this breather has waited for its turn back: other requests' work, which a time budget of its own should not count. */
  readonly away?: () => number;
};

/** One queue for the process: of the breathers that wait, one resumes in each turn of the loop. Without it every waiting request resumes in the same turn, and the turn holds a slice of each. */
let queue: Promise<void> = Promise.resolve();
const nextTurn = (): Promise<void> => (queue = queue.then(() => new Promise<void>((resolve) => setImmediate(resolve))));

/** The stretch a caller holds the loop before it gives it back: a quarter of the limit, so that one unit of work after the last check still ends inside it. */
export const BREATHE_SLICE_MS = 50;

export function createBreather(sliceMs: number = BREATHE_SLICE_MS, now: () => number = () => performance.now()): Breathe {
  let since = now();
  let away = 0;
  const breathe = async (): Promise<void> => {
    if (now() - since < sliceMs) return;
    const left = now();
    await nextTurn();
    since = now();
    away += since - left;
  };
  return Object.assign(breathe, { away: () => away });
}
