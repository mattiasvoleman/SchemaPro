import { keptMastersWhere } from '../optimization/preserved-lessons';
import { lockOf } from '../swaps/lunch-break';
import { keptByGenerera } from './lunch-break-reads';

/*
 * The cut of the läsår is read with the COUNTS of a lesson's other classes and named pupils, so that it stays one statement (lunch-break-reads.ts readCut). What it calls kept decides which of the
 * two questions a dated lesson of another weekday cuts, so it must say what `lockOf` says of the same lesson read whole, and what preserved-lessons.ts says of it.
 */
const flags = [false, true];
const rows = flags.flatMap((isLocked) =>
  flags.flatMap((isGenerated) =>
    flags.flatMap((fromPlacement) => [0, 2].flatMap((participants) => [0, 1].map((extraGroups) => ({ isLocked, isGenerated, fromPlacement, _count: { participants, extraGroups } })))),
  ),
);

describe('keptByGenerera', () => {
  it('says of every combination what lockOf says of the same lesson read whole, as the weekday is read', () => {
    for (const row of rows) {
      // The sources of the weekday (lunch-break-reads.ts): a lesson written from a förläggning is locked, and one nothing else keeps is the förläggning's alone.
      const lock = lockOf({
        id: 'l',
        studentGroupId: '7A',
        extraGroupIds: Array.from({ length: row._count.extraGroups }, () => '7B'),
        studentIds: [],
        named: row._count.participants > 0,
        dayOfWeek: 1,
        startMinutes: 660,
        endMinutes: 705,
        isLocked: row.isLocked || row.fromPlacement,
        isGenerated: row.isGenerated,
        startDate: null,
        endDate: null,
        placedOnly: row.fromPlacement && row.isGenerated && row._count.extraGroups === 0 && row._count.participants === 0,
      });
      expect({ row, kept: keptByGenerera(row) }).toEqual({ row, kept: lock !== null });
    }
  });

  it('says of every combination what the database is asked for in preserved-lessons.ts', () => {
    const arms = keptMastersWhere('year').OR as Array<Record<string, unknown>>;
    const matches = (row: (typeof rows)[number], arm: Record<string, unknown>): boolean =>
      Object.entries(arm).every(([field, value]) => {
        if (field === 'extraGroups') return row._count.extraGroups > 0;
        if (field === 'participants') return row._count.participants > 0;
        return row[field as 'isLocked' | 'isGenerated' | 'fromPlacement'] === value;
      });
    for (const row of rows) expect({ row, kept: keptByGenerera(row) }).toEqual({ row, kept: arms.some((arm) => matches(row, arm)) });
  });
});
