/**
 * Lägg ett första schema, *Ångra allt* i Direkt (granskningen av #800, H1), mot en riktig databas som API-rollen under RLS, genom de riktiga tjänsterna:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-angra-allt-direkt.ts
 *
 *   (aa-a) en ny skola i Direkt, som aldrig fått frågan: efter en körning och en publicering nekas *Ångra allt* med DIRECT_REACH_UNANSWERED och inget ändras; efter svaret
 *          går det, brädet är tomt igen och kalenderns kommande lektioner är borta. Panelen ställer frågan vid det nekandet (web/lib/direct-reach.ts).
 *   (aa-b) körningen har flyttat en publicerad lektion (*Får även flytta*): *Ångra allt* flyttar den tillbaka i kalendern också, och de berörda får en notis;
 *   (aa-c) en ändring efter körningen som inte skriver någon rad i ändringsloggen (en sal tas bort): läsningen säger att *Ångra allt* inte går, utan vem och när.
 *
 * Ett eget skolspår per fall (slug `probe-angra-allt-…`) som tas bort. Läsåret läggs kring dagens datum, så att publiceringens veckor alltid ligger framåt.
 */
import { strict as assert } from 'node:assert';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { BoardFillService } from '../../src/board-fill/board-fill.service';
import { FillReleaseService } from '../../src/board-fill/fill-release.service';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { WhatFitsService } from '../../src/calendar/what-fits.service';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../../src/database/prisma.service';
import { FirstScheduleService } from '../../src/first-schedule/first-schedule.service';
import { FirstScheduleWriter } from '../../src/first-schedule/first-schedule.writer';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { SwapsService } from '../../src/swaps/swaps.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-angra-allt';
const PUPIL = '11111111-1111-1111-1111-111111111111';

const day = (offset: number) => new Date(Date.now() + offset * 24 * 3600_000).toISOString().slice(0, 10);
/** A läsår around today, published from a week ahead: what is published is always to come. */
const YEAR = { from: day(-60), to: day(240) };
const FROM = day(7);

const school = (over: Partial<World>): World => ({
  classes: [{ key: '7A', grade: 7 }],
  teachers: ['Zebulon'],
  rooms: ['R1'],
  subjects: ['Matematik'],
  lessons: [],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '16:00' }],
  meals: [],
  year: YEAR,
  ...over,
});

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  /** The notices sent, by how many people each was to. */
  const sent: number[] = [];
  const realtime = { notifyMasterTimetableChanged: () => undefined } as never;
  const notifications = {
    childrenToName: async () => new Map(),
    recipientsForLessons: async () => [PUPIL],
    recipientsPerLesson: async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => [PUPIL]),
    notifyUsers: async (_tx: unknown, input: { userIds: string[] }) => {
      sent.push(input.userIds.length);
      return input.userIds.length;
    },
    deliverCommitted: async () => undefined,
  } as never;
  const calendar = new CalendarService(api);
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
  const service = new FirstScheduleService(api, tray, versions, writer);
  const publications = new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
  const reach = new DirectReachService(api);
  const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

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
  const run = async (year: string, caller: AuthenticatedUser, mayMoveStanding = false) => {
    const { runId } = await service.start({ academicYearId: year, mayMoveStanding }, caller);
    const until = Date.now() + 120_000;
    while (service.running.includes(runId)) {
      if (Date.now() > until) throw new Error('the run did not end');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return runId;
  };
  const latest = async (year: string, caller: AuthenticatedUser) => (await service.latest(year, caller)).run!;
  const requirement = (planted: Awaited<ReturnType<typeof plant>>, subject: string, teacher: string, lessons: number) =>
    q(
      `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 60, 'ALL_WEEKS', now())`,
      [planted.school, planted.year, planted.subjectId.get(subject), planted.classId.get('7A'), planted.teacherId.get(teacher), lessons],
    );
  const board = async (year: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]))[0]!.n;
  /** The calendar's lessons still to come that are not cancelled. */
  const toCome = async (schoolId: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM "CalendarLessons" WHERE "schoolId" = $1 AND date >= current_date AND status <> 'CANCELLED'`, [schoolId]))[0]!.n;

  try {
    await check('(aa-a) a new school in DIRECT: after a publication Ångra allt asks the question of Direkt, and goes through once it is answered', async () => {
      const a = await plant(owner, `${SLUG}-a`, school({}));
      await requirement(a, 'Matematik', 'Zebulon', 3);
      const runId = await run(a.year, a.caller);
      assert.equal(await board(a.year), 3);
      await publications.legacyPublish({ academicYearId: a.year, fromDate: FROM }, a.caller);
      const published = await toCome(a.school);
      assert.ok(published > 0, 'the year was published');
      const before = await latest(a.year, a.caller);
      assert.equal(before.canUndo, true);
      assert.equal(before.publishedSince, 'DIRECT');

      await assert.rejects(service.undo(runId, {}, a.caller), (error: unknown) => {
        assert.ok(error instanceof HttpException);
        assert.equal(error.getStatus(), 409);
        assert.equal((error.getResponse() as { code?: string }).code, 'DIRECT_REACH_UNANSWERED');
        return true;
      });
      assert.equal(await board(a.year), 3, 'nothing changed');
      assert.equal(await toCome(a.school), published, 'nothing changed in the calendar');
      assert.equal((await latest(a.year, a.caller)).undoneAt, null);

      await reach.acknowledge(a.caller, a.year);
      await service.undo(runId, {}, a.caller);
      assert.equal(await board(a.year), 0);
      assert.equal(await toCome(a.school), 0, 'the published lessons to come are gone');
      assert.notEqual((await latest(a.year, a.caller)).undoneAt, null);
    });

    await check('(aa-b) a published lesson the run moved moves back in the calendar, and the families are told', async () => {
      const b = await plant(
        owner,
        `${SLUG}-b`,
        school({
          teachers: ['Zebulon', 'Ylva'],
          rooms: ['R1', 'R2'],
          subjects: ['Matematik', 'Svenska'],
          lessons: [{ key: 'hand', class: '7A', subject: 'Matematik', teacher: 'Zebulon', day: 1, start: '08:00', minutes: 60, room: 'R1' }],
          // Ylva can only Monday 08:00–09:00, which the lesson by hand holds for the class.
          unavailable: [{ kind: 'teacher', key: 'Ylva', day: 1, start: '09:00', end: '18:00' }, ...[2, 3, 4, 5].map((weekday) => ({ kind: 'teacher' as const, key: 'Ylva', day: weekday, start: '07:00', end: '18:00' }))],
        }),
      );
      await requirement(b, 'Matematik', 'Zebulon', 1);
      await requirement(b, 'Svenska', 'Ylva', 1);
      const hand = async () => (await q<{ at: string }>(`SELECT "dayOfWeek" || ' ' || to_char("startTime", 'HH24:MI') AS at FROM "MasterLessons" WHERE id = $1`, [b.lessonId.get('hand')]))[0]!.at;
      await publications.legacyPublish({ academicYearId: b.year, fromDate: FROM }, b.caller);
      await reach.acknowledge(b.caller, b.year);
      const runId = await run(b.year, b.caller, true);
      assert.equal((await latest(b.year, b.caller)).moved, 1);
      assert.notEqual(await hand(), '1 08:00', 'the run moved the lesson');
      sent.length = 0;
      const result = await service.undo(runId, {}, b.caller);
      assert.equal(await hand(), '1 08:00');
      assert.ok((result.calendar?.moved ?? 0) > 0, JSON.stringify(result.calendar));
      assert.ok(sent.length > 0, 'a notice was sent');
    });

    await check('(aa-c) a change after the run that writes no line in the change log: not undoable, and nobody is named', async () => {
      const c = await plant(owner, `${SLUG}-c`, school({}));
      await requirement(c, 'Matematik', 'Zebulon', 2);
      await run(c.year, c.caller);
      // The lessons' room goes to null by the foreign key: the board's week is another, and no log line says so.
      await q(`DELETE FROM "Rooms" WHERE id = $1`, [c.roomId.get('R1')]);
      const after = await latest(c.year, c.caller);
      assert.equal(after.canUndo, false);
      assert.deepEqual(after.changed, { at: null, by: null });
    });
  } finally {
    for (const each of ['a', 'b', 'c']) await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [`${SLUG}-${each}`]);
    await owner.end();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('undo-everything in Direkt probe passed');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
