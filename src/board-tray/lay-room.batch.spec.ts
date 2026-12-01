import { createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { beginBatch, endBatch } from '../calendar/write-batch';
import { layRoomRefusal } from './lay-room';

/*
 * EN TA IN LÄSER DET SOM ÄR LIKA FÖR ALLA LEKTIONER EN GÅNG, MEN INTE DET SOM ÄR EN LEKTIONS EGET (Väg A, write-batch.ts).
 *
 * Salläggningens fakta (läsåret, ämnet, årets grupper) är lika för alla lektioner i en Ta in; salens egna (platser, typ, årskurser) och rostern av klassens och de namngivna
 * eleverna är inte det: en sal som är för liten är det för den lektionen också när den lektion som kom före låg i en sal som rymmer den, och en lektion med namngivna
 * elever frågar sin egen roster. Orakelet (scripts/test/probe-ta-in-orakel.ts) ser det bara i en värld där en kund namnger en sal som är för liten efter en som passar; här är nycklarna.
 */

const YEAR = '99999999-9999-4999-8999-999999999999';
const SCHOOL = '33333333-3333-4333-8333-333333333333';
const G7A = '66666666-6666-4666-8666-666666666666';
const KEM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BIG = '11111111-1111-4111-8111-111111111111';
const SMALL = '12121212-1212-4121-8121-121212121212';

const rooms: Record<string, { id: string; name: string; capacity: number | null; roomTypeId: null; minGradeLevel: null; maxGradeLevel: null; building: null }> = {
  [BIG]: { id: BIG, name: 'Stor', capacity: null, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null },
  [SMALL]: { id: SMALL, name: 'Liten', capacity: 2, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null },
};

describe('layRoomRefusal in the transaction of a Ta in (one batch) and in a hand edit (none)', () => {
  let tx: TxMock;

  beforeEach(() => {
    tx = createTxMock();
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR, schoolId: SCHOOL, isActive: true, predecessorId: null, gradeNumbering: 'NIOARIG' });
    tx['room']!['findUnique']!.mockImplementation(async (args: { where: { id: string } }) => rooms[args.where.id] ?? null);
    tx['subject']!['findUnique']!.mockResolvedValue({ requiredRoomTypeId: null });
    tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: G7A, gradeLevel: 7, halfOfId: null }]);
    // Three pupils whose home class is 7A.
    tx['user']!['findMany']!.mockResolvedValue([1, 2, 3].map((n) => ({ id: `pupil-${n}`, studentGroupId: G7A })));
    tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
  });
  afterEach(() => endBatch(tx));

  const ask = (roomId: string, studentIds: string[] = []) => layRoomRefusal(tx as never, testUser(), { academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId, studentIds }, []);
  const calls = (table: string, method: string): number => (tx[table]![method] as jest.Mock).mock.calls.length;

  it('answers each room by its own seats: a room that is too small is refused after one that fits', async () => {
    beginBatch(tx, { exclusive: true });
    expect(await ask(BIG)).toBeNull();
    expect(await ask(SMALL)).toBe('SEATS');
    expect(await ask(BIG)).toBeNull();
    expect(calls('room', 'findUnique')).toBe(2);
  });

  it('reads the year, the subject and the year’s groups once for the whole Ta in, and a room once', async () => {
    beginBatch(tx, { exclusive: true });
    await ask(BIG);
    await ask(BIG);
    await ask(BIG);
    expect([calls('academicYear', 'findUnique'), calls('subject', 'findUnique'), calls('studentGroup', 'findMany'), calls('room', 'findUnique')]).toEqual([1, 1, 1, 1]);
  });

  it('asks the roster again for a lesson that names pupils of its own', async () => {
    beginBatch(tx, { exclusive: true });
    await ask(BIG);
    const classAlone = calls('user', 'findMany');
    await ask(BIG);
    expect(calls('user', 'findMany')).toBe(classAlone);
    await ask(BIG, ['named-pupil']);
    expect(calls('user', 'findMany')).toBeGreaterThan(classAlone);
  });

  it('reads everything again for every lay when there is no batch: a hand edit is what it was', async () => {
    await ask(BIG);
    await ask(BIG);
    await ask(BIG);
    expect([calls('academicYear', 'findUnique'), calls('subject', 'findUnique'), calls('studentGroup', 'findMany'), calls('room', 'findUnique')]).toEqual([3, 3, 3, 3]);
  });
});
