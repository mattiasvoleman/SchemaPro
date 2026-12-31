/**
 * Tid och plan för de två frågorna om kalenderns rader vid en publicering: PUB_PARKED_CLASHES (parked-clashes.ts) och PUB_MOVED_CLASHES (moved-clashes.ts), på en stor skola, som API-rollen under RLS.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   [BEFORE=<absolut sökväg till mains parked-clashes.ts>] ./node_modules/.bin/ts-node --transpile-only scripts/bench/row-clashes.ts
 *
 * BEFORE är en tillfällig kopia av mains fil bredvid den nuvarande, så att dess importer håller:
 *   git show origin/main:src/publication/parked-clashes.ts > src/publication/parked-clashes.before.ts
 * (committas aldrig; tas bort efter mätningen).
 *
 * 30 klasser med 25 lektioner i veckan och ett helt läsår (runt 32 000 rader); 50 parkerade lektioner; 0, 50 och 500 flyttade pass. Varje fråga körs tre gånger och planen skrivs för den sista; först
 * utan statistik (en skola vars rader lades för en timme sedan har ingen), sedan efter ANALYZE. Med BEFORE körs också den parkerade frågan som den stod på main. Skolan tas bort efteråt.
 */
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { zonedTimeToUtc } from '../../src/common/utils/time';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { movedClashFinding } from '../../src/publication/moved-clashes';
import { parkedClashFinding, type ParkedClashRange } from '../../src/publication/parked-clashes';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
}

const SLUG = 'bench-row-clashes';
const TIMEZONE = 'Europe/Stockholm';
const YEAR_START = '2096-08-13'; // a Monday
const YEAR_END = '2097-06-11';
const WEEKS = 43;
const CLASSES = 30;
const PARKED = 50;
const MOVED = [0, 50, 500];
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const plus = (value: string, days: number) => new Date(day(value).getTime() + days * 86_400_000).toISOString().slice(0, 10);
const chunks = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, at) => items.slice(at * size, (at + 1) * size));

async function givenSchool(owner: PrismaClient) {
  await owner.school.deleteMany({ where: { slug: SLUG } });
  const school = await owner.school.create({ data: { name: SLUG, slug: SLUG, timezone: TIMEZONE } });
  const S = school.id;
  const admin = await owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: 'SCHOOL_ADMIN', adminProfile: 'FULL', firstName: 'Admin', lastName: 'Bench', email: `admin@${SLUG}.example.com` } });
  const teachers = await owner.user.createManyAndReturn({ data: Array.from({ length: 50 }, (_, n) => ({ schoolId: S, authId: randomUUID(), role: 'TEACHER' as const, firstName: `T${n}`, lastName: 'Bench', email: `t${n}@${SLUG}.example.com` })), select: { id: true } });
  const year = await owner.academicYear.create({ data: { schoolId: S, name: SLUG, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
  const groups = await owner.studentGroup.createManyAndReturn({ data: Array.from({ length: CLASSES }, (_, n) => ({ schoolId: S, academicYearId: year.id, name: `K${n}`, kind: 'CLASS' as const, gradeLevel: 7 })), select: { id: true } });
  await owner.user.createMany({ data: groups.flatMap((group, c) => Array.from({ length: 25 }, (_, n) => ({ schoolId: S, authId: randomUUID(), role: 'STUDENT' as const, firstName: `E${c}-${n}`, lastName: 'Bench', email: `e${c}-${n}@${SLUG}.example.com`, studentGroupId: group.id }))) });
  const subjects = await owner.subject.createManyAndReturn({ data: ['Ma', 'Sv', 'En', 'No', 'So'].map((name) => ({ schoolId: S, name })), select: { id: true } });
  const rooms = await owner.room.createManyAndReturn({ data: Array.from({ length: CLASSES }, (_, n) => ({ schoolId: S, name: `R${n}`, capacity: 30 })), select: { id: true } });
  const places = groups.flatMap((group, c) =>
    Array.from({ length: 25 }, (_, n) => {
      const [weekday, period] = [Math.floor(n / 5) + 1, n % 5];
      return { id: randomUUID(), group: group.id, teacher: teachers[(c + period * 7 + weekday) % 50]!.id, room: rooms[c]!.id, subject: subjects[n % 5]!.id, weekday, start: `${String(8 + period).padStart(2, '0')}:00`, end: `${String(8 + period).padStart(2, '0')}:50` };
    }),
  );
  const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
  await owner.masterLesson.createMany({
    data: places.map((p, at) => ({ id: p.id, schoolId: S, academicYearId: year.id, subjectId: p.subject, studentGroupId: p.group, teacherId: p.teacher, roomId: p.room, dayOfWeek: p.weekday, startTime: time(p.start), endTime: time(p.end), isParked: at % Math.floor(places.length / PARKED) === 0 && at / Math.floor(places.length / PARKED) < PARKED })),
  });
  const rows = Array.from({ length: WEEKS }, (_, week) =>
    places.map((p) => {
      const date = plus(YEAR_START, week * 7 + p.weekday - 1);
      return { id: randomUUID(), schoolId: S, masterLessonId: p.id, subjectId: p.subject, studentGroupId: p.group, roomId: p.room, date: day(date), startsAt: zonedTimeToUtc(date, p.start, TIMEZONE), endsAt: zonedTimeToUtc(date, p.end, TIMEZONE), teacher: p.teacher };
    }),
  ).flat();
  for (const batch of chunks(rows, 5000)) {
    await owner.calendarLesson.createMany({ data: batch.map(({ teacher: _teacher, ...row }) => row) });
    await owner.calendarLessonTeacher.createMany({ data: batch.map((row) => ({ schoolId: S, calendarLessonId: row.id, teacherId: row.teacher })) });
  }
  return {
    S,
    yearId: year.id,
    admin: { authId: admin.authId!, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' } as AuthenticatedUser,
    rows,
  };
}
type School = Awaited<ReturnType<typeof givenSchool>>;

/** Marks `count` rows, spread over the year, as moved for their date (their day and clock stay: the read only asks that they are marked). */
async function markMoved(owner: PrismaClient, s: School, count: number): Promise<void> {
  await owner.$executeRaw(Prisma.sql`UPDATE "CalendarLessons" SET "movedFromDate" = NULL, "movedFromStartsAt" = NULL, "movedFromEndsAt" = NULL WHERE "schoolId" = ${s.S}::uuid AND "movedFromDate" IS NOT NULL`);
  if (count === 0) return;
  const step = Math.floor(s.rows.length / count);
  const ids = Array.from({ length: count }, (_, at) => s.rows[at * step]!.id);
  await owner.$executeRaw(Prisma.sql`UPDATE "CalendarLessons" SET "movedFromDate" = "date", "movedFromStartsAt" = "startsAt" + interval '1 hour', "movedFromEndsAt" = "endsAt" + interval '1 hour' WHERE id = ANY(${ids}::uuid[])`);
}

/** The statement a finding sends first, as it was built: the finding is given a transaction that only takes the statement down. */
async function statementOf(finding: (tx: PrismaClient) => Promise<unknown>): Promise<Prisma.Sql> {
  let taken: Prisma.Sql | undefined;
  await finding({
    $queryRaw: async (query: Prisma.Sql) => {
      taken = query;
      return [];
    },
  } as unknown as PrismaClient);
  if (!taken) throw new Error('no statement was sent');
  return taken;
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  await api.onModuleInit();
  const before = process.env['BEFORE'] ? ((await import(process.env['BEFORE'])) as typeof import('../../src/publication/parked-clashes')) : undefined;
  try {
    console.log('==> building the school');
    const s = await givenSchool(owner);
    console.log(`    ${s.rows.length} rows`);
    const range: ParkedClashRange = { schoolId: s.S, academicYearId: s.yearId, from: YEAR_START, to: YEAR_END, now: new Date() };
    const measure = async (label: string, finding: (tx: PrismaClient) => Promise<unknown>) => {
      const sql = await statementOf(finding);
      const times: number[] = [];
      for (let run = 0; run < 3; run += 1) {
        const from = performance.now();
        await api.withRls(s.admin, (tx) => tx.$queryRaw(sql), { timeoutMs: 600_000 });
        times.push(Math.round(performance.now() - from));
      }
      const plan = await api.withRls(s.admin, (tx) => tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>(Prisma.sql`EXPLAIN (ANALYZE, BUFFERS) ${sql}`), { timeoutMs: 600_000 });
      console.log(`    ${label}: ${times.join(', ')} ms`);
      console.log(plan.map((line) => `      ${line['QUERY PLAN']}`).join('\n'));
    };
    for (const analysed of [false, true]) {
      if (analysed) {
        for (const table of ['CalendarLessons', 'CalendarLessonTeachers', 'MasterLessons']) await owner.$executeRawUnsafe(`ANALYZE "${table}"`);
      }
      console.log(analysed ? '\n==> after ANALYZE' : '\n==> without statistics of its own');
      await markMoved(owner, s, 0);
      if (before) await measure('parked, as on main', (tx) => before.parkedClashFinding(tx, s.admin, range));
      await measure('parked', (tx) => parkedClashFinding(tx, s.admin, range));
      for (const count of MOVED) {
        await markMoved(owner, s, count);
        await measure(`moved, ${count} passes`, (tx) => movedClashFinding(tx, s.admin, range));
      }
    }
  } finally {
    await owner.school.deleteMany({ where: { slug: SLUG } });
    await owner.$disconnect();
    await api.$disconnect();
  }
}

void main();
