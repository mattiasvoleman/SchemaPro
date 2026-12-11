import { corridorOfSpan, marginPastTheDay, nearTheDaysEdge, roundedCorridor, widestCorridor, CORRIDOR_GRID_MINUTES } from './changeover';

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

describe('the margins at the day’s edge', () => {
  const past = (start: number, end: number, before: number, after: number, corridor = 0) => marginPastTheDay({ startMinutes: start, endMinutes: end }, { before, after, corridor });

  it('counts the ombyte before 08:00 and the dusch with the corridor after 18:00, rounded up to the grid', () => {
    expect(past(480, 540, 7, 0)).toBe(10);
    expect(past(490, 540, 7, 0)).toBe(0);
    expect(past(1020, 1080, 0, 0, 5)).toBe(5);
    expect(past(1015, 1075, 0, 0, 5)).toBe(0);
    expect(past(960, 1060, 0, 12, 10)).toBe(25);
    expect(past(960, 1055, 0, 12, 10)).toBe(0);
  });

  it('says nothing of a lesson with no margin: standing outside the day is another rule', () => {
    expect(past(420, 480, 0, 0)).toBe(0);
    expect(past(1080, 1140, 0, 0)).toBe(0);
  });

  it('is asked of the lessons near an edge only', () => {
    expect(nearTheDaysEdge({ startMinutes: 480, endMinutes: 540 })).toBe(true);
    expect(nearTheDaysEdge({ startMinutes: 540, endMinutes: 960 })).toBe(false);
    expect(nearTheDaysEdge({ startMinutes: 900, endMinutes: 965 })).toBe(true);
  });
});
