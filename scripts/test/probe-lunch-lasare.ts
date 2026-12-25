/**
 * Klassens lunchrast har två läsare, och de ska svara lika (L1b, g784 LÅG 4). Byten läser hela världen i minnet (swaps/lunch-break.ts `lunchBreakRuleOfData`), domaren, påfyllningen och
 * publiceringen läser veckodag för veckodag ur databasen (calendar/lunch-break-reads.ts `readLunchBreakRule`). Samma regel, samma aritmetik: skiljer de sig är det läsningen. Det gjorde de för
 * brädets fråga: databasläsaren klippte läsåret bara efter de behållna lektionernas datum, minnesläsaren också efter de olåstas.
 *
 * Slumpade skolor med udda och jämna veckor, daterade lektioner, hemgjorda, låsta, olåsta, parkerade och förläggningsskrivna lektioner, nivågrupper, måltider och ramtider. För varje skola
 * och veckodag: båda frågorna som veckan står, och sex landningar vardera. Utgångskoden är 1 om de någonsin skiljer sig.
 *
 *   DATABASE_URL=…app_authenticated… PROBE_OWNER_URL=…postgres… NODE_ENV=test JWT_SECRET=… JWT_ISSUER=… npx ts-node --transpile-only scripts/test/probe-lunch-lasare.ts
 *
 * `probe-lunchrast.ts` kör den som (lr-15), så CI behöver inget eget steg. WORLDS och FROM väljer ett annat urval.
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { readLunchBreakRule } from '../../src/calendar/lunch-break-reads';
import { ConflictReads } from '../../src/calendar/conflict-reads';
import { PrismaService } from '../../src/database/prisma.service';
import { lunchBreakRuleOfData, type LunchBreakVerdict, type LunchLanding } from '../../src/swaps/lunch-break';
import { readSwapData } from '../../src/swaps/swap-snapshot';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-lunch-lasare';
const WEEKDAYS = [1, 2, 3];
const LANDINGS_PER_DAY = 6;
/** 2026-08-17 (måndag) till 2026-12-18 (fredag): arton veckor. */
const WEEKS = Array.from({ length: 18 }, (_unused, week) => week);

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const dateAt = (week: number, offset: number): string => new Date(Date.UTC(2026, 7, 17) + (week * 7 + offset) * 86_400_000).toISOString().slice(0, 10);

function dice(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  const int = (low: number, high: number): number => low + Math.floor(next() * (high - low + 1));
  return { int, pick: <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!, chance: (p: number): boolean => next() < p };
}

export async function readersAgree(owner: Client, api: PrismaService, options: { worlds?: number; from?: number } = {}): Promise<{ worlds: number; compared: number; standing: number; onBoard: number; introduced: number }> {
  const stats = { worlds: 0, compared: 0, standing: 0, onBoard: 0, introduced: 0 };
  const differences: string[] = [];
  const from = options.from ?? 0;
  try {
    for (let w = from; w < from + (options.worlds ?? 60); w += 1) {
      const { int, pick, chance } = dice(1000 + w * 97);
      const parity = w % 3 !== 0;
      const dates = w % 4 >= 2;
      const groups = ['7A', '7B', '8A', 'G'];
      const pupils = ['7A', '7B', '8A'].flatMap((name) => [1, 2].map((n) => ({ key: `${name}:${n}`, class: name })));
      const lessons: World['lessons'] = Array.from({ length: int(4, 22) }, (_unused, i) => {
        const start = int(0, 14);
        const windowed = dates && chance(0.35);
        return {
          key: `l${i}`,
          class: pick(groups),
          subject: 'Matematik',
          teacher: 'T1',
          day: int(1, 3),
          start: clock(600 + 15 * int(0, 12)),
          minutes: 15 * int(2, 5),
          ...(parity && chance(0.3) ? { recurrence: pick(['ODD_WEEKS', 'EVEN_WEEKS'] as const) } : {}),
          ...(windowed ? { startDate: dateAt(start, 0), endDate: dateAt(start + int(0, 3), 4) } : {}),
          ...(chance(0.07) ? { extra: [pick(['7A', '7B', '8A'])] } : {}),
          ...(chance(0.07) ? { participants: [pick(pupils).key] } : {}),
        };
      });
      const school = await plant(owner, SLUG, {
        classes: [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }, { key: '8A', grade: 8 }],
        teachers: ['T1'],
        rooms: ['R1'],
        subjects: ['Matematik'],
        lessons,
        pupils,
        groups: [{ key: 'G', members: ['7A:1', '7B:1'] }],
        unavailable: chance(0.3) ? [{ kind: 'class', key: '7A', day: int(1, 2), start: clock(660 + 5 * int(0, 8)), end: clock(705 + 5 * int(0, 8)) }] : [],
        frames: chance(0.3) ? [{ grades: [7, 7], start: clock(480), end: clock(720 + 5 * int(0, 20)) }] : [],
        meals: chance(0.3) ? [{ class: pick(['7A', '7B', '8A']), day: int(1, 3), start: clock(660 + 15 * int(0, 4)), end: '13:00' }] : [],
        year: { from: '2026-08-17', to: '2026-12-18' },
      });
      await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '11:00', '12:30', 30, now())`, [school.school]);
      const ids = [...school.lessonId.values()];
      const some = (share: number): string[] => ids.filter(() => chance(share));
      await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true, "isLocked" = false WHERE id = ANY($1::uuid[])`, [some(0.65)]);
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = ANY($1::uuid[])`, [some(0.15)]);
      await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = ANY($1::uuid[])`, [some(0.05)]);
      await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = true WHERE id = ANY($1::uuid[])`, [some(0.1)]);
      await owner.query(`UPDATE "MasterLessons" SET "exemptFrom" = ARRAY['LUNCH']::text[] WHERE "isLocked" AND id = ANY($1::uuid[])`, [some(0.3)]);
      stats.worlds += 1;

      await api.withRls(
        school.caller,
        async (tx) => {
          const data = await readSwapData(tx, school.caller, school.year);
          const memory = lunchBreakRuleOfData(data)!;
          const name = new Map(data.groups.map((group) => [group.id, group.name]));
          /** A verdict as (class, kind, week): the two cut the läsår into periods of their own, and the weeks are what they must agree on. */
          const weeksOf = (verdicts: readonly LunchBreakVerdict[], day: number): string[] =>
            [...new Set(verdicts.filter((verdict) => verdict.dayOfWeek === day).flatMap((verdict) => (verdict.weeks ?? WEEKS).map((week) => `${name.get(verdict.classId)}|${verdict.kind}|v${week}`)))].sort();
          const compare = (what: string, day: number, inMemory: readonly LunchBreakVerdict[], inDatabase: readonly LunchBreakVerdict[]): void => {
            const [m, d] = [weeksOf(inMemory, day), weeksOf(inDatabase, day)];
            stats.compared += 1;
            if (JSON.stringify(m) === JSON.stringify(d)) return;
            differences.push(`world ${w} day ${day} ${what}: memory only ${JSON.stringify(m.filter((x) => !d.includes(x)).slice(0, 4))}, database only ${JSON.stringify(d.filter((x) => !m.includes(x)).slice(0, 4))}`);
          };
          for (const day of WEEKDAYS) {
            const input = { academicYearId: school.year, schoolId: school.school, basis: data.basis, weekday: day };
            const database = await readLunchBreakRule(tx, { ...input, groupIds: [] }, new ConflictReads(), true);
            assert.ok(database);
            compare('standing', day, memory.standing(), database.standing());
            compare('standingOnBoard', day, memory.standingOnBoard(), database.standingOnBoard());
            stats.standing += memory.standing().some((verdict) => verdict.dayOfWeek === day) ? 1 : 0;
            stats.onBoard += memory.standingOnBoard().some((verdict) => verdict.dayOfWeek === day) ? 1 : 0;
            // In an order the ids take no part in, so that a seed is the same school every run.
            const key = (lesson: (typeof data.lessons)[number]): string => [lesson.startMinutes, lesson.endMinutes, name.get(lesson.studentGroupId), lesson.recurrence, lesson.startDate, lesson.endDate].join('|');
            const own = data.lessons.filter((lesson) => lesson.dayOfWeek === day).sort((a, b) => key(a).localeCompare(key(b)));
            for (let n = 0; n < LANDINGS_PER_DAY; n += 1) {
              const moved = own.length > 0 && chance(0.6) ? pick(own) : null;
              const start = 600 + 15 * int(0, 12);
              const groupIds = [moved ? moved.studentGroupId : school.classId.get(pick(groups))!, ...(moved?.extraGroupIds ?? [])];
              // A new lesson with dates comes of a post with dates, and either makes the reader in memory read the läsår (swap-snapshot.ts): none is made up for a school with no date anywhere.
              const windowed = dates && data.year !== undefined && chance(0.3);
              const first = int(0, 14);
              const window = moved
                ? moved.startDate !== null || moved.endDate !== null || (moved.recurrence ?? 'ALL_WEEKS') !== 'ALL_WEEKS'
                  ? { startDate: moved.startDate, endDate: moved.endDate, recurrence: moved.recurrence }
                  : undefined
                : windowed
                  ? { startDate: dateAt(first, 0), endDate: dateAt(first + 2, 4), recurrence: 'ALL_WEEKS' as const }
                  : undefined;
              const landing: LunchLanding = { id: moved?.id ?? null, groupIds, slot: { dayOfWeek: day, startMinutes: start, endMinutes: start + 45 }, ...(window ? { window } : {}) };
              const leaving = new Set(moved ? [moved.id] : []);
              const asked = await readLunchBreakRule(
                tx,
                { ...input, groupIds, landings: [{ startMinutes: start, endMinutes: start + 45 }], ...(window ? { datedLanding: true, cutMoves: true } : {}) },
                new ConflictReads(),
                true,
              );
              const onBoard = memory.introducedOnBoard([landing], leaving);
              stats.introduced += onBoard.some((verdict) => verdict.dayOfWeek === day) ? 1 : 0;
              const where = `${clock(start)}${window ? ' with weeks of its own' : ''}${asked === null ? ' (the database reader asked nothing)' : ''}`;
              compare(`introducedBy ${where}`, day, memory.introducedBy([landing], leaving), asked?.introducedBy([landing], leaving) ?? []);
              compare(`introducedOnBoard ${where}`, day, onBoard, asked?.introducedOnBoard([landing], leaving) ?? []);
            }
          }
        },
        { timeoutMs: 60_000 },
      );
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, `${SLUG}-andra`]);
  }
  assert.equal(differences.length, 0, `the two readers differ in ${differences.length} of ${stats.compared} answers:\n${differences.slice(0, 8).join('\n')}`);
  // The worlds must have something to disagree about, or the agreement says nothing.
  assert.ok(stats.standing > 0 && stats.onBoard > stats.standing && stats.introduced > 0, JSON.stringify(stats));
  return stats;
}

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  try {
    const stats = await readersAgree(owner, api, { ...(process.env['WORLDS'] ? { worlds: Number(process.env['WORLDS']) } : {}), ...(process.env['FROM'] ? { from: Number(process.env['FROM']) } : {}) });
    console.log(`  ok  the two readers of klassens lunchrast agree: ${JSON.stringify(stats)}`);
  } finally {
    await owner.end();
    await api.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
