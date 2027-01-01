/*
 * G1: the panel says before a start how many lessons no run lays (web/lib/first-schedule-checks.ts, counted on the tray), and after it which were left and why
 * (leftoverOf). Both are counted here on the same bricks: the two must speak of the same lessons.
 */
import { trayCheck } from '../../web/lib/first-schedule-checks';
import type { TrayBrick } from '../board-tray/board-tray.service';
import { layableOf, leftoverOf } from './first-schedule.steps';

const brick = (postId: string, nth: number, over: Partial<TrayBrick> = {}): TrayBrick =>
  ({
    postId,
    nth,
    partKey: `${postId}:${nth}`,
    lessonId: null,
    studentGroupId: 'class-1',
    subjectId: postId,
    teacherId: 'teacher-1',
    coTeacherId: null,
    minutes: 60,
    recurrence: 'EVERY_WEEK',
    startDate: null,
    endDate: null,
    blockId: null,
    cannotPlace: null,
    possibleTimes: null,
    ...over,
  }) as TrayBrick;

const bricks: TrayBrick[] = [
  brick('led', 1),
  brick('nobody-leads', 1, { teacherId: null }),
  brick('nobody-leads', 2, { teacherId: null }),
  // A shared post: the share with a teacher is laid, the part with none is not.
  brick('shared', 1),
  brick('shared', 2, { teacherId: null, cannotPlace: 'NO_TEACHER' }),
  brick('shared', 3, { teacherId: null, cannotPlace: 'NO_TEACHER' }),
  // A block the run lays as a card, and one it cannot.
  brick('block-card', 1, { blockId: 'b1', card: 1, cannotPlace: 'BLOCK' }),
  brick('block-card-untaught', 1, { blockId: 'b1', card: 1, cannotPlace: 'BLOCK', teacherId: null }),
  brick('block-apart', 1, { blockId: 'b2', cannotPlace: 'BLOCK' }),
];

const nothingLearnt = {
  reasons: new Map<string, string>(),
  stoppedBy: new Map<string, readonly string[]>(),
  locked: new Set<string>(),
  standing: new Set<string>(),
  changed: new Set<string>(),
  changedRoom: new Set<string>(),
};

const left = (reason: string) =>
  leftoverOf(bricks, nothingLearnt)
    .filter((line) => line.reason === reason)
    .reduce((sum, line) => sum + line.count, 0);

describe('what the panel says before a start and what the run says after it', () => {
  it('counts the same lessons as left for want of a teacher, and as left for their block', () => {
    const check = trayCheck(bricks);
    expect(check.sharedWithoutTeacher).toBe(2);
    expect(check.sharedWithoutTeacher).toBe(left('NO_TEACHER'));
    expect(check.blockApart).toBe(1);
    expect(check.blockApart).toBe(left('BLOCK'));
  });

  it('says as never laid exactly what the run never asks about, and the rest without a teacher as laid without one', () => {
    const check = trayCheck(bricks);
    expect(bricks.length - layableOf(bricks).length).toBe(check.sharedWithoutTeacher + check.blockApart);
    expect(check.laidWithoutTeacher).toBe(layableOf(bricks).filter((each) => each.teacherId === null).length);
    expect(check.laidWithoutTeacher).toBe(3);
  });
});
