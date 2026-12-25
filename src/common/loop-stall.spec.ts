import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOOP_STALL_LOG, LOOP_STALL_QUIET_MS, LOOP_STALL_TICK_MS, watchLoopStalls } from './loop-stall';

/* THE LOG'S LINE FOR A STALLED EVENT LOOP: held with a clock of its own, so that what is late is what the test says it is. */
describe('a stall of more than a second is one line in the log', () => {
  let clock = 0;
  let warn: jest.Mock;
  let stop: () => void;

  beforeEach(() => {
    jest.useFakeTimers();
    clock = 0;
    warn = jest.fn();
    stop = watchLoopStalls({ warn }, () => clock);
  });
  afterEach(() => {
    stop();
    jest.useRealTimers();
  });

  /** The timer fires once, `late` milliseconds after it was due. */
  const tick = (late = 0): void => {
    clock += LOOP_STALL_TICK_MS + late;
    jest.advanceTimersByTime(LOOP_STALL_TICK_MS);
  };

  it('says nothing while the timer is on time, or late by a second or less', () => {
    for (let at = 0; at < 20; at += 1) tick();
    tick(1_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it('says how long it stood, and nothing else', () => {
    tick();
    tick(1_400);
    expect(warn.mock.calls).toEqual([[`${LOOP_STALL_LOG} for 1.4 s`]]);
  });

  it('says it at most once a minute, and again when the minute has passed', () => {
    tick(2_000);
    tick(3_000);
    expect(warn).toHaveBeenCalledTimes(1);
    for (let passed = 0; passed < LOOP_STALL_QUIET_MS; passed += LOOP_STALL_TICK_MS) tick();
    tick(1_500);
    expect(warn.mock.calls).toEqual([[`${LOOP_STALL_LOG} for 2.0 s`], [`${LOOP_STALL_LOG} for 1.5 s`]]);
  });

  it('goes on when the logger throws', () => {
    warn.mockImplementation(() => {
      throw new Error('log');
    });
    expect(() => tick(2_000)).not.toThrow();
  });

  it('stops when told to', () => {
    stop();
    tick(5_000);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('main.ts', () => {
  it('watches for stalls once the API listens, with the logger that says it is running', () => {
    const main = readFileSync(join(__dirname, '../..', 'src/main.ts'), 'utf8');
    expect(main).toContain("const logger = new Logger('Bootstrap');\n  logger.log(`Rastra API running");
    expect(main).toMatch(/\n  await app\.listen\(port\);[^]*?\n  watchLoopStalls\(logger\);\n/);
  });
});
