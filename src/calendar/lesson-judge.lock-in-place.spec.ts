import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { CURRENT } from '../year-rollover/projected-rosters';
import { judgeLessons, type JudgeItem } from './lesson-judge';

/*
 * A LOCK ON A LESSON GENERERA LAID IS A LANDING TOO (g557). A lesson Generera laid and nobody has taken over is the engine's to move, and takes nothing from a class's break
 * (swaps/lunch-break.ts: not a lock). A PATCH of nothing but its lock moves nothing, so the judge was never asked, and the lesson became a locked lesson where it stands: the one
 * the next Generera is refused for (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK) when the school had moved a locked lesson into the gap the generated one's meal had been laid in.
 * Here the class's break is asked of such a lock (`locks`), and nothing else is (`lockOnly`: a lesson that is double-booked may be locked all the same, g461 L-5).
 */

const YEAR = '00000000-0000-4000-8000-000000000001';
const SCHOOL = '00000000-0000-4000-8000-0000000000aa';
const WORLD = { academicYearId: YEAR, schoolId: SCHOOL, basis: CURRENT, gradeNumbering: 'NIOARIG' as const };
const time = (hours: number, minutes = 0): Date => new Date(Date.UTC(1970, 0, 1, hours, minutes));
const group = (id: string) => ({ id, name: id, halfOfId: null, replacesSubjectId: null, academicYearId: YEAR, kind: 'CLASS' as const });

/** 7A: a lock 11:00-11:30 and the hand-moved lesson 12:00-12:30 in a lunch window of 11:00-12:30, 30 minutes. G (11:30-12:00) is Generera's own and is no lock. */
function world() {
  const tx = createTxMock();
  tx['lunchSetting']!['findUnique']!.mockResolvedValue({ lunchEnabled: true, lunchStartTime: time(11), lunchEndTime: time(12, 30), lunchMinutes: 30 });
  tx['studentGroup']!['findMany']!.mockImplementation(async (args: { where?: { kind?: string } }) => (args.where?.kind === 'CLASS' ? [{ id: '7A', name: '7A' }] : [group('7A')]));
  tx['user']!['findMany']!.mockResolvedValue([{ id: 'p1', studentGroupId: '7A' }]);
  tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
  const kept = [
    { id: 'a', studentGroupId: '7A', startTime: time(11), endTime: time(11, 30), extraGroups: [] },
    { id: 'x', studentGroupId: '7A', startTime: time(12), endTime: time(12, 30), extraGroups: [] },
  ];
  tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where?: { dayOfWeek?: number } }) => (args.where?.dayOfWeek === 1 ? kept : []));
  tx['lunchSitting']!['findMany']!.mockResolvedValue([]);
  return tx;
}

const where = { dayOfWeek: 1, startMinutes: 11 * 60 + 30, endMinutes: 12 * 60, teacherId: null, roomId: null };
const generated = (extra: Partial<JudgeItem> = {}): JudgeItem => ({ lesson: { id: 'g', studentGroupId: '7A', subjectId: 's' }, candidate: where, stands: where, ...extra });
const asks = { findConflicts: jest.fn(async () => []) };
const judge = async (tx: ReturnType<typeof createTxMock>, item: JudgeItem) => (await judgeLessons(tx as unknown as PrismaClient, asks, WORLD, [item]))[0]!;

describe('a lock on a lesson Generera laid: the class\'s break is asked', () => {
  beforeEach(() => asks.findConflicts.mockClear());

  it('refuses the lock that takes the class\'s last break, as LUNCH naming the class, and asks the clash rule nothing', async () => {
    const verdict = await judge(world(), generated({ locks: true, lockOnly: true }));
    expect(verdict.ok).toBe(false);
    expect(verdict.refusals).toEqual([{ reason: 'LUNCH', params: { noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30' } }]);
    expect(asks.findConflicts).not.toHaveBeenCalled();
  });

  it('lets a lesson that stands be what it was when the edit is not a lock (the unlocked lesson is the engine\'s to move)', async () => {
    expect((await judge(world(), generated())).ok).toBe(true);
  });

  it('lets the lock through when the lesson is not what takes the break (it leaves the class a start), and when Lägg ändå is answered for the lunch', async () => {
    const early: JudgeItem = { ...generated({ locks: true, lockOnly: true }), candidate: { ...where, startMinutes: 8 * 60, endMinutes: 9 * 60 }, stands: { ...where, startMinutes: 8 * 60, endMinutes: 9 * 60 } };
    expect((await judge(world(), early)).ok).toBe(true);
    const exempt = await judge(world(), generated({ locks: true, exempt: ['LUNCH'] }));
    expect(exempt.ok).toBe(true);
    expect(exempt.exempted).toEqual(['LUNCH']);
  });

  it('does not blame a lock for a class that had no break already (låt stå)', async () => {
    const tx = world();
    tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where?: { dayOfWeek?: number } }) =>
      args.where?.dayOfWeek === 1
        ? [
            { id: 'a', studentGroupId: '7A', startTime: time(11), endTime: time(12), extraGroups: [] },
            { id: 'x', studentGroupId: '7A', startTime: time(12), endTime: time(12, 30), extraGroups: [] },
          ]
        : [],
    );
    expect((await judge(tx, generated({ locks: true, lockOnly: true }))).ok).toBe(true);
  });

  it('asks nothing of the break for a lesson that is loose (a lesson Generera lays again once the edit is written: moved and unlocked in one edit), and refuses the same landing when it is not (g568)', async () => {
    const standing = { ...where, startMinutes: 8 * 60, endMinutes: 9 * 60 };
    const moved: JudgeItem = { lesson: { id: 'g', studentGroupId: '7A', subjectId: 's' }, candidate: where, stands: standing };
    const lock = await judge(world(), moved);
    expect(lock.ok).toBe(false);
    expect(lock.refusals.map((refusal) => refusal.reason)).toEqual(['LUNCH']);
    expect((await judge(world(), { ...moved, loose: true })).ok).toBe(true);
  });
});
