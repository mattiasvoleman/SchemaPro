import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { logRoundTrip, measureRoundTrip, ROUND_TRIP_LOG } from './round-trip';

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

describe('measureRoundTrip', () => {
  it('counts fifty round trips after the first, which may open the connection', async () => {
    const { now, query } = world([900, ...Array.from({ length: 50 }, (_, index) => 50 - index)]);
    await expect(measureRoundTrip(query, now)).resolves.toEqual({ samples: 50, min: 1, median: 25, p90: 45, max: 50 });
    expect(query).toHaveBeenCalledTimes(51);
  });

  it('answers only times that were measured, of an odd number of samples too', async () => {
    // 700 ms each: the eighth begins at 4.9 s, inside the five seconds, and no ninth does.
    const { now, query } = world([0, 700, 710, 720, 730, 740, 750, 760, 770]);
    const trip = await measureRoundTrip(query, now);
    expect(trip).toEqual({ samples: 7, min: 700, median: 730, p90: 760, max: 760 });
  });

  it('stops when the five seconds are used, and says nothing of fewer than five', async () => {
    const slow = world([0, 1_100]);
    await expect(measureRoundTrip(slow.query, slow.now)).resolves.toMatchObject({ samples: 5, median: 1_100 });
    const slower = world([0, 1_300]);
    await expect(measureRoundTrip(slower.query, slower.now)).resolves.toBeNull();
    expect(slower.query).toHaveBeenCalledTimes(5);
  });
});

describe('logRoundTrip', () => {
  it('says one line, in milliseconds', async () => {
    const { now, query } = world([40, 1.25]);
    const log = logger();
    await logRoundTrip(query, log, now);
    expect(log.log.mock.calls).toEqual([[`${ROUND_TRIP_LOG}: median 1.3 ms, p90 1.3 ms, min 1.3 ms, max 1.3 ms (50 x SELECT 1)`]]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('says that it was too slow to measure, and no numbers', async () => {
    const { now, query } = world([0, 2_000]);
    const log = logger();
    await logRoundTrip(query, log, now);
    expect(log.warn.mock.calls).toEqual([[`${ROUND_TRIP_LOG}: too slow to measure in 5 s`]]);
    expect(log.log).not.toHaveBeenCalled();
  });

  it.each([1, 2, 30])('never rejects and never says the error, which can hold the connection string (query %i fails)', async (failing) => {
    let sent = 0;
    const log = logger();
    await expect(
      logRoundTrip(async () => {
        sent += 1;
        if (sent === failing) throw new Error('connect ECONNREFUSED postgresql://app:secret@db.example.com');
      }, log),
    ).resolves.toBeUndefined();
    expect(log.warn.mock.calls).toEqual([[`${ROUND_TRIP_LOG}: could not be measured`]]);
    expect(log.log).not.toHaveBeenCalled();
  });

  it('never rejects when the query throws before it returns a promise', async () => {
    const log = logger();
    const broken = (() => {
      throw new Error('secret');
    }) as unknown as () => Promise<unknown>;
    await expect(logRoundTrip(broken, log)).resolves.toBeUndefined();
    expect(log.warn.mock.calls).toEqual([[`${ROUND_TRIP_LOG}: could not be measured`]]);
  });
});

describe('where it runs and what is said of it', () => {
  const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8');

  it('is started after the API listens, is not awaited, and does not hold a process that is shutting down', () => {
    const main = read('src/main.ts');
    const start = main.indexOf('setTimeout(() => void logRoundTrip(');
    expect(start).toBeGreaterThan(main.indexOf('await app.listen(port)'));
    expect(main.slice(start)).toMatch(/^setTimeout\(\(\) => void logRoundTrip\(.*, ROUND_TRIP_DELAY_MS\)\.unref\(\);\n/);
    expect(main).not.toMatch(/await logRoundTrip/);
    // A throw in bootstrap ends the process: the service is looked up where a failure is one line in the log.
    expect(main.match(/app\.get\(PrismaService\)/g)).toHaveLength(1);
    expect(main).toContain('logRoundTrip(() => app.get(PrismaService).');
  });

  it('is the number DEPLOYMENT.md says to read: its example is a line the API writes, and it no longer asks for psql, which the image does not have', async () => {
    const guide = read('docs/DEPLOYMENT.md');
    const example = new RegExp('`' + ROUND_TRIP_LOG + ': median [\\d.]+ ms, p90 [\\d.]+ ms, min [\\d.]+ ms, max [\\d.]+ ms \\(50 x SELECT 1\\)`');
    expect(guide).toMatch(example);
    const log = logger();
    const { now, query } = world([0, 2]);
    await logRoundTrip(query, log, now);
    expect(`\`${log.log.mock.calls[0]![0]}\``).toMatch(example);
    expect(guide).not.toContain(`psql "$DATABASE_URL" -c '\\timing'`);
    expect(read('Dockerfile')).not.toMatch(/postgresql-client|\bpsql\b/);
  });
});
