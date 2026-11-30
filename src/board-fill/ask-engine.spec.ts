import type { AnonymousRequirement } from '../optimization/interfaces/ai-engine-payload.interface';
import { blockersOf, readAnswer, type AnswerLesson } from './ask-engine';
import { pinPlanOf, type AskedBrick, type HeldLesson } from './ask-pins';

/*
 * FRÅGA MOTORN: READING THE ENGINE'S ANSWER (ask-engine.ts).
 *
 * The answer is held against the question that was asked: the lessons that stand must stand where they did, and each brick is given a place of its own length. What does not hold is a
 * fault, not a proposal.
 */

const requirement = (id: string, over: Partial<AnonymousRequirement> = {}): AnonymousRequirement =>
  ({ id, subjectId: `s-${id}`, studentGroupId: `g-${id}`, teacherId: `t-${id}`, lessonsPerWeek: 3, minutesPerLesson: 60, minutesBefore: 0, minutesAfter: 0, studentGroupSize: 25, minGradeLevel: null, maxGradeLevel: null, requiredRoomType: null, coTeacherId: null, ...over }) as AnonymousRequirement;
const held = (requirementId: string, dayOfWeek: number, start: string, end: string, roomId: string | null = null): HeldLesson => ({ requirementId, dayOfWeek, startTime: start, endTime: end, roomId });
const brick = (key: string, requirementId: string, minutes = 60): AskedBrick => ({ key, requirementId, minutes });
const lesson = (requirementId: string, dayOfWeek: number, start: string, end: string, roomId: string | null = null): AnswerLesson => ({ requirementId, dayOfWeek, startTime: start, endTime: end, roomId });

const ask = (stands: HeldLesson[], bricks: AskedBrick[]) => ({ plan: pinPlanOf([requirement('A')], stands, bricks), bricks });

describe('readAnswer: the bricks are the lessons the engine laid besides those that stand', () => {
  it('gives a brick the place the engine laid beside the lesson that stands', () => {
    const { plan, bricks } = ask([held('A', 1, '08:00:00', '09:00:00')], [brick('k1', 'A')]);
    const answer = [lesson('A', 1, '08:00:00', '09:00:00'), lesson('A', 3, '10:00:00', '11:00:00', 'room-1')];
    expect(readAnswer(plan, bricks, answer)).toEqual({ laid: [{ key: 'k1', dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: 'room-1' }], faults: [] });
  });

  it('gives bricks of one post their places in the order of their keys and of the places, whatever order the engine listed them in', () => {
    const { plan, bricks } = ask([], [brick('k2', 'A'), brick('k1', 'A')]);
    const answer = [lesson('A', 4, '09:00:00', '10:00:00'), lesson('A', 2, '08:00:00', '09:00:00')];
    expect(readAnswer(plan, bricks, answer).laid.map((entry) => [entry.key, entry.dayOfWeek])).toEqual([['k1', 2], ['k2', 4]]);
  });

  it('gives a brick a place of its own length: a post of 90 and 60 with the 60 standing', () => {
    const post = requirement('A', { minutesPerLesson: 90, lessonLengths: [90, 60], lessonsPerWeek: 2 });
    const plan = pinPlanOf([post], [held('A', 1, '08:00:00', '09:00:00')], [brick('k1', 'A', 90)]);
    const answer = [lesson('A', 1, '08:00:00', '09:00:00'), lesson('A', 2, '10:00:00', '11:30:00')];
    expect(readAnswer(plan, [brick('k1', 'A', 90)], answer).laid).toEqual([{ key: 'k1', dayOfWeek: 2, startMinutes: 600, endMinutes: 690, roomId: null }]);
  });

  it('says it when a lesson that stands is not where it stood: the rest is held, and the engine is held to it too', () => {
    const { plan, bricks } = ask([held('A', 1, '08:00:00', '09:00:00')], [brick('k1', 'A')]);
    const answer = [lesson('A', 2, '08:00:00', '09:00:00'), lesson('A', 3, '10:00:00', '11:00:00')];
    expect(readAnswer(plan, bricks, answer).faults.some((fault) => fault.startsWith('HELD_LESSON_MOVED'))).toBe(true);
  });

  it('says it when a brick is given no place, and when the engine laid a lesson that was not asked for', () => {
    const { plan, bricks } = ask([held('A', 1, '08:00:00', '09:00:00')], [brick('k1', 'A')]);
    expect(readAnswer(plan, bricks, [lesson('A', 1, '08:00:00', '09:00:00')]).faults).toEqual(['BRICK_WITHOUT_PLACE:k1']);
    const extra = [lesson('A', 1, '08:00:00', '09:00:00'), lesson('A', 3, '10:00:00', '11:00:00'), lesson('A', 4, '10:00:00', '11:00:00')];
    expect(readAnswer(plan, bricks, extra).faults).toEqual(['LESSON_NOT_ASKED:A:1']);
    expect(readAnswer(plan, bricks, [...extra.slice(0, 2), lesson('Z', 1, '08:00:00', '09:00:00')]).faults).toEqual(['REQUIREMENT_NOT_ASKED:Z']);
  });
});

describe('blockersOf: the lessons the proof names', () => {
  const stands = [
    { ...held('A', 1, '08:00:00', '09:00:00'), lessonId: 'L1' },
    { ...held('A', 2, '08:00:00', '09:00:00'), lessonId: 'L2' },
  ];
  const line = (code: string, requirementId: string, day: number, start: string) => ({ code, params: { requirement: requirementId, day, start, end: '09:00' } });

  it('finds a pinned lesson by its post, day and start, with or without a room in the line, once each', () => {
    const lines = [line('PLACED_LESSON_IN_THE_WAY', 'A', 1, '08:00'), line('PLACED_LESSON_IN_THE_WAY_ANY_ROOM', 'A', 2, '08:00'), line('PLACED_LESSON_IN_THE_WAY', 'A', 1, '08:00')];
    expect(blockersOf(lines as never, stands)).toEqual({
      blockers: [
        { lessonId: 'L1', requirementId: 'A', dayOfWeek: 1, startMinutes: 480, endMinutes: 540 },
        { lessonId: 'L2', requirementId: 'A', dayOfWeek: 2, startMinutes: 480, endMinutes: 540 },
      ],
      other: 0,
    });
  });

  it('names a brick the question holds where a proposal put it by its key, as a lesson that stands is named by its id', () => {
    const withBrick = [...stands, { ...held('A', 3, '10:00:00', '11:00:00'), lessonId: null, brickKey: 'post|T|60|1' }];
    const found = blockersOf([line('PLACED_LESSON_IN_THE_WAY', 'A', 3, '10:00')] as never, withBrick);
    expect(found.blockers).toEqual([{ lessonId: null, brickKey: 'post|T|60|1', requirementId: 'A', dayOfWeek: 3, startMinutes: 600, endMinutes: 660 }]);
  });

  it('counts the lines that are not a pinned lesson as other, and leaves out a line that names a lesson not held', () => {
    const lines = [{ code: 'TEACHER_OVERBOOKED', params: {} }, line('PLACED_LESSON_IN_THE_WAY', 'A', 5, '08:00'), line('PLACED_LESSON_IN_THE_WAY', 'A', 1, '08:00')];
    const found = blockersOf(lines as never, stands);
    expect(found.other).toBe(1);
    expect(found.blockers.map((entry) => entry.lessonId)).toEqual(['L1']);
  });
});
