import { makeWorld } from '../swaps/__fixtures__/swap-world';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson, SwapUnit } from '../swaps/swap-types';
import type { MakeRoomProposal, MakeRoomResult } from '../swaps/swap-make-room';
import { searchMakeRoom } from '../swaps/swap-make-room';
import { fillByMoving, type FillMoveOptions } from './fill-move';
import type { FillBrick, FillLeft, FillWorld } from './fill-plan';

jest.mock('../swaps/swap-make-room', () => ({ ...jest.requireActual('../swaps/swap-make-room'), searchMakeRoom: jest.fn() }));

/*
 * LÄGG DET SOM GÅR, "FÅR FLYTTA": THE GUARDS ON WHAT GÖR PLATS ANSWERS (g546 L-6, E7a PR C).
 *
 * Today Gör plats answers the fill with ONE lesson to move for a brick: E3's IN_THE_WAY is exactly one lesson, and the search goes one level (`depth: 1`). So in every
 * proposal the real search made, `moved === placed` (g546 measured 40 runs), and the three guards after it cannot bite:
 *   - `FILL_MAX_MOVED_PER_BRICK` (three) and the cap (`maxMoved`) as the most units the search is allowed (`maxUnits`) and as `count > room`,
 *   - the unit that is not one lesson (a block, halves, a replacing group), which a hand edit would split,
 *   - `orderable`, the set where a lesson lands on a place another lesson that moves leaves.
 * They stay because what Ta in writes is one lesson at a time, each judged by the hand edit's own write, and a set that breaks one of them is not safe to write in any order: the
 * day IN_THE_WAY is two lessons, or the search a second level, nothing else has to be right for the fill to stay so. This spec gives the move round the answers the real search
 * does not give today, and holds that each guard is a line that holds: a set of two orderable moves is laid, and a set over the cap, with a block in it or with a chain in it is not.
 */

const base = makeWorld({ seed: 5, classes: 4, perClass: 0 });
const WINDOW = { days: [1, 2, 3], fromMinutes: 480, toMinutes: 600 };

const lessonOf = (id: string, day: number, start: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: 's1',
  subjectName: 'Matematik',
  studentGroupId: 'c1',
  groupName: 'C1',
  teacherId: `t-${id}`,
  coTeacherId: null,
  roomId: null,
  dayOfWeek: day,
  startMinutes: start,
  endMinutes: start + 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: false,
  isGenerated: true,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

// c1 has A (Monday 08:00) in the way of the brick, a locked lesson behind it, and D on Tuesday 08:00. The brick's teacher is closed on Tuesday, so the only start for it is A's.
const world = (): FillWorld => ({
  data: {
    ...base.data,
    lessons: [lessonOf('A', 1, 480, { roomId: 'r1' }), lessonOf('B', 1, 540, { isLocked: true }), lessonOf('D', 2, 480, { roomId: 'r9' }), lessonOf('E', 2, 540, { isLocked: true })],
    posts: [],
    // The brick's teacher is closed on Tuesday and Wednesday, so that the one time the round asks about is A's.
    constraints: [2, 3].map((dayOfWeek) => ({ resourceType: 'TEACHER', userId: 'T', roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek, startMinutes: 0, endMinutes: 1440 })),
  } as SwapData,
  rooms: [],
  wishes: [],
  needsOf: () => null,
  closedWeeks: null,
  sharedRooms: new Set(),
});
const brick: FillBrick = { key: 'k1', lesson: lessonOf('fill:k1', 1, 0, { teacherId: 'T', isGenerated: false }) };
const left = (): FillLeft[] => [{ brick, reason: 'NO_FREE_START', freeStarts: 0 }];
const options = (over: Partial<FillMoveOptions> = {}): FillMoveOptions => ({ maxMoved: 5, deadline: Number.POSITIVE_INFINITY, stepMinutes: 60, judge: async (sets) => sets.map(() => true), ...over });

const unitOf = (lesson: SwapLesson, extraMembers: string[] = []): SwapUnit => ({
  id: lesson.id,
  members: [lesson, ...extraMembers.map((id) => ({ ...lesson, id }))],
  links: extraMembers.length > 0 ? [{ a: lesson.id, b: extraMembers[0]! } as never] : [],
  slot: { dayOfWeek: lesson.dayOfWeek, startMinutes: lesson.startMinutes, endMinutes: lesson.endMinutes },
  locked: false,
});
const at = (day: number, start: number) => ({ dayOfWeek: day, startMinutes: start, endMinutes: start + 60 });

/** The answer Gör plats would give: the brick to A's place, and the units given to the places given. */
const answer = (moving: Array<{ unit: SwapUnit; to: ReturnType<typeof at> }>, score = 0): MakeRoomProposal => ({
  moves: [{ lessonId: 'fill:k1', from: at(1, 0), to: at(1, 480) }, ...moving.map((entry) => ({ lessonId: entry.unit.members[0]!.id, from: entry.unit.slot, to: entry.to }))],
  levels: {},
  depth: 1,
  soft: [],
  score,
  units: [{ id: 'fill:k1', members: [brick.lesson], links: [], slot: at(1, 0), locked: false }, ...moving.map((entry) => entry.unit)],
});
const searchGives = (...proposals: MakeRoomProposal[]): void => {
  (searchMakeRoom as jest.Mock).mockReset().mockResolvedValue({ proposals, candidates: proposals.length, judged: proposals.length, refused: 0, truncated: false, landingsCut: false, blockers: [] } satisfies MakeRoomResult);
};
const run = (over: Partial<FillMoveOptions> = {}) => fillByMoving(world(), WINDOW, [], left(), options(over));

describe('what the move round does with a set of moves it is given (g546 L-6)', () => {
  it('lays the brick over a set of two orderable moves and moves both, for the cap allows them', async () => {
    searchGives(answer([{ unit: unitOf(lessonOf('A', 1, 480, { roomId: 'r1' })), to: at(3, 480) }, { unit: unitOf(lessonOf('D', 2, 480, { roomId: 'r9' })), to: at(3, 540) }]));
    const result = await run();
    expect(result.placed.map((entry) => [entry.brick.key, entry.moves])).toEqual([['k1', 2]]);
    expect(result.moved.map((entry) => [entry.lessonId, entry.forBrick, entry.to.dayOfWeek, entry.to.startMinutes])).toEqual([
      ['A', 'k1', 3, 480],
      ['D', 'k1', 3, 540],
    ]);
  });

  it('leaves a set that would take the cap over, and asks the search for no more units than the cap and the two lessons of a chain leave', async () => {
    searchGives(answer([{ unit: unitOf(lessonOf('A', 1, 480, { roomId: 'r1' })), to: at(3, 480) }, { unit: unitOf(lessonOf('D', 2, 480, { roomId: 'r9' })), to: at(3, 540) }]));
    const result = await run({ maxMoved: 1 });
    expect(result.placed).toEqual([]);
    expect(result.left.map((entry) => entry.brick.key)).toEqual(['k1']);
    expect(result.stats.thrown).toEqual({ size: 1, notAlone: 0, notOrderable: 0 });
    // The brick and one lesson to move: two units.
    expect((searchMakeRoom as jest.Mock).mock.calls[0]![0]).toMatchObject({ maxUnits: 2, depth: 2 });
    await run({ maxMoved: 2 });
    expect((searchMakeRoom as jest.Mock).mock.calls[1]![0]).toMatchObject({ maxUnits: 3 });
    await run({ maxMoved: 30 });
    // Never more than two lessons for a brick, whatever the cap: the brick and two.
    expect((searchMakeRoom as jest.Mock).mock.calls[2]![0]).toMatchObject({ maxUnits: 3 });
  });

  it('leaves a set of more lessons than a chain moves, whatever the cap, and the line is the round\'s own, not only the number it asks the search for (g567, E15)', async () => {
    const three = [1, 2, 3].map((n) => ({ unit: unitOf(lessonOf(`M${n}`, 1 + (n % 3), 480 + 60 * n)), to: at(3, 480 + 60 * n) }));
    // The lessons the answer names stand in the school (the round reads each of them there).
    const school = (): FillWorld => ({ ...world(), data: { ...world().data, lessons: [...world().data.lessons, ...three.map((entry) => entry.unit.members[0]!)] } as SwapData });
    searchGives(answer(three));
    const result = await fillByMoving(school(), WINDOW, [], left(), options({ maxMoved: 30 }));
    expect(result.placed).toEqual([]);
    expect(result.moved).toEqual([]);
    expect(result.stats.thrown).toEqual({ size: 1, notAlone: 0, notOrderable: 0 });
    // Two are laid: the line is at two and not under it.
    searchGives(answer(three.slice(0, 2)));
    expect((await fillByMoving(school(), WINDOW, [], left(), options({ maxMoved: 30 }))).placed.map((entry) => entry.moves)).toEqual([2]);
  });

  it('counts a set that moves nothing but the brick as thrown for no guard: it is no set of moves, and its size is not the reason (g719 finding 6)', async () => {
    searchGives(answer([]));
    const result = await run();
    expect(result.placed).toEqual([]);
    expect(result.stats.thrown).toEqual({ size: 0, notAlone: 0, notOrderable: 0 });
  });

  it('leaves a set with a unit that is not one lesson in it, a block or halves, which a hand edit would split', async () => {
    searchGives(answer([{ unit: unitOf(lessonOf('A', 1, 480, { roomId: 'r1' }), ['A2']), to: at(3, 480) }]));
    const result = await run();
    expect(result.placed).toEqual([]);
    expect(result.moved).toEqual([]);
    expect(result.stats.thrown).toEqual({ size: 0, notAlone: 1, notOrderable: 0 });
  });

  it('gives a chain in the order it is written in: the lesson that leaves its place first, and then the one that takes it', async () => {
    // A goes to Tuesday 08:00 where D stands, and D goes on to Wednesday: written A first, A would land on D.
    searchGives(answer([{ unit: unitOf(lessonOf('A', 1, 480, { roomId: 'r1' })), to: at(2, 480) }, { unit: unitOf(lessonOf('D', 2, 480, { roomId: 'r9' })), to: at(3, 480) }]));
    const result = await run();
    expect(result.moved.map((entry) => entry.lessonId)).toEqual(['D', 'A']);
    expect(result.placed.map((entry) => entry.moves)).toEqual([2]);
    expect(result.stats.thrown).toEqual({ size: 0, notAlone: 0, notOrderable: 0 });
  });

  it('leaves a set where two lessons trade places: no order of one-lesson writes makes it safe', async () => {
    searchGives(answer([{ unit: unitOf(lessonOf('A', 1, 480, { roomId: 'r1' })), to: at(2, 480) }, { unit: unitOf(lessonOf('D', 2, 480, { roomId: 'r9' })), to: at(1, 480) }]));
    const result = await run();
    expect(result.placed).toEqual([]);
    expect(result.moved).toEqual([]);
    expect(result.stats.thrown).toEqual({ size: 0, notAlone: 0, notOrderable: 1 });
  });

  it('takes of the sets it is given the one that moves fewest lessons, and of those the cheapest', async () => {
    searchGives(
      answer([{ unit: unitOf(lessonOf('A', 1, 480, { roomId: 'r1' })), to: at(3, 480) }, { unit: unitOf(lessonOf('D', 2, 480, { roomId: 'r9' })), to: at(3, 540) }], 0),
      answer([{ unit: unitOf(lessonOf('A', 1, 480, { roomId: 'r1' })), to: at(3, 480) }], 9),
    );
    const result = await run();
    expect(result.placed.map((entry) => entry.moves)).toEqual([1]);
    expect(result.moved.map((entry) => entry.lessonId)).toEqual(['A']);
  });
});

describe('the room a move changes (g546 L-6: the lines had no test)', () => {
  const moving = () => unitOf(lessonOf('A', 1, 480, { roomId: 'r1' }));

  it('moves a lesson to the room Gör plats gave it when its own is held at the new time, and a lesson it gave no room keeps its own', async () => {
    const set = answer([{ unit: moving(), to: at(3, 480) }, { unit: unitOf(lessonOf('D', 2, 480, { roomId: 'r9' })), to: at(3, 540) }]);
    set.moves = set.moves.map((move) => (move.lessonId === 'A' ? { ...move, room: { from: 'r1', to: 'r2' } } : move));
    searchGives(set);
    const result = await run();
    expect(result.moved.map((entry) => [entry.lessonId, entry.from.roomId, entry.to.roomId])).toEqual([
      ['A', 'r1', 'r2'],
      ['D', 'r9', 'r9'],
    ]);
  });

  it('lays the brick in the room Gör plats gave it, and no room when Gör plats gave none and the school has none for it', async () => {
    const set = answer([{ unit: moving(), to: at(3, 480) }]);
    set.moves = set.moves.map((move) => (move.lessonId === 'fill:k1' ? { ...move, room: { from: 'r5', to: 'r6' } } : move));
    searchGives(set);
    expect((await run()).placed.map((entry) => entry.roomId)).toEqual(['r6']);
    // The world has no room for the brick: the brick's own is none, and a move that names none leaves it so.
    searchGives(answer([{ unit: moving(), to: at(3, 480) }]));
    expect((await run()).placed.map((entry) => entry.roomId)).toEqual([null]);
  });

  it('asks the next brick in a world where the lesson stands in the room it was moved to', async () => {
    const set = answer([{ unit: moving(), to: at(3, 480) }]);
    set.moves = set.moves.map((move) => (move.lessonId === 'A' ? { ...move, room: { from: 'r1', to: 'r2' } } : move));
    searchGives(set);
    let seen: string | null | undefined;
    const result = await run({
      onPlaced: (_placed, movedNow) => {
        seen = movedNow.find((entry) => entry.after.id === 'A')?.after.roomId;
      },
    });
    expect(result.placed).toHaveLength(1);
    expect(seen).toBe('r2');
  });
});
