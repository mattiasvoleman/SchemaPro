import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { putPublishedMastersBack } from './draft-discard';
import type { PublishedMaster } from './published-grundschema';

/**
 * Kasta utkast puts the snapshot's lessons back with a fixed number of statements (E9): it was an upsert, two deletes and up to two inserts for each lesson and an UPDATE for
 * each calendar row recorded for a lesson the draft had deleted (12 classes made again: 7 716 statements, over the transaction's 60 s). The rows it leaves are compared with the
 * old way's, in random worlds, against a database, by scripts/test/probe-kasta-utkast.ts; this holds the statements: how many, in which order, and with what.
 */
const SCHOOL = '00000000-0000-4000-8000-0000000000aa';
const YEAR = '00000000-0000-4000-8000-0000000000bb';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const master = (n: number, over: Partial<PublishedMaster> = {}): PublishedMaster => ({
  id: uuid(n),
  academicYearId: YEAR,
  subjectId: uuid(1_000_000 + n),
  studentGroupId: uuid(2_000_000 + n),
  teacherId: uuid(3_000_000 + n),
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1 + (n % 5),
  startTime: new Date('1970-01-01T08:00:00.000Z'),
  endTime: new Date('1970-01-01T09:00:00.000Z'),
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isParked: false,
  isLocked: false,
  isGenerated: true,
  fromPlacement: false,
  exemptFrom: [],
  extraGroups: [],
  participants: [],
  subject: { id: uuid(1_000_000 + n), name: 'Matte' },
  studentGroup: { id: uuid(2_000_000 + n), name: '7A' },
  ...over,
});

/** A raw statement as the mock keeps it: a Prisma.Sql (its text with a ? where each value goes, and its values) or, for a tagged template, the strings alone. */
type Raw = { strings: readonly string[]; values: readonly unknown[] };
const textOf = (query: Raw | readonly string[]) => (Array.isArray(query) ? (query as readonly string[]) : (query as Raw).strings).join('?').replace(/\s+/g, ' ').trim();

describe('putPublishedMastersBack: the snapshot put back in a fixed number of statements (E9, Kasta utkast)', () => {
  let tx: TxMock;
  /** The calendar rows recorded for a lesson that is back: what the read of PublicationPendingRemovals answers. */
  let recorded: Array<{ calendarLessonId: string; masterLessonId: string }>;
  beforeEach(() => {
    tx = createTxMock();
    recorded = [];
    tx.$queryRaw.mockImplementation(async (query: Raw) => (/FROM "PublicationPendingRemovals"/.test(textOf(query)) ? recorded : []));
    tx.$executeRaw.mockImplementation(async (query: Raw) => (/^DELETE FROM "MasterLessons"/.test(textOf(query)) ? 7 : 0));
  });
  const run = (published: readonly PublishedMaster[]) => putPublishedMastersBack(tx as unknown as PrismaClient, { schoolId: SCHOOL, academicYearId: YEAR, published });
  const sent = () => [...(tx.$executeRaw.mock.calls as Array<[Raw]>), ...(tx.$queryRaw.mock.calls as Array<[Raw]>)].length;

  it('sends as many statements for 3 000 lessons as for 3, and none for each lesson: the recorded rows go in slices of 500', async () => {
    const counts: number[] = [];
    for (const lessons of [3, 3_000]) {
      tx.$executeRaw.mockClear();
      tx.$queryRaw.mockClear();
      const published = Array.from({ length: lessons }, (_, index) => master(index + 1, { extraGroups: [{ studentGroupId: uuid(9_000_000) }], participants: [{ studentId: uuid(9_000_001) }] }));
      recorded = published.map((row, index) => ({ calendarLessonId: uuid(5_000_000 + index), masterLessonId: row.id }));
      await run(published);
      counts.push(sent());
    }
    // The plans thrown away, the delete, the exemption flag, the lessons, two deletes and two inserts of their groups and pupils, the read of what is recorded, the lock, the relink
    // and the delete of the records: 12 for 3 recorded rows, and for 3 000 the same but for the plans thrown away once more before the relink (200 rows or more) and the relink and
    // the delete of the records, which are cut in slices of 500 (the SS12000 triggers of the calendar rows are quadratic in the rows of a statement): 6 slices, two statements each.
    expect(counts[0]).toBe(12);
    expect(counts[1]).toBe(12 + 1 + 2 * 5);
  });

  it('sends nothing for what a lesson does not have: no insert of groups or pupils when no lesson has one, no relink when nothing is recorded', async () => {
    await run([master(1), master(2)]);
    const texts = (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query]) => textOf(query).slice(0, 40));
    expect(texts.some((text) => /INSERT INTO "MasterLessonGroups"/.test(text))).toBe(false);
    expect(texts.some((text) => /INSERT INTO "MasterLessonStudents"/.test(text))).toBe(false);
    expect(texts.some((text) => /UPDATE "CalendarLessons"/.test(text))).toBe(false);
    expect(texts.some((text) => /DELETE FROM "PublicationPendingRemovals"/.test(text))).toBe(false);
  });

  it("goes in this order: the plans of the keys thrown away, the draft's own lessons out, the exemption flag, the lessons, their groups and pupils, and last what was recorded (read, held in id order, relinked, deleted)", async () => {
    recorded = [{ calendarLessonId: uuid(5_000_001), masterLessonId: uuid(1) }];
    await run([master(1, { extraGroups: [{ studentGroupId: uuid(9) }], participants: [{ studentId: uuid(8) }] })]);
    const all = [...(tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query], index) => ({ text: textOf(query), order: tx.$executeRaw.mock.invocationCallOrder[index]! })),
      ...(tx.$queryRaw.mock.calls as Array<[Raw]>).map(([query], index) => ({ text: textOf(query), order: tx.$queryRaw.mock.invocationCallOrder[index]! }))].sort((a, b) => a.order - b.order);
    expect(all.map((entry) => entry.text.replace(/\s+/g, ' ').slice(0, 44))).toEqual([
      'DISCARD PLANS',
      'DELETE FROM "MasterLessons" WHERE "academicY',
      "SELECT set_config('app.keep_exemptions', 'on",
      'INSERT INTO "MasterLessons" ("id", "schoolId',
      'DELETE FROM "MasterLessonGroups" WHERE "mast',
      'DELETE FROM "MasterLessonStudents" WHERE "ma',
      'INSERT INTO "MasterLessonGroups" ("schoolId"',
      'INSERT INTO "MasterLessonStudents" ("schoolI',
      'SELECT "calendarLessonId", "masterLessonId" ',
      'SELECT count(*)::int FROM (SELECT 1 FROM "Ca',
      'UPDATE "CalendarLessons" c SET "masterLesson',
      'DELETE FROM "PublicationPendingRemovals" WHE',
    ]);
  });

  it('writes a lesson as the upsert did: under its own id, ON CONFLICT updating every column it wrote, and not the school or the year', async () => {
    await run([master(1)]);
    const upsert = (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query]) => textOf(query)).find((text) => /^INSERT INTO "MasterLessons"/.test(text))!;
    expect(upsert).toContain('ON CONFLICT ("id") DO UPDATE SET');
    const updated = upsert.slice(upsert.indexOf('DO UPDATE SET'));
    for (const column of ['subjectId', 'studentGroupId', 'teacherId', 'coTeacherId', 'roomId', 'dayOfWeek', 'startTime', 'endTime', 'isLocked', 'isGenerated', 'fromPlacement', 'exemptFrom', 'isParked', 'recurrence', 'startDate', 'endDate', 'updatedAt']) {
      expect(updated).toContain(`"${column}" = EXCLUDED."${column}"`);
    }
    expect(updated).not.toContain('"schoolId" =');
    expect(updated).not.toContain('"academicYearId" =');
    expect(upsert).toContain('v."recurrence"::"LessonRecurrence"');
  });

  it("hands the lessons' columns over as arrays in the order of the snapshot, exemptions as the rules written once in the order a row writes them, and the clock as seconds", async () => {
    await run([
      master(2, { exemptFrom: ['LUNCH', 'FRAME', 'LUNCH', 'nonsense'], startTime: new Date('1970-01-01T13:30:15.000Z'), recurrence: 'ODD_WEEKS', startDate: new Date('2096-09-03T00:00:00.000Z'), fromPlacement: true }),
      master(1),
    ]);
    const call = (tx.$executeRaw.mock.calls as Array<[Raw]>).find(([query]) => /^INSERT INTO "MasterLessons"/.test(textOf(query)))![0];
    const arrays = call.values.filter(Array.isArray) as unknown[][];
    expect(arrays[0]).toEqual([uuid(2), uuid(1)]);
    expect(arrays.find((array) => array.includes('13:30:15'))).toEqual(['13:30:15', '08:00:00']);
    expect(arrays.find((array) => array.includes('FRAME,LUNCH'))).toEqual(['FRAME,LUNCH', '']);
    expect(arrays.find((array) => array.includes('ODD_WEEKS'))).toEqual(['ODD_WEEKS', 'ALL_WEEKS']);
    expect(arrays.find((array) => array.includes('2096-09-03'))).toEqual(['2096-09-03', null]);
  });

  it("stamps every row it writes with the API's clock at the write, one instant for the call, and never with now()", async () => {
    recorded = [{ calendarLessonId: uuid(5_000_001), masterLessonId: uuid(1) }];
    const before = Date.now();
    await run([master(1)]);
    const after = Date.now();
    const stamped = (tx.$executeRaw.mock.calls as Array<[Raw]>).filter(([query]) => /"updatedAt"/.test(textOf(query)));
    expect(stamped).toHaveLength(2);
    const stamps = stamped.map(([query]) => query.values.filter((value): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)));
    expect(stamps.map((own) => own.length)).toEqual([1, 1]);
    expect(stamps[0]![0]).toBe(stamps[1]![0]);
    expect(new Date(stamps[0]![0]!).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(stamps[0]![0]!).getTime()).toBeLessThanOrEqual(after);
    for (const [query] of stamped) expect(textOf(query)).not.toMatch(/now\(\)|CURRENT_TIMESTAMP|clock_timestamp/i);
  });

  it('holds the recorded calendar rows in ascending id order, in one statement, before the first of them is written (the order every other writer of lesson rows takes them in)', async () => {
    recorded = [3, 1, 2].map((n) => ({ calendarLessonId: uuid(5_000_000 + n), masterLessonId: uuid(1) }));
    await run([master(1)]);
    const locks = (tx.$queryRaw.mock.calls as Array<[Raw]>).map(([query], index) => ({ query, order: tx.$queryRaw.mock.invocationCallOrder[index]! })).filter(({ query }) => /FOR NO KEY UPDATE/.test(textOf(query)));
    expect(locks).toHaveLength(1);
    expect(locks[0]!.query.values).toEqual([[uuid(5_000_001), uuid(5_000_002), uuid(5_000_003)]]);
    const relink = (tx.$executeRaw.mock.calls as Array<[Raw]>).findIndex(([query]) => /^UPDATE "CalendarLessons"/.test(textOf(query)));
    expect(locks[0]!.order).toBeLessThan(tx.$executeRaw.mock.invocationCallOrder[relink]!);
  });

  it("throws the plans of the keys away before anything is taken, also when the snapshot holds nothing, and again before the first relink from 200 recorded rows on (DEPLOYMENT.md 47.2, g580)", async () => {
    const around = async (rows: number, published: readonly PublishedMaster[] = [master(1)]) => {
      tx.$executeRaw.mockClear();
      recorded = Array.from({ length: rows }, (_, index) => ({ calendarLessonId: uuid(5_000_000 + index), masterLessonId: uuid(1) }));
      await run(published);
      return (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query]) => textOf(query));
    };
    for (const [rows, published] of [[0, []], [0, [master(1)]], [199, [master(1)]]] as Array<[number, readonly PublishedMaster[]]>) {
      const texts = await around(rows, published);
      expect(texts.flatMap((text, index) => (text === 'DISCARD PLANS' ? [index] : []))).toEqual([0]);
      expect(texts[1]).toMatch(/^DELETE FROM "MasterLessons"/);
    }
    // Once for the 1 200 rows, right before the first slice of the relink and not before each.
    const texts = await around(1_200);
    const thrown = texts.flatMap((text, index) => (text === 'DISCARD PLANS' ? [index] : []));
    expect(thrown).toEqual([0, texts.findIndex((text) => /^UPDATE "CalendarLessons"/.test(text)) - 1]);
    expect((await around(200)).filter((text) => text === 'DISCARD PLANS')).toHaveLength(2);
  });

  it('cuts the relink in slices of 500 rows, each slice its own UPDATE and its own delete of the records, every row once and the rows held first all together', async () => {
    recorded = Array.from({ length: 2_500 }, (_, index) => ({ calendarLessonId: uuid(5_000_000 + index), masterLessonId: uuid(1) }));
    await run([master(1)]);
    const updates = (tx.$executeRaw.mock.calls as Array<[Raw]>).filter(([query]) => /^UPDATE "CalendarLessons"/.test(textOf(query)));
    expect(updates.map(([query]) => (query.values.find(Array.isArray) as unknown[]).length)).toEqual([500, 500, 500, 500, 500]);
    const deletes = (tx.$executeRaw.mock.calls as Array<[Raw]>).filter(([query]) => /^DELETE FROM "PublicationPendingRemovals"/.test(textOf(query)));
    expect(deletes.map(([query]) => (query.values[0] as unknown[]).length)).toEqual([500, 500, 500, 500, 500]);
    const locks = (tx.$queryRaw.mock.calls as Array<[Raw]>).filter(([query]) => /FOR NO KEY UPDATE/.test(textOf(query)));
    expect(locks).toHaveLength(1);
    expect((locks[0]![0].values[0] as unknown[]).length).toBe(2_500);
  });

  it('relinks every recorded row to its lesson in one statement, and deletes exactly those records', async () => {
    recorded = [1, 2, 3].map((n) => ({ calendarLessonId: uuid(5_000_000 + n), masterLessonId: uuid(n % 2 === 0 ? 2 : 1) }));
    await run([master(1), master(2)]);
    const update = (tx.$executeRaw.mock.calls as Array<[Raw]>).find(([query]) => /^UPDATE "CalendarLessons"/.test(textOf(query)))![0];
    const arrays = update.values.filter(Array.isArray) as unknown[][];
    expect(arrays).toEqual([[uuid(5_000_001), uuid(5_000_002), uuid(5_000_003)], [uuid(1), uuid(2), uuid(1)]]);
    const deleted = (tx.$executeRaw.mock.calls as Array<[Raw]>).find(([query]) => /^DELETE FROM "PublicationPendingRemovals"/.test(textOf(query)))![0];
    expect(deleted.values).toEqual([[uuid(5_000_001), uuid(5_000_002), uuid(5_000_003)]]);
  });

  it('answers how many of the draft’s lessons it took away', async () => {
    await expect(run([master(1)])).resolves.toEqual({ removed: 7 });
  });

  it('takes away every lesson of the year when the snapshot holds none (an empty list does not match nothing)', async () => {
    await run([]);
    const first = (tx.$executeRaw.mock.calls as Array<[Raw]>).find(([query]) => /^DELETE FROM "MasterLessons"/.test(textOf(query)))![0];
    expect(textOf(first)).toBe('DELETE FROM "MasterLessons" WHERE "academicYearId" = ?::uuid AND NOT ("id" = ANY(?::uuid[]))');
    expect(first.values).toEqual([YEAR, []]);
  });

  it('cuts a set of more rows than the chunk in statements of at most 20 000 and every row once', async () => {
    const published = Array.from({ length: 20_001 }, (_, index) => master(index + 1));
    await run(published);
    const upserts = (tx.$executeRaw.mock.calls as Array<[Raw]>).filter(([query]) => /^INSERT INTO "MasterLessons"/.test(textOf(query)));
    expect(upserts.map(([query]) => (query.values.find(Array.isArray) as unknown[]).length)).toEqual([20_000, 1]);
  });
});
