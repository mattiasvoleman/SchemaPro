import { HttpException } from '@nestjs/common';
import { BOARD_FILL_STALE } from '../board-fill/board-fill.service';
import { BOARD_BRICK_CANNOT_BE_LAID } from '../board-tray/board-tray.service';
import { BOARD_ROOM_NOT_ALLOWED } from '../board-tray/lay-room';
import { MASTER_LESSON_REFUSED } from '../calendar/lesson-refusal';
import { BOARD_FILL_TIMED_OUT } from '../common/problems';
import { isWriteConflict, WRITE_CONFLICT } from '../common/utils/prisma-errors';
import { SCHEDULE_BUSY } from '../optimization/regeneration-lock';
import { isLockTimeout, PUBLISH_IN_PROGRESS } from '../publication/publish-mode';
import { REQUIREMENT_PLACEMENTS_STALE } from '../requirement-placements/placement-refusal';
import { SWAP_STALE } from '../swaps/swaps.service';

/** The board was another than the question read, or somebody held it: nothing was written, and the next step reads it again. */
const CHANGED: ReadonlySet<string> = new Set([BOARD_FILL_STALE, SWAP_STALE, REQUIREMENT_PLACEMENTS_STALE, SCHEDULE_BUSY, WRITE_CONFLICT, BOARD_FILL_TIMED_OUT, PUBLISH_IN_PROGRESS]);
/**
 * A check said no, and nothing was written: the step is left and the run goes on. DIRECT_REACH_UNANSWERED is not among them: it is a question for a person (a change that
 * reaches families in Direkt), asked before the run starts (first-schedule.service.ts), and one met mid-way (the school changed its mode) ends the run with that code.
 */
const REFUSED: ReadonlySet<string> = new Set([
  MASTER_LESSON_REFUSED,
  BOARD_ROOM_NOT_ALLOWED,
  BOARD_BRICK_CANNOT_BE_LAID,
  'SWAP_BREAKS_BOARD_RULE',
  'SWAP_SPLITS_PARALLEL',
  'SWAP_LOCKED',
]);

/** The problem `code` of a refusal the services made; null for anything else. */
export function refusalCodeOf(failure: unknown): string | null {
  if (!(failure instanceof HttpException)) return null;
  const body = failure.getResponse();
  const code = typeof body === 'object' && body !== null ? (body as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : null;
}

/** What a failure of a question or a write of a run means (FirstScheduleDoors.recover). */
export function recoverOf(failure: unknown): 'REFUSED' | 'CHANGED' | null {
  if (isWriteConflict(failure) || isLockTimeout(failure)) return 'CHANGED';
  const code = refusalCodeOf(failure);
  if (code === null) return null;
  if (CHANGED.has(code)) return 'CHANGED';
  return REFUSED.has(code) ? 'REFUSED' : null;
}
