import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import { BoardTrayService } from './board-tray.service';

/*
 * EN PARKERAD LEKTION ÄR EN BRICKA BARA OM DEN, TILLBAKALAGD, SVARAR POSTEN (granskaren g490).
 *
 * Läsningen tar en parkerad lektion för postens egen om klass, ämne, lärare och längd stämmer. Men en lektion som läggs tillbaka räknas av postens
 * antal bara om dess veckor omsluter postens (lockCoversDemand, som antalet läser en stående lektion). En parkerad lektion för alla veckor bredvid en
 * post för ojämna veckor lades tillbaka som sig själv och svarade ingenting av posten: efter läggningen visade facket samma bricka igen.
 */

const YEAR = '99999999-9999-4999-8999-999999999999';
const G7A = '66666666-6666-4666-8666-666666666666';
const MATH = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ANNA = '44444444-4444-4444-8444-444444444444';
const POST = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
type Row = Record<string, unknown>;

const post = (over: Row = {}): Row => ({
  id: POST,
  studentGroupId: G7A,
  subjectId: MATH,
  teacherId: ANNA,
  coTeacherId: null,
  lessonsPerWeek: 2,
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

const parked = (over: Row = {}): Row => ({
  id: 'parked-1',
  dayOfWeek: 1,
  startTime: time('13:00'),
  endTime: time('14:00'),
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
  isParked: true,
  fromPlacement: false,
  extraGroups: [],
  ...over,
});

describe('BoardTrayService: a parked lesson is a brick only when, laid back, it answers the post', () => {
  let service: BoardTrayService;
  let tx: TxMock;
  let posts: Row[];
  let aside: Row[];

  beforeEach(() => {
    tx = createTxMock();
    service = new BoardTrayService(createPrismaMock(tx) as unknown as PrismaService, {} as never);
    posts = [post()];
    aside = [];
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR });
    tx['teachingRequirement']!['findMany']!.mockImplementation(async () => posts);
    tx['teachingRequirementPlacement']!['findMany']!.mockResolvedValue([]);
    tx['masterLesson']!['findMany']!.mockImplementation(async (query: { where: { OR?: unknown } }) => (query.where.OR ? aside : []));
    tx['teachingBlock']!['findMany']!.mockResolvedValue([]);
  });

  const lessonIds = async (): Promise<Array<string | null>> => (await service.trayOfYear(YEAR, undefined, testUser())).bricks.map((brick) => brick.lessonId);

  it('names a parked lesson of the same weeks as the post\'s brick (the case that already held)', async () => {
    aside = [parked()];
    expect(await lessonIds()).toEqual(['parked-1', null]);
  });

  it('does not name a parked lesson of every week as the brick of a post of odd weeks: laid back it would answer none of the post', async () => {
    posts = [post({ recurrence: 'ODD_WEEKS' })];
    aside = [parked({ recurrence: 'ALL_WEEKS' })];
    expect(await lessonIds()).toEqual([null, null]);
  });

  it('does not name a parked lesson whose dates fall inside the post\'s term: the lesson would not run the whole of it', async () => {
    posts = [post({ startDate: new Date('2027-01-11T00:00:00.000Z'), endDate: new Date('2027-06-11T00:00:00.000Z') })];
    aside = [parked({ startDate: new Date('2027-02-01T00:00:00.000Z'), endDate: new Date('2027-03-01T00:00:00.000Z') })];
    expect(await lessonIds()).toEqual([null, null]);
  });

  it('names a parked lesson whose dates enclose the post\'s term', async () => {
    posts = [post({ startDate: new Date('2027-01-11T00:00:00.000Z'), endDate: new Date('2027-06-11T00:00:00.000Z') })];
    aside = [parked({ startDate: new Date('2027-01-01T00:00:00.000Z'), endDate: new Date('2027-06-30T00:00:00.000Z') })];
    expect(await lessonIds()).toEqual(['parked-1', null]);
  });
});

/*
 * EN PARKERAD SAMLÄST LEKTION RÄKNAS FÖR VARJE KLASS (samläsning, del 2). Den är en bricka, under klassen den ligger under; den andra klassens post ber om en bricka mindre och får en rad om den.
 */
describe('BoardTrayService: a parked lesson two classes sit', () => {
  const G7B = '77777777-7777-4777-8777-777777777777';
  const POST_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const BO = '55555555-5555-4555-8555-555555555555';
  let service: BoardTrayService;
  let tx: TxMock;
  let posts: Row[];
  let standing: Row[];
  let aside: Row[];
  const shared = (over: Row = {}) => parked({ extraGroups: [{ studentGroupId: G7B }], ...over });

  beforeEach(() => {
    tx = createTxMock();
    service = new BoardTrayService(createPrismaMock(tx) as unknown as PrismaService, {} as never);
    posts = [post(), post({ id: POST_B, studentGroupId: G7B, teacherId: BO })];
    standing = [];
    aside = [shared()];
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR });
    tx['teachingRequirement']!['findMany']!.mockImplementation(async () => posts);
    tx['teachingRequirementPlacement']!['findMany']!.mockResolvedValue([]);
    tx['masterLesson']!['findMany']!.mockImplementation(async (query: { where: { OR?: unknown } }) => (query.where.OR ? aside : standing));
    tx['teachingBlock']!['findMany']!.mockResolvedValue([]);
  });

  const tray = (groupId?: string) => service.trayOfYear(YEAR, groupId, testUser());
  const bricksBy = async (groupId?: string) => (await tray(groupId)).bricks.map((brick) => [brick.studentGroupId, brick.lessonId]);

  it('is one brick under its own class, one brick fewer for the other class and one to lay less in all', async () => {
    const read = await tray();

    expect(read.bricks.map((brick) => [brick.studentGroupId, brick.lessonId]).sort()).toEqual([[G7A, 'parked-1'], [G7A, null], [G7B, null]].sort());
    expect(read.waiting).toEqual([{ postId: POST_B, studentGroupId: G7B, subjectId: MATH, underGroupId: G7A, lessonId: 'parked-1', minutes: 60 }]);
    // Each post still lacks two, and three lessons are to be laid: the shared one once.
    expect(read.tally).toMatchObject({ lessons: 4, laid: 0, left: 3 });
    expect(read.groups.map((group) => group.left)).toEqual([2, 2]);
  });

  it('says it in the other class’s own tray, where the class has a brick and a line', async () => {
    const read = await tray(G7B);

    expect(read.bricks.map((brick) => brick.lessonId)).toEqual([null]);
    expect(read.waiting?.map((entry) => entry.underGroupId)).toEqual([G7A]);
    await expect(bricksBy(G7A)).resolves.toEqual([[G7A, 'parked-1'], [G7A, null]]);
    await expect(tray(G7A)).resolves.not.toHaveProperty('waiting');
  });

  it('counts for nothing where its own class has no lesson left, so that nobody is told to wait for a lesson no brick will lay', async () => {
    standing = [2, 3].map((dayOfWeek) => parked({ id: `own-${dayOfWeek}`, isParked: false, isLocked: true, dayOfWeek }));
    const read = await tray();

    expect(read.bricks.map((brick) => [brick.studentGroupId, brick.lessonId])).toEqual([[G7B, null], [G7B, null]]);
    expect(read).not.toHaveProperty('waiting');
    expect(read.tally.left).toBe(2);
  });

  it('counts only where laid back it would answer the other post: not in other weeks', async () => {
    aside = [shared({ recurrence: 'ODD_WEEKS' })];
    const read = await tray();

    expect(read).not.toHaveProperty('waiting');
  });

  it('takes the place of one brick and no more for each such lesson', async () => {
    posts = [post({ lessonsPerWeek: 1 }), post({ id: POST_B, studentGroupId: G7B, teacherId: BO, lessonsPerWeek: 1 })];
    aside = [shared(), shared({ id: 'parked-2', dayOfWeek: 2 })];
    const read = await tray();

    expect(read.bricks.map((brick) => [brick.studentGroupId, brick.lessonId])).toEqual([[G7A, 'parked-1']]);
    expect(read.waiting?.map((entry) => entry.lessonId)).toEqual(['parked-1']);
    expect(read.tally.left).toBe(1);
  });

  it('takes nothing from a post whose own lessons on the tray are all it lacks: its own brick stands, and the figure is the bricks', async () => {
    posts = [post(), post({ id: POST_B, studentGroupId: G7B, teacherId: BO, lessonsPerWeek: 1 })];
    aside = [shared(), parked({ id: 'parked-b', studentGroupId: G7B, teacherId: BO, dayOfWeek: 3 })];
    const read = await tray();

    expect(read).not.toHaveProperty('waiting');
    expect(read.bricks.filter((brick) => brick.studentGroupId === G7B).map((brick) => brick.lessonId)).toEqual(['parked-b']);
    expect(read.tally.left).toBe(read.bricks.length);
  });

  it('takes the other teacher’s lesson of a shared post when its own teacher’s is already a brick on the tray', async () => {
    const CARIN = '88888888-8888-4888-8888-888888888888';
    posts = [post({ teacherId: BO }), post({ id: POST_B, studentGroupId: G7B, teacherId: BO, shares: [{ teacherId: CARIN, lessons: 1, minutes: 60 }] })];
    aside = [shared({ teacherId: BO }), parked({ id: 'parked-b', studentGroupId: G7B, teacherId: BO, dayOfWeek: 3 })];
    const read = await tray();

    // 7B lacks two: its own parked lesson is one brick, the shared one is the other. No third.
    expect(read.bricks.filter((brick) => brick.studentGroupId === G7B).map((brick) => brick.lessonId)).toEqual(['parked-b']);
    expect(read.waiting?.map((entry) => entry.lessonId)).toEqual(['parked-1']);
  });

  // Two lessons of two other classes' posts into the same post: the second is counted on top of the first.
  it('takes one brick for one lacking lesson where two other classes each have one of theirs on the tray', async () => {
    const G7C = '12121212-1212-4121-8121-121212121212';
    posts = [post({ lessonsPerWeek: 1 }), post({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', studentGroupId: G7C, lessonsPerWeek: 1 }), post({ id: POST_B, studentGroupId: G7B, teacherId: BO, lessonsPerWeek: 1 })];
    aside = [shared(), shared({ id: 'parked-3', studentGroupId: G7C, dayOfWeek: 3 })];
    const read = await tray();

    expect(read.waiting?.map((entry) => entry.lessonId)).toEqual(['parked-1']);
    expect(read.tally.left).toBe(2);
  });

  it('says nothing of a post that is laid with its block: its brick is the block’s', async () => {
    posts = [post(), post({ id: POST_B, studentGroupId: G7B, teacherId: BO, blockId: 'abababab-abab-4bab-8bab-abababababab' })];
    const read = await tray();

    expect(read).not.toHaveProperty('waiting');
    expect(read.tally.left).toBe(4);
  });

  // A brick that no button lays makes nobody wait: the other class would wait for ever, so it asks its own.
  it('asks its own brick where the shared lesson is of a teacherless part of a shared post, which no button lays', async () => {
    const CARIN = '88888888-8888-4888-8888-888888888888';
    posts = [post({ teacherId: null, shares: [{ teacherId: CARIN, lessons: 1, minutes: 60 }] }), post({ id: POST_B, studentGroupId: G7B, teacherId: BO, lessonsPerWeek: 1 })];
    aside = [shared({ teacherId: null })];
    const read = await tray();

    expect(read.bricks.find((brick) => brick.lessonId === 'parked-1')).toMatchObject({ studentGroupId: G7A, cannotPlace: 'NO_TEACHER' });
    expect(read).not.toHaveProperty('waiting');
    expect(read.bricks.filter((brick) => brick.studentGroupId === G7B).map((brick) => brick.lessonId)).toEqual([null]);
  });

  const BLOCK = 'abababab-abab-4bab-8bab-abababababab';
  const blockOfOne = (over: Row = {}): Row => ({ id: BLOCK, name: 'Språkval', sameTimesAsBlockId: null, sameTimes: [], placements: [], requirements: [post({ blockId: BLOCK })], ...over });

  it('asks its own brick where the shared lesson is of a block that no card can be made of', async () => {
    posts = [post({ blockId: BLOCK }), post({ id: POST_B, studentGroupId: G7B, teacherId: BO })];
    // It takes another block's times: the generation places it, and no card does.
    tx['teachingBlock']!['findMany']!.mockResolvedValue([blockOfOne({ sameTimesAsBlockId: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd' })]);
    const read = await tray();

    expect(read).not.toHaveProperty('waiting');
    expect(read.bricks.filter((brick) => brick.studentGroupId === G7B).map((brick) => brick.lessonId)).toEqual([null, null]);
    expect(await tray(G7B)).not.toHaveProperty('waiting');
  });

  it('waits for a block’s lesson that a card lays, in the class’s own tray as in the school’s', async () => {
    posts = [post({ blockId: BLOCK }), post({ id: POST_B, studentGroupId: G7B, teacherId: BO })];
    tx['teachingBlock']!['findMany']!.mockResolvedValue([blockOfOne()]);
    const read = await tray();

    expect(read.bricks.find((brick) => brick.lessonId === 'parked-1')).toHaveProperty('card');
    expect(read.waiting?.map((entry) => entry.lessonId)).toEqual(['parked-1']);
    expect((await tray(G7B)).waiting?.map((entry) => entry.lessonId)).toEqual(['parked-1']);
  });
});
