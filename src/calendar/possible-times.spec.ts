import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RoomNeeds } from '../optimization/room-eligibility';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import { SwapContext } from '../swaps/swap-context';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import {
  byScore,
  costOf,
  freeRoomFor,
  lockLeavesNoRoom,
  POSSIBLE_SCORE,
  prepare,
  probeAt,
  probeStarts,
  roomAllowed,
  roomsByFit,
  runsOf,
  startsOf,
  wishesOf,
  type ClosedCode,
  type PossibleSubject,
  type PossibleWindow,
  type PossibleWorld,
  type Probe,
  type RoomFact,
  type Settled,
  type WishRow,
} from './possible-times';

/*
 * The pure half of the possible-times query, held against a brute force that knows nothing but "does anything overlap" on the
 * swap tests' hourly school, and against an independent count of idle minutes for the order.
 */

const base = makeWorld({ seed: 11 });
const NEEDS: RoomNeeds = { studentGroupSize: 3, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: null };
const ROOMS: RoomFact[] = ['r1', 'r2', 'r3', 'r4', 'r5'].map((id) => ({
  id,
  name: id,
  capacity: 30,
  roomTypeId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  building: null,
}));

function worldOf(over: Partial<SwapData> = {}, rooms: RoomFact[] = [], wishes: WishRow[] = [], unplaced: SwapLesson[] = []): PossibleWorld {
  const context = new SwapContext({ ...base.data, ...over }, { unplaced });
  return { context, rooms, wishes, needsOf: () => NEEDS };
}

function subjectOf(world: PossibleWorld, lesson: SwapLesson, unplaced = false): PossibleSubject {
  return { unit: world.context.unitOf.get(lesson.id)!, lesson, unplaced };
}

const WINDOW: PossibleWindow = { days: [1, 2, 3, 4, 5], fromMinutes: 420, toMinutes: 900, stepMinutes: 30 };
const at = (probed: ReturnType<typeof probeStarts>, day: number, start: number): Probe => probed.find((entry) => entry.dayOfWeek === day && entry.startMinutes === start)!.probe;
const overlaps = (a0: number, a1: number, b0: number, b1: number): boolean => a0 < b1 && b0 < a1;

describe('startsOf', () => {
  it('lists the starts of each day in order, the last one ending at the window', () => {
    const starts = startsOf({ days: [3, 1], fromMinutes: 480, toMinutes: 600, stepMinutes: 30 }, 60);
    expect(starts).toEqual([
      { dayOfWeek: 1, startMinutes: 480 },
      { dayOfWeek: 1, startMinutes: 510 },
      { dayOfWeek: 1, startMinutes: 540 },
      { dayOfWeek: 3, startMinutes: 480 },
      { dayOfWeek: 3, startMinutes: 510 },
      { dayOfWeek: 3, startMinutes: 540 },
    ]);
  });

  it('lists nothing when the lesson is longer than the window', () => {
    expect(startsOf({ days: [1], fromMinutes: 480, toMinutes: 520, stepMinutes: 5 }, 60)).toEqual([]);
  });
});

describe('the prune, against a brute force on the hourly school', () => {
  const world = worldOf();
  const lessons = base.data.lessons;

  it('says a start is a candidate exactly when nothing overlaps the teacher, the room or the class, and otherwise who holds it', () => {
    let candidates = 0;
    let inTheWay = 0;
    let crowded = 0;
    for (const lesson of lessons.slice(0, 40)) {
      const probed = probeStarts(world, subjectOf(world, lesson), WINDOW);
      for (const { dayOfWeek, startMinutes, probe } of probed) {
        if (dayOfWeek === lesson.dayOfWeek && startMinutes === lesson.startMinutes) {
          expect(probe.kind).toBe('STANDS');
          continue;
        }
        const end = startMinutes + (lesson.endMinutes - lesson.startMinutes);
        const touching = lessons.filter((other) => other.id !== lesson.id && other.dayOfWeek === dayOfWeek && overlaps(startMinutes, end, other.startMinutes, other.endMinutes));
        const people = touching.filter((other) => other.teacherId === lesson.teacherId || other.studentGroupId === lesson.studentGroupId);
        const rooms = touching.filter((other) => other.roomId === lesson.roomId);
        // The teacher and the class first; the room only when they are free (no other room is on offer here).
        const holding = people.length > 0 ? people : rooms;
        if (holding.length === 0) {
          expect(probe.kind).toBe('CANDIDATE');
          candidates += 1;
        } else if (holding.length === 1) {
          expect(probe).toEqual({ kind: 'IN_THE_WAY', blocker: holding[0] });
          inTheWay += 1;
        } else {
          expect(probe).toEqual({ kind: 'CROWDED', units: holding.length, locked: false });
          crowded += 1;
        }
      }
    }
    // The school is busy enough for all three answers to have been given, or the comparison proves little.
    expect(candidates).toBeGreaterThan(50);
    expect(inTheWay).toBeGreaterThan(50);
    expect(crowded).toBeGreaterThan(50);
  });

  it('calls a lesson that is locked a crowd, and the same lesson unlocked a lesson in the way', () => {
    const mover: SwapLesson = { ...base.data.lessons[0]!, id: 'mover', teacherId: 'ta', roomId: 'ra', studentGroupId: 'c1', dayOfWeek: 1, startMinutes: 480, endMinutes: 540 };
    const blocker: SwapLesson = { ...mover, id: 'blocker', teacherId: 'tb', roomId: 'rb', dayOfWeek: 2, startMinutes: 540, endMinutes: 600 };
    const probeWith = (isLocked: boolean) => {
      const world = worldOf({ lessons: [mover, { ...blocker, isLocked }] });
      return at(probeStarts(world, subjectOf(world, mover), WINDOW), 2, 540);
    };
    expect(probeWith(true)).toEqual({ kind: 'CROWDED', units: 1, locked: true });
    expect(probeWith(false)).toEqual({ kind: 'IN_THE_WAY', blocker: expect.objectContaining({ id: 'blocker' }) });
  });
});

describe('a stretch a rule shuts', () => {
  const mover = base.data.lessons.find((lesson) => lesson.dayOfWeek === 2)!;
  const closedAt = (world: PossibleWorld, day: number, start: number) => at(probeStarts(world, subjectOf(world, mover), WINDOW), day, start);

  it("is the stage's ramtid, named FRAME, and wins over a lesson that is in the way", () => {
    const world = worldOf({ frames: [{ min: 7, max: 7, day: null, start: 480, end: 780 }] });
    expect(closedAt(world, 3, 420)).toEqual({ kind: 'CLOSED', code: 'FRAME', params: {} });
    expect(closedAt(world, 3, 750)).toEqual({ kind: 'CLOSED', code: 'FRAME', params: {} });
    // Inside the frame it is an ordinary start.
    expect(closedAt(world, 3, 540).kind).not.toBe('CLOSED');
  });

  it('is a förläggning in the lesson’s room, when no other room is left, named PLACEMENT with what holds it (L2e)', () => {
    const row = { id: 'row:post:0', dayOfWeek: 3, startMinutes: 540, endMinutes: 600, groupIds: ['c9'], roomId: mover.roomId!, subjectId: 'idh', subjectName: 'Idrott', groupName: 'C9', postId: 'post' };
    const world = worldOf({ placementLocks: [row] }, ROOMS.filter((room) => room.id === mover.roomId));
    expect(closedAt(world, 3, 540)).toEqual({ kind: 'CLOSED', code: 'PLACEMENT', params: expect.objectContaining({ resource: 'ROOM', className: 'C9', subjectName: 'Idrott', day: 3, start: '09:00', end: '10:00' }) });
    expect(closedAt(world, 3, 660).kind).not.toBe('CLOSED');
  });

  it("is the class's meal, named LUNCH", () => {
    const sittings = [{ studentGroupId: mover.studentGroupId, dayOfWeek: 4, startMinutes: 660, endMinutes: 690 }];
    const world = worldOf({ sittings });
    expect(closedAt(world, 4, 660)).toEqual({ kind: 'CLOSED', code: 'LUNCH', params: {} });
    expect(closedAt(world, 4, 630)).toEqual({ kind: 'CLOSED', code: 'LUNCH', params: {} });
    expect(closedAt(world, 4, 690).kind).not.toBe('CLOSED');
    expect(closedAt(world, 3, 660).kind).not.toBe('CLOSED');
  });

  it("is the lesson's own margins across the day's edge, named CHANGEOVER with the day as whose they are (g695)", () => {
    const world = worldOf({
      posts: [{ studentGroupId: mover.studentGroupId, subjectId: mover.subjectId, blockId: null, minutesBefore: 10, minutesAfter: 20, distribution: { maxLessonsPerDay: null, minDaysBetween: null } }],
      frames: [{ min: 1, max: 9, day: null, start: 480, end: 1080, changeover: 5 }],
    });
    const shut = { kind: 'CLOSED', code: 'CHANGEOVER', params: { resource: 'DAY' } };
    const edge = probeStarts(world, subjectOf(world, mover), { days: [3], fromMinutes: 480, toMinutes: 1080, stepMinutes: 5 });
    // The ombyte before 08:00, and the dusch and the marginal (25 minutes) past 18:00 for a lesson of an hour.
    expect(at(edge, 3, 480)).toEqual(shut);
    expect(at(edge, 3, 485)).toEqual(shut);
    expect(at(edge, 3, 490).kind).not.toBe('CLOSED');
    expect(at(edge, 3, 17 * 60 - 20)).toEqual(shut);
    expect(at(edge, 3, 17 * 60 - 25).kind).not.toBe('CLOSED');
  });

  it('is a weekly rule on the årskurs, named GRADE_RULE', () => {
    const row = { resourceType: 'GRADE_LEVEL', userId: null, roomId: null, studentGroupId: null, minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: 5, startMinutes: 780, endMinutes: 840 };
    expect(closedAt(worldOf({ constraints: [row] }), 5, 780)).toEqual({ kind: 'CLOSED', code: 'GRADE_RULE', params: {} });
  });

  it("is another school's hold on the teacher, named OTHER_SCHOOL with the school", () => {
    const hold = { resourceKind: 'TEACHER' as const, resourceId: mover.teacherId!, dayOfWeek: 1, startTime: '09:00', endTime: '10:00', schools: ['Norra skolan'], kind: 'TEACHER_BUSY' as const };
    const world = worldOf({ holds: [hold] as never });
    expect(closedAt(world, 1, 540)).toEqual({ kind: 'CLOSED', code: 'OTHER_SCHOOL', params: { schools: 'Norra skolan' } });
    expect(closedAt(world, 1, 600).kind).not.toBe('CLOSED');
  });

  it("is a weekly row that makes the teacher or the class unavailable, named AVAILABILITY with what it closes", () => {
    const teacherRow = { resourceType: 'TEACHER', userId: mover.teacherId, roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 2, startMinutes: 840, endMinutes: 900 };
    const groupRow = { ...teacherRow, resourceType: 'STUDENT_GROUP', userId: null, studentGroupId: mover.studentGroupId, dayOfWeek: 3 };
    expect(closedAt(worldOf({ constraints: [teacherRow] }), 2, 840)).toEqual({ kind: 'CLOSED', code: 'AVAILABILITY', params: { resource: 'TEACHER' } });
    expect(closedAt(worldOf({ constraints: [groupRow] }), 3, 840)).toEqual({ kind: 'CLOSED', code: 'AVAILABILITY', params: { resource: 'GROUP' } });
  });

  it('is not the room while another room can be had: a closed room is then a question of another room', () => {
    const roomRow = { resourceType: 'ROOM', userId: null, roomId: mover.roomId, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 5, startMinutes: 840, endMinutes: 900 };
    const withRooms = worldOf({ constraints: [roomRow] }, ROOMS);
    const probe = at(probeStarts(withRooms, subjectOf(withRooms, mover), WINDOW), 5, 840);
    expect(probe.kind).toBe('CANDIDATE');
    if (probe.kind === 'CANDIDATE') {
      expect(probe.roomChanged).toBe(true);
      expect(probe.rooms.get(mover.id)).not.toBe(mover.roomId);
    }
  });

  it('is the room when no other room fits and no lesson holds it: the weekly row on the room, named with the resource it closes', () => {
    const roomRow = { resourceType: 'ROOM', userId: null, roomId: mover.roomId, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 5, startMinutes: 840, endMinutes: 900 };
    const world = worldOf({ constraints: [roomRow] });
    expect(at(probeStarts(world, subjectOf(world, mover), WINDOW), 5, 840)).toEqual({ kind: 'CLOSED', code: 'AVAILABILITY', params: { resource: 'ROOM' } });
  });

  it('is the room when no other room fits and no lesson holds it: a room lent to another school, named OTHER_SCHOOL with the school', () => {
    const hold = { resourceKind: 'ROOM' as const, resourceId: mover.roomId!, dayOfWeek: 5, startTime: '14:00', endTime: '15:00', schools: ['Norra skolan'], kind: 'ROOM_LENT' as const };
    const world = worldOf({ holds: [hold] as never });
    expect(at(probeStarts(world, subjectOf(world, mover), WINDOW), 5, 840)).toEqual({ kind: 'CLOSED', code: 'OTHER_SCHOOL', params: { schools: 'Norra skolan' } });
    // Another room that fits gets the lesson out of it instead.
    const withRooms = worldOf({ holds: [hold] as never }, ROOMS);
    expect(at(probeStarts(withRooms, subjectOf(withRooms, mover), WINDOW), 5, 840).kind).toBe('CANDIDATE');
  });
});

describe('a start closed as LUNCH says which (g557 L-6)', () => {
  /*
   * 7A and 7B each have a locked lesson 11:00-12:00 on Monday, the lunch window is 11:00-12:30 and the break 30 minutes: 12:00-12:30 is each class's one break. N is a nivågrupp
   * of a pupil of each. N's lesson at 10:00-11:00 asked to land 12:00-13:00 takes both classes' only break, and asked to land on a meal the school placed lies on that meal.
   */
  const lesson = (id: string, group: string, start: number, end: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
    ...base.data.lessons[0]!,
    id,
    studentGroupId: group,
    groupName: group,
    teacherId: `t-${id}`,
    coTeacherId: null,
    roomId: null,
    dayOfWeek: 1,
    startMinutes: start,
    endMinutes: end,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isLocked: true,
    isGenerated: false,
    extraGroupIds: [],
    studentIds: [],
    ...over,
  });
  const group = (id: string, kind: 'CLASS' | 'TEACHING_GROUP') => ({ id, name: id, kind, halfOfId: null, replacesSubjectId: null, gradeLevel: 7 });
  const mover = lesson('n', 'N', 600, 660);
  const lunchWorld = (sittings: SwapData['sittings'] = []): PossibleWorld => {
    const context = new SwapContext({
      ...base.data,
      lessons: [lesson('a', '7A', 660, 720), lesson('b', '7B', 660, 720), mover],
      posts: [],
      blocks: [],
      frames: [],
      sittings,
      constraints: [],
      holds: [],
      groups: [group('7A', 'CLASS'), group('7B', 'CLASS'), group('N', 'TEACHING_GROUP')],
      rosters: {
        membersByGroup: new Map([
          ['7A', new Set(['p1'])],
          ['7B', new Set(['p2'])],
          ['N', new Set(['p1', 'p2'])],
        ]),
        groupsByStudent: new Map([
          ['p1', new Set(['7A', 'N'])],
          ['p2', new Set(['7B', 'N'])],
        ]),
        homeMembers: [
          { id: 'p1', studentGroupId: '7A' },
          { id: 'p2', studentGroupId: '7B' },
        ],
        homeClassOf: new Map([
          ['p1', '7A'],
          ['p2', '7B'],
        ]),
        gradeOfGroup: new Map([
          ['7A', 7],
          ['7B', 7],
          ['N', null],
        ]),
        halfPairs: [],
        unplacedShare: new Map(),
      },
      lunch: { start: 660, end: 750, minutes: 30 },
    });
    return { context, rooms: [], wishes: [], needsOf: () => NEEDS };
  };

  it('names the class that would be left with no break, and nothing more when the lesson lies on a meal the school placed', () => {
    const noBreak = lunchWorld();
    const taken = at(probeStarts(noBreak, subjectOf(noBreak, mover), WINDOW), 1, 720);
    expect(taken).toEqual({ kind: 'CLOSED', code: 'LUNCH', params: { noBreak: 1, className: expect.stringMatching(/^7[AB]$/) } });

    const sittings = [{ studentGroupId: '7A', dayOfWeek: 1, startMinutes: 720, endMinutes: 750, placed: true }];
    const placed = lunchWorld(sittings);
    expect(at(probeStarts(placed, subjectOf(placed, mover), WINDOW), 1, 720)).toEqual({ kind: 'CLOSED', code: 'LUNCH', params: {} });
  });

  it('says what took part beside the lessons when the school\'s own hours do (`also`, g662 L-2), and nothing of it when they do not', () => {
    const world = lunchWorld();
    const verdict = (also: string | undefined) => [{ classId: '7A', className: '7A', dayOfWeek: 1, kind: 'NO_BREAK' as const, ...(also === undefined ? {} : { causes: 'locked_closed', also }) }];
    const spy = jest.spyOn(world.context, 'lunchVerdicts');
    spy.mockReturnValue(verdict('closed'));
    expect(at(probeStarts(world, subjectOf(world, mover), WINDOW), 1, 720)).toEqual({ kind: 'CLOSED', code: 'LUNCH', params: { noBreak: 1, className: '7A', also: 'closed' } });
    spy.mockReturnValue(verdict('closed_declared_served'));
    expect(at(probeStarts(world, subjectOf(world, mover), WINDOW), 1, 720)).toMatchObject({ params: { also: 'closed_declared_served' } });
    spy.mockReturnValue(verdict(undefined));
    expect(at(probeStarts(world, subjectOf(world, mover), WINDOW), 1, 720)).toEqual({ kind: 'CLOSED', code: 'LUNCH', params: { noBreak: 1, className: '7A' } });
    spy.mockRestore();
  });

  it('marks a start that only the week as it stands refuses (`board`), and says when the odd and the even weeks are counted together (L1b)', () => {
    const world = lunchWorld();
    const found = { classId: '7A', className: '7A', dayOfWeek: 1, kind: 'NO_BREAK' as const, bothWeeks: true as const };
    // `own` is Generera's question: it finds nothing, the proposal's (both questions) does.
    const spy = jest.spyOn(world.context, 'lunchVerdicts').mockImplementation((_landings, _leaving, own) => (own ? [] : [found]));
    expect(at(probeStarts(world, subjectOf(world, mover), WINDOW), 1, 720)).toEqual({ kind: 'CLOSED', code: 'LUNCH', params: { noBreak: 1, className: '7A', board: 1, bothWeeks: 1 } });
    spy.mockRestore();
  });
});

describe('another room', () => {
  // Class c1's lesson wants Tuesday 15:00; its room r1 is held by another class's lesson then, the teacher and the class are free.
  const mover = base.data.lessons.find((lesson) => lesson.dayOfWeek === 1)!;
  const taker: SwapLesson = { ...mover, id: 'taker', studentGroupId: 'c9', groupName: 'C9', teacherId: 'tx', dayOfWeek: 2, startMinutes: 900, endMinutes: 960 };
  const data = { lessons: [...base.data.lessons, taker].map((lesson) => (lesson.id === taker.id ? { ...lesson, roomId: mover.roomId } : lesson)) };

  it('offers the best free room that fits when only the room is taken, and says it changed', () => {
    const world = worldOf(data, ROOMS);
    const probe = at(probeStarts(world, subjectOf(world, mover), { ...WINDOW, toMinutes: 1000 }), 2, 900);
    expect(probe.kind).toBe('CANDIDATE');
    if (probe.kind === 'CANDIDATE') {
      expect(probe.roomChanged).toBe(true);
      expect(probe.rooms.get(mover.id)).not.toBe(mover.roomId);
    }
  });

  it('leaves the lesson in its own room when that is free', () => {
    const world = worldOf(data, ROOMS);
    const probe = at(probeStarts(world, subjectOf(world, mover), { ...WINDOW, toMinutes: 1000 }), 5, 900);
    expect(probe.kind).toBe('CANDIDATE');
    if (probe.kind === 'CANDIDATE') {
      expect(probe.roomChanged).toBe(false);
      expect(probe.rooms.get(mover.id)).toBe(mover.roomId);
    }
  });

  it('names the lesson in the room when no other room fits', () => {
    const world = worldOf(data, [{ ...ROOMS[0]!, id: mover.roomId! }]);
    const probe = at(probeStarts(world, subjectOf(world, mover), { ...WINDOW, toMinutes: 1000 }), 2, 900);
    expect(probe).toEqual({ kind: 'IN_THE_WAY', blocker: expect.objectContaining({ id: 'taker' }) });
  });
});

describe('a room for a lesson that stands nowhere yet (E19)', () => {
  // A brick of class c1 with no room, asked about Tuesday 15:00, when another class's lesson holds the room the seeded lesson had.
  const mover = base.data.lessons.find((lesson) => lesson.dayOfWeek === 1)!;
  const taker: SwapLesson = { ...mover, id: 'taker', studentGroupId: 'c9', groupName: 'C9', teacherId: 'tx', dayOfWeek: 2, startMinutes: 900, endMinutes: 960, roomId: 'r1' };
  const brick: SwapLesson = { ...mover, id: 'brick#0', roomId: null, isLocked: false, isGenerated: false };
  const data = { lessons: [...base.data.lessons, taker] };
  const probe = (rooms: RoomFact[], over: { unplaced?: boolean; giveRoom?: boolean } = {}) => {
    const world = worldOf(data, rooms, [], [brick]);
    const subject = subjectOf(world, brick, over.unplaced ?? true);
    return probeAt(world, subject, prepare(world, subject), 2, 900, over.giveRoom === false ? {} : { giveRoom: true });
  };

  it('is given the first free room the generator would choose, and not one a lesson holds then', () => {
    const found = probe(ROOMS);
    expect(found).toMatchObject({ kind: 'CANDIDATE', roomChanged: false, roomless: false });
    if (found.kind !== 'CANDIDATE') return;
    const room = found.rooms.get(brick.id);
    expect(room).not.toBeNull();
    expect(room).not.toBe('r1');
    expect(ROOMS.map((entry) => entry.id)).toContain(room);
  });

  it('is said to have none when every room that fits is held, and is still a candidate: the time is free, the rooms are not', () => {
    const found = probe([ROOMS[0]!]);
    expect(found).toMatchObject({ kind: 'CANDIDATE', roomless: true });
    if (found.kind === 'CANDIDATE') expect(found.rooms.get(brick.id)).toBeNull();
  });

  it('is left as it was for the fill, which chooses the room itself: no room asked, none said to be missing', () => {
    const found = probe([ROOMS[0]!], { giveRoom: false });
    expect(found).toMatchObject({ kind: 'CANDIDATE', roomless: false });
    if (found.kind === 'CANDIDATE') expect(found.rooms.get(brick.id)).toBeNull();
  });

  it('is not done for a lesson that stands: one with no room keeps none', () => {
    const found = probe(ROOMS, { unplaced: false });
    expect(found).toMatchObject({ kind: 'CANDIDATE', roomless: false });
    if (found.kind === 'CANDIDATE') expect(found.rooms.get(brick.id)).toBeNull();
  });

  it('leaves a room the school lets several lessons share to the judge, and names the first room that nobody holds', () => {
    const world = worldOf(data, ROOMS, [], [brick]);
    const landing = { lesson: brick, to: { dayOfWeek: 2, startMinutes: 900, endMinutes: 960 } };
    const first = freeRoomFor(world, landing, new Set([brick.id]), new Set([brick.id]));
    expect(first).toBeDefined();
    expect(first!.id).not.toBe('r1');
    // Taken by a lesson that moves to the same time, the room is not offered either.
    const next = freeRoomFor(world, landing, new Set([brick.id]), new Set([brick.id]), [{ roomId: first!.id, to: landing.to }]);
    expect(next).toBeDefined();
    expect(next!.id).not.toBe(first!.id);
    // And it is the room's whole kind that is asked: none that fits, none given.
    expect(freeRoomFor({ ...world, needsOf: () => ({ ...NEEDS, requiredRoomTypeId: 'gym' }) }, landing, new Set(), new Set())).toBeUndefined();
  });

  it('does not say that no room is free when the only room that fits is one the school lets several lessons share: it says a shared room may be chosen (g765)', () => {
    // r1 is held by `taker` then, and shared: the prune does not call it taken and the judge counts the seats. The brick is given none, and is not said to have none free.
    const shared = new SwapContext({ ...base.data, ...data }, { unplaced: [brick], sharedRooms: new Set(['r1']) });
    const world: PossibleWorld = { context: shared, rooms: [ROOMS[0]!], wishes: [], needsOf: () => NEEDS };
    const subject = subjectOf(world, brick, true);
    const found = probeAt(world, subject, prepare(world, subject), 2, 900, { giveRoom: true });
    expect(found).toMatchObject({ kind: 'CANDIDATE', roomless: false, sharedRoom: true });
    if (found.kind === 'CANDIDATE') expect(found.rooms.get(brick.id)).toBeNull();
    // The same room when the school does not let it be shared: it is held, no room is free, and none is said to be.
    const unshared = new SwapContext({ ...base.data, ...data }, { unplaced: [brick] });
    const plain: PossibleWorld = { context: unshared, rooms: [ROOMS[0]!], wishes: [], needsOf: () => NEEDS };
    expect(probeAt(plain, subjectOf(plain, brick, true), prepare(plain, subjectOf(plain, brick, true)), 2, 900, { giveRoom: true })).toMatchObject({ kind: 'CANDIDATE', roomless: true, sharedRoom: false });
    // A shared room that is the only one free is not given by `freeRoomFor`, which leaves it to the judge, and the cost of a start with one is the cost of a start with a given room.
    expect(freeRoomFor(world, { lesson: brick, to: { dayOfWeek: 2, startMinutes: 900, endMinutes: 960 } }, new Set([brick.id]), new Set([brick.id]))).toBeUndefined();
    const start = { dayOfWeek: 2, startMinutes: 900, rooms: new Map<string, string | null>([[brick.id, null]]), roomChanged: false };
    expect(costOf(world, subject, { ...start, sharedRoom: true }).score).toBe(costOf(world, subject, { ...start, roomless: false }).score);
    expect(costOf(world, subject, { ...start, sharedRoom: true }).sharedRoom).toBe(true);
  });

  it('says nothing of a room that is lacking when the school has none that may take the lesson: no rooms at all, or none of the kind the subject demands (g765)', () => {
    const none = worldOf(data, [], [], [brick]);
    const noRooms = probeAt(none, subjectOf(none, brick, true), prepare(none, subjectOf(none, brick, true)), 2, 900, { giveRoom: true });
    expect(noRooms).toMatchObject({ kind: 'CANDIDATE', roomless: false, sharedRoom: false });
    const demanding: PossibleWorld = { ...worldOf(data, ROOMS, [], [brick]), needsOf: () => ({ ...NEEDS, requiredRoomTypeId: 'gym' }) };
    const noKind = probeAt(demanding, subjectOf(demanding, brick, true), prepare(demanding, subjectOf(demanding, brick, true)), 2, 900, { giveRoom: true });
    expect(noKind).toMatchObject({ kind: 'CANDIDATE', roomless: false, sharedRoom: false });
  });

  it('puts a start with no room after any start that has one, whatever else the start does to the week', () => {
    const world = worldOf(data, ROOMS, [], [brick]);
    const subject = subjectOf(world, brick, true);
    const start = { dayOfWeek: 2, startMinutes: 900, rooms: new Map<string, string | null>([[brick.id, null]]), roomChanged: false };
    const without = costOf(world, subject, { ...start, roomless: true });
    const withRoom = costOf(world, subject, { ...start, rooms: new Map([[brick.id, 'r2']]), roomless: false });
    expect(without.roomless).toBe(true);
    expect(without.score - withRoom.score).toBe(POSSIBLE_SCORE.NO_ROOM);
    expect([without, withRoom].sort(byScore)[0]).toBe(withRoom);
  });
});

describe('another room under the school\'s LOCK rules (g524 M-1)', () => {
  // The same Tuesday as above: the lesson's own room is held by another class's lesson, the teacher and the class are free, and five rooms fit by the seats.
  const mover = base.data.lessons.find((lesson) => lesson.dayOfWeek === 1)!;
  const taker: SwapLesson = { ...mover, id: 'taker', studentGroupId: 'c9', groupName: 'C9', teacherId: 'tx', dayOfWeek: 2, startMinutes: 900, endMinutes: 960 };
  const data = { lessons: [...base.data.lessons, taker].map((lesson) => (lesson.id === taker.id ? { ...lesson, roomId: mover.roomId } : lesson)) };
  const probeWith = (locked: ReadonlySet<string> | null): Probe => {
    const world: PossibleWorld = { ...worldOf(data, ROOMS), lockedRoomsOf: () => locked };
    return at(probeStarts(world, subjectOf(world, mover), { ...WINDOW, toMinutes: 1000 }), 2, 900);
  };
  const others = ROOMS.map((room) => room.id).filter((id) => id !== mover.roomId);

  it('gives the lesson the best free room the rule leaves, and not the best free room there is', () => {
    // Without a rule the first by the generator\'s order is given; locked to the last of the others, that one is.
    const free = probeWith(null);
    const last = others.at(-1)!;
    expect(free.kind === 'CANDIDATE' && free.rooms.get(mover.id)).not.toBe(last);
    const locked = probeWith(new Set([last]));
    expect(locked.kind).toBe('CANDIDATE');
    if (locked.kind === 'CANDIDATE') {
      expect(locked.roomChanged).toBe(true);
      expect(locked.rooms.get(mover.id)).toBe(last);
    }
  });

  it('says the lesson is in the way when the rooms the rule leaves are all taken (the own room is held), and not that another room would do', () => {
    const probe = probeWith(new Set([mover.roomId!]));
    expect(probe).toEqual({ kind: 'IN_THE_WAY', blocker: expect.objectContaining({ id: 'taker' }) });
    // A rule naming rooms that are gone leaves no room at all.
    expect(probeWith(new Set()).kind).toBe('IN_THE_WAY');
  });

  it('leaves a lesson whose rule is absent as it was: no rule reaches it', () => {
    const probe = probeWith(null);
    expect(probe.kind).toBe('CANDIDATE');
  });
});

describe('what a room must satisfy (the generator’s own rule)', () => {
  const room = (over: Partial<RoomFact> = {}): RoomFact => ({ id: 'r', name: 'R', capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null, ...over });
  const needs = (over: Partial<RoomNeeds> = {}): RoomNeeds => ({ ...NEEDS, studentGroupSize: 25, requiredRoomTypeId: null, ...over });

  it('is big enough, of the type the subject needs, and takes the whole year span of the group', () => {
    expect(roomAllowed(room({ capacity: 24 }), needs())).toBe(false);
    expect(roomAllowed(room({ capacity: 25 }), needs())).toBe(true);
    expect(roomAllowed(room({ capacity: null }), needs())).toBe(true);
    expect(roomAllowed(room({ roomTypeId: 'slojd' }), needs({ requiredRoomTypeId: 'idrott' }))).toBe(false);
    expect(roomAllowed(room({ roomTypeId: 'idrott' }), needs({ requiredRoomTypeId: 'idrott' }))).toBe(true);
    // The room takes years 4–6; a group of 6–7 is not inside it, half in is not allowed.
    expect(roomAllowed(room({ minGradeLevel: 4, maxGradeLevel: 6 }), needs({ minGradeLevel: 6, maxGradeLevel: 7 }))).toBe(false);
    expect(roomAllowed(room({ minGradeLevel: 4, maxGradeLevel: 6 }), needs({ minGradeLevel: 5, maxGradeLevel: 6 }))).toBe(true);
    // A group whose years are unknown is let through.
    expect(roomAllowed(room({ minGradeLevel: 4, maxGradeLevel: 6 }), needs({ minGradeLevel: null, maxGradeLevel: null }))).toBe(true);
  });

  it('orders the rooms: the lesson’s own kind first, then the smallest that is big enough, then its own building', () => {
    const own = room({ id: 'own', roomTypeId: 'klass', building: 'A' });
    const ordered = roomsByFit(
      [
        room({ id: 'big', name: 'Big', capacity: 60, roomTypeId: 'klass' }),
        room({ id: 'other-kind', name: 'Kind', capacity: 26, roomTypeId: 'grupp' }),
        room({ id: 'snug', name: 'Snug', capacity: 26, roomTypeId: 'klass', building: 'B' }),
        room({ id: 'snug-a', name: 'SnugA', capacity: 26, roomTypeId: 'klass', building: 'A' }),
        room({ id: 'small', name: 'Small', capacity: 10, roomTypeId: 'klass' }),
      ],
      needs(),
      own,
    ).map((candidate) => candidate.id);
    expect(ordered).toEqual(['snug-a', 'snug', 'big', 'other-kind']);
  });

  it('leaves a kind of room that some subject demands to the lesson that demands it: a lesson that demands none has the other rooms first, whatever their names and seats (E18)', () => {
    const rooms = [
      room({ id: 'art', name: 'Bildsal 1', capacity: 30, roomTypeId: 'bild', demanded: true }),
      room({ id: 'gym', name: 'Gymnastiksal 1', capacity: 26, roomTypeId: 'gymnastik', demanded: true }),
      room({ id: 'sal-b', name: 'Sal 02', capacity: 40, roomTypeId: 'klass', demanded: false }),
      room({ id: 'sal-a', name: 'Sal 01', capacity: 30, roomTypeId: 'klass', demanded: false }),
    ];
    // An ordinary lesson: the rooms of no subject's kind first (the smaller first among them), the demanded ones after (the smaller first).
    expect(roomsByFit(rooms, needs(), undefined).map((candidate) => candidate.id)).toEqual(['sal-a', 'sal-b', 'gym', 'art']);
    // A lesson that demands a kind has only rooms of it, and is not asked to avoid them.
    expect(roomsByFit(rooms, needs({ requiredRoomTypeId: 'bild' }), undefined).map((candidate) => candidate.id)).toEqual(['art']);
    // The facts made without the school's subjects (absent) order as before: the smallest that is big enough, then the name.
    const plain = rooms.map(({ demanded, ...rest }) => { void demanded; return rest; });
    expect(roomsByFit(plain, needs(), undefined).map((candidate) => candidate.id)).toEqual(['gym', 'art', 'sal-a', 'sal-b']);
    // The lesson's own kind still comes first: a lesson that stands in the gymnasium and moves is offered a gymnasium before a classroom.
    expect(roomsByFit(rooms, needs(), rooms[1]).map((candidate) => candidate.id)).toEqual(['gym', 'sal-a', 'sal-b', 'art']);
  });

  it('keeps to the rooms the school\'s LOCK rules leave the lesson, besides the seats, the type and the years: a room outside them is no room that may take it', () => {
    const rooms = [room({ id: 'a', name: 'A' }), room({ id: 'b', name: 'B' }), room({ id: 'c', name: 'C', capacity: 5 }), room({ id: 'd', name: 'D' })];
    expect(roomsByFit(rooms, needs(), undefined).map((candidate) => candidate.id)).toEqual(['a', 'b', 'd']);
    // Locked to b, c and d: c is too small for the class, so the lock cannot bring it back; a is outside the lock.
    expect(roomsByFit(rooms, needs(), undefined, new Set(['b', 'c', 'd'])).map((candidate) => candidate.id)).toEqual(['b', 'd']);
    // A rule that names rooms that are gone leaves none; no rule (null) leaves them all.
    expect(roomsByFit(rooms, needs(), undefined, new Set())).toEqual([]);
    expect(roomsByFit(rooms, needs(), undefined, null).map((candidate) => candidate.id)).toEqual(['a', 'b', 'd']);
  });
});

describe('a school\'s LOCK rule that leaves a lesson no room (g528 L-4)', () => {
  const room = (over: Partial<RoomFact> = {}): RoomFact => ({ id: 'r', name: 'R', capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null, ...over });
  const needs: RoomNeeds = { ...NEEDS, studentGroupSize: 25 };
  const rooms = [room({ id: 'a' }), room({ id: 'b' }), room({ id: 'small', capacity: 5 })];

  it('is so when the rule names only rooms that are gone, or rooms the seats, the type or the years rule out, while other rooms would do', () => {
    expect(lockLeavesNoRoom(rooms, needs, new Set())).toBe(true);
    expect(lockLeavesNoRoom(rooms, needs, new Set(['gone']))).toBe(true);
    expect(lockLeavesNoRoom(rooms, needs, new Set(['small']))).toBe(true);
  });

  it('is not when the rule leaves a room that does, when no rule reaches the lesson, and when no room would do without the rule', () => {
    expect(lockLeavesNoRoom(rooms, needs, new Set(['b', 'small']))).toBe(false);
    expect(lockLeavesNoRoom(rooms, needs, null)).toBe(false);
    // Nothing has the seats whatever the rule says: the rule is not what the lesson lacks.
    expect(lockLeavesNoRoom(rooms, { ...needs, studentGroupSize: 60 }, new Set(['a']))).toBe(false);
    expect(lockLeavesNoRoom([], needs, new Set())).toBe(false);
  });
});

describe('the order is the written cost', () => {
  /** The idle minutes of one body over the week: every gap of 15 minutes or more between its lessons of a day. */
  function idle(slots: Array<{ day: number; start: number; end: number }>): number {
    let sum = 0;
    for (let day = 1; day <= 7; day += 1) {
      const sorted = slots.filter((slot) => slot.day === day).sort((a, b) => a.start - b.start);
      let reach = -1;
      for (const slot of sorted) {
        if (reach >= 0 && slot.start - reach >= 15) sum += slot.start - reach;
        reach = Math.max(reach, slot.end);
      }
    }
    return sum;
  }
  const slotOf = (lesson: SwapLesson) => ({ day: lesson.dayOfWeek, start: lesson.startMinutes, end: lesson.endMinutes });

  it('is the swap search’s own figure for every candidate, counted again by hand, and the best is first', () => {
    const world = worldOf();
    const lessons = base.data.lessons;
    let compared = 0;
    for (const lesson of lessons.slice(0, 12)) {
      const subject = subjectOf(world, lesson);
      const costed = probeStarts(world, subject, { days: [1, 2, 3, 4, 5], fromMinutes: 480, toMinutes: 900, stepMinutes: 60 })
        .flatMap(({ dayOfWeek, startMinutes, probe }) => (probe.kind === 'CANDIDATE' ? [costOf(world, subject, { dayOfWeek, startMinutes, rooms: probe.rooms, roomChanged: probe.roomChanged })] : []))
        .sort(byScore);
      const pupils = base.pupilsOf.get(lesson.studentGroupId)!.length;
      const classLessons = lessons.filter((other) => other.studentGroupId === lesson.studentGroupId);
      const teacherLessons = lessons.filter((other) => other.teacherId === lesson.teacherId);
      const byHand = (candidate: { dayOfWeek: number; startMinutes: number }) => {
        const moved = { day: candidate.dayOfWeek, start: candidate.startMinutes, end: candidate.startMinutes + 60 };
        const swapped = (all: SwapLesson[]) => all.map((other) => (other.id === lesson.id ? moved : slotOf(other)));
        const pupilDelta = pupils * (idle(swapped(classLessons)) - idle(classLessons.map(slotOf)));
        const teacherDelta = idle(swapped(teacherLessons)) - idle(teacherLessons.map(slotOf));
        // swap-soft.ts SCORE: PUPIL_CLASS 25, MOVED_LESSON 5 (one lesson moved).
        return pupilDelta / 25 + teacherDelta + 5;
      };
      for (const candidate of costed) {
        expect(candidate.score).toBeCloseTo(byHand(candidate), 9);
        compared += 1;
      }
      const scores = costed.map((candidate) => candidate.score);
      expect(scores).toEqual([...scores].sort((a, b) => a - b));
    }
    expect(compared).toBeGreaterThan(100);
  });

  it('puts the earlier time first when two cost the same', () => {
    const tie = (day: number, start: number) => ({ dayOfWeek: day, startMinutes: start, endMinutes: start + 60, rooms: new Map(), roomChanged: false, roomless: false, sharedRoom: false, costs: [], wishes: { met: 0, avoided: 0 }, score: 3 });
    expect([tie(2, 480), tie(1, 540), tie(1, 480)].sort(byScore).map((entry) => [entry.dayOfWeek, entry.startMinutes])).toEqual([
      [1, 480],
      [1, 540],
      [2, 480],
    ]);
  });

  it('counts a wish for a free hour against the time, and a wish for a busy one for it, and charges another room a little', () => {
    const lesson = base.data.lessons[0]!;
    const free: WishRow = { resourceType: 'TEACHER', userId: lesson.teacherId, roomId: null, studentGroupId: null, dayOfWeek: 5, startMinutes: 480, endMinutes: 540, type: 'PREFERRED_FREE' };
    const busy: WishRow = { ...free, type: 'PREFERRED_BUSY' };
    const plain = worldOf();
    const start = { dayOfWeek: 5, startMinutes: 480, rooms: new Map([[lesson.id, lesson.roomId]]), roomChanged: false };
    const none = costOf(plain, subjectOf(plain, lesson), start);
    const worse = costOf({ ...plain, wishes: [free] }, subjectOf(plain, lesson), start);
    const better = costOf({ ...plain, wishes: [busy] }, subjectOf(plain, lesson), start);
    expect(worse.score - none.score).toBeCloseTo(POSSIBLE_SCORE.WISH, 9);
    expect(none.score - better.score).toBeCloseTo(POSSIBLE_SCORE.WISH, 9);
    expect(worse.wishes).toEqual({ met: 0, avoided: 1 });
    expect(better.wishes).toEqual({ met: 1, avoided: 0 });
    expect(costOf(plain, subjectOf(plain, lesson), { ...start, roomChanged: true }).score - none.score).toBeCloseTo(POSSIBLE_SCORE.ROOM_CHANGE, 9);
  });

  it('reads a wish only on the day, the hour and the resource it names', () => {
    const lesson = base.data.lessons[0]!;
    const row = (over: Partial<WishRow>): WishRow => ({ resourceType: 'TEACHER', userId: lesson.teacherId, roomId: null, studentGroupId: null, dayOfWeek: 2, startMinutes: 600, endMinutes: 660, type: 'PREFERRED_FREE', ...over });
    const slot = { dayOfWeek: 2, startMinutes: 600, endMinutes: 660 };
    expect(wishesOf([row({})], lesson, null, slot)).toEqual({ met: 0, avoided: 1 });
    expect(wishesOf([row({ dayOfWeek: 3 })], lesson, null, slot)).toEqual({ met: 0, avoided: 0 });
    expect(wishesOf([row({ startMinutes: 660, endMinutes: 720 })], lesson, null, slot)).toEqual({ met: 0, avoided: 0 });
    expect(wishesOf([row({ userId: 'someone-else' })], lesson, null, slot)).toEqual({ met: 0, avoided: 0 });
    expect(wishesOf([row({ resourceType: 'ROOM', userId: null, roomId: 'r9' })], lesson, 'r9', slot)).toEqual({ met: 0, avoided: 1 });
    expect(wishesOf([row({ resourceType: 'STUDENT_GROUP', userId: null, studentGroupId: lesson.studentGroupId, type: 'PREFERRED_BUSY' })], lesson, null, slot)).toEqual({ met: 1, avoided: 0 });
  });
});

describe('a brick, which stands nowhere yet', () => {
  const sample = base.data.lessons[0]!;
  const brick: SwapLesson = {
    ...sample,
    id: 'brick',
    subjectId: 'sx',
    subjectName: 'Nytt ämne',
    teacherId: 't1',
    roomId: null,
    dayOfWeek: 1,
    startMinutes: 0,
    endMinutes: 60,
  };

  it('is a unit of its own, and the figures before it is laid are the school without it', () => {
    const world = worldOf({}, ROOMS, [], [brick]);
    const subject = subjectOf(world, brick, true);
    expect(subject.unit.members).toEqual([brick]);
    expect(world.context.data.lessons.some((lesson) => lesson.id === 'brick')).toBe(false);

    const costed = probeStarts(world, subject, { days: [1, 2, 3, 4, 5], fromMinutes: 480, toMinutes: 900, stepMinutes: 60 })
      .flatMap(({ dayOfWeek, startMinutes, probe }) => (probe.kind === 'CANDIDATE' ? [costOf(world, subject, { dayOfWeek, startMinutes, rooms: probe.rooms, roomChanged: probe.roomChanged })] : []));
    expect(costed.length).toBeGreaterThan(5);
    const classLessons = base.data.lessons.filter((other) => other.studentGroupId === brick.studentGroupId);
    const idleOf = (slots: Array<{ day: number; start: number; end: number }>) => {
      let sum = 0;
      for (let day = 1; day <= 5; day += 1) {
        const sorted = slots.filter((slot) => slot.day === day).sort((a, b) => a.start - b.start);
        sorted.forEach((slot, index) => {
          if (index > 0 && slot.start - sorted[index - 1]!.end >= 15) sum += slot.start - sorted[index - 1]!.end;
        });
      }
      return sum;
    };
    const slots = classLessons.map((lesson) => ({ day: lesson.dayOfWeek, start: lesson.startMinutes, end: lesson.endMinutes }));
    for (const candidate of costed) {
      const pupils = base.pupilsOf.get(brick.studentGroupId)!.length;
      const withBrick = [...slots, { day: candidate.dayOfWeek, start: candidate.startMinutes, end: candidate.endMinutes }];
      const figure = candidate.costs.find((cost) => cost.code === 'PUPIL_GAPS')!;
      // Before: the class's week as it stands. After: the brick laid, as the pupils' idle minutes (weighted by the class's pupils).
      expect(figure.before).toBeCloseTo(pupils * idleOf(slots), 9);
      expect(figure.after).toBeCloseTo(pupils * idleOf(withBrick), 9);
    }
  });

  it('does not hold itself, nor anything of the school it has no teacher or class in common with, in its way', () => {
    const world = worldOf({}, ROOMS, [], [brick]);
    const probed = probeStarts(world, subjectOf(world, brick, true), { days: [1], fromMinutes: 480, toMinutes: 900, stepMinutes: 60 });
    // The teacher of the brick is t1: where t1 or the class holds it, something is in the way; everywhere else it may stand.
    for (const { startMinutes, probe } of probed) {
      const holding = base.data.lessons.filter(
        (other) => other.dayOfWeek === 1 && overlaps(startMinutes, startMinutes + 60, other.startMinutes, other.endMinutes) && (other.teacherId === 't1' || other.studentGroupId === brick.studentGroupId),
      );
      expect(probe.kind === 'CANDIDATE').toBe(holding.length === 0);
    }
  });
});

describe('runs', () => {
  const answer = (start: number, settled: Settled) => ({ dayOfWeek: 1, startMinutes: start, answer: settled });

  it('cuts starts into stretches of one answer, and a different answer or a gap starts a new one', () => {
    const closed: Settled = { kind: 'CLOSED', code: 'LUNCH', params: {} };
    const runs = runsOf(
      [
        answer(480, { kind: 'FREE' }),
        answer(485, { kind: 'FREE' }),
        answer(490, closed),
        answer(495, closed),
        answer(500, { kind: 'UNJUDGED' }),
        answer(505, { kind: 'FREE' }),
        { dayOfWeek: 2, startMinutes: 510, answer: { kind: 'FREE' } },
      ],
      5,
    );
    expect(runs).toEqual([
      { dayOfWeek: 1, fromMinutes: 480, toMinutes: 485, kind: 'FREE' },
      { dayOfWeek: 1, fromMinutes: 490, toMinutes: 495, kind: 'CLOSED', code: 'LUNCH', params: {} },
      { dayOfWeek: 1, fromMinutes: 505, toMinutes: 505, kind: 'FREE' },
      { dayOfWeek: 2, fromMinutes: 510, toMinutes: 510, kind: 'FREE' },
    ]);
  });

  it('carries the room a time in another room is free in, and cuts the run where the room changes (E3: Ledigt, annan sal läggs)', () => {
    const inRoom = (roomId: string): Settled => ({ kind: 'CHANGE', rooms: [{ lessonId: 'l1', roomId }] });
    const runs = runsOf([answer(480, inRoom('r2')), answer(485, inRoom('r2')), answer(490, inRoom('r3')), answer(495, { kind: 'FREE' })], 5);
    expect(runs).toEqual([
      { dayOfWeek: 1, fromMinutes: 480, toMinutes: 485, kind: 'CHANGE', rooms: [{ lessonId: 'l1', roomId: 'r2' }] },
      { dayOfWeek: 1, fromMinutes: 490, toMinutes: 490, kind: 'CHANGE', rooms: [{ lessonId: 'l1', roomId: 'r3' }] },
      { dayOfWeek: 1, fromMinutes: 495, toMinutes: 495, kind: 'FREE' },
    ]);
  });

  it('keeps two lessons in the way as two runs, and carries what the board needs of each kind', () => {
    const runs = runsOf(
      [
        answer(480, { kind: 'IN_THE_WAY', blockerId: 'a' }),
        answer(485, { kind: 'IN_THE_WAY', blockerId: 'b' }),
        answer(490, { kind: 'CROWDED', units: 3, locked: true }),
        answer(495, { kind: 'CROWDED', units: 3, locked: true }),
      ],
      5,
    );
    expect(runs).toEqual([
      { dayOfWeek: 1, fromMinutes: 480, toMinutes: 480, kind: 'IN_THE_WAY', blockerId: 'a' },
      { dayOfWeek: 1, fromMinutes: 485, toMinutes: 485, kind: 'IN_THE_WAY', blockerId: 'b' },
      { dayOfWeek: 1, fromMinutes: 490, toMinutes: 495, kind: 'CROWDED', units: 3, locked: true },
    ]);
  });
});

// A closed start is drawn with a word: Möjliga tider and Vad kan ligga här look up `boardPossible.closed.<code>`, and a code with no sentence shows as that key.
describe('the words of a closed start', () => {
  // Every ClosedCode, by name: tsc (test/tsconfig.json) refuses this record when the type has a code it lacks.
  const every: Record<ClosedCode, true> = {
    FRAME: true,
    LUNCH: true,
    GRADE_RULE: true,
    RAST: true,
    DAY_CAP: true,
    RAST_BEFORE: true,
    OTHER_SCHOOL: true,
    DISTRIBUTION: true,
    TEACHER_DAY_MINUTES: true,
    TEACHER_DAYS: true,
    TEACHER_LUNCH: true,
    TEACHER_DAILY_REST: true,
    PLACEMENT: true,
    AVAILABILITY: true,
    CHANGEOVER: true,
  };

  it.each(['sv', 'en'])('are in the web catalogue for every code (%s)', (locale) => {
    const catalogue = JSON.parse(readFileSync(join(__dirname, '..', '..', `web/messages/${locale}.json`), 'utf8')) as { boardPossible: { closed: Record<string, string> } };
    expect(Object.keys(every).filter((code) => !catalogue.boardPossible.closed[code])).toEqual([]);
  });
});
