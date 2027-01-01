/**
 * Lägg ett första schema (F1b), mot en riktig databas som API-rollen under RLS, genom de riktiga tjänsterna:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-forsta-schemat.ts
 *
 *   (fs-a) en hel körning lägger det som går: skolans egna lektioner är de de var, körningens är olåsta och motorns, en version sparas och ingen mer, raden säger vad som hände;
 *   (fs-b) *Ångra allt* ställer tillbaka brädet, raden säger ångrad, och en ångrad körning går inte att fortsätta;
 *   (fs-c) har någon annan skrivit går *Ångra allt* inte, och panelen säger vem och när;
 *   (fs-d) en omgång som domaren nekar med en lärares namn lämnar inget namn i raden;
 *   (fs-e) tappar administratören skrivrätten eller stängs av mitt i skrivs inget mer på brädet, loopen slutar, och städningen tar raden;
 *   (fs-f) en omstart (SIGTERM) avslutar körningen genast som avbruten, och *Fortsätt* lägger resten med samma version;
 *   (fs-g) en lektion som körningen lagt och flyttar senare är fortfarande körningens och får tillbaka sina flaggor; låser skolan den emellan är den skolans;
 *   (fs-h) panelens läsning: satser, under körningen och efter;
 *   (fs-i) en låst lektion flyttas aldrig, inte heller med *Får även flytta*; *Gör plats* säger låst när en lektion är låst och står kvar när den bara står;
 *   (fs-j) medan körningen går nekas *Återställ* för hand (FIRST_SCHEDULE_RUNNING), och efter den går *Ångra allt*;
 *   (fs-k) fortsätter en annan administratör pekas ingen av de två ut för körningens egna skrivningar, utan den tredje som skrev emellan.
 *   (fs-l) en undanlagd lektion behåller sitt lås och sin ägare när körningen lägger tillbaka den;
 *   (fs-m) en publicering som håller skolans lås väntas ut, och körningen går klart (granskningen av #797, M1);
 *   (fs-n) ändras brädet före varje annan skrivning läggs ändå allt; ändras det före varje skrivning slutar körningen med FIRST_SCHEDULE_BOARD_BUSY och går att fortsätta (M2);
 *   (fs-o) körningens version tas inte bort medan den går; är den borttagen efteråt går körningen inte att fortsätta (L2);
 *   (fs-p) panelens läsning säger att något har publicerats sedan körningens version sparades, också för en läsare, och inte av en påfyllning (L3).
 *   (fs-q) en lektion körningen lagt utan sal får fältets bästa lediga på sin tid och står kvar som körningens; med alla salar stängda då blir den utan, och en lektion skolan
 *          skrivit sedan körningen lämnas.
 *
 *   Med motorns steg påslaget (M15 B), genom den riktiga läsningen av veckan och det riktiga *Ta in*; motorn körs inte, provet svarar själv på anropet:
 *   (fs-r) ett svar med ett helt parallellblock skrivs som det är, i ett *Ta in*;
 *   (fs-s) ett halvt block tas inte: blocket lämnas helt och läggs helt av brädets egna steg;
 *   (fs-t) en lektion som domaren nekar lämnas, resten av svaret skrivs, och blocket delas aldrig;
 *   (fs-u) ett svar som lägger färre än *Lägg det som går* (räknat på riktigt) används inte;
 *   (fs-v) *Stoppa* mitt i en skrivning låter den bli klar och skriver inget mer, och *Ångra allt* ger brädet som det var;
 *   (fs-x) en förläggning utan sal kommer tillbaka bland postens lektioner och har ingen bricka: den tas ut ur svaret, och resten skrivs i ett *Ta in*.
 *
 * Egna skolspår (slug `probe-forsta-schemat` och `probe-forsta-schemat-motorn`) som tas bort.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { ConflictException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { from } from 'rxjs';
import { BoardFillService } from '../../src/board-fill/board-fill.service';
import { FillReleaseService } from '../../src/board-fill/fill-release.service';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { grundschemaState } from '../../src/calendar/grundschema-state';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { WhatFitsService } from '../../src/calendar/what-fits.service';
import { PrismaService } from '../../src/database/prisma.service';
import { FIRST_SCHEDULE_VERSION_NAME, FirstScheduleService } from '../../src/first-schedule/first-schedule.service';
import { refusalCodeOf } from '../../src/first-schedule/first-schedule.recover';
import { FirstScheduleWriter, type RunState } from '../../src/first-schedule/first-schedule.writer';
import { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import { SwapsService } from '../../src/swaps/swaps.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-forsta-schemat';
/** Three classes, three subjects, a teacher each: 27 lessons of an hour a week, of which the school has put two by hand. */
const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8A', grade: 8 }, { key: '9A', grade: 9 }],
  teachers: ['Zebulon', 'Ylva', 'Xerxes'],
  rooms: ['R1', 'R2', 'R3', 'R4'],
  subjects: ['Matematik', 'Svenska', 'Engelska'],
  lessons: [
    { key: 'hand', class: '7A', subject: 'Matematik', teacher: 'Zebulon', day: 1, start: '09:00', minutes: 60, room: 'R1' },
    { key: 'locked', class: '8A', subject: 'Svenska', teacher: 'Ylva', day: 2, start: '09:00', minutes: 60, room: 'R2' },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '16:00' }],
  meals: [],
};
const TEACHER_OF: Record<string, string> = { Matematik: 'Zebulon', Svenska: 'Ylva', Engelska: 'Xerxes' };

/*
 * The engine's step: two classes of year 7, one teacher of mathematics for both, a parallel block of two language posts, and one lesson the school has locked (Monday
 * 09:00, 7B). Each post asks for two lessons, so the tray holds seven bricks: three of mathematics and two cards of the block.
 */
const MOTOR_SLUG = 'probe-forsta-schemat-motorn';
const MOTOR_WORLD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }],
  teachers: ['Anna', 'Bo', 'Cia'],
  rooms: ['R1', 'R2', 'R3'],
  subjects: ['Matematik', 'Spanska', 'Tyska'],
  lessons: [{ key: 'locked', class: '7B', subject: 'Matematik', teacher: 'Anna', day: 1, start: '09:00', minutes: 60, room: 'R1' }],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '16:00' }],
  meals: [],
};

/** What the engine's step sends, as far as the probe's answer reads it: the payload's own ids. */
interface Sent {
  requestId: string;
  requirements: Array<{ id: string; studentGroupId: string; lessonsPerWeek: number; blockId?: string; pinnedLessons?: Array<{ dayOfWeek: number; startTime: string; endTime: string } | null> }>;
  rooms: Array<{ id: string }>;
  fixedLessons: Array<{ studentGroupId: string; roomId: string }>;
}
type Variant = 'WHOLE' | 'HALF' | 'CLASH' | 'FEWER' | 'PINNED';

/**
 * The engine's answer as the probe writes it. The block's two cards are on Tuesday and Thursday at 10, mathematics on Wednesday and Friday. HALF lays one of the second
 * card's two lessons; CLASH puts one of 7A's mathematics where the locked lesson holds the teacher; FEWER lays one lesson only; PINNED answers the lesson a förläggning
 * pins first among its post's, as the engine does, in the place of one of 7A's mathematics.
 */
function answerOf(sent: Sent, variant: Variant) {
  const fixed = sent.fixedLessons[0]!;
  const free = sent.rooms.map((room) => room.id).filter((id) => id !== fixed.roomId);
  const mathematics = sent.requirements.filter((post) => post.blockId === undefined);
  const mathA = mathematics.find((post) => post.studentGroupId !== fixed.studentGroupId)!;
  const mathB = mathematics.find((post) => post.studentGroupId === fixed.studentGroupId)!;
  const block = sent.requirements.filter((post) => post.blockId !== undefined);
  const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00:00`;
  const at = (requirementId: string, dayOfWeek: number, hour: number, roomId: string) => ({ requirementId, roomId, dayOfWeek, startTime: clock(hour), endTime: clock(hour + 1) });
  const card = (day: number) => block.map((post, member) => at(post.id, day, 10, free[member]!));
  const pinned = () => {
    const post = sent.requirements.find((entry) => entry.pinnedLessons !== undefined)!;
    const { dayOfWeek, startTime, endTime } = post.pinnedLessons!.find((place) => place !== null)!;
    return { requirementId: post.id, roomId: free[0]!, dayOfWeek, startTime, endTime };
  };
  const lessons =
    variant === 'FEWER'
      ? [at(mathB.id, 3, 11, fixed.roomId)]
      : variant === 'PINNED'
        ? [pinned(), at(mathA.id, 3, 9, fixed.roomId), at(mathB.id, 3, 11, fixed.roomId), ...card(2), ...card(4)]
        : [
            variant === 'CLASH' ? at(mathA.id, 1, 9, free[0]!) : at(mathA.id, 3, 9, fixed.roomId),
            at(mathA.id, 5, 9, fixed.roomId),
            at(mathB.id, 3, 11, fixed.roomId),
            ...card(2),
            ...(variant === 'HALF' ? card(4).slice(0, 1) : card(4)),
          ];
  const leftOut = sent.requirements
    .map((post) => ({ requirementId: post.id, lessons: post.lessonsPerWeek - lessons.filter((lesson) => lesson.requirementId === post.id).length }))
    .filter((post) => post.lessons > 0);
  return { requestId: sent.requestId, approved: true, lessons, leftOut, codes: [], rounds: 1, phases: 1, ended: leftOut.length === 0 ? 'ALL_LAID' : 'ROUNDS', elapsedMs: 1 };
}

interface BoardRow {
  id: string;
  isLocked: boolean;
  isGenerated: boolean;
  digest: string;
}

/** The statements the client sends while `body` runs, counted at the driver (every query of every connection). */
async function statementsDuring<T>(body: () => Promise<T>): Promise<{ result: T; sent: number }> {
  let sent = 0;
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const first = args[0] as string | { text?: string };
    const text = typeof first === 'string' ? first : (first.text ?? '');
    if (!/^\s*(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT set_config)/i.test(text)) sent += 1;
    return query.apply(this, args);
  };
  try {
    const result = await body();
    return { result, sent };
  } finally {
    prototype.query = query;
  }
}

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined } as never;
  const notifications = {
    childrenToName: async () => new Map(),
    recipientsForLessons: async () => [],
    recipientsPerLesson: async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => []),
    notifyUsers: async () => 0,
    deliverCommitted: async () => undefined,
  } as never;
  const masters = new MasterLessonsService(api, realtime, notifications);
  const tray = new BoardTrayService(api, masters);
  const versions = new ScheduleVersionsService(api, notifications);
  const possible = new PossibleTimesService(api, masters);
  const fill = new BoardFillService(api, tray, masters, possible, versions);
  const release = new FillReleaseService(api, masters, versions);
  const whatFits = new WhatFitsService(api, possible);
  const swaps = new SwapsService(api, masters, versions, realtime, notifications);
  // With no configuration the engine's step is off (M15 B), so the call to the engine is never made.
  const writer = new FirstScheduleWriter(api, tray, fill, swaps, whatFits, release, masters, {} as never);
  const newService = () => new FirstScheduleService(api, tray, versions, writer);

  let failures = 0;
  const check = async (label: string, body: () => Promise<void>) => {
    try {
      await body();
      console.log(`  ok  ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`  FAIL  ${label}\n        ${error instanceof Error ? error.message.replace(/\n/g, '\n        ') : String(error)}`);
    }
  };

  try {
    const a = await plant(owner, SLUG, WORLD);
    const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
    for (const classKey of ['7A', '8A', '9A']) {
      for (const subject of WORLD.subjects) {
        await q(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 3, 60, 'ALL_WEEKS', now())`,
          [a.school, a.year, a.subjectId.get(subject), a.classId.get(classKey), a.teacherId.get(TEACHER_OF[subject]!)],
        );
      }
    }
    const hand = a.lessonId.get('hand')!;
    const locked = a.lessonId.get('locked')!;
    await q(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = $1`, [locked]);

    const board = () =>
      q<BoardRow>(
        `SELECT m.id, m."isLocked", m."isGenerated", md5((to_jsonb(m) - 'updatedAt' - 'createdAt')::text) AS digest FROM "MasterLessons" m WHERE m."academicYearId" = $1 ORDER BY m.id`,
        [a.year],
      );
    const original = await board();
    const state = () => api.withRls(a.caller, (tx) => grundschemaState(tx, a.year));
    const originalState = await state();
    const handRows = (rows: BoardRow[]) => rows.filter((row) => row.id === hand || row.id === locked);
    const runRow = async (runId: string) => (await q<{ row: Record<string, unknown> }>(`SELECT to_jsonb(r) AS row FROM "FirstScheduleRuns" r WHERE r.id = $1`, [runId]))[0]!.row;
    const versionNames = async () => (await q<{ name: string }>(`SELECT name FROM "ScheduleVersions" WHERE "schoolId" = $1 ORDER BY "createdAt"`, [a.school])).map((v) => v.name);
    const ended = async (service: FirstScheduleService, runId: string) => {
      const until = Date.now() + 120_000;
      while (service.running.includes(runId)) {
        if (Date.now() > until) throw new Error('the run did not end');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    /** The year and its runs as they were before the first run. */
    const reset = async () => {
      await q(`DELETE FROM "FirstScheduleRuns" WHERE "schoolId" = $1`, [a.school]);
      await q(`DELETE FROM "TimetablePublications" WHERE "schoolId" = $1`, [a.school]);
      await q(`DELETE FROM "MasterLessons" WHERE "schoolId" = $1 AND NOT (id = ANY($2::uuid[]))`, [a.school, [hand, locked]]);
      for (const [id, day, locks] of [[hand, 1, false], [locked, 2, true]] as const) {
        await q(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = '09:00', "endTime" = '10:00', "isLocked" = $3, "isGenerated" = false, "isParked" = false WHERE id = $1`, [id, day, locks]);
      }
      await q(`DELETE FROM "ScheduleVersions" WHERE "schoolId" = $1`, [a.school]);
      await q(`DELETE FROM "ScheduleChangeLogs" WHERE "schoolId" = $1`, [a.school]);
      await q(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1`, [a.school]);
      await q(`UPDATE "Users" SET "adminProfile" = 'SCHEMALAGGARE', "isActive" = true WHERE id = $1`, [a.caller.userId]);
      assert.equal(await state(), originalState, 'the year is as planted');
    };

    let lessonsLaid: string[] = [];
    await check('(fs-a) a run lays what goes: the school\u2019s lessons are what they were, the run\u2019s unlocked and the engine\u2019s, one version', async () => {
      const service = newService();
      const { runId } = await service.start({ academicYearId: a.year }, a.caller);
      await ended(service, runId);
      const row = await runRow(runId);
      assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
      assert.equal(row['stopReason'], 'ALL_LAID', JSON.stringify(row));
      assert.deepEqual(row['leftover'], []);
      assert.equal(row['laid'], 27);
      assert.equal(row['total'], 27);
      const after = await board();
      assert.deepEqual(handRows(after), handRows(original), 'the school\u2019s own lessons');
      const laid = after.filter((lesson) => lesson.id !== hand && lesson.id !== locked);
      lessonsLaid = laid.map((lesson) => lesson.id);
      assert.equal(laid.length, 25);
      assert.ok(laid.every((lesson) => !lesson.isLocked && lesson.isGenerated), 'the run\u2019s lessons are the engine\u2019s');
      assert.deepEqual(await versionNames(), [FIRST_SCHEDULE_VERSION_NAME]);
      const { run } = await service.latest(a.year, a.caller);
      assert.equal(run!.canUndo, true);
      assert.equal(run!.canContinue, false);
      assert.equal(run!.startedBy, 'admin Domaren');
      assert.equal(run!.changed, null);
    });

    await check('(fs-b) Ångra allt puts the board back, and an undone run is not continued', async () => {
      const service = newService();
      const run = (await service.latest(a.year, a.caller)).run!;
      await service.undo(run.id, {}, a.caller);
      const after = await board();
      assert.deepEqual(after, original);
      const row = await runRow(run.id);
      assert.notEqual(row['undoneAt'], null);
      await assert.rejects(service.continueRun(run.id, a.caller), (error: { getResponse(): { code: string } }) => error.getResponse().code === 'FIRST_SCHEDULE_UNDONE');
      await assert.rejects(service.undo(run.id, {}, a.caller), (error: { getResponse(): { code: string } }) => error.getResponse().code === 'FIRST_SCHEDULE_NOT_UNDOABLE');
    });

    await check('(fs-c) somebody else has written: Ångra allt is refused, and the panel says who and when', async () => {
      await reset();
      const service = newService();
      const { runId } = await service.start({ academicYearId: a.year }, a.caller);
      await ended(service, runId);
      const laid = (await board()).filter((lesson) => lesson.id !== hand && lesson.id !== locked);
      await masters.remove(laid[0]!.id, a.caller);
      const run = (await service.latest(a.year, a.caller)).run!;
      assert.equal(run.canUndo, false);
      assert.equal(run.changed?.by, 'admin Domaren');
      assert.ok(run.changed?.at, 'when');
      const before = await board();
      await assert.rejects(service.undo(runId, {}, a.caller), (error: { getResponse(): { code: string } }) => error.getResponse().code === 'RESTORE_CHANGED_SINCE');
      assert.deepEqual(await board(), before, 'nothing was restored');
      assert.equal((await runRow(runId))['undoneAt'], null);
    });

    const NAMES = /Zebulon|Ylva|Xerxes|Domaren/;
    /** One run in which `apply` is wrapped: what the doors answer is the test's to choose. */
    const runWith = async (wrap: (apply: typeof fill.apply) => typeof fill.apply) => {
      await reset();
      const apply = fill.apply.bind(fill);
      fill.apply = wrap(apply);
      try {
        const service = newService();
        const { runId } = await service.start({ academicYearId: a.year }, a.caller);
        await ended(service, runId);
        return await runRow(runId);
      } finally {
        fill.apply = apply;
      }
    };

    await check('(fs-d) a round the judge refuses is counted by ids and reasons, and leaves no name in the row', async () => {
      let first = true;
      const refusals: string[] = [];
      const row = await runWith((apply) => async (dto, user, run) => {
        if (first) {
          first = false;
          // Every teacher is away the whole week from now on: the judge refuses the round that was proposed.
          for (const teacher of WORLD.teachers) {
            for (let day = 1; day <= 5; day += 1) {
              await q(
                `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'TEACHER', $2, $3, '00:00', '23:59', 'UNAVAILABLE', now())`,
                [a.school, a.teacherId.get(teacher), day],
              );
            }
          }
        }
        try {
          return await apply(dto, user, run);
        } catch (error) {
          refusals.push(refusalCodeOf(error) ?? String(error));
          throw error;
        }
      });
      assert.deepEqual([...new Set(refusals)], ['MASTER_LESSON_REFUSED']);
      assert.doesNotMatch(JSON.stringify(row), NAMES);
      assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
      assert.ok((row['leftover'] as unknown[]).length > 0, 'what is left is said by ids and reasons');
    });

    await check('(fs-d) a refusal whose sentence names a teacher, and a failure with the database\u2019s own text, leave no name in the row', async () => {
      let first = true;
      const refused = await runWith((apply) => async (dto, user, run) => {
        if (first) {
          first = false;
          throw new ConflictException({ message: 'Zebulon Domaren är inte tillgänglig måndag 09:00.', code: 'MASTER_LESSON_REFUSED', params: { teacher: 'Zebulon Domaren' } });
        }
        return apply(dto, user, run);
      });
      assert.equal(refused['status'], 'SUCCEEDED', JSON.stringify(refused));
      assert.doesNotMatch(JSON.stringify(refused), NAMES);

      const failed = await runWith(() => async () => {
        throw new Error('Key ("teacherName")=(Zebulon Domaren) already exists.');
      });
      assert.equal(failed['status'], 'FAILED', JSON.stringify(failed));
      assert.equal(failed['errorCode'], 'FIRST_SCHEDULE_FAILED');
      assert.doesNotMatch(JSON.stringify(failed), NAMES);
    });

    for (const [label, take] of [
      ['loses the right to write', `UPDATE "Users" SET "adminProfile" = 'LASARE' WHERE id = $1`],
      ['is shut off', `UPDATE "Users" SET "isActive" = false WHERE id = $1`],
    ] as const) {
      await check(`(fs-e) an administrator who ${label} mid-run: no further write, the loop ends, the sweep takes the row`, async () => {
        await reset();
        const apply = fill.apply.bind(fill);
        let calls = 0;
        let held: BoardRow[] | null = null;
        fill.apply = async (dto, user, run) => {
          calls += 1;
          const applied = await apply(dto, user, run);
          // Taken after the first write has committed: the next step is the one that must not write.
          if (held === null) {
            held = await board();
            await q(take, [a.caller.userId]);
          }
          return applied;
        };
        try {
          const service = newService();
          const { runId } = await service.start({ academicYearId: a.year }, a.caller);
          await ended(service, runId);
          assert.ok(held !== null, 'the first write happened');
          assert.deepEqual(await board(), held, 'no write after the right was taken');
          assert.ok(calls <= 2, `the loop did not try again: ${calls} writes asked`);
          const row = await runRow(runId);
          assert.ok(['RUNNING', 'STOPPING'].includes(row['status'] as string), `the row is as the lease leaves it: ${String(row['status'])}`);
          await q(`UPDATE "FirstScheduleRuns" SET "heartbeatAt" = now() - interval '2 hours', "leaseUntil" = now() - interval '1 hour' - interval '1 second', "startedAt" = now() - interval '2 hours' WHERE id = $1`, [runId]);
          await service.sweep();
          const swept = await runRow(runId);
          assert.equal(swept['status'], 'FAILED');
          assert.equal(swept['errorCode'], 'FIRST_SCHEDULE_ABANDONED');
        } finally {
          fill.apply = apply;
        }
      });
    }

    await check('(fs-f) a restart (SIGTERM) ends the run at once as broken off, and Fortsätt lays the rest with the same version', async () => {
      await reset();
      const apply = fill.apply.bind(fill);
      let service = newService();
      let held: BoardRow[] | null = null;
      fill.apply = async (dto, user, run) => {
        const applied = await apply(dto, user, run);
        if (held === null) {
          held = await board();
          await service.onModuleDestroy();
        }
        return applied;
      };
      let runId = '';
      try {
        runId = (await service.start({ academicYearId: a.year }, a.caller)).runId;
        // onModuleDestroy lets go of the run at once; the task itself is given a moment to see it.
        for (let waited = 0; waited < 200 && held === null; waited += 1) await new Promise((resolve) => setTimeout(resolve, 50));
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        const row = await runRow(runId);
        assert.equal(row['status'], 'FAILED', JSON.stringify(row));
        assert.equal(row['errorCode'], 'FIRST_SCHEDULE_INTERRUPTED');
        assert.deepEqual(await board(), held, 'no step after the signal');
      } finally {
        fill.apply = apply;
      }
      service = newService();
      const view = (await service.latest(a.year, a.caller)).run!;
      assert.equal(view.canContinue, true);
      await service.continueRun(runId, a.caller);
      await ended(service, runId);
      const row = await runRow(runId);
      assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
      assert.equal(row['attempt'], 2);
      assert.equal(row['laid'], 27);
      assert.deepEqual(await versionNames(), [FIRST_SCHEDULE_VERSION_NAME], 'one version for the whole run');
    });

    await check('(fs-g) a lesson the run laid and moves later stays the run\u2019s with its flags; one the school locks between is the school\u2019s', async () => {
      await reset();
      const version = await api.withRls(a.caller, (tx) => versions.snapshotInTransaction(tx, a.year, FIRST_SCHEDULE_VERSION_NAME, a.caller));
      const runId = (
        await q<{ id: string }>(
          `INSERT INTO "FirstScheduleRuns" ("schoolId", "academicYearId", "status", "versionId", "boardState", "claimedBy") VALUES ($1, $2, 'RUNNING', $3, $4, 'probe') RETURNING id`,
          [a.school, a.year, version.id, await state()],
        )
      )[0]!.id;
      const run: RunState = { runId, attempt: 1, user: a.caller, academicYearId: a.year, versionId: version.id, mayMoveStanding: false, boardState: await state(), own: new Map(), frozen: new Set(), moved: 0, laid: 0, lessons: 27 };
      const slotOf = async (id: string) => (await q<{ dayOfWeek: number; start: string; end: string; isLocked: boolean; isGenerated: boolean }>(
        `SELECT "dayOfWeek", to_char("startTime", 'HH24:MI') AS start, to_char("endTime", 'HH24:MI') AS end, "isLocked", "isGenerated" FROM "MasterLessons" WHERE id = $1`,
        [id],
      ))[0]!;

      // The run lays one brick.
      const trayNow = await tray.trayOfYear(a.year, undefined, a.caller);
      const brick = trayNow.bricks.find((entry) => entry.studentGroupId === a.classId.get('7A') && entry.subjectId === a.subjectId.get('Svenska'))!;
      const first = writer.writeOf(run);
      const laid = await tray.lay(
        { academicYearId: a.year, postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, partKey: brick.partKey, dayOfWeek: 3, startTime: '09:00', roomId: a.roomId.get('R3')! } as never,
        a.caller,
        first.write,
      );
      first.commit();
      const id = laid.lesson.id;
      assert.deepEqual([(await slotOf(id)).isLocked, (await slotOf(id)).isGenerated], [false, true]);
      assert.ok(run.own.has(id), 'it is the run\u2019s');

      const move = async (to: { dayOfWeek: number; startTime: string; endTime: string }) => {
        const from = await slotOf(id);
        const hooks = writer.writeOf(run);
        await swaps.apply(
          { lessonId: id, moves: [{ lessonId: id, from: { dayOfWeek: from.dayOfWeek, startTime: from.start, endTime: from.end }, to }] } as never,
          a.caller,
          hooks.write,
        );
        hooks.commit();
      };
      // Moved by the run later: still its own, unlocked and the engine's.
      await move({ dayOfWeek: 4, startTime: '10:00', endTime: '11:00' });
      assert.equal((await slotOf(id)).start, '10:00');
      assert.deepEqual([(await slotOf(id)).isLocked, (await slotOf(id)).isGenerated], [false, true]);
      assert.ok(run.own.has(id), 'still the run\u2019s');

      // The school locks it between two writes: it is the school's from then on, and the next write does not move it.
      await masters.update(id, { isLocked: true } as never, a.caller);
      await assert.rejects(move({ dayOfWeek: 5, startTime: '10:00', endTime: '11:00' }));
      assert.equal((await slotOf(id)).start, '10:00', 'not moved');
      assert.equal((await slotOf(id)).isLocked, true, 'the school\u2019s lock stays');

      // With Får flytta on, a lesson of the school's is moved and keeps its own flags.
      run.mayMoveStanding = true;
      const from = await slotOf(hand);
      const hooks = writer.writeOf(run);
      await swaps.apply(
        { lessonId: hand, moves: [{ lessonId: hand, from: { dayOfWeek: from.dayOfWeek, startTime: from.start, endTime: from.end }, to: { dayOfWeek: 5, startTime: '09:00', endTime: '10:00' } }] } as never,
        a.caller,
        hooks.write,
      );
      hooks.commit();
      const after = await slotOf(hand);
      assert.equal(after.dayOfWeek, 5);
      assert.deepEqual([after.isLocked, after.isGenerated], [from.isLocked, from.isGenerated], 'the flags it had before the move');
      // And the run saw that another had written (the lock): Ångra allt is not offered.
      assert.notEqual((await runRow(runId))['othersWroteAt'], null);
    });

    await check('(fs-h) the panel\u2019s read: statements while the run goes and after', async () => {
      await reset();
      const apply = fill.apply.bind(fill);
      const service = newService();
      let during = -1;
      fill.apply = async (dto, user, run) => {
        if (during < 0) during = (await statementsDuring(() => service.latest(a.year, a.caller))).sent;
        return apply(dto, user, run);
      };
      try {
        const { runId } = await service.start({ academicYearId: a.year }, a.caller);
        await ended(service, runId);
      } finally {
        fill.apply = apply;
      }
      const after = (await statementsDuring(() => service.latest(a.year, a.caller))).sent;
      await masters.remove((await board()).find((lesson) => lesson.id !== hand && lesson.id !== locked)!.id, a.caller);
      const changed = (await statementsDuring(() => service.latest(a.year, a.caller))).sent;
      console.log(`      statements of one read: while running ${during}, after ${after}, after somebody else's write ${changed}`);
      assert.ok(during > 0 && during <= 4, `while running: ${during}`);
      assert.ok(after <= 8, `after: ${after}`);
      assert.ok(changed <= 9, `after a change: ${changed}`);
    });

    await check('(fs-i) a locked lesson is never moved, with Får även flytta too; Gör plats says locked of a lock and standing of a lesson that only stands', async () => {
      await reset();
      const trayNow = await tray.trayOfYear(a.year, undefined, a.caller);
      const brickOf = (classKey: string, subject: string) => trayNow.bricks.find((entry) => entry.studentGroupId === a.classId.get(classKey) && entry.subjectId === a.subjectId.get(subject))!;
      const doorsWith = (frozen: string[]) => {
        const run: RunState = { runId: '00000000-0000-4000-8000-000000000000', attempt: 1, user: a.caller, academicYearId: a.year, versionId: '', mayMoveStanding: frozen.length === 0, boardState: '', own: new Map(), frozen: new Set(frozen), moved: 0, laid: 0, lessons: 27 };
        return writer.doorsFor(run, { stopping: false, lost: false, interrupted: false });
      };
      // 8A's locked lesson stands on Tuesday at nine; 7A's by hand (not locked) on Monday at nine.
      for (const [label, doors] of [['the box off', doorsWith([hand, locked])], ['the box on', doorsWith([])]] as const) {
        const atLock = await doors.makeRoom(brickOf('8A', 'Matematik'), { dayOfWeek: 2, startMinutes: 540, endMinutes: 600 } as never);
        assert.deepEqual([atLock.proposal, atLock.stuck], [null, 'LOCKED_IN_THE_WAY'], `${label}: ${JSON.stringify(atLock)}`);
      }
      const atStanding = await doorsWith([hand, locked]).makeRoom(brickOf('7A', 'Svenska'), { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 } as never);
      assert.deepEqual([atStanding.proposal, atStanding.stuck], [null, 'STANDING_IN_THE_WAY'], JSON.stringify(atStanding));
      const freed = await doorsWith([]).makeRoom(brickOf('7A', 'Svenska'), { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 } as never);
      assert.ok(freed.proposal?.lay, `with the box on the standing lesson gives way: ${JSON.stringify(freed)}`);
      assert.ok((freed.proposal!.moves as Array<{ lessonId: string }>).every((move) => move.lessonId !== locked));

      const service = newService();
      const { runId } = await service.start({ academicYearId: a.year, mayMoveStanding: true }, a.caller);
      await ended(service, runId);
      assert.equal((await runRow(runId))['status'], 'SUCCEEDED');
      assert.deepEqual((await board()).find((lesson) => lesson.id === locked), original.find((lesson) => lesson.id === locked), 'the locked lesson is as it was');
    });

    await check('(fs-j) while the run goes a restore by hand is refused; once it has ended Ångra allt goes', async () => {
      await reset();
      const apply = fill.apply.bind(fill);
      const service = newService();
      let refused: string | null | undefined;
      let kept: BoardRow[] | null = null;
      fill.apply = async (dto, user, run) => {
        const applied = await apply(dto, user, run);
        if (refused === undefined) {
          const version = (await q<{ id: string }>(`SELECT id FROM "ScheduleVersions" WHERE "schoolId" = $1`, [a.school]))[0]!.id;
          kept = await board();
          refused = await versions.restore(version, a.caller).then(() => null, refusalCodeOf);
          assert.equal(await versions.remove(version, a.caller).then(() => null, refusalCodeOf), 'FIRST_SCHEDULE_RUNNING', 'nor is its version removed');
          assert.deepEqual(await board(), kept, 'nothing was restored');
          assert.equal((await versionNames()).length, 1, 'and no safety version was saved');
        }
        return applied;
      };
      let runId = '';
      try {
        runId = (await service.start({ academicYearId: a.year }, a.caller)).runId;
        await ended(service, runId);
      } finally {
        fill.apply = apply;
      }
      assert.equal(refused, 'FIRST_SCHEDULE_RUNNING');
      await service.undo(runId, {}, a.caller);
      assert.deepEqual(await board(), original);
    });

    await check('(fs-k) another administrator presses Fortsätt: neither of the two is pointed at for the run\u2019s writes, the third who wrote between is', async () => {
      await reset();
      const administrator = async (name: string) => {
        const authId = randomUUID();
        const [row] = await q<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "adminProfile", "updatedAt") VALUES ($1, $2, $3, 'Domaren', 'SCHOOL_ADMIN', $4, true, 'SCHEMALAGGARE', now()) RETURNING id`,
          [a.school, `${SLUG}-${name}@example.invalid`, name, authId],
        );
        return { ...a.caller, userId: row!.id, authId };
      };
      const second = await administrator('second');
      const third = await administrator('third');
      const apply = fill.apply.bind(fill);
      let service = newService();
      let held = false;
      fill.apply = async (dto, user, run) => {
        const applied = await apply(dto, user, run);
        if (!held) {
          held = true;
          await service.onModuleDestroy();
        }
        return applied;
      };
      let runId = '';
      try {
        runId = (await service.start({ academicYearId: a.year }, a.caller)).runId;
        for (let waited = 0; waited < 200 && !held; waited += 1) await new Promise((resolve) => setTimeout(resolve, 50));
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      } finally {
        fill.apply = apply;
      }
      await masters.remove((await board()).find((lesson) => lesson.id !== hand && lesson.id !== locked)!.id, third);
      service = newService();
      await service.continueRun(runId, second);
      await ended(service, runId);
      const row = await runRow(runId);
      assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
      assert.deepEqual(row['drivenBy'], [a.caller.userId, second.userId]);
      assert.notEqual(row['othersWroteAt'], null);
      assert.equal((await service.latest(a.year, a.caller)).run!.changed?.by, 'third Domaren');

      // A row of the log with no actor, written while the run went: never the run's, so it is said, with no name.
      await q(`DELETE FROM "ScheduleChangeLogs" WHERE "actorId" = $1`, [third.userId]);
      await q(
        `INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action, "createdAt") SELECT "schoolId", "academicYearId", 'UPDATE', "finishedAt" - interval '1 millisecond' FROM "FirstScheduleRuns" WHERE id = $1`,
        [runId],
      );
      const unnamed = (await service.latest(a.year, a.caller)).run!.changed;
      assert.equal(unnamed?.by, null);
      assert.notEqual(unnamed?.at, null);
    });

    /** A person saves a lesson that stands: its lock goes on or off, and every proposal counted before is out of date. */
    const save = () => q(`UPDATE "MasterLessons" SET "isLocked" = NOT "isLocked", "updatedAt" = clock_timestamp() WHERE id = $1`, [hand]);

    await check('(fs-m) a publication that holds the school\u2019s lock while the run writes is waited out, and the run goes on to the end', async () => {
      await reset();
      const apply = fill.apply.bind(fill);
      const publisher = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      await publisher.connect();
      const refusals: Array<string | null> = [];
      let holding: Promise<unknown> | null = null;
      fill.apply = async (dto, user, run) => {
        if (holding === null) {
          await publisher.query('BEGIN');
          await publisher.query(`SELECT pg_advisory_xact_lock(hashtext('publication'), hashtext($1))`, [a.school]);
          holding = new Promise((resolve) => setTimeout(resolve, 8_000)).then(() => publisher.query('COMMIT'));
        }
        try {
          return await apply(dto, user, run);
        } catch (error) {
          refusals.push(refusalCodeOf(error));
          throw error;
        }
      };
      try {
        const service = newService();
        const { runId } = await service.start({ academicYearId: a.year }, a.caller);
        await ended(service, runId);
        const row = await runRow(runId);
        assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
        assert.equal(row['laid'], 27);
        assert.deepEqual([...new Set(refusals)], ['PUBLISH_IN_PROGRESS'], 'the lock was met');
      } finally {
        fill.apply = apply;
        await holding;
        await publisher.end();
      }
    });

    await check('(fs-n) a board saved before every other write is laid all the same; saved before every write the run says so, and Fortsätt lays it', async () => {
      await reset();
      const apply = fill.apply.bind(fill);
      let writes = 0;
      const refusals: Array<string | null> = [];
      let every = 2;
      fill.apply = async (dto, user, run) => {
        if (writes++ % every === 0) await save();
        try {
          return await apply(dto, user, run);
        } catch (error) {
          refusals.push(refusalCodeOf(error));
          throw error;
        }
      };
      let runId = '';
      try {
        const service = newService();
        runId = (await service.start({ academicYearId: a.year }, a.caller)).runId;
        await ended(service, runId);
        const row = await runRow(runId);
        assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
        assert.equal(row['laid'], 27);
        assert.deepEqual(row['leftover'], []);
        assert.ok(refusals.length >= 3 && refusals.every((code) => code === 'BOARD_FILL_STALE'), JSON.stringify(refusals));

        await reset();
        every = 1;
        const busy = newService();
        runId = (await busy.start({ academicYearId: a.year }, a.caller)).runId;
        await ended(busy, runId);
        const failed = await runRow(runId);
        assert.equal(failed['status'], 'FAILED', JSON.stringify(failed));
        assert.equal(failed['errorCode'], 'FIRST_SCHEDULE_BOARD_BUSY');
        assert.equal((await busy.latest(a.year, a.caller)).run!.canContinue, true);
      } finally {
        fill.apply = apply;
      }
      const service = newService();
      await service.continueRun(runId, a.caller);
      await ended(service, runId);
      const row = await runRow(runId);
      assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
      assert.equal(row['laid'], 27);
    });

    await check('(fs-o) a run whose version was removed after it was stopped is not continued, and the panel does not offer it', async () => {
      await reset();
      const apply = fill.apply.bind(fill);
      const service = newService();
      let runId = '';
      let stopped = false;
      fill.apply = async (dto, user, run) => {
        const applied = await apply(dto, user, run);
        if (!stopped) {
          stopped = true;
          await service.stop(runId, a.caller);
        }
        return applied;
      };
      try {
        runId = (await service.start({ academicYearId: a.year }, a.caller)).runId;
        await ended(service, runId);
      } finally {
        fill.apply = apply;
      }
      assert.equal((await runRow(runId))['status'], 'STOPPED');
      assert.equal((await service.latest(a.year, a.caller)).run!.canContinue, true);
      await versions.remove((await runRow(runId))['versionId'] as string, a.caller);
      const run = (await service.latest(a.year, a.caller)).run!;
      assert.deepEqual([run.canContinue, run.canUndo, run.versionId], [false, false, null]);
      const before = await board();
      await assert.rejects(service.continueRun(runId, a.caller), (error: { getResponse(): { code: string } }) => error.getResponse().code === 'FIRST_SCHEDULE_VERSION_GONE');
      assert.deepEqual(await board(), before);
      assert.equal((await runRow(runId))['attempt'], 1);
    });

    await check('(fs-p) the read says that something was published since the run\u2019s version was saved, to a reader too, and a refill is no publication', async () => {
      await reset();
      const service = newService();
      const { runId } = await service.start({ academicYearId: a.year }, a.caller);
      await ended(service, runId);
      const read = async (who = a.caller) => (await service.latest(a.year, who)).run!;
      assert.equal((await read()).publishedSince, null);
      const publish = (kind: string, outcome = 'PUBLISHED') =>
        q(`INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo") VALUES ($1, $2, $3::"PublicationKind", $4::"PublicationOutcome", 'DIRECT', '2027-01-11', '2027-06-11')`, [a.school, a.year, kind, outcome]);
      await publish('REFILL');
      await publish('PUBLISH', 'REFUSED');
      assert.equal((await read()).publishedSince, null, 'neither writes what people see');
      await publish('PUBLISH');
      assert.equal((await read()).publishedSince, 'DIRECT');
      await q(`UPDATE "Users" SET "adminProfile" = 'LASARE' WHERE id = $1`, [a.caller.userId]);
      assert.equal((await read()).publishedSince, 'DIRECT', 'a reader reads it too');
      await q(`UPDATE "Users" SET "adminProfile" = 'SCHEMALAGGARE' WHERE id = $1`, [a.caller.userId]);
      await q(`DELETE FROM "TimetablePublications" WHERE "schoolId" = $1`, [a.school]);
    });

    // Last: the restore of its Ångra allt lays the school's two lessons anew, so `reset` cannot put them back after it.
    await check('(fs-l) a lesson the school set on the tray keeps its lock and its owner when a run lays it back, and Ångra allt sets it aside again', async () => {
      await reset();
      // One the school had locked and one it had not: a hand-over would open the first and give both to the engine.
      await q(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = ANY($1::uuid[])`, [[hand, locked]]);
      // What the two hold, without their ids: a restore lays a lesson that has changed anew.
      const content = () => q(
        `SELECT "studentGroupId"::text AS class, "subjectId"::text AS subject, "teacherId"::text AS teacher, "roomId"::text AS room, "dayOfWeek" AS day, "startTime"::text AS start, "endTime"::text AS "end",
                "isParked", "isLocked", "isGenerated" FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY "studentGroupId", "subjectId", "dayOfWeek", "startTime"`,
        [a.school],
      );
      const parked = await content();
      const flags = async () => q<{ id: string; isParked: boolean; isLocked: boolean; isGenerated: boolean }>(
        `SELECT id::text AS id, "isParked", "isLocked", "isGenerated" FROM "MasterLessons" WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [[hand, locked]],
      );
      const of = async () => Object.fromEntries((await flags()).map((row) => [row.id, [row.isParked, row.isLocked, row.isGenerated]]));
      assert.deepEqual(await of(), { [hand]: [true, false, false], [locked]: [true, true, false] });
      const service = newService();
      const { runId } = await service.start({ academicYearId: a.year }, a.caller);
      await ended(service, runId);
      assert.equal((await runRow(runId))['status'], 'SUCCEEDED', JSON.stringify(await runRow(runId)));
      assert.deepEqual(await of(), { [hand]: [false, false, false], [locked]: [false, true, false] });
      await service.undo(runId, {}, a.caller);
      assert.deepEqual(await content(), parked);
    });

    await check('(fs-q) a lesson the run laid with no room gets the best free one at its time and stays the run\u2019s; with every room closed it stays without; one the school has written is left', async () => {
      await reset();
      const version = await api.withRls(a.caller, (tx) => versions.snapshotInTransaction(tx, a.year, FIRST_SCHEDULE_VERSION_NAME, a.caller));
      const runId = (
        await q<{ id: string }>(
          `INSERT INTO "FirstScheduleRuns" ("schoolId", "academicYearId", "status", "versionId", "boardState", "claimedBy") VALUES ($1, $2, 'RUNNING', $3, $4, 'probe') RETURNING id`,
          [a.school, a.year, version.id, await state()],
        )
      )[0]!.id;
      const run: RunState = { runId, attempt: 1, user: a.caller, academicYearId: a.year, versionId: version.id, mayMoveStanding: false, boardState: await state(), own: new Map(), frozen: new Set(), moved: 0, laid: 0, lessons: 27 };
      const layBare = async (classKey: string, subject: string, day: number) => {
        const brick = (await tray.trayOfYear(a.year, undefined, a.caller)).bricks.find((entry) => entry.studentGroupId === a.classId.get(classKey) && entry.subjectId === a.subjectId.get(subject))!;
        const hooks = writer.writeOf(run);
        const laid = await tray.lay(
          { academicYearId: a.year, postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, partKey: brick.partKey, dayOfWeek: day, startTime: '11:00', roomId: null } as never,
          a.caller,
          hooks.write,
        );
        hooks.commit();
        return laid.lesson.id;
      };
      const roomOf = async (id: string) => (await q<{ roomId: string | null }>(`SELECT "roomId"::text AS "roomId" FROM "MasterLessons" WHERE id = $1`, [id]))[0]!.roomId;
      const doors = writer.doorsFor(run, { stopping: false, lost: false, interrupted: false });

      const given = await layBare('7A', 'Svenska', 3);
      const [lesson] = await doors.roomless();
      assert.deepEqual(lesson, { lessonId: given, dayOfWeek: 3, startMinutes: 660 });
      const digestBefore = run.own.get(given);
      assert.equal(await doors.giveRoom(lesson!), true);
      assert.notEqual(await roomOf(given), null, 'a room is written');
      assert.ok(run.own.has(given) && run.own.get(given) !== digestBefore, 'still the run\u2019s, as it stands now');
      assert.deepEqual(await doors.roomless(), []);
      assert.equal((await runRow(runId))['othersWroteAt'], null);
      assert.equal((await runRow(runId))['moved'], 0);

      // Every room is closed on Thursday: nothing is taken, nothing written.
      const closed = await layBare('8A', 'Engelska', 4);
      for (const room of a.roomId.values()) {
        await q(
          `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "roomId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'ROOM', $2, 4, '10:00', '13:00', 'UNAVAILABLE', now())`,
          [a.school, room],
        );
      }
      assert.equal(await doors.giveRoom((await doors.roomless())[0]!), false);
      assert.equal(await roomOf(closed), null);

      // The school writes the lesson (its lock): it is the school's, and gets no room from the run.
      await q(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1`, [a.school]);
      const [left] = await doors.roomless();
      await masters.update(closed, { isLocked: true } as never, a.caller);
      assert.equal(await doors.giveRoom(left!), false);
      assert.equal(await roomOf(closed), null);
    });

    // THE ENGINE'S STEP, switched on, in a school of its own.
    const b = await plant(owner, MOTOR_SLUG, MOTOR_WORLD);
    const block = (await q<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'fs Språkval', now()) RETURNING id`, [b.school, b.year]))[0]!.id;
    for (const [classKey, subject, teacher, blockId] of [['7A', 'Matematik', 'Anna', null], ['7B', 'Matematik', 'Anna', null], ['7A', 'Spanska', 'Bo', block], ['7B', 'Tyska', 'Cia', block]] as const) {
      await q(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 2, 60, 'ALL_WEEKS', $6, now())`,
        [b.school, b.year, b.subjectId.get(subject), b.classId.get(classKey), b.teacherId.get(teacher), blockId],
      );
    }
    const blockPosts = new Set((await q<{ id: string }>(`SELECT id::text AS id FROM "TeachingRequirements" WHERE "blockId" = $1`, [block])).map((row) => row.id));
    const lockedB = b.lessonId.get('locked')!;
    await q(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = $1`, [lockedB]);
    const boardB = () =>
      q<BoardRow>(
        `SELECT m.id, m."isLocked", m."isGenerated", md5((to_jsonb(m) - 'updatedAt' - 'createdAt')::text) AS digest FROM "MasterLessons" m WHERE m."academicYearId" = $1 ORDER BY m.id`,
        [b.year],
      );
    const boardBefore = await boardB();
    const lessonsB = async () =>
      (
        await q<{ said: string }>(
          `SELECT g.name || ' ' || s.name || ' ' || m."dayOfWeek" || ' ' || to_char(m."startTime", 'HH24:MI') AS said FROM "MasterLessons" m
             JOIN "Subjects" s ON s.id = m."subjectId" JOIN "StudentGroups" g ON g.id = m."studentGroupId"
            WHERE m."academicYearId" = $1 AND NOT m."isParked" ORDER BY g.name, s.name, m."dayOfWeek", m."startTime"`,
          [b.year],
        )
      ).map((row) => row.said);
    const WHOLE_WEEK = [
      '7A Matematik 3 09:00', '7A Matematik 5 09:00', '7A Spanska 2 10:00', '7A Spanska 4 10:00',
      '7B Matematik 1 09:00', '7B Matematik 3 11:00', '7B Tyska 2 10:00', '7B Tyska 4 10:00',
    ];
    /** The block's two posts stand at the same two times. */
    const blockAsOne = (lessons: string[]) => {
      const times = (subject: string) => lessons.filter((lesson) => lesson.includes(` ${subject} `)).map((lesson) => lesson.slice(-7));
      assert.equal(times('Spanska').length, 2, lessons.join(', '));
      assert.deepEqual(times('Spanska'), times('Tyska'), lessons.join(', '));
    };

    let variant: Variant = 'WHOLE';
    const asked: string[] = [];
    const engine = {
      post: (url: string, body: Sent) => {
        asked.push(new URL(url).pathname);
        return from(Promise.resolve({ data: answerOf(body, variant) }));
      },
    };
    const proxy = new OptimizationProxyService(api, engine as never, { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 120_000 }) } as never, masters);
    const withEngine = new FirstScheduleWriter(api, tray, fill, swaps, whatFits, release, masters, proxy, { get: (key: string) => (key === 'firstSchedule' ? { engine: true } : undefined) } as never);
    const said: string[] = [];
    const warn = Logger.prototype.warn;
    Logger.prototype.warn = function (this: Logger, message: unknown, ...rest: unknown[]) {
      said.push(String(message));
      return (warn as (this: Logger, ...all: unknown[]) => void).call(this, message, ...rest);
    } as typeof warn;

    /** One run from the planted board, with the engine's answer chosen: every *Ta in* it asked for, the row, and the week. */
    const engineRun = async (answers: Variant, options: { countNothing?: boolean; stopInFirstWrite?: boolean } = {}) => {
      await q(`DELETE FROM "FirstScheduleRuns" WHERE "schoolId" = $1`, [b.school]);
      await q(`DELETE FROM "MasterLessons" WHERE "schoolId" = $1 AND id <> $2`, [b.school, lockedB]);
      await q(`DELETE FROM "ScheduleVersions" WHERE "schoolId" = $1`, [b.school]);
      await q(`DELETE FROM "ScheduleChangeLogs" WHERE "schoolId" = $1`, [b.school]);
      assert.deepEqual(await boardB(), boardBefore, 'the board is as planted');
      variant = answers;
      said.length = 0;
      asked.length = 0;
      const writes: Array<{ phase: string; items: number; ofBlock: number; written: boolean }> = [];
      const apply = fill.apply.bind(fill);
      const propose = fill.propose.bind(fill);
      const service = new FirstScheduleService(api, tray, versions, withEngine);
      let runId = '';
      let stopped = false;
      fill.apply = async (dto, user, run) => {
        const phase = (await q<{ phase: string }>(`SELECT phase FROM "FirstScheduleRuns" WHERE "schoolId" = $1`, [b.school]))[0]!.phase;
        const write = { phase, items: dto.items.length, ofBlock: dto.items.filter((item) => blockPosts.has(item.key.split('|')[0]!)).length, written: false };
        writes.push(write);
        if (options.stopInFirstWrite) {
          // *Stoppa* while the write's transaction is open and its lessons are in.
          const record = run!.record;
          run!.record = async (tx, written) => {
            if (!stopped) {
              stopped = true;
              await service.stop(runId, b.caller);
            }
            await record(tx, written);
          };
        }
        const applied = await apply(dto, user, run);
        write.written = true;
        return applied;
      };
      // The comparison answers that the fill lays nothing, so that an answer that lays fewer than the fill would is used.
      if (options.countNothing) fill.propose = async (dto, user, run) => (run?.countOnly ? { ...(await propose(dto, user, run)), placed: [] } : propose(dto, user, run));
      try {
        runId = (await service.start({ academicYearId: b.year }, b.caller)).runId;
        await ended(service, runId);
        assert.deepEqual(asked, ['/api/v1/lay-what-fits'], said.join(' | '));
        return { runId, service, writes, row: await runRow(runId), lessons: await lessonsB() };
      } finally {
        fill.apply = apply;
        fill.propose = propose;
      }
    };
    const inStep = (writes: Array<{ phase: string }>) => writes.filter((write) => write.phase === 'ENGINE') as Array<{ phase: string; items: number; ofBlock: number; written: boolean }>;

    try {
      await check('(fs-r) an answer with a whole parallel block is written as it is, in one Ta in', async () => {
        const { writes, row, lessons } = await engineRun('WHOLE');
        assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
        assert.equal(row['stopReason'], 'ALL_LAID', JSON.stringify(row));
        assert.deepEqual([row['laid'], row['total']], [8, 8]);
        assert.deepEqual(writes, [{ phase: 'ENGINE', items: 7, ofBlock: 4, written: true }], said.join(' | '));
        assert.deepEqual(lessons, WHOLE_WEEK);
        const rows = await boardB();
        assert.deepEqual(rows.filter((lesson) => lesson.id === lockedB), boardBefore, 'the locked lesson is what it was');
        assert.ok(rows.filter((lesson) => lesson.id !== lockedB).every((lesson) => !lesson.isLocked && lesson.isGenerated), 'the run\u2019s lessons are the engine\u2019s');
      });

      await check('(fs-s) half a block is not taken: the block is left whole and laid whole by the board\u2019s own steps', async () => {
        const { writes, row, lessons } = await engineRun('HALF', { countNothing: true });
        assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
        assert.deepEqual(inStep(writes), [{ phase: 'ENGINE', items: 3, ofBlock: 0, written: true }], said.join(' | '));
        assert.deepEqual([row['laid'], row['total']], [8, 8]);
        for (const lesson of WHOLE_WEEK.filter((entry) => entry.includes('Matematik'))) assert.ok(lessons.includes(lesson), `${lesson} in ${lessons.join(', ')}`);
        blockAsOne(lessons);
      });

      await check('(fs-t) a lesson the judge refuses is left, the rest of the answer is written, and the block is never split', async () => {
        const { writes, row, lessons } = await engineRun('CLASH');
        assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
        const parts = inStep(writes);
        assert.deepEqual(parts[0], { phase: 'ENGINE', items: 7, ofBlock: 4, written: false }, said.join(' | '));
        assert.equal(parts.filter((part) => part.written).reduce((sum, part) => sum + part.items, 0), 6, JSON.stringify(parts));
        assert.ok(parts.every((part) => part.ofBlock === 0 || part.ofBlock === 4), JSON.stringify(parts));
        assert.deepEqual([row['laid'], row['total']], [8, 8]);
        assert.ok(!lessons.includes('7A Matematik 1 09:00'), lessons.join(', '));
        for (const lesson of WHOLE_WEEK.filter((entry) => entry !== '7A Matematik 3 09:00')) assert.ok(lessons.includes(lesson), `${lesson} in ${lessons.join(', ')}`);
      });

      await check('(fs-u) an answer that lays fewer than the fill\u2019s own proposal is not used', async () => {
        const { writes, row, lessons } = await engineRun('FEWER');
        assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
        assert.deepEqual(inStep(writes), []);
        // The fill counts the whole tray against the real database: the three of mathematics and the two cards.
        assert.ok(said.some((line) => line.endsWith('FEWER, engine=1, fill=7]')), said.join(' | '));
        assert.deepEqual([row['laid'], row['total']], [8, 8]);
        blockAsOne(lessons);
      });

      await check('(fs-v) Stoppa in the middle of a write lets it finish and writes nothing more, and Ångra allt gives the board as it was', async () => {
        const { runId, service, writes, row } = await engineRun('CLASH', { stopInFirstWrite: true });
        assert.equal(row['status'], 'STOPPED', JSON.stringify(row));
        const written = writes.filter((write) => write.written);
        assert.equal(written.length, 1, JSON.stringify(writes));
        assert.equal(writes.at(-1), written[0], 'nothing was asked after the write under way');
        assert.ok(writes.every((write) => write.phase === 'ENGINE'), JSON.stringify(writes));
        assert.equal((await boardB()).length, 1 + written[0]!.items, 'what was under way is on the board');
        const view = (await service.latest(b.year, b.caller)).run!;
        assert.equal(view.canUndo, true, JSON.stringify(view));
        await service.undo(runId, {}, b.caller);
        assert.deepEqual(await boardB(), boardBefore);
      });

      await check('(fs-x) a förläggning with no room comes back among its post\u2019s lessons and has no brick: it is taken out, and the rest is written in one Ta in', async () => {
        const post = (
          await q<{ id: string }>(`SELECT id FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "subjectId" = $3`, [b.year, b.classId.get('7A'), b.subjectId.get('Matematik')])
        )[0]!.id;
        await q(`INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, recurrence, "updatedAt") VALUES ($1, $2, 5, '14:00', 60, 'ALL_WEEKS', now())`, [b.school, post]);
        const log = Logger.prototype.log;
        Logger.prototype.log = function (this: Logger, message: unknown, ...rest: unknown[]) {
          said.push(String(message));
          return (log as (this: Logger, ...all: unknown[]) => void).call(this, message, ...rest);
        } as typeof log;
        try {
          const { writes, row, lessons } = await engineRun('PINNED');
          assert.equal(row['status'], 'SUCCEEDED', JSON.stringify(row));
          assert.equal(row['stopReason'], 'ALL_LAID', JSON.stringify(row));
          // The förläggning's lesson is not the run's to lay: seven stand of the eight the posts ask for.
          assert.deepEqual([row['laid'], row['total']], [7, 8]);
          assert.deepEqual(writes, [{ phase: 'ENGINE', items: 6, ofBlock: 4, written: true }], said.join(' | '));
          assert.deepEqual(lessons, WHOLE_WEEK.filter((entry) => entry !== '7A Matematik 5 09:00'));
          assert.ok(said.some((line) => line.endsWith('offered=6, laid=6, refused=0, left=0]')), said.join(' | '));
        } finally {
          Logger.prototype.log = log;
          await q(`DELETE FROM "TeachingRequirementPlacements" WHERE "requirementId" = $1`, [post]);
        }
      });
    } finally {
      Logger.prototype.warn = warn;
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug IN ($1, $2)`, [SLUG, MOTOR_SLUG]);
    await owner.end();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('first schedule probe passed');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
