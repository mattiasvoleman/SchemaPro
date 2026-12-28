import { lockAnswers } from '../../test/utils/room-lock-rows';
import { createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { RoomLockRule } from '../calendar/room-locks';
import { beginReadMemo } from '../calendar/read-memo';
import { layRoomRefusal, roomNotAllowed, roomReasonOf, roomRefusalOf, roomWasAllowed } from './lay-room';

/*
 * EN LAGD BRICKA HAR EN SAL SOM GENERATORNS REGLER GODKÄNNER, ELLER INGEN (E4 Klart (e), granskaren g490).
 *
 * Domaren vägrar en sal som är upptagen eller stängd; ingenting annat frågar om platser, typ eller årskurser. Läggningen frågar därför generatorns egen
 * regel (roomAllowed, med samma behov som generatorn läser) och nekar en sal den inte skulle ta, med skälet.
 */

const YEAR = '99999999-9999-4999-8999-999999999999';
const SCHOOL = '33333333-3333-4333-8333-333333333333';
const G7A = '66666666-6666-4666-8666-666666666666';
const KEM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const LAB = '12121212-1212-4121-8121-121212121212';
const KLASSRUM = '13131313-1313-4131-8131-131313131313';
const ROOM = '11111111-1111-4111-8111-111111111111';

const room = (over: Record<string, unknown> = {}) => ({ id: ROOM, name: 'Sal', capacity: null, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null, ...over });

describe('layRoomRefusal: the generator\'s rule for a room, asked of the room a brick is laid in', () => {
  let tx: TxMock;
  let rooms: ReturnType<typeof room>;
  let requiredRoomTypeId: string | null;

  beforeEach(() => {
    tx = createTxMock();
    rooms = room();
    requiredRoomTypeId = null;
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR, schoolId: SCHOOL, isActive: true, predecessorId: null, gradeNumbering: 'NIOARIG' });
    tx['room']!['findUnique']!.mockImplementation(async () => rooms);
    tx['subject']!['findUnique']!.mockImplementation(async () => ({ requiredRoomTypeId }));
    tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: G7A, gradeLevel: 7, halfOfId: null }]);
    // Three pupils whose home class is 7A.
    tx['user']!['findMany']!.mockResolvedValue([1, 2, 3].map((n) => ({ id: `pupil-${n}`, studentGroupId: G7A })));
    tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
  });

  const ask = () => layRoomRefusal(tx as never, testUser(), { academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM });

  it('lets a room that fits through: no limits, enough seats, the kind the subject needs', async () => {
    expect(await ask()).toBeNull();
    rooms = room({ capacity: 3 });
    expect(await ask()).toBeNull();
    requiredRoomTypeId = LAB;
    rooms = room({ roomTypeId: LAB, capacity: 30 });
    expect(await ask()).toBeNull();
  });

  it('refuses a room with fewer seats than the class has pupils', async () => {
    rooms = room({ capacity: 2 });
    expect(await ask()).toBe('SEATS');
  });

  it('refuses a room of another kind than the subject needs, and a room of no kind when the subject needs one', async () => {
    requiredRoomTypeId = LAB;
    rooms = room({ roomTypeId: KLASSRUM });
    expect(await ask()).toBe('TYPE');
    rooms = room({ roomTypeId: null });
    expect(await ask()).toBe('TYPE');
  });

  it('refuses a room fenced to other years than the class\'s', async () => {
    rooms = room({ minGradeLevel: 8, maxGradeLevel: 9 });
    expect(await ask()).toBe('YEARS');
  });

  describe('the school\'s LOCK rules for rooms (g524 M-1): the other half of the generator\'s rule', () => {
    const R2 = '22222222-2222-4222-8222-222222222222';
    const R3 = '23232323-2323-4232-8232-232323232323';
    /** Kemi is locked to R2 and R3 in every year: a lesson of it is in no other room. */
    const lock = (over: Partial<{ subjectId: string; minGradeLevel: number | null; maxGradeLevel: number | null; roomTypeId: string | null; rooms: string[] }> = {}) => ({
      subjectId: KEM, minGradeLevel: null, maxGradeLevel: null, roomTypeId: null, ...over, rooms: (over.rooms ?? [R2, R3]).map((roomId) => ({ roomId })),
    });
    const locked = (...rows: Array<ReturnType<typeof lock>>) => {
      const { rules, named } = lockAnswers(rows);
      tx['roomPreference']!['findMany']!.mockResolvedValue(rules);
      tx['roomPreferenceRoom']!['findMany']!.mockResolvedValue(named);
    };

    it('refuses a room the rule for the subject leaves out, with its own reason, though the seats, the type and the years all fit', async () => {
      locked(lock());
      rooms = room({ id: ROOM });
      expect(await ask()).toBe('LOCK');
      expect(tx['roomPreference']!['findMany']).toHaveBeenCalledWith(expect.objectContaining({ where: { schoolId: SCHOOL, kind: 'LOCK' } }));
    });

    it('lets a room the rule names through, and a room when no rule reaches the subject or the class\'s years', async () => {
      locked(lock());
      rooms = room({ id: R3 });
      expect(await ask()).toBeNull();
      // A rule for another subject, and one for years the class (7) is not inside: neither reaches the lesson.
      locked(lock({ subjectId: 'other-subject' }));
      rooms = room({ id: ROOM });
      expect(await ask()).toBeNull();
      locked(lock({ minGradeLevel: 4, maxGradeLevel: 6 }));
      expect(await ask()).toBeNull();
      locked();
      expect(await ask()).toBeNull();
    });

    it('holds a rule that names a type to the room\'s own type', async () => {
      locked(lock({ roomTypeId: LAB, rooms: [] }));
      rooms = room({ id: ROOM, roomTypeId: LAB });
      expect(await ask()).toBeNull();
      rooms = room({ id: ROOM, roomTypeId: KLASSRUM });
      expect(await ask()).toBe('LOCK');
    });

    it('says the seats, the type and the years first: a room that is wrong in those is wrong whatever the rule says', async () => {
      locked(lock());
      rooms = room({ id: ROOM, capacity: 2 });
      expect(await ask()).toBe('SEATS');
    });

    it('asks a lesson on the tray for the pupils of its other classes and the ones named on it, as the proposal chose the room for them: a wider span of years reaches fewer rules (g528 L-3)', async () => {
      const G8A = '88888888-8888-4888-8888-888888888888';
      // The class 7A and a class 8A, each with three pupils whose home class it is. Kemi is locked to R2 and R3 for year 7 only.
      tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: G7A, gradeLevel: 7, halfOfId: null }, { id: G8A, gradeLevel: 8, halfOfId: null }]);
      tx['user']!['findMany']!.mockResolvedValue([
        ...[1, 2, 3].map((n) => ({ id: `pupil-${n}`, studentGroupId: G7A })),
        ...[4, 5, 6].map((n) => ({ id: `pupil-${n}`, studentGroupId: G8A })),
      ]);
      locked(lock({ minGradeLevel: 7, maxGradeLevel: 7 }));
      rooms = room({ id: ROOM });
      const brick = { academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM };
      // 7A alone is inside year 7: the rule reaches it, and ROOM is a room it leaves out.
      expect(await layRoomRefusal(tx as never, testUser(), brick)).toBe('LOCK');
      // With 8A as a class of the lesson the span is 7-8, which the rule does not contain: no rule reaches the lesson and the room is the proposal's to choose.
      expect(await layRoomRefusal(tx as never, testUser(), { ...brick, extraGroupIds: [G8A] })).toBeNull();
      // A pupil of 8A named on the lesson widens it the same way, and a lesson with the pupils of its other class needs seats for them too.
      expect(await layRoomRefusal(tx as never, testUser(), { ...brick, studentIds: ['pupil-4'] })).toBeNull();
      rooms = room({ id: ROOM, capacity: 4 });
      expect(await layRoomRefusal(tx as never, testUser(), { ...brick, extraGroupIds: [G8A] })).toBe('SEATS');
    });

    it('reads the home class of a pupil named on the lesson whose own class is not among the lesson\'s: the pupil\'s year is part of the span the proposal chose the room for (g530)', async () => {
      const G8A = '88888888-8888-4888-8888-888888888888';
      const home: Record<string, string> = { 'pupil-1': G7A, 'pupil-2': G7A, 'pupil-3': G7A, 'pupil-4': G8A };
      tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: G7A, gradeLevel: 7, halfOfId: null }, { id: G8A, gradeLevel: 8, halfOfId: null }]);
      // The database answers what is asked: the pupils whose home class is one of the classes asked for, and the home class of each pupil asked for by id. A pupil named on the
      // lesson is read by id and by nothing else, so a lay that does not hand the named ids to the roster read never learns that pupil-4 is in year 8.
      tx['user']!['findMany']!.mockImplementation(async (args: { where: { id?: { in: string[] } } }) =>
        args.where.id ? args.where.id.in.filter((id) => home[id] !== undefined).map((id) => ({ id, studentGroupId: home[id] })) : ['pupil-1', 'pupil-2', 'pupil-3'].map((id) => ({ id, studentGroupId: G7A })),
      );
      locked(lock({ minGradeLevel: 7, maxGradeLevel: 7 }));
      rooms = room({ id: ROOM });
      const brick = { academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM };
      expect(await layRoomRefusal(tx as never, testUser(), brick)).toBe('LOCK');
      // pupil-4 is in 8A: the lesson's span is 7-8 and the rule for year 7 does not reach it.
      expect(await layRoomRefusal(tx as never, testUser(), { ...brick, studentIds: ['pupil-4'] })).toBeNull();
    });

    it('asks the rules the caller has read and reads none itself: a Ta in of many lessons reads them once', async () => {
      const rules: RoomLockRule[] = [{ subjectId: KEM, minGradeLevel: null, maxGradeLevel: null, roomTypeId: null, roomIds: [R2] }];
      rooms = room({ id: ROOM });
      expect(await layRoomRefusal(tx as never, testUser(), { academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM }, rules)).toBe('LOCK');
      expect(await layRoomRefusal(tx as never, testUser(), { academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM }, [])).toBeNull();
      expect(tx['roomPreference']!['findMany']).not.toHaveBeenCalled();
    });
  });

  it('asks nothing of a room that is not the school\'s: the write\'s foreign key answers it as for every hand edit', async () => {
    tx['room']!['findUnique']!.mockResolvedValue(null);
    expect(await ask()).toBeNull();
  });

  // The fakes answer whatever is asked, so what is asked for is held here: a column left out of a select, or a filter lost, is read only by a database.
  it('reads the year, the room, the subject and the year\'s classes by their ids, with every column the rule uses', async () => {
    await ask();
    expect(tx['academicYear']!['findUnique']).toHaveBeenCalledWith({ where: { id: YEAR }, select: { id: true, schoolId: true, isActive: true, predecessorId: true, gradeNumbering: true } });
    expect(tx['room']!['findUnique']).toHaveBeenCalledWith({ where: { id: ROOM }, select: { id: true, name: true, capacity: true, roomTypeId: true, minGradeLevel: true, maxGradeLevel: true, building: true } });
    expect(tx['subject']!['findUnique']).toHaveBeenCalledWith({ where: { id: KEM }, select: { name: true, requiredRoomTypeId: true } });
    expect(tx['studentGroup']!['findMany']).toHaveBeenCalledWith({ where: { academicYearId: YEAR }, select: { id: true, name: true, gradeLevel: true, halfOfId: true } });
  });

  it('says a room of a kind the subject does not ask for is refused for its years, not its kind', async () => {
    rooms = room({ roomTypeId: LAB, minGradeLevel: 8, maxGradeLevel: 9 });
    expect(await ask()).toBe('YEARS');
  });

  it('reads no LOCK rule to say that a room is too small', async () => {
    rooms = room({ capacity: 2 });
    expect(await ask()).toBe('SEATS');
    expect(tx['roomPreference']!['findMany']).not.toHaveBeenCalled();
  });

  describe('what a transaction of many lessons reads once is read for what was asked', () => {
    const G8A = '88888888-8888-4888-8888-888888888888';
    const brick = { academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM };
    const OTHER = '24242424-2424-4242-8242-242424242424';

    beforeEach(() => {
      beginReadMemo(tx);
      tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: G7A, name: '7A', gradeLevel: 7, halfOfId: null }, { id: G8A, name: '8A', gradeLevel: 8, halfOfId: null }]);
      tx['user']!['findMany']!.mockResolvedValue([
        ...[1, 2, 3].map((n) => ({ id: `pupil-${n}`, studentGroupId: G7A })),
        ...[4, 5, 6].map((n) => ({ id: `pupil-${n}`, studentGroupId: G8A })),
      ]);
    });

    const refusedFor = async (over: Partial<typeof brick> & { extraGroupIds?: string[]; studentIds?: string[] } = {}) => layRoomRefusal(tx as never, testUser(), { ...brick, ...over });

    it('another room, another subject and another year are asked about anew', async () => {
      tx['room']!['findUnique']!.mockImplementation(async ({ where }: { where: { id: string } }) => room({ id: where.id, capacity: where.id === ROOM ? 30 : 1 }));
      tx['subject']!['findUnique']!.mockImplementation(async ({ where }: { where: { id: string } }) => ({ name: 'x', requiredRoomTypeId: where.id === KEM ? null : LAB }));
      expect(await refusedFor()).toBeNull();
      expect(await refusedFor({ roomId: OTHER })).toBe('SEATS');
      expect(await refusedFor({ subjectId: OTHER })).toBe('TYPE');
      await refusedFor({ academicYearId: OTHER });
      expect(tx['academicYear']!['findUnique']).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: OTHER } }));
      expect(tx['studentGroup']!['findMany']).toHaveBeenLastCalledWith(expect.objectContaining({ where: { academicYearId: OTHER } }));
    });

    it('another set of classes or of named pupils is counted anew, and the same set in another order is not', async () => {
      rooms = room({ capacity: 4 });
      expect(await refusedFor()).toBeNull();
      expect(await refusedFor({ extraGroupIds: [G8A] })).toBe('SEATS');
      tx['user']!['findMany']!.mockClear();
      expect(await refusedFor({ studentGroupId: G7A, extraGroupIds: [G8A] })).toBe('SEATS');
      expect(tx['user']!['findMany']).not.toHaveBeenCalled();
      // Two pupils named, then the same two the other way round.
      await refusedFor({ studentIds: ['pupil-4', 'pupil-5'] });
      const reads = tx['user']!['findMany']!.mock.calls.length;
      expect(reads).toBeGreaterThan(0);
      await refusedFor({ studentIds: ['pupil-5', 'pupil-4'] });
      expect(tx['user']!['findMany']!.mock.calls.length).toBe(reads);
    });

    it('a room let through is remembered for those classes and pupils, in whatever order, and for no others', async () => {
      rooms = room();
      const asked = { ...brick, extraGroupIds: [G8A, OTHER], studentIds: ['pupil-5', 'pupil-4'] };
      expect(await layRoomRefusal(tx as never, testUser(), asked)).toBeNull();
      expect(roomWasAllowed(tx, { ...brick, extraGroupIds: [OTHER, G8A], studentIds: ['pupil-4', 'pupil-5'] })).toBe(true);
      expect(roomWasAllowed(tx, brick)).toBe(false);
      expect(roomWasAllowed(tx, { ...asked, extraGroupIds: [G8A] })).toBe(false);
      expect(roomWasAllowed(tx, { ...asked, studentIds: ['pupil-4'] })).toBe(false);
      expect(roomWasAllowed(tx, { ...asked, subjectId: OTHER })).toBe(false);
      expect(roomWasAllowed(tx, { ...asked, academicYearId: OTHER })).toBe(false);
    });
  });
  describe('the reason with what it needs to say (roomRefusalOf), and what a caller may hand it (g771)', () => {
    const brick = { academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM };
    beforeEach(() => {
      tx['subject']!['findUnique']!.mockImplementation(async () => ({ name: 'Kemi', requiredRoomTypeId }));
      tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: G7A, name: '7A', gradeLevel: 7, halfOfId: null }]);
    });

    it('names the brick\'s own class though the year has others before it, and no name where the subject is not found', async () => {
      tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: 'other', name: '9C', gradeLevel: 9, halfOfId: null }, { id: G7A, name: '7A', gradeLevel: 7, halfOfId: null }]);
      tx['subject']!['findUnique']!.mockResolvedValue(null);
      rooms = room({ capacity: 2 });
      expect(await roomRefusalOf(tx as never, testUser(), brick)).toMatchObject({ groupName: '7A', subjectName: '', requiredRoomTypeId: null });
    });

    it('reads the year itself when the caller has it but not its rosters, or the rosters but not the year', async () => {
      rooms = room({ capacity: 2 });
      const year = { id: YEAR, schoolId: SCHOOL, gradeNumbering: 'NIOARIG' as const };
      expect(await roomRefusalOf(tx as never, testUser(), brick, { year })).toMatchObject({ reason: 'SEATS', size: 3 });
      expect(await roomRefusalOf(tx as never, testUser(), brick, { basis: { kind: 'CURRENT', viewer: undefined } as never })).toMatchObject({ reason: 'SEATS', size: 3 });
      expect(tx['academicYear']!['findUnique']).toHaveBeenCalledTimes(2);
    });

    it('names the post, the room and the figures: the seats against the headcount, the years of the room against the lesson\'s', async () => {
      rooms = room({ name: 'Liten', capacity: 2 });
      expect(await roomRefusalOf(tx as never, testUser(), brick)).toMatchObject({ reason: 'SEATS', room: { name: 'Liten', capacity: 2 }, subjectName: 'Kemi', groupName: '7A', size: 3, minGradeLevel: 7, maxGradeLevel: 7 });
      rooms = room({ name: 'Åk 8-9', minGradeLevel: 8, maxGradeLevel: 9 });
      expect(await roomRefusalOf(tx as never, testUser(), brick)).toMatchObject({ reason: 'YEARS', room: { minGradeLevel: 8, maxGradeLevel: 9 } });
      rooms = room();
      expect(await roomRefusalOf(tx as never, testUser(), brick)).toBeNull();
    });

    it('reads neither the year nor the rosters when the caller has them (a hand edit has read both for the judge)', async () => {
      rooms = room({ capacity: 2 });
      const basis = { kind: 'CURRENT', viewer: undefined } as never;
      await roomRefusalOf(tx as never, testUser(), brick, { year: { id: YEAR, schoolId: SCHOOL, gradeNumbering: 'NIOARIG' }, basis });
      expect(tx['academicYear']!['findUnique']).not.toHaveBeenCalled();
    });

    it('reads each fact once for a transaction that says it asks of many lessons, and as before for one that does not', async () => {
      rooms = room();
      await layRoomRefusal(tx as never, testUser(), brick);
      await layRoomRefusal(tx as never, testUser(), brick);
      expect(tx['room']!['findUnique']).toHaveBeenCalledTimes(2);
      tx['room']!['findUnique']!.mockClear();
      beginReadMemo(tx);
      await layRoomRefusal(tx as never, testUser(), brick);
      await layRoomRefusal(tx as never, testUser(), brick);
      expect(tx['room']!['findUnique']).toHaveBeenCalledTimes(1);
    });

    it('remembers a room the lay let through for the write it opens, and no room it refused, and nothing for another transaction', async () => {
      expect(roomWasAllowed(tx, brick)).toBe(false);
      rooms = room({ capacity: 2 });
      expect(await layRoomRefusal(tx as never, testUser(), brick)).toBe('SEATS');
      expect(roomWasAllowed(tx, brick)).toBe(false);
      rooms = room();
      expect(await layRoomRefusal(tx as never, testUser(), brick)).toBeNull();
      expect(roomWasAllowed(tx, brick)).toBe(true);
      expect(roomWasAllowed(tx, { ...brick, roomId: 'other' })).toBe(false);
      expect(roomWasAllowed(createTxMock(), brick)).toBe(false);
    });
  });
});

describe('roomReasonOf: the generator\'s rule for a room as a pure question', () => {
  const needs = { studentGroupSize: 30, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: 'gym' as string | null };
  const base = { id: 'r', name: 'Sal', capacity: null, roomTypeId: 'gym', minGradeLevel: null, maxGradeLevel: null, building: null };
  const rule = (roomIds: string[]): RoomLockRule => ({ subjectId: 'kem', minGradeLevel: null, maxGradeLevel: null, roomTypeId: null, roomIds });

  it('says the seats before the kind, the kind before the years, and the school\'s rules last', () => {
    expect(roomReasonOf({ ...base, capacity: 10, roomTypeId: 'klass', minGradeLevel: 8 }, needs, [rule(['x'])], 'kem')).toBe('SEATS');
    expect(roomReasonOf({ ...base, roomTypeId: 'klass', minGradeLevel: 8 }, needs, [rule(['x'])], 'kem')).toBe('TYPE');
    expect(roomReasonOf({ ...base, minGradeLevel: 8 }, needs, [rule(['x'])], 'kem')).toBe('YEARS');
    expect(roomReasonOf(base, needs, [rule(['x'])], 'kem')).toBe('LOCK');
    // A room with exactly as many seats as pupils has enough of them: the kind is what it lacks.
    expect(roomReasonOf({ ...base, capacity: 30, roomTypeId: 'klass' }, needs, [], 'kem')).toBe('TYPE');
    expect(roomReasonOf(base, needs, [rule(['r'])], 'kem')).toBeNull();
    expect(roomReasonOf(base, needs, [], 'kem')).toBeNull();
  });
});

describe('roomNotAllowed: the refusal of a request that names a room the generator would not use', () => {
  it('is a 400 for a moved lesson and a 409 for a lay, with the same code, the room, the reason, and the lesson when it is one', () => {
    const moved = roomNotAllowed('r1', 'YEARS', 'l1');
    expect(moved.getStatus()).toBe(400);
    expect(moved.getResponse()).toMatchObject({
      message: 'Salen passar inte lektionen (platser, typ, årskurser eller skolans låsta salar för ämnet).',
      code: 'BOARD_ROOM_NOT_ALLOWED',
      params: { roomId: 'r1', reason: 'YEARS', lessonId: 'l1' },
    });
    // The advice to lay it without a room is a lay's alone (g771b F8).
    expect(JSON.stringify(moved.getResponse())).not.toContain('lägg den utan sal');
    const laid = roomNotAllowed('r1', 'LOCK', undefined, 409);
    expect(laid.getStatus()).toBe(409);
    expect(JSON.stringify(laid.getResponse())).toContain('lägg den utan sal');
    expect((laid.getResponse() as { params: object }).params).toStrictEqual({ roomId: 'r1', reason: 'LOCK' });
  });
});
