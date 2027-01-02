import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import { SEARCH_LIMIT, SEARCH_PLACES, SearchService } from './search.service';

const has = (word: string) => ({ contains: word, mode: 'insensitive' });
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, role: 'STUDENT', firstName: 'Alma', lastName: 'Ek', isActive: true, teaches: false, studentGroupId: 'g-7a', studentGroup: { name: '7A', academicYearId: 'year' }, ...over,
});
const place = (n: number) => ({ id: `place-${n}`, name: `Sal ${n}` });

function setup(found: { groups?: unknown[]; rooms?: unknown[]; people?: unknown[]; year?: { id: string } | null } = {}) {
  const tx: TxMock = createTxMock();
  tx['academicYear']!['findFirst']!.mockResolvedValue(found.year === undefined ? { id: 'year' } : found.year);
  tx['studentGroup']!['findMany']!.mockResolvedValue(found.groups ?? []);
  tx['room']!['findMany']!.mockResolvedValue(found.rooms ?? []);
  // The names' query first, then the addresses': the second finds nobody more unless a test says so.
  tx['user']!['findMany']!.mockResolvedValue([]).mockResolvedValueOnce(found.people ?? []);
  tx['personProtection']!['findMany']!.mockResolvedValue([]);
  tx['pupilAdultDate']!['findMany']!.mockResolvedValue([]);
  const service = new SearchService(createPrismaMock(tx) as unknown as PrismaService);
  return { tx, service };
}

describe('Sök', () => {
  it('says of each hit with a protected identity that it has one, asked of the hits alone', async () => {
    const { tx, service } = setup({ people: [person('p-1'), person('p-2')] });
    tx['personProtection']!['findMany']!.mockResolvedValue([{ userId: 'p-2' }]);

    const view = await service.search('alma', testUser());

    expect(view.people.map((hit) => [hit.id, hit.protectedIdentity])).toEqual([['p-1', undefined], ['p-2', true]]);
    expect(tx['personProtection']!['findMany']).toHaveBeenCalledWith({ where: { schoolId: testUser().schoolId, userId: { in: ['p-1', 'p-2'] } }, select: { userId: true } });
  });

  it('says of a pupil of age that they are, by Sweden’s day, where the pupils alone are asked for', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-13T22:30:00.000Z'));
    try {
      const { tx, service } = setup({ people: [person('p-1'), person('p-2')] });
      tx['pupilAdultDate']!['findMany']!.mockResolvedValue([{ userId: 'p-2' }]);

      const view = await service.search('alma', testUser(), 'PUPILS');

      expect(view.people.map((hit) => [hit.id, hit.ofAge])).toEqual([['p-1', undefined], ['p-2', true]]);
      expect(tx['pupilAdultDate']!['findMany']).toHaveBeenCalledWith({
        where: { schoolId: testUser().schoolId, userId: { in: ['p-1', 'p-2'] }, adultFrom: { lte: new Date('2026-10-14T00:00:00.000Z') } },
        select: { userId: true },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('asks for nobody’s day of age in Sök itself', async () => {
    const { tx, service } = setup({ people: [person('p-1')] });
    await service.search('alma', testUser());
    expect(tx['pupilAdultDate']!['findMany']).not.toHaveBeenCalled();
  });

  it('with only PUPILS answers twenty active pupils and asks for no class or room, whoever else has the name', async () => {
    // Twenty-five adults of one surname sorted before the pupil of it: the database answers by what is asked for, so the mock does too.
    const register = [
      ...Array.from({ length: 25 }, (_, n) => person(`g-${String(n).padStart(2, '0')}`, { role: 'GUARDIAN', firstName: 'Anna', lastName: 'Testsson', studentGroupId: null, studentGroup: null })),
      person('left', { lastName: 'Testsson', isActive: false }),
      person('zelda', { firstName: 'Zelda', lastName: 'Testsson' }),
    ];
    const answering = () => {
      const { tx, service } = setup({ groups: [place(1)], rooms: [place(2)] });
      tx['user']!['findMany']!.mockReset().mockImplementation(async ({ where, take }: { where: { role?: string; isActive?: boolean; id: { notIn: string[] } }; take: number }) =>
        register
          .filter((row) => (where.role === undefined || row.role === where.role) && (where.isActive === undefined || row.isActive === where.isActive) && !where.id.notIn.includes(row.id))
          .slice(0, take),
      );
      return { tx, service };
    };

    const all = answering();
    const everything = await all.service.search('testsson', testUser());
    expect(everything.people.map((hit) => hit.id)).not.toContain('zelda');
    expect(everything.more).toBe(true);

    const { tx, service } = answering();
    const view = await service.search('testsson', testUser(), 'PUPILS');

    expect(view).toEqual({ groups: [], rooms: [], people: [expect.objectContaining({ id: 'zelda', role: 'STUDENT', className: '7A' })], more: false });
    expect(tx['studentGroup']!['findMany']).not.toHaveBeenCalled();
    expect(tx['room']!['findMany']).not.toHaveBeenCalled();
    expect(tx['user']!['findMany']!.mock.calls[0]![0].take).toBe(SEARCH_LIMIT + 1);
    // The three rounds, each for active pupils alone, and the läslogg names them alone.
    expect(tx['user']!['findMany']!.mock.calls.map((call) => [call[0].where.role, call[0].where.isActive])).toEqual(Array(3).fill(['STUDENT', true]));
    expect(recordedReads(tx)).toEqual([{ kind: 'PEOPLE', channel: null, ids: ['zelda'] }]);
  });

  it('matches every word somewhere: a person by name, address or class, a class and a room by name, in the school and the active year', async () => {
    const { tx, service } = setup({ people: [person('p-1')] });

    const view = await service.search('alma  7a', testUser());

    const [atStart, inside, byAddress] = tx['user']!['findMany']!.mock.calls.map((call) => call[0].where);
    expect([atStart.schoolId, inside.schoolId, byAddress.schoolId]).toEqual([testUser().schoolId, testUser().schoolId, testUser().schoolId]);
    const starts = (word: string) => ({ startsWith: word, mode: 'insensitive' });
    expect(atStart.AND).toEqual(['alma', '7a'].map((word) => ({ OR: [{ firstName: starts(word) }, { lastName: starts(word) }, { studentGroup: { name: starts(word) } }] })));
    expect(inside.AND).toEqual(['alma', '7a'].map((word) => ({ OR: [{ firstName: has(word) }, { lastName: has(word) }, { studentGroup: { name: has(word) } }] })));
    expect(byAddress.AND).toEqual(['alma', '7a'].map((word) => ({ OR: [{ firstName: has(word) }, { lastName: has(word) }, { email: has(word) }, { studentGroup: { name: has(word) } }] })));
    expect(byAddress.id).toEqual({ notIn: ['p-1'] });
    expect(tx['studentGroup']!['findMany']!.mock.calls[0]![0].where).toEqual({ schoolId: testUser().schoolId, academicYearId: 'year', AND: [{ name: has('alma') }, { name: has('7a') }] });
    expect(tx['room']!['findMany']!.mock.calls[0]![0].where).toEqual({ schoolId: testUser().schoolId, AND: [{ name: has('alma') }, { name: has('7a') }] });
    expect(view.people).toEqual([{ id: 'p-1', role: 'STUDENT', firstName: 'Alma', lastName: 'Ek', isActive: true, teaches: false, classId: 'g-7a', className: '7A' }]);
    expect(view.more).toBe(false);
  });

  it('leaves no word out: two first names, two last names and a class all have to be there', async () => {
    const { tx, service } = setup();
    const words = ['Anna', 'Maria', 'Berg', 'Ek', '7a'];

    await service.search(words.join(' '), testUser());

    const people = tx['user']!['findMany']!.mock.calls[1]![0].where.AND as Array<{ OR: unknown[] }>;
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

  it('names first those whose name or class begins with the words, then those holding them, then those found by their address', async () => {
    const { tx, service } = setup({ people: [person('p-start')] });
    tx['user']!['findMany']!.mockResolvedValueOnce([person('p-inside')]).mockResolvedValueOnce([person('p-address')]);

    const view = await service.search('berg', testUser());

    expect(view.people.map((found) => found.id)).toEqual(['p-start', 'p-inside', 'p-address']);
    expect(tx['user']!['findMany']!.mock.calls.map((call) => call[0].take)).toEqual([SEARCH_LIMIT + 1, SEARCH_LIMIT, SEARCH_LIMIT - 1]);
  });

  it('shows the name typed whole first, then those that begin with it, in Swedish order with 2 before 10', async () => {
    const { service } = setup({ rooms: ['Aulasal 1', 'Sal 10', 'Sal 2', 'Bildsal 1', 'Sal 1', 'Datasal 1'].map((name, n) => ({ id: `r-${n}`, name })) });

    const view = await service.search('sal 1', testUser());

    expect(view.rooms.map((room) => room.name)).toEqual(['Sal 1', 'Sal 10', 'Aulasal 1', 'Bildsal 1', 'Datasal 1']);
    expect(view.more).toBe(true);
  });

  it('records the people it answers, and nobody it left out', async () => {
    const { tx, service } = setup({ people: Array.from({ length: SEARCH_LIMIT + 1 }, (_, n) => person(`p-${n}`)) });

    const view = await service.search('alma', testUser({ channel: 'WEB' }));

    expect(view.more).toBe(true);
    expect(recordedReads(tx)).toEqual([{ kind: 'PEOPLE', channel: 'WEB', ids: view.people.map((found) => found.id) }]);
    expect(view.people).toHaveLength(SEARCH_LIMIT);
  });

  it('reads %, _ and \\ as the letters they are, and a word typed twice once', async () => {
    const { tx, service } = setup();

    await service.search('%% a_b c\\d Ek ek', testUser());

    expect(tx['room']!['findMany']!.mock.calls[0]![0].where.AND).toEqual(['\\%\\%', 'a\\_b', 'c\\\\d', 'ek'].map((word) => ({ name: has(word) })));
  });

  it("says the class of another year and gives no id to open, as the grundschema shows the active year", async () => {
    const { service } = setup({ people: [person('p-left', { studentGroupId: 'g-old', studentGroup: { name: '9A', academicYearId: 'last-year' }, isActive: false })] });

    const view = await service.search('alma', testUser());

    expect([view.people[0]!.classId, view.people[0]!.className]).toEqual([null, '9A']);
  });

  it('takes people in use first and by name, in every round, and says so when a sixth class was left out', async () => {
    const { tx, service } = setup({ groups: Array.from({ length: SEARCH_PLACES + 1 }, (_, n) => ({ id: `g-${n}`, name: `7${n}`, kind: 'CLASS' })) });

    const view = await service.search('ek', testUser());

    expect([view.groups.length, view.more]).toEqual([SEARCH_PLACES, true]);
    for (const [asked] of tx['user']!['findMany']!.mock.calls) {
      expect(asked.orderBy).toEqual([{ isActive: 'desc' }, { lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }]);
    }
  });

  it('asks for no classes where no year is active', async () => {
    const { tx, service } = setup({ year: null });

    await expect(service.search('7a', testUser())).resolves.toEqual({ groups: [], rooms: [], people: [], more: false });
    expect(tx['studentGroup']!['findMany']!).not.toHaveBeenCalled();
    expect(recordedReads(tx)).toEqual([]);
  });
});
