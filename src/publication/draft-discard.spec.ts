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
  /** The draft's own lessons (those the snapshot does not hold), as the count before the first statement answers them. */
  let own: number;
  /** Whether a lesson of the year has a note of what it may keep of its calendar (tray-rows.ts), as the same count answers it. */
  let noted: boolean;
  beforeEach(() => {
    tx = createTxMock();
    recorded = [];
    own = 0;
    noted = false;
    tx.$queryRaw.mockImplementation(async (query: Raw) => {
      if (/^SELECT \(SELECT count/.test(textOf(query))) return [{ own, pending: Math.min(recorded.length, 200), noted }];
      return /FROM "PublicationPendingRemovals"/.test(textOf(query)) ? recorded : [];
    });
    tx.$executeRaw.mockImplementation(async (query: Raw) => (/^DELETE FROM "MasterLessons"/.test(textOf(query)) ? 7 : 0));
  });
  const run = (published: readonly PublishedMaster[]) => putPublishedMastersBack(tx as unknown as PrismaClient, { schoolId: SCHOOL, academicYearId: YEAR, published });
  const sent = () => [...(tx.$executeRaw.mock.calls as Array<[Raw]>), ...(tx.$queryRaw.mock.calls as Array<[Raw]>)].length;

  it('sends as many statements for 3 000 lessons as for 3, and none for each lesson: the recorded rows go in slices of 2 000', async () => {
    const counts: number[] = [];
    for (const lessons of [3, 3_000]) {
      tx.$executeRaw.mockClear();
      tx.$queryRaw.mockClear();
      const published = Array.from({ length: lessons }, (_, index) => master(index + 1, { extraGroups: [{ studentGroupId: uuid(9_000_000) }], participants: [{ studentId: uuid(9_000_001) }] }));
      recorded = published.map((row, index) => ({ calendarLessonId: uuid(5_000_000 + index), masterLessonId: row.id }));
      await run(published);
      counts.push(sent());
    }
    // The count of what goes, the plans thrown away, bitmap scans off and on around the delete, the delete, the exemption flag, the lessons, two deletes and two inserts of their groups and pupils, the read of
    // what is recorded, the lock, nested loops off and on around the relink, and the relink and the delete of the records: 17 for 3 recorded rows, and for 3 000 the same but for the
    // parents analysed and the plans thrown away once more before the relink (200 rows or more of each), and the relink and the delete of the records, which are cut in slices of 2 000:
    // 2 slices, two statements each.
    expect(counts[0]).toBe(17);
    expect(counts[1]).toBe(17 + 1 + 1 + 2 * 1);
  });

  it('sends nothing for what a lesson does not have: no insert of groups or pupils when no lesson has one, no relink when nothing is recorded', async () => {
    await run([master(1), master(2)]);
    const texts = (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query]) => textOf(query).slice(0, 40));
    expect(texts.some((text) => /INSERT INTO "MasterLessonGroups"/.test(text))).toBe(false);
    expect(texts.some((text) => /INSERT INTO "MasterLessonStudents"/.test(text))).toBe(false);
    expect(texts.some((text) => /UPDATE "CalendarLessons"/.test(text))).toBe(false);
    expect(texts.some((text) => /DELETE FROM "PublicationPendingRemovals"/.test(text))).toBe(false);
  });

  it("goes in this order: what goes counted, the plans of the keys thrown away, the draft's own lessons out, the exemption flag, the lessons, their groups and pupils, and last what was recorded (read, held in id order, relinked, deleted)", async () => {
    recorded = [{ calendarLessonId: uuid(5_000_001), masterLessonId: uuid(1) }];
    await run([master(1, { extraGroups: [{ studentGroupId: uuid(9) }], participants: [{ studentId: uuid(8) }] })]);
    const all = [...(tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query], index) => ({ text: textOf(query), order: tx.$executeRaw.mock.invocationCallOrder[index]! })),
      ...(tx.$queryRaw.mock.calls as Array<[Raw]>).map(([query], index) => ({ text: textOf(query), order: tx.$queryRaw.mock.invocationCallOrder[index]! }))].sort((a, b) => a.order - b.order);
    expect(all.map((entry) => entry.text.replace(/\s+/g, ' ').slice(0, 44))).toEqual([
      'SELECT (SELECT count(*)::int FROM (SELECT 1 ',
      'DISCARD PLANS',
      'SET LOCAL enable_bitmapscan = off',
      'DELETE FROM "MasterLessons" WHERE "academicY',
      'SET LOCAL enable_bitmapscan = on',
      "SELECT set_config('app.keep_exemptions', 'on",
      'INSERT INTO "MasterLessons" ("id", "schoolId',
      'DELETE FROM "MasterLessonGroups" WHERE "mast',
      'DELETE FROM "MasterLessonStudents" WHERE "ma',
      'INSERT INTO "MasterLessonGroups" ("schoolId"',
      'INSERT INTO "MasterLessonStudents" ("schoolI',
      'SELECT "calendarLessonId", "masterLessonId" ',
      'SELECT count(*)::int FROM (SELECT 1 FROM "Ca',
      'SET LOCAL enable_nestloop = off',
      'UPDATE "CalendarLessons" c SET "masterLesson',
      'DELETE FROM "PublicationPendingRemovals" WHE',
      'SET LOCAL enable_nestloop = on',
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

  it('analyses the parents from 200 rows looked up or checked, before the plans are thrown away and anything is taken; below that the lock of the analysis is not taken (g626 L-2)', async () => {
    const around = async (given: { own?: number; rows?: number; published?: readonly PublishedMaster[] }) => {
      tx.$executeRaw.mockClear();
      tx.$queryRaw.mockClear();
      own = given.own ?? 0;
      recorded = Array.from({ length: given.rows ?? 0 }, (_, index) => ({ calendarLessonId: uuid(5_000_000 + index), masterLessonId: uuid(1) }));
      await run(given.published ?? [master(1)]);
      return (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query]) => textOf(query));
    };
    const withGroups = (groups: number, pupils: number) => [
      master(1, { extraGroups: Array.from({ length: groups }, (_, index) => ({ studentGroupId: uuid(9_000_000 + index) })), participants: Array.from({ length: pupils }, (_, index) => ({ studentId: uuid(9_100_000 + index) })) }),
    ];
    // Nothing to take away, a snapshot that holds nothing, 199 recorded rows, four lessons of the draft's own (4 x 43 = 172): the plans alone.
    for (const given of [{}, { published: [] }, { rows: 199 }, { own: 4 }, { rows: 99, published: withGroups(50, 50) }]) {
      const texts = await around(given);
      expect(texts.some((text) => /analyze_lesson/.test(text))).toBe(false);
      expect(texts[0]).toBe('DISCARD PLANS');
      expect(texts[1]).toBe('SET LOCAL enable_bitmapscan = off');
      expect(texts[2]).toMatch(/^DELETE FROM "MasterLessons"/);
    }
    // Five lessons of the draft's own (215), 200 recorded rows, 200 extra groups and named pupils to write again, and the three together.
    for (const given of [{ own: 5 }, { rows: 200 }, { published: withGroups(100, 100) }, { own: 2, rows: 60, published: withGroups(30, 24) }]) {
      const texts = await around(given);
      expect(texts.slice(0, 3)).toEqual(['SELECT app.analyze_lesson_parents()', 'DISCARD PLANS', 'SET LOCAL enable_bitmapscan = off']);
    }
    // Once for the 1 200 rows, right before the first slice of the relink and not before each.
    const texts = await around({ rows: 1_200 });
    const thrown = texts.flatMap((text, index) => (text === 'DISCARD PLANS' ? [index] : []));
    // right before the setting that goes before the first slice: nothing of the calendar is written in between, so the first call of the statement triggers is the first slice itself
    expect(thrown).toEqual([1, texts.findIndex((text) => /^UPDATE "CalendarLessons"/.test(text)) - 2]);
    expect(texts[thrown[1]! + 1]).toBe('SET LOCAL enable_nestloop = off');
    expect((await around({ rows: 200 })).filter((text) => text === 'DISCARD PLANS')).toHaveLength(2);
    expect((await around({ rows: 199 })).filter((text) => text === 'DISCARD PLANS')).toHaveLength(1);
  });

  it("counts the draft's own lessons and what is recorded for the lessons that come back, both for the year and up to 200, and asks whether a lesson on the tray has a note, in one statement before anything else", async () => {
    await run([master(2), master(1)]);
    const [query] = (tx.$queryRaw.mock.calls as Array<[Raw]>)[0]!;
    expect(textOf(query)).toBe(
      'SELECT (SELECT count(*)::int FROM (SELECT 1 FROM "MasterLessons" WHERE "academicYearId" = ?::uuid AND NOT ("id" = ANY(?::uuid[])) LIMIT ?) a) AS own, ' +
        '(SELECT count(*)::int FROM (SELECT 1 FROM "PublicationPendingRemovals" WHERE "academicYearId" = ?::uuid AND "masterLessonId" = ANY(?::uuid[]) LIMIT ?) b) AS pending, ' +
        'EXISTS (SELECT 1 FROM "MasterLessons" WHERE "academicYearId" = ?::uuid AND "trayRows" IS NOT NULL) AS noted',
    );
    expect(query.values).toEqual([YEAR, [uuid(2), uuid(1)], 200, YEAR, [uuid(2), uuid(1)], 200, YEAR]);
    // No note: nothing is said to the lessons on the tray.
    expect((tx.$executeRaw.mock.calls as Array<[Raw]>).some(([statement]) => /"trayRows" = NULL/.test(textOf(statement)))).toBe(false);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(tx.$executeRaw.mock.invocationCallOrder[0]!);
  });

  it('ends the notes of the lessons on the tray with the draft, after the lessons are back, and only when there is one', async () => {
    noted = true;
    await run([master(1)]);
    const statements = (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([statement]) => statement);
    const at = statements.findIndex((statement) => /"trayRows" = NULL/.test(textOf(statement)));
    expect(statements[at]!.values).toEqual([YEAR]);
    expect(at).toBeGreaterThan(statements.findIndex((statement) => /INSERT INTO "MasterLessons"/.test(textOf(statement))));
  });

  it('cuts the relink in slices of 2 000 rows, each slice its own UPDATE and its own delete of the records, every row once and the rows held first all together', async () => {
    recorded = Array.from({ length: 4_500 }, (_, index) => ({ calendarLessonId: uuid(5_000_000 + index), masterLessonId: uuid(1) }));
    await run([master(1)]);
    const updates = (tx.$executeRaw.mock.calls as Array<[Raw]>).filter(([query]) => /^UPDATE "CalendarLessons"/.test(textOf(query)));
    expect(updates.map(([query]) => (query.values.find(Array.isArray) as unknown[]).length)).toEqual([2_000, 2_000, 500]);
    const deletes = (tx.$executeRaw.mock.calls as Array<[Raw]>).filter(([query]) => /^DELETE FROM "PublicationPendingRemovals"/.test(textOf(query)));
    expect(deletes.map(([query]) => (query.values[0] as unknown[]).length)).toEqual([2_000, 2_000, 500]);
    const locks = (tx.$queryRaw.mock.calls as Array<[Raw]>).filter(([query]) => /FOR NO KEY UPDATE/.test(textOf(query)));
    expect(locks).toHaveLength(1);
    expect((locks[0]![0].values[0] as unknown[]).length).toBe(4_500);
  });

  it('relinks every recorded row to its lesson in one statement, and deletes exactly those records', async () => {
    recorded = [1, 2, 3].map((n) => ({ calendarLessonId: uuid(5_000_000 + n), masterLessonId: uuid(n % 2 === 0 ? 2 : 1) }));
    await run([master(1), master(2)]);
    const update = (tx.$executeRaw.mock.calls as Array<[Raw]>).find(([query]) => /^UPDATE "CalendarLessons"/.test(textOf(query)))![0];
    const arrays = update.values.filter(Array.isArray) as unknown[][];
    expect(arrays).toEqual([[uuid(5_000_001), uuid(5_000_002), uuid(5_000_003)], [uuid(1), uuid(2), uuid(1)], [uuid(5_000_001), uuid(5_000_002), uuid(5_000_003)]]);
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

  it("takes away the draft's own lessons with bitmap scans off, and puts them on again right after: the planner of a school's first year takes the school's rows for two hundred and reads them all for each lesson that goes (g578)", async () => {
    await run([master(1)]);
    const texts = (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query]) => textOf(query));
    const at = (pattern: RegExp) => texts.findIndex((text) => pattern.test(text));
    expect(at(/^SET LOCAL enable_bitmapscan = off$/)).toBe(at(/^DELETE FROM "MasterLessons"/) - 1);
    expect(at(/^SET LOCAL enable_bitmapscan = on$/)).toBe(at(/^DELETE FROM "MasterLessons"/) + 1);
    // the lessons and what hangs on them are written with the setting as it was left (on): the registers' cascades are not planned with it off (g580, M-6)
    expect(texts.filter((text) => /enable_bitmapscan = off/.test(text))).toHaveLength(1);
  });

  it('relinks the rows with nested loops off, once for every slice and not for each, and reads the rows by their key beside the join (g578: 3.4 s for a slice of 500 at 60 classes without)', async () => {
    recorded = Array.from({ length: 4_500 }, (_, index) => ({ calendarLessonId: uuid(5_000_000 + index), masterLessonId: uuid(1) }));
    await run([master(1)]);
    const texts = (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query]) => textOf(query));
    const off = texts.flatMap((text, index) => (text === 'SET LOCAL enable_nestloop = off' ? [index] : []));
    const on = texts.flatMap((text, index) => (text === 'SET LOCAL enable_nestloop = on' ? [index] : []));
    const updates = texts.flatMap((text, index) => (/^UPDATE "CalendarLessons"/.test(text) ? [index] : []));
    expect(updates).toHaveLength(3);
    expect(off).toHaveLength(1);
    expect(on).toHaveLength(1);
    expect(off[0]!).toBeLessThan(updates[0]!);
    expect(on[0]!).toBeGreaterThan(texts.map((text, index) => (/^DELETE FROM "PublicationPendingRemovals"/.test(text) ? index : -1)).reduce((a, b) => Math.max(a, b), -1));
    for (const index of updates) expect(texts[index]).toContain('WHERE c."id" = ANY(?::uuid[]) AND c."id" = v."calendarLessonId"');
  });

  it('sets nothing for nested loops when nothing is recorded', async () => {
    await run([master(1)]);
    const texts = (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query]) => textOf(query));
    expect(texts.some((text) => /enable_nestloop/.test(text))).toBe(false);
  });
});
