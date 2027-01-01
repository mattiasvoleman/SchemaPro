/**
 * Lägg det som går (E7a), through the real services against a real database, as the API role under RLS:
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-lagg-det-som-gar.ts
 *
 * The school is the högstadium of scripts/fixtures/hogstadium-week.ts (six classes with two letters: parallel blocks, shared specialist rooms, a teacher's
 * closed hour), laid by a randomised greedy; lessons of the classes are taken out, which makes their bricks, and the fill puts them back.
 *
 *   (fp-a) a proposal writes nothing (no lesson, no version, no log row), says how many of the bricks asked about fitted and which did not, and names no one;
 *   (fp-b) every lesson it lays is one the judge lets through as a hand edit would be asked, with the lessons it laid before it standing (checked in the
 *          database after Ta in, against every rule, for every lesson it wrote), in a room the generator's rule allows, and none is given an exemption;
 *   (fp-c) Ta in writes exactly the proposal as locked lessons of the school's own, after a version, and no lesson that stood has moved or changed room;
 *   (fp-d) a grundschema that has changed since the proposal is refused (409 BOARD_FILL_STALE) and nothing is written, no version either;
 *   (fp-e) the scopes ask for what they name: marked bricks, a class, a year, the school; a brick named that is not one of the tray's is stale;
 *   (fp-f) a brick whose teacher is closed all week is left, "not laid by this" (NO_FREE_START), and the answer never says it cannot be laid;
 *   (fp-g) Direkt: a parked lesson with calendar rows among the bricks, in a published period the school has not answered about: laid back on another place, or on its
 *          own place with a row that has come apart from it, Ta in is refused with DIRECT_REACH_UNANSWERED and writes nothing (no lesson moved, no version kept), and
 *          once the school has answered it goes; laid back on its own place with rows that agree with it nothing reaches a family, so nothing is asked and no row written
 *          (E9, beslutet ~17:40: a change that changes no row asks nothing; one that changes a row does);
 *   (fp-h) the proposal's time over 12, 60 and every brick of the school, with the load beside it;
 *   (fp-i) two Ta in at once, for two classes of one teacher whose only free hour is one: the second is refused (SCHEDULE_BUSY) while the first is open, and the
 *          teacher and the room are in one place when both are done (review g517);
 *   (fp-j) a school with a group that replaces a subject (a språkval): a proposal over a year whose class and group lessons are all bricks answers, and does not
 *          die on the id of a lesson the fill itself laid;
 *   (fp-k) parked lessons that stand for two classes are judged with the other class, so that Ta in takes in what the proposal said fitted;
 *   (fp-l) a teacher with a limit on the post: the proposal records the read of the post (EMPLOYMENT), as Möjliga tider does;
 *   (fp-m) a brick whose every room is shut all week while the teacher and the class are free is left for want of a room (NO_ROOM), one whose teacher is shut is left
 *          for want of a time (NO_FREE_START), and a room that opens takes it (g517 L-1);
 *   (fp-n) Ta in tells the staff room once, naming every lesson it wrote, after they have committed, and a refused Ta in tells nobody (g520's note);
 *   (fp-o) the SQL statements of a proposal of one and of three bricks and of a Ta in of one and of three lessons, pinned (g517 L-5);
 *   (fp-p) the school's LOCK rules for rooms are half of the generator's rule for a room (g524 M-1): with Matematik locked to two classrooms the proposal and what
 *          Ta in writes are in those and in no other, a Ta in that names a room the rule leaves out is refused (BOARD_ROOM_NOT_ALLOWED, LOCK) and writes nothing,
 *          and when both rooms are shut the brick is left for want of a room (NO_ROOM) though other rooms are free;
 *   (fp-q) a parked lesson that stands for two classes of different years is held, by Ta in, to the needs the proposal chose its room for: a LOCK rule for the
 *          first class's year does not reach a lesson of both years, so the room the proposal chose is not refused with LOCK (g528 L-3);
 *   (fp-r) a LOCK rule that names only a room too small for the class leaves the brick no room at all: it is left as LOCK_NO_ROOM, not laid "Utan sal", and the
 *          other subjects are laid as before (g528 L-4);
 *   (fp-s) "får flytta" (E7a PR 2): a brick whose only free hour is held by one lesson of its class is left as it is without the choice, and with it is laid by moving that
 *          lesson to a free place; the proposal writes nothing; Ta in writes the lesson moved (locked) and the brick under one version; a locked lesson is never moved; and
 *          a Ta in that names a lesson the generation keeps is refused as stale and writes nothing;
 *   (fp-x) the Ångra of a round (g689 F1): the restore of a Ta in's version, sent with what the Ta in answered as `after`, goes only while the year holds that. Two
 *          rounds are taken back in turn, the last first; the first of them is refused (RESTORE_CHANGED_SINCE) while the second stands, and after a lesson has been
 *          changed, given a named pupil or removed since; a stamp alone is no change;
 *   (fp-y) no Ta in while a Generera of the year goes (g697): 409 BOARD_FILL_GENERATE_RUNNING and nothing written, no version; a run whose lease has run out holds
 *          nothing off;
 *   (fp-aa) the two meet at the year's lock (g699), through the real start of Generera: a start under a Ta in that holds past 5 s is 409 SCHEDULE_BUSY and inserts no run, a
 *          start that waits for a short Ta in has its run read the grundschema as the Ta in left it, a Ta in beside the run that start inserted is refused, and a hand edit
 *          beside it goes in, a start beside a hand edit that holds the year does not wait for it, and a start and a start of schemaförslag take the two locks in one order.
 *   (fp-z) parallel blocks as cards (E7c): a block with every lesson out is proposed as cards (a lesson for each post at one time, a room each), taken in whole and
 *          locked, and nothing of it is left on the tray.
 *   (fp-ab) the dearest Ta in with cards (g698): 160 bricks of which 135 are the lessons of eighteen parked blocks that name three pupils each, the statements a lesson
 *          they cost and the seconds they take at 20 ms against the time Ta in is given.
 *   (fp-ac) Lås upp omgången (E13): the lessons a Ta in laid, handed to the engine: unlocked and the machine's, after a version ("Före överlämning till motorn"), a line in
 *          the change log for each, nothing moved, and from then on the lessons Generera replaces (generatedMastersWhere) and no longer the lessons it keeps; handed over
 *          twice they are counted as already; a lesson with an exemption, one on the tray and one with another class are left, by name; a lesson gone is 409 BOARD_FILL_STALE
 *          and nothing is written; no hand-over while a Generera of the year goes (409 BOARD_RELEASE_GENERATE_RUNNING); and what "får flytta" reads as a wall changes with it
 *          (E13 c): the lessons of the Ta in are locked units to the swap search before the hand-over and loose ones after it.
 *   (fp-ad) the same, what (fp-ac) does not hold (review g715): another school's lessons and year, another year of the school; three hand-overs at once (one version, one line a lesson,
 *          the year's lock); who the log names; the staff room told; the version restored puts the flags back on the same lessons.
 *   (fp-ae) the groups of a subject in a year with pupils from two classes (E14): proposed at one time, a room each, no block, taken in whole and locked.
 *   (fp-ah) what stands in the way is said of the school as the proposal leaves it (E15): a brick the proposal laid holds a time of one it left, and is said as a brick of the proposal.
 *   (fp-ai) what a lesson in the way holds, read from the database (E15): a room the subject's LOCK rule leaves as the only one, and a teacher who stands as a co-teacher.
 *   (fp-ag) a chain of two moves (E15): the lesson in the brick's one hour can only go where a second stands, which goes to a free place; Ta in writes the second first, and nothing clashes.
 *   (fp-aj) to (fp-al) the class's lunch break (L1): rounds with the hand-over, the chain and the passes take no class's last break, counting every lesson on the board; a Ta in that
 *     would take one is refused; and the publish check counts what an independent count does, WARN until the school chooses and REFUSE when it has.
 *   (fp-am) and (fp-an) a person's own move that takes the break only in the week as it stands goes through and is told the class and the day; one Generera would be refused for is
 *     refused; and of two moves side by side that together take a break, one is told in every round.
 *
 * PROBE_ONLY=(fp-n) runs the checks whose label has the text: the ones from (fp-i) on each have a school of their own, and so a quicker turn.
 *
 * A school of its own (slug probe-lagg-det-som-gar), dropped at the start and at the end.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { execSync } from 'node:child_process';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { BoardFillService, applyTimeoutMs, type FillProposal } from '../../src/board-fill/board-fill.service';
import { FillReleaseService } from '../../src/board-fill/fill-release.service';
import { readSwapData } from '../../src/swaps/swap-snapshot';
import { SwapContext } from '../../src/swaps/swap-context';
import { FILL_MAX_BRICKS, FILL_MAX_WRITES } from '../../src/board-fill/dto/fill.dto';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { judgeLessons } from '../../src/calendar/lesson-judge';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { grundschemaState } from '../../src/calendar/grundschema-state';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { OptimizationJobsService } from '../../src/optimization/optimization-jobs.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';
import { seedHogstadium } from '../fixtures/hogstadium-week';

const EXTRA_SLUGS = ['i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'aa', 'ab', 'ac', 'ad', 'ae', 'af', 'ag', 'ah', 'ai', 'aj', 'ak', 'al', 'am', 'an'].map((letter) => `probe-lagg-det-som-gar-${letter}`);

const SLUG = 'probe-lagg-det-som-gar';
/** (fp-z)'s school, of its own. */
const BLOCK_SLUG = `${SLUG}-block`;
/** (fp-ab)'s school, of its own. */
const BLOCK_NAMED_SLUG = `${SLUG}-block-named`;
/** (fp-ae)'s school, of its own. */
const UNIT_SLUG = `${SLUG}-unit`;

/**
 * (fp-o): the SQL statements the new roads send, counted at pg's Client.query (BEGIN, set_config and COMMIT included), in the school of the fixture with two
 * classes. Like the adapter probe's (z) for the hand edit's roads, a read added to a road moves its number, and the number is written here with the reason.
 * A proposal costs its reads (the tray, the world, the other school's holds, the rosters) once and then a judge's read-set for each brick laid, and a Ta in its
 * locks, the tray, the version and then what a hand edit of a lesson costs (createIn), for each lesson.
 */
const EXPECTED_STATEMENTS: Record<string, number> = {
  // The proposal's reads once (the tray, the year, the rosters, the board's facts, the other schools' holds, the school's LOCK rules for rooms, the basis) and some for each
  // brick the judge is asked about. Counted on the first start tried, so that a start the judge refuses does not move the pin.
  // A BATCH FOR THE PROPOSAL (write-batch.ts, judgeLaid and propose): what no brick can change (the weekday's facts, the other schools' holds, the year's numbering) is read once, and the year's groups
  // are told to it from the snapshot, so a proposal of one brick costs what it did and one of three costs 68 against 86 (the board's facts are read once for the whole week, not once for each weekday:
  // 82 with a read for each weekday; 40 bricks in this school: some 90 against 423).
  // One more than before the class's lunch break was asked (class-lunch.ts): the school's lunch rule (LunchSetting) is read once for the proposal, and this school has none, so nothing else
  // of it is read. A school WITH a lunch rule reads, once more for the proposal, its classes, the lessons Generera keeps on the weekdays asked, the meals it placed and who sits in
  // which group; the pin is of the school without, as the other pins are.
  // One more since L2a: the school's rasts, read once in the snapshot the proposal is made from (swap-snapshot.ts) and handed to the judge with the warmed reads
  // (FillReads.warm), not once for each brick. "Max lektioner per dag" stands on the lunch setting's row and costs no statement of its own.
  // One more since L2b: the fixture has an ämnesfördelning and teachers' limits, which the board holds, and both count a förläggning with a room that is not written in yet: the year's are read
  // once in the snapshot (swap-snapshot.ts). A school with a lunch rule or a day cap read them already, and one with none of the four reads nothing.
  'propose 1 brick': 68,
  'propose 3 bricks': 70,
  // Ta in: the mode, the year's lock, the post's lock, the tray read under them, the basis, the version, the school's LOCK rules for rooms (once, whatever the number
  // of lessons: the same rules go to the question each lesson's room is asked) and then the write of each lesson through the tray (writeBrick, which is createIn): 39 or
  // 40 for a lesson in a room (79 for the two more), against 27 for the hand edit's POST of one in (z) of the adapter probe. A read added to a lesson's write or to the
  // tray moves both numbers; a read of the LOCK rules in each lesson's write would have made the three lessons 151.
  // Also one more, for the same read: the lunch rule is read once for the transaction (lunch-break-reads.ts readsOfTransaction), not once for each lesson written, which would have been 152.
  //
  // VÄG A (write-batch.ts): the transaction of a Ta in keeps what no lesson it writes can change, and the year's lessons as it changes them, so that the first lesson costs two more than before (73
  // against 71: the year's lessons and its posts are read once, for the whole Ta in) and the next two some 15 each and not 39.5: 150 became 104 to 109. The three lessons are not pinned to one number
  // as the one is, because what a lesson costs now depends on what the lessons before it have read (a class, a subject, a room that is new to the Ta in costs its first read): TA_IN_THREE_LESSONS
  // is the range. A hand edit has no memory and sends what it always sent: (z) of the adapter probe and projected-rosters.budget.spec.ts say so.
  // 74 since E7c: one statement more a Ta in, after its last write, reads what it left the year as (grundschema-state.ts), which its Ångra sends back.
  // 75 since g697: and one before its first, the year's runs of Generera, beside which no Ta in writes.
  // 76 since L2a: the school's rasts, read once for the transaction and not once for each lesson written.
  // 77 since L2b: the fixture has an ämnesfördelning, so a Ta in whose writes warned of nothing counts the year's förläggningar with a room (week-rules-of-a-write.ts). None here, and the week is not read.
  // 78 since V2b2b: and one more before its first, the year's handovers, between whose steps no Ta in writes either.
  'Ta in 1 lesson': 78,
};
/**
 * The three lessons of the Ta in of (fp-o), Väg A: 104 to 109 statements measured on lessons of different classes, subjects and rooms (the hand edit's road was 150). The board's facts
 * are now read once for the week in a Ta in too (lesson-judge.ts), so the three lessons cost 94 to 98 where they cost 112 with a read for each weekday; 85 to 116 held.
 */
const TA_IN_THREE_LESSONS = { min: 85, max: 116 };
/**
 * Holds every COMMIT the API role sends back by `ms` while `body` runs. A staff-room telling made from inside the transaction (before its COMMIT) would then stand
 * a clear `ms` ahead of the commit, whatever the order two connections' statements happen to reach Postgres in: a read of the owner's, made when the telling is made,
 * finds none of the lessons (g523: without the hold the check below let a telling before the COMMIT through in one run of five).
 */
async function withCommitHeldBack<T>(ms: number, body: () => Promise<T>): Promise<T> {
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: { user?: string }, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    if (this.user === 'app_authenticated' && typeof text === 'string' && /^\s*COMMIT\s*$/i.test(text)) {
      return new Promise((resolve, reject) => setTimeout(() => (query as (...a: unknown[]) => Promise<unknown>).apply(this, args).then(resolve, reject), ms));
    }
    return query.apply(this, args);
  };
  try {
    return await body();
  } finally {
    prototype.query = query;
  }
}

/** Every statement pg sends while `body` runs, counted at Client.query: what reaches Postgres (the adapter probe's helper of the same name). */
async function statementsDuring(body: () => Promise<unknown>): Promise<string[]> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push(String(text).replace(/\s+/g, ' ').trim().slice(0, 120));
    return query.apply(this, args);
  };
  try {
    await body();
  } finally {
    prototype.query = query;
  }
  return sent;
}

const uptime = (): string => execSync('uptime').toString().trim().replace(/^.*load averages?: /, 'load ');

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const sent: string[] = [];
  // What the staff room is told, in order, and how many of the lessons it names stood committed at the moment it was told (a read by the owner, on a connection
  // of its own, sees only what has committed).
  const told: Array<{ schoolId: string; options: { draft?: boolean; lessonIds?: readonly string[] } | undefined; committed: Promise<number> }> = [];
  const realtime = {
    notifyMasterTimetableChanged: (schoolId: string, options?: { draft?: boolean; lessonIds?: readonly string[] }) => {
      const ids = options?.lessonIds ?? [];
      const committed = ids.length === 0 ? Promise.resolve(0) : owner.query<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [ids]).then((result) => Number(result.rows[0]!.n));
      told.push({ schoolId, options, committed });
    },
  } as never;
  // The people of every class are the same one person here, so that a notice written lesson by lesson and one written once for all can be told apart by their number.
  const family = randomUUID();
  const notifications = {
    childrenToName: async () => new Map(),
    recipientsForLessons: async () => [family],
    recipientsPerLesson: async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => [family]),
    // `sent` is what the FAMILY is told: the lessons' teachers are told of a change too (teacher-notices.ts), and that notice is not one of the classes'.
    notifyUsers: async (_tx: unknown, input: { type: string; userIds: string[] }) => {
      if (input.type !== 'SCHEDULE_CHANGED' || input.userIds.includes(family)) sent.push(input.type);
      return 1;
    },
  } as never;
  const masters = new MasterLessonsService(api, realtime, notifications);
  const tray = new BoardTrayService(api, masters);
  const versions = new ScheduleVersionsService(api, notifications as never);
  const possible = new PossibleTimesService(api, masters);
  const fill = new BoardFillService(api, tray, masters, possible, versions);
  fill.budgetMs = 120_000; // a probe on a loaded host is given all the time it needs: a failure of the host is no answer
  const calendar = new CalendarService(api);
  const publications = new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
  const reach = new DirectReachService(api);

  let failures = 0;
  // PROBE_ONLY=fp-n runs the checks whose label has it (the ones in a school of their own: the first ones lean on each other's rows), for a quicker turn.
  const only = process.env['PROBE_ONLY'];
  const check = async (label: string, body: () => Promise<void>) => {
    if (only && !label.includes(only)) return;
    try {
      await body();
      console.log(`  ok  ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`  FAIL  ${label}\n        ${error instanceof Error ? (error.stack ?? error.message).replace(/\n/g, '\n        ') : String(error)}`);
    }
  };
  const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
  const refusal = async (promise: Promise<unknown>): Promise<{ status: number; code?: string; reason?: string }> => {
    try {
      await promise;
    } catch (error) {
      assert.ok(error instanceof HttpException, `not an HttpException: ${String(error)}`);
      const body = error.getResponse() as { code?: string; params?: { reason?: string } };
      return { status: error.getStatus(), code: body.code, reason: body.params?.reason };
    }
    throw new Error('the write was not refused');
  };

  try {
    const seeded = await seedHogstadium(owner, { slug: SLUG, letters: 'AB', pupils: 12 });
    const school = seeded.school;
    const year = seeded.year;
    const admin: AuthenticatedUser = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false };

    const classIds = new Set(seeded.classes.map((entry) => entry.id));
    const counts = async () => ({
      lessons: Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]))[0]!.n),
      versions: Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [year]))[0]!.n),
      log: Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE "schoolId" = $1`, [school]))[0]!.n),
    });
    const standing = async () =>
      (await q<{ id: string; dayOfWeek: number; startTime: string; roomId: string | null; isLocked: boolean; exemptFrom: string[] }>(`SELECT id, "dayOfWeek", "startTime"::text, "roomId", "isLocked", "exemptFrom" FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [year]));
    /** Takes `count` of the classes' own lessons out of the grundschema (the owner deletes them: they become bricks). */
    const takeOut = async (count: number, seed: number): Promise<string[]> => {
      const own = (await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[]) ORDER BY md5(id::text || $3::text)`, [year, [...classIds], String(seed)])).slice(0, count).map((row) => row.id);
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [own]);
      return own;
    };
    const keysOf = (proposal: FillProposal) => [...proposal.placed.map((entry) => entry.key), ...proposal.left.map((entry) => entry.key)].sort();
    const itemsOf = (proposal: FillProposal) =>
      proposal.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: `${String(Math.floor(entry.startMinutes / 60)).padStart(2, '0')}:${String(entry.startMinutes % 60).padStart(2, '0')}`, roomId: entry.roomId }));

    await check('(fp-a) a proposal writes nothing, accounts for every brick it was asked about, and names no one', async () => {
      await takeOut(12, 1);
      const before = await counts();
      const started = Date.now();
      const proposal = await fill.propose({ academicYearId: year, scope: 'SCHOOL' }, admin);
      console.log(`        (fp-a) ${proposal.placed.length} of ${proposal.asked} laid in ${Date.now() - started} ms; ${uptime()}`);
      assert.deepEqual(await counts(), before, 'nothing was written');
      assert.equal(proposal.answeredBy, 'FILL');
      assert.ok(proposal.asked >= 12, 'the twelve lessons taken out are bricks (the blocks\' bricks are asked about too and left as blocks)');
      assert.equal(proposal.placed.length + proposal.left.length, proposal.asked, 'every brick is laid or left');
      assert.ok(proposal.placed.length >= 10, `the greedy puts back most of twelve: ${proposal.placed.length}`);
      assert.match(proposal.basis, /^[0-9a-f]{32}$/);
      assert.deepEqual(proposal.moved, []);
      for (const entry of proposal.left) assert.ok(['NO_FREE_START', 'NO_ROOM', 'JUDGE', 'TIME', 'BLOCK', 'NO_TEACHER'].includes(entry.reason), `a reason that says "not laid": ${entry.reason}`);
      assert.doesNotMatch(JSON.stringify(proposal), /firstName|lastName|email|går inte|cannot be laid|impossible/i);
    });

    await check('(fp-b, fp-c) Ta in writes exactly the proposal as locked lessons after a version, every one is let through by the judge, and nothing that stood moved', async () => {
      const proposal = await fill.propose({ academicYearId: year, scope: 'SCHOOL' }, admin);
      const before = await counts();
      const stood = await standing();
      const applied = await fill.apply({ academicYearId: year, basis: proposal.basis, items: itemsOf(proposal) }, admin);
      const after = await counts();
      assert.equal(after.lessons - before.lessons, proposal.placed.length, 'one lesson written for each lesson proposed');
      assert.equal(after.versions - before.versions, 1, 'one version, before the write');
      assert.equal(applied.laid.length, proposal.placed.length);
      const version = (await q<{ lessonCount: number; id: string }>(`SELECT "lessonCount", id FROM "ScheduleVersions" WHERE id = $1`, [applied.versionId]))[0]!;
      assert.equal(version.lessonCount, before.lessons, 'the version holds the grundschema as it was before the first write');
      const now = new Map((await standing()).map((row) => [row.id, row]));
      for (const row of stood) assert.deepEqual(now.get(row.id), row, 'a lesson that stood is as it was');
      const written = applied.laid.map((entry) => now.get(entry.lessonId)!);
      assert.ok(written.every((row) => row.isLocked && row.exemptFrom.length === 0), 'locked, and no exemption given');
      // Where each lesson stands is where the proposal put it: the day, the clock and the room. The judge letting a lesson through (below) says nothing of where it was
      // put, so a Ta in that wrote every lesson without its room, or an hour off, passed every check here but the number of statements it sent (g523).
      const proposed = new Map(itemsOf(proposal).map((item) => [item.key, item]));
      assert.ok(proposal.placed.some((entry) => entry.roomId !== null), 'the proposal puts lessons in rooms, which is what this compares');
      for (const entry of applied.laid) {
        const item = proposed.get(entry.key)!;
        const row = now.get(entry.lessonId)!;
        assert.deepEqual([row.dayOfWeek, row.startTime.slice(0, 5), row.roomId], [item.dayOfWeek, item.startTime, item.roomId], `the lesson of ${entry.key} stands where the proposal put it`);
      }
      // The judge's word on each lesson written, as a fresh hand edit, with every other lesson (the fill's too) in the database.
      const rows = await q<{ id: string; studentGroupId: string; subjectId: string; teacherId: string | null; coTeacherId: string | null; roomId: string | null; dayOfWeek: number; start: number; end: number; recurrence: 'ALL_WEEKS' }>(
        `SELECT id, "studentGroupId", "subjectId", "teacherId", "coTeacherId", "roomId", "dayOfWeek", extract(hour from "startTime")*60 + extract(minute from "startTime") AS start, extract(hour from "endTime")*60 + extract(minute from "endTime") AS "end", recurrence FROM "MasterLessons" WHERE id = ANY($1::uuid[])`,
        [applied.laid.map((entry) => entry.lessonId)],
      );
      await api.withRls(admin, async (tx) => {
        const verdicts = await judgeLessons(
          tx,
          masters,
          { academicYearId: year, schoolId: school, basis: { kind: 'CURRENT' }, gradeNumbering: 'NIOARIG' },
          rows.map((row) => ({
            lesson: { id: row.id, studentGroupId: row.studentGroupId, subjectId: row.subjectId },
            candidate: { dayOfWeek: row.dayOfWeek, startMinutes: Number(row.start), endMinutes: Number(row.end), teacherId: row.teacherId, coTeacherId: row.coTeacherId, roomId: row.roomId, recurrence: row.recurrence },
            stands: null,
            excludeIds: [row.id],
          })),
        );
        const refused = verdicts.flatMap((verdict, index) => (verdict.ok ? [] : [`${rows[index]!.id}: ${verdict.refusals.map((r) => r.reason).join(',')}`]));
        assert.deepEqual(refused, [], 'every lesson the fill laid is one the judge lets through');
      });
      // The tray is what was left.
      const trayAfter = await tray.trayOfYear(year, undefined, admin);
      assert.equal(trayAfter.bricks.filter((brick) => classIds.has(brick.studentGroupId) && brick.cannotPlace === null).length, proposal.left.filter((entry) => entry.reason !== 'BLOCK' && entry.reason !== 'NO_TEACHER' && classIds.has(entry.studentGroupId)).length, 'the bricks left on the tray are the ones the fill left');
    });

    await check('(fp-d) a grundschema that changed since the proposal is refused, and nothing is written', async () => {
      await takeOut(6, 2);
      const proposal = await fill.propose({ academicYearId: year, scope: 'SCHOOL' }, admin);
      assert.ok(proposal.placed.length > 0);
      // Somebody moves a lesson, then the proposal is taken in.
      const [mover] = await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isParked" = false ORDER BY id LIMIT 1`, [year]);
      await owner.query(`UPDATE "MasterLessons" SET "updatedAt" = now() + interval '1 second' WHERE id = $1`, [mover!.id]);
      const before = await counts();
      const refused = await refusal(fill.apply({ academicYearId: year, basis: proposal.basis, items: itemsOf(proposal) }, admin));
      assert.deepEqual([refused.status, refused.code], [409, 'BOARD_FILL_STALE']);
      assert.deepEqual(await counts(), before, 'no lesson, no version, no log row');
    });

    await check('(fp-e) the scopes ask for what they name', async () => {
      const bricks = (await tray.trayOfYear(year, undefined, admin)).bricks;
      const ofClass = bricks.filter((brick) => classIds.has(brick.studentGroupId));
      assert.ok(ofClass.length >= 3, 'a few bricks of the classes are on the tray');
      const one = ofClass[0]!;
      const classAsked = await fill.propose({ academicYearId: year, scope: 'CLASS', studentGroupId: one.studentGroupId }, admin);
      assert.deepEqual(keysOf(classAsked), bricks.filter((brick) => brick.studentGroupId === one.studentGroupId).map((brick) => `${brick.postId}|${brick.teacherId ?? '-'}|${brick.minutes}|${brick.nth}`).sort());
      const marked = await fill.propose({ academicYearId: year, scope: 'BRICKS', bricks: ofClass.slice(0, 2).map((brick) => ({ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth })) }, admin);
      assert.equal(marked.asked, 2);
      const grade = seeded.classes.find((entry) => entry.id === one.studentGroupId)!.grade;
      const gradeAsked = await fill.propose({ academicYearId: year, scope: 'GRADE', gradeLevel: grade }, admin);
      assert.ok(gradeAsked.asked >= classAsked.asked, 'the year holds the class');
      assert.equal((await fill.propose({ academicYearId: year, scope: 'GRADE', gradeLevel: 12 }, admin)).asked, 0, 'a year nobody is in has no bricks');
      const school_ = await fill.propose({ academicYearId: year, scope: 'SCHOOL' }, admin);
      assert.ok(school_.asked >= gradeAsked.asked);
      const wrongNth = await refusal(fill.propose({ academicYearId: year, scope: 'BRICKS', bricks: [{ postId: one.postId, teacherId: one.teacherId, minutes: one.minutes, nth: 99 }] }, admin));
      assert.deepEqual([wrongNth.status, wrongNth.code], [409, 'BOARD_FILL_STALE']);
    });

    await check('(fp-f) a brick whose teacher is closed all week is left as "not laid by this"', async () => {
      const [target] = (await tray.trayOfYear(year, undefined, admin)).bricks.filter((brick) => classIds.has(brick.studentGroupId) && brick.teacherId !== null);
      assert.ok(target, 'a brick with a teacher');
      for (const day of [1, 2, 3, 4, 5]) {
        await owner.query(
          `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'TEACHER', $2, $3, '07:00', '18:00', 'UNAVAILABLE', now())`,
          [school, target.teacherId, day],
        );
      }
      const proposal = await fill.propose({ academicYearId: year, scope: 'BRICKS', bricks: [{ postId: target.postId, teacherId: target.teacherId, minutes: target.minutes, nth: target.nth }] }, admin);
      assert.deepEqual([proposal.asked, proposal.placed.length, proposal.left.map((entry) => entry.reason)], [1, 0, ['NO_FREE_START']]);
      await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1 AND "userId" = $2 AND "startTime" = '07:00'`, [school, target.teacherId]);
    });

    await check('(fp-h) every lesson of the classes taken out and put back, a class at a time: the whole school is over what a proposal holds and is refused before anything is laid, and every brick is accounted for', async () => {
      const gone = await takeOut(100_000, 3);
      // A school of three letters (nine classes) with every lesson out is more bricks than a Ta in is given the time for when the database is 20 ms away (FILL_MAX_BRICKS): refused, with the figures flat.
      const big = await seedHogstadium(owner, { slug: EXTRA_SLUGS[12]!, letters: 'ABC', pupils: 8 });
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [big.year]);
      const standing = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [big.year]))[0]!.n);
      const before = await standing();
      const over = await fill.propose({ academicYearId: big.year, scope: 'SCHOOL' }, { authId: big.adminAuth, role: Role.SCHOOL_ADMIN, userId: big.admin, schoolId: big.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false }).then(
        () => null,
        (error: unknown) => (error instanceof HttpException ? { status: error.getStatus(), body: error.getResponse() as { code?: string; params?: { asked?: number; max?: number } } } : Promise.reject(error)),
      );
      assert.ok(over !== null, 'the whole school was not refused');
      assert.deepEqual([over.status, over.body.code, over.body.params?.max], [400, 'BOARD_FILL_TOO_MANY', FILL_MAX_BRICKS]);
      // The bricks it counts are those the tray can lay, more than a proposal holds.
      assert.ok((over.body.params?.asked ?? 0) > FILL_MAX_BRICKS, `asked ${over.body.params?.asked}`);
      assert.equal(await standing(), before, 'nothing was written');
      let laid = 0;
      for (const entry of seeded.classes) {
        const started = Date.now();
        const proposal = await fill.propose({ academicYearId: year, scope: 'CLASS', studentGroupId: entry.id }, admin);
        const elapsed = Date.now() - started;
        console.log(`        (fp-h) ${entry.name}: ${proposal.placed.length} of ${proposal.asked} bricks laid, in ${elapsed} ms (probe ${proposal.stats.probeMs} ms, worlds ${proposal.stats.worldMs} ms in ${proposal.stats.worlds}, cost ${proposal.stats.costMs} ms, judge ${proposal.stats.judgeMs} ms); ${uptime()}`);
        assert.equal(proposal.placed.length + proposal.left.length, proposal.asked);
        const taking = Date.now();
        const applied = await fill.apply({ academicYearId: year, basis: proposal.basis, items: itemsOf(proposal) }, admin);
        console.log(`        (fp-h) Ta in of ${applied.laid.length} lessons in ${Date.now() - taking} ms; ${uptime()}`);
        assert.equal(applied.laid.length, proposal.placed.length);
        laid += proposal.placed.length;
      }
      assert.ok(laid >= gone.length * 0.8, `most of the school's classes are laid again from nothing: ${laid} of ${gone.length}`);
    });

    await check('(fp-g) Direkt: a parked lesson with calendar rows laid back on another place, or on its own place with rows that have come apart, is asked about first; on its own place with rows that agree it is not', async () => {
      // A published period, then three lessons of one class parked with their rows standing (the way a park leaves them). Chosen by what they are (the first lessons of
      // the class's week), not by id. A year of three weeks and a half in 2096: every day of it lies ahead, and the publication writes a few hundred rows.
      await owner.query(`UPDATE "AcademicYears" SET "startDate" = '2096-08-13', "endDate" = '2096-09-06' WHERE id = $1`, [year]);
      await publications.legacyPublish({ academicYearId: year, fromDate: '2096-08-13' }, admin);
      const chosen = await q<{ id: string; dayOfWeek: number; startTime: string; endTime: string; roomId: string | null; teacherId: string }>(
        `SELECT id, "dayOfWeek", "startTime"::text AS "startTime", "endTime"::text AS "endTime", "roomId", "teacherId" FROM "MasterLessons"
          WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "isParked" = false AND "teacherId" IS NOT NULL ORDER BY "dayOfWeek", "startTime", id LIMIT 3`,
        [year, seeded.classes[0]!.id],
      );
      assert.equal(chosen.length, 3);
      const [onItsPlace, comeApart, elsewhere] = chosen as [(typeof chosen)[number], (typeof chosen)[number], (typeof chosen)[number]];
      await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = ANY($1::uuid[])`, [chosen.map((entry) => entry.id)]);
      const rowsOf = async (id: string) => (await q<{ id: string; d: string; startsAt: string }>(`SELECT id, "date"::text AS d, "startsAt"::text AS "startsAt" FROM "CalendarLessons" WHERE "masterLessonId" = $1 ORDER BY "date"`, [id]));
      for (const entry of chosen) assert.ok((await rowsOf(entry.id)).length > 0, 'a parked lesson still has calendar rows');
      /** What the proposal says for the lesson, and the items that lay it where it stood (or where the proposal says). */
      const proposalFor = async (entry: { id: string }) => {
        const brick = (await tray.trayOfYear(year, undefined, admin)).bricks.find((candidate) => candidate.lessonId === entry.id);
        assert.ok(brick, 'the parked lesson is a brick');
        const proposal = await fill.propose({ academicYearId: year, scope: 'BRICKS', bricks: [{ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth }] }, admin);
        assert.equal(proposal.placed.length, 1);
        return proposal;
      };
      const whereItStood = (entry: (typeof chosen)[number], proposal: FillProposal) => [
        { key: proposal.placed[0]!.key, dayOfWeek: entry.dayOfWeek, startTime: entry.startTime.slice(0, 5), roomId: entry.roomId },
      ];
      const stateOf = async (id: string) => (await q<{ isParked: boolean; isLocked: boolean }>(`SELECT "isParked", "isLocked" FROM "MasterLessons" WHERE id = $1`, [id]))[0]!;

      // (1) Laid back where it stood, rows that agree with it: nothing reaches a family, so the school that has not answered is not asked, and no row is written.
      {
        const proposal = await proposalFor(onItsPlace);
        const rowsBefore = JSON.stringify(await rowsOf(onItsPlace.id));
        const applied = await fill.apply({ academicYearId: year, basis: proposal.basis, items: whereItStood(onItsPlace, proposal) }, admin);
        assert.equal(applied.laid.length, 1, 'it is laid back without a question');
        assert.equal((await stateOf(onItsPlace.id)).isParked, false);
        assert.equal(JSON.stringify(await rowsOf(onItsPlace.id)), rowsBefore, 'and no calendar row was written');
      }

      // (2) Laid back where it stood, with one row that has come apart from it (an hour late: an earlier edit with propagate: false, or a change while it was parked):
      // the row is reached, so the school is asked, and nothing is written until it has answered.
      const late = (await rowsOf(comeApart.id))[2]!;
      await owner.query(`UPDATE "CalendarLessons" SET "startsAt" = "startsAt" + interval '1 hour', "endsAt" = "endsAt" + interval '1 hour' WHERE id = $1`, [late.id]);
      const lateStart = (await rowsOf(comeApart.id))[2]!.startsAt;
      assert.notEqual(lateStart, late.startsAt);
      {
        const proposal = await proposalFor(comeApart);
        const before = await counts();
        const refused = await refusal(fill.apply({ academicYearId: year, basis: proposal.basis, items: whereItStood(comeApart, proposal) }, admin));
        assert.deepEqual([refused.status, refused.code], [409, 'DIRECT_REACH_UNANSWERED']);
        assert.deepEqual(await counts(), before, 'no lesson, no version, no log row');
        assert.equal((await stateOf(comeApart.id)).isParked, true, 'the lesson is still on the tray');
        assert.equal((await rowsOf(comeApart.id))[2]!.startsAt, lateStart, 'and the row is as it was');
      }

      // (3) Laid back on another place (the teacher's hour of its own place is closed, so the proposal cannot choose it): asked, and nothing is written.
      await owner.query(
        `INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,$5,'UNAVAILABLE',now())`,
        [school, elsewhere.teacherId, elsewhere.dayOfWeek, elsewhere.startTime, elsewhere.endTime],
      );
      const rowsElsewhere = JSON.stringify(await rowsOf(elsewhere.id));
      {
        const proposal = await proposalFor(elsewhere);
        const item = itemsOf(proposal)[0]!;
        assert.ok(item.dayOfWeek !== elsewhere.dayOfWeek || item.startTime !== elsewhere.startTime.slice(0, 5), 'the proposal puts it on another place');
        const before = await counts();
        const refused = await refusal(fill.apply({ academicYearId: year, basis: proposal.basis, items: itemsOf(proposal) }, admin));
        assert.deepEqual([refused.status, refused.code], [409, 'DIRECT_REACH_UNANSWERED']);
        assert.deepEqual(await counts(), before, 'no lesson, no version, no log row');
        assert.equal((await stateOf(elsewhere.id)).isParked, true, 'the lesson is still on the tray');
        assert.equal(JSON.stringify(await rowsOf(elsewhere.id)), rowsElsewhere, 'the calendar rows have not moved');
      }

      // Once the school has answered, both go: the row that had come apart is carried back, and the lesson on another place takes its rows with it.
      await reach.acknowledge(admin);
      {
        const proposal = await proposalFor(comeApart);
        await fill.apply({ academicYearId: year, basis: proposal.basis, items: whereItStood(comeApart, proposal) }, admin);
        assert.equal((await stateOf(comeApart.id)).isParked, false);
        assert.notEqual((await rowsOf(comeApart.id))[2]!.startsAt, lateStart, 'the row that had come apart is carried back to the lesson\'s clock');
      }
      {
        const proposal = await proposalFor(elsewhere);
        sent.length = 0;
        const applied = await fill.apply({ academicYearId: year, basis: proposal.basis, items: itemsOf(proposal) }, admin);
        assert.equal(applied.laid.length, 1);
        // The families are told once, after the last write, by the one list the writes were given (g546 L-4): one notice for the one person, and the number says so.
        assert.deepEqual(sent.filter((type) => type === 'SCHEDULE_CHANGED'), ['SCHEDULE_CHANGED']);
        assert.equal(applied.told, 1);
        assert.deepEqual(await stateOf(elsewhere.id), { isParked: false, isLocked: (await stateOf(elsewhere.id)).isLocked });
        assert.notEqual(JSON.stringify(await rowsOf(elsewhere.id)), rowsElsewhere, 'and its rows went with it');
      }
      await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1 AND "userId" = $2 AND "dayOfWeek" = $3 AND "startTime" = $4`, [school, elsewhere.teacherId, elsewhere.dayOfWeek, elsewhere.startTime]);
    });

    // ---- review g517: each in a school of its own, so that nothing the checks above did is in the way. ----
    const adminOf = (school_: { adminAuth: string; admin: string; school: string }): AuthenticatedUser => ({ authId: school_.adminAuth, role: Role.SCHOOL_ADMIN, userId: school_.admin, schoolId: school_.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false });
    const takeOutOf = async (year_: string, groups: string[], count: number): Promise<string[]> => {
      const own = (await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[]) ORDER BY md5(id::text) LIMIT $3`, [year_, groups, count])).map((row) => row.id);
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [own]);
      return own;
    };
    const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

    await check('(fp-i) two Ta in at once, for two classes of one teacher with one free hour: the second is refused while the first is open, and the teacher is in one place', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[0]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const idh = seeded_.subjectIds.get('IDH')!;
      // 7A and 9A share their idrott teacher (the fixture gives four teachers six classes); one lesson of each is taken out, and the teacher is free in one hour only.
      const ownA = seeded_.lessons.filter((l) => l.groupId === seeded_.classes[0]!.id && l.subjectId === idh);
      const ownB = seeded_.lessons.filter((l) => l.groupId === seeded_.classes[4]!.id && l.subjectId === idh);
      let la = ownA[0]!;
      let lb = ownB[0]!;
      for (const x of ownA) for (const y of ownB) if (ownB.find((z) => z !== y)!.day !== x.day) [la, lb] = [x, y];
      assert.equal(la.teacherId, lb.teacherId);
      const hour = (8 + la.start) * 60;
      const busy = (await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "dayOfWeek" = $2 AND extract(hour from "startTime") = $3 AND id <> $4`, [seeded_.classes[4]!.id, la.day, 8 + la.start, lb.id])).map((row) => row.id);
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [[la.id, lb.id, ...busy]]);
      for (const day of [1, 2, 3, 4, 5]) {
        for (const [from, to] of day === la.day ? [['07:00', clock(hour)], [clock(hour + 60), '18:00']] : [['07:00', '18:00']]) {
          await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,$5,'UNAVAILABLE',now())`, [seeded_.school, la.teacherId, day, from, to]);
        }
      }
      const bricks_ = (await tray.trayOfYear(seeded_.year, undefined, admin_)).bricks;
      const ref = (brick: (typeof bricks_)[number]) => ({ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth });
      const pa = await fill.propose({ academicYearId: seeded_.year, scope: 'BRICKS', bricks: [ref(bricks_.find((x) => x.studentGroupId === seeded_.classes[0]!.id && x.subjectId === idh)!)] }, admin_);
      const pb = await fill.propose({ academicYearId: seeded_.year, scope: 'BRICKS', bricks: [ref(bricks_.find((x) => x.studentGroupId === seeded_.classes[4]!.id && x.subjectId === idh)!)] }, admin_);
      assert.equal(pa.placed.length + pb.placed.length, 2, 'both proposals have a place: the hour');
      assert.equal(pa.basis, pb.basis, 'made on one basis');
      // The first Ta in is held open after its write; the second is asked for meanwhile.
      let reached!: () => void;
      let release!: () => void;
      const reachedFirst = new Promise<void>((resolve) => (reached = resolve));
      const releaseFirst = new Promise<void>((resolve) => (release = resolve));
      const held = { withRls: (user: AuthenticatedUser, work: (tx: never) => Promise<unknown>) => (api as never as { withRls: (user: AuthenticatedUser, work: (tx: never) => Promise<unknown>, options: unknown) => Promise<unknown> }).withRls(user, async (tx) => { try { return await work(tx); } finally { reached(); await releaseFirst; } }, { timeoutMs: 60_000 }) } as unknown as PrismaService;
      const first = new BoardFillService(held, tray, masters, possible, versions);
      const itemsOf_ = (proposal_: FillProposal) => proposal_.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId }));
      const firstDone = first.apply({ academicYearId: seeded_.year, basis: pa.basis, items: itemsOf_(pa) }, admin_);
      await reachedFirst;
      const second = await refusal(fill.apply({ academicYearId: seeded_.year, basis: pb.basis, items: itemsOf_(pb) }, admin_));
      release();
      await firstDone;
      assert.equal(second.status, 409);
      assert.equal(second.code, 'SCHEDULE_BUSY');
      const there = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "teacherId" = $2 AND "dayOfWeek" = $3 AND extract(hour from "startTime") = $4`, [seeded_.year, la.teacherId, la.day, 8 + la.start]);
      assert.equal(Number(there[0]!.n), 1, 'the teacher has one lesson at the one hour');
      // And once the first has committed, the second one's proposal is stale and nothing is written.
      const stale_ = await refusal(fill.apply({ academicYearId: seeded_.year, basis: pb.basis, items: itemsOf_(pb) }, admin_));
      assert.deepEqual([stale_.status, stale_.code], [409, 'BOARD_FILL_STALE']);
      assert.equal((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n, '1', 'one version, the first one\'s: the refused ones left none');
    });

    await check('(fp-j) a school with a group that replaces a subject: the proposal answers, and the fill\'s own lessons never reach the database as ids', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[1]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const group = seeded_.blockGroups.find((entry) => entry.year === 0 && entry.kind === 'LANG')!;
      await owner.query(`UPDATE "StudentGroups" SET "replacesSubjectId" = $2 WHERE id = $1`, [group.groupId, seeded_.subjectIds.get('EN')!]);
      await owner.query(`UPDATE "TeachingRequirements" SET "blockId" = NULL WHERE "studentGroupId" = $1`, [group.groupId]);
      const sevens = seeded_.classes.filter((entry) => entry.grade === 7).map((entry) => entry.id);
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[])`, [seeded_.year, [...sevens, group.groupId]]);
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'GRADE', gradeLevel: 7 }, admin_);
      assert.ok(proposal_.placed.length >= proposal_.asked * 0.8, `most of the year is laid: ${proposal_.placed.length} of ${proposal_.asked}`);
      assert.equal(proposal_.placed.length + proposal_.left.length, proposal_.asked);
    });

    await check('(fp-k) parked lessons that stand for two classes: the proposal asks the judge about the other class, and Ta in takes in what it said fitted', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[2]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const own = (await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 ORDER BY id LIMIT 10`, [seeded_.year, seeded_.classes[0]!.id])).map((row) => row.id);
      // Parked first, and the second class put on after: a lesson standing for two classes at its old hour would be the second class twice at that hour (the rule of D1, 20270331090000, is judged at
      // commit and does not count a parked lesson).
      await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = ANY($1::uuid[])`, [own]);
      for (const id of own) await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") VALUES ($1,$2,$3)`, [seeded_.school, id, seeded_.classes[1]!.id]);
      const bricks_ = (await tray.trayOfYear(seeded_.year, undefined, admin_)).bricks.filter((brick) => brick.lessonId !== null && own.includes(brick.lessonId));
      assert.equal(bricks_.length, own.length, 'the parked lessons are bricks');
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'BRICKS', bricks: bricks_.map((brick) => ({ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth })) }, admin_);
      assert.ok(proposal_.placed.length > 0);
      const applied_ = await fill.apply({ academicYearId: seeded_.year, basis: proposal_.basis, items: proposal_.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId })) }, admin_);
      assert.equal(applied_.laid.length, proposal_.placed.length);
    });

    await check('(fp-l) a teacher with a day limit on the post: the proposal records the read of the post, as Möjliga tider does', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[3]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const classes_ = seeded_.classes.map((entry) => entry.id);
      // The selection is by what the lessons are and not by chance (it was `ORDER BY md5(id::text) LIMIT 3`, and in 1 run of 10 000 the three lessons were all of one teacher who has three: nothing of his
      // stands then, the world reads the post of the teachers of the lessons that stand, and so nothing was read to record, g567): one lesson of each of three teachers who have three or more, so that each
      // keeps lessons that stand.
      const gone_ = await q<{ id: string; teacherId: string }>(
        `SELECT DISTINCT ON ("teacherId") id, "teacherId" FROM "MasterLessons"
          WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[]) AND "teacherId" IN (SELECT "teacherId" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[]) AND "teacherId" IS NOT NULL GROUP BY "teacherId" HAVING count(*) >= 3)
          ORDER BY "teacherId", id LIMIT 3`,
        [seeded_.year, classes_],
      );
      assert.equal(gone_.length, 3, 'three teachers with three lessons or more');
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [gone_.map((row) => row.id)]);
      await owner.query(`UPDATE "TeacherEmployments" SET "maxTeachingDaysPerWeek" = 3 WHERE "academicYearId" = $1 AND "userId" = ANY($2::uuid[])`, [seeded_.year, gone_.map((row) => row.teacherId)]);
      const readSubjects = async () => new Set((await q<{ id: string }>(`SELECT DISTINCT unnest("subjectIds") AS id FROM "PersonalDataAccess" WHERE "schoolId" = $1 AND kind = 'EMPLOYMENT'`, [seeded_.school])).map((row) => row.id));
      assert.equal((await readSubjects()).size, 0, 'nothing is read before the proposal');
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'SCHOOL' }, admin_);
      assert.equal(proposal_.placed.length, 3, `the three bricks are laid: ${JSON.stringify(proposal_.left)}`);
      assert.deepEqual([...(await readSubjects())].sort(), gone_.map((row) => row.teacherId).sort(), 'the proposal recorded the read of the post of each of the three teachers whose bricks it costed, and of no one else');
      // And the teacher none of whose lessons stands: his bricks are on the tray, and so the proposal reads his post as well and records the read (g567 L-9: it used to read the posts of the
      // teachers of the lessons that stand, and a school filled from nothing ranked every teacher with no day limit and recorded nothing). The one of the three that has exactly three lessons.
      const [alone] = await q<{ teacherId: string }>(`SELECT "teacherId" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[]) AND "teacherId" IS NOT NULL AND "teacherId" <> ALL($3::uuid[]) GROUP BY "teacherId" HAVING count(*) = 3 ORDER BY "teacherId" LIMIT 1`, [seeded_.year, classes_, gone_.map((row) => row.teacherId)]);
      assert.ok(alone, 'a teacher with exactly three lessons');
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "teacherId" = $2`, [seeded_.year, alone.teacherId]);
      await owner.query(`UPDATE "TeacherEmployments" SET "maxTeachingDaysPerWeek" = 3 WHERE "academicYearId" = $1 AND "userId" = $2`, [seeded_.year, alone.teacherId]);
      const second_ = await fill.propose({ academicYearId: seeded_.year, scope: 'SCHOOL' }, admin_);
      assert.ok(second_.placed.some((entry) => entry.teacherId === alone.teacherId), 'his bricks are laid');
      assert.ok((await readSubjects()).has(alone.teacherId), 'the post of a teacher with no lesson that stands is read for his bricks, and so recorded');
    });

    // ---- the follow-ups of the review (g517 L-1, g520's note, L-5): each in a school of its own. ----
    await check('(fp-m) a brick whose every room is shut all week, with the teacher and the class free, is left for want of a room (NO_ROOM) and not of a time', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[4]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const idh = seeded_.subjectIds.get('IDH')!;
      // Idrott needs the school's gymnastics rooms (a room type of their own), and they are shut all week.
      const [type] = await q<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, 'Gymnastiksal', now()) RETURNING id`, [seeded_.school]);
      const rooms = await q<{ id: string }>(`SELECT id FROM "Rooms" WHERE "schoolId" = $1 AND name LIKE 'Sal IDH%' ORDER BY name`, [seeded_.school]);
      assert.ok(rooms.length >= 2, 'the fixture has two idrott rooms');
      await owner.query(`UPDATE "Rooms" SET "roomTypeId" = $2 WHERE id = ANY($1::uuid[])`, [rooms.map((room) => room.id), type!.id]);
      await owner.query(`UPDATE "Subjects" SET "requiredRoomTypeId" = $2 WHERE id = $1`, [idh, type!.id]);
      const shut = async (roomId: string) => {
        for (const day of [1, 2, 3, 4, 5]) {
          await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","roomId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'ROOM',$2,$3,'07:00','18:00','UNAVAILABLE',now())`, [seeded_.school, roomId, day]);
        }
      };
      for (const room of rooms) await shut(room.id);
      const lesson = seeded_.lessons.find((entry) => entry.groupId === seeded_.classes[0]!.id && entry.subjectId === idh)!;
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [lesson.id]);
      const brick = (await tray.trayOfYear(seeded_.year, undefined, admin_)).bricks.find((entry) => entry.studentGroupId === seeded_.classes[0]!.id && entry.subjectId === idh)!;
      const asked = { academicYearId: seeded_.year, scope: 'BRICKS' as const, bricks: [{ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth }] };
      const noRoom = await fill.propose(asked, admin_);
      assert.deepEqual([noRoom.asked, noRoom.placed.length, noRoom.left.map((entry) => entry.reason)], [1, 0, ['NO_ROOM']], 'the room is what ran out');
      assert.doesNotMatch(JSON.stringify(noRoom), /går inte|cannot be laid|impossible/i);
      // The time as well: with the teacher shut all week there is no start to give a room to, and that is the time's.
      for (const day of [1, 2, 3, 4, 5]) {
        await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,'07:00','18:00','UNAVAILABLE',now())`, [seeded_.school, brick.teacherId, day]);
      }
      const noTime = await fill.propose(asked, admin_);
      assert.deepEqual(noTime.left.map((entry) => entry.reason), ['NO_FREE_START'], 'the time is what ran out');
      // And a room that is open again takes it.
      await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1 AND "resourceType" = 'TEACHER' AND "userId" = $2`, [seeded_.school, brick.teacherId]);
      await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1 AND "roomId" = $2`, [seeded_.school, rooms[0]!.id]);
      const laid = await fill.propose(asked, admin_);
      assert.deepEqual([laid.placed.length, laid.left.length, laid.placed[0]!.roomId], [1, 0, rooms[0]!.id]);
    });

    await check('(fp-n) Ta in tells the staff room once, naming the lessons it wrote, and not before they have committed', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[5]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const classes_ = seeded_.classes.map((entry) => entry.id);
      await takeOutOf(seeded_.year, classes_, 8);
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'SCHOOL' }, admin_);
      assert.ok(proposal_.placed.length >= 3, `a few lessons to take in: ${proposal_.placed.length}`);
      assert.deepEqual(told.filter((entry) => entry.schoolId === seeded_.school), [], 'a proposal tells nobody: it writes nothing');
      const applied_ = await withCommitHeldBack(300, () => fill.apply({ academicYearId: seeded_.year, basis: proposal_.basis, items: itemsOf(proposal_) }, admin_));
      await new Promise((resolve) => setTimeout(resolve, 200)); // the telling is on a later turn than the answer, as production's after-commit hooks are
      const heard = told.filter((entry) => entry.schoolId === seeded_.school);
      console.log(`        (fp-n) ${applied_.laid.length} lessons taken in, the staff room was told ${heard.length} time(s)${heard.map((entry) => ` naming ${entry.options?.lessonIds?.length ?? 0}`).join(',')}`);
      assert.equal(heard.length, 1, 'once for the whole Ta in, and not once for each lesson');
      assert.deepEqual([...(heard[0]!.options?.lessonIds ?? [])].sort(), applied_.laid.map((entry) => entry.lessonId).sort(), 'naming every lesson it wrote');
      assert.equal(heard[0]!.options?.draft, undefined, 'the school publishes directly: everyone who reads the grundschema is told');
      assert.equal(await heard[0]!.committed, applied_.laid.length, 'every lesson it names was committed when it was told');
      // A Ta in that is refused tells nobody.
      told.length = 0;
      const stale_ = await refusal(fill.apply({ academicYearId: seeded_.year, basis: proposal_.basis, items: itemsOf(proposal_) }, admin_));
      assert.equal(stale_.status, 409);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(told.filter((entry) => entry.schoolId === seeded_.school), [], 'a write that was refused changed nothing to tell');
      // Refused at the basis, nothing was written and nothing told, which a staff room told of a rolled-back transaction would not show. One refused by the judge
      // AFTER it has written its first lessons (each of them told of to the transaction's collection) must tell nobody as well, and leave nothing standing.
      await takeOutOf(seeded_.year, classes_, 8);
      const second_ = await fill.propose({ academicYearId: seeded_.year, scope: 'SCHOOL' }, admin_);
      assert.ok(second_.placed.length >= 3, `a few lessons to take in again: ${second_.placed.length}`);
      const last_ = second_.placed[second_.placed.length - 1]!;
      assert.ok(last_.teacherId, 'the last brick has a teacher');
      // The last lesson's teacher is shut that day after the proposal: the basis does not see a closed hour, the judge at the write does.
      await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,'07:00','18:00','UNAVAILABLE',now())`, [seeded_.school, last_.teacherId, last_.dayOfWeek]);
      const standingBefore_ = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n);
      told.length = 0;
      const judged_ = await refusal(fill.apply({ academicYearId: seeded_.year, basis: second_.basis, items: itemsOf(second_) }, admin_));
      assert.deepEqual([judged_.status, judged_.code], [409, 'MASTER_LESSON_REFUSED'], 'the judge refused the last lesson, after the first ones were written');
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n), standingBefore_, 'nothing of the rolled-back Ta in stands');
      assert.deepEqual(told.filter((entry) => entry.schoolId === seeded_.school), [], 'a transaction that was rolled back after it wrote tells nobody');
    });


    await check('(fp-o) the new roads send Postgres exactly these statements: a proposal of one and of three bricks, a Ta in of one and of three lessons', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[6]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      // The Matematik of both classes (three lessons a week each), in the order the fixture laid them: each a brick with a teacher, which the proposal puts back in the class's own room.
      const ma = seeded_.subjectIds.get('MA')!;
      const own = seeded_.lessons.filter((entry) => seeded_.classes.some((cls) => cls.id === entry.groupId) && entry.subjectId === ma);
      assert.ok(own.length >= 4, 'the classes have four lessons of mathematics between them');
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [own.map((entry) => entry.id)]);
      const bricksOf = async () => (await tray.trayOfYear(seeded_.year, undefined, admin_)).bricks.filter((brick) => brick.subjectId === ma && brick.lessonId === null);
      const ref = (brick: Awaited<ReturnType<typeof bricksOf>>[number]) => ({ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth });
      const bricks_ = await bricksOf();
      assert.equal(bricks_.length, own.length, 'the lessons taken out are the bricks');
      const ask = (bricks: typeof bricks_, count: number) => ({ academicYearId: seeded_.year, scope: 'BRICKS' as const, bricks: bricks.slice(0, count).map(ref) });
      const sent: Record<string, number> = {};
      const counted = async <T>(name: string, body: () => Promise<T>): Promise<T> => {
        let result!: T;
        sent[name] = (await statementsDuring(async () => void (result = await body()))).length;
        return result;
      };
      const one = await counted('propose 1 brick', () => fill.propose(ask(bricks_, 1), admin_));
      const three = await counted('propose 3 bricks', () => fill.propose(ask(bricks_, 3), admin_));
      // The same pin means the same thing only while each brick is laid on its first try and in a room: a world in which the judge refused a start would count more.
      for (const proposal of [one, three]) assert.ok(proposal.placed.length === proposal.asked && proposal.placed.every((entry) => entry.rank === 1 && entry.roomId !== null), 'every brick was laid on the first start tried, in a room');
      await counted('Ta in 1 lesson', () => fill.apply({ academicYearId: seeded_.year, basis: one.basis, items: itemsOf(one) }, admin_));
      // What is left on the tray is numbered anew (a brick's nth counts the ones still to lay), so the next three are asked for as the tray now has them.
      const rest = await fill.propose(ask(await bricksOf(), 3), admin_);
      assert.ok(rest.placed.length === 3 && rest.placed.every((entry) => entry.roomId !== null));
      await counted('Ta in 3 lessons', () => fill.apply({ academicYearId: seeded_.year, basis: rest.basis, items: itemsOf(rest) }, admin_));
      console.log(`        (fp-o) statements: ${JSON.stringify(sent)}`);
      const { 'Ta in 3 lessons': threeLessons, ...pinned } = sent;
      assert.deepEqual(pinned, EXPECTED_STATEMENTS);
      assert.ok(threeLessons! >= TA_IN_THREE_LESSONS.min && threeLessons! <= TA_IN_THREE_LESSONS.max, `a Ta in of three lessons is ${TA_IN_THREE_LESSONS.min} to ${TA_IN_THREE_LESSONS.max} statements: ${threeLessons}`);
    });

    await check('(fp-p) the school\'s LOCK rules for rooms bind the proposal and Ta in: only the rooms the rule leaves, and NO_ROOM when they are shut', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[7]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const ma = seeded_.subjectIds.get('MA')!;
      const own = seeded_.lessons.filter((entry) => seeded_.classes.some((cls) => cls.id === entry.groupId) && entry.subjectId === ma);
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [own.map((entry) => entry.id)]);
      const bricksOf = async () => (await tray.trayOfYear(seeded_.year, undefined, admin_)).bricks.filter((brick) => brick.subjectId === ma && brick.lessonId === null);
      const ask = async (count: number) => ({
        academicYearId: seeded_.year,
        scope: 'BRICKS' as const,
        bricks: (await bricksOf()).slice(0, count).map((brick) => ({ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth })),
      });
      const nameOf = new Map((await q<{ id: string; name: string }>(`SELECT id, name FROM "Rooms" WHERE "schoolId" = $1`, [seeded_.school])).map((row) => [row.id, row.name]));
      const roomsNamed = (like: string) => [...nameOf.entries()].filter(([, name]) => name.startsWith(like)).map(([id]) => id);
      // The control: with no rule Matematik is put in the first room by name that nothing holds, a Blocksal, and not in a classroom.
      const free = await fill.propose(await ask(4), admin_);
      assert.ok(free.placed.length >= 3, `the fill puts back most of four: ${free.placed.length}`);
      assert.ok(free.placed.some((entry) => entry.roomId !== null && nameOf.get(entry.roomId)!.startsWith('Blocksal')), 'without a rule the best free room is a Blocksal');
      // The school locks Matematik to the first two classrooms, in every year.
      const [classroom1, classroom2] = [...roomsNamed('Klassrum')].sort((a, b) => nameOf.get(a)!.localeCompare(nameOf.get(b)!, 'sv'));
      const allowed = new Set([classroom1!, classroom2!]);
      const [rule] = await q<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, "updatedAt") VALUES ($1, $2, 'LOCK', now()) RETURNING id`, [seeded_.school, ma]);
      for (const roomId of allowed) await owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [seeded_.school, rule!.id, roomId]);
      const locked = await fill.propose(await ask(4), admin_);
      assert.ok(locked.placed.length >= 3, `the fill still puts back most of four: ${locked.placed.length}`);
      for (const entry of locked.placed) assert.ok(entry.roomId !== null && allowed.has(entry.roomId), `a lesson of Matematik is in one of the two rooms the rule names, not in ${entry.roomId === null ? 'none' : nameOf.get(entry.roomId)}`);
      // What Ta in writes is the same: the lessons stand in those rooms.
      const applied = await fill.apply({ academicYearId: seeded_.year, basis: locked.basis, items: itemsOf(locked) }, admin_);
      const written = await q<{ roomId: string | null }>(`SELECT "roomId" FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [applied.laid.map((entry) => entry.lessonId)]);
      assert.equal(written.length, locked.placed.length);
      for (const row of written) assert.ok(row.roomId !== null && allowed.has(row.roomId), 'the lessons Ta in wrote are in the rooms the rule names');
      // A Ta in that names a room the rule leaves out (a client can name any) is refused with the reason, and writes nothing: no lesson, no version, no log row.
      const rest = await fill.propose(await ask(2), admin_);
      assert.ok(rest.placed.length >= 1, 'a brick is left to take in');
      const forged = itemsOf(rest).map((item, index) => (index === 0 ? { ...item, roomId: roomsNamed('Blocksal')[0]! } : item));
      const before = await q<{ lessons: string; versions: string; log: string }>(
        `SELECT (SELECT count(*) FROM "MasterLessons" WHERE "academicYearId" = $1) AS lessons, (SELECT count(*) FROM "ScheduleVersions" WHERE "academicYearId" = $1) AS versions, (SELECT count(*) FROM "ScheduleChangeLogs" WHERE "schoolId" = $2) AS log`,
        [seeded_.year, seeded_.school],
      );
      const refused = await refusal(fill.apply({ academicYearId: seeded_.year, basis: rest.basis, items: forged }, admin_));
      assert.deepEqual([refused.status, refused.code, refused.reason], [409, 'BOARD_ROOM_NOT_ALLOWED', 'LOCK']);
      assert.deepEqual(
        await q(`SELECT (SELECT count(*) FROM "MasterLessons" WHERE "academicYearId" = $1) AS lessons, (SELECT count(*) FROM "ScheduleVersions" WHERE "academicYearId" = $1) AS versions, (SELECT count(*) FROM "ScheduleChangeLogs" WHERE "schoolId" = $2) AS log`, [seeded_.year, seeded_.school]),
        before,
        'nothing was written: no lesson, no version, no log row',
      );
      // Both rooms the rule names are shut all week, with the teacher and the class free and every other room open: the room is what ran out, and the fill does not
      // reach for a room the rule leaves out.
      for (const roomId of allowed) {
        for (const day of [1, 2, 3, 4, 5]) {
          await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","roomId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'ROOM',$2,$3,'07:00','18:00','UNAVAILABLE',now())`, [seeded_.school, roomId, day]);
        }
      }
      const shut = await fill.propose(await ask(1), admin_);
      assert.deepEqual([shut.asked, shut.placed.length, shut.left.map((entry) => entry.reason)], [1, 0, ['NO_ROOM']], 'the room is what ran out');
    });

    await check('(fp-q) a parked lesson of two classes of different years: Ta in asks the room the needs the proposal chose it for, and is not refused with LOCK for it', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[8]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const ma = seeded_.subjectIds.get('MA')!;
      const seven = seeded_.classes.find((entry) => entry.grade === 7)!;
      const eight = seeded_.classes.find((entry) => entry.grade === 8)!;
      const own = (await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "subjectId" = $3 ORDER BY id`, [seeded_.year, seven.id, ma])).map((row) => row.id);
      assert.ok(own.length >= 2, 'the class has lessons of mathematics');
      // Parked first, and the second class put on after (see fp-k): the rule of D1 does not count a parked lesson.
      await owner.query(`UPDATE "MasterLessons" SET "isParked" = true, "roomId" = NULL WHERE id = ANY($1::uuid[])`, [own]);
      for (const id of own) await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") VALUES ($1,$2,$3)`, [seeded_.school, id, eight.id]);
      // Matematik is locked, for year 7 only, to the classroom of 7A. A lesson of 7A alone is held to it; a lesson of 7A and 8A spans 7-8, which the rule does not contain.
      const classroom = (await q<{ id: string }>(`SELECT id FROM "Rooms" WHERE "schoolId" = $1 AND name = 'Klassrum 1'`, [seeded_.school]))[0]!.id;
      const [rule] = await q<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES ($1, $2, 'LOCK', 7, 7, now()) RETURNING id`, [seeded_.school, ma]);
      await owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [seeded_.school, rule!.id, classroom]);
      const bricks_ = (await tray.trayOfYear(seeded_.year, undefined, admin_)).bricks.filter((brick) => brick.lessonId !== null && own.includes(brick.lessonId));
      assert.equal(bricks_.length, own.length, 'the parked lessons are bricks');
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'BRICKS', bricks: bricks_.map((brick) => ({ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth })) }, admin_);
      assert.ok(proposal_.placed.length > 0, 'something is laid');
      assert.ok(proposal_.placed.some((entry) => entry.roomId !== null && entry.roomId !== classroom), 'the rule does not reach a lesson of two years: the proposal is not bound to the 7A classroom');
      // Before the correction Ta in asked the room for 7A alone, which the rule reaches, and refused (409 BOARD_ROOM_NOT_ALLOWED, LOCK) the room the proposal had chosen.
      const applied_ = await fill.apply({ academicYearId: seeded_.year, basis: proposal_.basis, items: itemsOf(proposal_) }, admin_);
      assert.equal(applied_.laid.length, proposal_.placed.length, 'Ta in takes in what the proposal chose');
    });

    await check('(fp-r) a LOCK rule that names only a room too small for the class leaves the brick no room: LOCK_NO_ROOM, not "Utan sal"', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[9]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const ma = seeded_.subjectIds.get('MA')!;
      const sv = seeded_.subjectIds.get('SV')!;
      const small = (await q<{ id: string }>(`SELECT id FROM "Rooms" WHERE "schoolId" = $1 AND name = 'Klassrum 1'`, [seeded_.school]))[0]!.id;
      await owner.query(`UPDATE "Rooms" SET capacity = 2 WHERE id = $1`, [small]);
      const [rule] = await q<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, "updatedAt") VALUES ($1, $2, 'LOCK', now()) RETURNING id`, [seeded_.school, ma]);
      await owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [seeded_.school, rule!.id, small]);
      const first = seeded_.classes[0]!.id;
      const gone = seeded_.lessons.filter((entry) => entry.groupId === first && (entry.subjectId === ma || entry.subjectId === sv));
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [gone.map((entry) => entry.id)]);
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'CLASS', studentGroupId: first }, admin_);
      const byReason = (reason: string) => proposal_.left.filter((entry) => entry.reason === reason);
      const mathematics = proposal_.left.filter((entry) => entry.subjectId === ma);
      assert.ok(mathematics.length > 0 && mathematics.every((entry) => entry.reason === 'LOCK_NO_ROOM'), `the lessons of mathematics are left for the rule: ${JSON.stringify(proposal_.left.map((entry) => entry.reason))}`);
      assert.equal(byReason('LOCK_NO_ROOM').length, mathematics.length, 'nothing else is left for it');
      assert.ok(!proposal_.placed.some((entry) => entry.subjectId === ma), 'none of them is laid, "Utan sal" included');
      assert.ok(proposal_.placed.filter((entry) => entry.subjectId === sv).length > 0, 'the other subject of the class is laid as before');
    });

    await check('(fp-s) "får flytta": the lesson that stands in the way of a brick is moved to a free place, the proposal writes nothing, Ta in writes the move and the brick under one version, and a locked lesson stays', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[10]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const first = seeded_.classes[0]!.id;
      type Row = { id: string; day: number; start: string; end: string; teacherId: string | null; subjectId: string; isLocked: boolean };
      const minutesOf = (clockText: string): number => Number(clockText.slice(0, 2)) * 60 + Number(clockText.slice(3, 5));
      const lessonsOf = await q<Row>(`SELECT id, "dayOfWeek" AS day, "startTime"::text AS start, "endTime"::text AS "end", "teacherId", "subjectId", "isLocked" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "isParked" = false AND "fromPlacement" = false ORDER BY "dayOfWeek", "startTime"`, [seeded_.year, first]);
      const inBlock = new Set((await q<{ subjectId: string }>(`SELECT "subjectId" FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "blockId" IS NOT NULL`, [seeded_.year, first])).map((row) => row.subjectId));
      // X becomes the brick; L is another lesson of the class, as long, standing alone, in an hour where X's teacher has nothing: the one hour left to X's teacher is L's.
      let pair: { brick: Row; blocker: Row } | null = null;
      for (const brick of lessonsOf) {
        if (brick.teacherId === null || inBlock.has(brick.subjectId)) continue;
        for (const blocker of lessonsOf) {
          if (blocker.id === brick.id || inBlock.has(blocker.subjectId) || blocker.teacherId === brick.teacherId) continue;
          if (minutesOf(blocker.end) - minutesOf(blocker.start) !== minutesOf(brick.end) - minutesOf(brick.start)) continue;
          const [busy] = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "teacherId" = $2 AND "dayOfWeek" = $3 AND "startTime" < $5::time AND "endTime" > $4::time AND id <> $6`, [seeded_.year, brick.teacherId, blocker.day, blocker.start, blocker.end, brick.id]);
          if (Number(busy!.n) === 0) {
            pair = { brick, blocker };
            break;
          }
        }
        if (pair) break;
      }
      assert.ok(pair, 'the fixture has a lesson of a class whose teacher is free in the hour of another lesson of it');
      const { brick: gone, blocker } = pair;
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [gone.id]);
      // The teacher is closed all week but for the blocker's hour.
      for (const day of [1, 2, 3, 4, 5]) {
        const closedRows: Array<[string, string]> = day === blocker.day ? [['07:00', blocker.start.slice(0, 5)], [blocker.end.slice(0, 5), '18:00']] : [['07:00', '18:00']];
        for (const [from, to] of closedRows) {
          if (from >= to) continue;
          await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,$5,'UNAVAILABLE',now())`, [seeded_.school, gone.teacherId, day, from, to]);
        }
      }
      const tray_ = await tray.trayOfYear(seeded_.year, undefined, admin_);
      const brickView = tray_.bricks.find((entry) => entry.studentGroupId === first && entry.subjectId === gone.subjectId && entry.teacherId === gone.teacherId)!;
      assert.ok(brickView, 'the lesson taken out is a brick');
      const asked = { academicYearId: seeded_.year, scope: 'BRICKS' as const, bricks: [{ postId: brickView.postId, teacherId: brickView.teacherId, minutes: brickView.minutes, nth: brickView.nth }] };
      const clock_ = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      const standingNow = async () => (await q<{ id: string; day: number; start: string; isLocked: boolean }>(`SELECT id, "dayOfWeek" AS day, "startTime"::text AS start, "isLocked" FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [seeded_.year]));

      // Without the choice nothing that stands is moved, and the brick is left for want of a time.
      const withoutStarted = Date.now();
      const without = await fill.propose(asked, admin_);
      const withoutMs = Date.now() - withoutStarted;
      assert.deepEqual([without.placed.length, without.moved.length, without.left.map((entry) => entry.reason)], [0, 0, ['NO_FREE_START']]);
      // And it says what stands in the way (E15): the one hour left to the teacher is held by the class's own lesson.
      assert.deepEqual(without.left[0]!.inTheWay, [{ dayOfWeek: blocker.day, startMinutes: minutesOf(blocker.start), by: [{ lessonId: blocker.id, subjectId: blocker.subjectId, studentGroupId: first, what: 'CLASS', locked: blocker.isLocked }] }]);

      // With it, one lesson moves, and the proposal writes nothing.
      const before = await standingNow();
      const versionsBefore = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n);
      const withStarted = Date.now();
      const proposal_ = await fill.propose({ ...asked, mayMove: { max: 3 } }, admin_);
      console.log(`        (fp-s) one brick: ${withoutMs} ms left over without the choice, ${Date.now() - withStarted} ms with it (judged ${proposal_.stats.judgeMs} ms, probe ${proposal_.stats.probeMs} ms, worlds ${proposal_.stats.worldMs} ms); ${uptime()}`);
      assert.deepEqual(await standingNow(), before, 'a proposal writes nothing, moves included');
      assert.equal(proposal_.placed.length, 1, `the brick is laid: ${JSON.stringify(proposal_.left)}`);
      assert.deepEqual([proposal_.moved.length, proposal_.placed[0]!.moves, proposal_.moved[0]!.lessonId, proposal_.moved[0]!.forBrick], [1, 1, blocker.id, proposal_.placed[0]!.key]);
      assert.deepEqual([proposal_.placed[0]!.dayOfWeek, clock_(proposal_.placed[0]!.startMinutes)], [blocker.day, blocker.start.slice(0, 5)], 'the brick takes the hour the lesson stood in');
      const to = proposal_.moved[0]!.to;
      assert.ok(to.dayOfWeek !== blocker.day || to.startMinutes !== minutesOf(blocker.start), 'the lesson goes somewhere else');

      // Ta in writes the move and the brick, after one version, and the lesson that moved is locked.
      const items_ = proposal_.placed.map((entry) => ({
        key: entry.key,
        dayOfWeek: entry.dayOfWeek,
        startTime: clock_(entry.startMinutes),
        roomId: entry.roomId,
        moves: proposal_.moved.filter((move) => move.forBrick === entry.key).map((move) => ({ lessonId: move.lessonId, dayOfWeek: move.to.dayOfWeek, startTime: clock_(move.to.startMinutes), ...(move.to.roomId !== null && move.to.roomId !== move.from.roomId ? { roomId: move.to.roomId } : {}) })),
      }));
      // g771b (reviewer): a forged `moves[].roomId` the generator would not use is a 400 BOARD_ROOM_NOT_ALLOWED before anything is written, version included.
      {
        const [stand] = await q<{ roomId: string | null; schoolId: string }>(`SELECT "roomId", "schoolId" FROM "MasterLessons" WHERE id = $1`, [blocker.id]);
        const [other] = await q<{ id: string }>(`SELECT id FROM "Rooms" WHERE "schoolId" = $1 AND id IS DISTINCT FROM $2 ORDER BY id LIMIT 1`, [stand!.schoolId, stand!.roomId]);
        assert.ok(other, 'the school has another room');
        await owner.query(`UPDATE "Rooms" SET capacity = 0 WHERE id = $1`, [other!.id]);
        try {
          const forgedItems = items_.map((entry) => ({ ...entry, moves: entry.moves.map((move) => ({ ...move, roomId: other!.id })) }));
          const standingBefore = await standingNow();
          const versionsNow = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n);
          const refused_ = await refusal(fill.apply({ academicYearId: seeded_.year, basis: proposal_.basis, items: forgedItems }, admin_));
          assert.deepEqual([refused_.status, refused_.code, refused_.reason], [400, 'BOARD_ROOM_NOT_ALLOWED', 'SEATS']);
          assert.deepEqual(await standingNow(), standingBefore, 'a refused Ta in moves nothing');
          assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n), versionsNow, 'and keeps no version');
        } finally {
          await owner.query(`UPDATE "Rooms" SET capacity = NULL WHERE id = $1`, [other!.id]);
        }
        console.log(`        (g771b) forged moves[].roomId: refused 400 BOARD_ROOM_NOT_ALLOWED SEATS, nothing written, no version; blocker room ${stand!.roomId}`);
      }
      const applied_ = await fill.apply({ academicYearId: seeded_.year, basis: proposal_.basis, items: items_ }, admin_);
      assert.deepEqual(applied_.moved, [blocker.id]);
      assert.equal(applied_.laid.length, 1);
      const [moved_] = await q<{ day: number; start: string; isLocked: boolean; roomId: string | null }>(`SELECT "dayOfWeek" AS day, "startTime"::text AS start, "isLocked", "roomId" FROM "MasterLessons" WHERE id = $1`, [blocker.id]);
      assert.deepEqual([moved_!.day, moved_!.start.slice(0, 5), moved_!.isLocked], [to.dayOfWeek, clock_(to.startMinutes), true], 'the lesson stands where the proposal put it, locked');
      assert.equal(moved_!.roomId, to.roomId, 'in the room the proposal named');
      const [laid_] = await q<{ day: number; start: string; isLocked: boolean }>(`SELECT "dayOfWeek" AS day, "startTime"::text AS start, "isLocked" FROM "MasterLessons" WHERE id = $1`, [applied_.laid[0]!.lessonId]);
      assert.deepEqual([laid_!.day, laid_!.start.slice(0, 5), laid_!.isLocked], [blocker.day, blocker.start.slice(0, 5), true], 'the brick stands in the hour that was freed');
      assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n), versionsBefore + 1, 'one version, before the first write');
      // And nothing of it clashes: the judge, asked of the school as it stands, has nothing to say of the two lessons.
      const clashes = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" a JOIN "MasterLessons" b ON a.id < b.id AND a."academicYearId" = b."academicYearId" AND a."dayOfWeek" = b."dayOfWeek" AND a."startTime" < b."endTime" AND b."startTime" < a."endTime" AND (a."teacherId" = b."teacherId" OR a."studentGroupId" = b."studentGroupId") WHERE a."academicYearId" = $1 AND a."isParked" = false AND b."isParked" = false AND a."recurrence" = 'ALL_WEEKS' AND b."recurrence" = 'ALL_WEEKS' AND a.id = ANY($2::uuid[])`, [seeded_.year, [blocker.id, applied_.laid[0]!.lessonId]]);
      assert.equal(Number(clashes[0]!.n), 0, 'neither the lesson that moved nor the brick clashes with a teacher or a class');

      // A lesson the generation keeps is never moved: a Ta in that names one is stale, and writes nothing. And the choice, asked again with the blocker locked, moves nothing.
      // The lesson goes back where it stood, and is locked there.
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [applied_.laid[0]!.lessonId]);
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true, "dayOfWeek" = $2, "startTime" = $3::time, "endTime" = $4::time WHERE id = $1`, [blocker.id, blocker.day, blocker.start, blocker.end]);
      const locked_ = await fill.propose({ ...asked, mayMove: { max: 3 } }, admin_);
      assert.deepEqual([locked_.placed.length, locked_.moved.length], [0, 0], 'a locked lesson is a wall: nothing is moved for the brick');
      const forged = await refusal(fill.apply({ academicYearId: seeded_.year, basis: locked_.basis, items: [{ key: proposal_.placed[0]!.key, dayOfWeek: blocker.day, startTime: blocker.start.slice(0, 5), roomId: null, moves: [{ lessonId: blocker.id, dayOfWeek: 5, startTime: '16:00' }] }] }, admin_));
      assert.equal(forged.status, 409);
      assert.equal(forged.code, 'BOARD_FILL_STALE');
      const [still] = await q<{ day: number; start: string }>(`SELECT "dayOfWeek" AS day, "startTime"::text AS start FROM "MasterLessons" WHERE id = $1`, [blocker.id]);
      assert.deepEqual([still!.day, still!.start.slice(0, 5)], [blocker.day, blocker.start.slice(0, 5)], 'the locked lesson did not move');
    });

    await check('(fp-t) a forged `moves` that names a member of a parallel block is refused as stale and writes nothing: the block is not split behind the school\'s back (g546 L-6)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[11]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const clock_ = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      // A lesson of a block that stands free (not locked, not parked, not from a förläggning) and a place the block as a whole can take: the judge says yes to the lesson there.
      const member = (
        await q<{ id: string; groupId: string; subjectId: string; day: number; start: string; blockName: string }>(
          `SELECT l.id, l."studentGroupId" AS "groupId", l."subjectId", l."dayOfWeek" AS day, l."startTime"::text AS start, b.name AS "blockName"
             FROM "MasterLessons" l
             JOIN "TeachingRequirements" r ON r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL
             JOIN "TeachingBlocks" b ON b.id = r."blockId"
            WHERE l."academicYearId" = $1 AND NOT l."isLocked" AND NOT l."isParked" AND NOT l."fromPlacement" AND l."exemptFrom" = '{}'
            ORDER BY l.id LIMIT 1`,
          [seeded_.year],
        )
      )[0];
      assert.ok(member, 'the fixture has a lesson of a parallel block that is free to move');
      const times = await possible.possibleTimes({ lessonId: member.id, days: [1, 2, 3, 4, 5], from: '08:00', to: '16:00', stepMinutes: 30 } as never, admin_);
      assert.ok(times.options.length > 0, 'the block as a whole has a place to go');
      const target = times.options[0]!;
      // A brick for the Ta in to lay: a lesson of a class that is no block's, taken out of the schedule.
      const [taken] = await q<{ id: string }>(
        `SELECT l.id FROM "MasterLessons" l
          WHERE l."academicYearId" = $1 AND l."studentGroupId" = $2 AND NOT l."isLocked" AND NOT l."isParked" AND NOT l."fromPlacement"
            AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
          ORDER BY l.id LIMIT 1`,
        [seeded_.year, seeded_.classes[0]!.id],
      );
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [taken!.id]);
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'CLASS', studentGroupId: seeded_.classes[0]!.id }, admin_);
      assert.ok(proposal_.placed.length >= 1, `there is a brick to lay: ${JSON.stringify(proposal_.left)}`);
      const laidAt = proposal_.placed[0]!;
      const snapshot = async () => (await q<object>(`SELECT id, "dayOfWeek", "startTime"::text, "endTime"::text, "isLocked", "studentGroupId", "roomId" FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [seeded_.year]));
      const before = await snapshot();
      const versionsBefore = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n);
      const forged = await refusal(
        fill.apply(
          {
            academicYearId: seeded_.year,
            basis: proposal_.basis,
            items: [{ key: laidAt.key, dayOfWeek: laidAt.dayOfWeek, startTime: clock_(laidAt.startMinutes), roomId: laidAt.roomId, moves: [{ lessonId: member.id, dayOfWeek: target.dayOfWeek, startTime: clock_(target.startMinutes) }] }],
          },
          admin_,
        ),
      );
      const [after] = await q<{ day: number; start: string }>(`SELECT "dayOfWeek" AS day, "startTime"::text AS start FROM "MasterLessons" WHERE id = $1`, [member.id]);
      assert.deepEqual([forged.status, forged.code], [409, 'BOARD_FILL_STALE'], `the block member is not moved alone (it stands at ${after!.day} ${after!.start} of ${member.day} ${member.start})`);
      assert.deepEqual(await snapshot(), before, 'nothing is written: the brick is not laid and no lesson moved');
      assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n), versionsBefore, 'no version describes a change that never happened');
    });

    // The proposal moves only lessons that STAND ALONE, a unit of one in the move round's own reading (SwapContext.unitOf): a lesson with another beside it at the same time by a relation the school
    // recorded (the two halves of a class, a group that replaces the subject of the class's lesson beside it, and that lesson) goes with it in Gör plats. A request that names one is not the
    // proposal's: 409 BOARD_FILL_STALE, and nothing is written (E7a, C; g567: the unit decides, not the group's kind, so the class's lesson beside a replacing group's is refused as well, and a half that
    // stands alone is not).
    for (const [index, kind] of [[12, 'a half of a class beside its other half'], [13, 'a group that replaces a subject, beside the class\'s lesson of it'], [14, 'the class\'s lesson, beside the lesson of a group that replaces its subject']] as const) {
      await check(`(fp-u) a forged \`moves\` that names a lesson of ${kind} is refused as stale and writes nothing`, async () => {
        const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[index]!, letters: 'AB', pupils: 8 });
        const admin_ = adminOf(seeded_);
        const clock_ = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
        const first = seeded_.classes[0]!.id;
        const lessons = await q<{ id: string; day: number; start: string; end: string; subjectId: string; teacherId: string }>(
          `SELECT l.id, l."dayOfWeek" AS day, l."startTime"::text AS start, l."endTime"::text AS "end", l."subjectId", l."teacherId" FROM "MasterLessons" l
            WHERE l."academicYearId" = $1 AND l."studentGroupId" = $2 AND NOT l."isLocked" AND NOT l."isParked" AND NOT l."fromPlacement"
              AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
            ORDER BY l."dayOfWeek", l."startTime"`,
          [seeded_.year, first],
        );
        const [moved, taken] = [lessons[0]!, lessons[1]!];
        const pupils = (await q<{ id: string }>(`SELECT id FROM "Users" WHERE "studentGroupId" = $1 ORDER BY id`, [first])).map((row) => row.id);
        const group = async (column: 'halfOfId' | 'replacesSubjectId', value: string, members: string[]) => {
          const id = (await q<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "${column}", "updatedAt") VALUES ($1, $2, $3, 'TEACHING_GROUP', 7, $4, now()) RETURNING id`, [seeded_.school, seeded_.year, `Grupp ${column} ${randomUUID().slice(0, 4)}`, value]))[0]!.id;
          await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") SELECT $1, $2, s FROM unnest($3::uuid[]) s`, [seeded_.school, id, members]);
          return id;
        };
        const lessonOfGroup = async (groupId: string) => {
          const [teacher] = await q<{ id: string }>(`SELECT id FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' AND id <> $6 AND id NOT IN (SELECT "teacherId" FROM "MasterLessons" WHERE "academicYearId" = $2 AND "dayOfWeek" = $3 AND "startTime" < $5::time AND "endTime" > $4::time AND "teacherId" IS NOT NULL) ORDER BY id LIMIT 1`, [seeded_.school, seeded_.year, moved.day, moved.start, moved.end, moved.teacherId]);
          return (await q<{ id: string }>(`INSERT INTO "MasterLessons" ("schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","isGenerated","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7::time,$8::time,true,now()) RETURNING id`, [seeded_.school, seeded_.year, moved.subjectId, groupId, teacher!.id, moved.day, moved.start, moved.end]))[0]!.id;
        };
        let named: string;
        if (index === 12) {
          // The lesson becomes a lesson of one half, and the other half has a lesson at the same time.
          const half = await group('halfOfId', first, pupils.slice(0, 4));
          const otherHalf = await group('halfOfId', first, pupils.slice(4));
          await owner.query(`UPDATE "MasterLessons" SET "studentGroupId" = $2 WHERE id = $1`, [moved.id, half]);
          await lessonOfGroup(otherHalf);
          named = moved.id;
        } else {
          // The class's lesson stands, and a group that replaces its subject (for some of its pupils) has a lesson at the same time.
          const replacing = await group('replacesSubjectId', moved.subjectId, pupils.slice(0, 3));
          const lessonOfReplacing = await lessonOfGroup(replacing);
          named = index === 13 ? lessonOfReplacing : moved.id;
        }
        // A brick for the Ta in to lay: another lesson of the class, taken out of the schedule.
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [taken.id]);
        const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'CLASS', studentGroupId: first }, admin_);
        assert.ok(proposal_.placed.length >= 1, `there is a brick to lay: ${JSON.stringify(proposal_.left)}`);
        const laidAt = proposal_.placed[0]!;
        const snapshot = async () => await q<object>(`SELECT id, "dayOfWeek", "startTime"::text, "endTime"::text, "isLocked", "studentGroupId", "roomId" FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [seeded_.year]);
        const before = await snapshot();
        const versionsBefore = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n);
        const forged = await refusal(fill.apply({ academicYearId: seeded_.year, basis: proposal_.basis, items: [{ key: laidAt.key, dayOfWeek: laidAt.dayOfWeek, startTime: clock_(laidAt.startMinutes), roomId: laidAt.roomId, moves: [{ lessonId: named, dayOfWeek: 5, startTime: '15:00' }] }] }, admin_));
        assert.deepEqual([forged.status, forged.code], [409, 'BOARD_FILL_STALE'], `${kind} is not moved: ${JSON.stringify(forged)}`);
        assert.deepEqual(await snapshot(), before, 'nothing is written: the brick is not laid and no lesson moved');
        assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [seeded_.year]))[0]!.n), versionsBefore, 'no version describes a change that never happened');
      });
    }

    // The other half of "stands alone": a half of a class that has no lesson beside it IS a unit of one, the move round moves it for a brick, and Ta in must take in what it proposed (g567: it refused the
    // proposal for the group's kind, 409 BOARD_FILL_STALE, and the same proposal came back every time).
    await check('(fp-v) a proposal that moves a lesson of a half of a class that stands alone is taken in, and the lesson stands where the proposal put it, locked', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[15]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const first = seeded_.classes[0]!.id;
      type Row = { id: string; day: number; start: string; end: string; teacherId: string | null; subjectId: string };
      const minutesOf_ = (clockText: string): number => Number(clockText.slice(0, 2)) * 60 + Number(clockText.slice(3, 5));
      const lessonsOf = await q<Row>(`SELECT id, "dayOfWeek" AS day, "startTime"::text AS start, "endTime"::text AS "end", "teacherId", "subjectId" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "isParked" = false AND "fromPlacement" = false ORDER BY "dayOfWeek", "startTime"`, [seeded_.year, first]);
      const inBlock = new Set((await q<{ subjectId: string }>(`SELECT "subjectId" FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "blockId" IS NOT NULL`, [seeded_.year, first])).map((row) => row.subjectId));
      let pair: { brick: Row; blocker: Row } | null = null;
      for (const brick of lessonsOf) {
        if (brick.teacherId === null || inBlock.has(brick.subjectId)) continue;
        for (const blocker of lessonsOf) {
          if (blocker.id === brick.id || inBlock.has(blocker.subjectId) || blocker.teacherId === brick.teacherId || minutesOf_(blocker.end) - minutesOf_(blocker.start) !== minutesOf_(brick.end) - minutesOf_(brick.start)) continue;
          const [busy] = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "teacherId" = $2 AND "dayOfWeek" = $3 AND "startTime" < $5::time AND "endTime" > $4::time AND id <> $6`, [seeded_.year, brick.teacherId, blocker.day, blocker.start, blocker.end, brick.id]);
          if (Number(busy!.n) === 0) {
            pair = { brick, blocker };
            break;
          }
        }
        if (pair) break;
      }
      assert.ok(pair, 'the fixture has a lesson of a class whose teacher is free in the hour of another lesson of it');
      const { brick: gone, blocker } = pair;
      // The blocker is a lesson of a half of the class (the pupils of the class are the half's), and the other half has no lesson at its time.
      const pupils = (await q<{ id: string }>(`SELECT id FROM "Users" WHERE "studentGroupId" = $1`, [first])).map((row) => row.id);
      const half = (await q<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "halfOfId", "updatedAt") VALUES ($1, $2, 'Halvan', 'TEACHING_GROUP', 7, $3, now()) RETURNING id`, [seeded_.school, seeded_.year, first]))[0]!.id;
      await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") SELECT $1, $2, s FROM unnest($3::uuid[]) s`, [seeded_.school, half, pupils]);
      await owner.query(`UPDATE "MasterLessons" SET "studentGroupId" = $2 WHERE id = $1`, [blocker.id, half]);
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [gone.id]);
      for (const day of [1, 2, 3, 4, 5]) {
        const closedRows: Array<[string, string]> = day === blocker.day ? [['07:00', blocker.start.slice(0, 5)], [blocker.end.slice(0, 5), '18:00']] : [['07:00', '18:00']];
        for (const [from, to] of closedRows) {
          if (from >= to) continue;
          await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,$5,'UNAVAILABLE',now())`, [seeded_.school, gone.teacherId, day, from, to]);
        }
      }
      const brickView = (await tray.trayOfYear(seeded_.year, undefined, admin_)).bricks.find((entry) => entry.studentGroupId === first && entry.subjectId === gone.subjectId && entry.teacherId === gone.teacherId)!;
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'BRICKS', bricks: [{ postId: brickView.postId, teacherId: brickView.teacherId, minutes: brickView.minutes, nth: brickView.nth }], mayMove: { max: 3 } }, admin_);
      assert.deepEqual([proposal_.placed.length, proposal_.moved.map((entry) => entry.lessonId)], [1, [blocker.id]], `the proposal moves the lesson of the half for the brick: ${JSON.stringify(proposal_.left)}`);
      const clock_ = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      const items_ = proposal_.placed.map((entry) => ({
        key: entry.key,
        dayOfWeek: entry.dayOfWeek,
        startTime: clock_(entry.startMinutes),
        roomId: entry.roomId,
        moves: proposal_.moved.filter((move) => move.forBrick === entry.key).map((move) => ({ lessonId: move.lessonId, dayOfWeek: move.to.dayOfWeek, startTime: clock_(move.to.startMinutes), ...(move.to.roomId !== null && move.to.roomId !== move.from.roomId ? { roomId: move.to.roomId } : {}) })),
      }));
      const applied_ = await fill.apply({ academicYearId: seeded_.year, basis: proposal_.basis, items: items_ }, admin_);
      assert.deepEqual(applied_.moved, [blocker.id]);
      const [now_] = await q<{ day: number; start: string; isLocked: boolean }>(`SELECT "dayOfWeek" AS day, "startTime"::text AS start, "isLocked" FROM "MasterLessons" WHERE id = $1`, [blocker.id]);
      assert.deepEqual([now_!.day, now_!.start.slice(0, 5), now_!.isLocked], [proposal_.moved[0]!.to.dayOfWeek, clock_(proposal_.moved[0]!.to.startMinutes), true], 'the lesson of the half stands where the proposal put it, locked');
    });

    await check('(fp-x) the Ångra of a round restores only while the year holds what its Ta in left, and two rounds are taken back the last first (g689 F1)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[17]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      const classes_ = [seeded_.classes[0]!.id, seeded_.classes[1]!.id];
      await takeOutOf(year_, [classes_[0]!], 4);
      await takeOutOf(year_, [classes_[1]!], 4);
      const state = () => api.withRls(admin_, (tx) => grundschemaState(tx, year_));
      const stands = async () => (await q(`SELECT id, "dayOfWeek", "startTime"::text, "roomId", "isLocked", "isParked", "exemptFrom" FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [year_]));
      const round = async (classId: string) => {
        const proposal = await fill.propose({ academicYearId: year_, scope: 'CLASS', studentGroupId: classId }, admin_);
        assert.ok(proposal.placed.length > 0, 'the round lays something');
        return fill.apply({ academicYearId: year_, basis: proposal.basis, items: itemsOf(proposal) }, admin_);
      };
      const refusedUndo = async (versionId: string, expectedState: string, what: string) => {
        const before = [await stands(), Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [year_]))[0]!.n)];
        const refused = await refusal(versions.restore(versionId, admin_, { expectedState }));
        assert.deepEqual([refused.status, refused.code], [409, 'RESTORE_CHANGED_SINCE'], what);
        assert.deepEqual([await stands(), Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [year_]))[0]!.n)], before, `${what}: nothing is written, no version saved`);
      };

      const beforeFirst = await stands();
      const first = await round(classes_[0]!);
      const afterFirst = await stands();
      const started = Date.now();
      assert.equal(await state(), first.after, 'what Ta in answered is what the year holds');
      console.log(`        (fp-x) what the year holds is read in ${Date.now() - started} ms over ${afterFirst.length} lessons; ${uptime()}`);
      const second = await round(classes_[1]!);
      assert.notEqual(second.after, first.after);
      await refusedUndo(first.versionId, first.after, 'the first round while the second stands');
      // The last first: what its restore leaves is what the first Ta in left, so the first can be taken back too.
      await versions.restore(second.versionId, admin_, { expectedState: second.after });
      assert.deepEqual(await stands(), afterFirst, 'the second round is gone and the first stands as it did');
      assert.equal(await state(), first.after, 'a restore of the version before the second round leaves what the first Ta in left');
      await versions.restore(first.versionId, admin_, { expectedState: first.after });
      assert.deepEqual(await stands(), beforeFirst);

      const third = await round(classes_[0]!);
      const [some] = await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 ORDER BY id LIMIT 1`, [year_, classes_[1]!]);
      // A stamp alone is no change: nothing would be lost.
      await owner.query(`UPDATE "MasterLessons" SET "updatedAt" = now() + interval '1 second' WHERE id = $1`, [some!.id]);
      assert.equal(await state(), third.after);
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = NOT "isLocked" WHERE id = $1`, [some!.id]);
      await refusedUndo(third.versionId, third.after, 'a lesson changed by hand since');
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = NOT "isLocked" WHERE id = $1`, [some!.id]);
      const [pupil] = await q<{ id: string }>(`SELECT id FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT' ORDER BY id LIMIT 1`, [seeded_.school]);
      await owner.query(`INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId") VALUES ($1, $2, $3)`, [seeded_.school, some!.id, pupil!.id]);
      await refusedUndo(third.versionId, third.after, 'a pupil named on a lesson since');
      await owner.query(`DELETE FROM "MasterLessonStudents" WHERE "masterLessonId" = $1 AND "studentId" = $2`, [some!.id, pupil!.id]);
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [some!.id]);
      await refusedUndo(third.versionId, third.after, 'a lesson removed since');
      // From Versioner the version is still restored, whatever the year holds: it is the school's own choice there, behind its own question.
      await versions.restore(third.versionId, admin_, {});
      // The removed lesson comes back as a new row, so the year is compared without ids.
      const content = (rows: object[]) => rows.map((row) => JSON.stringify({ ...row, id: undefined })).sort();
      assert.deepEqual(content(await stands()), content(beforeFirst));
    });

    await check('(fp-y) Ta in is refused while a Generera of the year goes, writing nothing, and not by a run whose lease has run out (g697)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[18]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      await takeOutOf(year_, [seeded_.classes[0]!.id], 3);
      const proposal = await fill.propose({ academicYearId: year_, scope: 'CLASS', studentGroupId: seeded_.classes[0]!.id }, admin_);
      assert.ok(proposal.placed.length > 0);
      const standing_ = async () => [
        Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [year_]))[0]!.n),
        Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [year_]))[0]!.n),
      ];
      const apply = () => fill.apply({ academicYearId: year_, basis: proposal.basis, items: itemsOf(proposal) }, admin_);
      await owner.query(
        `INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "leaseUntil") VALUES ($1, $2, 'RUNNING', now() + interval '5 minutes')`,
        [seeded_.school, year_],
      );
      const before = await standing_();
      const refused = await refusal(apply());
      assert.deepEqual([refused.status, refused.code], [409, 'BOARD_FILL_GENERATE_RUNNING']);
      assert.deepEqual(await standing_(), before, 'nothing written, no version');
      // A run the start has inserted is PENDING until the worker takes it, and holds Ta in off as a RUNNING one does: the condition names both (g699 L-7, a mutant without PENDING lived through the database).
      await owner.query(`UPDATE "OptimizationJobs" SET status = 'PENDING' WHERE "academicYearId" = $1`, [year_]);
      const refusedPending = await refusal(apply());
      assert.deepEqual([refusedPending.status, refusedPending.code], [409, 'BOARD_FILL_GENERATE_RUNNING']);
      assert.deepEqual(await standing_(), before, 'nothing written for a run that is still PENDING, no version');
      await owner.query(`UPDATE "OptimizationJobs" SET status = 'RUNNING' WHERE "academicYearId" = $1`, [year_]);
      await owner.query(`UPDATE "OptimizationJobs" SET "heartbeatAt" = now() - interval '10 minutes', "leaseUntil" = now() - interval '1 minute' WHERE "academicYearId" = $1`, [year_]);
      const applied = await apply();
      assert.equal(applied.laid.length, proposal.placed.length, 'a dead run holds nothing off');
    });

    await check('(fp-aa) a start of Generera and a Ta in meet at the year\'s lock (g699): a start under a Ta in that holds past 5 s is 409 SCHEDULE_BUSY and inserts no run, a start that waits for a short Ta in has its run read the grundschema as the Ta in left it, a Ta in beside the run is refused, and a hand edit beside it, a start beside a hand edit goes in, and a start and a start of schemaförslag do not deadlock', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[19]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      const group_ = seeded_.classes[0]!.id;
      const runs_ = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "OptimizationJobs" WHERE "academicYearId" = $1`, [year_]))[0]!.n);
      const locked_ = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isLocked"`, [year_]))[0]!.n);
      // The run's engine call is a stub that says what the grundschema was when it was asked and holds until the check lets it go (then the run fails, which is all it needs to do).
      const seen: number[] = [];
      let letGo!: () => void;
      const holding = new Promise<void>((resolve) => (letGo = resolve));
      const stub = {
        waitSeconds: 600,
        triggerScheduling: async () => {
          seen.push(await locked_());
          await holding;
          throw new Error('the check ends the run');
        },
      };
      const jobs = new OptimizationJobsService(stub as never, api);
      /** A transaction held open after its work (and so holding the year\'s lock) until `release` is called: the door a service gets as its `prisma`. */
      const holdOpen = () => {
        let reached!: () => void;
        let release!: () => void;
        const reachedPromise = new Promise<void>((resolve) => (reached = resolve));
        const releasePromise = new Promise<void>((resolve) => (release = resolve));
        const withRls = (user: AuthenticatedUser, work: (tx: never) => Promise<unknown>) => api.withRls(user, async (tx) => { try { return await work(tx as never); } finally { reached(); await releasePromise; } }, { timeoutMs: 120_000 });
        // The same service otherwise (a hand edit asks it for more than withRls): every other member is the real one's.
        const held = new Proxy(api, { get: (target, property) => (property === 'withRls' ? withRls : typeof Reflect.get(target, property) === 'function' ? (Reflect.get(target, property) as (...args: unknown[]) => unknown).bind(target) : Reflect.get(target, property)) });
        return { held, reached: reachedPromise, release };
      };
      const heldTaIn = () => {
        const open = holdOpen();
        return { service: new BoardFillService(open.held, tray, masters, possible, versions), reached: open.reached, release: open.release };
      };
      const proposeFor = async () => {
        await takeOutOf(year_, [group_], 4);
        const proposal = await fill.propose({ academicYearId: year_, scope: 'CLASS', studentGroupId: group_ }, admin_);
        assert.ok(proposal.placed.length > 0);
        return proposal;
      };

      // A start under a Ta in that holds past 5 s: refused with SCHEDULE_BUSY after the 5 s, and no run is inserted.
      const first = await proposeFor();
      const long = heldTaIn();
      const longDone = long.service.apply({ academicYearId: year_, basis: first.basis, items: itemsOf(first) }, admin_);
      await Promise.race([long.reached, longDone.then(() => Promise.reject(new Error('the held Ta in ended without holding the year')))]);
      const began = Date.now();
      const busy = await refusal(jobs.start(year_, admin_));
      const waited = Date.now() - began;
      assert.deepEqual([busy.status, busy.code], [409, 'SCHEDULE_BUSY']);
      assert.ok(waited >= 4_500, `the start waited for the year's lock: ${waited} ms`);
      assert.equal(await runs_(), 0, 'no run was inserted');
      long.release();
      await longDone;

      // A start that a short Ta in lets pass: the run reads the grundschema after the Ta in, the lessons it laid (locked) among them.
      const second = await proposeFor();
      const lockedBefore = await locked_();
      const short = heldTaIn();
      const shortDone = short.service.apply({ academicYearId: year_, basis: second.basis, items: itemsOf(second) }, admin_);
      await Promise.race([short.reached, shortDone.then(() => Promise.reject(new Error('the held Ta in ended without holding the year')))]);
      setTimeout(short.release, 1_000);
      await jobs.start(year_, admin_);
      const laid = (await shortDone).laid.length;
      for (let tries = 0; tries < 100 && seen.length === 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(seen, [lockedBefore + laid], 'the run read the grundschema as the Ta in left it');

      // The run goes now: a Ta in is refused for it (the run the start inserted has a lease that holds), and a hand edit is not.
      const third = await proposeFor();
      const refused = await refusal(fill.apply({ academicYearId: year_, basis: third.basis, items: itemsOf(third) }, admin_));
      assert.deepEqual([refused.status, refused.code], [409, 'BOARD_FILL_GENERATE_RUNNING']);
      const [lesson] = await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND NOT "isLocked" ORDER BY id LIMIT 1`, [year_]);
      await masters.update(lesson!.id, { isLocked: true } as never, admin_);
      letGo();
      const going = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "OptimizationJobs" WHERE "academicYearId" = $1 AND status IN ('PENDING', 'RUNNING')`, [year_]))[0]!.n);
      for (let tries = 0; tries < 100 && (await going()) > 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(await going(), 0, 'the run ended');

      // A start beside a hand edit that holds the year shared goes in at once: the two take the lock shared, as hand edits do beside each other.
      const edit = holdOpen();
      const [other] = await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND NOT "isLocked" ORDER BY id LIMIT 1`, [year_]);
      const editing = new MasterLessonsService(edit.held, realtime, notifications).update(other!.id, { isLocked: true } as never, admin_);
      await Promise.race([edit.reached, editing.then(() => Promise.reject(new Error('the held hand edit ended without holding the year')))]);
      const startedAt = Date.now();
      await jobs.start(year_, admin_);
      assert.ok(Date.now() - startedAt < 3_000, `the start did not wait for the hand edit: ${Date.now() - startedAt} ms`);
      edit.release();
      await editing;
      for (let tries = 0; tries < 100 && (await going()) > 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 100));

      // The order of the two locks a start takes (the year's lock shared, then the start lock) is the order a start of schemaförslag takes them in (the year's lock exclusive, then the start
      // lock, schedule-candidates.service.ts): no start waits for the year's lock with the start lock in hand (g699 L-6). A start that took them the other way round would deadlock with it
      // (40P01), in one round of two. The start of schemaförslag is played by hand here, in its order.
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      for (let round = 0; round < 12; round += 1) {
        const other = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
        await other.connect();
        const candidates = (async () => {
          try {
            await other.query('BEGIN');
            await other.query(`SET LOCAL lock_timeout = '5s'`);
            await other.query(`SELECT pg_advisory_xact_lock(hashtext('grundschema-regenerate'), hashtext($1::uuid::text))`, [year_]);
            await pause(Math.floor(Math.random() * 30));
            await other.query(`SELECT pg_advisory_xact_lock(hashtext('grundschema-solve-start'), hashtext($1::uuid::text))`, [year_]);
            await pause(30);
            await other.query('COMMIT');
            return 'ok';
          } catch (error) {
            await other.query('ROLLBACK').catch(() => undefined);
            return (error as { code?: string }).code ?? String(error);
          }
        })();
        const generera = pause(Math.floor(Math.random() * 30)).then(() => jobs.start(year_, admin_).then(() => 'ok', (error: unknown) => (error instanceof HttpException ? String(error.getStatus()) : `${(error as { code?: string }).code ?? String(error)}`)));
        const [a, b] = await Promise.all([candidates, generera]);
        await other.end();
        assert.ok(a === 'ok' && (b === 'ok' || b === '409'), `no deadlock between a start of schemaförslag and a start of Generera: ${a}, ${b}`);
        for (let tries = 0; tries < 100 && (await going()) > 0; tries += 1) await pause(100);
      }
    });

    await check('(fp-ac) Lås upp omgången: the lessons of a Ta in are handed to the engine, unlocked and the machine\'s, after a version, with a line in the log for each and nothing moved (E13)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[20]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      const release = new FillReleaseService(api, masters, versions);
      await takeOutOf(year_, [seeded_.classes[0]!.id], 4);
      const proposal = await fill.propose({ academicYearId: year_, scope: 'CLASS', studentGroupId: seeded_.classes[0]!.id }, admin_);
      const applied = await fill.apply({ academicYearId: year_, basis: proposal.basis, items: itemsOf(proposal) }, admin_);
      const ids = applied.laid.map((entry) => entry.lessonId);
      assert.ok(ids.length > 0);
      const flagsOf = async (some: string[]) => q<{ id: string; isLocked: boolean; isGenerated: boolean; day: number; start: string; roomId: string | null }>(`SELECT id, "isLocked", "isGenerated", "dayOfWeek" AS day, "startTime"::text AS start, "roomId" FROM "MasterLessons" WHERE id = ANY($1::uuid[]) ORDER BY id`, [some]);
      const before = await flagsOf(ids);
      assert.ok(before.every((lesson) => lesson.isLocked && !lesson.isGenerated), 'what the fill laid is the school\'s: locked, by hand');
      // "Får flytta" moves what the swap search does not hold as a wall: a locked lesson is one, whatever its owner.
      const wallsOf = async () =>
        api.withRls(admin_, async (tx) => {
          const context = new SwapContext(await readSwapData(tx, admin_, year_), {});
          return ids.map((id) => context.unitOf.get(id)?.locked);
        });
      assert.ok((await wallsOf()).every((locked) => locked === true), 'what the fill laid is a wall to the move round');
      const versionsBefore = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [year_]))[0]!.n);
      const logsBefore = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE "academicYearId" = $1`, [year_]))[0]!.n);

      const handed = await release.release({ academicYearId: year_, lessonIds: ids }, admin_);
      assert.deepEqual({ released: handed.released, already: handed.already, kept: handed.kept }, { released: ids.length, already: 0, kept: [] });
      const after = await flagsOf(ids);
      assert.ok(after.every((lesson) => !lesson.isLocked && lesson.isGenerated), 'unlocked, and the machine\'s');
      assert.deepEqual(after.map(({ id, day, start, roomId }) => ({ id, day, start, roomId })), before.map(({ id, day, start, roomId }) => ({ id, day, start, roomId })), 'nothing moved');
      assert.ok((await wallsOf()).every((locked) => locked === false), 'and no wall to the move round: "får flytta" may move them');
      // From now on they are what the next Generera replaces, and no longer what it keeps.
      const replaced = await owner.query<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isParked" = false AND "fromPlacement" = false AND "isGenerated" = true AND "isLocked" = false`, [year_]);
      assert.ok(ids.every((id) => replaced.rows.some((row) => row.id === id)), 'the lessons Generera replaces now include the omgång');
      // The version before, the change log, and the state the Ångra is held to.
      assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [year_]))[0]!.n), versionsBefore + 1);
      const [version] = await q<{ name: string; id: string }>(`SELECT id, name FROM "ScheduleVersions" WHERE id = $1`, [handed.versionId]);
      assert.equal(version!.name, 'Före överlämning till motorn');
      const logs = await q<{ action: string; before: { isLocked: boolean; isGenerated: boolean }; after: { isLocked: boolean; isGenerated: boolean } }>(`SELECT action, before, after FROM "ScheduleChangeLogs" WHERE "academicYearId" = $1 AND "masterLessonId" = ANY($2::uuid[]) ORDER BY "createdAt" DESC LIMIT $3`, [year_, ids, ids.length]);
      assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE "academicYearId" = $1`, [year_]))[0]!.n), logsBefore + ids.length);
      assert.ok(logs.every((log) => log.action === 'UPDATE' && log.before.isLocked && !log.before.isGenerated && !log.after.isLocked && log.after.isGenerated));
      assert.match(handed.after, /^[0-9a-f]{32}$/, 'the state the Ångra is held to');

      // Twice: counted as already, and nothing written, no version.
      const again = await release.release({ academicYearId: year_, lessonIds: ids }, admin_);
      assert.deepEqual({ released: again.released, already: again.already, versionId: again.versionId }, { released: 0, already: ids.length, versionId: null });
      assert.equal(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [year_]))[0]!.n), versionsBefore + 1);

      // What is not the engine's: a lesson on the tray, one with an exemption, one with another class: left, by name, and the rest handed over.
      const [more] = await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isLocked" = true AND "isGenerated" = false AND "isParked" = false ORDER BY id LIMIT 1`, [year_]);
      if (more) {
        await owner.query(`UPDATE "MasterLessons" SET "exemptFrom" = ARRAY['FRAME'] WHERE id = $1`, [more.id]);
        const partly = await release.release({ academicYearId: year_, lessonIds: [more.id] }, admin_);
        assert.deepEqual(partly.kept, [{ lessonId: more.id, reason: 'EXEMPT' }]);
        assert.equal(partly.released, 0);
      }

      // A lesson that is gone is 409 BOARD_FILL_STALE and nothing is written.
      const gone = await refusal(release.release({ academicYearId: year_, lessonIds: [randomUUID()] }, admin_));
      assert.deepEqual([gone.status, gone.code], [409, 'BOARD_FILL_STALE']);

      // No hand-over while a Generera of the year goes.
      await owner.query(`INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "leaseUntil") VALUES ($1, $2, 'RUNNING', now() + interval '5 minutes')`, [seeded_.school, year_]);
      const running = await refusal(release.release({ academicYearId: year_, lessonIds: ids }, admin_));
      assert.deepEqual([running.status, running.code], [409, 'BOARD_RELEASE_GENERATE_RUNNING']);
    });

    await check('(fp-ad) Lås upp omgången, what the first check does not hold (E13, review g715): another school\'s or another year\'s lessons are not handed over, three at once make one version and one line each, the version is the one before and puts the flags back, the log names who, and the staff room is told', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[21]!, letters: 'AB', pupils: 8 });
      const stranger_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[22]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      const release = new FillReleaseService(api, masters, versions);
      await takeOutOf(year_, [seeded_.classes[0]!.id], 6);
      const proposal = await fill.propose({ academicYearId: year_, scope: 'CLASS', studentGroupId: seeded_.classes[0]!.id }, admin_);
      const applied = await fill.apply({ academicYearId: year_, basis: proposal.basis, items: itemsOf(proposal) }, admin_);
      const ids = applied.laid.map((entry) => entry.lessonId);
      assert.ok(ids.length >= 3);
      const flagsOf = async (some: string[]) => q<{ id: string; isLocked: boolean; isGenerated: boolean }>(`SELECT id, "isLocked", "isGenerated" FROM "MasterLessons" WHERE id = ANY($1::uuid[]) ORDER BY id`, [some]);
      const before = await flagsOf(ids);

      // Another school's lessons, with its year or with this one, and a lesson of another year of this school: nothing is handed over and nothing is written.
      const strangers = (await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id LIMIT 3`, [stranger_.year])).map((row) => row.id);
      const versionsOfYear = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = ANY($1::uuid[])`, [[year_, stranger_.year]]))[0]!.n);
      const versionsAt = await versionsOfYear();
      assert.deepEqual((await refusal(release.release({ academicYearId: year_, lessonIds: strangers }, admin_))).code, 'BOARD_FILL_STALE');
      assert.deepEqual((await refusal(release.release({ academicYearId: year_, lessonIds: [...ids, strangers[0]!] }, admin_))).code, 'BOARD_FILL_STALE');
      assert.equal((await refusal(release.release({ academicYearId: stranger_.year, lessonIds: strangers }, admin_))).status, 404);
      const otherYear = (await q<{ id: string }>(`INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'next', current_date + 400, current_date + 700, false, 'NIOARIG', now()) RETURNING id`, [seeded_.school]))[0]!.id;
      await owner.query(`UPDATE "MasterLessons" SET "academicYearId" = $2 WHERE id = $1`, [ids[0]!, otherYear]);
      assert.equal((await refusal(release.release({ academicYearId: year_, lessonIds: [ids[0]!] }, admin_))).code, 'BOARD_FILL_STALE', 'a lesson of another year is not the year\'s');
      await owner.query(`UPDATE "MasterLessons" SET "academicYearId" = $2 WHERE id = $1`, [ids[0]!, year_]);
      assert.deepEqual(await flagsOf(ids), before, 'nothing written');
      assert.equal(await versionsOfYear(), versionsAt, 'no version');

      // Three at once: one hands over and makes the version, the others find them handed over (the year's lock), and each lesson has one line.
      const told_ = told.length;
      const settled = await Promise.allSettled([1, 2, 3].map(() => release.release({ academicYearId: year_, lessonIds: ids }, admin_)));
      const done = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
      assert.equal(done.length, 3, JSON.stringify(settled.filter((result) => result.status === 'rejected')));
      assert.deepEqual(done.map((result) => result.released).sort(), [0, 0, ids.length]);
      assert.equal(await versionsOfYear(), versionsAt + 1, 'one version');
      const logs = await q<{ masterLessonId: string; actorId: string | null; before: { isLocked: boolean }; after: { isLocked: boolean } }>(`SELECT "masterLessonId", "actorId", before, after FROM "ScheduleChangeLogs" WHERE "academicYearId" = $1 AND "masterLessonId" = ANY($2::uuid[]) AND action = 'UPDATE' AND (after->>'isGenerated')::boolean IS TRUE`, [year_, ids]);
      assert.equal(logs.length, ids.length, 'one line for each lesson');
      assert.ok(logs.every((log) => log.actorId === admin_.userId && log.before.isLocked && !log.after.isLocked), 'who did it, and what the flags were');
      assert.ok(told.slice(told_).some((entry) => ids.every((id) => entry.options?.lessonIds?.includes(id))), 'the staff room is told of the lessons');

      // The version is the one BEFORE the write: restored, the lessons are locked and the school\'s again, the same lessons.
      const handed = done.find((result) => result.released > 0)!;
      const idsBefore = (await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [year_])).map((row) => row.id);
      await versions.restore(handed.versionId!, admin_, { expectedState: handed.after });
      assert.ok((await flagsOf(ids)).every((lesson) => lesson.isLocked && !lesson.isGenerated), 'locked and the school\'s again');
      assert.deepEqual((await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [year_])).map((row) => row.id), idsBefore, 'no lesson made again');
    });

    await check('(fp-z) a parallel block with every lesson out is laid back as cards and taken in whole: a lesson for each post at each time, a room each, all locked (E7c)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: BLOCK_SLUG, letters: 'AB', pupils: 10 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      const [block] = await q<{ id: string; name: string }>(`SELECT id, name FROM "TeachingBlocks" WHERE "academicYearId" = $1 ORDER BY name, id LIMIT 1`, [year_]);
      const posts = await q<{ id: string; studentGroupId: string; subjectId: string; lessonsPerWeek: number }>(`SELECT id, "studentGroupId", "subjectId", "lessonsPerWeek" FROM "TeachingRequirements" WHERE "blockId" = $1 ORDER BY id`, [block!.id]);
      assert.ok(posts.length >= 2, `the block has several posts: ${posts.length}`);
      const lessonsOf = async () =>
        q<{ id: string; studentGroupId: string; day: number; start: string; roomId: string | null; isLocked: boolean }>(
          `SELECT l.id, l."studentGroupId", l."dayOfWeek" AS day, l."startTime"::text AS start, l."roomId", l."isLocked" FROM "MasterLessons" l
            JOIN "TeachingRequirements" r ON r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId"
           WHERE r."blockId" = $1 AND l."isParked" = false ORDER BY l."dayOfWeek", l."startTime", l."studentGroupId"`,
          [block!.id],
        );
      const sessions = posts[0]!.lessonsPerWeek;
      assert.equal((await lessonsOf()).length, posts.length * sessions, 'the fixture lays every card of the block');
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [(await lessonsOf()).map((lesson) => lesson.id)]);

      const proposal = await fill.propose({ academicYearId: year_, scope: 'SCHOOL' }, admin_);
      const ofBlock = proposal.placed.filter((entry) => entry.blockId === block!.id);
      assert.equal(ofBlock.length, posts.length * sessions, `every lesson of the block is laid: ${ofBlock.length}, left ${JSON.stringify(proposal.left.map((entry) => entry.reason))}`);
      const timesOf = new Map<string, number>();
      for (const entry of ofBlock) timesOf.set(`${entry.dayOfWeek} ${entry.startMinutes}`, (timesOf.get(`${entry.dayOfWeek} ${entry.startMinutes}`) ?? 0) + 1);
      assert.deepEqual([...timesOf.values()], Array.from({ length: sessions }, () => posts.length), 'a lesson for each post at each of the card\'s times');
      const rooms = new Map<string, Set<string | null>>();
      for (const entry of ofBlock) rooms.set(`${entry.dayOfWeek} ${entry.startMinutes}`, (rooms.get(`${entry.dayOfWeek} ${entry.startMinutes}`) ?? new Set()).add(entry.roomId));
      assert.ok([...rooms.values()].every((set) => set.size === posts.length), 'a room each');

      const applied = await fill.apply({ academicYearId: year_, basis: proposal.basis, items: itemsOf(proposal) }, admin_);
      assert.equal(applied.laid.length, proposal.placed.length);
      const stands = await lessonsOf();
      assert.equal(stands.length, posts.length * sessions);
      assert.ok(stands.every((lesson) => lesson.isLocked), 'the block is locked whole, so that Generera is not refused with a partly locked block');
      const tray_ = await tray.trayOfYear(year_, undefined, admin_);
      assert.deepEqual(tray_.bricks.filter((brick) => brick.blockId === block!.id), [], 'nothing of the block is left to lay');
    });

    await check('(fp-ab) a Ta in of 160 bricks of which 135 are the lessons of eighteen parked blocks that name three pupils each costs some twenty-two statements a lesson and fits the time Ta in is given (g698)', async () => {
      // The dearest Ta in with cards: the fixture's six blocks and twelve copies of them (so that the school has eighteen), every lesson of them parked and naming three pupils of its own group (the
      // rewrite of a lesson's audience and its room's needs are read for each: the cards written from requirements cost eleven a lesson, these twenty-two), and 25 lessons of the classes among them.
      const seeded_ = await seedHogstadium(owner, { slug: BLOCK_NAMED_SLUG, letters: 'ABCDEF', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      const originals = seeded_.blockGroups.map((entry) => entry.groupId);
      let copy = 0;
      let subjects = 0;
      for (const blockId of new Set(seeded_.blockGroups.map((entry) => entry.blockId))) {
        for (let again = 0; again < 2; again += 1) {
          copy += 1;
          const [block] = await q<{ name: string }>(`SELECT name FROM "TeachingBlocks" WHERE id = $1`, [blockId]);
          const [made] = await q<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [seeded_.school, year_, `${block!.name} kopia ${copy}`]);
          for (const post of seeded_.blockGroups.filter((entry) => entry.blockId === blockId)) {
            const [subject] = await q<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [seeded_.school, `${post.name} kopia ${copy}`, `K${copy}-${subjects += 1}`]);
            const [group] = await q<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'TEACHING_GROUP', $4, now()) RETURNING id`, [seeded_.school, year_, `Kopia ${copy} ${post.name} ${post.year}`, post.year + 7]);
            await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") SELECT $1, $2, "studentId" FROM "StudentGroupMembers" WHERE "studentGroupId" = $3`, [seeded_.school, group!.id, post.groupId]);
            await owner.query(
              `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "blockId", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 60, $7, now())`,
              [seeded_.school, year_, subject!.id, group!.id, post.teacherId, post.lessons, made!.id],
            );
            // The copy's lessons are the original's (the same days and times), parked: a brick that is a lesson is written by updateIn, which rewrites what the lesson names.
            await owner.query(
              `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt", "isParked")
               SELECT "schoolId", "academicYearId", $3, $4, "teacherId", "dayOfWeek", "startTime", "endTime", now(), true FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2`,
              [year_, post.groupId, subject!.id, group!.id],
            );
          }
        }
      }
      await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[])`, [year_, originals]);
      // Three pupils named on each of them, members of the lesson's own group: they are free whenever the lesson is, and so the Ta in is not refused for them, but the lesson names them.
      await owner.query(
        `INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId")
         SELECT l."schoolId", l.id, u.id FROM "MasterLessons" l
           CROSS JOIN LATERAL (SELECT m."studentId" AS id FROM "StudentGroupMembers" m WHERE m."studentGroupId" = l."studentGroupId" ORDER BY md5(l.id::text || m."studentId"::text) LIMIT 3) u
          WHERE l."academicYearId" = $1 AND l."isParked"`,
        [year_],
      );
      const cardBricks = (await tray.trayOfYear(year_, undefined, admin_)).bricks.filter((brick) => brick.card !== undefined).length;
      assert.equal(cardBricks, 135, 'the eighteen blocks have 135 lessons');
      await owner.query(
        `DELETE FROM "MasterLessons" WHERE id IN (SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[]) ORDER BY md5(id::text) LIMIT $3)`,
        [year_, seeded_.classes.map((entry) => entry.id), FILL_MAX_BRICKS - cardBricks],
      );
      const proposal = await fill.propose({ academicYearId: year_, scope: 'SCHOOL' }, admin_);
      assert.ok(proposal.placed.filter((entry) => entry.blockId !== undefined).length >= 100, `the blocks are laid as cards: ${proposal.placed.filter((entry) => entry.blockId !== undefined).length} of 135, left ${JSON.stringify(proposal.left.map((entry) => entry.reason))}`);
      let laid = 0;
      const statements = await statementsDuring(async () => {
        laid = (await fill.apply({ academicYearId: year_, basis: proposal.basis, items: itemsOf(proposal) }, admin_)).laid.length;
      });
      const slope = statements.length / laid;
      // The gateway's own time a write (0.06 to 0.1 s a lesson, 0.16 s for the dearest) as in (fp-w); the statements at the 20 ms of the production database.
      const seconds = statements.length * 0.02 + 0.16 * laid;
      console.log(`        (fp-ab) ${laid} lessons of ${proposal.placed.length} placed (${proposal.placed.filter((entry) => entry.blockId !== undefined).length} of them cards) named three pupils each: ${statements.length} statements, ${slope.toFixed(1)} a lesson, ${seconds.toFixed(0)} s at 20 ms and Ta in is given ${applyTimeoutMs(laid) / 1000} s; ${uptime()}`);
      // 21.9 to 22.0 measured (cards written from requirements are 10.9, singles 6 to 8): a quarter above, and a floor below which the lessons no longer name anybody.
      assert.ok(slope <= 28, `a lesson of a card that names three pupils was 22 statements: ${slope}`);
      assert.ok(slope >= 15, `the probe no longer writes lessons that name pupils (a card laid from requirements is 11 a lesson): ${slope}`);
      assert.ok(seconds * 1000 <= applyTimeoutMs(laid), `${laid} lessons take ${seconds.toFixed(0)} s at 20 ms and Ta in is given ${applyTimeoutMs(laid) / 1000} s: it would run out`);
    });

    await check('(fp-w) what a write costs where it costs most is some twelve statements a lesson (VÄG A, write-batch.ts; fifty before it) and is held to the time Ta in is given: lessons put back from the tray in a school that publishes in Direkt, at the 20 ms of the production database', async () => {
      // The school of the dearest write a Ta in has: published (a year of three weeks and a half in 2096), lessons of the classes parked with their published rows standing, as a park leaves them, and the
      // teachers' hours closed where they stood, so that the proposal puts every one on another place and its rows move with it (its judge, the rows moved, the guard of the school's answer, the log and
      // the telling). Before Väg A it was 47 to 52 statements a lesson; the batch reads what is the same for every lesson once.
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[16]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      await owner.query(`UPDATE "AcademicYears" SET "startDate" = '2096-08-13', "endDate" = '2096-09-06' WHERE id = $1`, [seeded_.year]);
      await publications.legacyPublish({ academicYearId: seeded_.year, fromDate: '2096-08-13' }, admin_);
      await reach.acknowledge(admin_);
      // Lessons of the classes, whichever they are (the school's own, not a block's): what is put back is what a school parks, not one subject.
      const own = await q<{ id: string; teacherId: string; dayOfWeek: number; startTime: string; endTime: string }>(
        `SELECT l.id, l."teacherId", l."dayOfWeek", l."startTime"::text AS "startTime", l."endTime"::text AS "endTime" FROM "MasterLessons" l
          WHERE l."academicYearId" = $1 AND l."studentGroupId" = ANY($2::uuid[]) AND l."teacherId" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
          ORDER BY md5(l.id::text) LIMIT 18`,
        [seeded_.year, seeded_.classes.map((entry) => entry.id)],
      );
      assert.equal(own.length, 18, 'the classes have eighteen lessons of their own');
      await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = ANY($1::uuid[])`, [own.map((entry) => entry.id)]);
      for (const lesson of own) {
        await owner.query(
          `INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,$5,'UNAVAILABLE',now())`,
          [seeded_.school, lesson.teacherId, lesson.dayOfWeek, lesson.startTime, lesson.endTime],
        );
      }
      const bricksOf = async () => (await tray.trayOfYear(seeded_.year, undefined, admin_)).bricks.filter((brick) => brick.lessonId !== null && brick.cannotPlace === null);
      const ask = async (count: number) => ({ academicYearId: seeded_.year, scope: 'BRICKS' as const, bricks: (await bricksOf()).slice(0, count).map((brick) => ({ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth })) });
      const takeIn = async (count: number) => {
        const proposal = await fill.propose(await ask(count), admin_);
        assert.equal(proposal.placed.length, count, 'every lesson is put back');
        let applied: Awaited<ReturnType<typeof fill.apply>> | undefined;
        const sent = await statementsDuring(async () => void (applied = await fill.apply({ academicYearId: seeded_.year, basis: proposal.basis, items: itemsOf(proposal) }, admin_)));
        assert.equal(applied!.laid.length, count);
        return sent.length;
      };
      const six = await takeIn(6);
      const twelve = await takeIn(12);
      // Each Ta in puts some lessons back and the others stay parked: the second asks for the next twelve, which the first left on the tray.
      const slope = (twelve - six) / 6;
      const fixed = six - 6 * slope;
      // The gateway's own time a write (0.06 to 0.1 s a lesson, 0.16 s put back in Direkt with a sister school, 0.2 s a move in a school of 60 classes, measured as the computers' cpu) is taken at 0.16 s.
      const ownSeconds = 0.16;
      const seconds = (fixed + slope * FILL_MAX_WRITES) * 0.02 + ownSeconds * FILL_MAX_WRITES;
      console.log(`        (fp-w) a Ta in of 6 and of 12 lessons put back in Direkt: ${six} and ${twelve} statements, ${slope.toFixed(1)} a lesson and ${fixed.toFixed(0)} fixed; ${FILL_MAX_WRITES} such writes take ${seconds.toFixed(0)} s at 20 ms and Ta in is given ${applyTimeoutMs(FILL_MAX_WRITES) / 1000} s; ${uptime()}`);
      // The lessons are drawn at random, and a class, a subject or a room that is new to the Ta in costs its first reads. Measured at 12.0 to 18.3 a lesson in 100 runs (mean 15.1, sd 1.4; two runs at 18.3, which
      // 18 failed; about twice a lesson laid in the grundschema, 7.4; 48 before Väg A). The ceiling is 21: above the most measured by a margin, below the 21.5 and 21.7 that two of the review's degradations cost (g584: the
      // board's facts read for each lesson, the year's lessons read for each lesson), so that a Ta in that began to send a fifth more statements a lesson is seen. The floor tells a Ta in that puts parked lessons back
      // from one that lays new ones (7 to 8); it does NOT tell a school with no published rows to move (10.7 to 13.5 in seven runs), which g584 L-3 asked it to (a floor does not separate them: the draw's spread is wider than the difference).
      assert.ok(slope <= 21, `a lesson put back in Direkt was 48 statements before Väg A, and is 12 to 18.3 here, from six to twelve lessons and from twenty-four to forty-eight (scripts/bench/ta-in-satser.ts, TILLBAKA; one of them is the lesson's rows held in id order, #576): ${slope}`);
      assert.ok(slope >= 10, `a lesson put back in Direkt costs more than one laid in the grundschema (7 to 8): the probe no longer measures the dearest write if it is ${slope}`);
      assert.ok(seconds * 1000 <= applyTimeoutMs(FILL_MAX_WRITES), `${FILL_MAX_WRITES} lessons put back in Direkt take ${seconds.toFixed(0)} s at 20 ms and Ta in is given ${applyTimeoutMs(FILL_MAX_WRITES) / 1000} s: it would run out`);
    });

    await check('(fp-ae) the groups a subject has in a year, with pupils from two classes, are proposed at one time, a room each, taken in whole and locked (E14), and the judge has let every lesson through', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: UNIT_SLUG, letters: 'AB', pupils: 10 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      // Two språkval groups of the first year become two groups of one subject (they were in a block, with a subject each): their pupils are disjoint and from both classes, their teachers are two.
      const [first, second] = seeded_.blockGroups.filter((entry) => entry.year === 0 && entry.kind === 'LANG');
      assert.notEqual(first!.teacherId, second!.teacherId, 'two teachers');
      const groups = [first!.groupId, second!.groupId];
      await owner.query(`UPDATE "TeachingRequirements" SET "blockId" = NULL, "subjectId" = $2 WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($3::uuid[])`, [year_, first!.subjectId, groups]);
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[])`, [year_, groups]);
      const sessions = first!.lessons;
      const proposal = await fill.propose({ academicYearId: year_, scope: 'GRADE', gradeLevel: 7 }, admin_);
      const ofUnit = proposal.placed.filter((entry) => groups.includes(entry.studentGroupId));
      assert.equal(ofUnit.length, 2 * sessions, `both groups' lessons are laid: ${ofUnit.length}, left ${JSON.stringify(proposal.left.filter((entry) => groups.includes(entry.studentGroupId)).map((entry) => entry.reason))}`);
      assert.ok(ofUnit.every((entry) => entry.blockId === undefined), 'a unit is no block');
      const at = new Map<string, Array<{ group: string; room: string | null }>>();
      for (const entry of ofUnit) at.set(`${entry.dayOfWeek} ${entry.startMinutes}`, [...(at.get(`${entry.dayOfWeek} ${entry.startMinutes}`) ?? []), { group: entry.studentGroupId, room: entry.roomId }]);
      assert.equal(at.size, sessions, 'one time for each lesson of the two groups');
      for (const [time, laid] of at) {
        assert.deepEqual(laid.map((entry) => entry.group).sort(), [...groups].sort(), `both groups at ${time}`);
        assert.equal(new Set(laid.map((entry) => entry.room)).size, 2, `a room each at ${time}`);
      }
      const applied = await fill.apply({ academicYearId: year_, basis: proposal.basis, items: itemsOf(proposal) }, admin_);
      assert.equal(applied.laid.length, proposal.placed.length);
      const stands = await q<{ isLocked: boolean; start: string; day: number }>(`SELECT "isLocked", "startTime"::text AS start, "dayOfWeek" AS day FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[]) AND "isParked" = false`, [year_, groups]);
      assert.equal(stands.length, 2 * sessions);
      assert.ok(stands.every((lesson) => lesson.isLocked), 'what the fill laid is locked');
      assert.equal(new Set(stands.map((lesson) => `${lesson.day} ${lesson.start}`)).size, sessions, 'the two groups stand at one time each');
    });

    await check('(fp-ag) a chain of two moves: the lesson in the brick\'s one hour can only go where a second stands, which goes to a free place, and Ta in writes the second first (E15)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[24]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const first = seeded_.classes[0]!.id;
      type Row = { id: string; day: number; start: string; end: string; teacherId: string; subjectId: string };
      const minutesOf = (clockText: string): number => Number(clockText.slice(0, 2)) * 60 + Number(clockText.slice(3, 5));
      const clock_ = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      const length = (row: Row) => minutesOf(row.end) - minutesOf(row.start);
      const inBlock = new Set((await q<{ subjectId: string }>(`SELECT "subjectId" FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "blockId" IS NOT NULL`, [seeded_.year, first])).map((row) => row.subjectId));
      const lessonsOf = (await q<Row>(`SELECT id, "dayOfWeek" AS day, "startTime"::text AS start, "endTime"::text AS "end", "teacherId", "subjectId" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "isParked" = false AND "fromPlacement" = false AND "teacherId" IS NOT NULL ORDER BY "dayOfWeek", "startTime"`, [seeded_.year, first])).filter((row) => !inBlock.has(row.subjectId));
      // Whether the teacher has a lesson in the hour of `at`, not counting the lessons named.
      const busy = async (teacher: string, at: Row, but: string[]) =>
        Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "teacherId" = $2 AND "dayOfWeek" = $3 AND "startTime" < $5::time AND "endTime" > $4::time AND NOT (id = ANY($6::uuid[]))`, [seeded_.year, teacher, at.day, at.start, at.end, but]))[0]!.n) > 0;
      // The fixture's ämnesfördelning, a subject once a day, which the board holds as Generera does: the chain is chosen so that X in A's hour, A in D's and D in X's break none of it.
      const once = new Set((await q<{ id: string }>(`SELECT id FROM "Subjects" WHERE "schoolId" = $1 AND "maxLessonsPerDay" = 1`, [seeded_.school])).map((row) => row.id));
      assert.ok(once.size > 0, 'the fixture has subjects allowed once a day');
      const twiceADay = (gone: Row, a: Row, d: Row) => {
        const rest = lessonsOf.filter((row) => ![gone.id, a.id, d.id].includes(row.id));
        const keys = [...rest, { ...gone, day: a.day }, { ...a, day: d.day }, { ...d, day: gone.day }].filter((row) => once.has(row.subjectId)).map((row) => `${row.subjectId}|${row.day}`);
        return new Set(keys).size < keys.length;
      };
      // X becomes the brick, A stands in the one hour left to X's teacher, and D in the one hour A's teacher may move to.
      const triples: Array<{ gone: Row; a: Row; d: Row }> = [];
      for (const gone of lessonsOf)
        for (const a of lessonsOf)
          for (const d of lessonsOf) {
            if (new Set([gone.id, a.id, d.id]).size !== 3 || new Set([gone.teacherId, a.teacherId, d.teacherId]).size !== 3) continue;
            if (length(gone) !== length(a) || length(a) !== length(d) || a.day === d.day || d.day === gone.day || twiceADay(gone, a, d)) continue;
            if (triples.length >= 1) continue;
            if (!(await busy(gone.teacherId, a, [gone.id])) && !(await busy(a.teacherId, d, [a.id])) && !(await busy(d.teacherId, gone, [d.id]))) triples.push({ gone, a, d });
          }
      assert.equal(triples.length, 1, 'the fixture has three lessons of a class that make such a chain');
      const { gone, a, d } = triples[0]!;
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [gone.id]);
      /** The teacher is closed all week but for the hours named. */
      const only = async (teacher: string, open: Row[]) => {
        for (const day of [1, 2, 3, 4, 5]) {
          let from = '07:00';
          for (const hour of open.filter((row) => row.day === day).sort((x, y) => minutesOf(x.start) - minutesOf(y.start))) {
            if (from < hour.start.slice(0, 5)) await closed(teacher, day, from, hour.start.slice(0, 5));
            from = hour.end.slice(0, 5);
          }
          if (from < '18:00') await closed(teacher, day, from, '18:00');
        }
      };
      const closed = (teacher: string, day: number, from: string, to: string) =>
        owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,$5,'UNAVAILABLE',now())`, [seeded_.school, teacher, day, from, to]);
      await only(gone.teacherId, [a]);
      await only(a.teacherId, [a, d]);
      const tray_ = await tray.trayOfYear(seeded_.year, undefined, admin_);
      const brickView = tray_.bricks.find((entry) => entry.studentGroupId === first && entry.subjectId === gone.subjectId && entry.teacherId === gone.teacherId)!;
      assert.ok(brickView, 'the lesson taken out is a brick');
      const asked = { academicYearId: seeded_.year, scope: 'BRICKS' as const, bricks: [{ postId: brickView.postId, teacherId: brickView.teacherId, minutes: brickView.minutes, nth: brickView.nth }] };
      const proposal_ = await fill.propose({ ...asked, mayMove: { max: 3 } }, admin_);
      assert.deepEqual([proposal_.placed.length, proposal_.placed[0]?.moves], [1, 2], `the brick is laid with two moves: ${JSON.stringify([proposal_.left, proposal_.moved])}`);
      assert.deepEqual(proposal_.moved.map((move) => move.lessonId), [d.id, a.id], 'the lesson that leaves its place is written first');
      assert.deepEqual([proposal_.moved[1]!.to.dayOfWeek, clock_(proposal_.moved[1]!.to.startMinutes)], [d.day, d.start.slice(0, 5)], 'A takes the hour D leaves');
      const items_ = proposal_.placed.map((entry) => ({
        key: entry.key,
        dayOfWeek: entry.dayOfWeek,
        startTime: clock_(entry.startMinutes),
        roomId: entry.roomId,
        moves: proposal_.moved.filter((move) => move.forBrick === entry.key).map((move) => ({ lessonId: move.lessonId, dayOfWeek: move.to.dayOfWeek, startTime: clock_(move.to.startMinutes), ...(move.to.roomId !== null && move.to.roomId !== move.from.roomId ? { roomId: move.to.roomId } : {}) })),
      }));
      const applied_ = await fill.apply({ academicYearId: seeded_.year, basis: proposal_.basis, items: items_ }, admin_);
      assert.deepEqual(applied_.moved, [d.id, a.id]);
      const ids = [d.id, a.id, applied_.laid[0]!.lessonId];
      const clashes = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" x JOIN "MasterLessons" y ON x.id < y.id AND x."academicYearId" = y."academicYearId" AND x."dayOfWeek" = y."dayOfWeek" AND x."startTime" < y."endTime" AND y."startTime" < x."endTime" AND (x."teacherId" = y."teacherId" OR x."studentGroupId" = y."studentGroupId") WHERE x."academicYearId" = $1 AND x."isParked" = false AND y."isParked" = false AND x."recurrence" = 'ALL_WEEKS' AND y."recurrence" = 'ALL_WEEKS' AND (x.id = ANY($2::uuid[]) OR y.id = ANY($2::uuid[]))`, [seeded_.year, ids]);
      assert.equal(Number(clashes[0]!.n), 0, 'none of the three clashes with a teacher or a class');
    });
    await check('(fp-ah) what stands in the way is said of the school as the proposal leaves it: a brick it laid holds a time of a brick it left, and is said as a brick of the proposal (E15, review of #751)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[25]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const first = seeded_.classes[0]!.id;
      type Row = { id: string; day: number; start: string; end: string; teacherId: string; subjectId: string };
      const minutesOf = (clockText: string): number => Number(clockText.slice(0, 2)) * 60 + Number(clockText.slice(3, 5));
      const inBlock = new Set((await q<{ subjectId: string }>(`SELECT "subjectId" FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "blockId" IS NOT NULL`, [seeded_.year, first])).map((row) => row.subjectId));
      const lessonsOf = (await q<Row>(`SELECT id, "dayOfWeek" AS day, "startTime"::text AS start, "endTime"::text AS "end", "teacherId", "subjectId" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "isParked" = false AND "fromPlacement" = false AND "teacherId" IS NOT NULL ORDER BY "dayOfWeek", "startTime"`, [seeded_.year, first])).filter((row) => !inBlock.has(row.subjectId));
      // Two lessons of the class, of two teachers, as long as each other; the first one's hour is the one hour both teachers are left, and it is free for the class once the first is taken out.
      let pair: { one: Row; two: Row } | null = null;
      for (const one of lessonsOf) {
        for (const two of lessonsOf) {
          if (one.id === two.id || one.teacherId === two.teacherId || minutesOf(one.end) - minutesOf(one.start) !== minutesOf(two.end) - minutesOf(two.start)) continue;
          const [busy] = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "teacherId" = $2 AND "dayOfWeek" = $3 AND "startTime" < $5::time AND "endTime" > $4::time AND id <> $6`, [seeded_.year, two.teacherId, one.day, one.start, one.end, two.id]);
          if (Number(busy!.n) === 0) {
            pair = { one, two };
            break;
          }
        }
        if (pair) break;
      }
      assert.ok(pair, 'the fixture has two such lessons');
      const { one, two } = pair;
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [[one.id, two.id]]);
      for (const teacher of [one.teacherId, two.teacherId]) {
        for (const day of [1, 2, 3, 4, 5]) {
          const rows: Array<[string, string]> = day === one.day ? [['07:00', one.start.slice(0, 5)], [one.end.slice(0, 5), '18:00']] : [['07:00', '18:00']];
          for (const [from, to] of rows) if (from < to) await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,$5,'UNAVAILABLE',now())`, [seeded_.school, teacher, day, from, to]);
        }
      }
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'CLASS', studentGroupId: first }, admin_);
      assert.deepEqual([proposal_.placed.length, proposal_.left.length], [1, 1], `one brick takes the hour and the other is left: ${JSON.stringify([proposal_.placed, proposal_.left])}`);
      const laid = proposal_.placed[0]!;
      const times = proposal_.left[0]!.inTheWay;
      // What it holds is the class and, when the two bricks are laid in the same room, the room too: the room is said first (TEACHER, ROOM, CLASS), so either is the answer here.
      assert.ok(times && times.length === 1 && times[0]!.by.length === 1 && ['ROOM', 'CLASS'].includes(times[0]!.by[0]!.what), `one time with one lesson: ${JSON.stringify(times)}`);
      assert.deepEqual([times![0]!.dayOfWeek, times![0]!.startMinutes, times![0]!.by[0]!.lessonId, times![0]!.by[0]!.subjectId, times![0]!.by[0]!.studentGroupId, times![0]!.by[0]!.locked], [one.day, minutesOf(one.start), null, laid.subjectId, first, true], 'the hour is held by the brick the proposal laid, which stands nowhere yet');
    });

    await check('(fp-ai) what a lesson in the way holds is read from the school: the one room the subject\'s LOCK rule leaves, and a co-teacher as the teacher (E15, review of #751)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[26]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const first = seeded_.classes[0]!.id;
      type Row = { id: string; day: number; start: string; end: string; teacherId: string; subjectId: string; roomId: string | null; groupId: string };
      const minutesOf = (clockText: string): number => Number(clockText.slice(0, 2)) * 60 + Number(clockText.slice(3, 5));
      const all = await q<Row>(`SELECT m.id, m."dayOfWeek" AS day, m."startTime"::text AS start, m."endTime"::text AS "end", m."teacherId", m."subjectId", m."roomId", m."studentGroupId" AS "groupId" FROM "MasterLessons" m JOIN "Subjects" s ON s.id = m."subjectId" WHERE m."academicYearId" = $1 AND m."isParked" = false AND m."fromPlacement" = false AND m."teacherId" IS NOT NULL AND s."requiredRoomTypeId" IS NULL ORDER BY m."dayOfWeek", m."startTime", m.id`, [seeded_.year]);
      const inBlock = new Set((await q<{ subjectId: string }>(`SELECT "subjectId" FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "blockId" IS NOT NULL`, [seeded_.year])).map((row) => row.subjectId));
      const overlaps = (x: Row, y: Row) => x.day === y.day && x.start < y.end && y.start < x.end;
      const busyWith = (teacher: string, at: Row, but: string[]) => all.some((row) => row.teacherId === teacher && overlaps(row, at) && !but.includes(row.id));
      // The brick (gone) and a second hour (next): a lesson of the class taken out in each; in the first another class's lesson holds a room, in the second another class's lesson gets the brick's teacher as co-teacher.
      let found: { gone: Row; holder: Row; next: Row; other: Row } | null = null;
      for (const gone of all.filter((row) => row.groupId === first && !inBlock.has(row.subjectId))) {
        const holder = all.find((row) => row.groupId !== first && row.roomId !== null && row.day === gone.day && row.start === gone.start && row.end === gone.end && row.teacherId !== gone.teacherId);
        if (!holder) continue;
        for (const next of all.filter((row) => row.groupId === first && row.day !== gone.day && minutesOf(row.end) - minutesOf(row.start) === minutesOf(gone.end) - minutesOf(gone.start) && !inBlock.has(row.subjectId))) {
          if (busyWith(gone.teacherId, next, [next.id])) continue;
          const other = all.find((row) => row.groupId !== first && row.day === next.day && row.start === next.start && row.end === next.end && row.teacherId !== gone.teacherId && !all.some((third) => third.roomId === holder.roomId && overlaps(third, row) && third.id !== row.id));
          if (other) {
            found = { gone, holder, next, other };
            break;
          }
        }
        if (found) break;
      }
      assert.ok(found, 'the fixture has two such hours');
      const { gone, holder, next, other } = found;
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [[gone.id, next.id]]);
      await owner.query(`UPDATE "MasterLessons" SET "coTeacherId" = $2 WHERE id = $1`, [other.id, gone.teacherId]);
      const [rule] = await q<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, "updatedAt") VALUES ($1, $2, 'LOCK', now()) RETURNING id`, [seeded_.school, gone.subjectId]);
      await owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [seeded_.school, rule!.id, holder.roomId]);
      // The teacher is closed all week but in the two hours.
      for (const day of [1, 2, 3, 4, 5]) {
        let from = '07:00';
        for (const hour of [gone, next].filter((row) => row.day === day)) {
          if (from < hour.start.slice(0, 5)) await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,$5,'UNAVAILABLE',now())`, [seeded_.school, gone.teacherId, day, from, hour.start.slice(0, 5)]);
          from = hour.end.slice(0, 5);
        }
        if (from < '18:00') await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4,'18:00','UNAVAILABLE',now())`, [seeded_.school, gone.teacherId, day, from]);
      }
      const tray_ = await tray.trayOfYear(seeded_.year, undefined, admin_);
      const brickView = tray_.bricks.find((entry) => entry.studentGroupId === first && entry.subjectId === gone.subjectId && entry.teacherId === gone.teacherId)!;
      assert.ok(brickView, 'the lesson taken out is a brick');
      const proposal_ = await fill.propose({ academicYearId: seeded_.year, scope: 'BRICKS', bricks: [{ postId: brickView.postId, teacherId: brickView.teacherId, minutes: brickView.minutes, nth: brickView.nth }] }, admin_);
      assert.equal(proposal_.placed.length, 0, `the brick is left: ${JSON.stringify(proposal_.placed)}`);
      const said = (proposal_.left[0]!.inTheWay ?? []).map((time) => `${time.dayOfWeek} ${time.startMinutes} ${time.by.map((blocker) => `${blocker.lessonId} ${blocker.what}`).join(',')}`).sort();
      assert.deepEqual(said, [`${gone.day} ${minutesOf(gone.start)} ${holder.id} ROOM`, `${next.day} ${minutesOf(next.start)} ${other.id} TEACHER`].sort());
    });

    await check('(fp-af) Ta in whose COMMIT waits past the 5 s for the year\'s lessons lock, and Lås upp whose lesson a writer holds past it, are 409 SCHEDULE_BUSY with nothing written, not a 500 (g675 I-3, U18)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[23]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      const release = new FillReleaseService(api, masters, versions);
      await takeOutOf(year_, [seeded_.classes[0]!.id], 4);
      const proposal = await fill.propose({ academicYearId: year_, scope: 'CLASS', studentGroupId: seeded_.classes[0]!.id }, admin_);
      assert.ok(proposal.placed.length > 0);
      const standing_ = async () => ({
        lessons: await q<object>(`SELECT id, "isLocked", "isGenerated" FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [year_]),
        versions: Number((await q<{ n: string }>(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "academicYearId" = $1`, [year_]))[0]!.n),
      });
      const apply = () => fill.apply({ academicYearId: year_, basis: proposal.basis, items: itemsOf(proposal) }, admin_);
      const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      await holder.connect();
      try {
        // Another write that is being confirmed holds the lock the rule against a double booking takes at COMMIT (ML409, 20270331090000), and holds it past the 5 s.
        await holder.query('BEGIN');
        await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended('MasterLessons:' || $1::text, 0))`, [year_]);
        const before = await standing_();
        const began = Date.now();
        const busy = await refusal(apply());
        const waited = Date.now() - began;
        assert.deepEqual([busy.status, busy.code], [409, 'SCHEDULE_BUSY']);
        assert.ok(waited >= 4_900, `Ta in gave up after ${waited} ms`);
        assert.deepEqual(await standing_(), before, 'the refused Ta in wrote');
        await holder.query('ROLLBACK');

        const applied = await apply();
        const ids = applied.laid.map((entry) => entry.lessonId);
        assert.ok(ids.length > 0);
        // Lås upp changes no column the rule reads, so its COMMIT asks for no lock. A lesson a writer holds is waited for in the transaction, and answered the same way.
        await holder.query('BEGIN');
        await holder.query(`SELECT 1 FROM "MasterLessons" WHERE id = $1 FOR UPDATE`, [ids[0]]);
        const handedBefore = await standing_();
        const handed = await refusal(release.release({ academicYearId: year_, lessonIds: ids }, admin_));
        assert.deepEqual([handed.status, handed.code], [409, 'SCHEDULE_BUSY']);
        assert.deepEqual(await standing_(), handedBefore, 'the refused Lås upp wrote');
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await holder.end();
      }
    });

    /**
     * Class-days with no break of `minutes` inside the school's lunch window, counted from the rows themselves and apart from the rule under test: EVERY lesson on the board
     * (not parked), the school's own and the machine's alike, that reaches the class by its group, an extra group or a pupil it shares.
     */
    const classDaysWithoutBreak = async (year_: string, window: { from: number; to: number; minutes: number }): Promise<string[]> => {
      const rows = await q<{ name: string; day: number; spans: Array<[number, number]> }>(
        `WITH classes AS (SELECT id, name FROM "StudentGroups" WHERE "academicYearId" = $1 AND kind = 'CLASS' AND "halfOfId" IS NULL),
         reach AS (
           SELECT c.id AS "classId", c.id AS "groupId" FROM classes c
           UNION SELECT c.id, m."studentGroupId" FROM classes c JOIN "Users" u ON u."studentGroupId" = c.id JOIN "StudentGroupMembers" m ON m."studentId" = u.id
         ),
         hits AS (
           SELECT r."classId", l."dayOfWeek" AS day, (extract(epoch FROM l."startTime") / 60)::int AS s, (extract(epoch FROM l."endTime") / 60)::int AS e
             FROM "MasterLessons" l JOIN reach r ON r."groupId" = l."studentGroupId" OR r."groupId" IN (SELECT "studentGroupId" FROM "MasterLessonGroups" WHERE "masterLessonId" = l.id)
            WHERE l."academicYearId" = $1 AND l."isParked" = false
         )
         SELECT c.name, h.day, json_agg(json_build_array(h.s, h.e) ORDER BY h.s, h.e) AS spans FROM classes c JOIN hits h ON h."classId" = c.id GROUP BY c.name, h.day ORDER BY c.name, h.day`,
        [year_],
      );
      return rows.flatMap((row) => {
        let free = window.from;
        for (const [start, end] of row.spans) {
          if (start - free >= window.minutes && free + window.minutes <= window.to) return [];
          free = Math.max(free, end);
        }
        return window.to - free >= window.minutes ? [] : [`${row.name}:${row.day}`];
      });
    };
    const LUNCH = { from: 11 * 60, to: 13 * 60, minutes: 30 };
    const lunchOn = (school_: string) =>
      owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '11:00', '13:00', 30, now())`, [school_]);

    await check('(fp-aj) rounds with the hand-over, the chain and the passes never take a class\'s last lunch break, counting every lesson on the board (L1)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[27]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      const release = new FillReleaseService(api, masters, versions);
      await lunchOn(seeded_.school);
      // Five hours a day, so that a class's week does not fit beside the lunch hours: a fill that does not ask of the break takes it.
      await owner.query(`UPDATE "FrameTimes" SET "endTime" = '13:00' WHERE "schoolId" = $1`, [seeded_.school]);
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[])`, [year_, seeded_.classes.map((entry) => entry.id)]);
      const before = await classDaysWithoutBreak(year_, LUNCH);
      assert.deepEqual(before, [], `the week the fill starts from takes no class's break: ${before.join(', ')}`);
      let laid = 0;
      const round = async (grade: number, mayMove?: { max: number }): Promise<number> => {
        const proposal = await fill.propose({ academicYearId: year_, scope: 'GRADE', gradeLevel: grade, ...(mayMove ? { mayMove } : {}) }, admin_);
        if (proposal.placed.length === 0) return 0;
        const items = proposal.placed.map((entry) => ({
          key: entry.key,
          dayOfWeek: entry.dayOfWeek,
          startTime: clock(entry.startMinutes),
          roomId: entry.roomId,
          moves: proposal.moved.filter((move) => move.forBrick === entry.key).map((move) => ({ lessonId: move.lessonId, dayOfWeek: move.to.dayOfWeek, startTime: clock(move.to.startMinutes), ...(move.to.roomId !== null && move.to.roomId !== move.from.roomId ? { roomId: move.to.roomId } : {}) })),
        }));
        const applied = await fill.apply({ academicYearId: year_, basis: proposal.basis, items }, admin_);
        const ids = [...applied.laid.map((entry) => entry.lessonId), ...applied.moved];
        await release.release({ academicYearId: year_, lessonIds: ids }, admin_);
        const now = await classDaysWithoutBreak(year_, LUNCH);
        console.log(`        (fp-aj) grade ${grade}${mayMove ? ' with moves' : ''}: ${applied.laid.length} laid, ${applied.moved.length} moved; class-days without a break ${now.length}`);
        return applied.laid.length;
      };
      for (const grade of [9, 8, 7]) laid += await round(grade);
      for (let pass = 0; pass < 3; pass += 1) {
        let inPass = 0;
        for (const grade of [9, 8, 7]) inPass += await round(grade, { max: 20 });
        laid += inPass;
        if (inPass === 0) break;
      }
      assert.ok(laid > 80, `the fill laid most of a week of lessons: ${laid}`);
      const after = await classDaysWithoutBreak(year_, LUNCH);
      assert.deepEqual(after, [], `no class-day lost its break (${laid} laid): ${after.join(', ')}`);
    });

    await check('(fp-ak) Ta in refuses the lesson that takes a class\'s last break, when what is left of the window is taken by lessons the machine holds (L1)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[28]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      const first = seeded_.classes[0]!.id;
      await lunchOn(seeded_.school);
      // Two of the class's own lessons are bricks; one of them is put back on the machine's side of the window, at 12:00 on a day the class has nothing from 11:00 to 13:00.
      // In the order of the week, and not of the subjects' ids: those are new every run, and the pair they chose was one whose room was taken at noon in some runs (CI, 2026-12-25).
      const own = await q<{ id: string; subjectId: string; teacherId: string }>(`SELECT id, "subjectId", "teacherId" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 ORDER BY "dayOfWeek", "startTime"`, [year_, first]);
      const held = own[0]!;
      const gone = own.find((row) => row.subjectId !== held.subjectId && row.teacherId !== held.teacherId)!;
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [gone.id]);
      const busyAt = async (day: number): Promise<boolean> =>
        Number(
          (
            await q<{ n: string }>(
              `SELECT count(*) AS n FROM "MasterLessons" l WHERE l."academicYearId" = $1 AND l."dayOfWeek" = $2 AND l."startTime" < '13:00' AND l."endTime" > '11:00' AND l.id <> $3
                 AND (l."studentGroupId" = $4 OR l."teacherId" = ANY($5::uuid[]) OR l."studentGroupId" IN (SELECT m."studentGroupId" FROM "StudentGroupMembers" m JOIN "Users" u ON u.id = m."studentId" WHERE u."studentGroupId" = $4))`,
              [year_, day, held.id, first, [held.teacherId, gone.teacherId]],
            )
          )[0]!.n,
        ) > 0;
      let day = 0;
      for (const candidate of [1, 2, 3, 4, 5]) if (!(await busyAt(candidate))) day = candidate;
      // The fixture's rules close a teacher at lunch on some days; the two teachers here are opened.
      await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1 AND "userId" = ANY($2::uuid[])`, [seeded_.school, [held.teacherId, gone.teacherId]]);
      assert.ok(day > 0, 'the fixture has a day with the class, its pupils and the two teachers free from 11:00 to 13:00');
      // Without its room, which another lesson may stand in at noon: the check asks about the class's break and not about rooms.
      await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = '12:00', "endTime" = '13:00', "roomId" = NULL WHERE id = $1`, [held.id, day]);
      const name = seeded_.classes[0]!.name;
      assert.ok(!(await classDaysWithoutBreak(year_, LUNCH)).includes(`${name}:${day}`), 'the class has its break that day as the question starts');
      const tray_ = await tray.trayOfYear(year_, undefined, admin_);
      const brick = tray_.bricks.find((entry) => entry.studentGroupId === first && entry.subjectId === gone.subjectId)!;
      const proposal = await fill.propose({ academicYearId: year_, scope: 'BRICKS', bricks: [{ postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, nth: brick.nth }] }, admin_);
      assert.equal(proposal.placed.length, 1, `the brick can be laid elsewhere: ${JSON.stringify(proposal.left)}`);
      const stood = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [year_]);
      const item = { key: proposal.placed[0]!.key, dayOfWeek: day, startTime: '11:00', roomId: null };
      const answer = await fill.apply({ academicYearId: year_, basis: proposal.basis, items: [item] }, admin_).then(
        () => null,
        (error: unknown) => (error instanceof HttpException ? (error.getResponse() as { code?: string; params?: { reason?: string } }) : { code: String(error) }),
      );
      assert.ok(answer, `Ta in wrote the lesson that takes the break; class-days without one now: ${(await classDaysWithoutBreak(year_, LUNCH)).join(', ')}`);
      assert.match(JSON.stringify(answer), /LUNCH/, `refused for the lunch: ${JSON.stringify(answer)}`);
      assert.match(JSON.stringify(answer), /"board":1/, `the sentence says the lessons of the whole board, and not that Generera refuses: ${JSON.stringify(answer)}`);
      assert.deepEqual(await q(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1`, [year_]), stood, 'and nothing was written');
    });

    await check('(fp-al) the publication names the class-days with no lunch break, every lesson counted, warns by default and stops when the school chose (L1)', async () => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[29]!, letters: 'AB', pupils: 8 });
      const admin_ = adminOf(seeded_);
      const year_ = seeded_.year;
      await lunchOn(seeded_.school);
      const dayName = ['', 'mån', 'tis', 'ons', 'tors', 'fre'];
      // The seeded week with a lunch rule laid on it: some classes have no break on some days, and none of its lessons is locked or laid by hand by this check.
      const lacking = async () => (await classDaysWithoutBreak(year_, LUNCH)).map((entry) => `${entry.split(':')[0]}, ${dayName[Number(entry.split(':')[1])]}`).sort();
      const gate = async (range: { validFrom?: string; validTo?: string } = {}) => (await publications.preview({ academicYearId: year_, ...range }, admin_)).gates.find((item) => item.code === 'PUB_LUNCH_BREAK');
      const expected = await lacking();
      assert.ok(expected.length > 0, 'the fixture has class-days without a break');
      const found = await gate();
      assert.deepEqual(found?.items.map((item) => item.label).sort(), expected, 'every class-day with no break, and no other');
      assert.equal(found?.count, expected.length);
      assert.equal(found?.severity, 'WARN');
      await owner.query(`INSERT INTO "PublicationSettings" ("schoolId", "gateLunchBreak") VALUES ($1, 'REFUSE') ON CONFLICT ("schoolId") DO UPDATE SET "gateLunchBreak" = 'REFUSE'`, [seeded_.school]);
      assert.equal((await gate())?.severity, 'REFUSE', 'the school made it a stop');
      // Lessons that run only before the range are not in the week that is published: put all of one class's lessons of one day there, and the day is not named.
      const [cls, dayText] = (await classDaysWithoutBreak(year_, LUNCH))[0]!.split(':') as [string, string];
      const year = (await q<{ startDate: string; endDate: string }>(`SELECT to_char("startDate", 'YYYY-MM-DD') AS "startDate", to_char("endDate", 'YYYY-MM-DD') AS "endDate" FROM "AcademicYears" WHERE id = $1`, [year_]))[0]!;
      const classId = seeded_.classes.find((entry) => entry.name === cls)!.id;
      await owner.query(
        `UPDATE "MasterLessons" SET "endDate" = ($3::date + 6) WHERE "academicYearId" = $1 AND "dayOfWeek" = $4 AND ("studentGroupId" = $2 OR "studentGroupId" IN (SELECT m."studentGroupId" FROM "StudentGroupMembers" m JOIN "Users" u ON u.id = m."studentId" WHERE u."studentGroupId" = $2) OR id IN (SELECT "masterLessonId" FROM "MasterLessonGroups" WHERE "studentGroupId" = $2))`,
        [year_, classId, year.startDate, Number(dayText)],
      );
      const later = await gate({ validFrom: (await q<{ d: string }>(`SELECT to_char($1::date + 30, 'YYYY-MM-DD') AS d`, [year.startDate]))[0]!.d, validTo: year.endDate });
      assert.ok(!later?.items.some((item) => item.label === `${cls}, ${dayName[Number(dayText)]}`), `a lesson that ends before the range takes no break in it: ${JSON.stringify(later?.items.map((item) => item.label))}`);
    });

    /*
     * A day of the seeded week cleared for the school, with three of one class's own lessons of three teachers: `held` laid on it by the machine (unlocked) and `first` and `second`, which a person
     * moves onto it. The window is 11:00–13:00 and the break 30 minutes.
     */
    const clearedDay = async (slugIndex: number) => {
      const seeded_ = await seedHogstadium(owner, { slug: EXTRA_SLUGS[slugIndex]!, letters: 'AB', pupils: 8 });
      const year_ = seeded_.year;
      const classId = seeded_.classes[0]!.id;
      await lunchOn(seeded_.school);
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "dayOfWeek" = 1`, [year_]);
      const own = await q<{ id: string; teacherId: string; dayOfWeek: number; startTime: string; endTime: string }>(
        `SELECT id, "teacherId", "dayOfWeek", to_char("startTime", 'HH24:MI') AS "startTime", to_char("endTime", 'HH24:MI') AS "endTime" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 ORDER BY "teacherId", "dayOfWeek", "startTime"`,
        [year_, classId],
      );
      const picked = own.filter((row, index) => own.findIndex((other) => other.teacherId === row.teacherId) === index).slice(0, 3);
      assert.equal(picked.length, 3, 'the class has three lessons of three teachers');
      const [held, first, second] = picked as [(typeof own)[number], (typeof own)[number], (typeof own)[number]];
      await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1 AND "userId" = ANY($2::uuid[])`, [seeded_.school, picked.map((row) => row.teacherId)]);
      // Straight to the database: a lesson the machine laid and nobody has taken over, wherever it is put.
      const lay = async (row: { id: string }, day: number, start: string, end: string, locked = false): Promise<void> => {
        await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3, "endTime" = $4, "isLocked" = $5, "isGenerated" = true, "roomId" = NULL WHERE id = $1`, [row.id, day, start, end, locked]);
      };
      const home = async (row: (typeof own)[number]): Promise<void> => lay(row, row.dayOfWeek, row.startTime, row.endTime);
      return { seeded_, year_, admin_: adminOf(seeded_), className: seeded_.classes[0]!.name, held, first, second, lay, home };
    };
    const taken = (answer: { warnings: Array<{ code: string; params: unknown }> }) => answer.warnings.filter((warning) => warning.code === 'LUNCH_BREAK_TAKEN');
    const to = (start: string, end: string) => ({ dayOfWeek: 1, startTime: start, endTime: end, roomId: null });

    await check("(fp-am) a person's own move that takes the break only of the board goes through and is told the class and the day; one Generera would be refused for is refused; a class with none already is told nothing (L1)", async () => {
      const day = await clearedDay(30);
      // The machine's lesson 11:00–12:00; the person's lands 12:00–13:00. Generera may move the machine's: the move goes through, and says what the week as it stands lacks.
      await day.lay(day.held, 1, '11:00', '12:00');
      const warned = await masters.update(day.first.id, to('12:00', '13:00'), day.admin_);
      assert.deepEqual(taken(warned).map((warning) => warning.params), [{ noBreak: 1, className: day.className, day: 1, minutes: 30, windowStart: '11:00', windowEnd: '13:00' }]);
      // The same with the other lesson locked: now Generera would be refused, and so is the move.
      await day.home(day.first);
      await day.lay(day.held, 1, '11:00', '12:00', true);
      const refused = await masters.update(day.first.id, to('12:00', '13:00'), day.admin_).then(
        () => null,
        (error: unknown) => (error instanceof HttpException ? JSON.stringify(error.getResponse()) : String(error)),
      );
      assert.match(refused ?? 'written', /"reason":"LUNCH"/);
      assert.ok(!/"board"/.test(refused ?? ''), `the refusal is Generera's own, and says so: ${refused}`);
      // A class that has none already: a move within the window that changes nothing about that is told nothing, and the board does not lock up.
      await day.lay(day.held, 1, '11:00', '12:00');
      await day.lay(day.second, 1, '12:00', '13:00');
      const stood = await masters.update(day.second.id, to('12:00', '12:55'), day.admin_);
      assert.deepEqual(taken(stood), []);
    });

    await check('(fp-an) two moves side by side that each leave the class its break and together take it: one of them is told, in every round (L1)', async () => {
      const day = await clearedDay(31);
      // The machine's lesson 11:30–12:30 leaves 11:00–11:30 and 12:30–13:00: each move takes one of the two.
      await day.lay(day.held, 1, '11:30', '12:30');
      const told: number[] = [];
      for (let round = 0; round < 10; round += 1) {
        await day.home(day.first);
        await day.home(day.second);
        const answers = await Promise.all([masters.update(day.first.id, to('10:30', '11:30'), day.admin_), masters.update(day.second.id, to('12:30', '13:30'), day.admin_)]);
        told.push(answers.reduce((sum, answer) => sum + taken(answer).length, 0));
      }
      assert.deepEqual(told, Array.from({ length: 10 }, () => 1), 'one of the two is told in every round, and never both or neither');
    });
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = ANY($1::text[])`, [EXTRA_SLUGS]).catch((error) => console.error('sweep:', error));
    await owner.query(`DELETE FROM "Schools" WHERE slug = ANY($1::text[])`, [[SLUG, BLOCK_SLUG, BLOCK_NAMED_SLUG, UNIT_SLUG]]).catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.end();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nlagg-det-som-gar probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
