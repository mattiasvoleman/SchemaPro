/**
 * Provens svar (tidsgränserna, rad 11) against a real database, as the API role under RLS: what `ExamPlannerService` writes and answers after the engine, in a fixed number
 * of statements.
 *
 *   WORLDS=30 SEED=1 \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-prov-svaret.ts
 *
 * By hand, OLD_TREE=<a copy of main's src (git archive origin/main src | tar -x), with node_modules beside it> makes main's own ExamPlannerService the facit: the same read
 * and the same engine answer go into both, and the whole answer and every exam row must come out the same. Without it (CI) the facit is what the old code did, computed one
 * exam at a time: the classes of a room by `ownersWithPupils` and `seatGroups` for that exam alone, and a row written only where the exam is still at the version read.
 *
 *   (pr-a) random worlds: classes of different sizes, halves, teaching groups with members from several classes, a group replacing the replacement subject, exams with
 *          several, one and no group (and a group of another year), teachers with a protected identity, exams placed, left out with a reason (one naming a class) or said
 *          nothing of; and between the read and the write some exams are saved again, moved by less and by more than a millisecond of version, or removed;
 *   (pr-b) 1, 180 and 300 exams: the same, and the statements of the write do not grow with the exams;
 *   (pr-c) a connection cut at the write, and one cut after the COMMIT reached the database: the same answer and the same rows, from a second try;
 *   (pr-d) no deadlock with what holds many exam rows: the removal of a person who made them, of the läsår, and another planning run, each started before and after the
 *          write, with a third connection holding a row in the middle so that both are caught part of the way. The exams are of one week and untouched, so that the
 *          orders the database itself would take them in (the table's, the läsår index's, the maker's) are one, and the write has to keep to it: an order of its own
 *          (by id) deadlocks here. Where those orders differ, as after exams have been saved again, the write and the one-at-a-time writes before it could both meet a
 *          removal the other way round; that is as it was and is not shown here. The write tries once more after a deadlock (g612 L-4), so that a write that was the victim
 *          would read "går" here as well: a try that was made again counts as a deadlock, or the check could no longer see an order of the write's own;
 *   (pr-e) nothing but the probe's own schools is touched.
 *   (pr-g) in a session in Europe/Stockholm the version read is the one in the row, and the reason is written on every exam that was left out (g706 F-1).
 *   (pr-f) a write that is the victim of a deadlock is made again once and gives what it gives with nobody in its way (g621): a second writer holds the last exam the write
 *          locks and then asks for the first, which the write holds, and the write has waited longest, so the database ends it; its second try waits for the second writer's
 *          row and goes through when it is let go.
 *
 * The engine is not asked: its answer is made by hand from what the read holds. Its own schools (slug probe-prov-svaret-*), swept before and after.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import * as net from 'node:net';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { seatGroups } from '../../src/exams/exam-plan';
import type { RealisedPlan } from '../../src/exams/exam-request';
import { ExamPlannerService, type ExamProposal } from '../../src/exams/exam-planner.service';
import type { ExamRow } from '../../src/exams/exams.service';
import type { GroupFacts } from '../../src/publication/activity-plan';
import { ownersOf } from '../../src/publication/activity-plan';
import { ownersWithPupils } from '../../src/publication/activity-replacements';

const MARKER = 'probe-prov-svaret';
const TZ = 'Europe/Stockholm';
const WORLDS = Number(process.env['WORLDS'] ?? '30');
const SEED = Number(process.env['SEED'] ?? '1');
const OLD_TREE = process.env['OLD_TREE'];
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

/** mulberry32: the worlds are the same for the same seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    chance: (p: number) => next() < p,
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    some: <T>(items: readonly T[], count: number): T[] => {
      const rest = [...items];
      const out: T[] = [];
      while (out.length < count && rest.length > 0) out.push(rest.splice(Math.floor(next() * rest.length), 1)[0]!);
      return out;
    },
  };
}
type Rng = ReturnType<typeof rng>;

/** The statements the client sends while `body` runs, counted at the driver. */
async function statementsDuring<T>(body: () => Promise<T>): Promise<{ result: T; sent: string[] }> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push(String(text).replace(/\s+/g, ' ').trim().slice(0, 90));
    return query.apply(this, args);
  };
  try {
    return { result: await body(), sent };
  } finally {
    prototype.query = query;
  }
}

type Read = {
  rows: ExamRow[];
  facts: { groups: GroupFacts[]; byId: Map<string, GroupFacts> };
  settings: { replacementSubject: { id: string } | null };
};
interface Planner {
  readState(tx: unknown, schoolId: string, dto: unknown): Promise<Read>;
  present(user: unknown, schoolId: string, dto: unknown, read: unknown, plan: unknown): Promise<ExamProposal>;
}

/** A TCP proxy to the database that can cut the connection when the client sends something. */
async function cutter(target: { host: string; port: number }) {
  let cutOn: RegExp | null = null;
  let afterForward = false;
  let cuts = 0;
  const server = net.createServer((client) => {
    const upstream = net.connect(target.port, target.host);
    client.on('data', (data) => {
      if (cutOn && cutOn.test(data.toString('latin1'))) {
        cutOn = null;
        cuts += 1;
        if (afterForward) {
          // The database gets it (a COMMIT lands) and the client never hears.
          upstream.removeAllListeners('data');
          upstream.on('data', () => {
            client.destroy();
            upstream.destroy();
          });
          upstream.write(data);
        } else {
          client.destroy();
          upstream.destroy();
        }
        return;
      }
      upstream.write(data);
    });
    upstream.on('data', (data) => client.write(data));
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    port: (server.address() as net.AddressInfo).port,
    arm: (pattern: RegExp, landing: boolean) => {
      cutOn = pattern;
      afterForward = landing;
    },
    cuts: () => cuts,
    close: () => server.close(),
  };
}

async function main(): Promise<void> {
  const ownerUrl = required('PROBE_OWNER_URL');
  const apiUrl = required('DATABASE_URL');
  const owner = new PrismaClient({ adapter: createPgAdapter(ownerUrl) });
  const api = new PrismaService();
  const sql = (text: string) => owner.$executeRawUnsafe(text);
  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();
  let failures = 0;
  const check = async (label: string, body: () => Promise<void>) => {
    try {
      await body();
      console.log(`ok   ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
  };
  /** Every exam that is not the probe's: nothing of the others may move. */
  const others = async () =>
    JSON.stringify(
      await owner.$queryRawUnsafe(
        `SELECT e."id", e."lastReason", e."lastPlannedAt"::text, e."updatedAt"::text, e."activityId" FROM "Exams" e JOIN "Schools" s ON s."id" = e."schoolId" WHERE s."slug" NOT LIKE '${MARKER}-%' ORDER BY e."id"`,
      ),
    );
  const before = await others();

  const neu = new ExamPlannerService(api, {} as never, {} as never) as unknown as Planner;
  const old = OLD_TREE
    ? (new (require(`${OLD_TREE}/src/exams/exam-planner.service`) as { ExamPlannerService: typeof ExamPlannerService }).ExamPlannerService(api, {} as never, {} as never) as unknown as Planner)
    : null;

  /** A school with classes, groups, teachers, rooms and `E` exams, and the read the planner makes of it. `settled`: one week, and no row saved again. */
  async function world(seed: number, E: number, { settled = false }: { settled?: boolean } = {}) {
    const r = rng(seed);
    const slug = `${MARKER}-${seed}-${E}`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: TZ } });
    const S = school.id;
    const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
      owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: key, lastName: r.pick(['Åkesson', 'Berg', 'Östlund', 'Aronsson']), email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}), ...extra } });
    const admin = await person('Admin', 'SCHOOL_ADMIN');
    const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: new Date('2096-08-13'), endDate: new Date('2096-12-20'), gradeNumbering: 'NIOARIG', isActive: true } });
    const earlier = await owner.academicYear.create({ data: { schoolId: S, name: `${slug} förra`, startDate: new Date('2095-08-13'), endDate: new Date('2095-12-20'), gradeNumbering: 'NIOARIG' } });
    const replacement = await owner.subject.create({ data: { schoolId: S, name: 'Prov', countsTowardTimplan: false } });
    const subjects = [];
    for (const name of ['Matematik', 'Svenska', 'Engelska']) subjects.push((await owner.subject.create({ data: { schoolId: S, name } })).id);
    await owner.examPlanSettings.create({ data: { schoolId: S, enabled: true, replacementSubjectId: replacement.id } });
    const rooms: string[] = [];
    const roomCount = r.int(2, 6);
    for (let i = 0; i < roomCount; i += 1) {
      const room = await owner.room.create({ data: { schoolId: S, name: `Sal ${i}`, capacity: 60 } });
      await owner.examRoom.create({ data: { schoolId: S, roomId: room.id, seats: r.int(10, 60) } });
      rooms.push(room.id);
    }
    const teachers: string[] = [];
    const teacherCount = r.int(3, 10);
    for (let i = 0; i < teacherCount; i += 1) teachers.push((await person(`L${i}`, 'TEACHER')).id);
    for (const id of r.some(teachers, r.chance(0.5) ? r.int(1, 2) : 0)) await owner.personProtection.create({ data: { schoolId: S, userId: id, source: 'MANUAL' } });

    const classes: string[] = [];
    const pupilsOfClass = new Map<string, string[]>();
    let pupilNo = 0;
    const classCount = r.int(2, 6);
    for (let i = 0; i < classCount; i += 1) {
      // A class name is written into a reason's params, and a list of names goes through an array literal and a JSON text: some of them are made of what breaks either.
      const awkward = ['7"A', '8\\B', '9,C', '{6}D', "Åk 5 'E'", 'NULL'][i]!;
      const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: r.chance(0.4) ? awkward : `${r.int(4, 9)}${'ABCDEF'[i]}`, kind: 'CLASS', gradeLevel: r.int(4, 9) } });
      classes.push(group.id);
      const pupils: string[] = [];
      // In some classes most pupils are no longer active: who is counted decides how an exam's writers are shared over the rooms.
      const inactive = r.chance(0.35) ? 0.8 : 0.05;
      const size = r.int(0, 12);
      for (let p = 0; p < size; p += 1) pupils.push((await person(`E${(pupilNo += 1)}`, 'STUDENT', { studentGroupId: group.id, ...(r.chance(inactive) ? { isActive: false } : {}) })).id);
      pupilsOfClass.set(group.id, pupils);
    }
    const groups = [...classes];
    // Halves of a class, and teaching groups across classes; one of the latter may replace the replacement subject, which takes its members off their class's list.
    for (const classId of r.some(classes, r.int(0, 2))) {
      for (const [n, members] of [1, 2].map((half) => [half, (pupilsOfClass.get(classId) ?? []).filter((_, index) => index % 2 === half - 1)] as const)) {
        const half = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `Halva ${groups.length}-${n}`, kind: 'TEACHING_GROUP', halfOfId: classId } });
        groups.push(half.id);
        for (const studentId of members) await owner.studentGroupMember.create({ data: { schoolId: S, studentGroupId: half.id, studentId } });
      }
    }
    const everyPupil = [...pupilsOfClass.values()].flat();
    const teachingCount = r.int(0, 3);
    for (let i = 0; i < teachingCount; i += 1) {
      const replaces = i === 0 && r.chance(0.5);
      const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `Grupp ${i}`, kind: 'TEACHING_GROUP', ...(replaces ? { replacesSubjectId: replacement.id } : {}) } });
      groups.push(group.id);
      for (const studentId of r.some(everyPupil, r.int(0, 8))) await owner.studentGroupMember.create({ data: { schoolId: S, studentGroupId: group.id, studentId } });
    }
    const gone = (await owner.studentGroup.create({ data: { schoolId: S, academicYearId: earlier.id, name: 'Förra 6A', kind: 'CLASS', gradeLevel: 6 } })).id;

    const names = ['Prov om bråk', 'Åttans prov', 'Ordkunskap', 'Algebra', 'Läsförståelse', 'Örter och träd'];
    for (let i = 0; i < E; i += 1) {
      const week = settled ? 0 : r.int(0, 2);
      const from = new Date(Date.UTC(2096, 8, 3 + 7 * week));
      const to = new Date(from.getTime() + 4 * 86_400_000);
      const exam = await owner.exam.create({
        data: {
          schoolId: S,
          academicYearId: year.id,
          subjectId: r.pick(subjects),
          name: `${r.pick(names)} ${r.int(1, 9)}`,
          lengthMinutes: 60,
          writers: r.int(1, 60),
          windowKind: 'WEEK',
          windowFrom: from,
          windowTo: to,
          createdByUserId: admin.id,
          ...(r.chance(0.3) ? { lastReason: 'EXAM_NO_SLOT', lastReasonParams: { tries: r.int(1, 9) }, lastPlannedAt: new Date('2096-01-01T10:00:00Z') } : {}),
        },
      });
      const kind = r.next();
      const chosen = kind < 0.06 ? [] : kind < 0.1 ? [gone] : r.some(groups, r.int(1, 3));
      for (const studentGroupId of chosen) await owner.examGroup.create({ data: { schoolId: S, examId: exam.id, studentGroupId } });
    }
    // A version holds microseconds in the database and milliseconds in the read.
    if (!settled) await sql(`UPDATE "Exams" SET "updatedAt" = date_trunc('milliseconds', "updatedAt") + (floor(random() * 900)::int || ' microseconds')::interval WHERE "schoolId" = '${S}' AND substr("id"::text, 1, 1) < '5'`);

    const user: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
    const dto = { academicYearId: year.id };
    const read = await api.withRls(user, (tx) => neu.readState(tx, S, dto), { timeoutMs: 120_000 });
    assert.equal(read.rows.length, E);
    return { r, S, user, dto, read, rooms, teachers, classes, label: `seed ${seed}, E=${E}, ${classes.length} klasser, ${groups.length - classes.length} grupper` };
  }
  type World = Awaited<ReturnType<typeof world>>;

  /** The engine's answer, made by hand from what was read. */
  function answer(w: World): RealisedPlan {
    const r: Rng = w.r;
    const placed: RealisedPlan['placed'] = [];
    const unplaced: RealisedPlan['unplaced'] = [];
    for (const row of w.read.rows) {
      const kind = r.next();
      if (kind < 0.6) {
        const there = r.some(w.rooms, r.int(1, Math.min(3, w.rooms.length)));
        let left = row.writers;
        const seats = there.map((roomId, index) => {
          const writers = index === there.length - 1 ? Math.max(left - (r.chance(0.1) ? r.int(1, 5) : 0), 0) : r.int(0, left);
          left -= writers;
          return { roomId, writers, teacherIds: r.some(w.teachers, r.int(0, 2)) };
        });
        placed.push({ examId: row.id, date: `2096-09-${String(3 + r.int(0, 4)).padStart(2, '0')}`, start: 480 + 30 * r.int(0, 10), end: 600 + 30 * r.int(0, 10), loss: r.int(0, 200), rooms: seats });
      } else if (kind < 0.92) {
        const reason = r.pick(['EXAM_NO_SLOT', 'EXAM_ROOMS_TAKEN', 'EXAM_NO_ROOMS_FOR_WRITERS', 'EXAM_CLASS_CAP']);
        const params: Record<string, string | number> = r.pick<Record<string, string | number>>([{}, { rooms: r.int(1, 4), seats: r.int(1, 90) }, { classId: r.pick(w.classes), perDay: 1 }, { classId: randomUUID() }, { note: 'a "b", {c} \\ d \u00e5\u00e4\u00f6' }]);
        unplaced.push({ examId: row.id, reason, params, message: r.chance(0.5) ? 'engine words' : null });
      }
      // The rest the answer says nothing of: their reason is cleared.
    }
    // A placement of an exam that is not among those read is passed over.
    if (r.chance(0.2)) placed.push({ examId: randomUUID(), date: '2096-09-04', start: 480, end: 540, loss: 0, rooms: [] });
    const added = new Map(r.some(w.teachers, r.int(0, 3)).map((id) => [id, 60 * r.int(1, 3)] as const));
    return { status: r.pick(['OPTIMAL', 'FEASIBLE'] as const), placed, unplaced, added, metrics: { placed: placed.length, unplaced: unplaced.length, loss: 0, roomsUsed: 1, invigilatorPasses: 1, maxLoad: 60, minLoad: 0, solveSeconds: 1 } };
  }

  type Row = { id: string; lastReason: string | null; lastReasonParams: unknown; planned: string | null; updatedAt: string; name: string };
  const rowsOf = (S: string) =>
    owner.$queryRawUnsafe<Row[]>(`SELECT "id", "lastReason", "lastReasonParams", "lastPlannedAt"::text AS "planned", "updatedAt"::text AS "updatedAt", "name" FROM "Exams" WHERE "schoolId" = '${S}' ORDER BY "id"`);
  /** The columns the write touches, put back as they were. */
  const restore = async (S: string, rows: readonly Row[]) => {
    for (let from = 0; from < rows.length; from += 100) {
      const values = rows
        .slice(from, from + 100)
        .map((row) => {
          const text = (value: string | null) => (value === null ? 'NULL' : `'${value.replace(/'/g, "''")}'`);
          return `('${row.id}'::uuid, ${text(row.lastReason)}, ${text(row.lastReasonParams === null ? null : JSON.stringify(row.lastReasonParams))}, ${text(row.planned)}, '${row.updatedAt}')`;
        })
        .join(', ');
      await sql(`UPDATE "Exams" e SET "lastReason" = v.r, "lastReasonParams" = v.p::jsonb, "lastPlannedAt" = v.a::timestamptz, "updatedAt" = v.u::timestamptz FROM (VALUES ${values}) AS v(id, r, p, a, u) WHERE e."id" = v.id AND e."schoolId" = '${S}'`);
    }
  };
  /** The rows without the moment of the run, which differs between two runs by nature: whether it is set, and whether it is the old one. */
  const comparable = (rows: readonly Row[], started: readonly Row[]) => {
    const was = new Map(started.map((row) => [row.id, row.planned]));
    return rows.map((row) => ({ ...row, planned: row.planned === null ? null : row.planned === was.get(row.id) ? 'as before' : 'this run' }));
  };

  /** What happens to some exams between the read and the write. */
  async function meanwhile(w: World): Promise<void> {
    for (const row of w.read.rows) {
      const kind = w.r.next();
      if (kind < 0.05) await sql(`UPDATE "Exams" SET "name" = "name" || ' (ändrat)', "updatedAt" = now() WHERE "id" = '${row.id}'`);
      else if (kind < 0.08) await sql(`UPDATE "Exams" SET "updatedAt" = '${new Date(row.updatedAt.getTime() + 1).toISOString()}' WHERE "id" = '${row.id}'`);
      else if (kind < 0.11) await sql(`UPDATE "Exams" SET "updatedAt" = '${new Date(row.updatedAt.getTime() - 1).toISOString()}' WHERE "id" = '${row.id}'`);
      else if (kind < 0.14) await sql(`UPDATE "Exams" SET "updatedAt" = '${row.updatedAt.toISOString()}'::timestamptz + interval '999 microseconds' WHERE "id" = '${row.id}'`);
      else if (kind < 0.16) await sql(`DELETE FROM "Exams" WHERE "id" = '${row.id}'`);
    }
  }

  /** What the old code did, one exam at a time, without main's own copy of it. */
  async function byHand(w: World, plan: RealisedPlan, got: ExamProposal, started: readonly Row[], ended: readonly Row[]): Promise<void> {
    const byId = new Map(w.read.rows.map((row) => [row.id, row]));
    const laid = plan.placed.filter((one) => byId.has(one.examId));
    assert.equal(got.placed.length, laid.length, 'placed');
    for (const one of laid) {
      const row = byId.get(one.examId)!;
      const named = row.groups.map((group) => group.studentGroupId).filter((id) => w.read.facts.byId.has(id));
      const rule = { scope: 'GROUPS' as const, minGradeLevel: null, maxGradeLevel: null, groupIds: named };
      const { planOwners } = await api.withRls(w.user, (tx) => ownersWithPupils(tx, rule, w.read.facts.groups, w.read.settings.replacementSubject!.id));
      assert.equal(planOwners.length, ownersOf(rule, w.read.facts.groups).length);
      const seating = seatGroups(planOwners.map((o) => ({ groupId: o.groupId, pupils: o.pupils.size })), row.writers, one.rooms);
      const expected = new Map(seating.map((room) => [room.roomId, [...new Set(room.groups.map((seat) => w.read.facts.byId.get(seat.groupId)?.name ?? ''))].sort((a, b) => a.localeCompare(b, 'sv'))]));
      const answered = got.placed.find((exam) => exam.examId === one.examId)!;
      assert.deepEqual(answered.rooms.map((room) => room.classes), one.rooms.map((room) => expected.get(room.roomId) ?? []), `classes of ${row.name}`);
      assert.equal(answered.version, row.updatedAt.toISOString());
    }
    // A row is written only where the exam was still at the version read, and the version it holds then is the one read.
    const endedBy = new Map(ended.map((row) => [row.id, row]));
    const stored = (id: string) => endedBy.get(id)!;
    // To the microsecond: the version written back is the one read, which holds no more than milliseconds.
    const versions = new Map(
      (await owner.$queryRawUnsafe<{ id: string; us: string }[]>(`SELECT "id", (extract(epoch FROM "updatedAt") * 1000000)::bigint::text AS us FROM "Exams" WHERE "schoolId" = '${w.S}'`)).map((row) => [row.id, Number(row.us)]),
    );
    for (const was of started) {
      const read = byId.get(was.id)!;
      const now = stored(was.id);
      assert.ok(now, `exam ${was.id} gone in the write`);
      const asRead = (await sameMillisecond(was.updatedAt, read.updatedAt));
      if (!asRead) {
        assert.deepEqual(now, was, `an exam saved meanwhile was written (${was.name})`);
        continue;
      }
      assert.equal(versions.get(was.id), read.updatedAt.getTime() * 1000, 'the version written is not the one read');
      const left = plan.unplaced.find((one) => one.examId === was.id);
      if (left) {
        const { classId, ...rest } = left.params;
        const name = typeof classId === 'string' ? w.read.facts.byId.get(classId)?.name : undefined;
        assert.equal(now.lastReason, left.reason);
        assert.deepEqual(now.lastReasonParams, name ? { ...rest, class: name } : rest);
        assert.ok(now.planned !== null && now.planned !== was.planned);
      } else {
        assert.deepEqual([now.lastReason, now.lastReasonParams, now.planned], [null, null, null]);
      }
    }
  }
  const sameMillisecond = async (stored: string, read: Date): Promise<boolean> => {
    const [row] = await owner.$queryRawUnsafe<{ same: boolean }[]>(`SELECT ('${stored}'::timestamptz >= '${read.toISOString()}'::timestamptz AND '${stored}'::timestamptz < '${read.toISOString()}'::timestamptz + interval '1 millisecond') AS same`);
    return row!.same;
  };

  /** One world: the write as it is (and as main did it, when there is a copy) from the same state. */
  async function compare(w: World): Promise<{ sent: number; oldSent: number | null; placed: number; unplaced: number }> {
    const plan = answer(w);
    await meanwhile(w);
    const started = await rowsOf(w.S);
    let facit: { got: ExamProposal; rows: unknown; sent: number } | null = null;
    if (old) {
      const run = await statementsDuring(() => old.present(w.user, w.S, w.dto, w.read, plan));
      facit = { got: run.result, rows: comparable(await rowsOf(w.S), started), sent: run.sent.length };
      await restore(w.S, started);
      assert.deepEqual(await rowsOf(w.S), started, 'restore');
    }
    const run = await statementsDuring(() => neu.present(w.user, w.S, w.dto, w.read, plan));
    const ended = await rowsOf(w.S);
    await byHand(w, plan, run.result, started, ended);
    if (facit) {
      assert.deepEqual(run.result, facit.got, 'the answer differs from main');
      assert.deepEqual(comparable(ended, started), facit.rows, 'the exam rows differ from main');
    }
    return { sent: run.sent.length, oldSent: facit?.sent ?? null, placed: plan.placed.length, unplaced: plan.unplaced.length };
  }

  /** Until `n` backends of this database wait for a lock (a bounded wait: a run that never blocks is a failure of the probe). */
  const waiting = async (n: number): Promise<void> => {
    for (let i = 0; i < 800; i += 1) {
      const [row] = await owner.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      if (row!.n >= n) return;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error(`fewer than ${n} backends came to wait for a lock`);
  };

  try {
    await check(`(pr-a) ${WORLDS} slumpade världar (${old ? 'mot main:s egen tjänst' : 'mot ett prov i taget'})`, async () => {
      let placed = 0;
      let unplaced = 0;
      let rows = 0;
      for (let seed = SEED; seed < SEED + WORLDS; seed += 1) {
        const w = await world(seed, rng(seed * 7919).int(1, 25));
        try {
          const done = await compare(w);
          placed += done.placed;
          unplaced += done.unplaced;
          rows += w.read.rows.length;
        } catch (error) {
          throw new Error(`${w.label}: ${error instanceof Error ? error.message : String(error)}`);
        }
        await sweep();
      }
      console.log(`     ${rows} prov, ${placed} lagda, ${unplaced} med skäl`);
    });

    await check('(pr-b) 1, 180 och 300 prov: samma svar och rader, och satserna växer inte med proven', async () => {
      const table: Array<{ E: number; sent: number; oldSent: number | null }> = [];
      for (const E of [1, 180, 300]) {
        const w = await world(1000 + SEED, E);
        const done = await compare(w);
        table.push({ E, ...done });
        console.log(`     E=${E}: ${done.sent} satser${done.oldSent === null ? '' : ` (main: ${done.oldSent})`}`);
        await sweep();
      }
      for (const { E, sent } of table) assert.ok(sent <= 16, `E=${E} sent ${sent} statements`);
      assert.equal(table[1]!.sent, table[2]!.sent, 'the statements grew with the exams');
    });

    await check('(pr-c) en anslutning som går vid skrivningen eller efter COMMIT: samma svar och samma rader av ett nytt försök', async () => {
      const url = new URL(apiUrl);
      const proxy = await cutter({ host: url.hostname, port: Number(url.port || '5432') });
      const through = new URL(apiUrl);
      through.hostname = '127.0.0.1';
      through.port = String(proxy.port);
      process.env['DATABASE_URL'] = through.toString();
      const proxied = new PrismaService();
      process.env['DATABASE_URL'] = apiUrl;
      const flaky = new ExamPlannerService(proxied, {} as never, {} as never) as unknown as Planner & { logger: { warn: (message: string) => void } };
      const warned: string[] = [];
      flaky.logger.warn = (message) => void warned.push(message);
      try {
        const w = await world(2000 + SEED, 12);
        const plan = answer(w);
        const started = await rowsOf(w.S);
        const plain = await neu.present(w.user, w.S, w.dto, w.read, plan);
        const rows = comparable(await rowsOf(w.S), started);
        for (const [what, pattern, landing] of [
          ['vid skrivningen', /UPDATE "Exams"/, false],
          ['vid COMMIT, som når databasen', /COMMIT/, true],
        ] as const) {
          await restore(w.S, started);
          const cutsBefore = proxy.cuts();
          proxy.arm(pattern, landing);
          const run = await statementsDuring(() => flaky.present(w.user, w.S, w.dto, w.read, plan));
          assert.equal(proxy.cuts(), cutsBefore + 1, `${what}: the connection was not cut`);
          assert.deepEqual(run.result, plain, `${what}: the answer`);
          assert.deepEqual(comparable(await rowsOf(w.S), started), rows, `${what}: the rows`);
          assert.equal(run.sent.filter((text) => /^BEGIN/i.test(text)).length, 2, `${what}: not two tries`);
        }
        assert.equal(warned.length, 2);
        await sweep();
      } finally {
        proxy.close();
        await proxied.$disconnect().catch(() => undefined);
      }
    });

    await check('(pr-g) i en session i Europe/Stockholm (g706 F-1): provets version läses som den i raden och skälet skrivs på varje prov, inte på inget', async () => {
      const url = new URL(apiUrl);
      url.searchParams.set('options', '-c TimeZone=Europe/Stockholm');
      process.env['DATABASE_URL'] = url.toString();
      const zoned = new PrismaService();
      process.env['DATABASE_URL'] = apiUrl;
      const planner = new ExamPlannerService(zoned, {} as never, {} as never) as unknown as Planner;
      try {
        // The precondition: the session is in Stockholm outside a transaction of the service's.
        const [session] = await zoned.$queryRaw<Array<{ zone: string }>>`SELECT current_setting('TimeZone') AS zone`;
        assert.equal(session!.zone, 'Europe/Stockholm');
        const made = await world(3000 + SEED, 30, { settled: true });
        const read = await zoned.withRls(made.user, (tx) => planner.readState(tx, made.S, made.dto), { timeoutMs: 120_000 });
        const versions = new Map((await owner.$queryRawUnsafe<{ id: string; ms: string }[]>(`SELECT "id", (extract(epoch FROM "updatedAt") * 1000)::bigint::text AS ms FROM "Exams" WHERE "schoolId" = '${made.S}'`)).map((row) => [row.id, Number(row.ms)]));
        for (const row of read.rows) assert.equal(row.updatedAt.getTime(), versions.get(row.id), `the version read of ${row.name} is the one in the row`);
        const w: World = { ...made, read };
        const plan = answer(w);
        assert.ok(plan.unplaced.length > 0, 'the plan leaves some exam with a reason');
        await planner.present(w.user, w.S, w.dto, w.read, plan);
        const stored = new Map((await rowsOf(w.S)).map((row) => [row.id, row]));
        for (const row of read.rows) {
          const left = plan.unplaced.find((one) => one.examId === row.id);
          assert.equal(stored.get(row.id)!.lastReason, left ? left.reason : null, `the reason of ${row.name}`);
        }
      } finally {
        await zoned.$disconnect();
      }
      await sweep();
    });

    await check(`(pr-d) inget dödläge med den som håller många provrader, båda startordningarna${old ? ' (main:s tjänst likaså)' : ''}`, async () => {
      const outcomes: string[] = [];
      for (const [name, service] of [['grenen', neu], ...(old ? ([['main', old]] as const) : [])] as const) {
        for (const partner of ['personen tas bort', 'läsåret tas bort', 'en planering till'] as const) {
          for (const first of ['partnern', 'skrivningen'] as const) {
            const w = await world(3000 + SEED, 40, { settled: true });
            const creator = (
              await owner.user.create({ data: { schoolId: w.S, authId: randomUUID(), role: 'SCHOOL_ADMIN', adminProfile: 'FULL', firstName: 'Skapar', lastName: 'Proven', email: `skapar-${w.S}@probe.example.com` } })
            ).id;
            await sql(`UPDATE "Exams" SET "createdByUserId" = '${creator}' WHERE "schoolId" = '${w.S}'`);
            w.read = await api.withRls(w.user, (tx) => neu.readState(tx, w.S, w.dto), { timeoutMs: 60_000 });
            const plan = answer(w);
            // A row in the middle of the table, held by a third connection until both are waiting.
            const held = (await owner.$queryRawUnsafe<{ id: string }[]>(`SELECT "id" FROM "Exams" WHERE "schoolId" = '${w.S}' ORDER BY ctid OFFSET 20 LIMIT 1`))[0]!.id;
            let release!: () => void;
            const gate = new Promise<void>((done) => (release = done));
            let locked!: () => void;
            const isLocked = new Promise<void>((done) => (locked = done));
            const holder = owner.$transaction(
              async (tx) => {
                await tx.$executeRawUnsafe(`SELECT 1 FROM "Exams" WHERE "id" = '${held}' FOR UPDATE`);
                locked();
                await gate;
              },
              { timeout: 60_000 },
            );
            await isLocked;
            // `present` tries again after a deadlock and says so in the log: a write that was the victim and was saved by the second try is a deadlock all the same.
            const logger = (service as unknown as { logger: { warn?: (message: string) => void } }).logger;
            const tried: string[] = [];
            logger.warn = (message: string) => void tried.push(message);
            const write = () => service.present(w.user, w.S, w.dto, w.read, plan);
            const other = (): Promise<unknown> =>
              partner === 'personen tas bort'
                ? owner.$executeRawUnsafe(`DELETE FROM "Users" WHERE "id" = '${creator}'`)
                : partner === 'läsåret tas bort'
                  ? owner.$executeRawUnsafe(`DELETE FROM "AcademicYears" WHERE "id" = '${w.dto.academicYearId}'`)
                  : write();
            const settled = (promise: Promise<unknown>) =>
              promise.then(
                () => 'går',
                (error: unknown) => (/deadlock|40P01|P2034|write conflict/i.test(String(error)) ? 'DÖDLÄGE' : `FEL ${String(error).slice(0, 200)}`),
              );
            const a = settled(first === 'partnern' ? other() : write());
            await waiting(1);
            const b = settled(first === 'partnern' ? write() : other());
            await waiting(2);
            release();
            await holder;
            const results = await Promise.all([a, b]);
            delete logger.warn;
            outcomes.push(`${name}, ${partner}, ${first} först: ${results.join(' / ')}${tried.length > 0 ? ` (DÖDLÄGE: skrivningen försöktes om ${tried.length} gång)` : ''}`);
            await sweep();
          }
        }
      }
      for (const line of outcomes) console.log(`     ${line}`);
      const bad = outcomes.filter((line) => !line.endsWith(': går / går'));
      assert.deepEqual(bad, []);
    });

    await check('(pr-f) en skrivning som blir offer för ett dödläge görs om en gång och ger det den ger när ingen är i vägen (g621)', async () => {
      const w = await world(4000 + SEED, 12);
      const plan = answer(w);
      const started = await rowsOf(w.S);
      const plain = await neu.present(w.user, w.S, w.dto, w.read, plan);
      const rows = comparable(await rowsOf(w.S), started);
      await restore(w.S, started);
      assert.deepEqual(await rowsOf(w.S), started, 'restore');
      // The write locks the exams in the order it read them. A second writer holds the last of them and asks for the first, which the write holds by then: the write has
      // waited longest, so its deadlock timeout is the first to run out and the database ends it.
      const order = w.read.rows.map((row) => row.id);
      assert.ok(order.length >= 2, 'the world has exams to lock');
      const [firstId, lastId] = [order[0]!, order[order.length - 1]!];
      const logger = (neu as unknown as { logger: { warn?: (message: string) => void } }).logger;
      const warned: string[] = [];
      logger.warn = (message: string) => void warned.push(message);
      const second = new Client({ connectionString: ownerUrl });
      await second.connect();
      try {
        await second.query('BEGIN');
        await second.query('SELECT 1 FROM "Exams" WHERE "id" = $1 FOR UPDATE', [lastId]);
        const run = statementsDuring(() => neu.present(w.user, w.S, w.dto, w.read, plan)).then(
          (done) => ({ done }),
          (error: unknown) => ({ error }),
        );
        await waiting(1);
        // Its answer comes when the write has been ended, and the write's second try then waits for the row the second writer has taken.
        await second.query('SELECT 1 FROM "Exams" WHERE "id" = $1 FOR UPDATE', [firstId]);
        // A write that is not made again has ended by now with the deadlock; the check below says so.
        await Promise.race([waiting(1), run]);
        await second.query('COMMIT');
        const finished = await run;
        assert.ok('done' in finished, `the write was not made again: ${'error' in finished ? String(finished.error).slice(0, 300) : ''}`);
        assert.deepEqual(finished.done.result, plain, 'the answer');
        assert.deepEqual(comparable(await rowsOf(w.S), started), rows, 'the rows');
        assert.equal(warned.length, 1, 'said once that it was tried again');
        assert.equal(finished.done.sent.filter((text) => /^BEGIN/i.test(text)).length, 2, 'two tries of the write');
      } finally {
        await second.query('ROLLBACK').catch(() => undefined);
        await second.end().catch(() => undefined);
        delete logger.warn;
      }
      await sweep();
    });

    await check('(pr-e) inget annat än provets egna skolor rörs', async () => {
      assert.equal(await others(), before);
    });
  } finally {
    await sweep();
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
}

void main().then(() => process.exit(0));
