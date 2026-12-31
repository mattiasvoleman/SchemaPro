import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import { SEARCH_LIMIT, SEARCH_PLACES, SearchService } from './search.service';

const has = (word: string) => ({ contains: word, mode: 'insensitive' });
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, role: 'STUDENT', firstName: 'Alma', lastName: 'Ek', isActive: true, teaches: false, studentGroupId: 'g-7a', studentGroup: { name: '7A' }, ...over,
});
const place = (n: number) => ({ id: `place-${n}`, name: `Sal ${n}` });

function setup(found: { groups?: unknown[]; rooms?: unknown[]; people?: unknown[]; year?: { id: string } | null } = {}) {
  const tx: TxMock = createTxMock();
  tx['academicYear']!['findFirst']!.mockResolvedValue(found.year === undefined ? { id: 'year' } : found.year);
  tx['studentGroup']!['findMany']!.mockResolvedValue(found.groups ?? []);
  tx['room']!['findMany']!.mockResolvedValue(found.rooms ?? []);
  tx['user']!['findMany']!.mockResolvedValue(found.people ?? []);
  const service = new SearchService(createPrismaMock(tx) as unknown as PrismaService);
  return { tx, service };
}

describe('Sök', () => {
  it('matches every word somewhere: a person by name, address or class, a class and a room by name, in the school and the active year', async () => {
    const { tx, service } = setup({ people: [person('p-1')] });

    const view = await service.search('alma  7a', testUser());

    const where = tx['user']!['findMany']!.mock.calls[0]![0].where;
    expect(where.schoolId).toBe(testUser().schoolId);
    expect(where.AND).toEqual(['alma', '7a'].map((word) => ({ OR: [{ firstName: has(word) }, { lastName: has(word) }, { email: has(word) }, { studentGroup: { name: has(word) } }] })));
    expect(tx['studentGroup']!['findMany']!.mock.calls[0]![0].where).toEqual({ schoolId: testUser().schoolId, academicYearId: 'year', AND: [{ name: has('alma') }, { name: has('7a') }] });
    expect(tx['room']!['findMany']!.mock.calls[0]![0].where).toEqual({ schoolId: testUser().schoolId, AND: [{ name: has('alma') }, { name: has('7a') }] });
    expect(view.people).toEqual([{ id: 'p-1', role: 'STUDENT', firstName: 'Alma', lastName: 'Ek', isActive: true, teaches: false, classId: 'g-7a', className: '7A' }]);
    expect(view.more).toBe(false);
  });

  it('leaves no word out: two first names, two last names and a class all have to be there', async () => {
    const { tx, service } = setup();
    const words = ['Anna', 'Maria', 'Berg', 'Ek', '7a'];

    await service.search(words.join(' '), testUser());

    const people = tx['user']!['findMany']!.mock.calls[0]![0].where.AND as Array<{ OR: unknown[] }>;
    expect(people.map((word) => word.OR[0])).toEqual(words.map((word) => ({ firstName: has(word) })));
    expect(tx['studentGroup']!['findMany']!.mock.calls[0]![0].where.AND).toEqual(words.map((word) => ({ name: has(word) })));
    expect(tx['room']!['findMany']!.mock.calls[0]![0].where.AND).toEqual(words.map((word) => ({ name: has(word) })));
  });

  it('answers at most twenty, five of them classes and five rooms, and says that there is more', async () => {
    const places = Array.from({ length: SEARCH_PLACES + 1 }, (_, n) => place(n));
    const left = SEARCH_LIMIT - 2 * SEARCH_PLACES;
    const { tx, service } = setup({ groups: places, rooms: places, people: Array.from({ length: left + 1 }, (_, n) => person(`p-${n}`)) });

    const view = await service.search('sal', testUser());

    expect([view.groups.length, view.rooms.length, view.people.length]).toEqual([SEARCH_PLACES, SEARCH_PLACES, left]);
    expect(view.groups.length + view.rooms.length + view.people.length).toBe(SEARCH_LIMIT);
    expect(tx['user']!['findMany']!.mock.calls[0]![0].take).toBe(left + 1);
    expect(view.more).toBe(true);
  });

  it('leaves the people the room the classes and rooms do not take', async () => {
    const { tx, service } = setup({ rooms: [place(1)] });

    await service.search('sal', testUser());

    expect(tx['user']!['findMany']!.mock.calls[0]![0].take).toBe(SEARCH_LIMIT - 1 + 1);
  });

  it('records the people it answers, and nobody it left out', async () => {
    const { tx, service } = setup({ people: Array.from({ length: SEARCH_LIMIT + 1 }, (_, n) => person(`p-${n}`)) });

    const view = await service.search('alma', testUser({ channel: 'WEB' }));

    expect(view.more).toBe(true);
    expect(recordedReads(tx)).toEqual([{ kind: 'PEOPLE', channel: 'WEB', ids: view.people.map((found) => found.id) }]);
    expect(view.people).toHaveLength(SEARCH_LIMIT);
  });

  it('asks for no classes where no year is active', async () => {
    const { tx, service } = setup({ year: null });

    await expect(service.search('7a', testUser())).resolves.toEqual({ groups: [], rooms: [], people: [], more: false });
    expect(tx['studentGroup']!['findMany']!).not.toHaveBeenCalled();
    expect(recordedReads(tx)).toEqual([]);
  });
});
