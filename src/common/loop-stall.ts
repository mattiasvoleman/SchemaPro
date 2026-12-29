import type { Logger } from '@nestjs/common';

/**
 * WHEN THE EVENT LOOP HAS STOOD STILL (docs/DEPLOYMENT.md §5.5): the API is one process, and whatever holds its loop holds every request that waits. A timer that asks to fire every
 * 100 ms says how late it was, and a stall of more than a second is one line in the log, at most one a minute, with the time and nothing about any school, person or request: it says
 * whether it happens in production, and that something else than the fill proposal (common/breather.ts) does it. A lower bound: a stall that began just before a tick was due is
 * counted from the tick, so up to a tick of it is missed.
 */
export const LOOP_STALL_LOG = 'Event loop stalled';
export const LOOP_STALL_TICK_MS = 100;
export const LOOP_STALL_MS = 1_000;
export const LOOP_STALL_QUIET_MS = 60_000;

/** Watches until the returned function is called. The timer holds no process that is shutting down, and a logger that throws ends none. */
export function watchLoopStalls(logger: Pick<Logger, 'warn'>, now: () => number = () => performance.now()): () => void {
  let last = now();
  let saidAt = Number.NEGATIVE_INFINITY;
  const timer = setInterval(() => {
    const at = now();
    const late = at - last - LOOP_STALL_TICK_MS;
    last = at;
    if (late <= LOOP_STALL_MS || at - saidAt < LOOP_STALL_QUIET_MS) return;
    saidAt = at;
    try {
      logger.warn(`${LOOP_STALL_LOG} for ${(late / 1000).toFixed(1)} s`);
    } catch {
      // A logger that throws must not become an uncaught exception, which ends the process.
    }
  }, LOOP_STALL_TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
