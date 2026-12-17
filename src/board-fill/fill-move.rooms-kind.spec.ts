import { lockTables } from '../../test/utils/room-lock-rows';
import { fakeTx, makeWorld } from '../swaps/__fixtures__/swap-world';
import { SwapContext } from '../swaps/swap-context';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import { PossibleTimesService } from '../calendar/possible-times.service';
import { fillByMoving, type FillMoveOptions } from './fill-move';
import type { FillBrick, FillLeft, FillWorld } from './fill-plan';

/*
 * LÄGG DET SOM GÅR, "FÅR FLYTTA": THE CHAIN NEVER GIVES A LESSON A ROOM OF ANOTHER KIND THAN ITS SUBJECT DEMANDS (E18b, g766 L1).
 *
 * The judge asks no kind of room (lesson-judge.ts), so what keeps a lesson out of a room of the wrong kind is the proposal: the rooms a lesson may be given are those `roomAllowed` lets through
 * for what its subject demands. The fill's world is made by `PossibleTimesService.worldOf` for the BRICKS it asks about (board-fill.service.ts), and a lesson the chain moves is none of them: what
 * its subject demands is known only if the world reads every subject that demands a kind of room, and before E18 it did not. DEPLOYMENT §35.23 counted 10.7 of 706.7 lessons on average (1 to 22, in all ten runs)
 * in a room of the wrong kind at the end of a first schedule, and 88.5 ordinary lessons in the special rooms.
 *
 * The world here is the one the service makes, from rooms and subjects read the way the service reads them (the `where` of the subject query decides which come back, so a query that leaves the
 * demanding subjects out of it is a test that fails), and the chain is the real one. The school is made so that the brick can be laid only by moving a lesson of ANOTHER demanding subject, and
 * that lesson can land only in a classroom: the chain must leave the brick, and the proposal must never name a room that is not of the moved lesson's kind.
 */

const base = makeWorld({ seed: 5, classes: 4, perClass: 0 });
// Monday, 08:00 and 09:00: two starts of an hour.
const WINDOW = { days: [1], fromMinutes: 480, toMinutes: 600 };

const lessonOf = (id: string, classId: string, start: number, subjectId: string, teacherId: string, roomId: string | null, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId,
  subjectName: subjectId,
  studentGroupId: classId,
  groupName: classId.toUpperCase(),
  teacherId,
  coTeacherId: null,
  roomId,
  dayOfWeek: 1,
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

const room = (id: string, roomTypeId: string) => ({ id, name: id, capacity: 30, roomTypeId, minGradeLevel: null, maxGradeLevel: null, building: null });
const ROOMS = [room('gym', 'gym'), room('art', 'art'), room('klass', 'klass')];
/** What the school's subjects demand: Idrott a gym, Bild an art room, Matematik nothing. */
const DEMANDS: Record<string, string | null> = { idrott: 'gym', bild: 'art', mat: null };

/** `subject.findMany` as the database answers it: the `where` of the query names the subjects that come back. */
const subjects = (args: { where: { id?: { in: string[] }; OR?: Array<{ id?: { in: string[] }; requiredRoomTypeId?: unknown }> } }) => {
  const named = new Set(args.where.id?.in ?? args.where.OR?.flatMap((entry) => entry.id?.in ?? []) ?? []);
  const everyDemanding = args.where.OR?.some((entry) => entry.requiredRoomTypeId !== undefined) ?? false;
  return Object.entries(DEMANDS)
    .filter(([id, kind]) => named.has(id) || (everyDemanding && kind !== null))
    .map(([id, kind]) => ({ id, requiredRoomTypeId: kind }));
};

/**
 * Bild (class c1, teacher TB) stands at 08:00 in the art room, and TB also teaches the brick, Idrott of class c3, so that the brick can be laid at 08:00 only if Bild moves. At 09:00 the gym is
 * held by a locked Idrott lesson (the brick has no gym then) and the art room by a locked Bild lesson: where Bild can go at 09:00 is the classroom, and only a world that does not know what Bild
 * demands lets it.
 */
const lessons = (): SwapLesson[] => [
  lessonOf('bild', 'c1', 480, 'bild', 'TB', 'art'),
  lessonOf('idrott-locked', 'c2', 540, 'idrott', 'TX', 'gym', { isLocked: true }),
  lessonOf('bild-locked', 'c4', 540, 'bild', 'TY', 'art', { isLocked: true }),
];
const brick: FillBrick = { key: 'k1', lesson: lessonOf('fill:k1', 'c3', 0, 'idrott', 'TB', null, { isGenerated: false }) };
const left: FillLeft = { brick, reason: 'NO_FREE_START', freeStarts: 0 };
// `searchMs` too: the search of a way is given 400 ms by default, and a load (or Stryker's instrumented code) that cuts it leaves the third test with no move to read.
const options = (over: Partial<FillMoveOptions> = {}): FillMoveOptions => ({ maxMoved: 5, deadline: Number.POSITIVE_INFINITY, searchMs: Number.POSITIVE_INFINITY, stepMinutes: 60, judge: async (sets) => sets.map(() => true), ...over });

/** The world the service makes for the bricks it asks about, as board-fill.service.ts hands it to the chain. */
async function worldOfService(): Promise<FillWorld> {
  const data: SwapData = { ...base.data, lessons: lessons(), posts: [] };
  const tx = {
    ...fakeTx({ ...base, data }, () => data.lessons),
    room: { findMany: jest.fn(async () => ROOMS) },
    subject: { findMany: jest.fn(async (args: never) => subjects(args)), findUnique: jest.fn(async () => ({ name: 'x' })) },
    availabilityConstraint: { findMany: jest.fn(async () => []) },
    ...lockTables([]),
  } as never;
  const possible = new PossibleTimesService({} as never, {} as never);
  const facts = await possible.worldFactsOf(tx, data);
  const initial = new SwapContext(data, { unplaced: [brick.lesson], ...facts });
  const pw = await possible.worldOf(tx, data, initial, [brick.lesson]);
  return { data, rooms: pw.rooms, wishes: pw.wishes, needsOf: pw.needsOf, ...(pw.lockedRoomsOf ? { lockedRoomsOf: pw.lockedRoomsOf } : {}), ...facts };
}

describe('the chain and the kind of room: a lesson that is moved takes only a room of the kind its subject demands (E18b)', () => {
  it('knows what the subject of a lesson that is no brick demands: the fill’s world reads every subject that demands a kind', async () => {
    const world = await worldOfService();
    const bild = lessons()[0]!;
    expect(world.needsOf(bild)?.requiredRoomTypeId).toBe('art');
    expect(world.needsOf(lessons()[1]!)?.requiredRoomTypeId).toBe('gym');
  });

  it('leaves the brick where the only landing of the lesson in its way is a classroom, and names no room of the wrong kind', async () => {
    const result = await fillByMoving(await worldOfService(), WINDOW, [], [left], options());
    // Bild would have to go to 09:00, where the art room is held, and a classroom is no art room: nothing moves and the brick is left as the plan left it.
    expect(result.moved.filter((entry) => entry.to.roomId !== null).map((entry) => [entry.lessonId, entry.to.roomId])).toEqual([]);
    expect(result.moved).toEqual([]);
    expect(result.placed).toEqual([]);
    expect(result.left).toEqual([left]);
  });

  it('holds for every lesson the chain moves: whatever room a move names is of the kind its subject demands', async () => {
    // The art room is free at 09:00 as well: Bild may go to 09:00, in its own room or in another of its kind, and never in the classroom.
    const free = lessons().filter((entry) => entry.id !== 'bild-locked');
    const data: SwapData = { ...base.data, lessons: free, posts: [] };
    const world = { ...(await worldOfService()), data };
    const result = await fillByMoving(world, WINDOW, [], [left], options());
    expect(result.moved.length).toBeGreaterThan(0);
    const kind = (roomId: string | null) => ROOMS.find((entry) => entry.id === roomId)?.roomTypeId ?? null;
    for (const move of result.moved) expect(move.to.roomId === null || kind(move.to.roomId) === 'art').toBe(true);
  });
});
