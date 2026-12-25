import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rastBlocksOf, rastHit } from './board-rasts';
import type { RastRow } from './rasts-for-span';

/*
 * The engine's own word on two thousand lessons (optimization-engine/tests/test_board_rast_oracle.py writes the fixture): the board's rast rule says the same of every one.
 */

interface Case {
  rasts: Array<{ minGradeLevel: number; maxGradeLevel: number; dayOfWeek: number | null; startTime: string; endTime: string }>;
  span: [number, number];
  day: number;
  start: number;
  end: number;
  onARast: boolean;
}

const cases = (JSON.parse(readFileSync(join(__dirname, '__fixtures__/board-rast-cases.json'), 'utf8')) as { cases: Case[] }).cases;

const time = (clock: string): Date => new Date(`1970-01-01T${clock}.000Z`);
const rowsOf = (rasts: Case['rasts']): RastRow[] => rasts.map((row, index) => ({ ...row, name: `r${index}`, startTime: time(row.startTime), endTime: time(row.endTime) }));

describe('the board holds a rast as the engine does', () => {
  it('answers every case of the engine the same way', () => {
    const differ = cases.filter((one) => (rastHit(rastBlocksOf(rowsOf(one.rasts), { min: one.span[0], max: one.span[1] }, one.day), one.start, one.end) !== null) !== one.onARast);
    expect(differ.slice(0, 3)).toEqual([]);
    expect(differ).toHaveLength(0);
    expect(cases.length).toBeGreaterThan(1000);
  });

  const row = (startTime: string, endTime: string, dayOfWeek: number | null = null, minGradeLevel = 4, maxGradeLevel = 6, name = 'Rast'): RastRow => ({ name, minGradeLevel, maxGradeLevel, dayOfWeek, startTime: time(startTime), endTime: time(endTime) });

  it('takes the whole slot a rast touches and lets a lesson end as it begins and begin as it ends', () => {
    const blocks = rastBlocksOf([row('09:42:00', '09:58:00')], { min: 5, max: 5 }, 1);
    expect(blocks).toEqual([{ start: 9 * 60 + 40, end: 10 * 60, name: 'Rast', from: '09:42', to: '09:58' }]);
    expect(rastHit(blocks, 9 * 60, 9 * 60 + 40)).toBeNull();
    expect(rastHit(blocks, 10 * 60, 10 * 60 + 40)).toBeNull();
    expect(rastHit(blocks, 9 * 60, 9 * 60 + 45)?.name).toBe('Rast');
    expect(rastHit(blocks, 9 * 60 + 55, 10 * 60 + 35)?.name).toBe('Rast');
  });

  it('matches a span of years whole, so that a weekday row of one year shadows the every-day row of another, and the single year does not', () => {
    const rows = [row('09:40:00', '10:00:00', null, 7, 7, 'Vardag'), row('09:30:00', '09:50:00', 5, 6, 6, 'Fredag')];
    expect(rastBlocksOf(rows, { min: 6, max: 7 }, 5).map((block) => block.name)).toEqual(['Fredag']);
    expect(rastBlocksOf(rows, { min: 7, max: 7 }, 5).map((block) => block.name)).toEqual(['Vardag']);
    expect(rastBlocksOf(rows, { min: 6, max: 7 }, 1).map((block) => block.name)).toEqual(['Vardag']);
  });
});
