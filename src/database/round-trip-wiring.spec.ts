import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { logRoundTrip, ROUND_TRIP_DELAY_MS, ROUND_TRIP_LOG } from './round-trip';

/*
 * What round-trip.spec.ts leaves to a mutant in main.ts and in the guide (found by mutating them and running that spec alone):
 *   - the statement that is measured: `SELECT 2`, `SELECT pg_sleep(1)` and `$executeRaw` all passed, and the line says "SELECT 1";
 *   - the logger the line goes to, and the ten seconds (the constant is not read anywhere else), which the guide says in words;
 *   - the guide's words for the two warnings, which a reader greps for, and its sentences that the API never stops and never prints the address.
 */
const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8');
const flat = (text: string) => text.replace(/\s+/g, ' ');

const logger = () => ({ log: jest.fn(), warn: jest.fn() });
const world = (times: readonly number[]) => {
  let at = 0;
  let sent = 0;
  return {
    now: () => at,
    query: jest.fn(async () => {
      at += times[Math.min(sent, times.length - 1)]!;
      sent += 1;
    }),
  };
};

describe('main.ts', () => {
  const main = read('src/main.ts');

  it('measures `SELECT 1`, the statement the line names, through the raw query that reads rows back', () => {
    expect(main).toContain('logRoundTrip(() => app.get(PrismaService).$queryRaw`SELECT 1`, logger), ROUND_TRIP_DELAY_MS)');
  });

  it('says the line on the Bootstrap logger, the one that says the API is running', () => {
    expect(main).toContain("const logger = new Logger('Bootstrap');\n  logger.log(`Rastra API running");
  });
});

describe('the guide', () => {
  const guide = flat(read('docs/DEPLOYMENT.md'));

  it('says ten seconds after each start, and the constant is ten seconds', () => {
    expect(ROUND_TRIP_DELAY_MS).toBe(10_000);
    expect(guide).toContain('Ten seconds after each start it says one line');
  });

  it.each([
    ['too slow', world([0, 2_000])],
    ['could not be measured', null],
  ])('names the warning the API writes when it is %s, in the words the API writes it', async (_name, made) => {
    const log = logger();
    if (made) await logRoundTrip(made.query, log, made.now);
    else
      await logRoundTrip(async () => {
        throw new Error('down');
      }, log);
    const written = log.warn.mock.calls[0]![0] as string;
    expect(written.startsWith(`${ROUND_TRIP_LOG}: `)).toBe(true);
    expect(guide).toContain(`\`${written.slice(ROUND_TRIP_LOG.length + 2)}\``);
  });

  it('says that the API\'s image has no psql (the Dockerfile is read for it in round-trip.spec.ts), that the warnings never stop the API and that the line never holds the address or the password', () => {
    expect(guide).toContain("the API's image has no `psql`");
    expect(guide).toContain('warnings and never stop the API');
    expect(guide).toContain('The line never holds the address or the password of the database');
  });
});
