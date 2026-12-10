import { breaksCorridor, corridorOfSpan, roundedCorridor, widestCorridor, CORRIDOR_GRID_MINUTES } from './changeover';

/*
 * The corridor as the engine keeps it (optimization-engine/app/solver/frames.py `changeover_slots`): the widest over the frames whose years touch the
 * stage's, rounded up to the engine's grid, none for a group whose years are unknown.
 */

const frame = (min: number, max: number, changeover?: number) => ({ min, max, ...(changeover === undefined ? {} : { changeover }) });

describe('the corridor of a stage', () => {
  it('is the widest over the frames the stage touches, the way the engine takes it (a floor, not a bound)', () => {
    const frames = [frame(0, 12, 5), frame(4, 6, 10), frame(7, 9, 0)];
    expect(corridorOfSpan(frames, [4, 6])).toBe(10);
    // "A 4-6 group under a 0-12 frame saying five minutes and a 4-6 frame saying ten gets ten": a 6-7 group touches both.
    expect(corridorOfSpan(frames, [6, 7])).toBe(10);
    expect(corridorOfSpan(frames, [7, 9])).toBe(5);
  });

  it('is nothing for a group whose years are unknown, and for a school that wrote no number', () => {
    expect(corridorOfSpan([frame(0, 12, 5)], null)).toBe(0);
    expect(corridorOfSpan([frame(0, 12, 5)], undefined)).toBe(0);
    expect(corridorOfSpan([frame(0, 12)], [7, 9])).toBe(0);
    expect(corridorOfSpan([], [7, 9])).toBe(0);
  });

  it('leaves out a frame whose years the stage does not touch', () => {
    expect(corridorOfSpan([frame(4, 6, 15)], [7, 9])).toBe(0);
    expect(corridorOfSpan([frame(4, 6, 15)], [6, 9])).toBe(15);
  });

  it('is rounded UP to the engine grid: seven minutes is two slots', () => {
    expect(CORRIDOR_GRID_MINUTES).toBe(5);
    expect(roundedCorridor(7)).toBe(10);
    expect(roundedCorridor(5)).toBe(5);
    expect(roundedCorridor(0)).toBe(0);
    expect(corridorOfSpan([frame(0, 12, 7)], [7, 9])).toBe(10);
  });

  it('has a widest bound for a lesson whose years are not known where it is asked', () => {
    expect(widestCorridor([frame(4, 6, 10), frame(7, 9, 5)])).toBe(10);
    expect(widestCorridor([frame(4, 6)])).toBe(0);
    expect(widestCorridor([])).toBe(0);
  });
});

describe('two lessons of one body', () => {
  const lesson = (start: number, end: number, corridor: number) => ({ start, end, corridor });

  it('break the corridor when the earlier one runs into the later one: back to back, or closer than the minutes', () => {
    expect(breaksCorridor(lesson(480, 540, 5), lesson(540, 600, 5))).toBe(true);
    expect(breaksCorridor(lesson(480, 540, 5), lesson(543, 600, 5))).toBe(true);
    expect(breaksCorridor(lesson(480, 540, 5), lesson(545, 600, 5))).toBe(false);
  });

  it('hold the corridor of the EARLIER lesson only: its own, not the later one\'s', () => {
    // Earlier lesson has none, the later has ten: the earlier may be followed at once (the later's corridor runs after IT).
    expect(breaksCorridor(lesson(480, 540, 0), lesson(540, 600, 10))).toBe(false);
    // The other way round the ten counts.
    expect(breaksCorridor(lesson(480, 540, 10), lesson(545, 600, 0))).toBe(true);
    expect(breaksCorridor(lesson(480, 540, 10), lesson(550, 600, 0))).toBe(false);
  });

  it('are a plain clash and not this when they overlap, and fine when a school has no corridor', () => {
    expect(breaksCorridor(lesson(480, 540, 5), lesson(530, 600, 5))).toBe(false);
    expect(breaksCorridor(lesson(480, 540, 0), lesson(540, 600, 0))).toBe(false);
  });
});
