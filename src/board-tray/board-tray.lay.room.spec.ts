import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import type { PrismaService } from '../database/prisma.service';
import { lockYearForGrundschemaEdit } from '../optimization/regeneration-lock';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { lockPostForShares } from '../resources/requirement-shares';
import { BoardTrayService } from './board-tray.service';
import type { LayBrickDto } from './dto/lay-brick.dto';
import { BOARD_ROOM_NOT_ALLOWED, layRoomRefusal } from './lay-room';

/*
 * LÄGGNINGEN NEKAR EN SAL GENERATORN INTE SKULLE TA, OCH LÄGGER UTAN SAL NÄR INGEN SAL ÄR ANGIVEN (E4 Klart (e), granskaren g490).
 * Frågan till generatorns regel är lay-room.spec.ts; här är hur läggningen använder den: nekad läggning skriver ingenting.
 */

jest.mock('../publication/publish-mode', () => ({ ...jest.requireActual('../publication/publish-mode'), enterGrundschemaWrite: jest.fn() }));
jest.mock('../optimization/regeneration-lock', () => ({ ...jest.requireActual('../optimization/regeneration-lock'), lockYearForGrundschemaEdit: jest.fn() }));
jest.mock('../resources/requirement-shares', () => ({ ...jest.requireActual('../resources/requirement-shares'), lockPostForShares: jest.fn() }));
jest.mock('./lay-room', () => ({ ...jest.requireActual('./lay-room'), layRoomRefusal: jest.fn() }));

const YEAR = '99999999-9999-4999-8999-999999999999';
const SCHOOL = '33333333-3333-4333-8333-333333333333';
const G7A = '66666666-6666-4666-8666-666666666666';
const KEM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ANNA = '44444444-4444-4444-8444-444444444444';
const ROOM = '11111111-1111-4111-8111-111111111111';
const POST = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const post = {
  id: POST, academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, teacherId: ANNA, coTeacherId: null, lessonsPerWeek: 2, minutesPerLesson: 60, lessonLengths: [],
  recurrence: 'ALL_WEEKS', blockId: null, startDate: null, endDate: null, minutesBefore: 0, minutesAfter: 0, shares: [],
};

describe('BoardTrayService.lay: the room', () => {
  let service: BoardTrayService;
  let tx: TxMock;
  let masters: { createIn: jest.Mock; updateIn: jest.Mock };

  const request = (over: Partial<LayBrickDto> = {}): LayBrickDto =>
    ({ academicYearId: YEAR, postId: POST, teacherId: ANNA, minutes: 60, partKey: 'unset', dayOfWeek: 2, startTime: '10:00', roomId: ROOM, ...over }) as LayBrickDto;
  const keyNow = async (): Promise<string> => (await service.trayOfYear(YEAR, undefined, testUser())).bricks[0]!.partKey;

  beforeEach(() => {
    masters = { createIn: jest.fn(async () => ({ id: 'new', isLocked: true, warnings: [] })), updateIn: jest.fn() };
    tx = createTxMock();
    service = new BoardTrayService(createPrismaMock(tx) as unknown as PrismaService, masters as unknown as MasterLessonsService);
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR, schoolId: SCHOOL });
    tx['teachingRequirement']!['findMany']!.mockResolvedValue([post]);
    tx['teachingRequirement']!['findUnique']!.mockResolvedValue(post);
    tx['teachingRequirementPlacement']!['findMany']!.mockResolvedValue([]);
    tx['masterLesson']!['findMany']!.mockResolvedValue([]);
    tx['teachingBlock']!['findMany']!.mockResolvedValue([]);
    (enterGrundschemaWrite as jest.Mock).mockReset().mockResolvedValue('DIRECT');
    (lockYearForGrundschemaEdit as jest.Mock).mockReset();
    (lockPostForShares as jest.Mock).mockReset();
    (layRoomRefusal as jest.Mock).mockReset().mockResolvedValue(null);
  });

  it('refuses a room the generator would not use, with the reason, and writes nothing', async () => {
    (layRoomRefusal as jest.Mock).mockResolvedValue('TYPE');
    await expect(service.lay(request({ partKey: await keyNow() }), testUser())).rejects.toMatchObject({
      response: { code: BOARD_ROOM_NOT_ALLOWED, params: { roomId: ROOM, reason: 'TYPE' } },
    });
    expect(masters.createIn).not.toHaveBeenCalled();
    expect((layRoomRefusal as jest.Mock).mock.calls[0]![2]).toEqual({ academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM, extraGroupIds: [], studentIds: [] });
  });

  it('says LOCK as it says the others: the school\'s rules for the subject name other rooms, and nothing is written', async () => {
    (layRoomRefusal as jest.Mock).mockResolvedValue('LOCK');
    await expect(service.lay(request({ partKey: await keyNow() }), testUser())).rejects.toMatchObject({ response: { code: BOARD_ROOM_NOT_ALLOWED, params: { roomId: ROOM, reason: 'LOCK' } } });
    expect(masters.createIn).not.toHaveBeenCalled();
  });

  it('asks the question with the rules the caller has read (Ta in reads them once for all its lessons), and with none when a single lay reads them itself', async () => {
    await service.lay(request({ partKey: await keyNow() }), testUser());
    expect((layRoomRefusal as jest.Mock).mock.calls[0]![3]).toBeUndefined();
    const rules = [{ subjectId: KEM, minGradeLevel: null, maxGradeLevel: null, roomTypeId: null, roomIds: [ROOM] }];
    const brick = (await service.trayOfYear(YEAR, undefined, testUser())).bricks[0]!;
    await service.writeBrick(tx as never, brick, { academicYearId: YEAR, postId: POST, dayOfWeek: 2, startTime: '10:00', roomId: ROOM, ownLessonIds: new Set(), roomLocks: rules }, testUser());
    expect((layRoomRefusal as jest.Mock).mock.calls.at(-1)![3]).toBe(rules);
  });

  it('asks the room for the lesson on the tray as the proposal chose it: with its other classes and named pupils, read once for a single lay and given by Ta in (g528 L-3)', async () => {
    const brick = (await service.trayOfYear(YEAR, undefined, testUser())).bricks[0]!;
    const at = { academicYearId: YEAR, postId: POST, dayOfWeek: 2, startTime: '10:00', roomId: ROOM, lessonId: 'parked-1', ownLessonIds: new Set(['parked-1']) };
    const row = { id: 'parked-1', coTeacherId: null, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroups: [{ studentGroupId: '88888888-8888-4888-8888-888888888888' }, { studentGroupId: G7A }], participants: [{ studentId: 'p9' }] };
    tx['masterLesson']!['findMany']!.mockResolvedValue([row]);
    tx['masterLesson']!['findMany']!.mockClear();
    // A single lay reads the lesson's own classes and pupils (the main class is not one of its other classes) and asks the room with them.
    await service.writeBrick(tx as never, brick, at, testUser());
    expect(tx['masterLesson']!['findMany']).toHaveBeenCalledTimes(1);
    expect((layRoomRefusal as jest.Mock).mock.calls.at(-1)![2]).toEqual({ academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM, extraGroupIds: ['88888888-8888-4888-8888-888888888888'], studentIds: ['p9'] });
    // Ta in has read them for all its lessons, and the write reads none.
    tx['masterLesson']!['findMany']!.mockClear();
    await service.writeBrick(tx as never, brick, { ...at, own: row }, testUser());
    expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
    expect((layRoomRefusal as jest.Mock).mock.calls.at(-1)![2]).toMatchObject({ extraGroupIds: ['88888888-8888-4888-8888-888888888888'], studentIds: ['p9'] });
    // A brick that is no lesson yet has no other classes and reads nothing; and a lay without a room asks nothing.
    tx['masterLesson']!['findMany']!.mockClear();
    const { lessonId: _lessonId, ...fresh } = at;
    await service.writeBrick(tx as never, brick, fresh, testUser());
    expect((layRoomRefusal as jest.Mock).mock.calls.at(-1)![2]).toEqual({ academicYearId: YEAR, studentGroupId: G7A, subjectId: KEM, roomId: ROOM, extraGroupIds: [], studentIds: [] });
    (layRoomRefusal as jest.Mock).mockClear();
    await service.writeBrick(tx as never, brick, { ...at, roomId: null }, testUser());
    expect(layRoomRefusal).not.toHaveBeenCalled();
    expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
  });

  it('does not read the classes and pupils of a lesson that is not one of the part\'s own: a lessonId of another lesson is stale, and is not asked a room for (g530)', async () => {
    const brick = (await service.trayOfYear(YEAR, undefined, testUser())).bricks[0]!;
    tx['masterLesson']!['findMany']!.mockClear();
    await expect(
      service.writeBrick(tx as never, brick, { academicYearId: YEAR, postId: POST, dayOfWeek: 2, startTime: '10:00', roomId: ROOM, lessonId: 'somebody-elses', ownLessonIds: new Set(['parked-1']) }, testUser()),
    ).rejects.toMatchObject({ response: { code: 'REQUIREMENT_PLACEMENTS_STALE' } });
    expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
    expect((layRoomRefusal as jest.Mock).mock.calls.at(-1)![2]).toMatchObject({ extraGroupIds: [], studentIds: [] });
  });

  it('lays a brick in a room the generator would use, and lays it without a room ("Utan sal") with no question about one', async () => {
    await service.lay(request({ partKey: await keyNow() }), testUser());
    expect(masters.createIn).toHaveBeenCalledTimes(1);
    expect(layRoomRefusal).toHaveBeenCalledTimes(1);
    (layRoomRefusal as jest.Mock).mockClear();
    const result = await service.lay(request({ partKey: await keyNow(), roomId: null }), testUser());
    expect(layRoomRefusal).not.toHaveBeenCalled();
    expect(result.noRoom).toBe(true);
  });
});
