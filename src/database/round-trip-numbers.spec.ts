import { logRoundTrip, measureRoundTrip, ROUND_TRIP_LOG } from './round-trip';

/*
 * What round-trip.spec.ts leaves to a mutant (found by mutating round-trip.ts and running that spec alone):
 *   - the five seconds ending AT five seconds, and not one statement later;
 *   - the five seconds starting after the first statement, which may take long to open the connection, and not before it;
 *   - the line's four numbers in their places (that spec's line has four equal ones) and its sample count when fewer than fifty were taken;
 *   - the clock the API really uses: the test that fails on its 30th statement runs it and says nothing of what it read, and every other test passes its own.
 */

/** A clock that only a query moves: each call to the query takes the next of these milliseconds (the last one again when they run out). */
function world(times: readonly number[]) {
  let at = 0;
  let sent = 0;
  return {
    now: () => at,
    query: jest.fn(async () => {
      at += times[Math.min(sent, times.length - 1)]!;
      sent += 1;
    }),
  };
}

const logger = () => ({ log: jest.fn(), warn: jest.fn() });

describe('the five seconds', () => {
  it('are used up at five seconds: a fifth statement that ends exactly there is the last', async () => {
    const { now, query } = world([0, 1_000]);
    await expect(measureRoundTrip(query, now)).resolves.toMatchObject({ samples: 5, median: 1_000 });
    expect(query).toHaveBeenCalledTimes(6);
  });

  it('start after the first statement: one that takes 4.9 s to open the connection leaves fifty more their whole budget', async () => {
    const { now, query } = world([4_900, ...Array.from({ length: 50 }, () => 90)]);
    await expect(measureRoundTrip(query, now)).resolves.toEqual({ samples: 50, min: 90, median: 90, p90: 90, max: 90 });
  });
});

describe('the line', () => {
  it('puts each number where its name says (fifty different times: 1 ms to 50 ms)', async () => {
    const { now, query } = world([40, ...Array.from({ length: 50 }, (_, index) => index + 1)]);
    const log = logger();
    await logRoundTrip(query, log, now);
    expect(log.log.mock.calls).toEqual([[`${ROUND_TRIP_LOG}: median 25.0 ms, p90 45.0 ms, min 1.0 ms, max 50.0 ms (50 x SELECT 1)`]]);
  });

  it('says how many statements it was made of when the five seconds ended it (seven)', async () => {
    const { now, query } = world([0, 700, 710, 720, 730, 740, 750, 760, 770]);
    const log = logger();
    await logRoundTrip(query, log, now);
    expect(log.log.mock.calls).toEqual([[`${ROUND_TRIP_LOG}: median 730.0 ms, p90 760.0 ms, min 700.0 ms, max 760.0 ms (7 x SELECT 1)`]]);
  });
});

describe('the clock the API uses', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is the one with a fraction of a millisecond: every reading moves it two milliseconds, and each statement is two', async () => {
    let reading = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => (reading += 2));
    await expect(measureRoundTrip(async () => undefined)).resolves.toEqual({ samples: 50, min: 2, median: 2, p90: 2, max: 2 });
  });
});

describe('the median and the 90th percentile of any number of statements, against a count of its own', () => {
  /** A fixed sequence, so that a failure is the same on every run. */
  const seeded = (seed: number) => () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 2 ** 32;
  };

  it.each([5, 6, 7, 10, 11, 49, 50])('is the nearest rank of %i statements, in integers (ties and all)', async (count) => {
    const random = seeded(count);
    for (let round = 0; round < 40; round++) {
      const times = Array.from({ length: count }, () => 1 + Math.floor(random() * 20));
      // Fewer than fifty are taken by the five seconds ending: the last statement is the one that takes them, and is counted too.
      const taken = count < 50 ? [...times, 5_000] : times;
      const { now, query } = world([0, ...taken]);
      const sorted = [...taken].sort((a, b) => a - b);
      const rank = (percent: number) => sorted[Math.ceil((percent * sorted.length) / 100) - 1];
      await expect(measureRoundTrip(query, now)).resolves.toEqual({
        samples: sorted.length,
        min: sorted[0],
        median: rank(50),
        p90: rank(90),
        max: sorted[sorted.length - 1],
      });
    }
  });

  it('is the lower of the two middle times when the number is even (the nearest rank, not the mean)', async () => {
    const { now, query } = world([0, 10, 20, 30, 40, 50, 5_000]);
    await expect(measureRoundTrip(query, now)).resolves.toMatchObject({ samples: 6, median: 30, p90: 5_000 });
  });
});
