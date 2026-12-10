/**
 * Fråga motorn och Lägg det som går: domen med och utan en skrivbatch (E7a, `judgeLaid` med `beginBatch`), på slumpade skolor i Postgres.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5476/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5476/schemapro' \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test PROBE_WORLDS=60 PROBE_FIRST=1 \
 *   node_modules/.bin/ts-node --transpile-only scripts/test/probe-judgelaid-orakel.ts
 *
 * Batchen (src/calendar/write-batch.ts) låter domen läsa det ingen bricka kan ändra en gång (veckodagens ramtider, måltider, årskursregler och spärrar, andra skolors lån, årets gradnumrering) i stället för en
 * gång för varje bricka. Det är bara bra om svaret är detsamma. Här frågas samma fråga två gånger i varsin transaktion på samma skola: med batchen (`judgeLaid`, som börjar och slutar den) och utan (`judgeLaidIn`,
 * som är vägen som den var, byte för byte: `batchOf(tx)` är null). Svaren jämförs bricka för bricka, i ordning, med skälen: `placed` (var och hur) och `refused` (vilka skäl och med vilka parametrar).
 * Facit är alltså domen som den läste förut; batchen är det som prövas, och det är den enda skillnaden mellan de två vägarna.
 *
 * Skolorna är byggda så att varje slags nekande som batchen läser förekommer: ramtiden (FRAME, ibland bara en veckodag), klassens rast och en måltid skolan lagt (LUNCH), en årskursregel (GRADE_RULE), en spärr
 * (AVAILABILITY: lärare, sal, klass), en annan skolas lån av en sal (OTHER_SCHOOL) och krockar; flera brickor hamnar på samma veckodag; en del lektioner och poster har datum eller udda och jämna veckor; och en del
 * brickor står redan där ett förslag lade dem (`standing`). Provet skriver hur ofta varje skäl förekom och faller om något saknas.
 *
 * Lägg det som går (`propose`) har samma batch och jämförs på samma skolor: förslaget utan (`proposeIn`) och med (`propose`).
 * Varje veckodag frågas dessutom på fasta platser (1d, kring 13:00 där fredagens ramtid slutar), så att en nyckel utan veckodag inte beror på vilka brickor slumpen tog: facket listar posterna efter id, som slumpas, och en batch som läste fredag som torsdag släpptes igenom av 12 världar i 5 körningar av 12.
 *
 * Två steg till, för det en batch inte får göra: (1) EFTER frågan, i samma transaktion, ändras en ramtid och domen frågas igen: den ska se ändringen (en batch som inte avslutades gör det inte), och (2) EFTER en
 * ändring som en annan transaktion gjort ska en ny fråga se den (en batch som lever längre än transaktionen gör det inte). Båda jämförs med en transaktion som får ändringen före frågan.
 *
 * Mutanter (handgjorda, se e7a-status.md): en batch som inte avslutas, en nyckel utan veckodag och en batch som lever över transaktionen fälls alla av det här.
 */
import { strict as assert } from 'node:assert';
import 'reflect-metadata';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { withoutTheBookingRule } from './booking-rule';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-judgelaid-orakel';
const WORLDS = Number(process.env['PROBE_WORLDS'] ?? 40);
const FIRST = Number(process.env['PROBE_FIRST'] ?? 1);
const ROLLBACK = 'probe: roll back';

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
const WINDOWS: ReadonlyArray<readonly [string, string]> = [['2026-09-07', '2026-10-30'], ['2026-11-02', '2027-01-15'], ['2027-01-18', '2027-03-26'], ['2026-08-24', '2027-06-04']];

interface Spec {
  world: World;
  posts: Array<{ klass: string; subject: string; teacher: string; minutes: number; perWeek: number; recurrence: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS'; startDate: string | null; endDate: string | null }>;
  parked: string[];
  lunch: { start: string; end: string; minutes: number } | null;
  fridayFrame: boolean;
  /** Where the school has something that refuses a brick (a loan, a meal, a closure): the places the question is asked about are drawn from these as often as at random, so that every kind of refusal is asked of. */
  facts: Array<{ day: number; start: number; end: number; room: string | null }>;
}

function generate(number: number, next: () => number): Spec {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const classes = [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }, { key: '8A', grade: 8 }];
  const teachers = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'];
  const rooms = ['R1', 'R2', 'R3', 'R4', 'R5'];
  const subjects = ['Ma', 'Sv', 'En', 'Bi'];
  const posts: Spec['posts'] = [];
  const lessons: World['lessons'] = [];
  const parked: string[] = [];
  for (const klass of classes) {
    for (const subject of subjects.slice(0, 3 + Math.floor(next() * 2))) {
      const minutes = pick([40, 50, 60]);
      const perWeek = 2 + Math.floor(next() * 3);
      const dated = next() < 0.2 ? pick(WINDOWS) : null;
      const recurrence = next() < 0.12 ? pick(['ODD_WEEKS', 'EVEN_WEEKS'] as const) : ('ALL_WEEKS' as const);
      const teacher = pick(teachers);
      posts.push({ klass: klass.key, subject, teacher, minutes, perWeek, recurrence, startDate: dated?.[0] ?? null, endDate: dated?.[1] ?? null });
      // Some of the post's lessons stand, some are missing (bricks of no lesson), and some are on the tray (parked lessons: bricks with a lesson).
      const standing = Math.floor(next() * (perWeek + 1));
      for (let n = 0; n < standing; n += 1) {
        const own = next() < 0.25 ? pick(WINDOWS) : null;
        const key = `${klass.key}-${subject}-${n}`;
        lessons.push({
          key,
          class: klass.key,
          subject,
          teacher,
          ...(next() < 0.5 ? { room: pick(rooms) } : {}),
          day: 1 + Math.floor(next() * 5),
          start: clock(480 + 30 * Math.floor(next() * 12)),
          minutes,
          ...(next() < 0.1 ? { recurrence: pick(['ODD_WEEKS', 'EVEN_WEEKS'] as const) } : {}),
          ...(own ? { startDate: own[0], endDate: own[1] } : {}),
        });
        if (next() < 0.45) parked.push(key);
      }
    }
  }
  const unavailable: World['unavailable'] = [];
  const closed = (): [string, string] => {
    const start = 480 + 30 * Math.floor(next() * 12);
    return [clock(start), clock(start + 30 * (1 + Math.floor(next() * 3)))];
  };
  for (let n = 0; n < 2 + Math.floor(next() * 3); n += 1) unavailable.push({ kind: 'teacher', key: pick(teachers), day: 1 + Math.floor(next() * 5), start: closed()[0], end: closed()[1] });
  for (let n = 0; n < 1 + Math.floor(next() * 2); n += 1) unavailable.push({ kind: 'room', key: pick(rooms), day: 1 + Math.floor(next() * 5), start: closed()[0], end: closed()[1] });
  for (let n = 0; n < Math.floor(next() * 3); n += 1) unavailable.push({ kind: 'class', key: pick(classes).key, day: 1 + Math.floor(next() * 5), start: closed()[0], end: closed()[1] });
  for (let n = 0; n < Math.floor(next() * 3); n += 1) unavailable.push({ kind: 'grade', grades: pick([[7, 7], [8, 8], [7, 9]] as const) as [number, number], day: 1 + Math.floor(next() * 5), start: closed()[0], end: closed()[1] });
  const meals: World['meals'] = [];
  for (const klass of classes) {
    if (next() >= 0.5) continue;
    const start = 660 + 30 * Math.floor(next() * 3);
    meals.push({ class: klass.key, day: 1 + Math.floor(next() * 5), start: clock(start), end: clock(start + 30), ...(next() < 0.3 ? { startDate: '2026-09-07', endDate: '2026-12-20' } : {}) });
  }
  const loans: NonNullable<World['loans']> = [];
  for (let n = 0; n < Math.floor(next() * 3); n += 1) {
    const [start, end] = closed();
    const room = pick(rooms);
    // One loan to a room: two of the same hour are refused by the database.
    if (!loans.some((loan) => loan.room === room)) loans.push({ room, day: 1 + Math.floor(next() * 5), start, end });
  }
  const toMinutes = (text: string): number => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
  const facts: Spec['facts'] = [
    ...loans.map((loan) => ({ day: loan.day, start: toMinutes(loan.start), end: toMinutes(loan.end), room: loan.room })),
    ...meals.map((meal) => ({ day: meal.day, start: toMinutes(meal.start), end: toMinutes(meal.end), room: null })),
    ...unavailable.map((rule) => ({ day: rule.day, start: toMinutes(rule.start), end: toMinutes(rule.end), room: rule.kind === 'room' ? rule.key ?? null : null })),
  ];
  const world: World = {
    classes,
    teachers,
    rooms,
    subjects,
    lessons,
    unavailable,
    frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
    meals,
    ...(loans.length > 0 ? { loans } : {}),
  };
  return { world, posts, parked, lunch: next() < 0.8 ? { start: '11:00', end: '13:00', minutes: pick([30, 40]) } : null, fridayFrame: next() < 0.5, facts };
}

interface Answer {
  placed: Array<{ key: string; day: number; start: number; end: number; room: string | null }>;
  refused: Array<{ key: string; refusals: Array<{ reason: string; params: unknown }> }>;
}

async function main(): Promise<void> {
  if (!process.env['PROBE_OWNER_URL']) throw new Error('PROBE_OWNER_URL names the owner connection of the throwaway database');
  process.env['AI_ENGINE_URL'] ??= 'http://127.0.0.1:1';
  process.env['AI_ENGINE_API_KEY'] ??= 'test-key-not-used-by-this-probe';
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const reasons = new Map<string, number>();
  const kinds = new Map<string, number>();
  let asked = 0;
  let bricksAsked = 0;
  let sentWith = 0;
  let sentWithout = 0;
  let proposals = 0;
  let proposedBricks = 0;
  let proposeWith = 0;
  let proposeWithout = 0;
  let proposalsMoved = 0;
  const failures: string[] = [];
  try {
    await owner.query('DELETE FROM "Schools" WHERE slug LIKE $1', [`${SLUG}%`]);
    process.env['NODE_ENV'] ??= 'test';
    process.env['JWT_SECRET'] ??= 'probe-secret-not-used-by-anything-here';
    process.env['JWT_ISSUER'] ??= 'https://probe.invalid/auth/v1';
    const { EnvironmentVariables } = await import('../../src/config/env.validation');
    for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) process.env[name] = 'off';
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../../src/app.module');
    const { BoardFillService, keyOf } = await import('../../src/board-fill/board-fill.service');
    const { BoardTrayService } = await import('../../src/board-tray/board-tray.service');
    const { PrismaService } = await import('../../src/database/prisma.service');
    const { readSwapData } = await import('../../src/swaps/swap-snapshot');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      const fill = app.get(BoardFillService, { strict: false });
      const tray = app.get(BoardTrayService, { strict: false });
      const api = app.get(PrismaService, { strict: false });
      // The way it was: no batch begun (batchOf(tx) is null). judgeLaid is that, between a begin and an end of the batch.
      const withoutBatch = fill as unknown as { judgeLaidIn: (...args: unknown[]) => Promise<{ placed: Array<{ key?: string }>; refused: Array<{ brick: unknown; refusals: Array<{ reason: string; params: unknown }> }> }>; proposeIn: (...args: unknown[]) => Promise<unknown> };
      const proto = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const realQuery = proto.query;
      const counting = async <T>(body: () => Promise<T>): Promise<{ result: T; sent: number }> => {
        let sent = 0;
        proto.query = function (this: Client, ...args: unknown[]) {
          sent += 1;
          return realQuery.apply(this, args);
        };
        try {
          return { result: await body(), sent };
        } finally {
          proto.query = realQuery;
        }
      };

      for (let index = 0; index < WORLDS; index += 1) {
        const number = FIRST + index;
        const next = random(number * 7919 + 13);
        const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
        const spec = generate(number, next);
        const planted = await plant(owner, SLUG, spec.world);
        try {
          const admin = planted.caller as AuthenticatedUser;
          for (const post of spec.posts) {
            await owner.query(
              `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "startDate", "endDate", "updatedAt")
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8::"LessonRecurrence", $9::date, $10::date, now())`,
              [planted.school, planted.year, planted.subjectId.get(post.subject), planted.classId.get(post.klass), planted.teacherId.get(post.teacher), post.perWeek, post.minutes, post.recurrence, post.startDate, post.endDate],
            );
          }
          if (spec.parked.length > 0) await owner.query('UPDATE "MasterLessons" SET "isParked" = true WHERE id = ANY($1::uuid[])', [spec.parked.map((key) => planted.lessonId.get(key)!)]);
          if (spec.lunch) {
            await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, $2, $3, $4, now())`, [planted.school, spec.lunch.start, spec.lunch.end, spec.lunch.minutes]);
          }
          // A frame of one weekday of its own (the batch keeps a weekday's facts by weekday): Friday ends at 13:00 for the year 7s.
          if (spec.fridayFrame) await owner.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 7, 7, 5, '08:00', '13:00', now())`, [planted.school]);

          const trayNow = await tray.trayOfYear(planted.year, undefined, admin);
          const placeable = trayNow.bricks.filter((brick: { cannotPlace: unknown }) => brick.cannotPlace === null);
          if (placeable.length < 3) continue;
          const chosen = [...placeable].sort(() => next() - 0.5).slice(0, 4 + Math.floor(next() * 11));
          const heldCount = chosen.length > 4 && next() < 0.3 ? 2 : 0;
          const days = [1 + Math.floor(next() * 5), 1 + Math.floor(next() * 5), 1 + Math.floor(next() * 5)];
          const place = (brick: { minutes: number }) => {
            // Half the places are drawn at a fact the school has (a loan, a meal, a closure): the place starts a little before or at it, and takes its room when the fact is a room's.
            const fact = spec.facts.length > 0 && next() < 0.5 ? pick(spec.facts) : null;
            const start = fact ? Math.max(450, fact.start - 5 * Math.floor(next() * 4)) : 450 + 5 * Math.floor(next() * 120);
            const room = fact?.room ? planted.roomId.get(fact.room) ?? null : next() < 0.8 ? planted.roomId.get(pick(spec.world.rooms)) ?? null : null;
            return { dayOfWeek: fact ? fact.day : pick(days), startMinutes: start, endMinutes: start + brick.minutes, roomId: room };
          };
          const held = chosen.slice(0, heldCount).map((brick: { minutes: number } & Parameters<typeof keyOf>[0]) => ({ key: keyOf(brick), ...place(brick) }));
          const laid = chosen.slice(heldCount).map((brick: { minutes: number } & Parameters<typeof keyOf>[0]) => ({ key: keyOf(brick), ...place(brick) }));
          const bricks = chosen;

          const normalise = (result: Awaited<ReturnType<typeof withoutBatch.judgeLaidIn>>): Answer => ({
            // `entry.key` is the brick's key (a placed view carries no `nth`: the key built from it here said "undefined" for every brick, and told two bricks of one post and length apart by their places alone).
            placed: result.placed.map((entry: any) => ({ key: entry.key, day: entry.dayOfWeek, start: entry.startMinutes, end: entry.endMinutes, room: entry.roomId, noRoom: entry.noRoom, freeStarts: entry.freeStarts, rank: entry.rank })),
            refused: result.refused.map((entry: any) => ({ key: keyOf(entry.brick), refusals: entry.refusals.map((refusal: { reason: string; params: unknown }) => ({ reason: refusal.reason, params: refusal.params })) })),
          });
          const ask = async (batched: boolean, before?: (tx: unknown) => Promise<void>, laidNow: typeof laid = laid): Promise<{ answer: Answer; sent: number }> => {
            let out!: { answer: Answer; sent: number };
            await api
              .withRls(admin, async (tx) => {
                if (before) await before(tx);
                const data = await readSwapData(tx, admin, planted.year);
                const counted = await counting(() => (batched ? fill.judgeLaid(tx, data, bricks, laidNow, held) : withoutBatch.judgeLaidIn(tx, data, bricks, laidNow, held)));
                out = { answer: normalise(counted.result as never), sent: counted.sent };
                throw new Error(ROLLBACK);
              })
              .catch((error: unknown) => {
                if (!(error instanceof Error) || error.message !== ROLLBACK) throw error;
              });
            return out;
          };

          // 1. The question, with and without the batch, on the school as it stands.
          const without = await ask(false);
          const withBatch = await ask(true);
          asked += 1;
          bricksAsked += laid.length;
          sentWithout += without.sent;
          sentWith += withBatch.sent;
          for (const entry of without.answer.refused) for (const refusal of entry.refusals) reasons.set(refusal.reason, (reasons.get(refusal.reason) ?? 0) + 1);
          for (const entry of without.answer.refused) for (const refusal of entry.refusals) {
            const params = refusal.params as { resource?: string; noBreak?: number; onMeal?: number };
            const kind = refusal.reason === 'AVAILABILITY' ? `AVAILABILITY:${params.resource ?? '?'}` : refusal.reason === 'LUNCH' ? `LUNCH:${params.noBreak === 1 ? 'break' : 'meal'}` : refusal.reason;
            kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
          }
          if (JSON.stringify(withBatch.answer) !== JSON.stringify(without.answer)) {
            failures.push(`world ${number}: the answer with a batch is not the answer without\n  without ${JSON.stringify(without.answer)}\n  with    ${JSON.stringify(withBatch.answer)}`);
            continue;
          }

          // 1b. Lägg det som går (propose) on the same school: the proposal with the batch it begins and the one without (proposeIn, the way it was). The same places, in the same order, with the same ranks and costs, the same
          // bricks left and why, the same lessons moved and the same classes without a break; the time it took is not compared.
          const refs = chosen.slice(0, 1 + Math.floor(next() * chosen.length)).map((brick: { postId: string; teacherId: string | null; minutes: number; nth: number }) => ({ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth }));
          const dto = { academicYearId: planted.year, scope: 'BRICKS' as const, bricks: refs, ...(next() < 0.4 ? { mayMove: { max: 1 + Math.floor(next() * 3) } } : {}) };
          const proposalText = (proposal: any): string => JSON.stringify({ asked: proposal.asked, placed: proposal.placed, left: proposal.left, moved: proposal.moved, truncated: proposal.truncated, classesWithoutBreak: proposal.classesWithoutBreak, basis: proposal.basis });
          let proposedWithout = '';
          const countedWithout = await counting(() => api.withRls(admin, async (tx) => void (proposedWithout = proposalText(await withoutBatch.proposeIn(tx, dto, admin))), { timeoutMs: 120_000 }));
          const countedWith = await counting(() => fill.propose(dto as never, admin));
          proposals += 1;
          proposedBricks += refs.length;
          proposeWithout += countedWithout.sent;
          proposeWith += countedWith.sent;
          const proposedWith = proposalText(countedWith.result);
          if (dto.mayMove && (countedWith.result as { moved: unknown[] }).moved.length > 0) proposalsMoved += 1;
          if (proposedWith !== proposedWithout) failures.push(`world ${number}: the proposal with a batch is not the proposal without\n  without ${proposedWithout}\n  with    ${proposedWith}`);

          // 1c. A proposal that has to move ("får flytta"): the teacher of one brick is closed but for one lesson's time on one day, and a lesson of the brick's class that Generera laid stands there, so the brick is laid
          // by moving it (or left). The moves are judged with the batch as the lays are.
          {
            const target = placeable[Math.floor(next() * placeable.length)]!;
            const day = 1 + Math.floor(next() * 5);
            const length = target.minutes;
            for (let weekday = 1; weekday <= 5; weekday += 1) {
              const spans: Array<[string, string]> = weekday === day ? [['06:00', '09:00'], [clock(540 + length), '20:00']] : [['06:00', '20:00']];
              for (const [from, to] of spans) {
                await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'TEACHER', $2, $3, $4, $5, 'UNAVAILABLE', now())`, [planted.school, target.teacherId, weekday, from, to]);
              }
            }
            const otherTeacher = [...planted.teacherId.values()].find((id) => id !== target.teacherId)!;
            const otherSubject = [...planted.subjectId.values()].find((id) => id !== target.subjectId)!;
            // The lesson stands where the world's own lessons may stand twice (a random teacher, at 09:00), so it is planted with the rule of D1 off: the proposal is what is asked, not the write.
            await withoutTheBookingRule((statement) => owner.query(statement), () =>
              owner.query(
                `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
                 VALUES ($1, $2, $3, $4, $5, $6, '09:00', $7, false, true, now())`,
                [planted.school, planted.year, otherSubject, target.studentGroupId, otherTeacher, day, clock(540 + length)],
              ),
            );
            const moveDto = { academicYearId: planted.year, scope: 'BRICKS' as const, bricks: [{ postId: target.postId, teacherId: target.teacherId, minutes: target.minutes, nth: target.nth }], mayMove: { max: 2 } };
            let movedWithout = '';
            const stillThere = (await tray.trayOfYear(planted.year, undefined, admin)).bricks.some((brick: Parameters<typeof keyOf>[0]) => keyOf(brick) === keyOf(target));
            if (stillThere) {
              const c0 = await counting(() => api.withRls(admin, async (tx) => void (movedWithout = proposalText(await withoutBatch.proposeIn(tx, moveDto, admin))), { timeoutMs: 120_000 }));
              const c1 = await counting(() => fill.propose(moveDto as never, admin));
              proposals += 1;
              proposedBricks += 1;
              proposeWithout += c0.sent;
              proposeWith += c1.sent;
              if ((c1.result as { moved: unknown[] }).moved.length > 0) proposalsMoved += 1;
              if (proposalText(c1.result) !== movedWithout) failures.push(`world ${number}: the proposal that moves is not the same with a batch\n  without ${movedWithout}\n  with    ${proposalText(c1.result)}`);
            }
          }

          // 1d. Every weekday, at places that do not depend on chance. The batch keeps a weekday's facts by weekday (Friday's own frame for the year 7s, a meal on a Wednesday, a closure on a Monday), and the places drawn
          // above reach a given weekday and a given fact in some worlds and only some runs: the tray lists the posts by their ids, which are random, so one seed picks other bricks in another run, and a batch that read
          // Friday as Thursday was let through in a run in two. Here the same bricks (at most six) are asked on each of the five weekdays at a time that straddles 13:00, where Friday's frame ends.
          for (let weekday = 1; weekday <= 5; weekday += 1) {
            const swept = laid.slice(0, 6).map((place: { key: string }, at: number) => {
              const brick = bricks.find((candidate: Parameters<typeof keyOf>[0]) => keyOf(candidate) === place.key)! as unknown as { minutes: number };
              const start = 780 - Math.floor(brick.minutes / 2) + 5 * (at % 3);
              return { key: place.key, dayOfWeek: weekday, startMinutes: start, endMinutes: start + brick.minutes, roomId: null };
            });
            const sweptWithout = await ask(false, undefined, swept);
            const sweptWith = await ask(true, undefined, swept);
            if (JSON.stringify(sweptWith.answer) !== JSON.stringify(sweptWithout.answer)) {
              failures.push(`world ${number}: on weekday ${weekday} at fixed places the answer with a batch is not the answer without\n  without ${JSON.stringify(sweptWithout.answer)}\n  with    ${JSON.stringify(sweptWith.answer)}`);
            }
          }

          // 2. A change in the same transaction after the question is seen by the next one (a batch that was not ended is not): the frame of the year 7s is closed at 09:00 and the question is asked again.
          const closeFrames = async (tx: unknown): Promise<void> => {
            await (tx as { frameTime: { updateMany: (args: unknown) => Promise<unknown> } }).frameTime.updateMany({ where: { schoolId: planted.school }, data: { endTime: new Date(Date.UTC(1970, 0, 1, 9, 0)) } });
          };
          const expectedAfter = await ask(false, closeFrames);
          let laterInTheSame!: Answer;
          await api
            .withRls(admin, async (tx) => {
              const data = await readSwapData(tx, admin, planted.year);
              await fill.judgeLaid(tx, data, bricks, laid, held);
              await closeFrames(tx);
              const data2 = await readSwapData(tx, admin, planted.year);
              laterInTheSame = normalise((await withoutBatch.judgeLaidIn(tx, data2, bricks, laid, held)) as never);
              throw new Error(ROLLBACK);
            })
            .catch((error: unknown) => {
              if (!(error instanceof Error) || error.message !== ROLLBACK) throw error;
            });
          if (JSON.stringify(laterInTheSame) !== JSON.stringify(expectedAfter.answer)) failures.push(`world ${number}: after a change in the same transaction the question does not see it\n  fresh ${JSON.stringify(expectedAfter.answer)}\n  later ${JSON.stringify(laterInTheSame)}`);

          // 3. A change another transaction commits after a question is seen by the next question (a batch that outlives the transaction is not): the frames are closed for real, and the question is asked again with the batch.
          await owner.query(`UPDATE "FrameTimes" SET "endTime" = '09:00' WHERE "schoolId" = $1`, [planted.school]);
          const afterCommit = await ask(true);
          const afterCommitFacit = await ask(false);
          if (JSON.stringify(afterCommit.answer) !== JSON.stringify(afterCommitFacit.answer)) failures.push(`world ${number}: after a committed change a new question with a batch does not see it\n  fresh ${JSON.stringify(afterCommitFacit.answer)}\n  batch ${JSON.stringify(afterCommit.answer)}`);
        } finally {
          await owner.query('DELETE FROM "Schools" WHERE slug = $1', [SLUG]).catch((error: unknown) => console.error('sweep:', error));
          await owner.query('DELETE FROM "Schools" WHERE slug = $1', [`${SLUG}-andra`]).catch(() => undefined);
        }
      }
    } finally {
      await app.close();
    }
  } finally {
    await owner.query('DELETE FROM "Schools" WHERE slug LIKE $1', [`${SLUG}%`]).catch((error: unknown) => console.error('sweep:', error));
    await owner.end();
  }
  const table = Object.fromEntries([...kinds].sort());
  console.log(JSON.stringify({ summary: true, worlds: WORLDS, asked, bricks: bricksAsked, statementsWithout: sentWithout, statementsWith: sentWith, reasons: Object.fromEntries([...reasons].sort()), kinds: table, proposals, proposedBricks, proposalsThatMoved: proposalsMoved, proposeStatementsWithout: proposeWithout, proposeStatementsWith: proposeWith, disagree: failures.length }));
  for (const failure of failures.slice(0, 10)) console.error(failure.slice(0, 2400));
  assert.equal(failures.length, 0, `${failures.length} worlds where the batch changes the answer`);
  // A probe that never refuses a kind proves nothing of it (asked of a run of some size: a few worlds need not hit them all).
  if (WORLDS >= 100) for (const wanted of ['FRAME', 'GRADE_RULE', 'OTHER_SCHOOL', 'AVAILABILITY:TEACHER', 'AVAILABILITY:ROOM', 'LUNCH:break', 'LUNCH:meal']) assert.ok((kinds.get(wanted) ?? 0) >= 3, `the worlds refuse ${wanted} only ${kinds.get(wanted) ?? 0} times`);
  assert.ok(sentWith < sentWithout, `the batch saves nothing: ${sentWith} against ${sentWithout}`);
  assert.ok(proposeWith < proposeWithout, `the batch saves nothing on a proposal: ${proposeWith} against ${proposeWithout}`);
  assert.ok(proposalsMoved >= 3, `only ${proposalsMoved} proposals moved a lesson: the moves are not held`);
  console.log('judgelaid-orakel probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
