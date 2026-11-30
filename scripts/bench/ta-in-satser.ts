/**
 * Ta in: hur många satser en lektion kostar, och vad det blir vid en databas som ligger långt bort (E7a, skyddet av Ta ins tid).
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test AI_ENGINE_URL=http://127.0.0.1:1 AI_ENGINE_API_KEY=test-key \
 *   TA_IN_SIZES=12,40,100 node_modules/.bin/ts-node --transpile-only scripts/bench/ta-in-satser.ts
 *
 * Högstadiet i scripts/fixtures/hogstadium-week.ts (sex klasser). För varje storlek tas så många lektioner ur skolan, förslaget görs (Föreslå, hela skolan) och Ta in skickar det: varje sats som
 * går ut genom pg:s Client.query räknas, med tiden lokalt (Postgres på samma dator, rundturen är ungefär noll). Fyra slag:
 *
 *   UTANFÖR    skolan har ingen lunchregel: ingen lunchfråga ställs alls (#557:s räkning av klassens rast frågas bara av en landning i lunchfönstret eller på en måltid),
 *   INNE       lunchfönstret är hela dagen (08:00–16:00, rast 30 minuter): varje landning ligger i det och frågar rasten i sin helhet,
 *   FLYTTAR    som UTANFÖR, men varje bricka flyttar dessutom en lektion som står (`moves`: varje flytt är en handredigerings skrivning),
 *   INNE+FLYTT båda.
 *
 * Lutningen (satser per lektion) och den fasta delen är räknade ur två storlekar. Tiden vid en rundtur *r* är lokal tid + satser × r: skriv ut 17 ms (uppmätt mot produktionens databas,
 * API:ets logg #569) och 20 ms (varje gräns ska hålla vid den). Skriver en rad JSON per mätning och en tabell sist. En egen skola per körning (slug `bench-ta-in`), som rivs.
 */
import 'reflect-metadata';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { seedHogstadium } from '../fixtures/hogstadium-week';

const SLUG = 'bench-ta-in';
const SIZES = (process.env['TA_IN_SIZES'] ?? '12,40').split(',').map(Number);
const KINDS = (process.env['TA_IN_KINDS'] ?? 'UTANFÖR,INNE,FLYTTAR,INNE+FLYTT').split(',');
const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

async function statementsDuring<T>(body: () => Promise<T>): Promise<{ sent: string[]; value: T }> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push(String(text).replace(/\s+/g, ' ').trim().slice(0, 160));
    return original.apply(this, args);
  };
  try {
    return { sent, value: await body() };
  } finally {
    prototype.query = original;
  }
}

interface Measure {
  kind: string;
  lessons: number;
  writes: number;
  statements: number;
  ms: number;
}

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const measures: Measure[] = [];
  try {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
    process.env['NODE_ENV'] ??= 'test';
    const { EnvironmentVariables } = await import('../../src/config/env.validation');
    for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) process.env[name] = 'off';
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../../src/app.module');
    const { Role } = await import('../../src/auth/enums/role.enum');
    const { BoardFillService } = await import('../../src/board-fill/board-fill.service');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      const fill = app.get(BoardFillService, { strict: false });
      const prisma = app.get((await import('../../src/database/prisma.service')).PrismaService, { strict: false });
      const masters = app.get((await import('../../src/calendar/master-lessons.service')).MasterLessonsService, { strict: false });
      const { rostersOfYear } = await import('../../src/year-rollover/projected-rosters');
      for (const kind of KINDS) {
        for (const size of SIZES) {
          const seeded = await seedHogstadium(owner, { slug: SLUG, letters: 'ABCDEF', pupils: 10 });
          const admin = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: seeded.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false } as AuthenticatedUser;
          try {
            if (kind.startsWith('INNE')) {
              await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '08:00', '16:00', 30, now())`, [seeded.school]);
            }
            const free = await owner.query<{ id: string; classId: string; subjectId: string; day: number; start: string; end: string; teacherId: string | null; roomId: string | null }>(
              `SELECT l.id, l."studentGroupId" AS "classId", l."subjectId", l."dayOfWeek" AS day, l."startTime"::text AS start, l."endTime"::text AS "end", l."teacherId", l."roomId" FROM "MasterLessons" l
                WHERE l."academicYearId" = $1 AND NOT l."isParked" AND NOT l."fromPlacement" AND NOT l."isLocked"
                  AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
                ORDER BY l."dayOfWeek", l."startTime", l.id`,
              [seeded.year],
            );
            // The bricks: every k-th lesson of the school, so that they are spread over the classes and the days.
            const step = Math.max(1, Math.floor(free.rows.length / (size + (kind.includes('FLYT') ? size : 0))));
            const taken = free.rows.filter((_row, index) => index % step === 0).slice(0, size);
            const takenIds = new Set(taken.map((row) => row.id));
            await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [taken.map((row) => row.id)]);
            const proposal = await fill.propose({ academicYearId: seeded.year, scope: 'SCHOOL' }, admin);

            // The lessons moved, one for each brick: a lesson that stands, of another class than the brick's own, taken to a start where the class and the teacher have nothing.
            const movedAlready = new Set<string>();
            const moved: Array<{ day: number; start: number; end: number; classId: string; teacherId: string | null; roomId: string | null }> = [];
            const items: Array<Record<string, unknown>> = [];
            for (const entry of proposal.placed) {
              const item: Record<string, unknown> = { key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId };
              if (kind.includes('FLYT')) {
                const candidate = free.rows.find((row) => !takenIds.has(row.id) && !movedAlready.has(row.id) && row.classId !== entry.studentGroupId);
                if (candidate) {
                  movedAlready.add(candidate.id);
                  const length = (Number(candidate.end.slice(0, 2)) * 60 + Number(candidate.end.slice(3, 5))) - (Number(candidate.start.slice(0, 2)) * 60 + Number(candidate.start.slice(3, 5)));
                  // A free start for the moved lesson's class and teacher, on any day.
                  let found: { day: number; start: number } | null = null;
                  for (let day = 1; day <= 5 && !found; day += 1) {
                    for (let start = 8 * 60; start + length <= 16 * 60 && !found; start += 15) {
                      const busy = await owner.query<{ n: string }>(
                        `SELECT count(*)::text AS n FROM "MasterLessons" l WHERE l."academicYearId" = $1 AND NOT l."isParked" AND l."dayOfWeek" = $2 AND l."startTime" < $4::time AND l."endTime" > $3::time
                           AND (l."studentGroupId" = $5 OR ($6::uuid IS NOT NULL AND (l."teacherId" = $6 OR l."coTeacherId" = $6)) OR ($7::uuid IS NOT NULL AND l."roomId" = $7))`,
                        [seeded.year, day, clock(start), clock(start + length), candidate.classId, candidate.teacherId, candidate.roomId],
                      );
                      const placedHere = proposal.placed.some(
                        (other) =>
                          other.dayOfWeek === day &&
                          other.startMinutes < start + length &&
                          start < other.endMinutes &&
                          (other.studentGroupId === candidate.classId || (candidate.teacherId !== null && other.teacherId === candidate.teacherId) || (candidate.roomId !== null && other.roomId === candidate.roomId)),
                      );
                      // A start two moved lessons would both take is no start (the lessons moved so far are in the room's and the teacher's way too).
                      const movedHere = moved.some((other) => other.day === day && other.start < start + length && start < other.end && (other.classId === candidate.classId || (candidate.teacherId !== null && other.teacherId === candidate.teacherId) || (candidate.roomId !== null && other.roomId === candidate.roomId)));
                      if (movedHere) continue;
                      if (Number(busy.rows[0]!.n) !== 0 || placedHere) continue;
                      // The rule of a hand edit as well (the pupils of the teaching groups too): a move that clashes with a lesson the SQL above cannot see is no free start.
                      const clashes = await prisma.withRls(admin, async (tx) =>
                        masters.findConflicts(tx, await rostersOfYear(tx, admin, seeded.year), { id: candidate.id, academicYearId: seeded.year, studentGroupId: candidate.classId, subjectId: candidate.subjectId }, { dayOfWeek: day, startMinutes: start, endMinutes: start + length, teacherId: candidate.teacherId, roomId: candidate.roomId }),
                      );
                      if (clashes.length === 0) found = { day, start };
                    }
                  }
                  if (found) {
                    item['moves'] = [{ lessonId: candidate.id, dayOfWeek: found.day, startTime: clock(found.start), roomId: candidate.roomId }];
                    moved.push({ day: found.day, start: found.start, end: found.start + length, classId: candidate.classId, teacherId: candidate.teacherId, roomId: candidate.roomId });
                  }
                }
              }
              items.push(item);
            }
            const writes = items.reduce((count, item) => count + 1 + ((item['moves'] as unknown[] | undefined)?.length ?? 0), 0);
            const began = Date.now();
            const { sent } = await statementsDuring(() => fill.apply({ academicYearId: seeded.year, basis: proposal.basis, items } as never, admin));
            const measure: Measure = { kind, lessons: items.length, writes, statements: sent.length, ms: Date.now() - began };
            measures.push(measure);
            console.log(JSON.stringify({ ...measure, load: process.env['TA_IN_LOAD'] ?? null }));
          } finally {
            await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error) => console.error('sweep:', error));
          }
        }
      }
    } finally {
      await app.close();
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch(() => undefined);
    await owner.end();
  }

  // The slope and the fixed part, from the smallest and the largest size of each kind, and what a round trip of 17 and 20 ms makes of it.
  console.log('\nslag        skrivningar  satser  lutning  fast   lokalt(ms)  17 ms: s    20 ms: s    allt-i-120-s vid 20 ms');
  for (const kind of KINDS) {
    const mine = measures.filter((entry) => entry.kind === kind).sort((a, b) => a.writes - b.writes);
    if (mine.length < 2) continue;
    const first = mine[0]!;
    const last = mine[mine.length - 1]!;
    const slope = (last.statements - first.statements) / (last.writes - first.writes);
    const fixed = first.statements - slope * first.writes;
    const localPerWrite = (last.ms - first.ms) / (last.writes - first.writes);
    const at = (writes: number, ms: number): number => (writes * localPerWrite + (fixed + slope * writes) * ms) / 1000;
    const fits = Math.floor((120_000 / 1000 - fixed * 0.02) / (localPerWrite / 1000 + slope * 0.02));
    console.log(
      `${kind.padEnd(10)}  ${String(last.writes).padStart(11)}  ${String(last.statements).padStart(6)}  ${slope.toFixed(1).padStart(7)}  ${fixed.toFixed(0).padStart(4)}  ${String(last.ms).padStart(10)}  ${at(last.writes, 17).toFixed(1).padStart(9)}  ${at(last.writes, 20).toFixed(1).padStart(9)}  ${String(fits).padStart(8)} lektioner`,
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
