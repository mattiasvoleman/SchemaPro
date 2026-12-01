import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The database CI and the nightly gates run against is docker-compose.yml's, and it runs with JIT off, as production does. Postgres's own default is on: a query whose estimated cost passes
 * `jit_above_cost` is compiled each time it runs (30 to 200 ms for the row-level security of the lessons' table), so that a probe's time limit measured the compiler and fell on three of six
 * runs of 2026-11-30 (probe-lokal.ts (lf), which says what the database says of its two reads). It reads a file and imports nothing from src/.
 *
 * The `db` service is the lines from `  db:` to the next key at the same depth (not up to a service called `migrate`), and what the spec holds is what Compose would run: one `command` that
 * is the list postgres, -c, jit=off (in either quote, with or without a comment after it), and nothing in the service that stops the command from being the one that runs (an `entrypoint`
 * of its own, a `profiles` list that keeps the service from starting).
 */
describe("docker-compose.yml's database", () => {
  const compose = readFileSync(join(__dirname, '..', 'docker-compose.yml'), 'utf8').replace(/\r\n/g, '\n');
  const lines = compose.split('\n');
  const from = lines.indexOf('  db:');
  const to = lines.findIndex((line, at) => at > from && /^ {2}\S/.test(line));
  const database = from < 0 ? [] : lines.slice(from + 1, to < 0 ? lines.length : to);
  const keys = database.filter((line) => /^ {4}\S/.test(line) && !line.trimStart().startsWith('#'));

  it('is a postgres image', () => {
    expect(keys.filter((line) => /^ {4}image: postgres:/.test(line))).toHaveLength(1);
  });

  /**
   * What a command line makes of `jit`: Postgres takes the last of a setting given twice. null when the words are not `postgres` and then `-c name=value` pairs, which is the one form the
   * spec reads; any other setting beside jit is the database's own business (a log threshold, a connection limit added tomorrow must not fail this spec).
   */
  const jitOf = (words: string[]): string | undefined | null => {
    if (words[0] !== 'postgres' || (words.length - 1) % 2 !== 0) return null;
    let jit: string | undefined;
    for (let at = 1; at < words.length; at += 2) {
      const setting = /^([a-z_.]+)=(.*)$/.exec(words[at + 1] ?? '');
      if (words[at] !== '-c' || setting === null) return null;
      if (setting[1] === 'jit') jit = setting[2];
    }
    return jit;
  };

  it('reads what the command makes of jit, whatever else it sets', () => {
    expect(jitOf(['postgres', '-c', 'jit=off'])).toBe('off');
    expect(jitOf(['postgres', '-c', 'max_connections=200', '-c', 'jit=off', '-c', 'log_min_duration_statement=500'])).toBe('off');
    expect(jitOf(['postgres', '-c', 'jit=off', '-c', 'jit=on'])).toBe('on');
    expect(jitOf(['postgres', '-c', 'jit=on', '-c', 'jit=off'])).toBe('off');
    expect(jitOf(['postgres', '-c', 'max_connections=200'])).toBeUndefined();
    expect(jitOf(['postgres', 'jit=off'])).toBeNull();
    expect(jitOf(['sh', '-c', 'jit=off'])).toBeNull();
  });

  it('runs with JIT off, as production does', () => {
    const commands = keys.filter((line) => /^ {4}command:/.test(line));
    expect(commands).toHaveLength(1);
    const list = /^ {4}command: \[(.*?)\]\s*(#.*)?$/.exec(commands[0]!);
    expect(list).not.toBeNull();
    expect(jitOf(list![1]!.split(',').map((word) => word.trim().replace(/^(["'])(.*)\1$/, '$2')))).toBe('off');
  });

  it('starts, and with that command', () => {
    expect(keys.filter((line) => /^ {4}(entrypoint|profiles):/.test(line))).toEqual([]);
  });
});
