import { whatStandsInTheWay } from '../board-fill/fill-blockers';
import { fillByMoving } from '../board-fill/fill-move';
import type { FillBrick, FillWorld } from '../board-fill/fill-plan';
import { prepare, probeAt, type PossibleWorld } from '../calendar/possible-times';
import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson } from './swap-types';

/*
 * The lesson a rast asks before it is the one board rule that lifting a lesson can break and putting it down again can mend. So it is asked of a whole move only: a time somebody stands in is
 * "in the way", not shut by the rast, when the lesson in the way could be moved to another time before the rast (review g813).
 */

const base = makeWorld({ seed: 5, classes: 2, perClass: 0 });
const clock = (minutes: number): Date => new Date(Date.UTC(1970, 0, 1, 0, minutes));
const RAST = { name: 'Rasten', minGradeLevel: 7, maxGradeLevel: 7, dayOfWeek: null, startTime: clock(600), endTime: clock(620), requiresLessonBefore: true };
const lesson = (id: string, classId: string, teacherId: string, day: number, start: number): SwapLesson => ({
  id, subjectId: 's1', subjectName: 'Matematik', studentGroupId: classId, groupName: classId.toUpperCase(), teacherId, coTeacherId: null, roomId: null,
  dayOfWeek: day, startMinutes: start, endMinutes: start + 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: false, isGenerated: true, extraGroupIds: [], studentIds: [],
});

// c1 has Monday 08:00 with teacher T, its one lesson before the rast, and Monday 11:00 after it. c2 has one lesson, Tuesday 13:00, with T too.
const early = lesson('early', 'c1', 'T', 1, 480);
const late = lesson('late', 'c1', 'U', 1, 660);
const mover = lesson('mover', 'c2', 'T', 2, 780);
const data: SwapData = { ...base.data, lessons: [early, late, mover], rasts: [RAST] };

describe('the rast that asks a lesson before it, about a time somebody stands in', () => {
  it('says who is in the way of T’s Monday morning, and not that another class would lack a lesson', () => {
    const context = new SwapContext(data);
    const world: PossibleWorld = { context, rooms: [], wishes: [], needsOf: () => null };
    const subject = { unit: context.unitOf.get('mover')!, lesson: mover, unplaced: false };
    expect(probeAt(world, subject, prepare(world, subject), 1, 480)).toEqual({ kind: 'IN_THE_WAY', blocker: expect.objectContaining({ id: 'early' }) });
  });

  it('...because moving the lesson in the way to another time before the rast keeps every class fed', () => {
    const context = new SwapContext(data);
    const moves = [
      { lessonId: 'mover', from: { dayOfWeek: 2, startMinutes: 780, endMinutes: 840 }, to: { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 } },
      { lessonId: 'early', from: { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 }, to: { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 } },
    ];
    expect(context.boardVerdict(moves)).toBeNull();
  });

  it('names the time among what stands in a left brick’s way', async () => {
    const brick: FillBrick = { key: 'k', lesson: lesson('fill:k', 'c2', 'T', 1, 0) };
    const world: FillWorld = { data: { ...data, lessons: [early, late], posts: [] }, rooms: [], wishes: [], needsOf: () => null, closedWeeks: null, sharedRooms: new Set() };
    const times = (await whatStandsInTheWay(world, { days: [1], fromMinutes: 480, toMinutes: 540 }, [brick], new Set(), { stepMinutes: 60 })).get('k')!;
    expect(times.map((time) => [time.dayOfWeek, time.startMinutes, time.by.map((blocker) => blocker.lessonId)])).toEqual([[1, 480, ['early']]]);
  });

  it('makes room there, by moving the lesson in the way to the other time before the rast', async () => {
    // c2's own lesson takes 09:00, so the brick has Monday 08:00 alone, where `early` stands; `early` has 09:00 free.
    const taken = { ...lesson('taken', 'c2', 'W', 1, 540), isLocked: true };
    const brick: FillBrick = { key: 'k', lesson: lesson('fill:k', 'c2', 'T', 1, 0) };
    const world: FillWorld = { data: { ...data, lessons: [early, late, taken], posts: [] }, rooms: [], wishes: [], needsOf: () => null, closedWeeks: null, sharedRooms: new Set() };
    const result = await fillByMoving(world, { days: [1], fromMinutes: 480, toMinutes: 600 }, [], [{ brick, reason: 'NO_FREE_START', freeStarts: 0 }], {
      maxMoved: 2,
      deadline: Number.POSITIVE_INFINITY,
      stepMinutes: 60,
      judge: async (sets) => sets.map(() => true),
    });
    expect(result.moved.map((moved) => [moved.lessonId, moved.to.startMinutes])).toEqual([['early', 540]]);
  });
});
