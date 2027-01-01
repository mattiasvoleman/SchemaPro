import { ConflictException } from '@nestjs/common';
import { FIRST_SCHEDULE_BOARD_BUSY, FIRST_SCHEDULE_ERRORS } from './first-schedule.codes';
import type { FillBlockedTime } from '../board-fill/fill-blockers';
import { FILL_PASSES_MAX, runFillPasses, type FillPassPorts } from '../board-fill/fill-passes';
import { bricksOfRound, planRounds, type FillRound } from '../board-fill/fill-rounds';
import type { FillProposal } from '../board-fill/board-fill.service';
import { FILL_MAX_BRICKS } from '../board-fill/dto/fill.dto';
import type { TrayBrick } from '../board-tray/board-tray.service';
import type { LaidLesson } from '../optimization/lay-what-fits';
import type { SwapProposalView } from '../swaps/swaps.service';
import { chunksOf, ENGINE_REFUSALS_MAX, halvesOf, piecesOf, type EnginePiece } from './first-schedule.engine';

/*
 * LÄGG ETT FÖRSTA SCHEMA: THE ORDER (F1b). The board's own way through a week that is empty or half laid, as a person presses it and as the measurement runs it
 * (scripts/bench/first-schedule-judge.ts): the whole school in rounds, a year at a time with the highest first; then *Föreslå det som blev över*, pass over pass, with *Får flytta*;
 * then *Gör plats*, one brick at a time, on the times the proposals said were in the way; then the passes once more over what the hand left; and last, a room for what the run
 * laid with a time and none. Before all of them, where the engine's step is switched on, the engine is asked to lay as many of the tray's lessons as go (M15 B, first-schedule.engine.ts).
 *
 * It chooses, judges and writes nothing itself. Every question and every write goes through the doors it is handed, which are the board's own services (first-schedule.writer.ts).
 */

/** The steps of a run, in the order they are taken, as the row's `phase` names them. */
export type FirstSchedulePhase = 'ENGINE' | 'ROUNDS' | 'PASSES' | 'ROOM' | 'AGAIN' | 'CLASSROOMS';

/** Why a run that finished did: everything is laid, nothing more could be, or the school said stop. */
export type FirstScheduleEnd = 'ALL_LAID' | 'NOTHING_MORE' | 'ASKED';

/** The tray and the board as they stand. */
export interface BoardView {
  bricks: readonly TrayBrick[];
  /** The lessons the year's posts ask for, and how many of them stand on the board. */
  lessons: number;
  laid: number;
  /** The groups as the rounds order them: a name and the year its pupils are in (the highest). */
  groups: ReadonlyMap<string, { name: string; gradeLevel: number | null }>;
}

/** What one write put on the board. */
export interface StepWritten {
  laid: number;
  moved: number;
}

/**
 * What *Gör plats* answered for a brick at a time: a way to lay it, or why there is none when that is known. `STANDING_IN_THE_WAY` is the job's own: every lesson in the way
 * is one that stood when the run began and that it may not move, and none of them is locked. The box *Får även flytta* is what helps there; `LOCKED_IN_THE_WAY` is a lock.
 */
export interface MakeRoomAnswer {
  proposal: SwapProposalView | null;
  stuck?: 'CLOSED' | 'LOCKED_IN_THE_WAY' | 'STANDING_IN_THE_WAY' | 'TOO_MANY';
}

/** A lesson of the run's own that stands without a room, at the time it stands. */
export interface RoomlessLesson {
  lessonId: string;
  dayOfWeek: number;
  startMinutes: number;
}

/** Where the run is, for the row and the panel. */
export interface StepAt {
  phase: FirstSchedulePhase;
  pass: number;
  round: number;
  rounds: number;
  grade: number | null;
}

/** The doors of the engine's step (M15 B). */
export interface EngineDoors {
  /** Every lesson that stands held fixed, the engine asked to lay as many of the rest as go. Null: the run takes nothing of it, and the door has said why in the log. */
  ask(): Promise<readonly LaidLesson[] | null>;
  /** How many of the tray's bricks *Lägg det som går*'s own first proposal of them all lays. Null: that cannot be said. */
  fillCount(): Promise<number | null>;
  /** *Ta in* of lessons the engine laid, on the bricks of the tray as it stands. */
  take(pieces: readonly EnginePiece[]): Promise<StepWritten>;
  /** The answer is not used: it lays fewer than the fill's proposal does, or that could not be said. */
  setAside(counts: { engine: number; fill: number | null }): void;
  /**
   * What became of an answer that was not set aside, in lessons, said once when the step ends, however it ends: `offered` had a brick; `laid` were written; `refused` were given up
   * because the judge said no; `left` are the rest (no brick any more, a board that kept changing, a stop, a failure). The steps after lay what was not written.
   */
  written(counts: { offered: number; laid: number; refused: number; left: number }): void;
  /** Whether a failure of a write that no refusal stands behind only ends the step. False: it ends the run, as in any other step. */
  leave(failure: unknown): boolean;
}

/** The doors of a run. Each call is one question or one write of the board. */
export interface FirstScheduleDoors {
  /** Absent: the run has no engine step (it is switched off, or the run has written before). */
  engine?: EngineDoors;
  read(): Promise<BoardView>;
  /** The fill's proposal for these bricks; `mayMove`: with *Får flytta*. */
  propose(bricks: readonly TrayBrick[], mayMove: boolean): Promise<FillProposal>;
  /** *Ta in* of a proposal. */
  take(proposal: FillProposal): Promise<StepWritten>;
  /** *Gör plats* for a brick at a time. */
  makeRoom(brick: TrayBrick, time: FillBlockedTime): Promise<MakeRoomAnswer>;
  /** What *Gör plats* proposed, written: *Lägg* when nothing has to move, else *Tillämpa*. */
  writeRoom(brick: TrayBrick, proposal: SwapProposalView): Promise<StepWritten>;
  /** The lessons of the run's own that stand without a room. */
  roomless(): Promise<readonly RoomlessLesson[]>;
  /** The field's best free room at the lesson's time written to it. False: there is none, or the lesson is no longer the run's. */
  giveRoom(lesson: RoomlessLesson): Promise<boolean>;
  /**
   * What a failure of a question or a write means: `REFUSED`, the check said no and nothing was written; `CHANGED`, the board was another than the question read, and nothing was
   * written; null, anything else, which ends the run.
   */
  recover(failure: unknown): 'REFUSED' | 'CHANGED' | null;
  /** Whether an unrecovered failure of the last step only leaves the rooms: everything the run was asked for is laid by then. False: it ends the run, as in any other step. */
  leaveRooms(failure: unknown): boolean;
  /** The school has said stop, or the run is no longer this process's: asked between steps. */
  stopAsked(): boolean;
  /** Said before each step: the row's progress. */
  step(at: StepAt): Promise<void>;
  now(): number;
}

/** What is left on the tray when the run ends, by post and reason: ids and counts, never a name (the row's `leftover`). */
export interface Leftover {
  postId: string;
  studentGroupId: string;
  subjectId: string;
  reason: string;
  count: number;
  /** With the reason NO_FREE_START: the rules that shut the times the teacher and the classes are free at, as the last proposal named them (FillLeft.stoppedBy). */
  stoppedBy?: string[];
  /** Every lesson of the line is of a block's card: none has a brick of its own to lay, and the panel leads to the block instead. Absent where one has. */
  card?: boolean;
}

export interface FirstScheduleOutcome {
  ended: FirstScheduleEnd;
  leftover: Leftover[];
  laid: number;
  lessons: number;
}

/** *Gör plats* has this long in all: the measured runs took 80 to 119 s of it (M10, f1-steg0). */
export const MAKE_ROOM_MS = 4 * 60_000;
/** The rooms of what was laid without one have this long in all (f1-steg0's times for a pass of the same size were well under it). */
export const GIVE_ROOMS_MS = 2 * 60_000;
/** The most bricks of one part *Gör plats* is pressed for. */
const MAKE_ROOM_PER_PART = 40;
/** The times a part is tried at: the first two the proposal named under *I vägen*. */
const TIMES_PER_PART = 2;
/** How many times more a phase is asked when nothing of it could be written because the board had changed, before the run gives up and says so. Also *Gör plats*' tries at one time. */
export const CHANGED_PASSES = 3;
/** A brick no question was ever asked about (the school stopped before it came to it). */
export const NOT_TRIED = 'NOT_TRIED';
/** A brick a proposal placed and the check then said no to (*Ta in* refused), until it is laid. */
export const REFUSED_BRICK = 'REFUSED';
/** A brick a time was found for and whose latest write found the board another than the question read: somebody worked on it while the run went. */
export const BOARD_CHANGED = 'BOARD_CHANGED';

/** The part a brick is of: its post, teacher and length. A proposal's key is this and the brick's place in it. */
export const partOf = (brick: Pick<TrayBrick, 'postId' | 'teacherId' | 'minutes'>): string => `${brick.postId}|${brick.teacherId ?? '-'}|${brick.minutes}`;
const partOfKey = (key: string): string => key.split('|').slice(0, 3).join('|');

/** The bricks the fill lays: a block's cards whole, never a brick with no teacher (the dialog's `layableAmong`). */
export const layableOf = (bricks: readonly TrayBrick[]): TrayBrick[] => bricks.filter((brick) => (brick.card !== undefined ? true : !brick.cannotPlace));

/** What the run has learnt of each part it asked about. */
interface Learnt {
  reasons: Map<string, string>;
  /** The rules the last proposal said shut a part's free times. */
  stoppedBy: Map<string, readonly string[]>;
  times: Map<string, FillBlockedTime[]>;
  /** The parts *Gör plats* found a locked lesson in the way of: what the school can free. */
  locked: Set<string>;
  /** The parts *Gör plats* found only lessons the run may not move in the way of, none of them locked. */
  standing: Set<string>;
  /** The parts whose latest write of the fill found the board changed: nothing is known of them that could be said as a reason. */
  changed: Set<string>;
  /** The same of *Gör plats*' writes. A later proposal of the fill says nothing against these: it does not move lessons aside for a brick as *Gör plats* does. */
  changedRoom: Set<string>;
}

const placedParts = (proposal: FillProposal): string[] => proposal.placed.map(({ key }) => partOfKey(key));

function learnFrom(proposal: FillProposal, learnt: Learnt): void {
  const found = new Set(placedParts(proposal));
  for (const entry of proposal.left) {
    const part = partOfKey(entry.key);
    // No time for any of its bricks this time: the answer is newer than the write that was missed.
    if (!found.has(part)) learnt.changed.delete(part);
    learnt.reasons.set(part, entry.reason);
    learnt.stoppedBy.set(part, entry.stoppedBy ?? []);
    if (entry.inTheWay && entry.inTheWay.length > 0) learnt.times.set(part, entry.inTheWay);
  }
}

/** A *Ta in* the check said no to: the bricks the proposal placed have that reason, whatever *Gör plats* said of them before. */
function refuse(learnt: Learnt, proposal: FillProposal): void {
  for (const part of placedParts(proposal)) {
    learnt.reasons.set(part, REFUSED_BRICK);
    learnt.locked.delete(part);
    learnt.standing.delete(part);
    learnt.changed.delete(part);
    learnt.changedRoom.delete(part);
  }
}

/** A *Ta in* that was written: a part some bricks of are now laid is no longer refused, nor waiting for a write. */
function settle(learnt: Learnt, proposal: FillProposal): void {
  for (const part of placedParts(proposal)) {
    if (learnt.reasons.get(part) === REFUSED_BRICK) learnt.reasons.delete(part);
    learnt.changed.delete(part);
    learnt.changedRoom.delete(part);
  }
}

/** A question or a write found the board changed: the parts it was about. */
function miss(learnt: Learnt, parts: readonly string[]): void {
  for (const part of parts) learnt.changed.add(part);
}

/** A round's classes apart, in the round's order: the groups a parallel block's cards join stay together, since the block is laid whole or not at all. */
export function unitsOfRound(round: Pick<FillRound, 'groupIds'>, bricks: readonly TrayBrick[]): string[][] {
  const blocks = new Map<string, Set<string>>();
  for (const brick of bricks) {
    if (brick.card === undefined || brick.blockId === null) continue;
    blocks.set(brick.blockId, (blocks.get(brick.blockId) ?? new Set()).add(brick.studentGroupId));
  }
  let units = round.groupIds.map((id) => [id]);
  for (const groups of blocks.values()) {
    const joined = units.filter((unit) => unit.some((id) => groups.has(id)));
    if (joined.length < 2) continue;
    units = units.flatMap((unit) => (unit === joined[0] ? [joined.flat()] : joined.includes(unit) ? [] : [unit]));
  }
  return units;
}

/** What one round asked: the proposal (null: a round to be asked a class at a time, so nothing was asked of it whole), and the round and bricks. */
interface Asked {
  proposal: FillProposal | null;
  round: FillRound;
  bricks: TrayBrick[];
}

/**
 * The passes of one phase, through the same code the dialog's button runs (fill-passes.ts). A failure that no door recovers is thrown.
 *
 * A ROUND THE BOARD CHANGED UNDER IS ASKED AGAIN AT ONCE, A CLASS AT A TIME (review of #797). A proposal of a round takes up to the proposal's whole time, and somebody who
 * works on the board saves several times in that: the round is found stale at its *Ta in* over and over. A class is asked in a second or so and is written between two saves.
 * What is still missed is asked in the next pass; a phase that could write nothing is asked CHANGED_PASSES times more, and then the run ends with FIRST_SCHEDULE_BOARD_BUSY,
 * which can be continued.
 *
 * A ROUND THE CHECK REFUSES IS ASKED AGAIN A CLASS AT A TIME (F1b). A round is up to a whole year, and one lesson the check says no to refuses its *Ta in* whole; a person
 * then picks a class at a time in the dialog, and so does the job. What the check still refuses is a class (or a block's classes) alone, and that is left. For the rest of the
 * phase the classes of a round that could not be written whole are asked a class at a time straight away, and what was refused alone is not asked again: a round asked whole
 * would take up to the proposal's whole time to be refused again.
 */
async function passes(doors: FirstScheduleDoors, learnt: Learnt, phase: FirstSchedulePhase, mayMove: boolean, cap: number): Promise<void> {
  let asked: { pass: number; round: number; rounds: number; grade: number | null } = { pass: 1, round: 0, rounds: 0, grade: null };
  let planned = 0;
  /** The groups of the rounds that could not be written whole in this phase, and the classes (or a block's classes) the check refused alone. */
  const apart = new Set<string>();
  const refusedUnits = new Set<string>();
  const unitKey = (groupIds: readonly string[]) => [...groupIds].sort().join(',');

  const ask = async (bricks: TrayBrick[]): Promise<FillProposal> => {
    await doors.step({ phase, ...asked });
    const proposal = await doors.propose(bricks, mayMove);
    learnFrom(proposal, learnt);
    return proposal;
  };

  const takeIn = async (proposal: FillProposal): Promise<StepWritten> => {
    const written = await doors.take(proposal);
    settle(learnt, proposal);
    return written;
  };

  /** The round's classes one by one, each asked of the tray as it stands then. `changed` is the last failure that was the board having changed. */
  const takeApart = async (round: FillRound, units: readonly string[][]): Promise<StepWritten & { changed?: unknown }> => {
    const total: StepWritten & { changed?: unknown } = { laid: 0, moved: 0 };
    for (const groupIds of units) {
      if (doors.stopAsked()) break;
      if (refusedUnits.has(unitKey(groupIds))) continue;
      const bricks = bricksOfRound({ ...round, groupIds }, layableOf((await doors.read()).bricks), FILL_MAX_BRICKS);
      if (bricks.length === 0) continue;
      let proposal: FillProposal | null = null;
      try {
        proposal = await ask(bricks);
        // Stop may have come while the classes were counted: what was answered is let go (as in runFillPasses).
        if (doors.stopAsked()) break;
        if (proposal.placed.length === 0) continue;
        const written = await takeIn(proposal);
        total.laid += written.laid;
        total.moved += written.moved;
      } catch (failure) {
        const kind = doors.recover(failure);
        if (kind === null) throw failure;
        if (kind === 'CHANGED') {
          total.changed = failure;
          miss(learnt, proposal === null ? bricks.map(partOf) : placedParts(proposal));
        } else if (proposal !== null) {
          refuse(learnt, proposal);
          refusedUnits.add(unitKey(groupIds));
        }
      }
    }
    return total;
  };

  const ports: FillPassPorts<Asked> = {
    cancelled: () => doors.stopAsked(),
    recover: (failure) => doors.recover(failure),
    plan: async () => {
      const view = await doors.read();
      const rounds = planRounds(layableOf(view.bricks), view.groups, FILL_MAX_BRICKS);
      planned = rounds.length;
      return rounds;
    },
    propose: async (round: FillRound, passed, at) => {
      const view = await doors.read();
      const bricks = bricksOfRound(round, layableOf(view.bricks), FILL_MAX_BRICKS, passed);
      if (bricks.length === 0) return null;
      asked = { pass: at.pass, round: at.round, rounds: planned, grade: round.grade };
      const units = unitsOfRound(round, bricks);
      if (units.every((unit) => refusedUnits.has(unitKey(unit)))) return null;
      // Not written whole before: nothing is asked here, and `take` asks it a class at a time.
      if (units.length > 1 && round.groupIds.some((id) => apart.has(id))) return { proposal: { proposal: null, round, bricks }, asked: bricks.length, placed: bricks.length };
      const proposal = await ask(bricks);
      return { proposal: { proposal, round, bricks }, asked: proposal.asked, placed: proposal.placed.length };
    },
    take: async ({ proposal: { proposal, round, bricks } }) => {
      const units = unitsOfRound(round, bricks);
      /** What the round, written whole, failed on: null when it was not tried whole. */
      let whole: { kind: 'REFUSED' | 'CHANGED'; failure: unknown } | null = null;
      if (proposal !== null) {
        try {
          return await takeIn(proposal);
        } catch (failure) {
          const kind = doors.recover(failure);
          if (kind === null) throw failure;
          if (kind === 'CHANGED') miss(learnt, placedParts(proposal));
          else if (units.length < 2) {
            refuse(learnt, proposal);
            throw failure;
          }
          for (const id of round.groupIds) apart.add(id);
          whole = { kind, failure };
        }
      }
      const total = await takeApart(round, units);
      // Nothing of it could be written. The passes keep it by what is thrown here: a board that changed is asked again, a no of the check is not asked again in this phase.
      if (total.laid === 0 && total.moved === 0) {
        if (total.changed !== undefined) throw total.changed;
        if (whole?.kind === 'REFUSED') throw whole.failure;
      }
      return { laid: total.laid, moved: total.moved };
    },
  };
  // A pass that laid nothing ends the passes, but one whose writes found the board CHANGED has said nothing of what can be laid: asked again, a few times.
  let inVain = 0;
  for (;;) {
    const result = await runFillPasses(ports, cap);
    if (result.stopped === 'FAILED') throw result.failure;
    const last = result.perPass.at(-1);
    if (result.stopped !== 'NOTHING' || last === undefined || last.changed === 0) return;
    // What was laid before the pass that was missed counts as headway: only attempts in a row with nothing give up.
    inVain = result.laid > 0 ? 0 : inVain + 1;
    if (inVain > CHANGED_PASSES) throw new ConflictException({ message: FIRST_SCHEDULE_ERRORS[FIRST_SCHEDULE_BOARD_BUSY]!, code: FIRST_SCHEDULE_BOARD_BUSY });
  }
}

/**
 * THE ENGINE'S STEP (first-schedule.engine.ts). Asked once, of the whole tray. Its answer is written in parts of at most what one *Ta in* lays. A part the judge refuses is halved,
 * and what is refused alone is left; a part the board changed under is keyed anew and written again, CHANGED_PASSES times; whatever is left, the steps after lay as they would
 * have. A stop is read between every question and write.
 */
async function engineFirst(doors: FirstScheduleDoors, engine: EngineDoors): Promise<void> {
  const tray = async () => layableOf((await doors.read()).bricks);
  await doors.step({ phase: 'ENGINE', pass: 1, round: 0, rounds: 0, grade: null });
  const lessons = await engine.ask();
  if (lessons === null || doors.stopAsked()) return;

  const bricks = await tray();
  const pieces = piecesOf(lessons, bricks);
  // Every brick of the tray: no proposal can lay more, and none is asked.
  if (pieces.length < bricks.length) {
    const fill = await engine.fillCount();
    // Stop may have come while the tray was counted: nothing is compared, and nothing is said of the engine's answer.
    if (doors.stopAsked()) return;
    if (fill === null || pieces.length < fill) return engine.setAside({ engine: pieces.length, fill });
  }

  const chunks = chunksOf(pieces);
  let refusals = 0;
  const lessonsOf = { laid: 0, refused: 0 };
  try {
    for (const [index, chunk] of chunks.entries()) {
      const queue = [chunk];
      for (let part = queue.shift(); part !== undefined; part = queue.shift()) {
        for (let tries = 0; tries <= CHANGED_PASSES; tries += 1) {
          if (doors.stopAsked()) return;
          // Keyed anew each time: the tray numbers a post's bricks again when one of them is laid, and a lesson somebody has laid meanwhile has no brick.
          const now = piecesOf(part.map((piece) => piece.lesson), await tray());
          if (now.length === 0) break;
          await doors.step({ phase: 'ENGINE', pass: 1, round: index + 1, rounds: chunks.length, grade: null });
          try {
            lessonsOf.laid += (await engine.take(now)).laid;
            break;
          } catch (failure) {
            const kind = doors.recover(failure);
            if (kind === null) {
              if (!engine.leave(failure)) throw failure;
              return;
            }
            if (kind === 'CHANGED') continue;
            refusals += 1;
            const halves = refusals <= ENGINE_REFUSALS_MAX ? halvesOf(now) : null;
            if (halves) queue.unshift(...halves);
            else lessonsOf.refused += now.length;
            break;
          }
        }
      }
    }
  } finally {
    engine.written({ offered: pieces.length, ...lessonsOf, left: pieces.length - lessonsOf.laid - lessonsOf.refused });
  }
}

/**
 * *Gör plats* on what is left, one brick at a time, as a person does it: the first of the times the proposal named, and the next if that gave nothing. A part that gave
 * nothing at either is left; a locked lesson in the way is never unlocked.
 */
async function makeRoom(doors: FirstScheduleDoors, learnt: Learnt, deadline: number): Promise<void> {
  const parts = [...new Set((await doors.read()).bricks.filter((brick) => brick.cannotPlace === null).map(partOf))];
  for (const [index, part] of parts.entries()) {
    const times = (learnt.times.get(part) ?? []).slice(0, TIMES_PER_PART);
    if (times.length === 0) continue;
    for (let more = 0; more < MAKE_ROOM_PER_PART; more += 1) {
      if (doors.stopAsked() || doors.now() >= deadline) return;
      const brick = (await doors.read()).bricks.find((entry) => entry.cannotPlace === null && partOf(entry) === part);
      if (!brick) break;
      let laid = false;
      for (const time of times) {
        // A write that found the board changed is asked for again at the same time: the time was there.
        for (let tries = 0; tries <= CHANGED_PASSES && !laid; tries += 1) {
          if (doors.stopAsked() || doors.now() >= deadline) return;
          await doors.step({ phase: 'ROOM', pass: 1, round: index + 1, rounds: parts.length, grade: null });
          try {
            const answer = await doors.makeRoom(brick, time);
            if (!answer.proposal?.lay) {
              if (answer.stuck === 'LOCKED_IN_THE_WAY') learnt.locked.add(part);
              if (answer.stuck === 'STANDING_IN_THE_WAY') learnt.standing.add(part);
              break;
            }
            if (doors.stopAsked()) return;
            await doors.writeRoom(brick, answer.proposal);
            learnt.changed.delete(part);
            learnt.changedRoom.delete(part);
            laid = true;
          } catch (failure) {
            const kind = doors.recover(failure);
            if (kind === null) throw failure;
            if (kind !== 'CHANGED') break;
            learnt.changedRoom.add(part);
          }
        }
        if (laid) break;
      }
      if (!laid) break;
    }
  }
}

/**
 * A ROOM FOR WHAT WAS LAID WITHOUT ONE, last of all. The fill takes a time only with a room for it, but *Gör plats* lays a brick without one where none was free then, and a
 * later step may have freed one. A lesson keeps its time: only the room is written, and only on the run's own lessons. One that has none to take stays without.
 */
async function giveRooms(doors: FirstScheduleDoors, deadline: number): Promise<void> {
  const lessons = await doors.roomless();
  for (const [index, lesson] of lessons.entries()) {
    // A write that found the board changed is asked again: the room was there.
    for (let tries = 0; tries <= CHANGED_PASSES; tries += 1) {
      if (doors.stopAsked() || doors.now() >= deadline) return;
      await doors.step({ phase: 'CLASSROOMS', pass: 1, round: index + 1, rounds: lessons.length, grade: null });
      try {
        await doors.giveRoom(lesson);
        break;
      } catch (failure) {
        const kind = doors.recover(failure);
        if (kind === null) throw failure;
        if (kind !== 'CHANGED') break;
      }
    }
  }
}

/** What is left on the tray, a line for each post and reason. */
export function leftoverOf(bricks: readonly TrayBrick[], learnt: Pick<Learnt, 'reasons' | 'stoppedBy' | 'locked' | 'standing' | 'changed' | 'changedRoom'>): Leftover[] {
  const lines = new Map<string, Leftover>();
  // Where one time holds a locked lesson and another only standing ones, the second is said: the school has a box to tick.
  const inTheWay = (part: string) => (learnt.standing.has(part) ? 'STANDING_IN_THE_WAY' : learnt.locked.has(part) ? 'LOCKED_IN_THE_WAY' : null);
  for (const brick of bricks) {
    const part = partOf(brick);
    // A write that was missed says more than what was learnt before it: there was a time, and nothing is known against the brick.
    const missed = learnt.changed.has(part) || learnt.changedRoom.has(part);
    const reason = brick.cannotPlace !== null && brick.card === undefined ? brick.cannotPlace : missed ? BOARD_CHANGED : (inTheWay(part) ?? learnt.reasons.get(part) ?? NOT_TRIED);
    const key = `${brick.postId}|${brick.studentGroupId}|${brick.subjectId}|${reason}`;
    let line = lines.get(key);
    if (line) line.count += 1;
    else lines.set(key, (line = { postId: brick.postId, studentGroupId: brick.studentGroupId, subjectId: brick.subjectId, reason, count: 1, ...(brick.card !== undefined ? { card: true } : {}) }));
    // A post may have lessons in a block and outside it: with one brick to open, the line is not a block's.
    if (brick.card === undefined) delete line.card;
    // The rules belong to the proposal's "no free start", and to no other reason said instead of it.
    const rules = reason === 'NO_FREE_START' ? (learnt.stoppedBy.get(part) ?? []) : [];
    if (rules.length > 0) line.stoppedBy = [...new Set([...(line.stoppedBy ?? []), ...rules])];
  }
  return [...lines.values()].sort((a, b) => a.studentGroupId.localeCompare(b.studentGroupId) || a.postId.localeCompare(b.postId) || a.reason.localeCompare(b.reason));
}

/** The whole way. Throws what a door throws and does not recover; what was written before it stands. */
export async function runFirstSchedule(doors: FirstScheduleDoors, options: { passCap?: number; makeRoomMs?: number; giveRoomsMs?: number } = {}): Promise<FirstScheduleOutcome> {
  const passCap = options.passCap ?? FILL_PASSES_MAX;
  const learnt: Learnt = { reasons: new Map(), stoppedBy: new Map(), times: new Map(), locked: new Set(), standing: new Set(), changed: new Set(), changedRoom: new Set() };
  const engine = doors.engine;
  const phases: Array<() => Promise<void>> = [
    ...(engine ? [() => engineFirst(doors, engine)] : []),
    () => passes(doors, learnt, 'ROUNDS', false, 1),
    () => passes(doors, learnt, 'PASSES', true, passCap),
    () => makeRoom(doors, learnt, doors.now() + (options.makeRoomMs ?? MAKE_ROOM_MS)),
    () => passes(doors, learnt, 'AGAIN', true, passCap),
  ];
  for (const phase of phases) {
    if (doors.stopAsked()) break;
    if (layableOf((await doors.read()).bricks).length === 0) break;
    await phase();
  }
  // Also when the phases above laid everything: what they laid may stand without a room.
  if (!doors.stopAsked()) {
    try {
      await giveRooms(doors, doors.now() + (options.giveRoomsMs ?? GIVE_ROOMS_MS));
    } catch (failure) {
      // The lessons are laid: a step that only adds to them does not make the run a failed one, nor take the list of what is left with it.
      if (!doors.leaveRooms(failure)) throw failure;
    }
  }
  const view = await doors.read();
  const leftover = leftoverOf(view.bricks, learnt);
  return { ended: doors.stopAsked() ? 'ASKED' : leftover.length === 0 ? 'ALL_LAID' : 'NOTHING_MORE', leftover, laid: view.laid, lessons: view.lessons };
}
