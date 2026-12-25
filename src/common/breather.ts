/**
 * Gives the event loop back in a long stretch of work. The API is one process (one replica in production): while a proposal counts, no other request of it is answered, and the planner's
 * awaits do not help, since the judge answers most of them from memory and a resolved promise never lets a waiting request in (measured, docs/DEPLOYMENT.md §5.5).
 *
 * `await breathe()` between units of work that each take far less than the limit (200 ms) lets everything that waits run once the process has held the loop for `sliceMs` since it last did, and
 * costs nothing otherwise. It changes no answer: nothing is reordered, only paused. One breather for one request, so that its stretches are measured from one clock.
 */
export type Breathe = () => Promise<void>;

/** The stretch a caller holds the loop before it gives it back: a quarter of the limit, so that one unit of work after the last check still ends inside it. */
export const BREATHE_SLICE_MS = 50;

export function createBreather(sliceMs: number = BREATHE_SLICE_MS, now: () => number = () => performance.now()): Breathe {
  let since = now();
  return async () => {
    if (now() - since < sliceMs) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    since = now();
  };
}
