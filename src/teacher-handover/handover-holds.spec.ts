import type { PrismaClient } from '@prisma/client';
import { heldByHandover } from './handover-holds';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const run = (fromTeacherId: string, toTeacherId: string, fromDate: string) => ({ fromTeacherId, toTeacherId, fromDate: day(fromDate) });

/** The standing handovers as the statement answers them: by date. */
const asked = async (runs: Array<ReturnType<typeof run>>, date: string, pairs: Array<{ removed: string; holder: string }>) => {
  const findMany = jest.fn().mockResolvedValue(runs);
  const tx = { teacherHandover: { findMany } } as unknown as PrismaClient;
  const held = await heldByHandover(tx, { schoolId: 'school', academicYearId: 'year', date: day(date) }, pairs);
  return { held: [...held], findMany };
};

describe('who a handover that stands gives a pass, by the pass’s own date', () => {
  const successorRemoved = [{ removed: 'B', holder: 'A' }];
  const leavingRemoved = [{ removed: 'A', holder: 'B' }];
  const handover = [run('A', 'B', '2026-10-12')];

  it('is the successor’s from the date and the leaving teacher’s before it', async () => {
    expect((await asked(handover, '2026-10-12', successorRemoved)).held).toEqual(['B']);
    expect((await asked(handover, '2026-10-11', successorRemoved)).held).toEqual([]);
    expect((await asked(handover, '2026-10-11', leavingRemoved)).held).toEqual(['A']);
    expect((await asked(handover, '2026-10-12', leavingRemoved)).held).toEqual([]);
  });

  it('goes by the latest of two between the same two, there and back', async () => {
    const both = [run('A', 'B', '2026-10-12'), run('B', 'A', '2027-01-11')];
    const of = async (date: string) => [(await asked(both, date, leavingRemoved)).held, (await asked(both, date, successorRemoved)).held];
    expect(await of('2026-09-01')).toEqual([['A'], []]);
    expect(await of('2026-11-01')).toEqual([[], ['B']]);
    expect(await of('2027-02-01')).toEqual([['A'], []]);
  });

  it('says nothing where no handover is between the two, and asks nothing where there is nobody to ask about', async () => {
    expect((await asked([], '2026-11-01', successorRemoved)).held).toEqual([]);
    expect((await asked([run('A', 'C', '2026-10-12')], '2026-11-01', successorRemoved)).held).toEqual([]);
    expect((await asked(handover, '2026-11-01', [])).findMany).not.toHaveBeenCalled();
  });

  it('asks once, for the year’s handovers between each pair that stand and have written', async () => {
    const { findMany } = await asked(handover, '2026-11-01', [...successorRemoved, { removed: 'C', holder: 'D' }]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0]![0].where).toEqual({
      schoolId: 'school',
      academicYearId: 'year',
      undoStartedAt: null,
      items: { some: { kind: { in: ['POST', 'LESSON', 'CALENDAR_ROW'] } } },
      OR: [
        { fromTeacherId: 'B', toTeacherId: 'A' },
        { fromTeacherId: 'A', toTeacherId: 'B' },
        { fromTeacherId: 'C', toTeacherId: 'D' },
        { fromTeacherId: 'D', toTeacherId: 'C' },
      ],
    });
  });
});
