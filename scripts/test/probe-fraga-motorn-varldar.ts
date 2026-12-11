/**
 * Fråga motorn (E7b): många slumpade skolor med alla skäl blandade, mot Postgres och den RIKTIGA motorn. Frågan hålls till det den lovar: ingen lektion som står läggs om, ingenting skrivs,
 * och det som läggs krockar med ingenting som står.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8971 AI_ENGINE_API_KEY=<motorns API_KEY, 32 tecken eller fler> AI_ENGINE_TIMEOUT_MS=120000 \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test PROBE_SCHOOLS=300 PROBE_FIRST=1 PROBE_SHARD=a \
 *   node_modules/.bin/ts-node --transpile-only scripts/test/probe-fraga-motorn-varldar.ts
 *
 * Varje skola är högstadiet i scripts/fixtures/hogstadium-week.ts (två eller tre klasser, genererade och olåsta lektioner) med ett slumpat urval av det som gör att en lektion som står inte går att
 * hålla som ett fäste i sin post, var och en med sannolikhet en halv:
 *
 *   NO_PLACE          en lektion kortare än postens längd (posten har ingen plats av den längden),
 *   NO_POST           en lektion vars post är borta,
 *   NOT_STARTABLE     delade lektioner (en andel till en annan lärare) och förläggningar (med sal: ett lås, utan sal: ett fäste),
 *   MORE_THAN_ASKED   en lektion till än posten ber om,
 *   OTHER_WEEKS       en lektion på udda veckor där posten går alla,
 *   LUNCH             ett lunchfönster och ett handgjort lås i det, så att det som hålls som lås kan ta klassens enda rast,
 *
 * och sedan en till fem lektioner tagna ur klassen: de är brickorna. Frågan ställs om klassen. Det som hålls fram är:
 *
 *   - frågan skriver ingenting (lektionerna före och efter är desamma),
 *   - svaret är ett av LAID, IMPOSSIBLE, UNDECIDED eller ett nej före motorn (409) med ett skäl som finns, aldrig 5xx (502 är motorns svar som inte höll mot frågan: en lektion lades om),
 *   - motorn vägrar aldrig för lunchen efter att gatewayen sagt ja (LUNCH_* från motorn),
 *   - det som läggs krockar inte med någon lektion som står (lärare, klass, sal), räknat om i SQL,
 *   - det som hålls som lås är mätt: stats.fixedBy summeras per skäl.
 *
 * Skriver en rad per skola och en sammanfattning sist. Utgångskoden är 1 om något av ovan brister.
 */
import { strict as assert } from 'node:assert';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { lunchBreakRuleOfData } from '../../src/swaps/lunch-break';
import { readSwapData } from '../../src/swaps/swap-snapshot';
import { seedHogstadium } from '../fixtures/hogstadium-week';

const SHARD = process.env['PROBE_SHARD'] ?? 'a';
const SLUG = `probe-fraga-varldar-${SHARD}`;
const SCHOOLS = Number(process.env['PROBE_SCHOOLS'] ?? 20);
const FIRST = Number(process.env['PROBE_FIRST'] ?? 1);
process.env['AI_ENGINE_URL'] ??= 'http://127.0.0.1:1';
process.env['AI_ENGINE_API_KEY'] ??= 'test-key-not-used-by-this-probe';
if (!process.env['AI_ENGINE_URL'] || process.env['AI_ENGINE_URL'] === 'http://127.0.0.1:1') throw new Error('the oracle asks the real engine: set AI_ENGINE_URL and AI_ENGINE_API_KEY');

/** mulberry32: the same seed gives the same world. */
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

interface Row {
  school: number;
  letters: string;
  applied: string[];
  taken: number;
  result: string;
  fixed: number;
  fixedBy: Record<string, number>;
  placed: number;
  engineMs: number;
  problems: string[];
  detail?: string;
  witness?: 'FREE' | 'CLASH';
  second?: string;
  why?: string;
  judged?: 'OK' | 'REFUSED';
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
    if (process.env['PROBE_DUMP']) {
      // For taking a world apart by hand: the question as the engine is sent it, written to the file named (the last one asked).
      const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
      const { writeFileSync } = await import('node:fs');
      const original = OptimizationProxyService.prototype.callAiEngine;
      OptimizationProxyService.prototype.callAiEngine = async function (this: unknown, ...args: Parameters<typeof original>) {
        writeFileSync(process.env['PROBE_DUMP']!, JSON.stringify(args[1]));
        return (original as (...inner: unknown[]) => Promise<unknown>).apply(this, args) as never;
      } as typeof original;
    }
    const app = await NestFactory.createApplicationContext(AppModule, { logger: process.env['PROBE_LOG'] === '1' ? ['error', 'log'] : ['error'] });
    try {
      const ask = app.get(AskEngineService, { strict: false });
      const prisma = app.get((await import('../../src/database/prisma.service')).PrismaService, { strict: false });
      const { BoardTrayService } = await import('../../src/board-tray/board-tray.service');
      const { BoardFillService, keyOf } = await import('../../src/board-fill/board-fill.service');
      const tray = app.get(BoardTrayService, { strict: false });
      const fill = app.get(BoardFillService, { strict: false });
      const masters = app.get((await import('../../src/calendar/master-lessons.service')).MasterLessonsService, { strict: false });
      const { rostersOfYear } = await import('../../src/year-rollover/projected-rosters');
      const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
      const attempt = async (sql: string, params: unknown[]): Promise<boolean> => {
        try {
          await owner.query(sql, params);
          return true;
        } catch {
          return false;
        }
      };
      /** A start (day, HH:MM) of `minutes` where neither the class nor the teacher has a lesson, or null: the extra lessons and the förläggningar of the world go where they clash with nothing. */
      const freeSlot = async (year: string, classId: string, teacherId: string | null, minutes: number, choose: () => number, hours: number[] = [8, 9, 10, 11, 12, 13, 14, 15], days: number[] = [1, 2, 3, 4, 5], hold?: { subjectId: string; admin: AuthenticatedUser; roomId?: string | null }): Promise<{ day: number; start: string } | null> => {
        const candidates: Array<{ day: number; start: string }> = [];
        for (const day of days) for (const hour of hours) candidates.push({ day, start: `${String(hour).padStart(2, '0')}:00` });
        for (let index = candidates.length - 1; index > 0; index -= 1) {
          const other = Math.floor(choose() * (index + 1));
          [candidates[index], candidates[other]] = [candidates[other]!, candidates[index]!];
        }
        for (const slot of candidates) {
          const [taken] = await q<{ n: string }>(
            `SELECT count(*)::text AS n FROM "MasterLessons" l
              WHERE l."academicYearId" = $1 AND NOT l."isParked" AND l."dayOfWeek" = $2 AND l."startTime" < ($3::time + make_interval(mins => $4)) AND l."endTime" > $3::time
                AND (l."studentGroupId" = $5 OR ($6::uuid IS NOT NULL AND (l."teacherId" = $6 OR l."coTeacherId" = $6)))`,
            [year, slot.day, slot.start, minutes, classId, teacherId],
          );
          if (Number(taken?.n ?? 0) !== 0) continue;
          // The rule of a hand edit too (pupils through the teaching groups, rooms, the reservations): a world of lessons that clash with each other is not a week anybody asks a question about.
          if (hold) {
            const conflicts = await prisma.withRls(hold.admin, async (tx) =>
              masters.findConflicts(tx, await rostersOfYear(tx, hold.admin, year), { id: null, academicYearId: year, studentGroupId: classId, subjectId: hold.subjectId }, { dayOfWeek: slot.day, startMinutes: minutesOf(slot.start), endMinutes: minutesOf(slot.start) + minutes, teacherId, roomId: hold.roomId ?? null }),
            );
            if (conflicts.length > 0) continue;
          }
          return slot;
        }
        return null;
      };
      const snapshot = async (year: string) =>
        q<object>(`SELECT id, "dayOfWeek", "startTime"::text, "endTime"::text, "roomId", "isLocked", "teacherId", recurrence::text FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [year]);

      for (let index = 0; index < SCHOOLS; index += 1) {
        const number = FIRST + index;
        const next = random(number * 7919 + 13);
        const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)]!;
        const roll = (p: number): boolean => next() < p;
        // PROBE_ONLY=SHARED,MORE_THAN_ASKED applies exactly those (and none of the others): for taking a world that broke apart one reason at a time.
        const only = process.env['PROBE_ONLY'] === undefined ? null : new Set(process.env['PROBE_ONLY'].split(',').filter((name) => name !== ''));
        // A draw is always taken, so that a world is the same world with or without the switch; `name` is the reason a draw decides, and a draw with no name (the shape of the school) is always its own.
        const chance = (p: number, name?: string): boolean => {
          const drawn = roll(p);
          if (name === undefined || only === null) return drawn;
          return only.has(name);
        };
        const letters = chance(0.5) ? 'AB' : 'ABC';
        const row: Row = { school: number, letters, applied: [], taken: 0, result: '', fixed: 0, fixedBy: {}, placed: 0, engineMs: 0, problems: [] };
        const seeded = await seedHogstadium(owner, { slug: SLUG, letters, pupils: 8, seed: number }).catch((error: unknown) => {
          // The fixture lays a week by a search of its own and some seeds do not fit: that school is not a world, and is said so.
          row.result = `SEED_FAILED:${error instanceof Error ? error.message.slice(0, 80) : String(error)}`;
          return null;
        });
        if (seeded === null) {
          rows.push(row);
          console.log(JSON.stringify(row));
          continue;
        }
        const admin = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: seeded.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false } as AuthenticatedUser;
        try {
          const klass = seeded.classes[0]!;
          const mine = await q<{ id: string; subjectId: string; teacherId: string | null; roomId: string | null; day: number; start: string; end: string }>(
            `SELECT l.id, l."subjectId", l."teacherId", l."roomId", l."dayOfWeek" AS day, l."startTime"::text AS start, l."endTime"::text AS "end" FROM "MasterLessons" l
              WHERE l."academicYearId" = $1 AND l."studentGroupId" = $2 AND NOT l."isParked" AND NOT l."fromPlacement" AND NOT l."isLocked"
                AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
              ORDER BY l."dayOfWeek", l."startTime", l."subjectId"`,
            [seeded.year, klass.id],
          );
          const used = new Set<string>();
          const take = (): (typeof mine)[number] | undefined => {
            const free = mine.filter((entry) => !used.has(entry.id));
            if (free.length === 0) return undefined;
            const entry = pick(free);
            used.add(entry.id);
            return entry;
          };

          if (chance(0.5, 'NO_PLACE')) {
            const lesson = take();
            if (lesson && (await attempt(`UPDATE "MasterLessons" SET "endTime" = "startTime" + interval '45 minutes' WHERE id = $1 AND "endTime" - "startTime" > interval '45 minutes'`, [lesson.id]))) row.applied.push('NO_PLACE');
          }
          if (chance(0.5, 'NO_POST')) {
            const lesson = take();
            if (lesson && (await attempt(`DELETE FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "subjectId" = $3 AND "blockId" IS NULL`, [seeded.year, klass.id, lesson.subjectId]))) row.applied.push('NO_POST');
          }
          if (chance(0.5, 'SHARED')) {
            const lesson = take();
            // The teacher the share gives the lesson to is free then: the week the question is asked of has nobody in two places.
            const candidates = lesson ? seeded.teacherIds.filter((id) => id !== lesson.teacherId) : [];
            const other: string[] = [];
            for (const id of candidates) {
              const [busy] = await q<{ n: string }>(
                `SELECT count(*)::text AS n FROM "MasterLessons" l WHERE l."academicYearId" = $1 AND NOT l."isParked" AND l."dayOfWeek" = $2 AND l."startTime" < $4::time AND l."endTime" > $3::time AND (l."teacherId" = $5 OR l."coTeacherId" = $5)`,
                [seeded.year, lesson!.day, lesson!.start, lesson!.end, id],
              );
              if (Number(busy?.n ?? 0) === 0) other.push(id);
            }
            if (lesson && other.length > 0) {
              const done = await attempt(
                `INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt")
                 SELECT r."schoolId", r.id, $4, 1, r."minutesPerLesson", now() FROM "TeachingRequirements" r
                  WHERE r."academicYearId" = $1 AND r."studentGroupId" = $2 AND r."subjectId" = $3 AND r."blockId" IS NULL AND r."lessonsPerWeek" > 1`,
                [seeded.year, klass.id, lesson.subjectId, pick(other)],
              );
              if (done) {
                row.applied.push('SHARED');
                const [share] = await q<{ teacherId: string }>(`SELECT s."teacherId" FROM "TeachingRequirementShares" s JOIN "TeachingRequirements" r ON r.id = s."requirementId" WHERE r."academicYearId" = $1 AND r."studentGroupId" = $2 AND r."subjectId" = $3 ORDER BY s.id LIMIT 1`, [seeded.year, klass.id, lesson.subjectId]);
                if (share) await owner.query(`UPDATE "MasterLessons" SET "teacherId" = $2 WHERE id = $1`, [lesson.id, share.teacherId]);
              }
            }
          }
          if (chance(0.5, 'PLACED')) {
            const lesson = take();
            if (lesson) {
              const withRoom = chance(0.5);
              const [room] = withRoom ? await q<{ id: string }>(`SELECT id FROM "Rooms" WHERE "schoolId" = $1 ORDER BY id LIMIT 1 OFFSET $2`, [seeded.school, Math.floor(next() * 3)]) : [];
              const [post] = await q<{ minutes: number }>(`SELECT "minutesPerLesson" AS minutes FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "subjectId" = $3 AND "blockId" IS NULL ORDER BY id LIMIT 1`, [seeded.year, klass.id, lesson.subjectId]);
              const slot = post ? await freeSlot(seeded.year, klass.id, lesson.teacherId, post.minutes, next, undefined, undefined, { subjectId: lesson.subjectId, admin, roomId: room?.id ?? null }) : null;
              const done =
                slot !== null &&
                (await attempt(
                  `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "updatedAt")
                   SELECT r."schoolId", r.id, $5, $6::time, r."minutesPerLesson", $4::uuid, now() FROM "TeachingRequirements" r
                    WHERE r."academicYearId" = $1 AND r."studentGroupId" = $2 AND r."subjectId" = $3 AND r."blockId" IS NULL`,
                  [seeded.year, klass.id, lesson.subjectId, room?.id ?? null, slot.day, slot.start],
                ));
              if (done && slot) {
                row.applied.push(withRoom && room ? 'PLACED_LOCK' : 'PLACED_PIN');
                // What a Generera would have left: the row as a lesson of its own (locked, Generera's, marked), and the post one generated lesson fewer.
                await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [lesson.id]);
                await owner.query(
                  `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "fromPlacement", "updatedAt")
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8::time, $8::time + make_interval(mins => $9), true, true, true, now())`,
                  [seeded.school, seeded.year, lesson.subjectId, klass.id, lesson.teacherId, room?.id ?? null, slot.day, slot.start, post!.minutes],
                );
              }
            }
          }
          if (chance(0.4, 'MORE_THAN_ASKED')) {
            const lesson = take();
            const slot = lesson ? await freeSlot(seeded.year, klass.id, lesson.teacherId, 60, next, undefined, undefined, { subjectId: lesson.subjectId, admin }) : null;
            if (lesson && slot) {
              const done = await attempt(
                `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isGenerated", "updatedAt")
                 SELECT "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", NULL, $2, $3::time, $3::time + interval '60 minutes', true, now() FROM "MasterLessons" WHERE id = $1`,
                [lesson.id, slot.day, slot.start],
              );
              if (done) row.applied.push('MORE_THAN_ASKED');
            }
          }
          if (chance(0.4, 'OTHER_WEEKS')) {
            const lesson = take();
            if (lesson && (await attempt(`UPDATE "MasterLessons" SET recurrence = 'ODD_WEEKS' WHERE id = $1`, [lesson.id]))) row.applied.push('OTHER_WEEKS');
          }
          if (chance(0.6, 'LUNCH')) {
            // A lunch window the week as it stands already keeps (every lesson counted as a lock, which pins are not but are held as): else every question about the week would be refused for what the
            // fixture never had to respect, and that is not what is measured here.
            let fitted: string | null = null;
            for (const [from, to] of [['11:00', '12:30'], ['11:00', '13:00'], ['10:30', '13:30'], ['10:00', '14:00'], ['09:00', '15:00']] as const) {
              await owner.query(`DELETE FROM "LunchSettings" WHERE "schoolId" = $1`, [seeded.school]);
              await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, $2, $3, 30, now())`, [seeded.school, from, to]);
              const data = await prisma.withRls(admin, async (tx) => readSwapData(tx, admin, seeded.year));
              const rule = lunchBreakRuleOfData({ ...data, lessons: data.lessons.map((lesson) => ({ ...lesson, isLocked: true })) });
              if (rule === null || rule.standing().length === 0) {
                fitted = `${from}-${to}`;
                break;
              }
            }
            if (fitted === null) await owner.query(`DELETE FROM "LunchSettings" WHERE "schoolId" = $1`, [seeded.school]);
            else row.applied.push(`LUNCH:${fitted}`);
          }
          if (row.applied.some((name) => name.startsWith('LUNCH:'))) {
            const lock = take();
            const slot = lock ? await freeSlot(seeded.year, klass.id, lock.teacherId, 60, next, [11], [1, 2, 3, 4, 5], { subjectId: lock.subjectId, admin }) : null;
            if (lock && slot && chance(0.7) && (await attempt(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = '11:00', "endTime" = '12:00', "roomId" = NULL, "isLocked" = true, "isGenerated" = false WHERE id = $1`, [lock.id, slot.day]))) {
              row.applied.push('LUNCH_LOCK');
              const late = take();
              // 12:00-12:45 on the same day, where nothing of the class or the teacher stands: it takes what the lock left of the class's break (a window of 11:00-12:30 and a break of 30).
              const free = late ? await freeSlot(seeded.year, klass.id, late.teacherId, 45, next, [12], [slot.day], { subjectId: late.subjectId, admin }) : null;
              if (late && free && chance(0.6) && (await attempt(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = '12:00', "endTime" = '12:45', "roomId" = NULL WHERE id = $1`, [late.id, free.day]))) row.applied.push('LUNCH_LATE');
            }
          }

          // The bricks: one to five lessons of the class taken out. Where each stood is a witness that the question can be answered, as long as the places are still free after the world's changes.
          const count = 1 + Math.floor(next() * 5);
          const witnesses: Array<{ day: number; start: string; end: string; subjectId: string; teacherId: string | null; roomId: string | null }> = [];
          for (let n = 0; n < count; n += 1) {
            const lesson = take();
            if (lesson) {
              const [still] = await q<{ day: number; start: string; end: string }>(`SELECT "dayOfWeek" AS day, "startTime"::text AS start, "endTime"::text AS "end" FROM "MasterLessons" WHERE id = $1`, [lesson.id]);
              await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [lesson.id]);
              row.taken += 1;
              if (still) witnesses.push({ day: still.day, start: still.start, end: still.end, subjectId: lesson.subjectId, teacherId: lesson.teacherId, roomId: lesson.roomId });
            }
          }
          const witnessFree = async (): Promise<boolean> => {
            for (const [index, w] of witnesses.entries()) {
              const [clash] = await q<{ n: string }>(
                `SELECT count(*)::text AS n FROM "MasterLessons" l
                  WHERE l."academicYearId" = $1 AND NOT l."isParked" AND l."dayOfWeek" = $2 AND l."startTime" < $4::time AND l."endTime" > $3::time
                    AND (l."studentGroupId" = $5 OR ($6::uuid IS NOT NULL AND (l."teacherId" = $6 OR l."coTeacherId" = $6)) OR ($7::uuid IS NOT NULL AND l."roomId" = $7))`,
                [seeded.year, w.day, w.start, w.end, klass.id, w.teacherId, w.roomId],
              );
              if (Number(clash?.n ?? 0) > 0) return false;
              for (const other of witnesses.slice(index + 1)) if (other.day === w.day && other.start < w.end && w.start < other.end) return false;
            }
            return true;
          };
          row.witness = (await witnessFree()) ? 'FREE' : 'CLASH';

          const before = await snapshot(seeded.year);
          const began = Date.now();
          try {
            const answer = await ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: klass.id }, admin);
            row.engineMs = answer.stats.engineMs;
            row.result = answer.outcome;
            row.fixed = answer.stats.fixed;
            row.fixedBy = answer.stats.fixedBy;
            row.placed = answer.placed.length;
            if (answer.outcome === 'IMPOSSIBLE') {
              const named = await q<{ id: string; subject: string; klass: string; day: number; start: string; end: string; teacher: string | null; room: string | null; generated: boolean; locked: boolean }>(
                `SELECT l.id, s.name AS subject, g.name AS klass, l."dayOfWeek" AS day, l."startTime"::text AS start, l."endTime"::text AS "end", l."teacherId" AS teacher, l."roomId" AS room, l."isGenerated" AS generated, l."isLocked" AS locked
                   FROM "MasterLessons" l JOIN "Subjects" s ON s.id = l."subjectId" JOIN "StudentGroups" g ON g.id = l."studentGroupId" WHERE l.id = ANY($1::uuid[])`,
                [answer.blockers.flatMap((entry) => (entry.lessonId === null ? [] : [entry.lessonId]))],
              );
              row.why = `blockers=${answer.blockers.length} lines=${answer.conflicts.map((entry) => entry.code).join(',')} notAsked=${answer.notAsked.length} named=${JSON.stringify(named.slice(0, 3))}`;
            }
            if (answer.moved.length > 0) row.problems.push('MOVED');
            if (answer.outcome === 'IMPOSSIBLE' && witnesses.length >= 1) {
              // Ground truth for "impossible", twice. (1) The places the bricks stood at are put to the judge as one set: if the judge, which is the hand edit's own, lets them through, the week the
              // question asks for exists as far as the gateway can say, and "impossible" is a disagreement. (2) With two bricks or more, every brick but one is put back by `hold`, and the last one is asked
              // for: if the engine lays it, there was a week with all of them laid and the first answer was wrong.
              const { bricks, judgedOk } = await prisma.withRls(admin, async (tx) => {
                const trayOfYear = await tray.trayIn(tx, seeded.year, undefined);
                const data = await readSwapData(tx, admin, seeded.year);
                const asked = fill.bricksAsked({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: klass.id } as never, trayOfYear, data).filter((brick) => brick.cannotPlace === null);
                const taken = new Set<number>();
                const laid = asked.flatMap((brick) => {
                  const at = witnesses.findIndex((w, index) => !taken.has(index) && w.subjectId === brick.subjectId && w.teacherId === brick.teacherId && minutesOf(w.end) - minutesOf(w.start) === brick.minutes);
                  if (at < 0) return [];
                  taken.add(at);
                  const w = witnesses[at]!;
                  return [{ key: keyOf(brick), dayOfWeek: w.day, startMinutes: minutesOf(w.start), endMinutes: minutesOf(w.end), roomId: w.roomId }];
                });
                const judged = await fill.judgeLaid(tx, data, asked, laid, []);
                return { bricks: asked, judgedOk: laid.length === asked.length && judged.refused.length === 0 };
              });
              row.judged = judgedOk ? 'OK' : 'REFUSED';
              // The judge does not hold the engine's rules of distribution (a subject once a day, and the like): an impossibility that comes with a line of the proof that is no pin, in a week the judge lets
              // through, is the engine's own rule talking. One that comes with pins only is a question to look at.
              if (judgedOk && answer.conflicts.length === 0) row.problems.push('UNEXPLAINED_IMPOSSIBLE');
              if (witnesses.length >= 2 && row.witness === 'FREE') {
                const used = new Set<number>();
                const hold: Array<{ key: string; dayOfWeek: number; startTime: string; roomId: string | null }> = [];
                for (const brick of bricks.slice(0, -1)) {
                  const at = witnesses.findIndex((w, index) => !used.has(index) && w.subjectId === brick.subjectId && w.teacherId === brick.teacherId && minutesOf(w.end) - minutesOf(w.start) === brick.minutes);
                  if (at < 0) continue;
                  used.add(at);
                  hold.push({ key: keyOf(brick), dayOfWeek: witnesses[at]!.day, startTime: witnesses[at]!.start.slice(0, 5), roomId: witnesses[at]!.roomId });
                }
                if (hold.length === bricks.length - 1 && hold.length > 0) {
                  const second = await ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: klass.id, hold }, admin);
                  row.second = second.outcome;
                  if (second.outcome === 'LAID' && second.placed.length + second.refused.length > 0) row.problems.push('FALSE_IMPOSSIBLE');
                }
              }
            }
            // What was laid collides with nothing that stands: teacher, class and room, counted over again in SQL (lessons of every week, which is stricter than the judge).
            for (const placed of answer.placed) {
              const [clash] = await q<{ n: string }>(
                `SELECT count(*)::text AS n FROM "MasterLessons" l
                  WHERE l."academicYearId" = $1 AND NOT l."isParked" AND l."dayOfWeek" = $2 AND l."startTime" < $4::time AND l."endTime" > $3::time
                    AND ((l."teacherId" IS NOT NULL AND l."teacherId" = $5) OR l."studentGroupId" = $6 OR ($7::uuid IS NOT NULL AND l."roomId" = $7))
                    AND l."recurrence" = 'ALL_WEEKS' AND l."startDate" IS NULL`,
                [seeded.year, placed.dayOfWeek, clockText(placed.startMinutes), clockText(placed.endMinutes), placed.teacherId, placed.studentGroupId, placed.roomId],
              );
              if (Number(clash?.n ?? 0) > 0) row.problems.push(`CLASH:${placed.key}`);
            }
          } catch (error) {
            if (error instanceof HttpException) {
              const body = error.getResponse() as Record<string, unknown>;
              const params = (body['params'] ?? {}) as Record<string, unknown>;
              row.result = `${error.getStatus()}:${String(body['code'] ?? '')}${params['reason'] ? `:${String(params['reason'])}` : ''}${params['refusal'] ? `:${String(params['refusal'])}` : ''}`;
              if (params['detail']) row.detail = String(params['detail']);
              if (error.getStatus() >= 500) row.problems.push(`HTTP_${error.getStatus()}`);
              if (/LUNCH_/.test(JSON.stringify(body)) && error.getStatus() !== 409) row.problems.push('ENGINE_LUNCH');
            } else {
              row.result = `THROWN:${error instanceof Error ? error.message.slice(0, 120) : String(error)}`;
              row.problems.push('THROWN');
            }
            row.engineMs = Date.now() - began;
          }
          const after = await snapshot(seeded.year);
          if (JSON.stringify(after) !== JSON.stringify(before)) row.problems.push('WROTE');
        } finally {
          await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error) => console.error('sweep:', error));
        }
        rows.push(row);
        console.log(JSON.stringify(row));
      }
    } finally {
      await app.close();
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]).catch((error) => console.error('sweep:', error));
    await owner.end();
  }

  const byResult = new Map<string, number>();
  const fixedBy: Record<string, number> = {};
  const appliedCount: Record<string, number> = {};
  const schoolsFixedBy: Record<string, number> = {};
  for (const row of rows) {
    byResult.set(row.result, (byResult.get(row.result) ?? 0) + 1);
    for (const [reason, n] of Object.entries(row.fixedBy)) {
      fixedBy[reason] = (fixedBy[reason] ?? 0) + n;
      schoolsFixedBy[reason] = (schoolsFixedBy[reason] ?? 0) + 1;
    }
    for (const applied of row.applied) appliedCount[applied] = (appliedCount[applied] ?? 0) + 1;
  }
  const bad = rows.filter((row) => row.problems.length > 0);
  console.log(
    JSON.stringify({
      summary: true,
      schools: rows.length,
      results: Object.fromEntries([...byResult].sort()),
      applied: appliedCount,
      lessonsKeptBy: fixedBy,
      schoolsKeepingBy: schoolsFixedBy,
      withProblems: bad.length,
      problems: bad.slice(0, 10).map((row) => ({ school: row.school, problems: row.problems })),
    }),
  );
  assert.equal(bad.length, 0, `${bad.length} schools broke what the question promises`);
  console.log('fraga-motorn-varldar probe passed.');
}

const minutesOf = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const clockText = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
