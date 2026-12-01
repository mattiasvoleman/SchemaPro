/**
 * Fråga motorn (E7b): lunchen som gatewayen räknar före motorn mot lunchen som motorn räknar, på slumpade skolor, mot Postgres och den RIKTIGA motorn.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8971 AI_ENGINE_API_KEY=<motorns API_KEY, 32 tecken eller fler> AI_ENGINE_TIMEOUT_MS=120000 \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test PROBE_SCHOOLS=150 PROBE_FIRST=1 PROBE_SHARD=l \
 *   node_modules/.bin/ts-node --transpile-only scripts/test/probe-fraga-motorn-lunch.ts
 *
 * Lektioner som frågan inte kan hålla som fäste hålls som lås, och motorn vägrar en vecka vars lås lämnar en klass ingen lunchrast (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK) innan den söker.
 * Gatewayen räknar samma sak själv (class-lunch.ts) och nekar före motorn. Här frågas båda: gatewayens nej släpps igenom till motorn (provet sätter tjänstens räkning ur spel och skriver
 * ner vad den hade sagt), och de två ska vara överens i varje skola: nej hos gatewayen är nej hos motorn, och ja hos gatewayen är aldrig ett lunchnej hos motorn.
 *
 * Skolan är högstadiet i scripts/fixtures/hogstadium-week.ts (två klasser) med ett lunchfönster och en rastlängd av eget slag, noll till tre lektioner som hålls som lås (kortade till 45
 * minuter, en längd inget av postens platser har, och lagda på en tid i fönstret), noll till två handgjorda lås i fönstret, och en till två lektioner tagna ur klassen som brickor.
 * Skriver en rad per skola och en sammanfattning sist; utgångskoden är 1 om gatewayen och motorn är oense i någon.
 */
import { strict as assert } from 'node:assert';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { seedHogstadium } from '../fixtures/hogstadium-week';

const SHARD = process.env['PROBE_SHARD'] ?? 'l';
const SLUG = `probe-fraga-lunch-${SHARD}`;
const SCHOOLS = Number(process.env['PROBE_SCHOOLS'] ?? 20);
const FIRST = Number(process.env['PROBE_FIRST'] ?? 1);
process.env['AI_ENGINE_URL'] ??= 'http://127.0.0.1:1';
process.env['AI_ENGINE_API_KEY'] ??= 'test-key-not-used-by-this-probe';
if (process.env['AI_ENGINE_URL'] === 'http://127.0.0.1:1') throw new Error('the probe asks the real engine: set AI_ENGINE_URL and AI_ENGINE_API_KEY');

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

interface Row {
  school: number;
  window: string;
  minutes: number;
  kept: number;
  locks: number;
  gateway: 'REFUSE' | 'PASS' | 'NOT_ASKED';
  gatewayWhy?: string;
  engine: 'LUNCH' | 'OTHER_ERROR' | 'ANSWERED';
  engineWhy?: string;
  agree: boolean;
}

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const rows: Row[] = [];
  try {
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]);
    process.env['NODE_ENV'] ??= 'test';
    process.env['JWT_SECRET'] ??= 'probe-secret-not-used-by-anything-here';
    process.env['JWT_ISSUER'] ??= 'https://probe.invalid/auth/v1';
    const { EnvironmentVariables } = await import('../../src/config/env.validation');
    for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) process.env[name] = 'off';
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../../src/app.module');
    const { Role } = await import('../../src/auth/enums/role.enum');
    const { AskEngineService } = await import('../../src/board-fill/ask-engine.service');

    // The service's own count is set aside and written down: what it would have said, so that the engine is asked either way.
    let said: { verdict: 'REFUSE' | 'PASS'; why?: string } = { verdict: 'PASS' };
    const proto = AskEngineService.prototype as unknown as Record<string, (...args: unknown[]) => void>;
    const original = proto['refuseWhatLeavesNoLunch']!;
    proto['refuseWhatLeavesNoLunch'] = function (this: unknown, ...args: unknown[]): void {
      try {
        original.apply(this, args);
        said = { verdict: 'PASS' };
      } catch (error) {
        const body = error instanceof HttpException ? (error.getResponse() as { code?: string; params?: Record<string, unknown> }) : {};
        said = { verdict: 'REFUSE', why: `${body.code ?? 'ERROR'}:${String(body.params?.['reason'] ?? body.params?.['refusal'] ?? '')}` };
      }
    };

    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      const ask = app.get(AskEngineService, { strict: false });
      const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

      for (let index = 0; index < SCHOOLS; index += 1) {
        const number = FIRST + index;
        const next = random(number * 104729 + 7);
        const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)]!;
        const seeded = await seedHogstadium(owner, { slug: SLUG, letters: 'AB', pupils: 8, seed: number }).catch(() => null);
        if (seeded === null) continue;
        const admin = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: seeded.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false } as AuthenticatedUser;
        try {
          const klass = seeded.classes[0]!;
          const [from, to] = pick([[660, 750], [660, 780], [630, 810], [600, 840], [690, 750]] as const);
          const minutes = pick([20, 30, 30, 45]);
          await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, $2, $3, $4, now())`, [seeded.school, clock(from), clock(to), minutes]);
          const mine = await q<{ id: string }>(
            `SELECT l.id FROM "MasterLessons" l WHERE l."academicYearId" = $1 AND l."studentGroupId" = $2 AND NOT l."isParked" AND NOT l."fromPlacement" AND NOT l."isLocked"
               AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
             ORDER BY l."dayOfWeek", l."startTime", l."subjectId"`,
            [seeded.year, klass.id],
          );
          const free = [...mine];
          const take = (): { id: string } | undefined => free.splice(Math.floor(next() * free.length), 1)[0];
          // A start inside the window, on the five-minute grid, from a little before it to its last quarter hour.
          const startIn = (): number => Math.floor((from - 30 + next() * (to - from + 15)) / 5) * 5;
          const day = (): number => 1 + Math.floor(next() * 5);

          const kept = Math.floor(next() * 4);
          let keptDone = 0;
          for (let n = 0; n < kept; n += 1) {
            const lesson = take();
            if (!lesson) break;
            const start = startIn();
            await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3::time, "endTime" = $3::time + interval '45 minutes', "roomId" = NULL WHERE id = $1`, [lesson.id, day(), clock(start)]);
            keptDone += 1;
          }
          const locks = Math.floor(next() * 3);
          let locksDone = 0;
          for (let n = 0; n < locks; n += 1) {
            const lesson = take();
            if (!lesson) break;
            const start = startIn();
            await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3::time, "endTime" = $3::time + interval '60 minutes', "roomId" = NULL, "isLocked" = true, "isGenerated" = false WHERE id = $1`, [lesson.id, day(), clock(start)]);
            locksDone += 1;
          }
          for (let n = 0; n < 1 + Math.floor(next() * 2); n += 1) {
            const lesson = take();
            if (lesson) await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [lesson.id]);
          }

          said = { verdict: 'PASS' };
          let asked = false;
          const row: Row = { school: number, window: `${clock(from)}-${clock(to)}`, minutes, kept: keptDone, locks: locksDone, gateway: 'NOT_ASKED', engine: 'ANSWERED', agree: true };
          try {
            await ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: klass.id }, admin);
            asked = true;
          } catch (error) {
            asked = true;
            if (error instanceof HttpException) {
              const body = error.getResponse() as Record<string, unknown>;
              const text = JSON.stringify(body);
              if (/LUNCH_/.test(text)) {
                row.engine = 'LUNCH';
                row.engineWhy = text.match(/LUNCH_[A-Z_]+/)?.[0];
              } else {
                row.engine = 'OTHER_ERROR';
                row.engineWhy = `${error.getStatus()}:${String(body['code'] ?? '')}`;
              }
            } else {
              row.engine = 'OTHER_ERROR';
              row.engineWhy = error instanceof Error ? error.message.slice(0, 100) : String(error);
            }
          }
          if (asked) {
            row.gateway = said.verdict;
            if (said.why) row.gatewayWhy = said.why;
          }
          // Agreement: the gateway's no is the engine's no, and the gateway's yes is never a lunch no from the engine. A question that never reached the engine (a refusal before it that is no lunch)
          // says nothing of the lunch and is counted as agreeing, by name.
          row.agree = row.gateway === 'REFUSE' ? row.engine === 'LUNCH' : row.engine !== 'LUNCH';
          rows.push(row);
          console.log(JSON.stringify(row));
        } finally {
          await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error) => console.error('sweep:', error));
        }
      }
    } finally {
      await app.close();
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]).catch((error) => console.error('sweep:', error));
    await owner.end();
  }

  const table = new Map<string, number>();
  for (const row of rows) {
    const key = `gateway ${row.gateway} / engine ${row.engine}`;
    table.set(key, (table.get(key) ?? 0) + 1);
  }
  const disagree = rows.filter((row) => !row.agree);
  console.log(JSON.stringify({ summary: true, schools: rows.length, table: Object.fromEntries([...table].sort()), disagree: disagree.map((row) => ({ school: row.school, gateway: row.gateway, gatewayWhy: row.gatewayWhy, engine: row.engine, engineWhy: row.engineWhy, window: row.window, minutes: row.minutes, kept: row.kept, locks: row.locks })).slice(0, 12) }));
  assert.equal(disagree.length, 0, `${disagree.length} schools where the gateway and the engine do not say the same of the lunch`);
  console.log('fraga-motorn-lunch probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
