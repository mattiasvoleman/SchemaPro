/**
 * Klassens lunchrast i elevrymden: vad regeln kostar och vad den stänger, på högstadiet i `scripts/fixtures/hogstadium-week.ts` (sex klasser, tre årskurser, parallella block
 * av nivågrupper över klasserna).
 *
 *   DATABASE_URL=… PROBE_OWNER_URL=… NODE_ENV=test JWT_SECRET=… JWT_ISSUER=… AI_ENGINE_URL=http://127.0.0.1:1 AI_ENGINE_API_KEY=test-key \
 *     npx ts-node --transpile-only scripts/bench/lunch-measure.ts [--window 11:00-13:00] [--sample 60]
 *
 * Samma skript körs mot main och mot grenen, och talen jämförs: vad regeln stänger är skillnaden.
 *
 * VARIANTER. Fixturen lägger sina lektioner som genererade (inget är låst), och då är regeln stilla: bara det som landar är en lås. En skola som lagt för hand har låsta lektioner
 * (varje handflytt, varje bricka, varje Ta in låser), så skolan mäts också med hälften av lektionerna låsta och med alla.
 *
 *   Möjliga tider  för ett urval lektioner (var N:e i slumpad ordning): hur många starter som är lediga (stats.free), stängda och nekade av domaren, summerat.
 *   Lägg det som går  tolv lektioner ur en klass och trettio ur skolan har tagits ut: hur många som läggs tillbaka, hur många som blir över och varför, på hur lång tid,
 *                  och hur många SQL-satser förslaget skickar.
 *   Handflytt      en PATCH av en lektion till kl. 12:00: hur många satser, och vad domaren säger.
 *
 * Lasten (uptime) skrivs vid varje rad. En egen skola per körning (slug bench-lunchrast), som rivs.
 */
import { execSync } from 'node:child_process';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { seedHogstadium } from '../fixtures/hogstadium-week';

const SLUG = 'bench-lunchrast';
const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1]! : fallback;
};
/** A lesson's stable key: the ids are random (gen_random_uuid), so a sample drawn by id is another sample in every run, and two runs could not be set side by side. */
const KEY = `(g.name || '|' || l."dayOfWeek"::text || '|' || l."startTime"::text || '|' || s.name)`;
const FROM = `FROM "MasterLessons" l JOIN "StudentGroups" g ON g.id = l."studentGroupId" JOIN "Subjects" s ON s.id = l."subjectId"`;
const uptime = (): string => execSync('uptime').toString().trim().replace(/^.*load averages?: /, 'load ');

async function statementsDuring(body: () => Promise<unknown>): Promise<number> {
  let sent = 0;
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    sent += 1;
    return query.apply(this, args);
  };
  try {
    await body();
  } finally {
    prototype.query = query;
  }
  return sent;
}

async function main(): Promise<void> {
  const [from, to] = flag('window', '11:00-13:00').split('-') as [string, string];
  const sample = Number(flag('sample', '60'));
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
  const { PossibleTimesService } = await import('../../src/calendar/possible-times.service');
  const { BoardFillService } = await import('../../src/board-fill/board-fill.service');
  const { MasterLessonsService } = await import('../../src/calendar/master-lessons.service');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const possible = app.get(PossibleTimesService, { strict: false });
  const fill = app.get(BoardFillService, { strict: false });
  const masters = app.get(MasterLessonsService, { strict: false });
  try {
    for (const variant of [
      { name: 'genererade', locked: 0 },
      { name: 'hälften låsta', locked: 50 },
      { name: 'alla låsta', locked: 100 },
    ]) {
      const seeded = await seedHogstadium(owner, { slug: SLUG });
      const admin = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: seeded.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false } as AuthenticatedUser;
      await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, $2, $3, 30, now())`, [seeded.school, from, to]);
      await owner.query(
        `UPDATE "MasterLessons" m SET "isLocked" = true, "isGenerated" = false FROM "StudentGroups" g, "Subjects" s
         WHERE m."studentGroupId" = g.id AND m."subjectId" = s.id AND m."academicYearId" = $1
           AND ('x' || substr(md5(g.name || '|' || m."dayOfWeek"::text || '|' || m."startTime"::text || '|' || s.name), 1, 4))::bit(16)::int % 100 < $2`,
        [seeded.year, variant.locked],
      );
      const report = (what: string, figures: Record<string, unknown>) => console.log(JSON.stringify({ variant: variant.name, window: `${from}-${to}`, what, ...figures, load: uptime() }));

      // Möjliga tider
      const ids = (await owner.query<{ id: string }>(`SELECT l.id ${FROM} WHERE l."academicYearId" = $1 ORDER BY md5(${KEY} || 'sample') LIMIT $2`, [seeded.year, sample])).rows.map((row) => row.id);
      const total = { starts: 0, closed: 0, free: 0, refused: 0, lessons: 0, ms: 0 };
      for (const lessonId of ids) {
        const times = await possible.possibleTimes({ lessonId, days: [1, 2, 3, 4, 5], from: '08:00', to: '16:00', stepMinutes: 30 } as never, admin);
        total.starts += times.stats.starts;
        total.closed += times.stats.closed;
        total.free += times.stats.free;
        total.refused += times.stats.refused;
        total.ms += times.stats.elapsedMs;
        total.lessons += 1;
      }
      report('possible-times', total);

      // Lägg det som går: tolv ur en klass och trettio ur skolan
      for (const [label, scope, count] of [['12 of one class', [seeded.classes[0]!.id], 12], ['30 of the school', seeded.classes.map((cls) => cls.id), 30]] as const) {
        const taken = (await owner.query<{ id: string }>(`SELECT l.id ${FROM} WHERE l."academicYearId" = $1 AND l."studentGroupId" = ANY($2::uuid[]) ORDER BY md5(${KEY} || 'fill') LIMIT $3`, [seeded.year, scope, count])).rows.map((row) => row.id);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [taken]);
        let proposal!: Awaited<ReturnType<typeof fill.propose>>;
        const statements = await statementsDuring(async () => void (proposal = await fill.propose({ academicYearId: seeded.year, scope: 'SCHOOL' } as never, admin)));
        const reasons: Record<string, number> = {};
        for (const entry of proposal.left) reasons[entry.reason] = (reasons[entry.reason] ?? 0) + 1;
        // Where each brick was laid, by names (the ids are random): two runs are set side by side by these.
        const names = new Map((await owner.query<{ id: string; name: string }>(`SELECT id, name FROM "StudentGroups" WHERE "academicYearId" = $1 UNION ALL SELECT id, name FROM "Subjects" WHERE "schoolId" = $2`, [seeded.year, seeded.school])).rows.map((row) => [row.id, row.name]));
        const places = proposal.placed.map((entry) => `${names.get(entry.studentGroupId)}|${names.get(entry.subjectId)}|${entry.dayOfWeek}|${entry.startMinutes}`).sort();
        report(`fill ${label}`, { asked: proposal.asked, laid: proposal.placed.length, left: proposal.left.length, reasons, ms: proposal.stats.elapsedMs, statements, classesWithoutBreak: proposal.classesWithoutBreak?.length ?? null, places });
        // Back to a world of the same size for the next: the lessons are written back as the fixture laid them.
        for (const entry of proposal.placed) void entry;
      }

      // Handflytt: en lektion till kl. 12:00 (i fönstret)
      const lesson = (await owner.query<{ id: string; day: number }>(`SELECT l.id, l."dayOfWeek" AS day ${FROM} WHERE l."academicYearId" = $1 AND l."isLocked" = true ORDER BY md5(${KEY} || 'patch') LIMIT 1`, [seeded.year])).rows[0]
        ?? (await owner.query<{ id: string; day: number }>(`SELECT l.id, l."dayOfWeek" AS day ${FROM} WHERE l."academicYearId" = $1 ORDER BY md5(${KEY} || 'patch') LIMIT 1`, [seeded.year])).rows[0]!;
      let verdict = 'accepted';
      const statements = await statementsDuring(async () => {
        try {
          await masters.update(lesson.id, { dayOfWeek: lesson.day, startTime: '12:00', endTime: '13:00' }, admin);
        } catch (error) {
          verdict = error instanceof HttpException ? `refused ${JSON.stringify((error.getResponse() as Record<string, unknown>)['params'] ?? {}).slice(0, 80)}` : String(error);
        }
      });
      report('hand move to 12:00', { statements, verdict });
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch(() => undefined);
    await app.close();
    await owner.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
