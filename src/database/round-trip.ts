import type { Logger } from '@nestjs/common';

/**
 * WHAT ONE STATEMENT COSTS on its way to the database and back, said once in the API's log.
 *
 * The limits of the long writes (a publication's 120 s, a mass edit's 15 s) are spent on round trips, so what they can hold depends on this number, and it can only be
 * measured where the API runs: the image has no psql (Dockerfile), and a measurement from a laptop says something else. So the API measures it itself, once, a little after
 * it has started (main.ts). Nobody waits for it and it can never stop the API from starting: a failure is one line that says so, without the driver's error, which can
 * hold the connection string.
 */
export const ROUND_TRIP_LOG = 'Database round trip';
/** After the burst of the start (the jobs' first passes), which would be measured as the network's. */
export const ROUND_TRIP_DELAY_MS = 10_000;
const SAMPLES = 50;
const FEWEST_SAMPLES = 5;
/** A database a long way off is said after fewer samples rather than measured for long. */
const BUDGET_MS = 5_000;

export interface RoundTrip {
  samples: number;
  min: number;
  median: number;
  p90: number;
  max: number;
}

/** The round trips of `query` one after another, in milliseconds, or null when too few were made to say anything. The first one is not counted: it may open the connection. */
export async function measureRoundTrip(
  query: () => Promise<unknown>,
  now: () => number = () => performance.now(),
): Promise<RoundTrip | null> {
  await query();
  const taken: number[] = [];
  const began = now();
  while (taken.length < SAMPLES && now() - began < BUDGET_MS) {
    const sent = now();
    await query();
    taken.push(now() - sent);
  }
  if (taken.length < FEWEST_SAMPLES) return null;
  taken.sort((a, b) => a - b);
  // The nearest rank: a time that was measured, never one between two of them.
  const at = (share: number): number => taken[Math.ceil(share * taken.length) - 1]!;
  return { samples: taken.length, min: taken[0]!, median: at(0.5), p90: at(0.9), max: taken[taken.length - 1]! };
}

/** One line in the log, whatever happens. Never rejects. */
export async function logRoundTrip(
  query: () => Promise<unknown>,
  logger: Pick<Logger, 'log' | 'warn'>,
  now?: () => number,
): Promise<void> {
  try {
    const trip = await measureRoundTrip(query, now);
    if (trip === null) {
      logger.warn(`${ROUND_TRIP_LOG}: too slow to measure in ${BUDGET_MS / 1000} s`);
      return;
    }
    const ms = (value: number): string => value.toFixed(1);
    logger.log(
      `${ROUND_TRIP_LOG}: median ${ms(trip.median)} ms, p90 ${ms(trip.p90)} ms, min ${ms(trip.min)} ms, max ${ms(trip.max)} ms (${trip.samples} x SELECT 1)`,
    );
  } catch {
    logger.warn(`${ROUND_TRIP_LOG}: could not be measured`);
  }
}
