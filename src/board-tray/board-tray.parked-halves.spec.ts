import { createHash } from 'node:crypto';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import type { PrismaService } from '../database/prisma.service';
import { lockYearForGrundschemaEdit } from '../optimization/regeneration-lock';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { lockPostForShares } from '../resources/requirement-shares';
import { BoardTrayService } from './board-tray.service';
import type { LayBrickDto } from './dto/lay-brick.dto';

/*
 * EN HALVA PÅ FACKET ÄR BRICKAN, MED SINA EGNA VECKOR (E6-2b, före webben).
 *
 * En lektion som delats från en vecka är två lektioner som är en (coveringLessons): posten är besvarad medan halvorna mellan sig kör dess veckor. Parkeras en av dem fattas posten en lektion igen,
 * och facket sa "en lektion för hela postens veckor": en ny lektion bredvid halvan som står och halvan som parkerats. Halvan på facket är lektionen som ska läggas: den fullbordar veckorna, med
 * sina egna, och ingenting annat efterfrågas. Gäller bara en halva som, lagd tillbaka, gör att posten en lektion mindre fattas (en lucka mellan halvorna är en vecka utan lektion, och en halva som
 * inte fullbordar något blir kvar på sidans parkering), av postens egen sort (klass, ämne, lärare, längd och paritet), och bara efter de parkerade lektioner som svarar posten ensamma.
 */

jest.mock('../publication/publish-mode', () => ({ ...jest.requireActual('../publication/publish-mode'), enterGrundschemaWrite: jest.fn() }));
jest.mock('../optimization/regeneration-lock', () => ({ ...jest.requireActual('../optimization/regeneration-lock'), lockYearForGrundschemaEdit: jest.fn() }));
jest.mock('../resources/requirement-shares', () => ({ ...jest.requireActual('../resources/requirement-shares'), lockPostForShares: jest.fn() }));

const YEAR = '99999999-9999-4999-8999-999999999999';
const SCHOOL = '33333333-3333-4333-8333-333333333333';
const G7A = '66666666-6666-4666-8666-666666666666';
const MATH = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ANNA = '44444444-4444-4444-8444-444444444444';
const BERIT = '55555555-5555-4555-8555-555555555555';
const POST = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
const day = (value: string | null): Date | null => (value === null ? null : new Date(`${value}T00:00:00.000Z`));
type Row = Record<string, unknown>;

const post = (over: Row = {}): Row => ({
  id: POST,
  academicYearId: YEAR,
  studentGroupId: G7A,
  subjectId: MATH,
  teacherId: ANNA,
  coTeacherId: null,
  lessonsPerWeek: 1,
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

/** A lesson of the post's class and subject, whole or a half by its weeks. */
const lesson = (id: string, from: string | null, to: string | null, over: Row = {}): Row => ({
  id,
  dayOfWeek: 1,
  startTime: time('13:00'),
  endTime: time('14:00'),
  studentGroupId: G7A,
  subjectId: MATH,
  teacherId: ANNA,
  coTeacherId: null,
  roomId: null,
  recurrence: 'ALL_WEEKS',
  startDate: day(from),
  endDate: day(to),
  isLocked: true,
  isGenerated: false,
  isParked: false,
  fromPlacement: false,
  extraGroups: [],
  ...over,
});
const parked = (id: string, from: string | null, to: string | null, over: Row = {}): Row => lesson(id, from, to, { isParked: true, isLocked: false, ...over });

describe('BoardTrayService: a half on the tray is the brick, with its own weeks', () => {
  let service: BoardTrayService;
  let tx: TxMock;
  let masters: { createIn: jest.Mock; updateIn: jest.Mock };
  let posts: Row[];
  let standing: Row[];
  let aside: Row[];

  beforeEach(() => {
    tx = createTxMock();
    masters = { createIn: jest.fn(async () => ({ id: 'laid', isLocked: true, warnings: [] })), updateIn: jest.fn(async () => ({ id: 'moved', isLocked: true, warnings: [] })) };
    service = new BoardTrayService(createPrismaMock(tx) as unknown as PrismaService, masters as unknown as MasterLessonsService);
    posts = [post()];
    standing = [];
    aside = [];
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR, schoolId: SCHOOL });
    tx['teachingRequirement']!['findMany']!.mockImplementation(async () => posts);
    tx['teachingRequirement']!['findUnique']!.mockImplementation(async () => posts[0] ?? null);
    tx['teachingRequirementPlacement']!['findMany']!.mockResolvedValue([]);
    tx['masterLesson']!['findMany']!.mockImplementation(async (query: { where: { OR?: unknown } }) => (query.where.OR ? aside : standing));
    tx['teachingBlock']!['findMany']!.mockResolvedValue([]);
    (enterGrundschemaWrite as jest.Mock).mockReset().mockResolvedValue('DIRECT');
    (lockYearForGrundschemaEdit as jest.Mock).mockReset();
    (lockPostForShares as jest.Mock).mockReset();
  });

  const tray = () => service.trayOfYear(YEAR, undefined, testUser());
  /** Each brick as the page reads it: its lesson and its weeks. */
  const shown = async () => (await tray()).bricks.map((brick) => [brick.lessonId, brick.startDate, brick.endDate, brick.recurrence, brick.nth]);
  const request = (over: Partial<LayBrickDto> = {}): LayBrickDto =>
    ({ academicYearId: YEAR, postId: POST, teacherId: ANNA, minutes: 60, partKey: 'unset', dayOfWeek: 2, startTime: '10:00', roomId: null, ...over }) as LayBrickDto;

  it('shows the half that is set aside as the brick, with its own weeks and no new lesson for the whole of the post\'s', async () => {
    standing = [lesson('a', null, '2026-12-20')];
    aside = [parked('b', '2026-12-21', null)];
    expect(await shown()).toEqual([['b', '2026-12-21', null, 'ALL_WEEKS', 1]]);
    expect((await tray()).tally.left).toBe(1);
  });

  it('shows the same for the first half of a lesson cut twice, and for a half in the middle', async () => {
    standing = [lesson('b', '2026-10-05', '2026-12-20'), lesson('c', '2026-12-21', null)];
    aside = [parked('a', null, '2026-10-04')];
    expect(await shown()).toEqual([['a', null, '2026-10-04', 'ALL_WEEKS', 1]]);
    standing = [lesson('a', null, '2026-10-04'), lesson('c', '2026-12-21', null)];
    aside = [parked('b', '2026-10-05', '2026-12-20')];
    expect(await shown()).toEqual([['b', '2026-10-05', '2026-12-20', 'ALL_WEEKS', 1]]);
  });

  it('shows every half that is set aside when it takes them all to complete the weeks: one brick for each, in the order of their weeks', async () => {
    standing = [lesson('a', null, '2026-10-04')];
    aside = [parked('c', '2026-12-21', null), parked('b', '2026-10-05', '2026-12-20')];
    expect(await shown()).toEqual([
      ['b', '2026-10-05', '2026-12-20', 'ALL_WEEKS', 1],
      ['c', '2026-12-21', null, 'ALL_WEEKS', 2],
    ]);
  });

  it('asks for a new lesson for the post\'s weeks when the halves do not complete them: a gap is a week with no lesson, and the half stays on the parking of the page', async () => {
    standing = [lesson('a', null, '2026-10-04')];
    aside = [parked('c', '2026-12-21', null)];
    expect(await shown()).toEqual([[null, null, null, 'ALL_WEEKS', 1]]);
    // Nothing stands: a half alone is not the post's lesson either.
    standing = [];
    expect(await shown()).toEqual([[null, null, null, 'ALL_WEEKS', 1]]);
  });

  it('names only a half of the part\'s own kind: the same teacher, length and parity', async () => {
    standing = [lesson('a', null, '2026-12-20')];
    for (const over of [{ teacherId: BERIT }, { endTime: time('14:30') }, { recurrence: 'ODD_WEEKS' }, { studentGroupId: 'other' }, { subjectId: 'other' }]) {
      aside = [parked('b', '2026-12-21', null, over)];
      expect((await shown()).map((brick) => brick[0])).toEqual([null]);
    }
  });

  it('leaves the post\'s other lessons as bricks of their own: a post of two lessons a week with one half set aside has the half and a new lesson', async () => {
    posts = [post({ lessonsPerWeek: 2 })];
    standing = [lesson('a', null, '2026-12-20')];
    aside = [parked('b', '2026-12-21', null)];
    expect(await shown()).toEqual([
      ['b', '2026-12-21', null, 'ALL_WEEKS', 1],
      [null, null, null, 'ALL_WEEKS', 2],
    ]);
  });

  it('keeps a whole lesson on the tray as the brick before a half: the lesson that answers the post alone is the one named', async () => {
    standing = [lesson('a', null, '2026-12-20')];
    aside = [parked('b', '2026-12-21', null), parked('whole', null, null)];
    expect(await shown()).toEqual([['whole', null, null, 'ALL_WEEKS', 1]]);
  });

  it('names a whole lesson once when the post is two lessons short: it is the brick it is, and no half of anything', async () => {
    posts = [post({ lessonsPerWeek: 2 })];
    aside = [parked('whole', null, null)];
    expect(await shown()).toEqual([
      ['whole', null, null, 'ALL_WEEKS', 1],
      [null, null, null, 'ALL_WEEKS', 2],
    ]);
  });

  it('is no half of a post in a block, which is laid with its block', async () => {
    posts = [post({ blockId: 'block' })];
    standing = [lesson('a', null, '2026-12-20')];
    aside = [parked('b', '2026-12-21', null)];
    expect((await shown()).map((brick) => brick[0])).not.toContain('b');
  });

  it('gives the part another key when a half is on the tray, and the key of a part with none is the one it always was', async () => {
    standing = [lesson('a', null, '2026-12-20')];
    aside = [];
    const without = (await tray()).bricks[0]!.partKey;
    aside = [parked('b', '2026-12-21', null)];
    const withHalf = (await tray()).bricks[0]!.partKey;
    expect(withHalf).not.toBe(without);
    // The same picture reads the same key twice.
    expect((await tray()).bricks[0]!.partKey).toBe(withHalf);
    // A part with no half has the key it always had: the post, the teacher and the length, the counts and the lessons on the tray that answer it.
    const old = (taken: string[]) => createHash('sha256').update(JSON.stringify([POST, ANNA, 60, 1, 0, 0, 1, taken])).digest('hex').slice(0, 16);
    standing = [];
    aside = [];
    expect((await tray()).bricks[0]!.partKey).toBe(old([]));
    aside = [parked('whole', null, null)];
    expect((await tray()).bricks[0]!.partKey).toBe(old(['whole']));
  });

  it('lays a half back as itself when its lesson is named: the lesson on the tray is moved and no new lesson is made', async () => {
    standing = [lesson('a', null, '2026-12-20')];
    aside = [parked('b', '2026-12-21', null)];
    const key = (await tray()).bricks[0]!.partKey;
    await service.lay(request({ partKey: key, lessonId: 'b' }), testUser());
    expect(masters.updateIn).toHaveBeenCalledTimes(1);
    expect(masters.updateIn.mock.calls[0]![1]).toBe('b');
    expect(masters.updateIn.mock.calls[0]![2]).toMatchObject({ isParked: false, dayOfWeek: 2, startTime: '10:00', endTime: '11:00', isLocked: true });
    expect(masters.createIn).not.toHaveBeenCalled();
  });

  it('makes a new lesson with the post\'s weeks, not the half\'s, when the brick asked for is no lesson yet', async () => {
    posts = [post({ lessonsPerWeek: 2, startDate: day('2026-08-17') })];
    standing = [lesson('a', '2026-08-17', '2026-12-20')];
    aside = [parked('b', '2026-12-21', null)];
    const bricks = (await tray()).bricks;
    expect(bricks.map((brick) => brick.lessonId)).toEqual(['b', null]);
    await service.lay(request({ partKey: bricks[0]!.partKey }), testUser());
    expect(masters.createIn).toHaveBeenCalledTimes(1);
    expect(masters.createIn.mock.calls[0]![1]).toMatchObject({ recurrence: 'ALL_WEEKS', startDate: '2026-08-17', endDate: null });
    expect(masters.updateIn).not.toHaveBeenCalled();
  });

  it('names three halves when it takes three to complete the weeks, in the order of their weeks, and no half when it would take four (a new lesson for the post\'s weeks, the halves stay on the parking)', async () => {
    standing = [lesson('a', null, '2026-10-04')];
    aside = [parked('d', '2026-12-21', null), parked('b', '2026-10-05', '2026-11-01'), parked('c', '2026-11-02', '2026-12-20')];
    expect(await shown()).toEqual([
      ['b', '2026-10-05', '2026-11-01', 'ALL_WEEKS', 1],
      ['c', '2026-11-02', '2026-12-20', 'ALL_WEEKS', 2],
      ['d', '2026-12-21', null, 'ALL_WEEKS', 3],
    ]);
    aside = [parked('e', '2026-12-21', null), parked('b', '2026-10-05', '2026-11-01'), parked('c', '2026-11-02', '2026-11-29'), parked('d', '2026-11-30', '2026-12-20')];
    expect(await shown()).toEqual([[null, null, null, 'ALL_WEEKS', 1]]);
  });

  it('finds one round of halves for each lesson the post is short of: two lessons a week with a half set aside from each, and the halves of the second round are not the first\'s', async () => {
    posts = [post({ lessonsPerWeek: 2 })];
    standing = [lesson('x1', null, '2026-12-20'), lesson('y1', null, '2026-12-20', { dayOfWeek: 2 })];
    aside = [parked('y2', '2026-12-21', null, { dayOfWeek: 2 }), parked('x2', '2026-12-21', null)];
    expect(await shown()).toEqual([
      ['x2', '2026-12-21', null, 'ALL_WEEKS', 1],
      ['y2', '2026-12-21', null, 'ALL_WEEKS', 2],
    ]);
    // A round of two and a round of one in one part: every half is a brick of its own (which of two equal halves finishes which lesson is no matter: the halves are the same weeks).
    standing = [lesson('x1', null, '2026-10-04'), lesson('y1', null, '2026-12-20', { dayOfWeek: 2 })];
    aside = [parked('x2', '2026-10-05', '2026-12-20'), parked('x3', '2026-12-21', null), parked('y2', '2026-12-21', null, { dayOfWeek: 2 })];
    expect((await shown()).map((brick) => brick[0]).sort()).toEqual(['x2', 'x3', 'y2']);
  });

  it('puts the whole lessons on the tray before the halves, and numbers every brick of the part once', async () => {
    posts = [post({ lessonsPerWeek: 2 })];
    standing = [lesson('x1', null, '2026-10-04')];
    aside = [parked('x3', '2026-12-21', null), parked('W', null, null), parked('x2', '2026-10-05', '2026-12-20')];
    expect(await shown()).toEqual([
      ['W', null, null, 'ALL_WEEKS', 1],
      ['x2', '2026-10-05', '2026-12-20', 'ALL_WEEKS', 2],
      ['x3', '2026-12-21', null, 'ALL_WEEKS', 3],
    ]);
  });

  it('refuses a lesson that is not one of the part\'s bricks', async () => {
    standing = [lesson('a', null, '2026-12-20')];
    aside = [parked('b', '2026-12-21', null), parked('stray', '2027-01-04', '2027-02-01')];
    const key = (await tray()).bricks[0]!.partKey;
    await expect(service.lay(request({ partKey: key, lessonId: 'stray' }), testUser())).rejects.toMatchObject({ response: { code: expect.any(String) } });
    expect(masters.updateIn).not.toHaveBeenCalled();
  });
});
