import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { CURRENT } from '../year-rollover/projected-rosters';
import { judgeLessons, type JudgeItem } from './lesson-judge';

/*
 * A CLASS THE SCHOOL HAS CLOSED THE WHOLE LUNCH WINDOW ON A WEEKDAY (g557): the engine owes it no meal that day (its EXEMPT day) and refuses nothing for it. The judge asks the school's
 * reservations of the classes it would refuse, and only then (a landing that is let through reads nothing more).
 *
 * KLASSENS LUNCHRAST, THE HAND EDIT'S JUDGE (class-lunch.ts, swaps/lunch-break.ts, lunch-break-reads.ts).
 *
 * The judge held a lesson to the meals of its own groups. A nivågrupp (a teaching group of pupils of two classes) has none, so a lesson of it could take the only
 * 30 minutes either class had to eat in, and the next Generera, which counts the pupils' classes, refused the week (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK). Here the judge is
 * asked, over a fake database, of what the engine is: 7A and 7B each have a locked lesson 11:00-12:00 in a lunch window 11:00-12:30 of 30 minutes, so 12:00-12:30 is each
 * class's one break, and N is a nivågrupp of one pupil of each. The oracle (class-lunch.spec.ts) holds the arithmetic to the engine; this holds that the judge asks it.
 */

const YEAR = '00000000-0000-4000-8000-000000000001';
const SCHOOL = '00000000-0000-4000-8000-0000000000aa';
const WORLD = { academicYearId: YEAR, schoolId: SCHOOL, basis: CURRENT, gradeNumbering: 'NIOARIG' as const };
const nothing = { findConflicts: async () => [] };

const time = (hours: number, minutes = 0): Date => new Date(Date.UTC(1970, 0, 1, hours, minutes));
const group = (id: string, kind: 'CLASS' | 'TEACHING_GROUP') => ({ id, name: id, halfOfId: null, replacesSubjectId: null, academicYearId: YEAR, kind });

function world(over: { setting?: unknown; meals?: unknown[]; kept?: unknown[] } = {}) {
  const tx = createTxMock();
  tx['lunchSetting']!['findUnique']!.mockResolvedValue(
    over.setting === undefined ? { lunchEnabled: true, lunchStartTime: time(11), lunchEndTime: time(12, 30), lunchMinutes: 30 } : over.setting,
  );
  const groups = [group('7A', 'CLASS'), group('7B', 'CLASS'), group('N', 'TEACHING_GROUP')];
  tx['studentGroup']!['findMany']!.mockImplementation(async (args: { where?: { kind?: string } }) =>
    args.where?.kind === 'CLASS' ? groups.filter((row) => row.kind === 'CLASS').map(({ id, name }) => ({ id, name })) : groups,
  );
  tx['user']!['findMany']!.mockResolvedValue([
    { id: 'p1', studentGroupId: '7A' },
    { id: 'p2', studentGroupId: '7B' },
  ]);
  tx['studentGroupMember']!['findMany']!.mockResolvedValue([
    { studentId: 'p1', studentGroupId: 'N' },
    { studentId: 'p2', studentGroupId: 'N' },
  ]);
  const kept = over.kept ?? [
    { id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(12), extraGroups: [] },
    { id: 'l-7b', studentGroupId: '7B', startTime: time(11), endTime: time(12), extraGroups: [] },
  ];
  // The locked lessons are Monday's: the query asks for a weekday, and a fake database that ignored it would give Tuesday Monday's.
  tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where?: { dayOfWeek?: number } }) => (args.where?.dayOfWeek === 1 ? kept : []));
  tx['lunchSitting']!['findMany']!.mockResolvedValue(over.meals ?? []);
  return tx;
}

const move = (start: number, end: number, extra: Partial<JudgeItem> = {}): JudgeItem => ({
  lesson: { id: 'moving', studentGroupId: 'N', subjectId: 's' },
  candidate: { dayOfWeek: 1, startMinutes: start, endMinutes: end, teacherId: null, roomId: null },
  ...extra,
});
const judge = async (tx: ReturnType<typeof createTxMock>, item: JudgeItem) => (await judgeLessons(tx as unknown as PrismaClient, nothing, WORLD, [item]))[0]!;

const closure = (group: string, from: number, to: number, day = 1) => ({ studentGroupId: group, dayOfWeek: day, startTime: time(Math.floor(from / 60), from % 60), endTime: time(Math.floor(to / 60), to % 60) });
const withClosures = (rows: unknown[]) => {
  const tx = world();
  tx['availabilityConstraint']!['findMany']!.mockResolvedValue(rows);
  return tx;
};

describe('the hand edit\'s judge and a class closed the whole lunch window', () => {
  it('refuses the nivågrupp lesson that takes both classes\' break, and asks the reservations only because it is about to refuse', async () => {
    const tx = withClosures([]);
    expect((await judge(tx, move(12 * 60, 13 * 60))).refusals.map((refusal) => refusal.reason)).toEqual(['LUNCH']);
    const classRows = (mock: jest.Mock) => mock.mock.calls.filter((call) => (call[0] as { where?: { resourceType?: string } }).where?.resourceType === 'STUDENT_GROUP');
    expect(classRows(tx['availabilityConstraint']!['findMany']!)).toHaveLength(1);
    const free = withClosures([]);
    expect((await judge(free, move(11 * 60, 12 * 60))).ok).toBe(true);
    expect(classRows(free['availabilityConstraint']!['findMany']!)).toHaveLength(0);
  });

  it('refuses nothing for a class closed the whole window that weekday, and names the class that is not closed', async () => {
    const both = withClosures([closure('7A', 8 * 60, 18 * 60), closure('7B', 8 * 60, 18 * 60)]);
    expect((await judge(both, move(12 * 60, 13 * 60))).ok).toBe(true);
    const one = withClosures([closure('7A', 8 * 60, 18 * 60)]);
    expect((await judge(one, move(12 * 60, 13 * 60))).refusals).toEqual([
      { reason: 'LUNCH', params: { noBreak: 1, className: '7B', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30' } },
    ]);
  });

  it('keeps refusing for a reservation that covers a part of the window only, and for one of another weekday', async () => {
    const part = withClosures([closure('7A', 11 * 60, 12 * 60), closure('7B', 11 * 60, 12 * 60)]);
    expect((await judge(part, move(12 * 60, 13 * 60))).ok).toBe(false);
    const where = withClosures([closure('7A', 8 * 60, 18 * 60, 2), closure('7B', 8 * 60, 18 * 60, 2)]);
    // The read asks for the weekday; a fake database that ignored it would give Tuesday's closure to Monday.
    where['availabilityConstraint']!['findMany']!.mockImplementation(async (args: { where?: { dayOfWeek?: number } }) => (args.where?.dayOfWeek === 2 ? [closure('7A', 8 * 60, 18 * 60, 2), closure('7B', 8 * 60, 18 * 60, 2)] : []));
    expect((await judge(where, move(12 * 60, 13 * 60))).ok).toBe(false);
    expect(where['availabilityConstraint']!['findMany']).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ resourceType: 'STUDENT_GROUP', type: 'UNAVAILABLE', date: null, dayOfWeek: 1 }) }));
  });
});
