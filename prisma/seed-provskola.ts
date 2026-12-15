/**
 * Provskolan, for the first-schedule test of docs/provplan-forsta-schemat.md and for M12's measurements: a school of the size and form of a real one, with
 * nothing laid on its board, made beside the demo school and the högstadium school and touching neither.
 *
 * The demo school (prisma/seed.ts) has 86 bricks, and the board fills it in one go: a dialog that goes in rounds, the *Får flytta* chain and a real remainder
 * need a school of real size. This school is the corpus week of 30 classes in years 4–9 (724 lessons in a term, 302 posts, 163 teachers, 660 pupils, 53
 * rooms), made as the rows a school has (prisma/provskola.ts), so that the board's own services lay it the way they lay a school's.
 *
 *   npm run db:seed-provskola                          make it (a school with the slug `provskolan` already there: nothing is changed)
 *   npm run db:seed-provskola -- --reset               delete it and make it again
 *   npm run db:seed-provskola -- --week <file.json>    make it from another week in the same document form (scripts/bench/first-schedule-export.py,
 *                                                      optimization-engine/benchmarks/form_week.py). The file is the operator's and is read, never copied
 *                                                      or named in the output.
 *   npm run db:seed-provskola -- --group-years         give the teaching groups a year (their members' classes' lowest), as a school that has filled in *Årskurs* for them has
 *   npm run db:seed-provskola -- --room-names by-type  name the rooms by their kind (`Gymnastiksal 1`) and not `Sal 01`, in the order of the ids: see PlanOptions.roomNames
 *
 * Connects via DIRECT_URL (table owner), as the other seeds do; never run it with production credentials: where its school is not there it makes it only in a
 * database that holds no school with a person at a real address (NOT SEEDED, exit 1), and --reset deletes only a school whose every person is at its own domain
 * (NOT RESET, exit 1; docs/DEPLOYMENT.md §37). All people are invented, their authIds random and linked to no Supabase user: the school has no login. To open
 * it in the web, link its administrator to a Supabase user as the demo school's is (docs/DEPLOYMENT.md §15.6).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { createPgAdapter } from '../src/database/pool-config';
import { refusalText, type DemoSpec } from '../src/demo-school/demo-guard';
import { deleteSeedSchool, describeSeedDeletion, judgeSeedDatabase } from './demo-reset';
import { createProvskola, describeProvskola, planProvskola, type WeekDocument } from './provskola';

/** What `--reset` must find before it deletes: the slug, the name and every person at the seed's own reserved domain (demo-reset.ts). */
export const PROVSKOLAN: DemoSpec = { slug: 'provskolan', name: 'Provskolan', domain: 'provskolan.example.com' };

/** The week the repo holds: the corpus's, with the generator's invented names (scripts/bench/first-schedule-export.py --compact). */
export const REPO_WEEK = join(__dirname, 'provskola-vecka.json');

function flagValue(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

async function main(): Promise<void> {
  const databaseUrl = process.env['DIRECT_URL'] ?? process.env['DATABASE_URL'];
  if (!databaseUrl) {
    console.error('Set DIRECT_URL (or DATABASE_URL) before seeding.');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const reset = args.includes('--reset');
  const weekArg = flagValue(args, '--week');
  const roomNames = flagValue(args, '--room-names');
  if (roomNames !== undefined && roomNames !== 'by-type' && roomNames !== 'mixed') {
    console.error('--room-names is by-type or mixed.');
    process.exit(1);
  }
  // `--week` with nothing after it is a mistake and not the repo's week: the value is read before the default is given.
  if (args.includes('--week') && (weekArg === undefined || weekArg.startsWith('--'))) {
    console.error('--week takes the path of a week document.');
    process.exit(1);
  }
  const weekFile = weekArg ?? REPO_WEEK;
  const options = { roomNames: roomNames === 'by-type' ? ('BY_TYPE' as const) : ('MIXED' as const), teachingGroupYears: args.includes('--group-years') };
  // Read and planned before anything is deleted: a week this builder refuses (terms, pinned lessons, a field it does not carry) must leave the school that is there as it is, and `--reset` deletes it only for a week that can be made.
  const doc = JSON.parse(readFileSync(weekFile, 'utf8')) as WeekDocument;
  planProvskola(doc, PROVSKOLAN, options);
  const prisma = new PrismaClient({ adapter: createPgAdapter(databaseUrl) });
  try {
    const existing = await prisma.school.findUnique({ where: { slug: PROVSKOLAN.slug } });
    if (existing) {
      if (!reset) {
        // Judged before it is said, as `db:seed` does of the demo school: a school that --reset would refuse is not told to use it.
        const verdict = await deleteSeedSchool(prisma, PROVSKOLAN, { write: false });
        if (verdict.kind === 'REFUSED') {
          console.log(`NOT RESET. ${refusalText(verdict.refusal, PROVSKOLAN)}`);
          process.exitCode = 1;
          return;
        }
        console.log(`Provskolan already exists (${existing.id}). Use --reset to recreate it.`);
        return;
      }
      const deleted = await deleteSeedSchool(prisma, PROVSKOLAN);
      if (deleted.kind === 'REFUSED') {
        console.log(`NOT RESET. ${refusalText(deleted.refusal, PROVSKOLAN)}`);
        process.exitCode = 1;
        return;
      }
      console.log(describeSeedDeletion(deleted).replace('the högstadium school', 'Provskolan'));
    } else {
      const stop = await judgeSeedDatabase(prisma);
      if (stop !== null) {
        console.log(`NOT SEEDED. ${refusalText(stop, PROVSKOLAN)}`);
        process.exitCode = 1;
        return;
      }
    }

    // 660 pupils, 302 posts and 163 unavailable times are a few thousand rows in a dozen statements: a minute is plenty, and a hung lock is not waited for for ever.
    const summary = await prisma.$transaction((tx) => createProvskola(tx, doc, PROVSKOLAN, options), { timeout: 120_000, maxWait: 30_000 });
    console.log(describeProvskola(summary));
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Seeding failed, and nothing was changed:', error);
    process.exit(1);
  });
}
