import type { RoomFact } from '../calendar/possible-times';
import type { RoomNeeds } from '../optimization/room-eligibility';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import type { SwapData, SwapGroup } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import type { FillBrick, FillWorld } from './fill-plan';
import { planUnits, unitFamiliesOf, type UnitOptions } from './fill-units';

/*
 * GRUPPÄMNEN ÅRSKURSVIS (E14), the pure half: the groups a subject has in one year, with pupils from several classes, are laid as one unit, a lesson for each group at one
 * time. Small worlds laid by hand: three classes of year 7 (c1, c2, c3, three pupils each) and three groups (ga, gb, gc) that take one pupil from each class, on a Monday morning.
 */

const base = makeWorld({ seed: 5, classes: 3, perClass: 0 });
const NEEDS: RoomNeeds = { studentGroupSize: 3, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: null };
const WINDOW = { days: [1], fromMinutes: 480, toMinutes: 660 };
const ROOM = (id: string): RoomFact => ({ id, name: id.toUpperCase(), capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null });
const ROOMS = [ROOM('r1'), ROOM('r2'), ROOM('r3')];

/** The group that takes pupil number `n` of each class. */
function groupsOf(names: readonly string[], over: Partial<Record<string, Partial<SwapGroup>>> = {}, pupilsOf: Record<string, readonly string[]> = {}): Pick<SwapData, 'groups' | 'rosters'> {
  const groups: SwapGroup[] = [...base.data.groups];
  const rosters = { ...base.data.rosters, membersByGroup: new Map(base.data.rosters.membersByGroup), groupsByStudent: new Map([...base.data.rosters.groupsByStudent].map(([id, set]) => [id, new Set(set)])), gradeOfGroup: new Map(base.data.rosters.gradeOfGroup) };
  names.forEach((name, index) => {
    groups.push({ id: name, name, kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: null, gradeLevel: 7, ...over[name] });
    const pupils = pupilsOf[name] ?? base.classIds.map((classId) => `p-${classId}-${index + 1}`);
    rosters.membersByGroup.set(name, new Set(pupils));
    for (const pupil of pupils) rosters.groupsByStudent.get(pupil)!.add(name);
    rosters.gradeOfGroup.set(name, 7);
  });
  return { groups, rosters };
}

const brickOf = (key: string, groupId: string, teacherId: string, over: Partial<SwapLesson> = {}, minutes = 60): FillBrick => ({
  key,
  lesson: {
    id: `fill:${key}`,
    subjectId: 's1',
    subjectName: 'Språk',
    studentGroupId: groupId,
    groupName: groupId.toUpperCase(),
    teacherId,
    coTeacherId: null,
    roomId: null,
    dayOfWeek: 1,
    startMinutes: 0,
    endMinutes: minutes,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isLocked: false,
    isGenerated: false,
    extraGroupIds: [],
    studentIds: [],
    ...over,
  },
});

const closed = (teacherId: string, start: number, end: number): SwapData['constraints'][number] => ({
  resourceType: 'TEACHER',
  userId: teacherId,
  roomId: null,
  studentGroupId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  dayOfWeek: 1,
  startMinutes: start,
  endMinutes: end,
});

function worldWith(data: Partial<SwapData> = {}, over: Partial<FillWorld> = {}): FillWorld {
  return { data: { ...base.data, lessons: [], posts: [], ...groupsOf(['ga', 'gb', 'gc']), ...data }, rooms: ROOMS, wishes: [], needsOf: () => NEEDS, closedWeeks: null, sharedRooms: new Set(), ...over };
}

/** A lesson of each group, taught by t1, t2, t3. */
const three = (nth = 1): FillBrick[] => [brickOf(`a.${nth}`, 'ga', 't1'), brickOf(`b.${nth}`, 'gb', 't2'), brickOf(`c.${nth}`, 'gc', 't3')];
const options = (over: Partial<UnitOptions> = {}): UnitOptions => ({ stepMinutes: 60, ...over });
const at = (list: ReadonlyArray<{ brick: FillBrick; startMinutes: number }>): Array<[string, number]> => list.map((entry) => [entry.brick.key, entry.startMinutes]);

describe('which groups are a unit', () => {
  it('takes the groups a subject has in a year, with pupils from several classes, as one family', () => {
    const families = unitFamiliesOf(worldWith(), three());
    expect(families).toHaveLength(1);
    expect(families[0]!.members.map((list) => list.map((brick) => brick.key))).toEqual([['a.1'], ['b.1'], ['c.1']]);
  });

  it('is no unit when the groups are the classes themselves, or a lone group', () => {
    const classes = [brickOf('x1', 'c1', 't1'), brickOf('x2', 'c2', 't2'), brickOf('x3', 'c3', 't3')];
    expect(unitFamiliesOf(worldWith(), classes)).toEqual([]);
    expect(unitFamiliesOf(worldWith(), [brickOf('a.1', 'ga', 't1')])).toEqual([]);
  });

  it('leaves out a half, a group that replaces a subject, and a group whose pupils are all of one class', () => {
    const world = worldWith(groupsOf(['ga', 'gb', 'gc'], { gb: { halfOfId: 'c1' }, gc: { replacesSubjectId: 's9' } }));
    expect(unitFamiliesOf(world, three())).toEqual([]);
    const oneClass = worldWith(groupsOf(['ga', 'gb']));
    oneClass.data.rosters.membersByGroup.set('gb', new Set(['p-c1-2', 'p-c1-3']));
    expect(unitFamiliesOf(oneClass, [brickOf('a.1', 'ga', 't1'), brickOf('b.1', 'gb', 't2')])).toEqual([]);
  });

  it('keeps a group out of the unit that shares a pupil with one taken, or a teacher', () => {
    const shared = worldWith();
    shared.data.rosters.membersByGroup.set('gb', new Set([...shared.data.rosters.membersByGroup.get('gb')!, 'p-c1-1']));
    expect(unitFamiliesOf(shared, three())[0]!.members.map((list) => list[0]!.key)).toEqual(['a.1', 'c.1']);
    const sameTeacher = [brickOf('a.1', 'ga', 't1'), brickOf('b.1', 'gb', 't1'), brickOf('c.1', 'gc', 't3')];
    expect(unitFamiliesOf(worldWith(), sameTeacher)[0]!.members.map((list) => list[0]!.key)).toEqual(['a.1', 'c.1']);
  });

  it('keeps lessons of other lengths, and other subjects, in families of their own', () => {
    const bricks = [...three(), brickOf('a.2', 'ga', 't1', {}, 40), brickOf('b.2', 'gb', 't2', {}, 40), brickOf('c.9', 'gc', 't3', { subjectId: 's2' })];
    const families = unitFamiliesOf(worldWith(), bricks);
    // The other subject has one group only, so it is no family; the two lengths are two.
    expect(families.map((family) => family.members.map((list) => list.map((brick) => brick.key)))).toEqual([
      [['a.2'], ['b.2']],
      [['a.1'], ['b.1'], ['c.1']],
    ]);
  });

  it('keeps lessons of other weeks in families of their own: a term\'s, and the odd weeks\'', () => {
    const bricks = [brickOf('a.1', 'ga', 't1'), brickOf('b.1', 'gb', 't2', { recurrence: 'ODD_WEEKS' }), brickOf('c.1', 'gc', 't3', { startDate: '2026-08-17', endDate: '2026-12-18' })];
    expect(unitFamiliesOf(worldWith(), bricks)).toEqual([]);
    const together = [brickOf('a.1', 'ga', 't1', { recurrence: 'ODD_WEEKS' }), brickOf('b.1', 'gb', 't2', { recurrence: 'ODD_WEEKS' })];
    expect(unitFamiliesOf(worldWith(), together)).toHaveLength(1);
  });

  it('leaves out a lesson that is shared with other groups', () => {
    const shared = [brickOf('a.1', 'ga', 't1', { extraGroupIds: ['gb'] }), brickOf('b.1', 'gb', 't2'), brickOf('c.1', 'gc', 't3')];
    expect(unitFamiliesOf(worldWith(), shared)[0]!.members.map((list) => list[0]!.key)).toEqual(['b.1', 'c.1']);
  });

  it('cuts the cards at the group with the fewest lessons', () => {
    const bricks = [...three(1), ...three(2), brickOf('a.3', 'ga', 't1')];
    const family = unitFamiliesOf(worldWith(), bricks)[0]!;
    expect(family.members.map((list) => list.map((brick) => brick.key))).toEqual([
      ['a.1', 'a.2'],
      ['b.1', 'b.2'],
      ['c.1', 'c.2'],
    ]);
  });
});

describe('a unit is a lesson for each group at one time', () => {
  it('lays the groups at the same time, each in a room of its own, locked, and tells nothing is left', async () => {
    const plan = await planUnits(worldWith(), three(), WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['a.1', 480],
      ['b.1', 480],
      ['c.1', 480],
    ]);
    expect(new Set(plan.placed.map((entry) => entry.roomId)).size).toBe(3);
    expect(plan.standing.map((lesson) => [lesson.isLocked, lesson.isGenerated])).toEqual([
      [true, false],
      [true, false],
      [true, false],
    ]);
    expect(plan.singles).toEqual([]);
    expect(plan.stats).toMatchObject({ families: 1, cards: 1, cardsLaid: 1, partial: 0, bricksInCards: 3 });
  });

  it('lays a second lesson of the unit on another time than the first', async () => {
    const plan = await planUnits(worldWith(), [...three(1), ...three(2)], WINDOW, options());
    const starts = new Map(at(plan.placed));
    expect(starts.get('a.1')).toBe(starts.get('c.1'));
    expect(starts.get('a.2')).toBe(starts.get('c.2'));
    expect(starts.get('a.1')).not.toBe(starts.get('a.2'));
  });

  it('takes the time every group\'s teacher is free at', async () => {
    const world = worldWith({ constraints: [closed('t2', 480, 600)] });
    const plan = await planUnits(world, three(), WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['a.1', 600],
      ['b.1', 600],
      ['c.1', 600],
    ]);
  });

  it('lays the most groups that can stand at one time when no time holds all of them, and leaves the rest to the single step', async () => {
    // t1 is free from 09:00, t3 only until 09:00: no time holds the three; b and c can stand at 08:00 and a and b at 09:00 and 10:00, and the earliest of the equal goes first.
    const world = worldWith({ constraints: [closed('t1', 480, 540), closed('t3', 540, 660)] });
    const plan = await planUnits(world, three(), WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['b.1', 480],
      ['c.1', 480],
    ]);
    expect(plan.singles.map((brick) => brick.key)).toEqual(['a.1']);
    expect(plan.stats).toMatchObject({ cards: 1, cardsLaid: 1, partial: 1, bricksInCards: 2 });
  });

  it('prefers the time with the most groups to a cheaper time with fewer', async () => {
    // t1 is free from 09:00 and t3 from 10:00: the three can stand at 10:00 only, and two could stand earlier.
    const world = worldWith({ constraints: [closed('t3', 480, 600), closed('t1', 480, 540)] });
    const plan = await planUnits(world, three(), WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['a.1', 600],
      ['b.1', 600],
      ['c.1', 600],
    ]);
  });

  it('lays what is left of a card at another time: four groups of two classes each, the first two at 08:00 and the last two at 09:00', async () => {
    // Each group has pupils from two of the three classes and no two share a pupil. t3 and t4 are closed at 08:00, t1 and t2 from 09:00: no time holds the four, and two and two do.
    const pupilsOf = { ga: ['p-c1-1', 'p-c2-1'], gb: ['p-c1-2', 'p-c2-2'], gc: ['p-c3-1', 'p-c1-3'], gd: ['p-c3-2', 'p-c2-3'] };
    const world = worldWith({ ...groupsOf(['ga', 'gb', 'gc', 'gd'], {}, pupilsOf), constraints: [closed('t3', 480, 540), closed('t4', 480, 540), closed('t1', 540, 660), closed('t2', 540, 660)] });
    const four = [brickOf('a.1', 'ga', 't1'), brickOf('b.1', 'gb', 't2'), brickOf('c.1', 'gc', 't3'), brickOf('d.1', 'gd', 't4')];
    const plan = await planUnits(world, four, WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['a.1', 480],
      ['b.1', 480],
      ['c.1', 540],
      ['d.1', 540],
    ]);
    expect(plan.singles).toEqual([]);
    expect(plan.stats).toMatchObject({ cards: 1, cardsLaid: 2, partial: 2, bricksInCards: 4 });
  });

  it('asks the judge about the six best times of a card and no more, and hands the bricks back when all six were refused', async () => {
    const tall = { days: [1], fromMinutes: 480, toMinutes: 960 };
    const asked: number[] = [];
    const plan = await planUnits(
      worldWith(),
      three(),
      tall,
      options({
        judge: async (card) => {
          asked.push(card[0]!.startMinutes);
          return asked.length > 6;
        },
      }),
    );
    expect(asked).toHaveLength(6);
    expect(plan.placed).toEqual([]);
    expect(plan.singles.map((brick) => brick.key)).toEqual(['a.1', 'b.1', 'c.1']);
    expect(plan.stats.refused).toEqual({ JUDGE: 1 });
  });

  it('hands every brick back when no two of them can stand together', async () => {
    // Each teacher is free at one hour of the three, and no two at the same.
    const world = worldWith({ constraints: [closed('t1', 540, 660), closed('t2', 480, 540), closed('t2', 600, 660), closed('t3', 480, 600)] });
    const plan = await planUnits(world, three(), WINDOW, options());
    expect(plan.placed).toEqual([]);
    expect(plan.singles.map((brick) => brick.key)).toEqual(['a.1', 'b.1', 'c.1']);
  });

  it('hands back the bricks that are no unit\'s, in the order they came', async () => {
    const other = brickOf('z.1', 'c1', 't4');
    const plan = await planUnits(worldWith(), [other, ...three()], WINDOW, options());
    expect(plan.singles.map((brick) => brick.key)).toEqual(['z.1']);
  });
});

describe('the rooms of a unit (g727)', () => {
  const two = [ROOM('r1'), ROOM('r2')];

  it('lays the groups the rooms hold when there are fewer rooms than groups, at the time every one of them has a room, and leaves the rest to the single step', async () => {
    const plan = await planUnits(worldWith({}, { rooms: two }), three(), WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['b.1', 480],
      ['c.1', 480],
    ]);
    expect(new Set(plan.placed.map((entry) => entry.roomId)).size).toBe(2);
    expect(plan.singles.map((brick) => brick.key)).toEqual(['a.1']);
    expect(plan.stats).toMatchObject({ cards: 1, cardsLaid: 1, partial: 1, bricksInCards: 2 });
  });

  it('says NO_ROOM, and hands every brick back, when the school has one room for the three: the times are free and the rooms are not', async () => {
    const plan = await planUnits(worldWith({}, { rooms: [ROOM('r1')] }), three(), WINDOW, options());
    expect(plan.placed).toEqual([]);
    expect(plan.singles.map((brick) => brick.key)).toEqual(['a.1', 'b.1', 'c.1']);
    expect(plan.stats.refused).toEqual({ NO_ROOM: 1 });
  });

  it('asks a shared room whether it is closed as it asks any other: a shared hall shut at 08:00 takes the unit at 09:00 (g698 M-3, fc21)', async () => {
    const shut = { resourceType: 'ROOM', userId: null, roomId: 'hall', studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, startMinutes: 480, endMinutes: 540 } as SwapData['constraints'][number];
    const pair = [brickOf('a.1', 'ga', 't1'), brickOf('b.1', 'gb', 't2')];
    const plan = await planUnits(worldWith({ constraints: [shut] }, { rooms: [ROOM('hall')], sharedRooms: new Set(['hall']) }), pair, WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['a.1', 540],
      ['b.1', 540],
    ]);
  });

  it('does not count a room that is closed at the time: two rooms of which one is shut at 08:00 hold two groups at 09:00 and not at 08:00', async () => {
    const shut = { resourceType: 'ROOM', userId: null, roomId: 'r1', studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, startMinutes: 480, endMinutes: 540 } as SwapData['constraints'][number];
    const pair = [brickOf('a.1', 'ga', 't1'), brickOf('b.1', 'gb', 't2')];
    const plan = await planUnits(worldWith({ constraints: [shut] }, { rooms: two }), pair, WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['a.1', 540],
      ['b.1', 540],
    ]);
  });
});

describe('the starts that grow (E14)', () => {
  const wide = { days: [1], fromMinutes: 480, toMinutes: 660 };
  const cards = [...three(1), ...three(2), ...three(3)];
  const starts = (plan: Awaited<ReturnType<typeof planUnits>>): number[] => [...new Set(plan.placed.map((entry) => entry.startMinutes))].sort((a, b) => a - b);

  it('asks the starts the school had when the call began, with nothing else: on a week with nothing in it the frame\'s two ends, so two cards of an hour and no third', async () => {
    const plan = await planUnits(worldWith({ frames: [] }), cards, wide, options({ starts: 'POINTS', stepMinutes: 5 }));
    expect(starts(plan)).toEqual([480, 600]);
    expect(plan.singles.map((brick) => brick.key).sort()).toEqual(['a.3', 'b.3', 'c.3']);
  });

  it('asks about a start right after a unit it has laid with growStarts: three cards of an hour in three hours, back to back', async () => {
    const plan = await planUnits(worldWith({ frames: [] }), cards, wide, options({ starts: 'POINTS', stepMinutes: 5, growStarts: true }));
    expect(starts(plan)).toEqual([480, 540, 600]);
    expect(plan.singles).toEqual([]);
  });

  it('grows by the corridor of the ramtid too: the next card starts the five minutes after the one before it ends', async () => {
    const frames = [{ min: 7, max: 9, day: null, start: 480, end: 660, changeover: 5 }];
    const plan = await planUnits(worldWith({ frames }), cards, wide, options({ starts: 'POINTS', stepMinutes: 5, growStarts: true }));
    expect(starts(plan)).toEqual([480, 545]);
    expect(plan.singles.map((brick) => brick.key).sort()).toEqual(['a.3', 'b.3', 'c.3']);
  });
});

describe('the judge and the clock', () => {
  it('asks about a whole unit, and the next best time when it refuses one', async () => {
    const asked: number[][] = [];
    const plan = await planUnits(
      worldWith(),
      three(),
      WINDOW,
      options({
        judge: async (card) => {
          asked.push(card.map((entry) => entry.startMinutes));
          return card[0]!.startMinutes !== 480;
        },
      }),
    );
    expect(asked).toEqual([
      [480, 480, 480],
      [540, 540, 540],
    ]);
    expect(at(plan.placed)).toEqual([
      ['a.1', 540],
      ['b.1', 540],
      ['c.1', 540],
    ]);
  });

  it('tells of a unit once, when it is laid', async () => {
    const told: string[][] = [];
    await planUnits(worldWith(), [...three(1), ...three(2)], WINDOW, options({ onPlaced: (placed) => told.push(placed.map((entry) => entry.brick.key)) }));
    expect(told).toEqual([
      ['a.1', 'b.1', 'c.1'],
      ['a.2', 'b.2', 'c.2'],
    ]);
  });

  it('lays nothing when the time is out before it begins, and hands every brick back', async () => {
    let clock = 0;
    const plan = await planUnits(worldWith(), three(), WINDOW, options({ budgetMs: 5, now: () => (clock += 10) }));
    expect(plan.placed).toEqual([]);
    expect(plan.singles.map((brick) => brick.key)).toEqual(['a.1', 'b.1', 'c.1']);
  });
});
