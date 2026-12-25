import type { FillBlockedTime } from '../board-fill/fill-blockers';
import { FILL_PASSES_MAX, runFillPasses, type FillPassPorts } from '../board-fill/fill-passes';
import { bricksOfRound, planRounds, type FillRound } from '../board-fill/fill-rounds';
import type { FillProposal } from '../board-fill/board-fill.service';
import { FILL_MAX_BRICKS } from '../board-fill/dto/fill.dto';
import type { TrayBrick } from '../board-tray/board-tray.service';
import type { SwapProposalView } from '../swaps/swaps.service';

/*
 * LÄGG ETT FÖRSTA SCHEMA: THE ORDER (F1b). The board's own way through a week that is empty or half laid, as a person presses it and as the measurement runs it
 * (scripts/bench/first-schedule-judge.ts): the whole school in rounds, a year at a time with the highest first; then *Föreslå det som blev över*, pass over pass, with *Får flytta*;
 * then *Gör plats*, one brick at a time, on the times the proposals said were in the way; then the passes once more over what the hand left.
 *
 * It chooses, judges and writes nothing itself. Every question and every write goes through the doors it is handed, which are the board's own services (first-schedule.writer.ts).
 */

/** The steps of a run, in the order they are taken, as the row's `phase` names them. */
export type FirstSchedulePhase = 'ROUNDS' | 'PASSES' | 'ROOM' | 'AGAIN';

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

/** Where the run is, for the row and the panel. */
export interface StepAt {
  phase: FirstSchedulePhase;
  pass: number;
  round: number;
  rounds: number;
  grade: number | null;
}

/** The doors of a run. Each call is one question or one write of the board. */
export interface FirstScheduleDoors {
  read(): Promise<BoardView>;
  /** The fill's proposal for these bricks; `mayMove`: with *Får flytta*. */
  propose(bricks: readonly TrayBrick[], mayMove: boolean): Promise<FillProposal>;
  /** *Ta in* of a proposal. */
  take(proposal: FillProposal): Promise<StepWritten>;
  /** *Gör plats* for a brick at a time. */
  makeRoom(brick: TrayBrick, time: FillBlockedTime): Promise<MakeRoomAnswer>;
  /** What *Gör plats* proposed, written: *Lägg* when nothing has to move, else *Tillämpa*. */
  writeRoom(brick: TrayBrick, proposal: SwapProposalView): Promise<StepWritten>;
  /**
   * What a failure of a question or a write means: `REFUSED`, the check said no and nothing was written; `CHANGED`, the board was another than the question read, and nothing was
   * written; null, anything else, which ends the run.
   */
  recover(failure: unknown): 'REFUSED' | 'CHANGED' | null;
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
}

export interface FirstScheduleOutcome {
  ended: FirstScheduleEnd;
  leftover: Leftover[];
  laid: number;
  lessons: number;
}

/** *Gör plats* has this long in all: the measured runs took 80 to 119 s of it (M10, f1-steg0). */
export const MAKE_ROOM_MS = 4 * 60_000;
/** The most bricks of one part *Gör plats* is pressed for. */
const MAKE_ROOM_PER_PART = 40;
/** The times a part is tried at: the first two the proposal named under *I vägen*. */
const TIMES_PER_PART = 2;
/** A brick no question was ever asked about (the school stopped before it came to it). */
export const NOT_TRIED = 'NOT_TRIED';
/** A brick a proposal placed and the check then said no to (*Ta in* refused), until it is laid. */
export const REFUSED_BRICK = 'REFUSED';

/** The part a brick is of: its post, teacher and length. A proposal's key is this and the brick's place in it. */
export const partOf = (brick: Pick<TrayBrick, 'postId' | 'teacherId' | 'minutes'>): string => `${brick.postId}|${brick.teacherId ?? '-'}|${brick.minutes}`;
const partOfKey = (key: string): string => key.split('|').slice(0, 3).join('|');

/** The bricks the fill lays: a block's cards whole, never a brick with no teacher (the dialog's `layableAmong`). */
export const layableOf = (bricks: readonly TrayBrick[]): TrayBrick[] => bricks.filter((brick) => (brick.card !== undefined ? true : !brick.cannotPlace));

/** What the run has learnt of each part it asked about. */
interface Learnt {
  reasons: Map<string, string>;
  times: Map<string, FillBlockedTime[]>;
  /** The parts *Gör plats* found a locked lesson in the way of: what the school can free. */
  locked: Set<string>;
  /** The parts *Gör plats* found only lessons the run may not move in the way of, none of them locked. */
  standing: Set<string>;
}

function learnFrom(proposal: FillProposal, learnt: Learnt): void {
  for (const entry of proposal.left) {
    const part = partOfKey(entry.key);
    learnt.reasons.set(part, entry.reason);
    if (entry.inTheWay && entry.inTheWay.length > 0) learnt.times.set(part, entry.inTheWay);
  }
}

/** A *Ta in* the check said no to: the bricks the proposal placed have that reason, whatever *Gör plats* said of them before. */
function refuse(learnt: Learnt, proposal: FillProposal): void {
  for (const { key } of proposal.placed) {
    const part = partOfKey(key);
    learnt.reasons.set(part, REFUSED_BRICK);
    learnt.locked.delete(part);
    learnt.standing.delete(part);
  }
}

/** A *Ta in* that was written: a part some bricks of are now laid is no longer refused. */
function settle(learnt: Learnt, proposal: FillProposal): void {
  for (const { key } of proposal.placed) {
    const part = partOfKey(key);
    if (learnt.reasons.get(part) === REFUSED_BRICK) learnt.reasons.delete(part);
  }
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
 * A ROUND THE CHECK REFUSES IS ASKED AGAIN A CLASS AT A TIME (F1b). A round is up to a whole year, and one lesson the check says no to refuses its *Ta in* whole; a person
 * then picks a class at a time in the dialog, and so does the job. What the check still refuses is a class (or a block's classes) alone, and that is left. For the rest of the
 * phase the classes of a refused round are asked a class at a time straight away, and what was refused alone is not asked again: a round asked whole would take up to the
 * proposal's whole time to be refused again.
 */
async function passes(doors: FirstScheduleDoors, learnt: Learnt, phase: FirstSchedulePhase, mayMove: boolean, cap: number): Promise<void> {
  let asked: { pass: number; round: number; rounds: number; grade: number | null } = { pass: 1, round: 0, rounds: 0, grade: null };
  let planned = 0;
  /** The groups of the rounds the check has refused in this phase, and the classes (or a block's classes) it refused alone. */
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

  /** The refused round's classes one by one, each asked of the tray as it stands then. */
  const takeApart = async (round: FillRound, units: readonly string[][]): Promise<StepWritten> => {
    const total: StepWritten = { laid: 0, moved: 0 };
    for (const groupIds of units) {
      if (doors.stopAsked()) break;
      if (refusedUnits.has(unitKey(groupIds))) continue;
      const bricks = bricksOfRound({ ...round, groupIds }, layableOf((await doors.read()).bricks), FILL_MAX_BRICKS);
      if (bricks.length === 0) continue;
      let proposal: FillProposal | null = null;
      try {
        proposal = await ask(bricks);
        if (proposal.placed.length === 0) continue;
        const written = await takeIn(proposal);
        total.laid += written.laid;
        total.moved += written.moved;
      } catch (failure) {
        const kind = doors.recover(failure);
        if (kind === null) throw failure;
        if (kind === 'REFUSED' && proposal !== null) {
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
      // Refused whole before: nothing is asked here, and `take` asks it a class at a time.
      if (units.length > 1 && round.groupIds.some((id) => apart.has(id))) return { proposal: { proposal: null, round, bricks }, asked: bricks.length, placed: bricks.length };
      const proposal = await ask(bricks);
      return { proposal: { proposal, round, bricks }, asked: proposal.asked, placed: proposal.placed.length };
    },
    take: async ({ proposal: { proposal, round, bricks } }) => {
      if (proposal === null) return takeApart(round, unitsOfRound(round, bricks));
      try {
        return await takeIn(proposal);
      } catch (failure) {
        if (doors.recover(failure) !== 'REFUSED') throw failure;
        const units = unitsOfRound(round, bricks);
        if (units.length < 2) {
          refuse(learnt, proposal);
          throw failure;
        }
        for (const id of round.groupIds) apart.add(id);
        const total = await takeApart(round, units);
        // Nothing of it could be written: the round is refused as the passes keep it, and is not asked again in this phase.
        if (total.laid === 0 && total.moved === 0) throw failure;
        return total;
      }
    },
  };
  const result = await runFillPasses(ports, cap);
  if (result.stopped === 'FAILED') throw result.failure;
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
        if (doors.stopAsked() || doors.now() >= deadline) return;
        await doors.step({ phase: 'ROOM', pass: 1, round: index + 1, rounds: parts.length, grade: null });
        try {
          const answer = await doors.makeRoom(brick, time);
          if (!answer.proposal?.lay) {
            if (answer.stuck === 'LOCKED_IN_THE_WAY') learnt.locked.add(part);
            if (answer.stuck === 'STANDING_IN_THE_WAY') learnt.standing.add(part);
            continue;
          }
          await doors.writeRoom(brick, answer.proposal);
          laid = true;
          break;
        } catch (failure) {
          if (doors.recover(failure) === null) throw failure;
        }
      }
      if (!laid) break;
    }
  }
}

/** What is left on the tray, a line for each post and reason. */
export function leftoverOf(bricks: readonly TrayBrick[], learnt: Pick<Learnt, 'reasons' | 'locked' | 'standing'>): Leftover[] {
  const lines = new Map<string, Leftover>();
  // Where one time holds a locked lesson and another only standing ones, the second is said: the school has a box to tick.
  const inTheWay = (part: string) => (learnt.standing.has(part) ? 'STANDING_IN_THE_WAY' : learnt.locked.has(part) ? 'LOCKED_IN_THE_WAY' : null);
  for (const brick of bricks) {
    const part = partOf(brick);
    const reason = brick.cannotPlace !== null && brick.card === undefined ? brick.cannotPlace : (inTheWay(part) ?? learnt.reasons.get(part) ?? NOT_TRIED);
    const key = `${brick.postId}|${brick.studentGroupId}|${brick.subjectId}|${reason}`;
    const line = lines.get(key);
    if (line) line.count += 1;
    else lines.set(key, { postId: brick.postId, studentGroupId: brick.studentGroupId, subjectId: brick.subjectId, reason, count: 1 });
  }
  return [...lines.values()].sort((a, b) => a.studentGroupId.localeCompare(b.studentGroupId) || a.postId.localeCompare(b.postId) || a.reason.localeCompare(b.reason));
}

/** The whole way. Throws what a door throws and does not recover; what was written before it stands. */
export async function runFirstSchedule(doors: FirstScheduleDoors, options: { passCap?: number; makeRoomMs?: number } = {}): Promise<FirstScheduleOutcome> {
  const passCap = options.passCap ?? FILL_PASSES_MAX;
  const learnt: Learnt = { reasons: new Map(), times: new Map(), locked: new Set(), standing: new Set() };
  const phases: Array<() => Promise<void>> = [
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
  const view = await doors.read();
  const leftover = leftoverOf(view.bricks, learnt);
  return { ended: doors.stopAsked() ? 'ASKED' : leftover.length === 0 ? 'ALL_LAID' : 'NOTHING_MORE', leftover, laid: view.laid, lessons: view.lessons };
}
