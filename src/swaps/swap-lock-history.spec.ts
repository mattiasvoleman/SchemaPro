import { LOG_WALK_ROWS, lockOfSwapTakenBack, takesOnlyMovesBack, unlockOfSwapStays, type LoggedRow } from './swap-lock-history';

// A swap moved a lesson from the Tuesday 09:00 (B) to the Wednesday 10:00 (A) and locked it; its undo moves it from A back to B.
const A = { dayOfWeek: 3, startMinutes: 600, endMinutes: 660 };
const B = { dayOfWeek: 2, startMinutes: 540, endMinutes: 600 };
const undo = { from: A, to: B };
const at = (slot: typeof A, isLocked: boolean) => ({ isLocked, dayOfWeek: slot.dayOfWeek, startTime: `${String(Math.floor(slot.startMinutes / 60)).padStart(2, '0')}:00`, endTime: `${String(Math.floor(slot.endMinutes / 60)).padStart(2, '0')}:00` });
const update = (before: ReturnType<typeof at>, after: ReturnType<typeof at>): LoggedRow => ({ action: 'UPDATE', before, after });

const swapLock = update(at(B, false), at(A, true));
/** A later edit of the room or the teacher: locked before and after, at the same hours. */
const roomEdit = update(at(A, true), at(A, true));
/** The same, of a lesson that stands unlocked. */
const roomEditUnlocked = update(at(A, false), at(A, false));
const handUnlock = update(at(A, true), at(A, false));
const movedLater = update(at(A, true), at({ dayOfWeek: 4, startMinutes: 600, endMinutes: 660 }, true));

describe('lockOfSwapTakenBack (g505 L-2)', () => {
  it('takes the lock back when the last change of the lock or the place is the swap that put it there', () => {
    expect(lockOfSwapTakenBack([swapLock], undo)).toBe(true);
  });

  it('steps over an edit of the room or the teacher after the swap, which keeps the lock and the place: it must not hide the swap behind it', () => {
    expect(lockOfSwapTakenBack([roomEdit, swapLock], undo)).toBe(true);
    expect(lockOfSwapTakenBack([roomEdit, roomEdit, roomEdit, swapLock], undo)).toBe(true);
  });

  it('does not take a lock back that was put by hand, or on a lesson that has been moved since, or left by a change that is no update', () => {
    expect(lockOfSwapTakenBack([], undo)).toBe(false);
    expect(lockOfSwapTakenBack([update(at(A, true), at(A, true)), update(at(B, true), at(A, true))], undo)).toBe(false);
    expect(lockOfSwapTakenBack([movedLater, swapLock], undo)).toBe(false);
    expect(lockOfSwapTakenBack([{ action: 'DELETE', before: at(A, true), after: null }, swapLock], undo)).toBe(false);
    expect(lockOfSwapTakenBack([{ action: 'UPDATE', before: { dayOfWeek: 2 }, after: at(A, true) }], undo)).toBe(false);
    // A row that says nothing of the lock on one side is not a lock put by a swap: both sides must say it (a row from before the log held the lock reads as no swap).
    const withoutLock = (logged: ReturnType<typeof at>) => Object.fromEntries(Object.entries(logged).filter(([key]) => key !== 'isLocked'));
    const withoutLockBefore = withoutLock(at(B, false));
    const withoutLockAfter = withoutLock(at(A, true));
    expect(lockOfSwapTakenBack([{ action: 'UPDATE', before: withoutLockBefore, after: at(A, true) }], undo)).toBe(false);
    expect(lockOfSwapTakenBack([{ action: 'UPDATE', before: at(B, false), after: withoutLockAfter }], undo)).toBe(false);
  });

  it('asks the swap the move it is being undone by: another place than where the swap found the lesson is no undo', () => {
    expect(lockOfSwapTakenBack([swapLock], { from: A, to: { dayOfWeek: 5, startMinutes: 540, endMinutes: 600 } })).toBe(false);
    expect(lockOfSwapTakenBack([swapLock], { from: B, to: B })).toBe(false);
  });

  it(`gives up after ${LOG_WALK_ROWS} rows that change nothing of the lock or the place`, () => {
    expect(lockOfSwapTakenBack([...Array.from({ length: LOG_WALK_ROWS - 1 }, () => roomEdit), swapLock], undo)).toBe(true);
    expect(lockOfSwapTakenBack([...Array.from({ length: LOG_WALK_ROWS }, () => roomEdit), swapLock], undo)).toBe(false);
  });
});

describe('unlockOfSwapStays (g505 L-1)', () => {
  it('leaves a lesson unlocked when the lock the swap put on it was lifted by hand where it stands, and the request takes the swap back', () => {
    expect(unlockOfSwapStays([handUnlock, swapLock], undo)).toBe(true);
    expect(unlockOfSwapStays([roomEditUnlocked, handUnlock, roomEdit, swapLock], undo)).toBe(true);
  });

  it('locks as before a lesson the log does not show unlocked by hand after a swap', () => {
    expect(unlockOfSwapStays([], undo)).toBe(false);
    // Locked by the swap and not touched since: no hand unlocked it.
    expect(unlockOfSwapStays([swapLock], undo)).toBe(false);
    // Unlocked by hand, but the swap before that was not this one's (the lesson stood elsewhere, or no swap locked it).
    expect(unlockOfSwapStays([handUnlock], undo)).toBe(false);
    expect(unlockOfSwapStays([handUnlock, update(at(B, false), at({ dayOfWeek: 5, startMinutes: 540, endMinutes: 600 }, true))], undo)).toBe(false);
    expect(unlockOfSwapStays([handUnlock, update(at(B, true), at(A, true))], undo)).toBe(false);
    // The hand's unlock is followed (further back) by a row that is no update, a lesson made or taken in: nothing says that a swap locked it first, and the walk must not read the row as an update.
    expect(unlockOfSwapStays([handUnlock, { action: 'CREATE', before: null, after: at(B, false) }], undo)).toBe(false);
  });

  it('does not leave unlocked a lesson that the hand unlocked and moved in the same change, or that has been moved since', () => {
    expect(unlockOfSwapStays([update(at(A, true), at({ dayOfWeek: 4, startMinutes: 600, endMinutes: 660 }, false)), swapLock], undo)).toBe(false);
    expect(unlockOfSwapStays([update(at(A, false), at({ dayOfWeek: 4, startMinutes: 600, endMinutes: 660 }, false)), handUnlock, swapLock], undo)).toBe(false);
    // The hand unlocked it and moved it to where the request finds it: it was not left where the swap put it, so the swap is not what this takes back.
    expect(unlockOfSwapStays([update(at({ dayOfWeek: 4, startMinutes: 600, endMinutes: 660 }, true), at(A, false)), swapLock], undo)).toBe(false);
  });

  it('is no answer for an unlock of a place other than the one the request finds the lesson at', () => {
    expect(unlockOfSwapStays([update(at(B, true), at(B, false)), swapLock], undo)).toBe(false);
  });
});

describe('takesOnlyMovesBack (L1, g784)', () => {
  const back = (rows: LoggedRow[], move = undo) => takesOnlyMovesBack([{ lessonId: 'l', ...move }], new Map([['l', rows]]));
  const lockedBefore = update(at(B, true), at(A, true));

  it('is true of a move that reverses the last move of the lesson, locked before it or not, and whatever has kept the place since', () => {
    expect(back([swapLock])).toBe(true);
    expect(back([lockedBefore])).toBe(true);
    expect(back([roomEdit, handUnlock, roomEdit, swapLock])).toBe(true);
  });

  it('is false of a move the log does not show as the way back', () => {
    expect(back([])).toBe(false);
    expect(back([roomEdit])).toBe(false);
    expect(back([movedLater, swapLock])).toBe(false);
    expect(back([swapLock], { from: A, to: { dayOfWeek: 5, startMinutes: 540, endMinutes: 600 } })).toBe(false);
    expect(back([{ action: 'CREATE', before: null, after: at(A, true) }, swapLock])).toBe(false);
  });

  it(`gives up after ${LOG_WALK_ROWS} rows that keep the place`, () => {
    expect(back([...Array.from({ length: LOG_WALK_ROWS - 1 }, () => roomEdit), swapLock])).toBe(true);
    expect(back([...Array.from({ length: LOG_WALK_ROWS }, () => roomEdit), swapLock])).toBe(false);
  });

  it('asks every move that changes the time, and none that keeps it (the room alone)', () => {
    const logs = new Map([['l', [swapLock]]]);
    expect(takesOnlyMovesBack([{ lessonId: 'l', ...undo }, { lessonId: 'other', ...undo }], logs)).toBe(false);
    expect(takesOnlyMovesBack([{ lessonId: 'l', ...undo }, { lessonId: 'other', from: B, to: B }], logs)).toBe(true);
  });
});
