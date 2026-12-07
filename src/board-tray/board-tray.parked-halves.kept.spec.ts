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
 * EN HALVA ÄR BRICKA BARA BREDVID DET GENERERA BEHÅLLER (granskning av #644).
 *
 * Generera behåller det som är handgjort, låst eller öppnat för en klass, och tar bort de fria lektioner den själv skrivit innan den räknar. En halva som bredvid en sådan fri halva fullbordar posten är
 * ingen bricka: lagd tillbaka (låst) kallar facket posten besvarad, och nästa Generera frågar motorn om en hel lektion igen bredvid halvan. Då är brickan en ny lektion, som förut.
 *
 * (Originalets rubrik:) EN HALVA PÅ FACKET ÄR BRICKAN, MED SINA EGNA VECKOR (E6-2b, före webben).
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

describe('BoardTrayService: a half is a brick only beside what Generera keeps', () => {
  let service: BoardTrayService;
  let tx: TxMock;
  let posts: Row[];
  let standing: Row[];
  let aside: Row[];

  beforeEach(() => {
    tx = createTxMock();
    service = new BoardTrayService(createPrismaMock(tx) as unknown as PrismaService, { createIn: jest.fn(), updateIn: jest.fn() } as unknown as MasterLessonsService);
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

  const shown = async () => (await service.trayOfYear(YEAR, undefined, testUser())).bricks.map((brick) => [brick.lessonId, brick.startDate, brick.endDate]);

  it('does not name the half when the half that stands is a free lesson Generera wrote: Generera throws it away before it counts, and the post would be asked for whole again', async () => {
    standing = [lesson('a', null, '2026-12-20', { isLocked: false, isGenerated: true })];
    aside = [parked('b', '2026-12-21', null)];
    expect(await shown()).toEqual([[null, null, null]]);
  });

  it('names the half when the half that stands is locked, hand-made or opened to a class: Generera keeps each of them', async () => {
    aside = [parked('b', '2026-12-21', null)];
    for (const over of [{ isLocked: true, isGenerated: true }, { isLocked: false, isGenerated: false }, { isLocked: false, isGenerated: true, extraGroups: [{ studentGroupId: 'other' }] }]) {
      standing = [lesson('a', null, '2026-12-20', over)];
      expect(await shown()).toEqual([['b', '2026-12-21', null]]);
    }
  });

  it('does not count a lock Generera wrote itself from a förläggning as a half that stands', async () => {
    standing = [lesson('a', null, '2026-12-20', { isLocked: true, isGenerated: true, fromPlacement: true })];
    aside = [parked('b', '2026-12-21', null)];
    tx['masterLesson']!['findMany']!.mockImplementation(async (query: { where: { OR?: unknown } }) => (query.where.OR ? [...aside, ...standing] : []));
    expect((await shown()).map((brick) => brick[0])).not.toContain('b');
  });
});
