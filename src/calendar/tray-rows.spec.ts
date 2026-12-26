import { ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import {
  clearTrayNotes,
  endSettledTrayNotes,
  noteTrayRows,
  pendingTrayRows,
  rowsTrayWouldTake,
  takeTrayRows,
  takeTrayRowsOfUndo,
  TRAY_UNDO_LOSES_HAND_WORK,
  trayWeeksOf,
  weeksOfMondays,
  type TrayHold,
} from './tray-rows';

/**
 * What the statements do is asked of a real database (scripts/test/probe-aterstallning-direkt.ts (t1)-(t22) and -utkast (um)-(ur)). Here: what is asked at
 * all, how the weeks are said, and when the board's Ångra is refused.
 */
const NOW = new Date('2096-08-20T08:00:00.000Z');
const HOLD: TrayHold = { id: 'l-1', keeps: { weeks: [] } };

function client(...answers: unknown[]) {
  const $queryRaw = jest.fn();
  for (const answer of answers) $queryRaw.mockResolvedValueOnce(answer);
  const $executeRaw = jest.fn().mockResolvedValue(0);
  return { tx: { $queryRaw, $executeRaw } as unknown as PrismaClient, $queryRaw, $executeRaw };
}

describe('weeksOfMondays', () => {
  it('says a run of weeks that follow each other once, and a gap starts another', () => {
    expect(weeksOfMondays(['2096-09-03', '2096-08-13', '2096-08-20', '2096-08-20'])).toEqual([
      { from: '2096-08-13', to: '2096-08-20' },
      { from: '2096-09-03', to: '2096-09-03' },
    ]);
  });

  it('says nothing for no Monday', () => {
    expect(weeksOfMondays([])).toEqual([]);
  });
});

describe('a call about no lesson asks nothing', () => {
  it('of the weeks, the rows, the notes', async () => {
    const { tx, $queryRaw, $executeRaw } = client();
    await expect(trayWeeksOf(tx, [])).resolves.toEqual(new Map());
    await expect(takeTrayRows(tx, [], NOW)).resolves.toEqual({ count: 0, lessons: [] });
    await expect(rowsTrayWouldTake(tx, [], NOW)).resolves.toEqual([]);
    await noteTrayRows(tx, 'y-1', []);
    expect($queryRaw).not.toHaveBeenCalled();
    expect($executeRaw).not.toHaveBeenCalled();
  });
});

describe('what is read back', () => {
  it('gives each lesson its own runs of weeks, and a lesson with no row none', async () => {
    const { tx } = client([
      { lesson: 'a', monday: '2096-08-13' },
      { lesson: 'b', monday: '2096-10-01' },
      { lesson: 'a', monday: '2096-08-20' },
    ]);
    await expect(trayWeeksOf(tx, ['a', 'b', 'c'])).resolves.toEqual(
      new Map([
        ['a', [{ from: '2096-08-13', to: '2096-08-20' }]],
        ['b', [{ from: '2096-10-01', to: '2096-10-01' }]],
      ]),
    );
  });

  it('counts the rows taken and says each lesson once', async () => {
    const { tx } = client([{ masterLessonId: 'a' }, { masterLessonId: 'a' }, { masterLessonId: 'b' }]);
    await expect(takeTrayRows(tx, [HOLD], NOW)).resolves.toEqual({ count: 3, lessons: ['a', 'b'] });
  });

  it('counts the rows that wait for a publication, and none where the read answers nothing', async () => {
    await expect(pendingTrayRows(client([{ pending: 7 }]).tx, 'y-1', NOW)).resolves.toBe(7);
    await expect(pendingTrayRows(client([]).tx, 'y-1', NOW)).resolves.toBe(0);
  });

  it('ends notes by a statement, one for all of a year and one for the settled ones', async () => {
    const { tx, $executeRaw } = client();
    await clearTrayNotes(tx, 'y-1');
    await endSettledTrayNotes(tx, 'y-1', NOW);
    expect($executeRaw).toHaveBeenCalledTimes(2);
  });
});

describe('a week laid back on the tray', () => {
  const holds = (count: number): TrayHold[] => Array.from({ length: count }, (_, index) => ({ id: `l-${index}`, keeps: { weeks: [] } }));
  const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `r-${index}`, masterLessonId: 'l-0' }));

  it('asks how many rows go, of five lessons or more, and makes the plans of the keys again before a removal of two hundred', async () => {
    const { tx, $queryRaw, $executeRaw } = client(rows(200), rows(200));
    await expect(takeTrayRows(tx, holds(5), NOW)).resolves.toEqual({ count: 200, lessons: ['l-0'] });
    expect($queryRaw).toHaveBeenCalledTimes(2);
    // Both analyses and DISCARD PLANS, before the DELETE.
    expect($executeRaw).toHaveBeenCalledTimes(3);
    expect(Math.max(...$executeRaw.mock.invocationCallOrder)).toBeLessThan($queryRaw.mock.invocationCallOrder[1]!);
  });

  it('takes no lock for a removal that is small', async () => {
    const { tx, $executeRaw } = client(rows(3), rows(3));
    await expect(takeTrayRows(tx, holds(5), NOW)).resolves.toEqual({ count: 3, lessons: ['l-0'] });
    expect($executeRaw).not.toHaveBeenCalled();
  });

  it('does not ask for one lesson', async () => {
    const { tx, $queryRaw, $executeRaw } = client(rows(43));
    await takeTrayRows(tx, holds(1), NOW);
    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect($executeRaw).not.toHaveBeenCalled();
  });
});

describe('the board’s Ångra of a lift from the tray', () => {
  const going = [{ id: 'r-1' }, { id: 'r-2' }];
  const held = [{ held: 2 }];
  const worked = [{ id: 'r-2', pupilMoves: 0 }, { id: 'r-9', pupilMoves: 0 }];
  const taken = [{ masterLessonId: 'l-1' }, { masterLessonId: 'l-1' }];

  it('asks nothing further where no row goes', async () => {
    const { tx, $queryRaw } = client([]);
    await expect(takeTrayRowsOfUndo(tx, HOLD, undefined, NOW)).resolves.toEqual({ removed: 0, handChanged: 0 });
    expect($queryRaw).toHaveBeenCalledTimes(1);
  });

  it('refuses, before anything is taken, where hand work goes and none or less was accepted, and says the numbers', async () => {
    const { tx, $queryRaw } = client(going, held, worked);
    const refusal = await takeTrayRowsOfUndo(tx, HOLD, 0, NOW).then(
      () => null,
      (error: unknown) => error as ConflictException,
    );
    expect(refusal).toBeInstanceOf(ConflictException);
    // Only the hand work on a row that goes: r-9 stays.
    expect(refusal!.getResponse()).toMatchObject({ code: TRAY_UNDO_LOSES_HAND_WORK, params: { removed: 2, handChanged: 1 } });
    expect($queryRaw).toHaveBeenCalledTimes(3);
  });

  it('takes the rows once the number is accepted', async () => {
    const { tx } = client(going, held, worked, taken);
    await expect(takeTrayRowsOfUndo(tx, HOLD, 1, NOW)).resolves.toEqual({ removed: 2, handChanged: 1 });
  });
});
