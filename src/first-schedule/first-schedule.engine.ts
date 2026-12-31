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

/** The engine's lessons as bricks of the tray: a brick of the post with the lesson's length and teacher, each brick once, the first by number. A lesson with no such brick is left out. */
export function piecesOf(lessons: readonly LaidLesson[], bricks: readonly TrayBrick[]): EnginePiece[] {
  const free = new Map<string, TrayBrick[]>();
  for (const brick of [...bricks].sort((a, b) => a.nth - b.nth)) {
    const key = `${brick.postId}|${brick.minutes}`;
    const list = free.get(key);
    if (list) list.push(brick);
    else free.set(key, [brick]);
  }
  return lessons.flatMap((lesson) => {
    const startMinutes = minutesOf(lesson.startTime);
    const list = free.get(`${lesson.requirementId}|${minutesOf(lesson.endTime) - startMinutes}`);
    // A lesson that names no teacher is any teacher's brick of the post; one that names one (a shared post, a post with one) is that teacher's alone.
    const at = list?.findIndex((brick) => lesson.teacherId === undefined || brick.teacherId === lesson.teacherId) ?? -1;
    if (at < 0) return [];
    const [brick] = list!.splice(at, 1);
    const { postId, studentGroupId, blockId } = brick!;
    return [{ key: keyOf(brick!), dayOfWeek: lesson.dayOfWeek, startMinutes, roomId: lesson.roomId, studentGroupId, postId, blockId, lesson }];
  });
}

/** What one *Ta in* cannot split: a parallel block's lessons at one time are one card. */
function unitsOf(pieces: readonly EnginePiece[]): EnginePiece[][] {
  const units = new Map<string, EnginePiece[]>();
  for (const [index, piece] of pieces.entries()) {
    const key = piece.blockId === null ? `${index}` : `${piece.blockId}|${piece.dayOfWeek}|${piece.startMinutes}`;
    const unit = units.get(key);
    if (unit) unit.push(piece);
    else units.set(key, [piece]);
  }
  return [...units.values()];
}

/**
 * The pieces in whole classes, so that a run stopped part way leaves whole classes laid, in parts of at most `max`. Only a class of more than that is split. A block's card is
 * never split: it goes with the first of its classes.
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

/** The two halves of what the judge refused, no card split. Null: it is one lesson or one card, and there is nothing to halve. */
export function halvesOf(pieces: readonly EnginePiece[]): [EnginePiece[], EnginePiece[]] | null {
  const units = unitsOf(pieces);
  if (units.length < 2) return null;
  const half = Math.ceil(units.length / 2);
  return [units.slice(0, half).flat(), units.slice(half).flat()];
}
