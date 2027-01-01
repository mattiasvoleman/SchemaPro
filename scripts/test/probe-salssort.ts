/**
 * E18c mot en riktig databas (granskning av #771, g771): varningen när en hand ger en lektion en sal som generatorn inte skulle välja, på en handändring (PATCH) och en skapad lektion (POST),
 * som API-rollen under RLS, genom de riktiga tjänsterna. Provet bygger sin egen skola (slug `probe-salssort`) och river den.
 *
 *   (rk-a)  en ändring som ger Idrott en sal av annan sort: sparas, med varningen ROOM_KIND_MISMATCH och dess tre params (post, sal, sort);
 *   (rk-b)  tillbaka till rätt sort, och en ändring av klockan med salen kvar: ingen varning;
 *   (rk-c)  en skapad lektion i fel sort varnar, ett ämne utan krav gör det inte, en sal utan sort varnar när ämnet kräver en;
 *   (rk-e)  för få platser: en sal med tre platser för en klass om fyra varnar ROOM_TOO_SMALL med platserna och antalet;
 *   (rk-f)  fel årskurser: en sal för åk 8–9 för 7A varnar ROOM_YEARS_NOT_ALLOWED med båda spannen;
 *   (rk-g)  skolans LOCK-regel för ämnet: en sal som regeln inte nämner varnar ROOM_LOCKED_BY_RULE, den som regeln nämner gör det inte;
 *   (rk-h)  en lektion som en läggning släppt igenom (`layRoomRefusal` sa nej till inget) frågas inte en gång till av varningen;
 *   (rk-i)  Flera på en gång: urvalets lektioner byter sal i EN transaktion, varningen kommer per lektion, och sakerna salen, ämnet, årets grupper, klassernas elever och reglerna läses en gång;
 *   (rk-d)  satserna, mätta som A/B mot en stubb: vad varningen kostar för en ändring som ger en sal, för ett ämne med och utan krav, för en sal som varnar, och för en som tas bort.
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MassEditService } from '../../src/calendar/mass-edit.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-salssort';
const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }],
  teachers: ['T1'],
  rooms: ['Sal 12', 'Hallen', 'Utan sort', 'Liten', 'Åk 8-9', 'Regel'],
  subjects: ['Idrott', 'Matematik', 'Svenska'],
  pupils: [1, 2, 3, 4].map((n) => ({ key: `7A:${n}`, class: '7A' })),
  lessons: [
    { key: 'A', class: '7A', subject: 'Idrott', teacher: 'T1', room: 'Hallen', day: 1, start: '09:00', minutes: 60 },
    { key: 'B', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'Sal 12', day: 2, start: '09:00', minutes: 60 },
    { key: 'C', class: '7A', subject: 'Svenska', teacher: 'T1', room: 'Sal 12', day: 3, start: '09:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '16:00' }],
  meals: [],
};

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined };
  const masters = new MasterLessonsService(api, realtime as never, notifications as never);
  const mass = new MassEditService(api, masters, new ScheduleVersionsService(api, notifications as never), new LessonSplitService(api, realtime as never, masters));
  let failures = 0;
  const check = async (label: string, body: () => Promise<void>) => {
    try {
      await body();
      console.log(`  ok  ${label}`);
    } catch (error) {
      failures += 1;
      console.log(`  FAIL ${label}: ${(error as Error).message}`);
    }
  };
  // Satserna som API-rollen sänder.
  let statements = 0;
  const proto = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const real = proto.query;
  proto.query = function (this: { user?: string }, ...args: unknown[]) {
    if (this.user === 'app_authenticated') statements += 1;
    return real.apply(this, args);
  };
  const counted = async <T>(work: () => Promise<T>): Promise<{ value: T; n: number }> => {
    statements = 0;
    const value = await work();
    return { value, n: statements };
  };
  try {
    const a = await plant(owner, SLUG, WORLD);
    const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
    const klass = (await q<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, 'Klassrum', now()) RETURNING id`, [a.school]))[0]!.id;
    const gym = (await q<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, 'Gymnastiksal', now()) RETURNING id`, [a.school]))[0]!.id;
    const room = (name: string) => a.roomId.get(name)!;
    const [sal, hallen, utan, liten, aarsRum, regel] = ['Sal 12', 'Hallen', 'Utan sort', 'Liten', 'Åk 8-9', 'Regel'].map(room) as [string, string, string, string, string, string];
    // The rooms: a classroom for 30, a gymnasium for 40, one with no kind, a small one (three seats for four pupils), one for years 8 to 9, and one the school's rule leaves out.
    for (const [id, type, seats, min, max] of [[sal, klass, 30, null, null], [hallen, gym, 40, null, null], [liten, klass, 3, null, null], [aarsRum, klass, 30, 8, 9], [regel, klass, 30, null, null]] as const) {
      await q(`UPDATE "Rooms" SET "roomTypeId" = $2, capacity = $3, "minGradeLevel" = $4, "maxGradeLevel" = $5 WHERE id = $1`, [id, type, seats, min, max]);
    }
    await q(`UPDATE "Rooms" SET capacity = 30 WHERE id = $1`, [utan]);
    const idrott = a.subjectId.get('Idrott')!;
    const mat = a.subjectId.get('Matematik')!;
    const svenska = a.subjectId.get('Svenska')!;
    await q(`UPDATE "Subjects" SET "requiredRoomTypeId" = $2 WHERE id = $1`, [idrott, gym]);
    // The school's LOCK rule: Svenska is in Sal 12 and nowhere else.
    const rule = (await q<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, weight, "updatedAt") VALUES ($1, $2, 'LOCK', 5, now()) RETURNING id`, [a.school, svenska]))[0]!.id;
    await q(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [a.school, rule, sal]);
    const c7a = a.classId.get('7A')!;
    const t1 = a.teacherId.get('T1')!;
    const [lessonA, lessonB, lessonC] = ['A', 'B', 'C'].map((key) => a.lessonId.get(key)!) as [string, string, string];
    const told = (r: { warnings?: Array<{ code: string; params?: unknown }> }) => (r.warnings ?? []).filter((w) => /^ROOM_(KIND|TOO|YEARS|LOCKED)/.test(w.code));
    const roomOf = async (id: string) => (await q<{ roomId: string | null }>(`SELECT "roomId" FROM "MasterLessons" WHERE id = $1`, [id]))[0]!.roomId;

    await check('(rk-a) Idrott moved to a classroom is saved and warned, naming post, room, kind', async () => {
      const saved = await masters.update(lessonA, { roomId: sal } as never, a.caller);
      assert.equal(await roomOf(lessonA), sal);
      assert.deepEqual(told(saved), [{ code: 'ROOM_KIND_MISMATCH', params: { requirement: 'Idrott för 7A', room: 'Sal 12', kind: 'Gymnastiksal' } }]);
    });
    await check('(rk-b) back to the right kind, and an edit of the clock with the wrong room kept: no warning', async () => {
      assert.deepEqual(told(await masters.update(lessonA, { roomId: hallen } as never, a.caller)), []);
      await masters.update(lessonA, { roomId: sal } as never, a.caller);
      assert.deepEqual(told(await masters.update(lessonA, { startTime: '10:00', endTime: '11:00' } as never, a.caller)), []);
      assert.deepEqual(told(await masters.update(lessonA, { roomId: sal } as never, a.caller)), [], 'the same room again is no edit of the room');
      await masters.update(lessonA, { roomId: hallen, startTime: '09:00', endTime: '10:00' } as never, a.caller);
    });
    await check('(rk-c) a created lesson: wrong kind warns, a subject without demand and a room of the kind do not, a room without a kind warns', async () => {
      const dto = (over: Record<string, unknown>) => ({ academicYearId: a.year, subjectId: idrott, studentGroupId: c7a, teacherId: t1, dayOfWeek: 4, startTime: '09:00', endTime: '10:00', ...over });
      assert.equal(told(await masters.create(dto({ roomId: sal }) as never, a.caller)).length, 1);
      assert.equal(told(await masters.create(dto({ dayOfWeek: 5, roomId: hallen }) as never, a.caller)).length, 0);
      assert.equal(told(await masters.create(dto({ subjectId: mat, dayOfWeek: 5, startTime: '11:00', endTime: '12:00', roomId: sal }) as never, a.caller)).length, 0);
      assert.equal(told(await masters.create(dto({ dayOfWeek: 4, startTime: '11:00', endTime: '12:00', roomId: utan }) as never, a.caller)).length, 1);
      assert.equal(told(await masters.create(dto({ dayOfWeek: 2, startTime: '13:00', endTime: '14:00' }) as never, a.caller)).length, 0);
    });
    await check('(rk-e) too few seats: a room of three for a class of four warns, with the seats and the headcount', async () => {
      const saved = await masters.update(lessonB, { roomId: liten } as never, a.caller);
      assert.deepEqual(told(saved), [{ code: 'ROOM_TOO_SMALL', params: { requirement: 'Matematik för 7A', room: 'Liten', seats: 3, size: 4 } }]);
      assert.equal(await roomOf(lessonB), liten, 'saved all the same');
    });
    await check('(rk-f) other years: a room for years 8 to 9 for 7A warns, with both spans', async () => {
      const saved = await masters.update(lessonB, { roomId: aarsRum } as never, a.caller);
      assert.deepEqual(told(saved), [{ code: 'ROOM_YEARS_NOT_ALLOWED', params: { requirement: 'Matematik för 7A', room: 'Åk 8-9', roomYears: '8–9', lessonYears: '7' } }]);
      assert.equal(told(await masters.update(lessonB, { roomId: sal } as never, a.caller)).length, 0);
    });
    await check('(rk-g) the school’s LOCK rule for the subject: a room it does not name warns, the room it names does not', async () => {
      const saved = await masters.update(lessonC, { roomId: regel } as never, a.caller);
      assert.deepEqual(told(saved), [{ code: 'ROOM_LOCKED_BY_RULE', params: { requirement: 'Svenska för 7A', room: 'Regel' } }]);
      assert.equal(told(await masters.update(lessonC, { roomId: sal } as never, a.caller)).length, 0);
    });
    await check('(rk-h) a room a lay has let through is not asked again by the warning: the same write costs the same with the warning and without it (g771 L7)', async () => {
      const { layRoomRefusal } = await import('../../src/board-tray/lay-room');
      const proto2 = MasterLessonsService.prototype as unknown as { roomWarnings: (...args: unknown[]) => Promise<unknown[]> };
      const realWarn = proto2.roomWarnings;
      const brick = { academicYearId: a.year, studentGroupId: c7a, subjectId: mat, roomId: sal, extraGroupIds: [] as string[], studentIds: [] as string[] };
      const layThenWrite = async () => {
        await q(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [lessonB, utan]);
        return counted(() =>
          api.withRls(a.caller, async (tx) => {
            assert.equal(await layRoomRefusal(tx as never, a.caller, brick), null, 'Sal 12 is a room the generator would choose for Matematik');
            return masters.updateIn(tx as never, lessonB, { roomId: sal } as never, a.caller, []);
          }),
        );
      };
      proto2.roomWarnings = (async () => []) as never;
      const without = await layThenWrite();
      proto2.roomWarnings = realWarn;
      const withWarning = await layThenWrite();
      console.log(`      a lay and then its write: ${without.n} statements without the warning, ${withWarning.n} with it`);
      assert.equal(withWarning.n, without.n, 'the warning asks nothing of a room the lay has just let through');
    });
    await check('(rk-i) Flera på en gång: the lessons change room in ONE transaction, each is told, and what the room asks is read once for them all', async () => {
      // B (Matematik) and C (Svenska) go to Liten, which is too small for both: one warning each.
      const put = async () => {
        await q(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [lessonB, sal]);
        await q(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [lessonC, sal]);
      };
      const body = { items: [{ lessonId: lessonB, patch: { roomId: liten } }, { lessonId: lessonC, patch: { roomId: liten } }] };
      await put();
      const result = (await mass.edit(body as never, a.caller)) as unknown as { lessons: Array<{ warnings?: Array<{ code: string }> }> };
      const codes = result.lessons.flatMap((lesson) => (lesson.warnings ?? []).map((w) => w.code));
      assert.deepEqual(codes.sort(), ['ROOM_TOO_SMALL', 'ROOM_TOO_SMALL']);
      await put();
    });
    await check('(rk-d) statements the warning adds, as an A/B on the same write: the real roomWarnings against a stub that answers nothing', async () => {
      const proto2 = MasterLessonsService.prototype as unknown as { roomWarnings: (...args: unknown[]) => Promise<unknown[]> };
      const realWarn = proto2.roomWarnings;
      const stub = async () => [];
      const roomSql = (id: string, room: string | null) => q(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [id, room]);
      const ab = async (label: string, reset: () => Promise<unknown>, op: () => Promise<unknown>) => {
        const out: number[] = [];
        for (const warn of [stub, realWarn]) {
          proto2.roomWarnings = warn as never;
          await reset();
          out.push((await counted(op)).n);
          await reset();
          proto2.roomWarnings = realWarn;
        }
        console.log(`      ${label}: without ${out[0]}, with ${out[1]}, extra ${out[1]! - out[0]!}`);
        return out[1]! - out[0]!;
      };
      const e1 = await ab('PATCH Matematik room -> Sal 12 (allowed)', () => roomSql(lessonB, utan), () => masters.update(lessonB, { roomId: sal } as never, a.caller));
      const e2 = await ab('PATCH Idrott room -> Hallen (the kind it demands)', () => roomSql(lessonA, utan), () => masters.update(lessonA, { roomId: hallen } as never, a.caller));
      const e3 = await ab('PATCH Idrott room -> Sal 12 (wrong kind, a warning)', () => roomSql(lessonA, utan), () => masters.update(lessonA, { roomId: sal } as never, a.caller));
      const e4 = await ab('PATCH Idrott room -> none', () => roomSql(lessonA, hallen), () => masters.update(lessonA, { roomId: null } as never, a.caller));
      const dto = (over: Record<string, unknown>) => ({ academicYearId: a.year, studentGroupId: c7a, teacherId: t1, dayOfWeek: 2, startTime: '15:00', endTime: '16:00', ...over });
      const created: string[] = [];
      const drop = async () => { for (const id of created.splice(0)) await q(`DELETE FROM "MasterLessons" WHERE id = $1`, [id]); };
      const e6 = await ab('POST Matematik with a room', drop, async () => created.push(((await masters.create(dto({ subjectId: mat, roomId: sal }) as never, a.caller)) as { id: string }).id));
      const e7 = await ab('POST Idrott in a classroom (a warning)', drop, async () => created.push(((await masters.create(dto({ subjectId: idrott, roomId: sal }) as never, a.caller)) as { id: string }).id));
      console.log(`      EXTRA statements: PATCH ok ${e1}, PATCH right kind ${e2}, PATCH warning ${e3}, room removed ${e4}, POST ok ${e6}, POST warning ${e7}`);
      assert.equal(e4, 0, 'a room taken off asks nothing');
      // What a hand edit that sets a room pays, counted at pg in a school that has one LOCK rule (two statements to read it): the room, the subject, the year's groups, the pupils of the class (three
      // statements) and the rules. A school with no rule pays one statement less. A warning that stops at the kind (the seats, the kind and the years are asked before the rules) reads the kind's name
      // instead of the rules. The year and the rosters the judge read are not read again.
      // A PATCH reads the numbering of the year's grades once itself, outside `roomWarnings`, which this A/B stubs out, so that a PATCH pays one more than its numbers say (rk-j counts it); a POST has the year from its own read.
      assert.deepEqual([e1, e2, e3, e4, e6, e7], [8, 8, 7, 0, 8, 7], 'the statements the warning adds: PATCH ok, right kind, warning, room taken off, POST ok, POST warning');
      // An edit of the clock, with the room kept, asks nothing of it.
      let asked = 0;
      proto2.roomWarnings = (async (...args: unknown[]) => {
        asked += 1;
        return realWarn.apply(masters, args);
      }) as never;
      await roomSql(lessonA, sal);
      await masters.update(lessonA, { startTime: '14:00', endTime: '15:00' } as never, a.caller);
      assert.equal(asked, 0, 'a clock edit that leaves the room asks nothing');
      await masters.update(lessonA, { roomId: hallen } as never, a.caller);
      assert.equal(asked, 1);
      proto2.roomWarnings = realWarn;
    });
    await check('(rk-j) a PATCH that takes the room off, or sets only the clock, reads nothing of the year for the warning, and one that sets a room reads its numbering once (g771b)', async () => {
      // The A/B above stubs the whole of `roomWarnings`, and the read of the year's numbering that the PATCH makes before it asks is outside the stub: this counts the reads themselves.
      const roomSql = (id: string, room: string | null) => q(`UPDATE "MasterLessons" SET "roomId" = $2 WHERE id = $1`, [id, room]);
      const numbering: string[] = [];
      const seen = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const wrapped = seen.query;
      seen.query = function (this: { user?: string }, ...args: unknown[]) {
        const text = typeof args[0] === 'string' ? args[0] : ((args[0] as { text?: string })?.text ?? '');
        if (this.user === 'app_authenticated' && /FROM "public"\."AcademicYears"/.test(text) && /"gradeNumbering"/.test(text)) numbering.push(text);
        return wrapped.apply(this, args);
      };
      try {
        const readsOf = async (reset: () => Promise<unknown>, op: () => Promise<unknown>): Promise<number> => {
          await reset();
          numbering.length = 0;
          await op();
          return numbering.length;
        };
        assert.equal(await readsOf(() => roomSql(lessonA, hallen), () => masters.update(lessonA, { roomId: null } as never, a.caller)), 0, 'a room taken off reads nothing of the year');
        assert.equal(await readsOf(() => roomSql(lessonA, hallen), () => masters.update(lessonA, { startTime: '14:00', endTime: '15:00' } as never, a.caller)), 0, 'a clock edit with the room kept reads nothing of the year');
        assert.equal(await readsOf(() => roomSql(lessonA, utan), () => masters.update(lessonA, { roomId: hallen } as never, a.caller)), 1, 'a room set reads the year\'s numbering once');
        await roomSql(lessonA, hallen);
        await masters.update(lessonA, { startTime: '09:00', endTime: '10:00' } as never, a.caller);
      } finally {
        seen.query = wrapped;
      }
    });
  } finally {
    proto.query = real;
    await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, `${SLUG}-andra`]);
    await owner.end();
    await api.$disconnect();
  }
  if (failures > 0) process.exit(1);
  console.log('probe-salssort passed.');
  process.exit(0);
}
main().catch((error) => {
  console.error(error);
  process.exit(1);
});
