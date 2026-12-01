import type { AnonymousRequirement } from '../optimization/interfaces/ai-engine-payload.interface';
import { lessonMinutesOf, pinPlanOf, type AskedBrick, type HeldLesson } from './ask-pins';

/*
 * FRÅGA MOTORN: THE WEEK AS THE QUESTION IS ASKED OF IT (ask-pins.ts).
 *
 * Held against small posts by hand: which places a lesson that stands is given and which a brick is, which places are taken out, what the engine's validator would refuse (a pin as
 * long as its place; nothing pinned is the field left out; the list as long as lessonsPerWeek), and what cannot be held.
 */

const requirement = (id: string, over: Partial<AnonymousRequirement> = {}): AnonymousRequirement =>
  ({
    id,
    subjectId: `s-${id}`,
    studentGroupId: `g-${id}`,
    teacherId: `t-${id}`,
    lessonsPerWeek: 3,
    minutesPerLesson: 60,
    minutesBefore: 0,
    minutesAfter: 0,
    studentGroupSize: 25,
    minGradeLevel: null,
    maxGradeLevel: null,
    requiredRoomType: null,
    coTeacherId: null,
    ...over,
  }) as AnonymousRequirement;

const held = (requirementId: string, dayOfWeek: number, start: string, end: string, roomId: string | null = null): HeldLesson => ({ requirementId, dayOfWeek, startTime: start, endTime: end, roomId });
const brick = (key: string, requirementId: string, minutes = 60): AskedBrick => ({ key, requirementId, minutes });

describe('the places of a post: one length each, longest first', () => {
  it('is the post\'s one length repeated for a uniform post, and the lengths longest first for a post that has several', () => {
    expect(lessonMinutesOf({ lessonsPerWeek: 3, minutesPerLesson: 60 })).toEqual([60, 60, 60]);
    expect(lessonMinutesOf({ lessonsPerWeek: 3, minutesPerLesson: 90, lessonLengths: [60, 90, 60] })).toEqual([90, 60, 60]);
  });
});

describe('the question: what stands is held, the bricks are the places left open, and no other place is asked', () => {
  it('holds the lesson that stands and leaves the brick open, and takes out the places of the bricks that are not asked about', () => {
    // Three lessons a week: one stands, two are missing, and one of the two is asked about.
    const plan = pinPlanOf([requirement('A')], [held('A', 1, '08:00:00', '09:00:00')], [brick('k1', 'A')]);
    expect(plan.unheld).toEqual([]);
    expect(plan.unplaceable).toEqual([]);
    expect(plan.requirements).toHaveLength(1);
    expect(plan.requirements[0]).toMatchObject({ id: 'A', lessonsPerWeek: 2, minutesPerLesson: 60 });
    expect(plan.requirements[0]!.pinnedLessons).toEqual([{ dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00' }, null]);
    expect(plan.requirements[0]!.lessonLengths).toBeUndefined();
    expect(plan.placeOf.get('k1')).toEqual({ requirementId: 'A', index: 1 });
    expect([plan.held, plan.asked]).toEqual([1, 1]);
  });

  it('leaves the field out when nothing stands (nothing pinned is the field left out: the engine refuses a list of nulls), and asks for as many lessons as there are bricks', () => {
    const plan = pinPlanOf([requirement('A')], [], [brick('k1', 'A'), brick('k2', 'A')]);
    expect(plan.requirements[0]).toMatchObject({ lessonsPerWeek: 2 });
    expect('pinnedLessons' in plan.requirements[0]!).toBe(false);
    expect([...plan.placeOf.values()].map((place) => place.index)).toEqual([0, 1]);
  });

  it('does not send a post that nothing stands in and nothing is asked of', () => {
    const plan = pinPlanOf([requirement('A'), requirement('B')], [held('A', 1, '08:00:00', '09:00:00')], []);
    expect(plan.requirements.map((entry) => entry.id)).toEqual(['A']);
    expect(plan.requirements[0]).toMatchObject({ lessonsPerWeek: 1 });
    // A post whose every lesson stands is sent with all of them pinned, so that the engine holds them to the rules a lesson of the post has.
    expect(plan.requirements[0]!.pinnedLessons).toEqual([{ dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00' }]);
  });

  it('gives each lesson a place of its own length: a post of 90, 60 and 60 with the 60s standing and the 90 asked about', () => {
    const post = requirement('A', { minutesPerLesson: 90, lessonLengths: [90, 60, 60] });
    const plan = pinPlanOf([post], [held('A', 2, '10:00:00', '11:00:00'), held('A', 3, '10:00:00', '11:00:00')], [brick('k1', 'A', 90)]);
    expect(plan.requirements[0]).toMatchObject({ lessonsPerWeek: 3, minutesPerLesson: 90, lessonLengths: [90, 60, 60] });
    expect(plan.requirements[0]!.pinnedLessons).toEqual([null, { dayOfWeek: 2, startTime: '10:00:00', endTime: '11:00:00' }, { dayOfWeek: 3, startTime: '10:00:00', endTime: '11:00:00' }]);
    expect(plan.placeOf.get('k1')).toEqual({ requirementId: 'A', index: 0 });
    // Every pin is as long as the place it stands in: what the engine's validator checks.
    const lengths = lessonMinutesOf(plan.requirements[0]!);
    plan.requirements[0]!.pinnedLessons!.forEach((pin, index) => {
      if (pin !== null) expect((Number(pin.endTime.slice(0, 2)) * 60 + Number(pin.endTime.slice(3, 5))) - (Number(pin.startTime.slice(0, 2)) * 60 + Number(pin.startTime.slice(3, 5)))).toBe(lengths[index]);
    });
  });

  it('takes the places a post has left as the lengths of what stands and what is asked: a post whose longer lessons are not asked about is sent with the shorter ones alone', () => {
    const post = requirement('A', { minutesPerLesson: 90, lessonLengths: [90, 60, 60] });
    const plan = pinPlanOf([post], [held('A', 2, '10:00:00', '11:00:00')], [brick('k1', 'A', 60)]);
    expect(plan.requirements[0]).toMatchObject({ lessonsPerWeek: 2, minutesPerLesson: 60 });
    expect(plan.requirements[0]!.lessonLengths).toBeUndefined();
  });

  it('names the room of a lesson that stands, and none when it has none', () => {
    const plan = pinPlanOf([requirement('A')], [held('A', 1, '08:00:00', '09:00:00', 'room-1'), held('A', 2, '08:00:00', '09:00:00')], [brick('k1', 'A')]);
    expect(plan.requirements[0]!.pinnedLessons).toEqual([
      { dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00', roomId: 'room-1' },
      { dayOfWeek: 2, startTime: '08:00:00', endTime: '09:00:00' },
      null,
    ]);
  });

  it('writes a clock given without seconds the way the engine reads it', () => {
    const plan = pinPlanOf([requirement('A')], [held('A', 1, '08:00', '09:00')], [brick('k1', 'A')]);
    expect(plan.requirements[0]!.pinnedLessons![0]).toEqual({ dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00' });
  });

  it('does not change the requirements it is given', () => {
    const post = requirement('A', { lessonLengths: [60, 60, 60] });
    const before = JSON.stringify(post);
    pinPlanOf([post], [held('A', 1, '08:00:00', '09:00:00')], [brick('k1', 'A')]);
    expect(JSON.stringify(post)).toBe(before);
  });
});

describe('what cannot be held: the question is not asked of a week the engine would lay again', () => {
  it('names a lesson that stands of a length the post has no place for', () => {
    // The post asks for three lessons of 60 and a lesson of 45 stands: the week has no place for it.
    const lesson = held('A', 1, '08:00:00', '08:45:00');
    const plan = pinPlanOf([requirement('A')], [lesson], [brick('k1', 'A')]);
    expect(plan.unheld).toEqual([{ lesson, reason: 'NO_PLACE' }]);
  });

  it('names a lesson of more than the post asks for: a fourth lesson of 60 in a post of three', () => {
    const lessons = [1, 2, 3, 4].map((day) => held('A', day, '08:00:00', '09:00:00'));
    const plan = pinPlanOf([requirement('A')], lessons, []);
    expect(plan.unheld.map((entry) => entry.lesson.dayOfWeek)).toEqual([4]);
  });

  it('names a lesson of a post the week does not send, and a brick of one', () => {
    const lesson = held('Z', 1, '08:00:00', '09:00:00');
    const stray = brick('k9', 'Z');
    const plan = pinPlanOf([requirement('A')], [lesson], [stray]);
    expect(plan.unheld).toEqual([{ lesson, reason: 'NO_PLACE' }]);
    expect(plan.unplaceable).toEqual([{ brick: stray, reason: 'NO_PLACE' }]);
  });

  it('does not give a place by length in a post whose places the engine tells apart by teacher, or has pins of the school\'s own: they are named, and the post is not sent', () => {
    const split = requirement('S', { lessonTeacherIds: ['t1', 't2', 't1'] });
    const pinned = requirement('P', { pinnedLessons: [{ dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00' }, null, null] });
    const standing = [held('S', 1, '10:00:00', '11:00:00'), held('P', 2, '10:00:00', '11:00:00')];
    const plan = pinPlanOf([split, pinned], standing, [brick('k1', 'S'), brick('k2', 'P')]);
    expect(plan.unheld.map((entry) => [entry.lesson.requirementId, entry.reason])).toEqual([['S', 'POST_WITH_OWN_PLACES'], ['P', 'POST_WITH_OWN_PLACES']]);
    expect(plan.unplaceable.map((entry) => [entry.brick.key, entry.reason])).toEqual([['k1', 'POST_WITH_OWN_PLACES'], ['k2', 'POST_WITH_OWN_PLACES']]);
    expect(plan.requirements).toEqual([]);
  });
});

describe('a block that is left with one post', () => {
  it('is sent without its block: a block is posts that stand at the same times, and the engine takes a block of one to be a mistake', () => {
    const plan = pinPlanOf([requirement('A', { blockId: 'b1' }), requirement('B', { blockId: 'b1' })], [held('A', 1, '08:00:00', '09:00:00')], [brick('k1', 'A')]);
    expect(plan.requirements.map((entry) => [entry.id, entry.blockId])).toEqual([['A', undefined]]);
  });

  it('keeps the block while two of its posts are sent', () => {
    const plan = pinPlanOf([requirement('A', { blockId: 'b1' }), requirement('B', { blockId: 'b1' })], [held('A', 1, '08:00:00', '09:00:00'), held('B', 1, '08:00:00', '09:00:00')], [brick('k1', 'A')]);
    expect(plan.requirements.map((entry) => [entry.id, entry.blockId])).toEqual([['A', 'b1'], ['B', 'b1']]);
  });
});
