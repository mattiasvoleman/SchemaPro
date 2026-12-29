import type { RoomNeeds } from '../optimization/room-eligibility';
import { rowParams } from '../common/placement-locks';
import { weekRuleParams, type InTheWay, type Landing, type SwapContext } from '../swaps/swap-context';
import type { SoftCost, SwapLesson, SwapMove, SwapSlot, SwapUnit } from '../swaps/swap-types';

/*
 * E3, MÖJLIGA TIDER: WHERE CAN THIS LESSON STAND, AND WHICH IS BEST?
 *
 * The pure half of POST /master-lessons/possible-times: it holds no database and no clock, only the school as the swap search
 * reads it (SwapContext, one snapshot of the year) and the facts a few of its questions need (the rooms, the wishes). The service
 * (possible-times.service.ts) reads those, asks the judge about what survives here, and answers.
 *
 * EVERY START TIME OF THE WEEK GETS ONE OF FIVE ANSWERS, the first that applies:
 *
 *   STANDS      where the lesson already stands.
 *   CLOSED      a rule shuts the stretch whatever else is there: the stage's ramtid (FRAME), the class's meal (LUNCH), a weekly
 *               rule on the årskurs (GRADE_RULE), a rast of the class's years (RAST), the day already at "Max lektioner per
 *               dag" (DAY_CAP), another school's hold on a shared teacher or a room (OTHER_SCHOOL), the post's
 *               ämnesfördelning, a teacher's day, lunch or rest made worse (DISTRIBUTION, TEACHER_DAY_MINUTES, TEACHER_DAYS, TEACHER_LUNCH, TEACHER_DAILY_REST), or a
 *               weekly row that makes the teacher, the room or the class unavailable (AVAILABILITY). The board paints it hatched,
 *               once per stretch, with the rule's name.
 *   CANDIDATE   nothing holds the teacher, the class or (a free one is found for) the room: the judge is asked, and a yes makes
 *               it FREE, or CHANGE when the room had to be another.
 *   IN_THE_WAY  exactly one lesson that is free to move holds it (the unit it belongs to, a block as a whole): the board offers
 *               to make room (E5a). Named by class, subject, day and time.
 *   CROWDED     several lessons, or one that is locked, hold it: nothing is painted, and the panel says how many.
 *
 * THE PRUNE HOLDS NO VERDICT. CLOSED, IN_THE_WAY and CROWDED are statements about what the snapshot shows; only a CANDIDATE the
 * judge accepts is ever called free, and nothing is offered that the judge refuses (the same rule as the swap search:
 * swap-search.ts, "the search holds no rule"). A time the judge had no time left for is not painted at all.
 *
 * THE ORDER IS THE WRITTEN COST. Each accepted candidate is costed with the swap search's own soft measure (the pupils' and the
 * teachers' idle minutes, the subject's distribution, the teacher's day: swap-soft.ts), plus what the school has said it would
 * rather have (PREFERRED_FREE / PREFERRED_BUSY rows) and a small price for another room. The lowest score is first; a tie goes
 * to the earlier time. The rank is that order, and a test holds it against an exhaustive evaluation.
 */

/** What the figures are weighed with, besides swap-soft.ts's own SCORE. Heuristic ordering only: the figures shown are the real ones. */
export const POSSIBLE_SCORE = {
  /** A wish for a free hour that the time breaks, and a wish for a busy one that it meets: of the order of one idle half hour. */
  WISH: 12,
  /** Another room than the lesson has: small, so that a room change never beats a better time, only a tie. */
  ROOM_CHANGE: 4,
  /**
   * A lesson that stands nowhere yet and would have no room at the time though the school's rooms are the question (no room that the board's order
   * (`roomsByFit`, E18; not the engine's) would choose is free then): so large that no time without a room comes before one with a room (E19: "visar först de tider där en sal är ledig").
   */
  NO_ROOM: 1000,
} as const;

/**
 * The rules that close a stretch of start times. CHANGEOVER is the judge's own reason for the lesson's margins crossing the engine's day (08:00 to 18:00, changeover.ts marginPastTheDay), `params.resource`
 * DAY: no lesson stands in the way, so a start the margins close is named by the rule and not by a lesson.
 */
export type ClosedCode = 'FRAME' | 'LUNCH' | 'GRADE_RULE' | 'RAST' | 'DAY_CAP' | 'RAST_BEFORE' | 'OTHER_SCHOOL' | 'DISTRIBUTION' | 'TEACHER_DAY_MINUTES' | 'TEACHER_DAYS' | 'TEACHER_LUNCH' | 'TEACHER_DAILY_REST' | 'PLACEMENT' | 'AVAILABILITY' | 'CHANGEOVER';

/** A weekly wish of the school: a time a resource would rather be free, or busy. */
export interface WishRow {
  resourceType: 'TEACHER' | 'ROOM' | 'STUDENT_GROUP';
  userId: string | null;
  roomId: string | null;
  studentGroupId: string | null;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  type: 'PREFERRED_FREE' | 'PREFERRED_BUSY';
}

/** A room as the choice of one needs it. */
export interface RoomFact {
  id: string;
  name: string;
  capacity: number | null;
  roomTypeId: string | null;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  building: string | null;
  /**
   * E18: the kind of room is one that some subject of the school demands (Idrott a gymnasium, Bild an art room): a lesson that demands none should not take it while another room
   * will do, so that it is free for the lesson that does. Absent when the facts were made without the school's subjects.
   */
  demanded?: boolean;
}

/** What the generator holds a room to (optimization-engine scheduler_solver.py `_room_allowed`, `_grade_allowed`). */
export function roomAllowed(room: RoomFact, needs: RoomNeeds): boolean {
  if (room.capacity !== null && room.capacity < needs.studentGroupSize) return false;
  if (needs.requiredRoomTypeId !== null && room.roomTypeId !== needs.requiredRoomTypeId) return false;
  if (room.minGradeLevel === null && room.maxGradeLevel === null) return true;
  // A group whose years are unknown is let through: there is nothing to check it against.
  if (needs.minGradeLevel === null || needs.maxGradeLevel === null) return true;
  if (room.minGradeLevel !== null && needs.minGradeLevel < room.minGradeLevel) return false;
  if (room.maxGradeLevel !== null && needs.maxGradeLevel > room.maxGradeLevel) return false;
  return true;
}

/**
 * Whether the school's LOCK rules reach a lesson and leave it none of the rooms the rest of the generator's rule lets through (`locked` from
 * `PossibleWorld.lockedRoomsOf`): the rule names a room type the school has no room of, rooms that are gone, or rooms too small or of the wrong kind for the lesson.
 * The generator refuses the whole run for a lesson in that case (its set of rooms is empty), so the school has a rule to mend and the lesson no room to wait for.
 * Not when no room is allowed at all without the rule: then the rule is not what the lesson lacks.
 */
export function lockLeavesNoRoom(rooms: readonly RoomFact[], needs: RoomNeeds, locked: ReadonlySet<string> | null): boolean {
  if (locked === null) return false;
  const fitting = rooms.filter((room) => roomAllowed(room, needs));
  return fitting.length > 0 && !fitting.some((room) => locked.has(room.id));
}

/**
 * The rooms that may take a lesson, the best to give it first: its own kind of room, then (E18) a room of a kind that no subject demands before one that some subject does, which
 * the lesson of that subject needs and an ordinary lesson does not, then the smallest that is big enough, its own building.
 *
 * `locked` is what the school's LOCK rules leave the lesson (room-locks.ts, `PossibleWorld.lockedRoomsOf`): the generator puts a lesson in a room
 * `roomAllowed` lets through AND the rules leave it, so a room outside them is not among the rooms that may take it. null: no rule reaches the lesson.
 */
export function roomsByFit(rooms: readonly RoomFact[], needs: RoomNeeds, own: RoomFact | undefined, locked: ReadonlySet<string> | null = null): RoomFact[] {
  const kept = rooms.filter((room) => roomAllowed(room, needs) && (locked === null || locked.has(room.id)));
  const key = (room: RoomFact): [number, number, number, number] => [
    own !== undefined && room.roomTypeId === own.roomTypeId ? 0 : 1,
    // Of the rooms that fit, the one that is not another subject's by kind comes first: a lesson that demands a kind of room has only rooms of it to choose among, so this is the ordinary lesson's order.
    needs.requiredRoomTypeId === null && room.demanded === true ? 1 : 0,
    room.capacity === null ? Number.MAX_SAFE_INTEGER : room.capacity - needs.studentGroupSize,
    own !== undefined && room.building === own.building ? 0 : 1,
  ];
  return kept.sort((a, b) => {
    const left = key(a);
    const right = key(b);
    for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return left[index]! - right[index]!;
    return a.name.localeCompare(b.name, 'sv') || (a.id < b.id ? -1 : 1);
  });
}

/** The lessons that move together, and the one the schemaläggare asked about. */
export interface PossibleSubject {
  unit: SwapUnit;
  /** The unit's member the question is about. */
  lesson: SwapLesson;
  /** Stands nowhere yet: a brick, or a lesson on the tray. */
  unplaced: boolean;
}

export interface PossibleWindow {
  days: readonly number[];
  fromMinutes: number;
  toMinutes: number;
  stepMinutes: number;
}

/** What the prune found for one start time. */
export type Probe =
  | { kind: 'STANDS' }
  | { kind: 'CLOSED'; code: ClosedCode; params: Record<string, string | number> }
  | { kind: 'CANDIDATE'; /** The room each member would stand in, by lesson id. */ rooms: ReadonlyMap<string, string | null>; roomChanged: boolean; /** `giveRoom` and no room is free (E19). */ roomless: boolean; /** `giveRoom`, no room could be given, and a room that several lessons may share is free as far as the prune can say (E19, g765). */ sharedRoom: boolean }
  | { kind: 'IN_THE_WAY'; blocker: SwapLesson }
  | { kind: 'CROWDED'; units: number; locked: boolean };

export interface ProbedStart {
  dayOfWeek: number;
  startMinutes: number;
  probe: Probe;
}

export interface PossibleWorld {
  context: SwapContext;
  rooms: readonly RoomFact[];
  /** What a lesson's room must satisfy, or null when the school's rooms are not the question. */
  needsOf: (lesson: SwapLesson) => RoomNeeds | null;
  /**
   * The only rooms the school's LOCK rules leave a lesson of this subject and these years (room-locks.ts: the generator keeps to them as it keeps to
   * `roomAllowed`), or null when no rule reaches it. Absent: the school has no LOCK rule, and no lesson is locked to rooms.
   */
  lockedRoomsOf?: (lesson: SwapLesson, needs: RoomNeeds) => ReadonlySet<string> | null;
  wishes: readonly WishRow[];
}

const lengthOf = (lesson: Pick<SwapSlot, 'startMinutes' | 'endMinutes'>): number => lesson.endMinutes - lesson.startMinutes;
const overlaps = (a0: number, a1: number, b0: number, b1: number): boolean => a0 < b1 && b0 < a1;

/** The start times asked about, day by day. */
export function startsOf(window: PossibleWindow, longest: number): Array<{ dayOfWeek: number; startMinutes: number }> {
  const out: Array<{ dayOfWeek: number; startMinutes: number }> = [];
  for (const dayOfWeek of [...window.days].sort((a, b) => a - b)) {
    for (let start = window.fromMinutes; start + longest <= window.toMinutes; start += window.stepMinutes) {
      out.push({ dayOfWeek, startMinutes: start });
    }
  }
  return out;
}

/** A unit's members laid at a start: each keeps its own length. */
function landingsAt(context: SwapContext, unit: SwapUnit, dayOfWeek: number, startMinutes: number): Landing[] {
  return context.landingsOf(unit, { dayOfWeek, startMinutes, endMinutes: startMinutes + lengthOf(unit.slot) });
}

/** The prune, for every start of the window. See the file's first paragraphs for what each answer means. */
export function probeStarts(world: PossibleWorld, subject: PossibleSubject, window: PossibleWindow, options: { giveRoom?: boolean } = {}): ProbedStart[] {
  const { unit } = subject;
  const longest = Math.max(...unit.members.map(lengthOf));
  const prepared = prepare(world, subject);
  return startsOf(window, longest).map(({ dayOfWeek, startMinutes }) => ({ dayOfWeek, startMinutes, probe: probeAt(world, subject, prepared, dayOfWeek, startMinutes, options) }));
}

/** What the prune of one subject needs once, however many starts are asked. */
export interface Prepared {
  vacating: ReadonlySet<string>;
  rooms: ReadonlyMap<string, RoomFact>;
  /** One lesson only: another room is offered to a single lesson, never to a block's members. */
  single: boolean;
}

export function prepare(world: PossibleWorld, subject: PossibleSubject): Prepared {
  return {
    vacating: new Set(subject.unit.members.map((member) => member.id)),
    rooms: new Map(world.rooms.map((room) => [room.id, room])),
    single: subject.unit.members.length === 1,
  };
}

/**
 * What a start closed as LUNCH says of why (g557 L-6): the class would be left with no break (`noBreak: 1`, the class named), or the lesson would lie on a meal the school placed
 * (nothing more, as before). The two were one word, and "klassens lunch" is not what a class that loses its only break has lost.
 */
function lunchParamsAt(context: SwapContext, landing: Landing, leaving: ReadonlySet<string>): Record<string, string | number> {
  const [found] = context.lunchVerdicts([landing], leaving);
  // `board`: only the week as it stands loses the break, so the time is not suggested but a person may still lay the lesson there (the judge's proposal says the same).
  const board: Record<string, number> = context.lunchVerdicts([landing], leaving, true).length === 0 ? { board: 1 } : {};
  // The part of the läsår it holds in, when the school has periods (the lesson's weeks): flat, as the board reads it.
  const period = found?.periodFrom !== undefined && found.periodTo !== undefined ? { dated: 1, periodFrom: found.periodFrom, periodTo: found.periodTo, ...((found.periodStretches ?? 1) > 1 ? { periodMany: 1 } : {}) } : {};
  return found !== undefined && found.kind === 'NO_BREAK' ? { noBreak: 1, className: found.className, ...(found.also ? { also: found.also } : {}), ...period, ...board, ...(found.bothWeeks ? { bothWeeks: 1 } : {}) } : {};
}

/** What a start closed by a rast says of why: whose it is, and which rast. */
function rastParamsAt(context: SwapContext, landing: Landing): Record<string, string | number> {
  const found = context.rastAt([landing.lesson.studentGroupId, ...landing.lesson.extraGroupIds], landing.to);
  return found ? { className: context.groupName(found.groupId), rast: found.rast.name } : {};
}

/** What a start closed by a förläggning says of why: the first that holds it, with the class, the subject and the hour it is placed. */
function placementParamsAt(context: SwapContext, landing: Landing): Record<string, string | number> {
  const [found] = context.rowsInTheWay(landing);
  return found === undefined ? {} : rowParams(found.row, found.resource, found.near, context.data.academicYearId);
}

/** The prune's answer for one start. See the file's first paragraphs for what each answer means. */
export function probeAt(
  world: PossibleWorld,
  subject: PossibleSubject,
  prepared: Prepared,
  dayOfWeek: number,
  startMinutes: number,
  /**
   * `giveRoom` (E19): a lesson that stands nowhere yet and has no room is given the first free room the board's order (`roomsByFit`, E18; not the engine's) would choose at the start (`freeRoomFor`), or is
   * said to have none (`roomless`), where it was a candidate with no room asked after. Off for the fill, which chooses the room itself (`roomAt`) and asks this for
   * thousands of starts.
   */
  options: { giveRoom?: boolean } = {},
): Probe {
  const { context } = world;
  const { unit } = subject;
  const { vacating, single } = prepared;
  const own = prepared.rooms;
  if (!subject.unplaced && unit.slot.dayOfWeek === dayOfWeek && unit.slot.startMinutes === startMinutes) return { kind: 'STANDS' };
  const landings = landingsAt(context, unit, dayOfWeek, startMinutes);
  // The lessons that leave where they stood: the ones that vacate and the unit's own members, which the class's break is asked without (swaps/lunch-break.ts).
  const leaving = new Set([...vacating, ...unit.members.map((member) => member.id)]);

  // The room is a question of its own: closed or held by the rules that do not name it first, then lessons, then the room.
  let closed: Probe | null = null;
  const blockers = new Map<string, SwapLesson>();
  for (const landing of landings) {
    const roomless: Landing = { lesson: { ...landing.lesson, roomId: null }, to: landing.to };
    // The lesson's own ombyte, dusch and marginal may not cross the engine's day: the judge refuses it, and the engine lays no lesson so (g695).
    if (context.pastTheDay(roomless)) {
      closed = { kind: 'CLOSED', code: 'CHANGEOVER', params: { resource: 'DAY' } };
      break;
    }
    const board = context.boardRefusal(roomless, leaving, false, false);
    if (board !== null) {
      const params = board === 'OTHER_SCHOOL' ? { schools: context.holdSchoolsAt(roomless).join(', ') } : board === 'LUNCH' ? lunchParamsAt(context, roomless, leaving) : board === 'RAST' ? rastParamsAt(context, roomless) : board === 'PLACEMENT' ? placementParamsAt(context, roomless) : {};
      closed = { kind: 'CLOSED', code: board, params };
      break;
    }
    const way = context.inTheWay(roomless, vacating);
    if (way.closures.length > 0) {
      closed = { kind: 'CLOSED', code: 'AVAILABILITY', params: { resource: way.closures[0]! } };
      break;
    }
    for (const other of way.lessons) blockers.set(other.id, other);
  }
  if (closed !== null) return closed;
  // "Max lektioner per dag" is asked with what stands in the way gone, and of the whole unit at once: a day full of lessons the school can move is "a lesson in the way", not a shut start.
  const gone = new Set([...leaving, ...blockers.keys()]);
  const [full] = context.dayCapPassedBy(landings, gone);
  if (full) return { kind: 'CLOSED', code: 'DAY_CAP', params: { className: context.groupName(full.groupId), cap: full.cap } };
  // Ämnesfördelningen and the teachers' days the same way, and of the whole unit: none of them for a lesson that stands where it is asked (`standsAt` answered STANDS above).
  const worse = context.weekRulesPassedBy(landings, gone);
  if (worse !== null) return { kind: 'CLOSED', code: worse.code, params: weekRuleParams(worse) };
  // And the lesson a rast asks before it, of the whole unit too: a class's afternoon lesson may not be what leaves a day with no lesson before the morning's rast. Only where nothing is
  // in the way: a lesson in the way, moved somewhere else before the rast, may be the lesson the rast asks for (countedRefusal).
  const lost = blockers.size > 0 ? null : context.rastBeforeLost(landings, gone);
  if (lost !== null) return { kind: 'CLOSED', code: 'RAST_BEFORE', params: { className: context.groupName(lost.groupId), rast: lost.rast } };
  if (blockers.size > 0) return blockedBy(context, blockers.values());

  // The teacher and the class are free. The room: keep it if it is free, else the best free one that fits.
  const rooms = new Map<string, string | null>();
  let roomChanged = false;
  let roomless = false;
  let sharedRoom = false;
  let roomBlockers = new Map<string, SwapLesson>();
  for (const landing of landings) {
    const room = landing.lesson.roomId;
    if (room === null) {
      const given = options.giveRoom === true && subject.unplaced && single ? freeRoomFor(world, landing, vacating, leaving) : undefined;
      rooms.set(landing.lesson.id, given?.id ?? null);
      // No room could be given. The school has a room that may take the lesson (a school without rooms, or without the kind the subject demands, is not said to lack a free one) and none that the
      // the board's order (`roomsByFit`, E18; not the engine's) would choose is free then: the lesson is said to have none. A room that several lessons may share is free as far as the prune can say and the judge counts the seats, so
      // where only such a room is free the lesson is not said to have none free (the form's chooser calls it free and ranks it first: g765 F1), and `sharedRoom` says that one may be chosen.
      if (options.giveRoom === true && subject.unplaced && single && given === undefined && roomsThatMayTake(world, landing.lesson).length > 0) {
        if (sharedRoomFreeFor(world, landing, vacating, leaving)) sharedRoom = true;
        else roomless = true;
      }
      continue;
    }
    const way = context.inTheWay(landing, vacating);
    if (way.lessons.length === 0 && way.closures.length === 0 && context.boardRefusal(landing, leaving) === null) {
      rooms.set(landing.lesson.id, room);
      continue;
    }
    const needs = single ? world.needsOf(landing.lesson) : null;
    const alternative =
      needs === null
        ? undefined
        : roomsByFit(world.rooms, needs, own.get(room), world.lockedRoomsOf?.(landing.lesson, needs) ?? null).find((candidate) => {
            if (candidate.id === room) return false;
            const moved: Landing = { lesson: { ...landing.lesson, roomId: candidate.id }, to: landing.to };
            const there = context.inTheWay(moved, vacating);
            return there.lessons.length === 0 && there.closures.length === 0 && context.boardRefusal(moved, leaving) === null;
          });
    if (alternative === undefined) {
      roomBlockers = new Map([...roomBlockers, ...way.lessons.map((other): [string, SwapLesson] => [other.id, other])]);
      // A room held by a hold or a closure and by no lesson has no one to make room, and no other room fits: the stretch is shut, and by
      // the rule the judge names (a room lent to another school, a weekly row on the room), not "crowded" by no one.
      return roomBlockers.size > 0 ? blockedBy(context, roomBlockers.values()) : (closedByRoom(context, { way, landing }) ?? { kind: 'CROWDED', units: 0, locked: false });
    }
    rooms.set(landing.lesson.id, alternative.id);
    roomChanged = true;
  }
  return { kind: 'CANDIDATE', rooms, roomChanged, roomless, sharedRoom };
}

/** The rooms of the school that may take the lesson (the generator's rule: seats, kind, years, the LOCK rules), the best first; none when the school has no rooms or none of the kind the subject demands. */
function roomsThatMayTake(world: PossibleWorld, lesson: SwapLesson): RoomFact[] {
  const needs = world.needsOf(lesson);
  return needs === null ? [] : roomsByFit(world.rooms, needs, undefined, world.lockedRoomsOf?.(lesson, needs) ?? null);
}

/**
 * Whether a room that the school lets several lessons share (`isSharedRoom`) may take the lesson at the landing and no rule closes it then (g765). The prune does not call such a room taken, so it
 * is free as far as it can say, and the judge counts the seats: `freeRoomFor` gives none, and a lesson that has no other room is not said to have no free room.
 */
export function sharedRoomFreeFor(world: PossibleWorld, landing: Landing, vacating: ReadonlySet<string>, leaving: ReadonlySet<string>): boolean {
  return roomsThatMayTake(world, landing.lesson).some((room) => {
    if (!world.context.isSharedRoom(room.id)) return false;
    const moved: Landing = { lesson: { ...landing.lesson, roomId: room.id }, to: landing.to };
    const way = world.context.inTheWay(moved, vacating);
    return way.lessons.length === 0 && way.closures.length === 0 && world.context.boardRefusal(moved, leaving) === null;
  });
}

/**
 * The first room that the board's order (`roomsByFit`, E18; not the engine's own) would choose for a lesson at a landing and that is free there (E19), or undefined: the rooms that may take it, the best first
 * (`roomsByFit`), the first that no lesson holds and no rule closes then. A room the school lets several lessons share is left out: whether its seats are full is the
 * judge's to say, and a room chosen here that the judge then refused would be a time called free that is not. `leaving` are the lessons that move away and no longer hold a room; `taken` are
 * the rooms that lessons moving to the same time take.
 */
export function freeRoomFor(
  world: PossibleWorld,
  landing: Landing,
  vacating: ReadonlySet<string>,
  leaving: ReadonlySet<string>,
  taken: ReadonlyArray<{ roomId: string; to: SwapSlot }> = [],
): RoomFact | undefined {
  const needs = world.needsOf(landing.lesson);
  if (needs === null) return undefined;
  const locked = world.lockedRoomsOf?.(landing.lesson, needs) ?? null;
  for (const room of roomsByFit(world.rooms, needs, undefined, locked)) {
    if (world.context.isSharedRoom(room.id)) continue;
    if (taken.some((entry) => entry.roomId === room.id && entry.to.dayOfWeek === landing.to.dayOfWeek && overlaps(entry.to.startMinutes, entry.to.endMinutes, landing.to.startMinutes, landing.to.endMinutes))) continue;
    const moved: Landing = { lesson: { ...landing.lesson, roomId: room.id }, to: landing.to };
    const way = world.context.inTheWay(moved, vacating);
    if (way.lessons.length === 0 && way.closures.length === 0 && world.context.boardRefusal(moved, leaving) === null) return room;
  }
  return undefined;
}

/** The rule that shuts a stretch for a lesson whose room is held by no lesson and has no other room to turn to, as the judge names it. */
function closedByRoom(context: SwapContext, { way, landing }: { way: InTheWay; landing: Landing }): Probe | null {
  if (way.lessons.length > 0) return null;
  if (way.closures.includes('ROOM')) return { kind: 'CLOSED', code: 'AVAILABILITY', params: { resource: 'ROOM' } };
  const rule = context.boardRefusal(landing, undefined, false, false);
  if (rule === 'OTHER_SCHOOL') return { kind: 'CLOSED', code: 'OTHER_SCHOOL', params: { schools: context.holdSchoolsAt(landing).join(', ') } };
  if (rule === 'PLACEMENT') return { kind: 'CLOSED', code: 'PLACEMENT', params: placementParamsAt(context, landing) };
  return null;
}

/** The lessons in the way: one unit that can be moved is "a lesson in the way", anything else is crowded. */
function blockedBy(context: SwapContext, blockers: Iterable<SwapLesson>): Probe {
  const units = new Map<string, SwapUnit>();
  const first = new Map<string, SwapLesson>();
  for (const lesson of blockers) {
    const unit = context.unitOf.get(lesson.id);
    const id = unit?.id ?? lesson.id;
    if (unit) units.set(id, unit);
    if (!first.has(id)) first.set(id, lesson);
  }
  const count = Math.max(units.size, first.size);
  const locked = [...units.values()].some((unit) => unit.locked) || [...first.values()].some((lesson) => lesson.isLocked);
  if (count === 1 && !locked) return { kind: 'IN_THE_WAY', blocker: [...first.values()][0]! };
  return { kind: 'CROWDED', units: count, locked };
}

/** What the school's wishes say of a lesson laid at a slot: the wishes it meets and the ones it breaks. */
export function wishesOf(wishes: readonly WishRow[], lesson: SwapLesson, room: string | null, to: SwapSlot): { met: number; avoided: number } {
  let met = 0;
  let avoided = 0;
  const groups = [lesson.studentGroupId, ...lesson.extraGroupIds];
  for (const wish of wishes) {
    if (wish.dayOfWeek !== to.dayOfWeek || !overlaps(to.startMinutes, to.endMinutes, wish.startMinutes, wish.endMinutes)) continue;
    const mine =
      (wish.resourceType === 'TEACHER' && wish.userId !== null && (wish.userId === lesson.teacherId || wish.userId === lesson.coTeacherId)) ||
      (wish.resourceType === 'ROOM' && room !== null && wish.roomId === room) ||
      (wish.resourceType === 'STUDENT_GROUP' && wish.studentGroupId !== null && groups.includes(wish.studentGroupId));
    if (!mine) continue;
    if (wish.type === 'PREFERRED_BUSY') met += 1;
    else avoided += 1;
  }
  return { met, avoided };
}

export interface CostedStart {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  rooms: ReadonlyMap<string, string | null>;
  roomChanged: boolean;
  /** E19: a lesson with no room would stand here with none, though the school's rooms are the question. */
  roomless: boolean;
  /** E19 (g765): no room was given, and a room that several lessons may share is free as far as the prune can say (the judge counts the seats when it is laid). No penalty: it is the form's own first choice. */
  sharedRoom: boolean;
  costs: SoftCost[];
  wishes: { met: number; avoided: number };
  /** Lower is better. */
  score: number;
}

/** What laying the unit at a start costs: the soft figures of the move, the wishes and the room. */
export function costOf(
  world: PossibleWorld,
  subject: PossibleSubject,
  start: { dayOfWeek: number; startMinutes: number; rooms: ReadonlyMap<string, string | null>; roomChanged: boolean; roomless?: boolean; sharedRoom?: boolean },
): CostedStart {
  const moves: SwapMove[] = subject.unit.members.map((member) => ({
    lessonId: member.id,
    from: { dayOfWeek: member.dayOfWeek, startMinutes: member.startMinutes, endMinutes: member.endMinutes },
    to: { dayOfWeek: start.dayOfWeek, startMinutes: start.startMinutes, endMinutes: start.startMinutes + lengthOf(member) },
  }));
  const { costs, score: soft } = world.context.soft.evaluate(moves);
  let met = 0;
  let avoided = 0;
  for (const move of moves) {
    const member = subject.unit.members.find((candidate) => candidate.id === move.lessonId)!;
    const found = wishesOf(world.wishes, member, start.rooms.get(member.id) ?? null, move.to);
    met += found.met;
    avoided += found.avoided;
  }
  const score = soft + POSSIBLE_SCORE.WISH * (avoided - met) + (start.roomChanged ? POSSIBLE_SCORE.ROOM_CHANGE : 0) + (start.roomless === true ? POSSIBLE_SCORE.NO_ROOM : 0);
  return {
    dayOfWeek: start.dayOfWeek,
    startMinutes: start.startMinutes,
    endMinutes: start.startMinutes + lengthOf(subject.unit.slot),
    rooms: start.rooms,
    roomChanged: start.roomChanged,
    roomless: start.roomless === true,
    sharedRoom: start.sharedRoom === true,
    costs,
    wishes: { met, avoided },
    score,
  };
}

/** The best first; a tie goes to the earlier day and time. */
export function byScore(a: CostedStart, b: CostedStart): number {
  return a.score - b.score || a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes;
}

/** One stretch of start times with one answer: what the board paints once. */
export interface Run {
  dayOfWeek: number;
  /** The first start of the run and the last (inclusive); `stepMinutes` apart. */
  fromMinutes: number;
  toMinutes: number;
  kind: 'FREE' | 'CHANGE' | 'CLOSED' | 'IN_THE_WAY' | 'CROWDED' | 'STANDS';
  code?: ClosedCode;
  params?: Record<string, string | number>;
  /**
   * CHANGE: the room each lesson of the unit that has to stand in another than its own is free in, as the judge let it through. A run is cut
   * where the rooms change, so the board can lay a lesson on any square of it with the room that square was judged in.
   * `lessonId` is '' for a brick (a lesson that does not exist yet: the answer's `subject.lessonId` is null), as it is in `options[].lessons`:
   * a reader of a brick's answer asks for "" (web/lib/possible-times.ts, roomAt, does).
   */
  rooms?: Array<{ lessonId: string; roomId: string | null }>;
  /** IN_THE_WAY: the lesson that holds it. */
  blockerId?: string;
  /** CROWDED: how many units hold it, and whether one of them is locked. */
  units?: number;
  locked?: boolean;
}

/** The final answer of one start, before runs are cut. */
export type Settled =
  | { kind: 'FREE' | 'STANDS' }
  | { kind: 'CHANGE'; rooms: Array<{ lessonId: string; roomId: string | null }> }
  | { kind: 'CLOSED'; code: ClosedCode; params: Record<string, string | number> }
  | { kind: 'IN_THE_WAY'; blockerId: string }
  | { kind: 'CROWDED'; units: number; locked: boolean }
  /** Not asked of the judge in time: painted as nothing. */
  | { kind: 'UNJUDGED' };

const sameAnswer = (a: Settled, b: Settled): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Cuts the starts into runs of one answer, per day, in time order. UNJUDGED starts are left out. */
export function runsOf(settled: ReadonlyArray<{ dayOfWeek: number; startMinutes: number; answer: Settled }>, stepMinutes: number): Run[] {
  const runs: Run[] = [];
  let open: { run: Run; answer: Settled } | null = null;
  for (const { dayOfWeek, startMinutes, answer } of settled) {
    if (answer.kind === 'UNJUDGED') {
      open = null;
      continue;
    }
    if (open && open.run.dayOfWeek === dayOfWeek && open.run.toMinutes + stepMinutes === startMinutes && sameAnswer(open.answer, answer)) {
      open.run.toMinutes = startMinutes;
      continue;
    }
    const run: Run = { dayOfWeek, fromMinutes: startMinutes, toMinutes: startMinutes, kind: answer.kind };
    if (answer.kind === 'CLOSED') {
      run.code = answer.code;
      run.params = answer.params;
    } else if (answer.kind === 'CHANGE') {
      run.rooms = answer.rooms;
    } else if (answer.kind === 'IN_THE_WAY') {
      run.blockerId = answer.blockerId;
    } else if (answer.kind === 'CROWDED') {
      run.units = answer.units;
      run.locked = answer.locked;
    }
    runs.push(run);
    open = { run, answer };
  }
  return runs;
}
