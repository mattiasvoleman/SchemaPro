/**
 * PUB_PARKED_CLASHES: the lines made of the pairs of rows that meet. The statement that reads and groups the pairs, the reads of who shares pupils and the whole way through a publication are
 * scripts/test/probe-parkerad-krock.ts's, against a database.
 */
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { parkedClashFinding, parkedRowsMet, parkedRowsWarnings, type MeetingLine, type MeetingRow, type ParkedClashRange } from './parked-clashes';
import { clashPeopleOf } from './publication-gates.reader';

jest.mock('./publication-gates.reader', () => ({
  ...jest.requireActual('./publication-gates.reader'),
  clashPeopleOf: jest.fn(async () => ({ studentGroupOf: [], memberships: [], halves: [] })),
}));

const USER = { schoolId: 'school' } as AuthenticatedUser;
const RANGE: ParkedClashRange = { schoolId: 'school', academicYearId: 'year', from: '2096-08-13', to: '2097-06-11', now: new Date('2096-08-01T00:00:00.000Z') };
const MONDAY = '2096-08-13';
const NEXT_MONDAY = '2096-08-20';
const TUESDAY = '2096-08-14';

function row(lesson: string, over: Partial<MeetingRow> = {}): MeetingRow {
  return {
    lesson,
    parked: false,
    moved: false,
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
const parked = (over: Partial<MeetingRow> = {}): MeetingRow => row('idrott', { parked: true, subjectName: 'Idrott', ...over });
const ma = (over: Partial<MeetingRow> = {}): MeetingRow => row('ma', { subjectName: 'Ma', ...over });
const seventh = (letter: 'b' | 'c'): Partial<MeetingRow> => ({ studentGroupId: `7${letter}`, groupName: `7${letter.toUpperCase()}` });

/** A pair as the statement gathers it, with what its rows are: rows alike share a key, and `company` is the rows in the parked row's room where two or more stand beside it. */
interface Pair {
  parked: MeetingRow;
  other: MeetingRow;
  dates: string[];
  company: MeetingRow[];
}
const pair = (p: MeetingRow, o: MeetingRow, dates: string[] = [MONDAY], company: MeetingRow[] = []): Pair => ({ parked: p, other: o, dates, company });

/** The statement's answer for these pairs: each unlike row once, and each pair by the keys. */
function answerOf(pairs: Pair[]): MeetingLine[] {
  const key = (of: MeetingRow) => JSON.stringify(of);
  const nothing = { key: null, body: null, ownKey: null, otherKey: null, roomKeys: null, weekday: null, dates: null };
  const rows = new Map(pairs.flatMap((one) => [one.parked, one.other, ...one.company]).map((of) => [key(of), of] as const));
  return [
    ...pairs.map((one) => ({
      ...nothing,
      ownKey: key(one.parked),
      otherKey: key(one.other),
      roomKeys: one.company.map(key),
      weekday: new Date(`${one.dates[0]!}T00:00:00.000Z`).getUTCDay() || 7,
      dates: one.dates.join(' '),
    })),
    ...[...rows].map(([of, body]) => ({ ...nothing, key: of, body })),
  ];
}

const find = (pairs: Pair[]) => parkedClashFinding({ $queryRaw: jest.fn(async () => answerOf(pairs)) } as unknown as PrismaClient, USER, RANGE);
/** 'Elever mån 2 2096-08-13': the way, the weekday, the number of days and the first of them. */
const lines = async (pairs: Pair[]) =>
  (await find(pairs)).entries!.map((entry) => entry.label.replace(/^(\S+).*, (\S+)(?: \d\d:\d\d–\d\d:\d\d)?, (\d+) dag(?:ar)? fr\.o\.m\. (.*)$/, '$1 $2 $3 $4'));
/** Classes of one pupil each, and a hall that holds `seats`. */
const inHall = (seats: number) =>
  jest.mocked(clashPeopleOf).mockResolvedValueOnce({ studentGroupOf: [['s7a', '7a'], ['s7b', '7b'], ['s7c', '7c']], memberships: [], halves: [], sharedRooms: [{ roomId: 'hall', seats }] });

describe('parkedClashFinding', () => {
  beforeEach(() => jest.mocked(clashPeopleOf).mockClear());

  it('says nothing, and reads nobody, where no pair came back, whatever rows the answer names', async () => {
    await expect(find([])).resolves.toEqual({ code: 'PUB_PARKED_CLASHES', count: 0 });
    const alone = { $queryRaw: jest.fn(async () => [{ key: 'k', body: parked(), ownKey: null, otherKey: null, roomKeys: null, weekday: null, dates: null }]) };
    await expect(parkedClashFinding(alone as unknown as PrismaClient, USER, RANGE)).resolves.toEqual({ code: 'PUB_PARKED_CLASHES', count: 0 });
    expect(clashPeopleOf).not.toHaveBeenCalled();
  });

  it('counts the weeks of one pair on one line, with the number of days and the first of them', async () => {
    await expect(find([pair(parked(), ma(), [MONDAY, NEXT_MONDAY])])).resolves.toEqual({
      code: 'PUB_PARKED_CLASHES',
      count: 1,
      entries: [{ label: 'Elever dubbelbokade: Ma · 7A och den parkerade Idrott · 7A, mån 08:00–09:00, 2 dagar fr.o.m. 2096-08-13', masterLessonId: 'idrott', groupId: '7a' }],
    });
  });

  it('gathers the weeks that differ on the same line, a day counted once and the earliest named', async () => {
    const substitute = ma({ teacherIds: ['vikarie'] });
    await expect(lines([pair(parked(), substitute, [NEXT_MONDAY]), pair(parked(), ma(), [MONDAY, NEXT_MONDAY])])).resolves.toEqual(['Elever mån 2 2096-08-13']);
  });

  it('says one day as one day', async () => {
    const found = await find([pair(parked(), ma())]);
    expect(found.entries![0]!.label).toMatch(/, 1 dag fr\.o\.m\. 2096-08-13$/);
  });

  it('gives both clocks where the two only overlap', async () => {
    const found = await find([pair(parked(), ma({ startTime: '08:30', endTime: '09:30' }))]);
    expect(found.entries![0]!.label).toBe('Elever dubbelbokade: Ma · 7A 08:30–09:30 och den parkerade Idrott · 7A 08:00–09:00, mån, 1 dag fr.o.m. 2096-08-13');
  });

  it('keeps one line for each weekday and for each clock', async () => {
    await expect(lines([pair(parked(), ma()), pair(parked(), ma(), [TUESDAY])])).resolves.toEqual(['Elever mån 1 2096-08-13', 'Elever tis 1 2096-08-14']);
    await expect(find([pair(parked(), ma()), pair(parked(), ma({ startTime: '08:30', endTime: '09:30' }), [NEXT_MONDAY])])).resolves.toMatchObject({ count: 2 });
  });

  it('names the teacher and the room each on a line, of two classes that share nothing else', async () => {
    const found = await find([pair(parked({ teacherIds: ['t1'], roomId: 'hall' }), ma({ teacherIds: ['t1'], roomId: 'hall', ...seventh('b') }))]);
    expect(found.entries!.map((entry) => entry.label.split(':')[0])).toEqual(['Lärare dubbelbokad', 'Sal dubbelbokad']);
  });

  it('is silent of a row that meets it in time and in nothing else', async () => {
    const found = await find([pair(parked({ teacherIds: ['t1'], roomId: 'hall' }), ma({ teacherIds: ['t2'], roomId: 'sal', ...seventh('b') }))]);
    expect(found).toEqual({ code: 'PUB_PARKED_CLASHES', count: 0, entries: [] });
  });

  it('sees the second teacher and the extra class of a row, and names the shared lesson with both classes', async () => {
    const found = await find([pair(parked({ teacherIds: ['t1', 't2'], ...seventh('b') }), ma({ teacherIds: ['t3', 't2'], extraGroupIds: ['7b'], extraGroupNames: ['7B'] }))]);
    expect(found.entries!.map((entry) => entry.label.split(',')[0])).toEqual(['Elever dubbelbokade: Ma · 7A + 7B och den parkerade Idrott · 7B', 'Lärare dubbelbokad: Ma · 7A + 7B och den parkerade Idrott · 7B']);
    expect(found.entries!.every((entry) => entry.groupId === '7b')).toBe(true);
  });

  it('sees a teacher who is the third of a row, on either side', async () => {
    await expect(lines([pair(parked({ teacherIds: ['t9'] }), ma({ ...seventh('b'), teacherIds: ['t1', 't2', 't9'] }))])).resolves.toEqual(['Lärare mån 1 2096-08-13']);
    await expect(lines([pair(parked({ teacherIds: ['t1', 't2', 't9'] }), ma({ ...seventh('b'), teacherIds: ['t9'] }))])).resolves.toEqual(['Lärare mån 1 2096-08-13']);
  });

  it('sees a named pupil of a row', async () => {
    jest.mocked(clashPeopleOf).mockResolvedValueOnce({ studentGroupOf: [['s1', '7b']], memberships: [], halves: [] });
    await expect(lines([pair(parked({ studentIds: ['s1'] }), ma(seventh('b')))])).resolves.toEqual(['Elever mån 1 2096-08-13']);
  });

  it('counts two parked lessons that meet once, from whichever of the two it was read', async () => {
    const slojd = row('slojd', { parked: true, subjectName: 'Slöjd' });
    const found = await find([pair(parked(), slojd), pair(slojd, parked())]);
    expect(found.count).toBe(1);
    expect(found.entries![0]!.label).toMatch(/^Elever dubbelbokade: den parkerade (Slöjd · 7A och den parkerade Idrott|Idrott · 7A och den parkerade Slöjd) · 7A, mån 08:00–09:00, 1 dag /);
  });

  it('counts the seats of a shared room over all who stand in it, on the days they do', async () => {
    const hall = { roomId: 'hall' };
    const [p, m, sv] = [parked(hall), ma({ ...hall, ...seventh('b') }), row('sv', { subjectName: 'Sv', ...hall, ...seventh('c') })];
    // Three classes of one pupil in two seats: each of the two beside the parked one is crowded.
    inHall(2);
    await expect(lines([pair(p, m, [MONDAY], [m, sv]), pair(p, sv, [MONDAY], [m, sv])])).resolves.toEqual(['Sal mån 1 2096-08-13', 'Sal mån 1 2096-08-13']);
    // Two of them fit.
    inHall(2);
    await expect(lines([pair(p, m)])).resolves.toEqual([]);
  });

  it('does not add the company of one day to that of another', async () => {
    const hall = { roomId: 'hall' };
    inHall(2);
    await expect(lines([pair(parked(hall), ma({ ...hall, ...seventh('b') }), [MONDAY]), pair(parked(hall), row('sv', { ...hall, ...seventh('c') }), [NEXT_MONDAY])])).resolves.toEqual([]);
  });

  it('takes a substitute for a teacher of the row, as the check of the moved passes does', async () => {
    const query = jest.fn(async (_query: { sql: string }) => [] as MeetingLine[]);
    await parkedClashFinding({ $queryRaw: query } as unknown as PrismaClient, USER, RANGE);
    expect(query.mock.calls[0]![0].sql).not.toContain('SUBSTITUTE');
  });

  it('asks who shares pupils once, over the rows that are alike once', async () => {
    await find([pair(parked(), ma()), pair(parked(), ma({ ...seventh('b') }), [NEXT_MONDAY])]);
    expect(clashPeopleOf).toHaveBeenCalledTimes(1);
    expect(jest.mocked(clashPeopleOf).mock.calls[0]![3].map((lesson) => lesson.studentGroupId)).toEqual(['7a', '7a', '7b']);
  });
});

describe('parkedRowsMet', () => {
  const YEAR = '00000000-0000-4000-8000-0000000000aa';
  const MOVED = '00000000-0000-4000-8000-000000000001';
  const moved = (over: Partial<MeetingRow> = {}): MeetingRow => ma({ lesson: MOVED, ...over });
  const reading = (answer: MeetingLine[]) => {
    const query = jest.fn(async (_query: { values: unknown[] }) => answer);
    return { query, tx: { $queryRaw: query } as unknown as PrismaClient };
  };
  const asked = { academicYearId: YEAR, movedLessonIds: [MOVED] };
  const met = (pairs: Pair[]) => parkedRowsMet(reading(answerOf(pairs)).tx, USER, asked);

  beforeEach(() => jest.mocked(clashPeopleOf).mockClear());

  it('asks the statement about the moved lessons only, and reads nobody where no pair came back', async () => {
    const { query, tx } = reading([]);
    await expect(parkedRowsMet(tx, USER, asked)).resolves.toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]![0].values).toContainEqual([MOVED]);
    expect(clashPeopleOf).not.toHaveBeenCalled();
  });

  it('is one warning for a parked lesson and a way of clashing, over every week it meets the moved lesson, and says which lesson stands there', async () => {
    await expect(met([pair(parked(), moved(), [MONDAY, NEXT_MONDAY])])).resolves.toEqual([
      { movedLessonId: MOVED, warning: { code: 'PARKED_ROWS_MET', params: { kind: 'GROUP', lesson: 'Idrott · 7A', count: 2, date: MONDAY, explain: 'yes' } } },
    ]);
  });

  it('adds the days of the same parked lesson met at two times, and keeps the ways of clashing apart', async () => {
    const stood = parked({ roomId: 'hall', teacherIds: ['t1'] });
    const found = await met([pair(stood, moved({ roomId: 'hall' }), [MONDAY]), pair(stood, moved({ startTime: '08:30', endTime: '09:30' }), [NEXT_MONDAY])]);
    expect(found.map(({ warning }) => [warning.params.kind, warning.params.count])).toEqual([
      ['GROUP', 2],
      ['ROOM', 1],
    ]);
  });

  it('counts a shared room’s seats over everybody there, the lessons that were not moved included', async () => {
    const stood = parked({ roomId: 'hall' });
    const came = moved({ roomId: 'hall', ...seventh('b') });
    const there = row('bild', { roomId: 'hall', ...seventh('c') });
    inHall(2);
    const found = await met([pair(stood, came, [MONDAY], [came, there])]);
    expect(found.map(({ warning }) => warning.params.kind)).toEqual(['ROOM']);
  });

  it('explains on the first warning about a parked lesson and on no other, one explanation for each parked lesson', async () => {
    const wood = row('slojd', { parked: true, subjectName: 'Slöjd' });
    const stood = parked({ roomId: 'hall', teacherIds: ['t1'] });
    const found = await met([pair(stood, moved({ roomId: 'hall', teacherIds: ['t1'] })), pair(wood, moved())]);
    expect(found.map(({ warning }) => [warning.params.lesson, warning.params.kind, warning.params.explain])).toEqual([
      ['Idrott · 7A', 'GROUP', 'yes'],
      ['Idrott · 7A', 'ROOM', 'no'],
      ['Idrott · 7A', 'TEACHER', 'no'],
      ['Slöjd · 7A', 'GROUP', 'yes'],
    ]);
  });

  it('gives each row of the answer its own warning with its own days, the first row explaining, and one warning over all the days to a caller with no rows', async () => {
    const OTHER = '00000000-0000-4000-8000-000000000002';
    const stood = parked();
    const answer = answerOf([pair(stood, moved(), [MONDAY]), pair(stood, ma({ lesson: OTHER }), [NEXT_MONDAY])]);
    const inRows = await parkedRowsMet(reading(answer).tx, USER, { academicYearId: YEAR, movedLessonIds: [MOVED, OTHER], rowOf: (id) => (id === OTHER ? 0 : 1) });
    expect(inRows.map(({ movedLessonId, warning }) => [movedLessonId, warning.params.count, warning.params.date, warning.params.explain])).toEqual([
      [OTHER, 1, NEXT_MONDAY, 'yes'],
      [MOVED, 1, MONDAY, 'no'],
    ]);
    const together = await parkedRowsMet(reading(answer).tx, USER, { academicYearId: YEAR, movedLessonIds: [MOVED, OTHER] });
    expect(together.map(({ warning }) => [warning.params.count, warning.params.date, warning.params.explain])).toEqual([[2, MONDAY, 'yes']]);
  });

  it('explains once for each of two parked lessons of the same subject and class, their warnings kept together over the rows', async () => {
    const OTHER = '00000000-0000-4000-8000-000000000002';
    const [monday, thursday] = [parked(), row('idrott2', { parked: true, subjectName: 'Idrott' })];
    const beside = ma({ lesson: OTHER });
    const answer = answerOf([pair(monday, moved()), pair(thursday, moved()), pair(monday, beside), pair(thursday, beside)]);
    const found = await parkedRowsMet(reading(answer).tx, USER, { academicYearId: YEAR, movedLessonIds: [MOVED, OTHER], rowOf: (id) => (id === OTHER ? 1 : 0) });
    expect(found.map(({ movedLessonId, warning }) => [movedLessonId, warning.params.explain])).toEqual([
      [MOVED, 'yes'],
      [OTHER, 'no'],
      [MOVED, 'yes'],
      [OTHER, 'no'],
    ]);
  });

  it('names two parked lessons in the order of their names, and hands the warnings alone to the answer of one move', async () => {
    const wood = row('slojd', { parked: true, subjectName: 'Slöjd' });
    const { tx } = reading(answerOf([pair(wood, moved()), pair(parked(), moved())]));
    const warnings = await parkedRowsWarnings(tx, USER, asked);
    expect(warnings.map((warning) => [warning.code, warning.params.lesson])).toEqual([
      ['PARKED_ROWS_MET', 'Idrott · 7A'],
      ['PARKED_ROWS_MET', 'Slöjd · 7A'],
    ]);
  });
});
