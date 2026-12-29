import { createPrismaMock, createTxMock } from '../../test/utils/prisma-mock';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import type { PossibleTimesService } from '../calendar/possible-times.service';
import type { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import type { BoardTrayService, TrayBrick } from '../board-tray/board-tray.service';
import type { PrismaService } from '../database/prisma.service';
import { judgeLessons } from '../calendar/lesson-judge';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import { BoardFillService } from './board-fill.service';

/* Fråga motorns domare (judgeLaid) frågar brickorna i tidsordning och tillsammans med de redan släppta (g813). */
jest.mock('../calendar/lesson-judge', () => ({ ...jest.requireActual('../calendar/lesson-judge'), judgeLessons: jest.fn() }));
jest.mock('./fill-reads');

const POST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const time = (m: number) => new Date(Date.UTC(1970, 0, 1, Math.floor(m / 60), m % 60));
const brick = (nth: number): TrayBrick => ({
  postId: POST, nth, partKey: 'p'.repeat(16), lessonId: null, studentGroupId: 'c1', subjectId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  teacherId: '44444444-4444-4444-8444-444444444444', coTeacherId: null, minutes: 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, blockId: null, cannotPlace: null, possibleTimes: null,
});
const keyOf = (b: TrayBrick) => `${b.postId}|${b.teacherId}|${b.minutes}|${b.nth}`;

describe('BoardFillService.judgeLaid with a rast that asks for a lesson before it', () => {
  const world = makeWorld({ seed: 3, classes: 1, perClass: 0 });
  const data = { ...world.data, lessons: [], posts: [], rasts: [{ name: 'Rasten', minGradeLevel: 7, maxGradeLevel: 7, dayOfWeek: null, startTime: time(600), endTime: time(620), requiresLessonBefore: true }] };

  it('takes both bricks of a day when the one after the rast has the lower key', async () => {
    (judgeLessons as jest.Mock).mockReset().mockResolvedValue([{ ok: true, refusals: [], exempted: [], exemptable: false }]);
    const tx = createTxMock();
    const service = new BoardFillService(createPrismaMock(tx) as unknown as PrismaService, {} as BoardTrayService, {} as MasterLessonsService, {} as PossibleTimesService, {} as ScheduleVersionsService);
    const [late, early] = [brick(1), brick(2)];
    const answer = await service.judgeLaid(tx as never, data, [late, early], [
      { key: keyOf(late), dayOfWeek: 1, startMinutes: 660, endMinutes: 720, roomId: null },
      { key: keyOf(early), dayOfWeek: 1, startMinutes: 480, endMinutes: 540, roomId: null },
    ]);
    expect(answer.refused).toEqual([]);
    expect(answer.placed).toHaveLength(2);
  });
});
