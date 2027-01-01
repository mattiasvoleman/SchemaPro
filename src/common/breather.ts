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
/**
 * A whole turn of the loop, which is two immediates. One alone, asked from a callback of I/O (the database's answer, after which a count begins), runs before the loop has read the network again,
 * so that what waits was let in only after the next slice: a request that arrived during one slice was answered after the second with one immediate, and after the first with two.
 */
const wholeTurn = (resolve: () => void): void => void setImmediate(() => setImmediate(resolve));
const nextTurn = (): Promise<void> => (queue = queue.then(() => new Promise<void>(wholeTurn)));

/** The stretch a caller holds the loop before it gives it back: a quarter of the limit, so that one unit of work after the last check still ends inside it. */
export const BREATHE_SLICE_MS = 50;

/** What a stretch of work ends with once whoever asked for it has said stop (`stoppable`). */
export class WorkStopped extends Error {
  constructor() {
    super('stopped');
    this.name = 'WorkStopped';
  }
}

/** A breather that also ends the work it breathes for once its caller has said stop: the unit of work after the check is not begun. */
export function stoppable(breathe: Breathe, stopped: () => boolean): Breathe {
  return Object.assign(
    async (): Promise<void> => {
      await breathe();
      if (stopped()) throw new WorkStopped();
    },
    { away: breathe.away },
  );
}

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
