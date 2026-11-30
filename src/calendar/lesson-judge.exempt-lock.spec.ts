import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { CURRENT } from '../year-rollover/projected-rosters';
import { judgeLessons, type JudgeItem } from './lesson-judge';

/*
 * A lock that stands over the class's meal on purpose (Undantag med flit): `exemptFrom` on the lesson is read with the locks, and the engine leaves it out when it asks whether a meal
 * the school placed lies on a lock (class-lunch.exempt.spec.ts). 7A has a placed meal 12:00-12:30 and an exempt lock 12:00-13:00 on it.
 */

const YEAR = '00000000-0000-4000-8000-000000000001';
const SCHOOL = '00000000-0000-4000-8000-0000000000aa';
const WORLD = { academicYearId: YEAR, schoolId: SCHOOL, basis: CURRENT, gradeNumbering: 'NIOARIG' as const };
const time = (hours: number, minutes = 0): Date => new Date(Date.UTC(1970, 0, 1, hours, minutes));
const nothing = { findConflicts: async () => [] };

function world(exemptFrom: string[]) {
  const tx = createTxMock();
  tx['lunchSetting']!['findUnique']!.mockResolvedValue({ lunchEnabled: true, lunchStartTime: time(11), lunchEndTime: time(12, 30), lunchMinutes: 30 });
  tx['studentGroup']!['findMany']!.mockImplementation(async (args: { where?: { kind?: string } }) =>
    args.where?.kind === 'CLASS' ? [{ id: '7A', name: '7A' }] : [{ id: '7A', name: '7A', halfOfId: null, replacesSubjectId: null, academicYearId: YEAR, kind: 'CLASS' }, { id: 'N', name: 'N', halfOfId: null, replacesSubjectId: null, academicYearId: YEAR, kind: 'TEACHING_GROUP' }],
  );
  tx['user']!['findMany']!.mockResolvedValue([{ id: 'p1', studentGroupId: '7A' }]);
  tx['studentGroupMember']!['findMany']!.mockResolvedValue([{ studentId: 'p1', studentGroupId: 'N' }]);
  const kept = [{ id: 'a', studentGroupId: '7A', startTime: time(12), endTime: time(13), exemptFrom, extraGroups: [] }];
  tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where?: { dayOfWeek?: number } }) => (args.where?.dayOfWeek === 1 ? kept : []));
  tx['lunchSitting']!['findMany']!.mockResolvedValue([{ studentGroupId: '7A', dayOfWeek: 1, startTime: time(12), endTime: time(12, 30), startDate: null, endDate: null, isGenerated: false }]);
  return tx;
}
const move = (start: number, end: number): JudgeItem => ({ lesson: { id: 'moving', studentGroupId: 'N', subjectId: 's' }, candidate: { dayOfWeek: 1, startMinutes: start, endMinutes: end, teacherId: null, roomId: null } });
const judge = async (tx: ReturnType<typeof createTxMock>, item: JudgeItem) => (await judgeLessons(tx as unknown as PrismaClient, nothing, WORLD, [item]))[0]!;

describe('the judge and a lock that stands over the meal on purpose', () => {
  it('reads the exemption with the lock, and refuses a lesson that lands on the placed meal all the same', async () => {
    const tx = world(['LUNCH']);
    const verdict = await judge(tx, move(12 * 60, 12 * 60 + 30));
    expect(verdict.refusals).toEqual([{ reason: 'LUNCH', params: { onMeal: 1, className: '7A', day: 1 } }]);
    expect(tx['masterLesson']!['findMany']).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ exemptFrom: true }) }));
  });

  it('does not blame a lesson that lands elsewhere for the meal the exempt lock lies on', async () => {
    expect((await judge(world(['LUNCH']), move(8 * 60, 9 * 60))).ok).toBe(true);
    // The ordinary lock on the same meal is the engine's refusal already (låt stå): a landing elsewhere is not blamed for it either.
    expect((await judge(world([]), move(8 * 60, 9 * 60))).ok).toBe(true);
  });
});
