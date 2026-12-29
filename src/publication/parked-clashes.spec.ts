/**
 * PUB_PARKED_CLASHES: the lines made of the rows that meet a parked lesson's. The statement that reads the rows, the reads of who shares pupils and the whole way through a publication are
 * scripts/test/probe-parkerad-krock.ts's, against a database.
 */
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { parkedClashFinding, parkedRowsMet, parkedRowsWarnings, type MeetingRow, type ParkedClashRange } from './parked-clashes';
import { clashPeopleOf } from './publication-gates.reader';

jest.mock('./publication-gates.reader', () => ({
  ...jest.requireActual('./publication-gates.reader'),
  clashPeopleOf: jest.fn(async () => ({ studentGroupOf: [], memberships: [], halves: [] })),
}));

const RANGE: ParkedClashRange = { academicYearId: 'year', from: '2096-08-13', to: '2097-06-11', now: new Date('2096-08-01T00:00:00.000Z') };
const MONDAY = '2096-08-13';
const NEXT_MONDAY = '2096-08-20';

/** A row of `lesson` on `date`, as it meets the parked row of the same date; the parked lesson's own row is `parkedRow`. */
function row(date: string, lesson: string, over: Partial<MeetingRow> = {}): MeetingRow {
  return {
    parkedRowId: `idrott@${date}`,
    id: `${lesson}@${date}`,
    date,
    masterId: lesson,
    parked: false,
    startTime: '08:00',
    endTime: '09:00',
    subjectId: lesson,
    subjectName: lesson,
    roomId: null,
    studentGroupId: '7a',
    groupName: '7A',
    extraGroupIds: [],
    extraGroupNames: [],
    teacherIds: [],
    studentIds: [],
    ...over,
  };
}
const parked = (date: string, over: Partial<MeetingRow> = {}): MeetingRow => row(date, 'idrott', { parked: true, subjectName: 'Idrott', ...over });
const ma = (date: string, over: Partial<MeetingRow> = {}): MeetingRow => row(date, 'ma', { subjectName: 'Ma', ...over });

const find = (rows: MeetingRow[]) => parkedClashFinding({ $queryRaw: jest.fn(async () => rows) } as unknown as PrismaClient, {} as AuthenticatedUser, RANGE);

describe('parkedClashFinding', () => {
  beforeEach(() => jest.mocked(clashPeopleOf).mockClear());

  it('says nothing, and reads nobody, where no row or only the parked row itself came back', async () => {
    await expect(find([])).resolves.toEqual({ code: 'PUB_PARKED_CLASHES', count: 0, entries: [] });
    await expect(find([parked(MONDAY)])).resolves.toEqual({ code: 'PUB_PARKED_CLASHES', count: 0, entries: [] });
    expect(clashPeopleOf).not.toHaveBeenCalled();
  });

  it('counts the weeks of one pair on one line, with the number of days and the first of them, whatever order the rows came in', async () => {
    const found = await find([ma(NEXT_MONDAY), parked(NEXT_MONDAY), parked(MONDAY), ma(MONDAY)]);
    expect(found).toEqual({
      code: 'PUB_PARKED_CLASHES',
      count: 1,
      entries: [{ label: 'Elever dubbelbokade: Ma · 7A och den parkerade Idrott · 7A, mån 08:00–09:00, 2 dagar fr.o.m. 2096-08-13', masterLessonId: 'idrott', groupId: '7a' }],
    });
  });

  it('says one day as one day', async () => {
    const found = await find([parked(MONDAY), ma(MONDAY)]);
    expect(found.entries![0]!.label).toMatch(/, 1 dag fr\.o\.m\. 2096-08-13$/);
  });

  it('gives both clocks where the two only overlap', async () => {
    const found = await find([parked(MONDAY), ma(MONDAY, { startTime: '08:30', endTime: '09:30' })]);
    expect(found.entries![0]!.label).toBe('Elever dubbelbokade: Ma · 7A 08:30–09:30 och den parkerade Idrott · 7A 08:00–09:00, mån, 1 dag fr.o.m. 2096-08-13');
  });

  it('names the teacher and the room each on a line, of two classes that share nothing else', async () => {
    const found = await find([
      parked(MONDAY, { teacherIds: ['t1'], roomId: 'hall' }),
      ma(MONDAY, { teacherIds: ['t1'], roomId: 'hall', studentGroupId: '7b', groupName: '7B' }),
    ]);
    expect(found.entries!.map((entry) => entry.label.split(':')[0])).toEqual(['Lärare dubbelbokad', 'Sal dubbelbokad']);
  });

  it('is silent of a row that meets it in time and in nothing else', async () => {
    const found = await find([parked(MONDAY, { teacherIds: ['t1'], roomId: 'hall' }), ma(MONDAY, { teacherIds: ['t2'], roomId: 'sal', studentGroupId: '7b', groupName: '7B' })]);
    expect(found).toEqual({ code: 'PUB_PARKED_CLASHES', count: 0, entries: [] });
  });

  it('sees the second teacher and the extra class of a row, and names the shared lesson with both classes', async () => {
    const found = await find([
      parked(MONDAY, { teacherIds: ['t1', 't2'], studentGroupId: '7b', groupName: '7B' }),
      ma(MONDAY, { teacherIds: ['t3', 't2'], extraGroupIds: ['7b'], extraGroupNames: ['7B'] }),
    ]);
    expect(found.entries!.map((entry) => entry.label.split(',')[0])).toEqual(['Elever dubbelbokade: Ma · 7A + 7B och den parkerade Idrott · 7B', 'Lärare dubbelbokad: Ma · 7A + 7B och den parkerade Idrott · 7B']);
    expect(found.entries!.every((entry) => entry.groupId === '7b')).toBe(true);
  });

  it('counts two parked lessons that meet once, from whichever of the two it was read', async () => {
    const slojd = (parkedRowId: string) => row(MONDAY, 'slojd', { parkedRowId, parked: true, subjectName: 'Slöjd' });
    const found = await find([parked(MONDAY), slojd(`idrott@${MONDAY}`), slojd(`slojd@${MONDAY}`), parked(MONDAY, { parkedRowId: `slojd@${MONDAY}` })]);
    expect(found.count).toBe(1);
    expect(found.entries![0]!.label).toMatch(/^Elever dubbelbokade: den parkerade (Slöjd · 7A och den parkerade Idrott|Idrott · 7A och den parkerade Slöjd) · 7A, mån 08:00–09:00, 1 dag /);
  });

  it('keeps apart the weeks that differ, and adds their days where the pair is the same', async () => {
    // The second Monday a third lesson meets it too: that week pairs as a cluster of its own, and the line of Ma takes both days.
    const found = await find([parked(MONDAY), ma(MONDAY), parked(NEXT_MONDAY), ma(NEXT_MONDAY), row(NEXT_MONDAY, 'sv', { subjectName: 'Sv' })]);
    expect(found.entries!.map((entry) => entry.label.replace(/^.*: (\S+) .*, (\d+) dag(ar)? fr\.o\.m\. (.*)$/, '$1 $2 $4'))).toEqual(['Ma 2 2096-08-13', 'Sv 1 2096-08-20']);
  });

  it('asks who shares pupils once, over the rows that met', async () => {
    await find([parked(MONDAY), ma(MONDAY), parked(NEXT_MONDAY), ma(NEXT_MONDAY)]);
    expect(clashPeopleOf).toHaveBeenCalledTimes(1);
    expect(jest.mocked(clashPeopleOf).mock.calls[0]![3].map((lesson) => lesson.studentGroupId)).toEqual(['7a', '7a']);
  });
});

describe('parkedRowsMet', () => {
  const YEAR = '00000000-0000-4000-8000-0000000000aa';
  const MOVED = '00000000-0000-4000-8000-000000000001';
  const moved = (date: string, over: Partial<MeetingRow> = {}): MeetingRow => ma(date, { masterId: MOVED, ...over });
  const reading = (rows: MeetingRow[]) => {
    const query = jest.fn(async (_query: { values: unknown[] }) => rows);
    return { query, tx: { $queryRaw: query } as unknown as PrismaClient };
  };
  const met = (rows: MeetingRow[]) => parkedRowsMet(reading(rows).tx, {} as AuthenticatedUser, { academicYearId: YEAR, movedLessonIds: [MOVED] });

  beforeEach(() => jest.mocked(clashPeopleOf).mockClear());

  it('asks only for the moved lessons’ rows beside the parked ones, and reads nobody where none came back', async () => {
    const { query, tx } = reading([parked(MONDAY)]);
    await expect(parkedRowsMet(tx, {} as AuthenticatedUser, { academicYearId: YEAR, movedLessonIds: [MOVED] })).resolves.toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]![0].values).toContainEqual([MOVED]);
    expect(clashPeopleOf).not.toHaveBeenCalled();
  });

  it('is one warning for a parked lesson and a way of clashing, over every week it meets the moved lesson, and says which lesson stands there', async () => {
    await expect(met([moved(NEXT_MONDAY), parked(NEXT_MONDAY), parked(MONDAY), moved(MONDAY)])).resolves.toEqual([
      { movedLessonId: MOVED, warning: { code: 'PARKED_ROWS_MET', params: { kind: 'GROUP', lesson: 'Idrott · 7A', count: 2, date: MONDAY } } },
    ]);
  });

  it('adds the days of the same parked lesson met at two times, and keeps the ways of clashing apart', async () => {
    const hall = { roomId: 'hall', teacherIds: ['t1'] };
    const found = await met([
      parked(MONDAY, hall),
      moved(MONDAY, { roomId: 'hall' }),
      parked(NEXT_MONDAY, hall),
      moved(NEXT_MONDAY, { startTime: '08:30', endTime: '09:30' }),
    ]);
    expect(found.map(({ warning }) => [warning.params.kind, warning.params.count])).toEqual([
      ['GROUP', 2],
      ['ROOM', 1],
    ]);
  });

  it('names two parked lessons in the order of their names, and hands the warnings alone to the answer of one move', async () => {
    const wood = (date: string) => row(date, 'slojd', { parked: true, subjectName: 'Slöjd', parkedRowId: `slojd@${date}`, studentGroupId: '7a' });
    const rows = [wood(MONDAY), moved(MONDAY, { parkedRowId: `slojd@${MONDAY}` }), parked(MONDAY), moved(MONDAY)];
    const warnings = await parkedRowsWarnings(reading(rows).tx, {} as AuthenticatedUser, { academicYearId: YEAR, movedLessonIds: [MOVED] });
    expect(warnings.map((warning) => [warning.code, warning.params.lesson])).toEqual([
      ['PARKED_ROWS_MET', 'Idrott · 7A'],
      ['PARKED_ROWS_MET', 'Slöjd · 7A'],
    ]);
  });
});
