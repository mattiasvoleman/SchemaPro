import type { PrismaClient } from '@prisma/client';
import type { SwapData } from '../swaps/swap-snapshot';

/*
 * WHAT A RUN ASKS OF THE BOARD'S DOORS THAT NO REQUEST CAN (F1: a first schedule laid as one job). The run calls the services the board's buttons call (propose and Ta in, Gör plats and its
 * write, Lägg), so that what it lays is judged as what a person lays. It differs in three things. Nothing of them is read from a body or a query: the controllers pass nothing here, and a
 * door asked with no run does what it did.
 */

/** What the run's questions are asked under. */
export interface RunSearch {
  /** The lessons the run may not move, though nobody has locked them: what stood when it began, unless the school said otherwise. A lesson the school has locked is never moved, run or no run. */
  frozen: ReadonlySet<string>;
  /** The time a proposal of the run may take, in ms. Absent: the request's own. A job has no web request waiting for it. */
  budgetMs?: number;
  /**
   * The proposal is only counted and never taken in, so it may be of more bricks than one *Ta in* lays (M15 B: the engine's answer for the whole tray is held against it).
   */
  countOnly?: boolean;
  /** Asked between two units of the proposal's counting, where it gives the event loop back: once true the proposal ends with WorkStopped and answers nothing (common/breather.ts). */
  stopAsked?: () => boolean;
}

/** What one write of the run put on the board. */
export interface RunWritten {
  /** The lessons it laid; a lesson laid back from the tray is one of them. */
  laid: readonly string[];
  /** The lessons that stood and were moved to make room. */
  moved: readonly string[];
  /** The run's own lessons that were given a room where they stand. */
  roomed?: readonly string[];
}

/** What the run's writes are made under. */
export interface RunWrite extends RunSearch {
  /** The run's one version, saved before its first write: this write saves none of its own, and answers with this one. */
  versionId: string;
  /**
   * Called in the write's own transaction before the door takes its own lock on the year and before it reads or writes: the run takes the year's lock and reads what stands, so that what it
   * records after is what this write made and nothing somebody else did. What this throws takes the whole write back.
   */
  enter?(tx: PrismaClient): Promise<void>;
  /**
   * Called in the write's own transaction, after its last write and under the locks it holds, so that what the run records and hands to the engine (FillReleaseService.handOverIn) is written with
   * the write or not at all. The hand-over does not open every lock: a lesson it keeps with the school (fill-release-kept.ts: on the tray, from a förläggning, against a rule on purpose, or with
   * another class or named pupils) stays locked though the school never locked it, so a run counts those or freezes them from the start. What this throws takes the whole write back.
   */
  record(tx: PrismaClient, written: RunWritten): Promise<void>;
}

/** The world the run's searches read: the lessons it may not move marked as such (swap-units.ts). With no run, the world as it was read. */
export function frozenFor<T extends Pick<SwapData, 'lessons'>>(data: T, run: RunSearch | undefined): T {
  if (run === undefined || run.frozen.size === 0) return data;
  return { ...data, lessons: data.lessons.map((lesson) => (run.frozen.has(lesson.id) ? { ...lesson, frozen: true } : lesson)) };
}
