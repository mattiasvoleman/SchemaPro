import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import * as projectedRosters from '../year-rollover/projected-rosters';
import { BoardTrayService } from './board-tray.service';

/*
 * ATT LÄGGA (E4): en bricka per lektion en timplanspost har kvar, räknad som Generera räknar (post-demand.ts demandLeftOf), med de lektioner som redan
 * står i grundschemat som svar, de Generera lagt och ingen låst också: det är vad schemaläggaren ser på brädet. Nätet och huvudets tal är samma tal.
 *
 *   - en post på 3 lektioner à 60 min med en låst lektion på sin klass och ämne och ett lagt (fritt) har en bricka kvar;
 *   - en förläggning svarar en lektion, en lektion på parkeringen svarar ingen;
 *   - en delad post har sina brickor per lärare, och en lektion ingen undervisar kan inte läggas;
 *   - en post i ett block läggs med blocket: brickan säger det;
 *   - ingen person nämns: bara id.
 */

const YEAR = '99999999-9999-4999-8999-999999999999';
const G7A = '66666666-6666-4666-8666-666666666666';
const G7B = '77777777-7777-4777-8777-777777777777';
const MATH = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ANNA = '44444444-4444-4444-8444-444444444444';
const BO = '55555555-5555-4555-8555-555555555555';
const POST_MATH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const POST_KEM = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const POST_BLOCK = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const BLOCK = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
type Row = Record<string, unknown>;

const post = (over: Row = {}): Row => ({
  id: POST_MATH,
  studentGroupId: G7A,
  subjectId: MATH,
  teacherId: ANNA,
  coTeacherId: null,
  lessonsPerWeek: 3,
  minutesPerLesson: 60,
  lessonLengths: [],
  recurrence: 'ALL_WEEKS',
  blockId: null,
  startDate: null,
  endDate: null,
  minutesBefore: 0,
  minutesAfter: 0,
  shares: [],
  ...over,
});

const lesson = (over: Row = {}): Row => ({
  id: 'l-1',
  dayOfWeek: 1,
  startTime: time('08:00'),
  endTime: time('09:00'),
  studentGroupId: G7A,
  subjectId: MATH,
  teacherId: ANNA,
  coTeacherId: null,
  roomId: null,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: false,
  isGenerated: false,
  extraGroups: [],
  ...over,
});

describe('BoardTrayService: Att lägga', () => {
  let service: BoardTrayService;
  let tx: TxMock;
  let posts: Row[];
  let lessons: Row[];
  let rows: Row[];

  beforeEach(() => {
    tx = createTxMock();
    service = new BoardTrayService(createPrismaMock(tx) as unknown as PrismaService, {} as never);
    posts = [post()];
    lessons = [];
    rows = [];
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR });
    tx['teachingRequirement']!['findMany']!.mockImplementation(async () => posts);
    tx['teachingRequirementPlacement']!['findMany']!.mockImplementation(async () => rows);
    tx['masterLesson']!['findMany']!.mockImplementation(async () => lessons);
    tx['teachingBlock']!['findMany']!.mockResolvedValue([]);
  });

  it('says a lesson per lesson a post has none for, longest first, and where the post is and whose it is by id', async () => {
    posts = [post({ lessonsPerWeek: 2, minutesPerLesson: 60, lessonLengths: [60, 90] })];
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.bricks.map((brick) => [brick.postId, brick.minutes, brick.teacherId])).toEqual([
      [POST_MATH, 90, ANNA],
      [POST_MATH, 60, ANNA],
    ]);
    expect(tray.bricks[0]).toMatchObject({ studentGroupId: G7A, subjectId: MATH, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, blockId: null, cannotPlace: null, possibleTimes: null });
    expect(JSON.stringify(tray)).not.toMatch(/firstName|lastName|email/);
  });

  it('counts the lessons the grundschema already holds as laid, the ones Generera laid and nobody locked too, and the others as bricks', async () => {
    lessons = [lesson({ id: 'hand', isLocked: true }), lesson({ id: 'machine', isGenerated: true, startTime: time('10:00'), endTime: time('11:00') })];
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.bricks).toHaveLength(1);
    expect(tray.tally).toMatchObject({ lessons: 3, laid: 2, left: 1 });
  });

  it('does not count a lesson on the tray (it occupies nothing) and asks for exactly what stands on the grundschema, no arm of what Generera keeps', async () => {
    await service.trayOfYear(YEAR, undefined, testUser());
    const where = (tx['masterLesson']!['findMany']!.mock.calls[0]![0] as { where: Row }).where;
    // Exactly this: the mocked read below answers whatever it is asked, so only the question itself says that a lesson Generera laid and
    // nobody locked is read at all (an `OR: PRESERVED_FROM_REGENERATION` beside these keys would drop it, and no row of this spec would notice).
    expect(where).toEqual({ academicYearId: YEAR, isParked: false, fromPlacement: false });
  });

  it('lists the förläggningar no lesson stands for in the route’s answer alone, and asks nothing more in a year with none', async () => {
    const without = await service.trayOfYear(YEAR, undefined, testUser());
    expect(without).not.toHaveProperty('placed');
    expect(tx.$queryRaw).not.toHaveBeenCalled();

    rows = [{ id: 'r-1', requirementId: POST_MATH, dayOfWeek: 1, startTime: time('08:00'), minutes: 60, roomId: null, recurrence: 'ALL_WEEKS', teacherId: ANNA, room: null }];
    tx.$queryRaw.mockResolvedValue([
      { kind: 'P', id: 'r-1', dayOfWeek: 1, startTime: time('08:00'), endTime: null, minutes: 60, recurrence: 'ALL_WEEKS', studentGroupId: G7A, subjectId: MATH, teacherId: ANNA, coTeacherId: null, startDate: null, endDate: null, low: 1, high: null, numbering: null, roomId: null, subjectName: 'Matematik', groupName: '7A', postId: POST_MATH, blockId: null },
    ]);
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.placed?.map((card) => [card.id, card.postId, card.studentGroupId, card.moved])).toEqual([['row:r-1', POST_MATH, G7A, false]]);
    // A class asked for does not narrow the cards: the board draws them in every view, a teacher's and a room's too.
    expect((await service.trayOfYear(YEAR, G7B, testUser())).placed?.map((card) => card.studentGroupId)).toEqual([G7A]);

    // The read the fill makes under its own locks asks for no cards, and sends no statement for them.
    tx.$queryRaw.mockClear();
    expect(await service.trayIn(tx as never, YEAR, undefined)).not.toHaveProperty('placed');
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('counts a samläst lesson as laid for both classes’ posts, and one brick fewer of each (samläsning)', async () => {
    posts = [post({ lessonsPerWeek: 2 }), post({ id: POST_KEM, studentGroupId: G7B, lessonsPerWeek: 2 })];
    lessons = [lesson({ id: 'shared', isLocked: true, extraGroups: [{ studentGroupId: G7B }] })];
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.bricks.map((brick) => brick.studentGroupId).sort()).toEqual([G7A, G7B].sort());
    expect(tray.tally).toMatchObject({ lessons: 4, laid: 2, left: 2 });
  });

  it('counts a lesson written from a förläggning and opened to a second class by its row for its own class, and by itself for the other', async () => {
    posts = [post({ lessonsPerWeek: 1 }), post({ id: POST_KEM, studentGroupId: G7B, lessonsPerWeek: 1 })];
    rows = [{ id: 'r-1', requirementId: POST_MATH, dayOfWeek: 1, startTime: time('08:00'), minutes: 60, roomId: null, recurrence: 'ALL_WEEKS', teacherId: ANNA, room: null }];
    // The tray reads the standing lessons without the ones written from a förläggning, and those aside.
    tx['masterLesson']!['findMany']!.mockImplementation(async ({ where }: { where: Row }) =>
      where['fromPlacement'] === false ? [] : [lesson({ id: 'written', isLocked: true, isGenerated: true, fromPlacement: true, isParked: false, extraGroups: [{ studentGroupId: G7B }] })],
    );
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.bricks).toEqual([]);
    expect(tray.tally).toMatchObject({ lessons: 2, laid: 1, placedByRow: 1, left: 0 });
  });

  it('reads the cards of a year whose förläggningar are all of blocks', async () => {
    tx['teachingBlock']!['findMany']!.mockResolvedValue([{ id: 'b-1', name: 'Språkval', sameTimesAsBlockId: null, sameTimes: [], requirements: [], placements: [] }]);
    tx.$queryRaw.mockResolvedValue([
      { kind: 'P', id: 'bp-1', dayOfWeek: 1, startTime: time('08:00'), endTime: null, minutes: 60, recurrence: 'ALL_WEEKS', studentGroupId: G7A, subjectId: MATH, teacherId: ANNA, coTeacherId: null, startDate: null, endDate: null, low: 1, high: null, numbering: null, roomId: null, subjectName: 'Matematik', groupName: '7A', postId: POST_MATH, blockId: 'b-1' },
    ]);
    expect((await service.trayOfYear(YEAR, undefined, testUser())).placed?.map((card) => card.blockId)).toEqual(['b-1']);
  });

  it('lets a förläggning answer a lesson: it is placed, and no brick is left for it', async () => {
    rows = [{ id: 'r-1', requirementId: POST_MATH, dayOfWeek: 2, startTime: time('09:00'), minutes: 60, roomId: null, recurrence: 'ALL_WEEKS', teacherId: ANNA, room: null }];
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.bricks).toHaveLength(2);
    expect(tray.tally).toMatchObject({ lessons: 3, laid: 0, placedByRow: 1, left: 2 });
  });

  it('gives the bricks of a shared post per teacher, and marks a lesson nobody teaches as one that cannot be placed', async () => {
    posts = [post({ teacherId: ANNA, lessonsPerWeek: 3, minutesPerLesson: 40, shares: [{ teacherId: ANNA, lessons: 2, minutes: 40 }, { teacherId: null, lessons: 1, minutes: 40 }] })];
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    const byTeacher = tray.bricks.map((brick) => [brick.teacherId, brick.cannotPlace]).sort();
    expect(byTeacher).toEqual([[null, 'NO_TEACHER'], [ANNA, null], [ANNA, null]]);
  });

  it('counts the half before a handover as the successor’s share, and without the row as somebody else’s lesson (V2b1)', async () => {
    // Cilla had one of the two lessons until the date and Bo from it: the share is Bo's now, and Cilla's lesson was cut in two.
    const CILLA = '12121212-1212-4121-8121-121212121212';
    lessons = [
      lesson({ id: 'before', teacherId: CILLA, endDate: new Date('2026-11-01T00:00:00.000Z') }),
      lesson({ id: 'after', teacherId: BO, startDate: new Date('2026-11-02T00:00:00.000Z') }),
    ];
    tx['teacherHandoverPost']!['findMany']!.mockResolvedValue([
      {
        requirementId: POST_MATH,
        fromDate: new Date('2026-11-02T00:00:00.000Z'),
        fromTeacherId: CILLA,
        toTeacherId: BO,
        beforeTeacherId: ANNA,
        beforeCoTeacherId: null,
        shares: [{ teacherId: CILLA, lessons: 1, minutes: 60 }],
      },
    ]);
    const shared = (handoverPosts: number) => [post({ lessonsPerWeek: 2, shares: [{ teacherId: BO, lessons: 1, minutes: 60 }], _count: { handoverPosts } })];
    const teachers = async () => (await service.trayOfYear(YEAR, undefined, testUser())).bricks.map((brick) => brick.teacherId);
    // Without the row the lesson is nobody's the post names, so it answers Anna's lesson and Bo's is the one left.
    posts = shared(0);
    expect(await teachers()).toEqual([BO]);
    posts = shared(1);
    expect(await teachers()).toEqual([ANNA]);
  });

  it('says a lesson of a post in a parallel block is the block\'s: it is placed with the block', async () => {
    posts = [post({ id: POST_BLOCK, subjectId: KEM, blockId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', lessonsPerWeek: 1, shares: [] })];
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.bricks).toEqual([expect.objectContaining({ blockId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', cannotPlace: 'BLOCK' })]);
  });

  it('shows the bricks of one class when asked for it and the whole year\'s tally all the same', async () => {
    posts = [post(), post({ id: POST_KEM, studentGroupId: G7B, subjectId: KEM, lessonsPerWeek: 2 })];
    const one = await service.trayOfYear(YEAR, G7B, testUser());
    expect(one.bricks.every((brick) => brick.studentGroupId === G7B)).toBe(true);
    expect(one.bricks).toHaveLength(2);
    expect(one.tally).toMatchObject({ lessons: 5, laid: 0, left: 5 });
    expect(one.groups).toEqual(expect.arrayContaining([{ studentGroupId: G7A, left: 3 }, { studentGroupId: G7B, left: 2 }]));
  });

  it('is a 404 for a year that is not the school\'s', async () => {
    tx['academicYear']!['findUnique']!.mockResolvedValue(null);
    await expect(service.trayOfYear(YEAR, undefined, testUser())).rejects.toBeInstanceOf(NotFoundException);
  });

  it('is sorted the same whatever order the database answered in, so that a brick keeps its place from one read to the next', async () => {
    posts = [post({ id: POST_KEM, subjectId: KEM, lessonsPerWeek: 1, minutesPerLesson: 60 }), post({ lessonsPerWeek: 1, minutesPerLesson: 60 })];
    const first = (await service.trayOfYear(YEAR, undefined, testUser())).bricks.map((brick) => `${brick.postId}#${brick.nth}`);
    posts = [...posts].reverse();
    const second = (await service.trayOfYear(YEAR, undefined, testUser())).bricks.map((brick) => `${brick.postId}#${brick.nth}`);
    expect(second).toEqual(first);
  });

  it('gives a brick the weeks its post runs, which the lesson inherits, and a lesson that does not run them answers none', async () => {
    posts = [post({ recurrence: 'ODD_WEEKS', startDate: new Date('2098-08-16T00:00:00.000Z'), endDate: new Date('2098-12-19T00:00:00.000Z'), lessonsPerWeek: 2 })];
    lessons = [lesson({ id: 'every-week', isLocked: true })];
    const none = await service.trayOfYear(YEAR, undefined, testUser());
    expect(none.bricks).toHaveLength(2);
    expect(none.bricks.every((brick) => brick.recurrence === 'ODD_WEEKS' && brick.startDate === '2098-08-16' && brick.endDate === '2098-12-19')).toBe(true);
    expect(none.tally).toMatchObject({ laid: 0, left: 2 });
    lessons = [lesson({ id: 'odd', isLocked: true, recurrence: 'ODD_WEEKS', startDate: new Date('2098-08-16T00:00:00.000Z'), endDate: new Date('2098-12-19T00:00:00.000Z') })];
    const one = await service.trayOfYear(YEAR, undefined, testUser());
    expect(one.bricks).toHaveLength(1);
    expect(one.tally).toMatchObject({ laid: 1, left: 1 });
  });

  it('numbers the bricks of a part from 1, the ones that are left', async () => {
    lessons = [lesson({ id: 'hand', isLocked: true })];
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.bricks.map((brick) => brick.nth)).toEqual([1, 2]);
  });

  it('lists every class that has a post, the answered ones with 0 left, in a fixed order', async () => {
    posts = [post({ id: POST_KEM, studentGroupId: G7B, subjectId: KEM, lessonsPerWeek: 1 }), post()];
    lessons = [lesson({ id: 'kem', studentGroupId: G7B, subjectId: KEM, isLocked: true })];
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.groups).toEqual([{ studentGroupId: G7A, left: 3 }, { studentGroupId: G7B, left: 0 }]);
  });

  it('lets a lesson of a parallel block that is placed answer one lesson of each member, as the week of förläggningar does', async () => {
    const member = (id: string, groupId: string) => post({ id, studentGroupId: groupId, subjectId: KEM, blockId: BLOCK, lessonsPerWeek: 3 });
    posts = [member(POST_BLOCK, G7A), member(POST_KEM, G7B)];
    tx['teachingBlock']!['findMany']!.mockResolvedValue([
      {
        id: BLOCK,
        name: 'Språkval',
        sameTimesAsBlockId: null,
        sameTimes: [],
        requirements: posts.map((entry) => ({ ...entry, shares: [] })),
        placements: [{ id: 'bp-1', dayOfWeek: 2, startTime: time('10:00'), minutes: 60, recurrence: 'ALL_WEEKS', updatedAt: new Date('2026-11-13T08:00:00.000Z'), rooms: [] }],
      },
    ]);
    const tray = await service.trayOfYear(YEAR, undefined, testUser());
    expect(tray.bricks).toHaveLength(4);
    expect(tray.bricks.every((brick) => brick.blockId === BLOCK && brick.cannotPlace === 'BLOCK')).toBe(true);
    expect(tray.tally).toMatchObject({ lessons: 6, placedByRow: 2, left: 4 });
    // A block with förläggningar is the generation's: no card of it is the fill's (E7c).
    expect(tray.bricks.every((brick) => brick.card === undefined)).toBe(true);
  });

  it('marks the bricks of a block the fill can lay with the card each is in, and none on one class\'s tray (E7c)', async () => {
    const member = (id: string, groupId: string) => post({ id, studentGroupId: groupId, subjectId: KEM, blockId: BLOCK, lessonsPerWeek: 2 });
    posts = [member(POST_BLOCK, G7A), member(POST_KEM, G7B)];
    tx['teachingBlock']!['findMany']!.mockResolvedValue([{ id: BLOCK, name: 'Språkval', sameTimesAsBlockId: null, sameTimes: [], requirements: posts.map((entry) => ({ ...entry, shares: [] })), placements: [] }]);
    const whole = await service.trayOfYear(YEAR, undefined, testUser());
    const cards = new Map<number, string[]>();
    for (const brick of whole.bricks) cards.set(brick.card!, [...(cards.get(brick.card!) ?? []), brick.studentGroupId]);
    expect([...cards.keys()].sort()).toEqual([0, 1]);
    expect([...cards.values()].map((groups) => groups.sort())).toEqual([
      [G7A, G7B],
      [G7A, G7B],
    ]);
    const ofClass = await service.trayOfYear(YEAR, G7A, testUser());
    expect(ofClass.bricks.map((brick) => brick.card)).toEqual([undefined, undefined]);
  });

  // The write a Ta in shares with a single lay. A Ta in that moves lessons counts "Max lektioner per dag" over the finished week itself: told so by the flag, or the judge counts the day with a
  // lesson that is about to leave it and refuses what the board proposed.
  it('hands the hand edit\'s write the caller\'s own count of the day maximum, for a new lesson and for one laid back from the tray, and only with a proposal', async () => {
    const written = { id: 'laid', warnings: [] };
    const masters = { createIn: jest.fn(async () => written), updateIn: jest.fn(async () => written) };
    const writer = new BoardTrayService(createPrismaMock(tx) as unknown as PrismaService, masters as never);
    const brick = { studentGroupId: G7A, subjectId: MATH, teacherId: ANNA, coTeacherId: null, minutes: 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null } as never;
    const place = { academicYearId: YEAR, postId: POST_MATH, dayOfWeek: 2, startTime: '10:00', roomId: null, ownLessonIds: new Set(['parked-1']) };
    for (const [how, lessonId] of [['createIn', undefined], ['updateIn', 'parked-1']] as const) {
      for (const flags of [{ proposal: true, capByCaller: true }, { proposal: true }, { capByCaller: true }]) {
        await writer.writeBrick(tx as never, brick, { ...place, ...flags, ...(lessonId ? { lessonId } : {}) }, testUser());
      }
      // createIn(tx, dto, user, options); updateIn(tx, id, dto, user, told, options).
      expect(masters[how].mock.calls.map((call: unknown[]) => call[how === 'createIn' ? 3 : 5])).toEqual([{ proposal: true, capByCaller: true }, { proposal: true }, undefined]);
    }
  });

  // A swap that lays a lesson from the tray tells its teachers once for the whole swap: the list it gives goes on to the write (LessonWriteOptions.taughtByCaller).
  it('hands the caller\'s list for the lessons\' teachers on to the write, for a new lesson and for one laid back from the tray', async () => {
    const written = { id: 'laid', warnings: [] };
    const masters = { createIn: jest.fn(async () => written), updateIn: jest.fn(async () => written) };
    const writer = new BoardTrayService(createPrismaMock(tx) as unknown as PrismaService, masters as never);
    const brick = { studentGroupId: G7A, subjectId: MATH, teacherId: ANNA, coTeacherId: null, minutes: 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null } as never;
    const taught: never[] = [];
    const place = { academicYearId: YEAR, postId: POST_MATH, dayOfWeek: 2, startTime: '10:00', roomId: null, ownLessonIds: new Set(['parked-1']), proposal: true, taught };
    await writer.writeBrick(tx as never, brick, place, testUser());
    await writer.writeBrick(tx as never, brick, { ...place, lessonId: 'parked-1' }, testUser());
    const created = (masters.createIn.mock.calls as unknown[][])[0]![3] as { taughtByCaller?: unknown };
    const laidBack = (masters.updateIn.mock.calls as unknown[][])[0]![5] as { taughtByCaller?: unknown };
    expect(created.taughtByCaller).toBe(taught);
    expect(laidBack.taughtByCaller).toBe(taught);
  });

  describe("the years of each group's pupils, by the rule a year of Lägg det som går is asked by (E15b)", () => {
    const MA71 = '12121212-1212-4212-8212-121212121212';
    const PIA = '13131313-1313-4313-8313-131313131313';
    const OLLE = '14141414-1414-4414-8414-141414141414';
    const homes = [
      { id: PIA, studentGroupId: G7A },
      { id: OLLE, studentGroupId: G7B },
    ];
    const ASKED = { withGrades: true };
    const ids = (filter: unknown): string[] => (typeof filter === 'string' ? [filter] : (filter as { in: string[] }).in);
    const school = (yearOfSecondClass: number, members: string[]): void => {
      posts = [post(), post({ id: POST_KEM, studentGroupId: MA71, subjectId: KEM, lessonsPerWeek: 2 })];
      tx['studentGroup']!['findMany']!.mockResolvedValue([
        { id: G7A, gradeLevel: 7, halfOfId: null },
        { id: G7B, gradeLevel: yearOfSecondClass, halfOfId: null },
        // A teaching group has no year of its own (the demo school's Ma71).
        { id: MA71, gradeLevel: null, halfOfId: null },
      ]);
      tx['user']!['findMany']!.mockImplementation(async ({ where }: { where: { id?: unknown; studentGroupId?: unknown } }) =>
        homes.filter((row) => (where.id !== undefined ? ids(where.id).includes(row.id) : ids(where.studentGroupId).includes(row.studentGroupId))),
      );
      tx['studentGroupMember']!['findMany']!.mockResolvedValue(members.map((studentId) => ({ studentId, studentGroupId: MA71 })));
    };
    const spanOf = async (groupId: string) => (await service.trayOfYear(YEAR, undefined, testUser(), ASKED)).groups.find((group) => group.studentGroupId === groupId);

    it('reads no class list, and sends no years, for a read that does not ask for them (the tray panel, after every brick laid)', async () => {
      school(7, [PIA, OLLE]);
      const basis = jest.spyOn(projectedRosters, 'rostersOfYear');
      const tray = await service.trayOfYear(YEAR, undefined, testUser());
      expect(tray.groups).toEqual([{ studentGroupId: MA71, left: 2 }, { studentGroupId: G7A, left: 3 }].sort((a, b) => (a.studentGroupId < b.studentGroupId ? -1 : 1)));
      expect(basis).not.toHaveBeenCalled();
      expect(tx['studentGroup']!['findMany']).not.toHaveBeenCalled();
      expect(tx['studentGroupMember']!['findMany']).not.toHaveBeenCalled();
      basis.mockRestore();
    });

    it("counts a teaching group with no year in its members' classes' year", async () => {
      school(7, [PIA, OLLE]);
      expect(await spanOf(MA71)).toEqual({ studentGroupId: MA71, left: 2, gradeSpan: { min: 7, max: 7 } });
      expect(await spanOf(G7A)).toEqual({ studentGroupId: G7A, left: 3, gradeSpan: { min: 7, max: 7 } });
    });

    it('counts a group with pupils from two years in both', async () => {
      school(8, [PIA, OLLE]);
      expect((await spanOf(MA71))!.gradeSpan).toEqual({ min: 7, max: 8 });
    });

    it('says no year for a group with neither members nor a year of its own', async () => {
      school(7, []);
      expect((await spanOf(MA71))!.gradeSpan).toBeNull();
    });

    it('is not refused for a year whose class lists cannot be counted yet, and says no years', async () => {
      school(7, [PIA]);
      const refused = jest.spyOn(projectedRosters, 'rostersOfYear').mockRejectedValue(new ConflictException('inte aktiverat'));
      const tray = await service.trayOfYear(YEAR, undefined, testUser(), ASKED);
      expect(tray.bricks).toHaveLength(5);
      expect(tray.groups.map((group) => group.gradeSpan)).toEqual([undefined, undefined]);
      refused.mockRestore();
    });

    it("passes on any other refusal of the class lists", async () => {
      school(7, [PIA]);
      const refused = jest.spyOn(projectedRosters, 'rostersOfYear').mockRejectedValue(new ForbiddenException('bara personal'));
      await expect(service.trayOfYear(YEAR, undefined, testUser(), ASKED)).rejects.toThrow(ForbiddenException);
      refused.mockRestore();
    });
  });
});
