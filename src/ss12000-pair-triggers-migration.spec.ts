import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 20270321090000, SS12000:s triggrar läser ändringstabellerna en gång: the facts the migration states about other files, held to those files
 * so that a later edit of either side is not silent.
 *
 *   - its guard names, for each of the 25 functions, the md5 of the body that stood before it, and that is the body of
 *     scripts/test/legacy-ss12000-pair-triggers.sql, the file the way back runs: put back, the functions are exactly what the guard asks for;
 *   - the guard stops with a message that names the way out (a stopped migration is not marked rolled back: prisma migrate deploy answers P3009
 *     until `prisma migrate resolve --rolled-back <this migration>` is run, and the next deploy must not be blocked by a message that does not say so).
 */
const ROOT = join(__dirname, '..');
const NAME = '20270321090000_ss12000s_triggrar_parar_andringstabellerna_utan_nastlad_slinga';
const migration = readFileSync(join(ROOT, 'prisma', 'migrations', NAME, 'migration.sql'), 'utf8');
const legacy = readFileSync(join(ROOT, 'scripts', 'test', 'legacy-ss12000-pair-triggers.sql'), 'utf8');

/** The text between the dollar quotes of a function's CREATE, as the catalogue keeps it (prosrc). */
function bodyIn(sql: string, name: string): string {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION app.${name}()`);
  if (start < 0) throw new Error(`${name} is not defined here`);
  const open = sql.indexOf('$function$', start) + '$function$'.length;
  return sql.slice(open, sql.indexOf('$function$', open));
}

describe(NAME, () => {
  const guard = [...migration.matchAll(/\('(ss12000_v_\w+)', '([0-9a-f]{32})'\)/g)].map((match) => [match[1]!, match[2]!] as const);

  it('asks for exactly the 25 bodies the way back puts back (md5 of each legacy body)', () => {
    expect(guard).toHaveLength(25);
    for (const [name, md5] of guard) {
      expect([name, createHash('md5').update(bodyIn(legacy, name), 'utf8').digest('hex')]).toEqual([name, md5]);
    }
    expect([...legacy.matchAll(/CREATE OR REPLACE FUNCTION app\.(\w+)\(\)/g)].map((match) => match[1]).sort()).toEqual(guard.map(([name]) => name).sort());
  });

  it('stops with a message that says nothing is changed and names the way out, by the folder\'s own name', () => {
    const raise = /RAISE EXCEPTION 'app\.% har ändrats[^;]*;/.exec(migration)?.[0] ?? '';
    expect(raise).toContain('ingenting är ändrat');
    expect(raise).toContain(`prisma migrate resolve --rolled-back ${NAME}`);
  });
});
