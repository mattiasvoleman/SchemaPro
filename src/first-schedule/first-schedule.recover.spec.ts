import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BOARD_FILL_STALE } from '../board-fill/board-fill.service';
import { BOARD_BRICK_CANNOT_BE_LAID } from '../board-tray/board-tray.service';
import { BOARD_ROOM_NOT_ALLOWED } from '../board-tray/lay-room';
import { MASTER_LESSON_REFUSED } from '../calendar/lesson-refusal';
import { BOARD_FILL_TIMED_OUT } from '../common/problems';
import { WRITE_CONFLICT } from '../common/utils/prisma-errors';
import { SCHEDULE_BUSY } from '../optimization/regeneration-lock';
import { DIRECT_REACH_UNANSWERED } from '../publication/direct-reach';
import { PUBLISH_IN_PROGRESS } from '../publication/publish-mode';
import { REQUIREMENT_PLACEMENTS_STALE } from '../requirement-placements/placement-refusal';
import { SWAP_STALE } from '../swaps/swaps.service';
import { FIRST_SCHEDULE_ERRORS, FIRST_SCHEDULE_FAILED, FIRST_SCHEDULE_INTERRUPTED, rowFailureOf } from './first-schedule.codes';
import { recoverOf, refusalCodeOf } from './first-schedule.recover';

const coded = (code: string) => new ConflictException({ message: 'Zebulon är borta.', code });

describe('recoverOf', () => {
  it.each([BOARD_FILL_STALE, SWAP_STALE, REQUIREMENT_PLACEMENTS_STALE, SCHEDULE_BUSY, WRITE_CONFLICT, BOARD_FILL_TIMED_OUT, PUBLISH_IN_PROGRESS])('takes %s as a board that changed: nothing written, read again', (code) => {
    expect(recoverOf(coded(code))).toBe('CHANGED');
  });

  it.each([MASTER_LESSON_REFUSED, BOARD_ROOM_NOT_ALLOWED, BOARD_BRICK_CANNOT_BE_LAID, 'SWAP_BREAKS_BOARD_RULE', 'SWAP_SPLITS_PARALLEL', 'SWAP_LOCKED'])(
    'takes %s as a no of a check: the step is left',
    (code) => {
      expect(recoverOf(coded(code))).toBe('REFUSED');
    },
  );

  it('takes a deadlock and a lock that waited too long as a board that changed', () => {
    const deadlock = new Prisma.PrismaClientKnownRequestError('deadlock', { code: 'P2034', clientVersion: 'x' });
    expect(recoverOf(deadlock)).toBe('CHANGED');
    const lock = new Prisma.PrismaClientKnownRequestError('lock', { code: 'P2010', clientVersion: 'x', meta: { driverAdapterError: { cause: { originalCode: '55P03' } } } });
    expect(recoverOf(lock)).toBe('CHANGED');
  });

  it('ends the run on anything else: an unknown code, a row-security refusal, a plain error', () => {
    expect(recoverOf(coded('BOARD_FILL_GENERATE_RUNNING'))).toBeNull();
    // A question for a person: the run ends with its code instead of rolling back write after write.
    expect(recoverOf(coded(DIRECT_REACH_UNANSWERED))).toBeNull();
    expect(recoverOf(new ForbiddenException())).toBeNull();
    expect(recoverOf(new Error('new row violates row-level security policy'))).toBeNull();
  });
});

describe('refusalCodeOf and rowFailureOf', () => {
  it('reads the code of a refusal the services made, and nothing else', () => {
    expect(refusalCodeOf(coded('X_Y'))).toBe('X_Y');
    expect(refusalCodeOf(new ConflictException('a sentence'))).toBeNull();
    expect(refusalCodeOf(new Error('x'))).toBeNull();
  });

  it('keeps a code that is a name, else the general one, with a sentence that says no value', () => {
    expect(rowFailureOf(FIRST_SCHEDULE_INTERRUPTED)).toEqual({ errorCode: FIRST_SCHEDULE_INTERRUPTED, error: FIRST_SCHEDULE_ERRORS[FIRST_SCHEDULE_INTERRUPTED] });
    for (const code of [null, 'Zebulon Domaren', 'x'.repeat(80)]) {
      expect(rowFailureOf(code)).toEqual({ errorCode: FIRST_SCHEDULE_FAILED, error: FIRST_SCHEDULE_ERRORS[FIRST_SCHEDULE_FAILED] });
    }
    expect(rowFailureOf('SOME_OTHER_CODE')).toEqual({ errorCode: 'SOME_OTHER_CODE', error: FIRST_SCHEDULE_ERRORS[FIRST_SCHEDULE_FAILED] });
  });
});
