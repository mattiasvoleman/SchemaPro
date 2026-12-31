import { keyOf } from '../board-fill/brick-key';
import { FILL_MAX_BRICKS } from '../board-fill/dto/fill.dto';
import type { TrayBrick } from '../board-tray/board-tray.service';
import type { LaidLesson } from '../optimization/lay-what-fits';

/*
 * THE ENGINE FIRST (M15 B): before the board's own way, the engine is asked to lay as many of the tray's lessons as go, with every lesson that stands fixed (lay-what-fits.ts).
 * What it answers is written through *Ta in*, the board's judge, as a person's *Ta in* is; what it leaves, and whatever the judge refuses, the steps after it lay.
 *
 * ITS ANSWER IS USED ONLY IF it lays at least as many as *Lägg det som går*'s own first proposal of the same tray (not asked when it lays every brick). Nothing of the question ends
 * a run: an engine that refuses, is not reached or answers badly leaves the run as it is without the step. A write that is refused for the run's own sake ends it, as in any step.
 *
 * It asks, judges and writes nothing itself: the doors do (first-schedule.writer.ts).
 */

/** The most one *Ta in* of the engine's answer lays. */
export const ENGINE_CHUNK = FILL_MAX_BRICKS;
/** How many *Ta in* of one answer the judge may refuse before what it refuses is no longer halved, only left to the steps after. */
export const ENGINE_REFUSALS_MAX = 24;

/** A lesson of the engine's answer and the brick of the tray it is: what one item of a *Ta in* needs, and what the pieces are grouped by. */
export interface EnginePiece {
  key: string;
  dayOfWeek: number;
  startMinutes: number;
  roomId: string;
  studentGroupId: string;
  postId: string;
  blockId: string | null;
  lesson: LaidLesson;
}

const minutesOf = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** Whether the lesson can be this brick: its post and length, and its teacher where it names one (a lesson of a post with one teacher names none). */
const fits = (lesson: LaidLesson, brick: TrayBrick): boolean =>
  lesson.requirementId === brick.postId &&
  minutesOf(lesson.endTime) - minutesOf(lesson.startTime) === brick.minutes &&
  (lesson.teacherId === undefined || lesson.teacherId === brick.teacherId);

const pieceOf = (lesson: LaidLesson, brick: TrayBrick): EnginePiece => ({
  key: keyOf(brick),
  dayOfWeek: lesson.dayOfWeek,
  startMinutes: minutesOf(lesson.startTime),
  roomId: lesson.roomId,
  studentGroupId: brick.studentGroupId,
  postId: brick.postId,
  blockId: brick.blockId,
  lesson,
});

/** A card at one time: a lesson of that time for each of its bricks, or null. */
function cardAt(card: readonly TrayBrick[], lessons: readonly LaidLesson[]): EnginePiece[] | null {
  const free = [...lessons];
  const pieces: EnginePiece[] = [];
  for (const brick of card) {
    const at = free.findIndex((lesson) => fits(lesson, brick));
    if (at < 0) return null;
    pieces.push(pieceOf(free.splice(at, 1)[0]!, brick));
  }
  return pieces;
}

/**
 * A parallel block as *Ta in* takes it: every card of it, each at one time, or nothing of the block (board-fill/block-cards.ts, cardsAmong). The engine can lay some of a
 * block's lessons and not the others.
 */
function blockPieces(cards: readonly TrayBrick[][], lessons: readonly LaidLesson[]): EnginePiece[] {
  const times = new Map<string, LaidLesson[]>();
  for (const lesson of lessons) {
    const key = `${lesson.dayOfWeek}|${lesson.startTime}`;
    const at = times.get(key);
    if (at) at.push(lesson);
    else times.set(key, [lesson]);
  }
  const free = [...times.values()];
  const pieces: EnginePiece[] = [];
  for (const card of cards) {
    const at = free.findIndex((time) => cardAt(card, time) !== null);
    if (at < 0) return [];
    pieces.push(...cardAt(card, free.splice(at, 1)[0]!)!);
  }
  return pieces;
}

/**
 * The engine's lessons as bricks of the tray: each brick once, the first by number. A lesson with no brick is left out, and so is a whole parallel block the engine laid only
 * some of.
 */
export function piecesOf(lessons: readonly LaidLesson[], bricks: readonly TrayBrick[]): EnginePiece[] {
  const free: TrayBrick[] = [];
  const blocks = new Map<string, Map<number, TrayBrick[]>>();
  const blockOfPost = new Map<string, string>();
  for (const brick of [...bricks].sort((a, b) => a.nth - b.nth)) {
    if (brick.card === undefined) {
      free.push(brick);
      continue;
    }
    const blockId = brick.blockId!;
    const cards = blocks.get(blockId) ?? new Map<number, TrayBrick[]>();
    cards.set(brick.card, [...(cards.get(brick.card) ?? []), brick]);
    blocks.set(blockId, cards);
    blockOfPost.set(brick.postId, blockId);
  }

  const ofBlock = new Map<string, LaidLesson[]>();
  const pieces = lessons.flatMap((lesson) => {
    const blockId = blockOfPost.get(lesson.requirementId);
    if (blockId !== undefined) {
      ofBlock.set(blockId, [...(ofBlock.get(blockId) ?? []), lesson]);
      return [];
    }
    const at = free.findIndex((brick) => fits(lesson, brick));
    return at < 0 ? [] : [pieceOf(lesson, free.splice(at, 1)[0]!)];
  });
  for (const [blockId, cards] of blocks) {
    const inOrder = [...cards].sort(([a], [b]) => a - b).map(([, card]) => card);
    pieces.push(...blockPieces(inOrder, ofBlock.get(blockId) ?? []));
  }
  return pieces;
}

/** What one *Ta in* cannot split: a parallel block, every card of it. */
function unitsOf(pieces: readonly EnginePiece[]): EnginePiece[][] {
  const units = new Map<string, EnginePiece[]>();
  for (const [index, piece] of pieces.entries()) {
    const key = piece.blockId ?? `${index}`;
    const unit = units.get(key);
    if (unit) unit.push(piece);
    else units.set(key, [piece]);
  }
  return [...units.values()];
}

/**
 * The pieces in whole classes, so that a run stopped part way leaves whole classes laid, in parts of at most `max`. Only a class of more than that is split. A block is never
 * split: it goes with the first of its classes.
 */
export function chunksOf(pieces: readonly EnginePiece[], max: number = ENGINE_CHUNK): EnginePiece[][] {
  const inOrder = [...pieces].sort(
    (a, b) => a.studentGroupId.localeCompare(b.studentGroupId) || a.postId.localeCompare(b.postId) || a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes,
  );
  const classes = new Map<string, EnginePiece[][]>();
  for (const unit of unitsOf(inOrder)) {
    const units = classes.get(unit[0]!.studentGroupId);
    if (units) units.push(unit);
    else classes.set(unit[0]!.studentGroupId, [unit]);
  }
  const chunks: EnginePiece[][] = [];
  for (const units of classes.values()) {
    const size = units.reduce((sum, unit) => sum + unit.length, 0);
    // A class that would fit in a part of its own, and does not fit in what is left of this one, begins the next.
    if (chunks.length === 0 || (size <= max && chunks.at(-1)!.length + size > max)) chunks.push([]);
    for (const unit of units) {
      if (chunks.at(-1)!.length > 0 && chunks.at(-1)!.length + unit.length > max) chunks.push([]);
      chunks.at(-1)!.push(...unit);
    }
  }
  return chunks;
}

/** The two halves of what the judge refused, no block split. Null: it is one lesson or one block, and there is nothing to halve. */
export function halvesOf(pieces: readonly EnginePiece[]): [EnginePiece[], EnginePiece[]] | null {
  const units = unitsOf(pieces);
  if (units.length < 2) return null;
  const half = Math.ceil(units.length / 2);
  return [units.slice(0, half).flat(), units.slice(half).flat()];
}
