import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { createdLessons, insertedColumns, lunchesWritten, rastsWritten, statementsLike, textOf } from '../../test/utils/set-writes';
import { WRITE_CHUNK, writeLessons, writeLunches, writeRasts, type LessonInsert } from './materialise-writes';

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const GROUP = '77777777-7777-4777-8777-777777777777';
const SUBJECT = '66666666-6666-4666-8666-666666666666';
const TEACHER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const lesson = (n: number, extra: Partial<LessonInsert> = {}): LessonInsert => ({
  masterLessonId: uuid(n),
  subjectId: SUBJECT,
  studentGroupId: GROUP,
  roomId: null,
  date: '2026-08-10',
  startsAt: new Date('2026-08-10T09:00:00.000Z'),
  endsAt: new Date('2026-08-10T10:00:00.000Z'),
  status: 'SCHEDULED',
  note: null,
  cancelCause: null,
  teachers: [{ teacherId: TEACHER, role: 'LEAD' }],
  extraGroupIds: [],
  studentIds: [],
  ...extra,
});

/** The sizes of the statements of one table, in the order they were sent. */
const sizes = (tx: TxMock, table: string, column: string) => statementsLike(tx, new RegExp(`INSERT INTO "${table}"`)).map((query) => ((insertedColumns(query) as Record<string, unknown[]>)[column] ?? []).length);

describe('materialise-writes: the chunks of a set statement', () => {
  let tx: TxMock;
  beforeEach(() => {
    tx = createTxMock();
    tx.$executeRaw.mockResolvedValue(0);
  });

  it('is 10 000 rows a statement (a school of 60 000 rows is six statements a table, and the bound parameters are one array a column)', () => {
    expect(WRITE_CHUNK).toBe(10_000);
  });

  it('writes WRITE_CHUNK rows in one statement', async () => {
    await writeLessons(tx as never, SCHOOL, Array.from({ length: WRITE_CHUNK }, (_, n) => lesson(n)));
    expect(sizes(tx, 'CalendarLessons', 'id')).toEqual([WRITE_CHUNK]);
    expect(sizes(tx, 'CalendarLessonTeachers', 'teacherId')).toEqual([WRITE_CHUNK]);
  });

  it('writes WRITE_CHUNK + 1 rows in two statements of WRITE_CHUNK and one, every row once, the teachers of each row after it', async () => {
    const rows = Array.from({ length: WRITE_CHUNK + 1 }, (_, n) => lesson(n));
    await writeLessons(tx as never, SCHOOL, rows);

    expect(sizes(tx, 'CalendarLessons', 'id')).toEqual([WRITE_CHUNK, 1]);
    const written = createdLessons(tx);
    expect(written).toHaveLength(WRITE_CHUNK + 1);
    expect(new Set(written.map((row) => row.id)).size).toBe(WRITE_CHUNK + 1);
    expect(written.map((row) => row.masterLessonId)).toEqual(rows.map((row) => row.masterLessonId));
    // Every lesson has its teacher, in the statements that come after the lessons.
    expect(written.every((row) => row.teachers?.create.length === 1)).toBe(true);
    const order = statementsLike(tx, /INSERT INTO/).map((query) => /INSERT INTO "(\w+)"/.exec(textOf(query))![1]);
    expect(order.lastIndexOf('CalendarLessons')).toBeLessThan(order.indexOf('CalendarLessonTeachers'));
  });

  it('writes no statement for no rows, and one for one row', async () => {
    await writeLessons(tx as never, SCHOOL, []);
    await writeLunches(tx as never, SCHOOL, []);
    await writeRasts(tx as never, SCHOOL, []);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    await writeLessons(tx as never, SCHOOL, [lesson(1)]);
    expect(sizes(tx, 'CalendarLessons', 'id')).toEqual([1]);
  });

  it('gives every lesson an id of its own', async () => {
    await writeLessons(tx as never, SCHOOL, [lesson(1), lesson(2), lesson(3)]);
    expect(new Set(createdLessons(tx).map((row) => row.id)).size).toBe(3);
  });

  it('writes the extra classes and the named pupils of a lesson with the lesson, once each', async () => {
    const other = '88888888-8888-4888-8888-888888888888';
    const pupil = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    await writeLessons(tx as never, SCHOOL, [lesson(1, { extraGroupIds: [other], studentIds: [pupil] }), lesson(2, { extraGroupIds: [other, GROUP] })]);
    const [first, second] = createdLessons(tx);
    expect(first!.extraGroups).toEqual({ create: [{ studentGroupId: other }] });
    expect(first!.participants).toEqual({ create: [{ studentId: pupil }] });
    expect(second!.extraGroups).toEqual({ create: [{ studentGroupId: other }, { studentGroupId: GROUP }] });
    expect(second!.participants).toBeUndefined();
  });

  it('writes a meal once for a class and a day: the last of two wins, as two upserts one after the other', async () => {
    const meal = (from: string) => ({ studentGroupId: GROUP, date: '2026-08-10', startsAt: new Date(`2026-08-10T${from}:00.000Z`), endsAt: new Date('2026-08-10T12:30:00.000Z') });
    await writeLunches(tx as never, SCHOOL, [meal('11:00'), meal('12:00'), { ...meal('11:15'), date: '2026-08-11' }]);
    const written = lunchesWritten(tx);
    expect(written).toHaveLength(2);
    expect(written.find((row) => row.date.toISOString().startsWith('2026-08-10'))!.startsAt).toEqual(new Date('2026-08-10T12:00:00.000Z'));
    // The same day for another class is another meal.
    tx.$executeRaw.mockClear();
    await writeLunches(tx as never, SCHOOL, [meal('11:00'), { ...meal('11:00'), studentGroupId: '99999999-9999-4999-8999-999999999999' }]);
    expect(lunchesWritten(tx)).toHaveLength(2);
  });

  it('writes the rasts in chunks too, every one once', async () => {
    const rast = (n: number) => ({ studentGroupId: GROUP, name: `Rast ${n}`, date: '2026-08-10', startsAt: new Date(Date.UTC(2026, 7, 10, 9, 0, n % 60)), endsAt: new Date(Date.UTC(2026, 7, 10, 10, 0, 0)) });
    await writeRasts(tx as never, SCHOOL, Array.from({ length: WRITE_CHUNK + 1 }, (_, n) => rast(n)));
    expect(sizes(tx, 'CalendarRasts', 'name')).toEqual([WRITE_CHUNK, 1]);
    expect(rastsWritten(tx).map((row) => row.name)).toEqual(Array.from({ length: WRITE_CHUNK + 1 }, (_, n) => `Rast ${n}`));
  });
});

describe('materialise-writes: the plans of the keys (E9, L-1)', () => {
  let tx: TxMock;
  beforeEach(() => {
    tx = createTxMock();
    tx.$executeRaw.mockResolvedValue(0);
  });
  /** What was sent, in order, one short word each: a statement of the plans, or the table an INSERT writes. */
  const order = (): string[] =>
    (tx.$executeRaw.mock.calls as Array<[readonly string[] | { strings: readonly string[] }]>)
      .map(([query]) => (Array.isArray(query) ? (query as readonly string[]) : (query as { strings: readonly string[] }).strings).join('?').replace(/\s+/g, ' ').trim())
      .map((text) => (/^INSERT INTO "(\w+)"/.exec(text)?.[1] ?? text));

  it('throws the plans away before the lessons and again between the lessons and what hangs on them, with the parents analysed there, and bitmap scans off around each, at 200 rows or more', async () => {
    await writeLessons(tx as never, SCHOOL, Array.from({ length: 200 }, (_, n) => lesson(n)));
    expect(order()).toEqual([
      'DISCARD PLANS',
      'SET LOCAL enable_bitmapscan = off',
      'CalendarLessons',
      'SET LOCAL enable_bitmapscan = on',
      // The new lessons are what the checks of their children look for: the parents are analysed once they are written, and not before (g580 M-1).
      'SELECT app.analyze_lesson_parents()',
      'DISCARD PLANS',
      'SET LOCAL enable_bitmapscan = off',
      'CalendarLessonTeachers',
      'SET LOCAL enable_bitmapscan = on',
    ]);
  });

  it('sends nothing of the kind for fewer rows: a school of a handful of lessons is the state the plans were made for', async () => {
    await writeLessons(tx as never, SCHOOL, Array.from({ length: 199 }, (_, n) => lesson(n)));
    expect(order()).toEqual(['CalendarLessons', 'CalendarLessonTeachers']);
  });
});
