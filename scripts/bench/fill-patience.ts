/**
 * Lägg det som går, andra vändans tålamod, och tålamodet per lärare (g546 L-3), mätt mot en riktig databas.
 *
 *   DATABASE_URL=… PROBE_OWNER_URL=… NODE_ENV=test JWT_SECRET=… JWT_ISSUER=… AI_ENGINE_URL=http://127.0.0.1:1 AI_ENGINE_API_KEY=test-key \
 *     node_modules/.bin/ts-node --transpile-only scripts/bench/fill-patience.ts [--by teacher|post|class] [--shares 0.3,0.5,0.7] [--salts 1,2,3] [--budget 20000] [--only 'name|name']
 *
 * Skolan är högstadiet i `scripts/fixtures/hogstadium-week.ts` (klasserna A och B, 126 brickor: alla klassernas lektioner tas ut). Domaren är den riktiga med en tillagd vägran,
 * som i g546:s mätning av tålamodet:
 *
 *   - en andel av lärarna är HOPPLÖSA: domaren nekar varje start för deras brickor, hur många gånger den än frågas;
 *   - för alla andra brickor nekar den de sex första startarna den frågas om och släpper igenom den sjunde ("sex, sedan ja"): de behöver alltså andra vändan.
 *
 * Vad som är hopplöst väljs med `--by teacher|post|class`: en lärare (förval), en post (klass, ämne och lärare) eller en klass är hopplös, alla dess brickor nekas. Vilka väljs av ett salt (`--salts`): samma skola, samma salt och samma variant ger samma körning, och varje salt är en annan blandning.
 * Varianterna är planerarens egna val (`secondRoundPatience`, `secondRoundTeacherPatience`): de läggs på samma databas, efter varandra.
 *
 * Det som jämförs: hur många brickor som läggs (en bricka som inte är hopplös nekas sex starter, så allt som läggs lades av andra vändan), frågor till domaren, tid och om förslaget
 * kapades (`truncated`). Lasten (uptime) skrivs vid varje rad. En egen skola per körning (slug bench-tålamod), som rivs.
 *
 * En rad som planerarens tid (`--budget`) kapade mäter klockan och inte tålamodsvarianten (g567 L-11): körningen går klart, så att övriga rader mäts, men säger vilka rader det gäller
 * och slutar med felkod 1, om inte `--allow-truncated` är given.
 */
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import 'reflect-metadata';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { seedHogstadium } from '../fixtures/hogstadium-week';

const SLUG = 'bench-talamod';
const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1]! : fallback;
};
const uptime = (): string => execSync('uptime').toString().trim().replace(/^.*load averages?: /, 'load ');
const bucket = (id: string, salt: string): number => parseInt(createHash('md5').update(`${salt}|${id}`).digest('hex').slice(0, 6), 16) / 0xffffff;

interface Variant {
  name: string;
  options: { secondRoundPatience?: number; secondRoundTeacherPatience?: number };
}
const NEVER = 1_000_000;
const VARIANTS: Variant[] = [
  { name: 'patience 8, no teacher patience (as it was)', options: { secondRoundTeacherPatience: NEVER } },
  { name: 'no patience', options: { secondRoundPatience: NEVER, secondRoundTeacherPatience: NEVER } },
  { name: 'patience 8, teacher patience 2', options: { secondRoundTeacherPatience: 2 } },
  { name: 'patience 8, teacher patience 3 (as it is)', options: {} },
];

async function main(): Promise<void> {
  const shares = flag('shares', '0.3,0.5,0.7').split(',').map(Number);
  const salts = flag('salts', '1,2,3').split(',');
  const budget = Number(flag('budget', '20000'));
  const only = flag('only', '').split('|').filter(Boolean);
  const by = flag('by', 'teacher') as 'teacher' | 'post' | 'class';
  const allowTruncated = process.argv.includes('--allow-truncated');
  const truncatedRows: string[] = [];
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  process.env['NODE_ENV'] ??= 'test';
  process.env['JWT_SECRET'] ??= 'bench-secret-not-used-by-anything-here';
  process.env['JWT_ISSUER'] ??= 'https://bench.invalid/auth/v1';
  const { EnvironmentVariables } = await import('../../src/config/env.validation');
  for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) process.env[name] = 'off';
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../../src/app.module');
  const { Role } = await import('../../src/auth/enums/role.enum');
  const { BoardFillService } = await import('../../src/board-fill/board-fill.service');
  const plan = await import('../../src/board-fill/fill-plan');
  const judging = await import('../../src/calendar/lesson-judge');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const fill = app.get(BoardFillService, { strict: false });
  fill.budgetMs = budget;
  const realPlan = plan.planFill;
  const realJudge = judging.judgeLessons;
  try {
    const seeded = await seedHogstadium(owner, { slug: SLUG, letters: 'AB', pupils: 8 });
    const admin = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: seeded.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false } as AuthenticatedUser;
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[])`, [seeded.year, seeded.classes.map((cls) => cls.id)]);
    console.log(JSON.stringify({ what: 'school', classes: seeded.classes.length, budgetMs: budget, load: uptime() }));

    for (const salt of salts) {
      for (const share of shares) {
        for (const variant of VARIANTS) {
          if (only.length > 0 && !only.includes(variant.name)) continue;
          (plan as { planFill: unknown }).planFill = (world: never, bricks: never, window: never, options: object) => realPlan(world, bricks, window, { ...options, ...variant.options });
          const askedBy = new Map<string, Set<string>>();
          let calls = 0;
          (judging as { judgeLessons: unknown }).judgeLessons = async (...args: Parameters<typeof realJudge>) => {
            calls += 1;
            const verdicts = await realJudge(...args);
            const items = args[3] as Array<{ lesson: { studentGroupId: string; subjectId: string }; candidate: { dayOfWeek: number; startMinutes: number; teacherId: string | null } }>;
            return verdicts.map((verdict, index) => {
              const item = items[index]!;
              const key = `${item.lesson.studentGroupId}|${item.lesson.subjectId}|${item.candidate.teacherId}`;
              const start = `${item.candidate.dayOfWeek}|${item.candidate.startMinutes}`;
              const asked = askedBy.get(key) ?? new Set<string>();
              askedBy.set(key, asked);
              const hopelessId = by === 'class' ? item.lesson.studentGroupId : by === 'post' ? key : item.candidate.teacherId;
              const hopeless = hopelessId !== null && bucket(hopelessId, salt) < share;
              const refused = verdict.ok && (hopeless || asked.size < 6);
              asked.add(start);
              return refused ? { ...verdict, ok: false, refusals: [{ reason: 'BENCH', params: {} }] } : verdict;
            }) as never;
          };
          const began = Date.now();
          const proposal = await fill.propose({ academicYearId: seeded.year, scope: 'SCHOOL' } as never, admin);
          const ms = Date.now() - began;
          const left: Record<string, number> = {};
          for (const entry of proposal.left) left[entry.reason] = (left[entry.reason] ?? 0) + 1;
          console.log(
            JSON.stringify({
              by,
              salt,
              hopelessShare: share,
              variant: variant.name,
              asked: proposal.asked,
              laid: proposal.placed.length,
              left,
              judgeCalls: calls,
              ms,
              truncated: proposal.truncated,
              load: uptime(),
            }),
          );
          if (proposal.truncated) truncatedRows.push(`salt ${salt}, share ${share}, ${variant.name}`);
        }
      }
    }
    if (truncatedRows.length > 0 && !allowTruncated) {
      console.error(`${truncatedRows.length} row(s) were cut by the planner's time (--budget ${budget} ms) and measure the clock, not the variant: ${truncatedRows.join('; ')}. Run again with a larger --budget, or with --allow-truncated.`);
      process.exitCode = 1;
    }
  } finally {
    (plan as { planFill: unknown }).planFill = realPlan;
    (judging as { judgeLessons: unknown }).judgeLessons = realJudge;
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch(() => undefined);
    await app.close();
    await owner.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
