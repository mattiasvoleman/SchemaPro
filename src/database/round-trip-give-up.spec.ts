import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GIVE_UP_MS, logRoundTrip, ROUND_TRIP_LOG } from './round-trip';

/*
 * The measurement is "five seconds" of samples, and the line "one line in the log, whatever happens". Neither holds for a statement that does not come back:
 * measured on the real API behind a proxy that goes silent without closing its sockets, the promise of logRoundTrip never settled, and no line was ever
 * written (a pool held by long transactions ended it after 10.0 s, with "could not be measured": the pool's wait, not the five seconds). And a logger that
 * throws made the last `warn` of logRoundTrip reject, which `void` in main.ts turns into an unhandled rejection, which ends the process.
 */
const logger = () => ({ log: jest.fn(), warn: jest.fn() });
const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8');

describe('a statement that never comes back', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('is said after the time it is given, in one warning and no numbers', async () => {
    expect(GIVE_UP_MS).toBe(30_000);
    const log = logger();
    const done = logRoundTrip(() => new Promise(() => undefined), log);
    await jest.advanceTimersByTimeAsync(GIVE_UP_MS - 1);
    expect(log.warn).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await done;
    expect(log.warn.mock.calls).toEqual([[`${ROUND_TRIP_LOG}: no answer in 30 s`]]);
    expect(log.log).not.toHaveBeenCalled();
  });

  it('is not said twice when it comes back after the line', async () => {
    expect(GIVE_UP_MS).toBe(30_000);
    const log = logger();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const done = logRoundTrip(() => held, log);
    await jest.advanceTimersByTimeAsync(GIVE_UP_MS);
    await done;
    release();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.log).not.toHaveBeenCalled();
  });

  it('leaves no timer behind when the measurement is made in time', async () => {
    const log = logger();
    let at = 0;
    await logRoundTrip(
      async () => {
        at += 1;
      },
      log,
      () => at,
    );
    expect(log.log).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('a logger that throws', () => {
  const throwing = () => ({
    log: jest.fn(() => {
      throw new Error('logger is closed');
    }),
    warn: jest.fn(() => {
      throw new Error('logger is closed');
    }),
  });

  it('does not make logRoundTrip reject when the line is made', async () => {
    let at = 0;
    await expect(
      logRoundTrip(
        async () => {
          at += 1;
        },
        throwing(),
        () => at,
      ),
    ).resolves.toBeUndefined();
  });

  it('does not make it reject when the statement fails either', async () => {
    await expect(
      logRoundTrip(async () => {
        throw new Error('connect ECONNREFUSED');
      }, throwing()),
    ).resolves.toBeUndefined();
  });
});

describe('the guide', () => {
  it('names the third warning in the words the API writes it, and what each of the three means', () => {
    const guide = read('docs/DEPLOYMENT.md').replace(/\s+/g, ' ');
    expect(guide).toContain(`\`no answer in ${GIVE_UP_MS / 1000} s\``);
    expect(guide).toContain('There are three more lines, and they are warnings and never stop the API');
  });
});
