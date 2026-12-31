/**
 * PUB_MOVED_CLASHES: the lines made of the pairs a moved pass is in. The statement that reads and groups the pairs is PUB_PARKED_CLASHES' own (parked-clashes.ts) with the moved rows as the rows asked
 * about; the statement, the reads of who shares pupils and the whole way through a publication are
 * scripts/test/probe-flyttade-krockar.ts's, against a database.
 */
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { movedClashFinding } from './moved-clashes';
import type { MeetingLine, MeetingRow, ParkedClashRange } from './parked-clashes';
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
const pass = (over: Partial<MeetingRow> = {}): MeetingRow => row('ma', { moved: true, subjectName: 'Ma', ...over });
const sv = (over: Partial<MeetingRow> = {}): MeetingRow => row('sv', { subjectName: 'Sv', ...over });
const seventhB: Partial<MeetingRow> = { studentGroupId: '7b', groupName: '7B' };

interface Pair {
  own: MeetingRow;
  other: MeetingRow;
  dates: string[];
  /** The rows in the pass's room where two or more stand beside it. */
  company?: MeetingRow[];
}
const pair = (own: MeetingRow, other: MeetingRow, dates: string[] = [MONDAY]): Pair => ({ own, other, dates });

/** The statement's answer for these pairs: each unlike row once, and each pair by the keys. */
function answerOf(pairs: Pair[]): MeetingLine[] {
  const key = (of: MeetingRow) => JSON.stringify(of);
  const nothing = { key: null, body: null, ownKey: null, otherKey: null, roomKeys: null, weekday: null, dates: null };
  const rows = new Map(pairs.flatMap((one) => [one.own, one.other, ...(one.company ?? [])]).map((of) => [key(of), of] as const));
  return [
    ...pairs.map((one) => ({ ...nothing, ownKey: key(one.own), otherKey: key(one.other), roomKeys: (one.company ?? []).map(key), weekday: new Date(`${one.dates[0]!}T00:00:00.000Z`).getUTCDay() || 7, dates: one.dates.join(' ') })),
    ...[...rows].map(([of, body]) => ({ ...nothing, key: of, body })),
  ];
}

const find = (pairs: Pair[]) => movedClashFinding({ $queryRaw: jest.fn(async () => answerOf(pairs)) } as unknown as PrismaClient, USER, RANGE);

describe('movedClashFinding', () => {
  beforeEach(() => jest.mocked(clashPeopleOf).mockClear());

  it('asks one statement, about the school’s moved rows in the days of the publication and ahead, and reads nobody where nothing met one', async () => {
    const query = jest.fn(async (_query: { sql: string; values: unknown[] }) => [] as MeetingLine[]);
    await expect(movedClashFinding({ $queryRaw: query } as unknown as PrismaClient, USER, RANGE)).resolves.toEqual({ code: 'PUB_MOVED_CLASHES', count: 0 });
    expect(query).toHaveBeenCalledTimes(1);
    const sent = query.mock.calls[0]![0];
    expect(sent.sql).toContain('"movedFromDate" IS NOT NULL OFFSET 0');
    // A substitute is no teacher of the row here: a chosen one who is busy does not stop a publication.
    expect(sent.sql).toContain(`t."role" <> 'SUBSTITUTE'`);
    expect(sent.values).toEqual(['school', '2096-08-13', '2097-06-11', RANGE.now]);
    expect(clashPeopleOf).not.toHaveBeenCalled();
  });

  it('names the other lesson and the moved pass, with the days and the first of them, and links to no week of the board', async () => {
    await expect(find([pair(pass(), sv(), [MONDAY, NEXT_MONDAY])])).resolves.toEqual({
      code: 'PUB_MOVED_CLASHES',
      count: 1,
      entries: [{ label: 'Elever dubbelbokade: Sv · 7A och det flyttade passet Ma · 7A, mån 08:00–09:00, 2 dagar fr.o.m. 2096-08-13', from: MONDAY, to: NEXT_MONDAY }],
    });
  });

  it('gives both clocks where the two only overlap', async () => {
    const found = await find([pair(pass({ startTime: '08:30', endTime: '09:30' }), sv())]);
    expect(found.entries![0]!.label).toBe('Elever dubbelbokade: Sv · 7A 08:00–09:00 och det flyttade passet Ma · 7A 08:30–09:30, mån, 1 dag fr.o.m. 2096-08-13');
  });

  it('counts two moved passes that meet once, from whichever of the two it was read', async () => {
    const other = sv({ moved: true });
    const found = await find([pair(pass(), other), pair(other, pass())]);
    expect(found.count).toBe(1);
    expect(found.entries![0]!.label).toMatch(/^Elever dubbelbokade: det flyttade passet (Sv · 7A och det flyttade passet Ma|Ma · 7A och det flyttade passet Sv) · 7A, /);
  });

  it('leaves a pair with a lesson parked by hand to PUB_PARKED_CLASHES, whichever side the parked one is', async () => {
    await expect(find([pair(pass(), sv({ parked: true })), pair(pass({ parked: true }), sv(), [TUESDAY])])).resolves.toEqual({ code: 'PUB_MOVED_CLASHES', count: 0, entries: [] });
  });

  it('names the teacher and the room each on a line, of two classes that share nothing else', async () => {
    const found = await find([pair(pass({ teacherIds: ['t1'], roomId: 'hall' }), sv({ teacherIds: ['t1'], roomId: 'hall', ...seventhB }))]);
    expect(found.entries!.map((entry) => entry.label.split(':')[0])).toEqual(['Lärare dubbelbokad', 'Sal dubbelbokad']);
  });

  it('is silent of a row that meets the pass in time and in nothing else', async () => {
    await expect(find([pair(pass({ teacherIds: ['t1'] }), sv({ teacherIds: ['t2'], ...seventhB }))])).resolves.toEqual({ code: 'PUB_MOVED_CLASHES', count: 0, entries: [] });
  });

  it('counts the seats of a shared room over all who stand in it: free seats are no clash', async () => {
    const hall = { roomId: 'hall' };
    const [p, a, b] = [pass(hall), sv({ ...hall, ...seventhB }), row('bild', { ...hall, studentGroupId: '7c', groupName: '7C' })];
    const seats = (of: number) => jest.mocked(clashPeopleOf).mockResolvedValueOnce({ studentGroupOf: [['s7a', '7a'], ['s7b', '7b'], ['s7c', '7c']], memberships: [], halves: [], sharedRooms: [{ roomId: 'hall', seats: of }] });
    seats(3);
    await expect(find([{ ...pair(p, a), company: [a, b] }, { ...pair(p, b), company: [a, b] }])).resolves.toEqual({ code: 'PUB_MOVED_CLASHES', count: 0, entries: [] });
    seats(2);
    await expect(find([{ ...pair(p, a), company: [a, b] }, { ...pair(p, b), company: [a, b] }])).resolves.toMatchObject({ count: 2 });
  });

  it('lists the earliest first, whatever the names say', async () => {
    const found = await find([pair(pass({ startTime: '10:00', endTime: '11:00' }), row('bild', { subjectName: 'Bild', startTime: '10:00', endTime: '11:00' }), [NEXT_MONDAY]), pair(pass(), sv(), [TUESDAY])]);
    expect(found.entries!.map((entry) => entry.from)).toEqual([TUESDAY, NEXT_MONDAY]);
  });
});
