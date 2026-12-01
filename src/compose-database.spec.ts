import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The database CI and the nightly gates run against is docker-compose.yml's, and it runs with JIT off, as production does. Postgres's own default is on: a query whose estimated cost passes
 * `jit_above_cost` is compiled each time it runs (30 to 200 ms for the row-level security of the lessons' table), so that a probe's time limit measured the compiler and fell on three of six
 * runs of 2026-11-30 (probe-lokal.ts (lf), which says what the database says of its two reads). It reads a file and imports nothing from src/.
 */
describe("docker-compose.yml's database", () => {
  const compose = readFileSync(join(__dirname, '..', 'docker-compose.yml'), 'utf8');
  const database = compose.slice(compose.indexOf('\n  db:\n'), compose.indexOf('\n  migrate:\n'));

  it('runs with JIT off, as production does', () => {
    expect(database).toContain('image: postgres:');
    expect(database).toMatch(/^ {4}command: \["postgres", "-c", "jit=off"\]$/m);
  });
});
