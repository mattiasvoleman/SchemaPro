/**
 * Ta in: hur många satser en lektion kostar, och vad det blir vid en databas som ligger långt bort (E7a, skyddet av Ta ins tid).
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test AI_ENGINE_URL=http://127.0.0.1:1 AI_ENGINE_API_KEY=test-key \
 *   TA_IN_SIZES=12,40,100 node_modules/.bin/ts-node --transpile-only scripts/bench/ta-in-satser.ts
 *
 * Högstadiet i scripts/fixtures/hogstadium-week.ts: 18 klasser (7A–9F); TA_IN_LETTERS=ABCDEFGH ger 24. För varje storlek tas så många lektioner ur skolan, förslaget görs (Föreslå, hela skolan) och Ta in skickar det: varje sats som
 * går ut genom pg:s Client.query räknas, med tiden lokalt (Postgres på samma dator, rundturen är ungefär noll). Fyra slag:
 *
 *   UTANFÖR    skolan har ingen lunchregel: ingen lunchfråga ställs alls (#557:s räkning av klassens rast frågas bara av en landning i lunchfönstret eller på en måltid),
 *   INNE       lunchfönstret är hela dagen (08:00–16:00, rast 30 minuter): varje landning ligger i det och frågar rasten i sin helhet,
 *   FLYTTAR    som UTANFÖR, men varje bricka flyttar dessutom en lektion som står (`moves`: varje flytt är en handredigerings skrivning),
 *   INNE+FLYTT båda.
 *
 * TA_IN_MOVES=n flyttar högst n lektioner i en Ta in (förval 30, Ta ins tak): en Ta in av hundrafemtio brickor har några flyttar, inte en för varje.
 * TA_IN_LATENCY_MS=20 sätter en väntan före varje sats som API-rollen skickar, så att tiden som skrivs ut är MÄTT vid den rundturen (Ta in skickar satserna en i taget).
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
const MOVES_MAX = Number(process.env['TA_IN_MOVES'] ?? 30);
// TA_IN_CHANGEOVER=5: the school's ramtid keeps that many minutes between two lessons (E12): the corridor is read and every landing held to it.
const CHANGEOVER = Number(process.env['TA_IN_CHANGEOVER'] ?? 0);
// TA_IN_LETTERS: the school's parallel classes, one letter each (default six, so eighteen classes). Eight (24 classes) is the most the fixture lays: nine run out of teachers.
// A school over eighteen has more bricks than the 160 it takes out, so only TILLBAKA, which names its bricks, measures there.
const LETTERS = process.env['TA_IN_LETTERS'] ?? 'ABCDEF';
const KINDS = (process.env['TA_IN_KINDS'] ?? 'UTANFÖR,INNE,FLYTTAR,INNE+FLYTT,TILLBAKA').split(',');
const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

async function statementsDuring<T>(body: () => Promise<T>): Promise<{ sent: string[]; value: T }> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    const statement = String(text).replace(/\s+/g, ' ').trim().slice(0, 160);
    // TA_IN_STACKS=1: who sent it, as the gateway's own functions (the frames under src/, innermost first), for finding which statements a shared read could take out.
    sent.push(process.env['TA_IN_STACKS'] === '1' ? `${statement}  <= ${new Error().stack!.split('\n').filter((line) => /\/src\//.test(line) && !/node_modules/.test(line)).slice(0, 4).map((line) => line.trim().replace(/^at (async )?/, '').replace(/ \(.*\/src\//, ' (').replace(/:\d+\)$/, ')')).join(' < ')}` : statement);
    // TA_IN_LATENCY_MS=20: every statement of the API role waits that long before it goes out, as a database that far away makes it (a statement is a round trip; the transaction sends them one at a
    // time), so that the time printed is MEASURED at 20 ms and not counted: `ms` is then the wall time of the Ta in the way production would take it.
    const latency = Number(process.env['TA_IN_LATENCY_MS'] ?? 0);
    if (latency > 0 && (this as unknown as { user?: string }).user === 'app_authenticated') {
      return new Promise((resolve, reject) => setTimeout(() => (original.apply(this, args) as Promise<unknown>).then(resolve, reject), latency));
    }
    return original.apply(this, args);
  };
  try {
    return { sent, value: await body() };
  } finally {
    prototype.query = original;
  }
}

/** Holds every statement of the API role back by TA_IN_LATENCY_MS while `body` runs (nothing counted): the proposal's time at that round trip is measured with it. */
async function withLatency<T>(body: () => Promise<T>): Promise<T> {
  const latency = Number(process.env['TA_IN_LATENCY_MS'] ?? 0);
  if (latency <= 0) return body();
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    if ((this as unknown as { user?: string }).user === 'app_authenticated') {
      return new Promise((resolve, reject) => setTimeout(() => (original.apply(this, args) as Promise<unknown>).then(resolve, reject), latency));
    }
    return original.apply(this, args);
  };
  try {
    return await body();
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
      if (process.env['TA_IN_CALLS'] === '1') {
        // Which model call sent what: the transaction handed to Ta in is wrapped so that every call on it (the models' methods and the raw ones) is counted with the gateway frames that made it,
        // which the statements themselves cannot say (Prisma answers after an await, and the stack is gone by then).
        const { PrismaService } = await import('../../src/database/prisma.service');
        const prisma = app.get(PrismaService, { strict: false }) as unknown as { withRls: (...args: unknown[]) => Promise<unknown> };
        const original = prisma.withRls.bind(prisma);
        const seen = new Map<string, number>();
        (globalThis as { __taInCalls?: Map<string, number> }).__taInCalls = seen;
        const watch = (target: object, path: string): object =>
          new Proxy(target, {
            get(object, property, receiver) {
              const value = Reflect.get(object, property, receiver);
              if (typeof property !== 'string') return value;
              if (typeof value === 'function') {
                return (...args: unknown[]) => {
                  const frames = new Error().stack!.split('\n').filter((line) => /\/src\//.test(line) && !/node_modules|ended-transaction-guard|ta-in-satser/.test(line)).slice(0, 3).map((line) => line.trim().replace(/^at (async )?/, '').replace(/ \(.*\/src\//, ' (').replace(/:\d+\)$/, ')'));
                  const key = `${path}.${property}  <= ${frames.join(' < ')}`;
                  seen.set(key, (seen.get(key) ?? 0) + 1);
                  return (value as (...inner: unknown[]) => unknown).apply(object, args);
                };
              }
              return value && typeof value === 'object' ? watch(value as object, `${path}.${property}`) : value;
            },
          });
        prisma.withRls = (user: unknown, work: (tx: object) => unknown, ...rest: unknown[]) => original(user, (tx: object) => work(watch(tx, 'tx')), ...rest);
      }
      const prisma = app.get((await import('../../src/database/prisma.service')).PrismaService, { strict: false });
      const masters = app.get((await import('../../src/calendar/master-lessons.service')).MasterLessonsService, { strict: false });
      const { rostersOfYear } = await import('../../src/year-rollover/projected-rosters');
      for (const kind of KINDS) {
        for (const size of SIZES) {
          const seeded = await seedHogstadium(owner, { slug: SLUG, letters: LETTERS, pupils: 10 });
          if (CHANGEOVER > 0) await owner.query(`UPDATE "FrameTimes" SET "changeoverMinutes" = $2 WHERE "schoolId" = $1`, [seeded.school, CHANGEOVER]);
          const admin = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: seeded.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false } as AuthenticatedUser;
          // What Ta in sent for these items, counted and timed (the proposal's own time beside it).
          const report = async (proposal: { basis: string; asked: number; placed: unknown[]; truncated: boolean }, items: Array<Record<string, unknown>>, proposalMs: number): Promise<void> => {
            const writes = items.reduce((count, item) => count + 1 + ((item['moves'] as unknown[] | undefined)?.length ?? 0), 0);
            // The calls counted are Ta in's own: the proposal's (and the moves' search) are not.
            (globalThis as { __taInCalls?: Map<string, number> }).__taInCalls?.clear();
            const began = Date.now();
            const { sent } = await statementsDuring(() => fill.apply({ academicYearId: seeded.year, basis: proposal.basis, items } as never, admin));
            if (process.env['TA_IN_HISTOGRAM'] === '1' && size === SIZES[SIZES.length - 1]) {
              // What each distinct statement is sent how many times: the ones that are sent once a lesson (or more) are what a shared read could take out.
              const count = new Map<string, number>();
              for (const text of sent) count.set(text, (count.get(text) ?? 0) + 1);
              console.log(`# ${kind}, ${writes} writes, ${sent.length} statements`);
              for (const [text, n] of [...count].sort((a, b) => b[1] - a[1])) console.log(`#${String(n).padStart(5)} ${(n / writes).toFixed(2).padStart(6)}/write  ${text}`);
            }
            if (process.env['TA_IN_CALLS'] === '1') {
              const seen = (globalThis as { __taInCalls?: Map<string, number> }).__taInCalls!;
              for (const [key, n] of [...seen].sort((a, b) => b[1] - a[1]).slice(0, 60)) console.log(`@${String(n).padStart(5)} ${(n / writes).toFixed(2).padStart(6)}  ${key}`);
              seen.clear();
            }
            const measure: Measure = { kind, lessons: items.length, writes, statements: sent.length, ms: Date.now() - began };
            measures.push(measure);
            console.log(JSON.stringify({ ...measure, asked: proposal.asked, placed: proposal.placed.length, proposalMs, truncated: proposal.truncated, latencyMs: Number(process.env['TA_IN_LATENCY_MS'] ?? 0), load: process.env['TA_IN_LOAD'] ?? null }));
          };
          try {
            if (kind === 'TILLBAKA') {
              // Lessons put back from the tray in a school that publishes in Direkt, with their published rows standing (probe-lagg-det-som-gar.ts (fp-w), which holds this to the time Ta in is given): the
              // school is published (a year of three weeks and a half in 2096), `size` lessons of the classes are parked, and the teachers' hours are closed where the lessons stood, so that the proposal
              // puts every one on another place and its published rows move with it. The dearest write a Ta in has.
              const { PublicationsService } = await import('../../src/publication/publications.service');
              const { DirectReachService } = await import('../../src/publication/direct-reach.service');
              await owner.query(`UPDATE "AcademicYears" SET "startDate" = '2096-08-13', "endDate" = '2096-09-06' WHERE id = $1`, [seeded.year]);
              await app.get(PublicationsService, { strict: false }).legacyPublish({ academicYearId: seeded.year, fromDate: '2096-08-13' }, admin);
              await app.get(DirectReachService, { strict: false }).acknowledge(admin);
              const own = await owner.query<{ id: string; teacherId: string; dayOfWeek: number; startTime: string; endTime: string }>(
                `SELECT l.id, l."teacherId", l."dayOfWeek", l."startTime"::text AS "startTime", l."endTime"::text AS "endTime" FROM "MasterLessons" l
                  WHERE l."academicYearId" = $1 AND l."studentGroupId" = ANY($2::uuid[]) AND l."teacherId" IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
                  ORDER BY md5(l.id::text) LIMIT $3`,
                [seeded.year, seeded.classes.map((entry) => entry.id), size],
              );
              await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = ANY($1::uuid[])`, [own.rows.map((entry) => entry.id)]);
              for (const lesson of own.rows) {
                await owner.query(
                  `INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,$5,'UNAVAILABLE',now())`,
                  [seeded.school, lesson.teacherId, lesson.dayOfWeek, lesson.startTime, lesson.endTime],
                );
              }
              const tray = await import('../../src/board-tray/board-tray.service');
              const bricks = (await app.get(tray.BoardTrayService, { strict: false }).trayOfYear(seeded.year, undefined, admin)).bricks.filter((brick) => brick.lessonId !== null && brick.cannotPlace === null).slice(0, size);
              const proposalStarted = Date.now();
              const proposal = await withLatency(() => fill.propose({ academicYearId: seeded.year, scope: 'BRICKS', bricks: bricks.map((brick) => ({ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth })) }, admin));
              const proposalMs = Date.now() - proposalStarted;
              const items = proposal.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId }));
              await report(proposal, items, proposalMs);
              continue;
            }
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
            const step = Math.max(1, Math.floor(free.rows.length / (size + (kind.includes('FLYT') ? Math.min(size, MOVES_MAX) : 0))));
            const taken = free.rows.filter((_row, index) => index % step === 0).slice(0, size);
            const takenIds = new Set(taken.map((row) => row.id));
            await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [taken.map((row) => row.id)]);
            const proposalStarted = Date.now();
            const proposal = await withLatency(() => fill.propose({ academicYearId: seeded.year, scope: 'SCHOOL' }, admin));
            const proposalMs = Date.now() - proposalStarted;

            // The lessons moved, one for each brick: a lesson that stands, of another class than the brick's own, taken to a start where the class and the teacher have nothing.
            const movedAlready = new Set<string>();
            const moved: Array<{ day: number; start: number; end: number; classId: string; teacherId: string | null; roomId: string | null }> = [];
            const items: Array<Record<string, unknown>> = [];
            for (const entry of proposal.placed) {
              const item: Record<string, unknown> = { key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId };
              if (kind.includes('FLYT')) {
                // At most TA_IN_MOVES lessons are moved in all (Ta in takes at most FILL_MAX_MOVED = 30; a Ta in of a hundred and fifty bricks has some of them move a lesson, not each).
                const candidate = movedAlready.size >= MOVES_MAX ? undefined : free.rows.find((row) => !takenIds.has(row.id) && !movedAlready.has(row.id) && row.classId !== entry.studentGroupId);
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
                        [seeded.year, day, clock(start - CHANGEOVER), clock(start + length + CHANGEOVER), candidate.classId, candidate.teacherId, candidate.roomId],
                      );
                      const placedHere = proposal.placed.some(
                        (other) =>
                          other.dayOfWeek === day &&
                          other.startMinutes < start + length + CHANGEOVER &&
                          start < other.endMinutes + CHANGEOVER &&
                          (other.studentGroupId === candidate.classId || (candidate.teacherId !== null && other.teacherId === candidate.teacherId) || (candidate.roomId !== null && other.roomId === candidate.roomId)),
                      );
                      // A start two moved lessons would both take is no start (the lessons moved so far are in the room's and the teacher's way too).
                      const movedHere = moved.some((other) => other.day === day && other.start < start + length + CHANGEOVER && start < other.end + CHANGEOVER && (other.classId === candidate.classId || (candidate.teacherId !== null && other.teacherId === candidate.teacherId) || (candidate.roomId !== null && other.roomId === candidate.roomId)));
                      if (movedHere) continue;
                      if (Number(busy.rows[0]!.n) !== 0 || placedHere) continue;
                      // The rule of a hand edit as well (the pupils of the teaching groups too): a move that clashes with a lesson the SQL above cannot see is no free start.
                      const clashes = await prisma.withRls(admin, async (tx) =>
                        masters.findConflicts(tx, await rostersOfYear(tx, admin, seeded.year), { id: candidate.id, academicYearId: seeded.year, studentGroupId: candidate.classId, subjectId: candidate.subjectId }, { dayOfWeek: day, startMinutes: start - CHANGEOVER, endMinutes: start + length + CHANGEOVER, teacherId: candidate.teacherId, roomId: candidate.roomId }),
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
            await report(proposal, items, proposalMs);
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
    // With TA_IN_LATENCY_MS the ms of a run already hold the wait before each statement (statements × the wait): it is taken out here, or the 17 and 20 ms columns count it twice.
    const waited = Number(process.env['TA_IN_LATENCY_MS'] ?? 0);
    const localPerWrite = (last.ms - last.statements * waited - (first.ms - first.statements * waited)) / (last.writes - first.writes);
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
