import { placeOf, stepsOf } from './teacher-handover.run';
import { stepRef } from './teacher-handover.step';
import { keptPutBack, stepsToUndo, teachersFromRoles } from './teacher-handover.undo';
import type { PrismaClient } from '@prisma/client';

const FROM = 'from';
const TO = 'to';
const OTHER = 'other';

describe('who a lesson has after its roles are put back', () => {
  it.each<[string, { teacherId: string | null; coTeacherId: string | null }, { from: 'LEAD' | 'CO' | null; to: 'LEAD' | 'CO' | null }, { teacherId: string | null; coTeacherId: string | null }]>([
    ['the successor led where the leaver had', { teacherId: TO, coTeacherId: null }, { from: 'LEAD', to: null }, { teacherId: FROM, coTeacherId: null }],
    ['a co-teacher stays beside the one who comes back', { teacherId: TO, coTeacherId: OTHER }, { from: 'LEAD', to: null }, { teacherId: FROM, coTeacherId: OTHER }],
    ['the successor was second teacher before and is again', { teacherId: TO, coTeacherId: null }, { from: 'LEAD', to: 'CO' }, { teacherId: FROM, coTeacherId: TO }],
    ['the successor led before and does again', { teacherId: TO, coTeacherId: null }, { from: 'CO', to: 'LEAD' }, { teacherId: TO, coTeacherId: FROM }],
    ['the lead is somebody else and the leaver was second', { teacherId: OTHER, coTeacherId: TO }, { from: 'CO', to: null }, { teacherId: OTHER, coTeacherId: FROM }],
  ])('%s', (_name, current, roles, expected) => {
    expect(teachersFromRoles(current, roles, FROM, TO)).toEqual(expected);
  });
});

describe('what a locked pass keeps once its roles are put back', () => {
  const run = { fromId: FROM, toId: TO };

  it('has the leaver and the successor where each stood in it before, the second teacher’s place as well as the lead’s', () => {
    expect(keptPutBack([{ id: 'a', k: { from: 'CO', to: 'LEAD' } }, { id: 'b', k: { from: 'LEAD', to: null } }], run)).toEqual([
      { id: 'a', lead: TO, co: FROM },
      { id: 'b', lead: FROM, co: undefined },
    ]);
  });

  it('writes nothing where the step did not move what the pass kept', () => {
    expect(keptPutBack([{ id: 'a' }], run)).toEqual([]);
  });
});

describe('what a step is remembered by', () => {
  const selection = { groups: [{ posts: ['p1'], lessons: ['l1'] }, { posts: [], lessons: ['l2'] }], hand: true };

  it('its first post, else its first lesson; the rows put on by hand by the run', () => {
    const run = { runId: 'run', selection };
    expect(stepRef(run, 0)).toEqual({ kind: 'GROUP', refId: 'p1' });
    expect(stepRef(run, 1)).toEqual({ kind: 'GROUP', refId: 'l2' });
    expect(stepRef(run, 2)).toEqual({ kind: 'HAND', refId: 'run' });
  });

  it('counts a step for each group and one for the rows put on by hand', () => {
    expect(stepsOf(selection)).toBe(3);
    expect(stepsOf({ groups: [], hand: false })).toBe(0);
  });

  it('where a lesson stood, without who held it', () => {
    const lesson = { dayOfWeek: 2, startTime: new Date('1970-01-01T08:00:00Z'), endTime: new Date('1970-01-01T09:00:00Z'), roomId: null, recurrence: 'ALL_WEEKS' };
    expect(placeOf(lesson)).toBe('2|08:00|09:00||ALL_WEEKS');
    expect(placeOf({ ...lesson, roomId: 'r' })).toBe('2|08:00|09:00|r|ALL_WEEKS');
    expect(placeOf({ ...lesson, recurrence: 'ODD_WEEKS' })).toBe('2|08:00|09:00||ODD_WEEKS');
  });
});

describe('the order of Ångra allt (V2b2, granskningen L5)', () => {
  it('takes the steps that are written and not yet put back, the latest first', async () => {
    const findMany = jest.fn().mockResolvedValue([{ wrote: { g: 0 } }, { wrote: { g: 2 } }, { wrote: { g: 3, u: true } }, { wrote: { g: 1 } }]);
    const tx = { teacherHandoverItem: { findMany } } as unknown as PrismaClient;
    await expect(stepsToUndo(tx, 'run')).resolves.toEqual([2, 1, 0]);
    expect(findMany).toHaveBeenCalledWith({ where: { handoverId: 'run', kind: { in: ['GROUP', 'HAND', 'REST'] } }, select: { wrote: true } });
  });
});
