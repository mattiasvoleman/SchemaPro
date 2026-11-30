import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { CURRENT } from '../year-rollover/projected-rosters';
import { judgeLessons, type JudgeItem } from './lesson-judge';
import type { DayLesson } from './master-lessons.service';

/*
 * WHAT THE JUDGE'S ASK OF THE CLASS'S BREAK SAYS, AND NO TEST HELD (g557, the mutants that lived): the meals it reads (only those the school placed), the locks it reads again at every
 * write of a transaction, the rule and the pupils it keeps for a transaction (and not for longer than 30 seconds), a half and a second class that a lesson reaches, a lesson that is
 * given where it already stands, the lessons a block card moves away, and the lessons that land beside it.
 *
 * The world is the PR's: 7A and 7B each lock 11:00-12:00 in a lunch window of 11:00-12:30 and 30 minutes, so 12:00-12:30 is each class's one break; N is a nivågrupp of a pupil of each.
 */

const YEAR = '00000000-0000-4000-8000-000000000001';
const SCHOOL = '00000000-0000-4000-8000-0000000000aa';
const WORLD = { academicYearId: YEAR, schoolId: SCHOOL, basis: CURRENT, gradeNumbering: 'NIOARIG' as const };
const nothing = { findConflicts: async () => [] };
const time = (hours: number, minutes = 0): Date => new Date(Date.UTC(1970, 0, 1, hours, minutes));
const group = (id: string, kind: 'CLASS' | 'TEACHING_GROUP', halfOfId: string | null = null) => ({ id, name: id, halfOfId, replacesSubjectId: null, academicYearId: YEAR, kind });

type Meal = { studentGroupId: string; dayOfWeek: number; startTime: Date; endTime: Date; startDate: null; endDate: null; isGenerated?: boolean };
function world(over: { kept?: unknown[]; meals?: Meal[]; groups?: ReturnType<typeof group>[]; members?: Array<{ studentId: string; studentGroupId: string }>; setting?: unknown } = {}) {
  const tx = createTxMock();
  const setting = { lunchEnabled: true, lunchStartTime: time(11), lunchEndTime: time(12, 30), lunchMinutes: 30 };
  tx['lunchSetting']!['findUnique']!.mockResolvedValue(over.setting === undefined ? setting : over.setting);
  const groups = over.groups ?? [group('7A', 'CLASS'), group('7B', 'CLASS'), group('N', 'TEACHING_GROUP')];
  tx['studentGroup']!['findMany']!.mockImplementation(async (args: { where?: { kind?: string; id?: { in: string[] }; halfOfId?: { in: string[] } } }) => {
    if (args.where?.kind === 'CLASS') return groups.filter((row) => row.kind === 'CLASS' && row.halfOfId === null).map(({ id, name }) => ({ id, name }));
    if (args.where?.halfOfId) return groups.filter((row) => row.halfOfId !== null && args.where!.halfOfId!.in.includes(row.halfOfId));
    if (args.where?.id) return groups.filter((row) => args.where!.id!.in.includes(row.id));
    return groups;
  });
  tx['user']!['findMany']!.mockResolvedValue([
    { id: 'p1', studentGroupId: '7A' },
    { id: 'p2', studentGroupId: '7B' },
  ]);
  tx['studentGroupMember']!['findMany']!.mockResolvedValue(over.members ?? [{ studentId: 'p1', studentGroupId: 'N' }, { studentId: 'p2', studentGroupId: 'N' }]);
  const kept = over.kept ?? [
    { id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(12), extraGroups: [] },
    { id: 'l-7b', studentGroupId: '7B', startTime: time(11), endTime: time(12), extraGroups: [] },
  ];
  tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where?: { dayOfWeek?: number } }) => (args.where?.dayOfWeek === 1 ? [...kept] : []));
  // A fake database that honours the one filter the read depends on: a meal a generation laid is not one the school placed.
  const meals = over.meals ?? [];
  tx['lunchSitting']!['findMany']!.mockImplementation(async (args: { where?: { isGenerated?: boolean } }) => meals.filter((row) => args.where?.isGenerated === undefined || (row.isGenerated ?? false) === args.where.isGenerated));
  return { tx, kept: kept as unknown[] };
}

const move = (start: number, end: number, extra: Partial<JudgeItem> = {}): JudgeItem => ({
  lesson: { id: 'moving', studentGroupId: 'N', subjectId: 's' },
  candidate: { dayOfWeek: 1, startMinutes: start, endMinutes: end, teacherId: null, roomId: null },
  ...extra,
});
const judge = async (tx: ReturnType<typeof createTxMock>, item: JudgeItem) => (await judgeLessons(tx as unknown as PrismaClient, nothing, WORLD, [item]))[0]!;

describe('the judge and the class that has no break: what the first spec left unheld', () => {
  it('reads only the meals the school placed: a meal a generation laid is loose, and a lesson on it takes no meal from the class', async () => {
    const laid: Meal = { studentGroupId: '7A', dayOfWeek: 1, startTime: time(12), endTime: time(12, 30), startDate: null, endDate: null, isGenerated: true };
    const { tx } = world({ meals: [laid] });
    // N at 12:15-12:45 leaves 7A and 7B no start for a break (12:00-12:30 is the only one) only through the locks, which it does: a refusal about the break, never about 7A's laid meal.
    expect((await judge(tx, move(12 * 60 + 15, 13 * 60))).refusals.map((refusal) => (refusal.params as { noBreak?: number; onMeal?: number }).onMeal)).not.toContain(1);
    const placed = world({ meals: [{ ...laid, isGenerated: false }], kept: [{ id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(12), extraGroups: [] }] });
    expect((await judge(placed.tx, move(12 * 60 + 15, 13 * 60))).refusals).toEqual([{ reason: 'LUNCH', params: { onMeal: 1, className: '7A', day: 1 } }]);
    // The same world with the meal laid by a generation and the lesson on it: nothing is asked of the meal.
    const loose = world({ meals: [laid], kept: [{ id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(12), extraGroups: [] }] });
    expect((await judge(loose.tx, move(12 * 60 + 15, 13 * 60))).refusals.some((refusal) => (refusal.params as { onMeal?: number }).onMeal === 1)).toBe(false);
  });

  it('reads the weekday\'s locks again at every write of a transaction: the second landing meets the first', async () => {
    const { tx, kept } = world({ kept: [{ id: 'o', studentGroupId: '7A', startTime: time(11), endTime: time(11, 30), extraGroups: [] }] });
    // 7A has a lock 11:00-11:30. A lesson of N at 11:30-12:00 leaves the start 12:00.
    const first = { ...move(11 * 60 + 30, 12 * 60), lesson: { id: 'n1', studentGroupId: 'N', subjectId: 's' } };
    expect((await judge(tx, first)).ok).toBe(true);
    // It is written (a lock now), and the next of the same transaction lands 12:00-12:30: together they leave 7A no start. The judge must see the first.
    kept.push({ id: 'n1', studentGroupId: 'N', startTime: time(11, 30), endTime: time(12), extraGroups: [] });
    const second = { ...move(12 * 60, 12 * 60 + 30), lesson: { id: 'n2', studentGroupId: 'N', subjectId: 's' } };
    expect((await judge(tx, second)).refusals.map((refusal) => refusal.reason)).toEqual(['LUNCH']);
  });

  it('keeps the school\'s rule and its pupils for a transaction, and not for longer than 30 seconds', async () => {
    const now = jest.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000_000);
      const { tx } = world();
      expect((await judge(tx, move(12 * 60, 13 * 60))).ok).toBe(false);
      // The school turns the lunch off. Inside the half minute the transaction still holds the rule it read...
      tx['lunchSetting']!['findUnique']!.mockResolvedValue({ lunchEnabled: false, lunchStartTime: time(11), lunchEndTime: time(12, 30), lunchMinutes: 30 });
      now.mockReturnValue(1_000_000 + 29_000);
      expect((await judge(tx, move(12 * 60, 13 * 60))).ok).toBe(false);
      // ...and past it reads the setting again.
      now.mockReturnValue(1_000_000 + 31_000);
      expect((await judge(tx, move(12 * 60, 13 * 60))).ok).toBe(true);
    } finally {
      now.mockRestore();
    }
  });

  it('lets a half reach its class: a lesson of 7A:1 takes the class\'s break though nobody is placed in the half', async () => {
    const groups = [group('7A', 'CLASS'), group('7B', 'CLASS'), group('7A:1', 'TEACHING_GROUP', '7A')];
    const { tx } = world({ groups, members: [], kept: [{ id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(12), extraGroups: [] }] });
    const item: JudgeItem = { ...move(12 * 60, 13 * 60), lesson: { id: 'moving', studentGroupId: '7A:1', subjectId: 's' } };
    expect((await judge(tx, item)).refusals.map((refusal) => (refusal.params as { className?: string }).className)).toEqual(['7A']);
  });

  it('reaches the second class of a lesson of two classes', async () => {
    // 7B's lesson locks 11:00-12:00; the moving lesson is of a group nobody sits in, with 7B as its second class, and takes 12:00-12:30.
    const groups = [group('7A', 'CLASS'), group('7B', 'CLASS'), group('X', 'TEACHING_GROUP')];
    const { tx } = world({ groups, members: [], kept: [{ id: 'l-7b', studentGroupId: '7B', startTime: time(11), endTime: time(12), extraGroups: [] }] });
    const item: JudgeItem = { lesson: { id: 'moving', studentGroupId: 'X', subjectId: 's' }, candidate: { dayOfWeek: 1, startMinutes: 12 * 60, endMinutes: 12 * 60 + 30, teacherId: null, roomId: null, extraGroupIds: ['7B'] } };
    expect((await judge(tx, item)).refusals.map((refusal) => (refusal.params as { className?: string }).className)).toEqual(['7B']);
    expect((await judge(tx, { ...item, candidate: { ...item.candidate, extraGroupIds: [] } })).ok).toBe(true);
  });

  it('asks nothing of a lesson that stands where it stands, whatever it is let off: the exemption is saved on nothing', async () => {
    const standing = { dayOfWeek: 1, startMinutes: 12 * 60, endMinutes: 13 * 60, teacherId: null, roomId: null };
    const verdict = await judge(world().tx, move(12 * 60, 13 * 60, { stands: standing, exempt: ['LUNCH'] }));
    expect(verdict.ok).toBe(true);
    expect(verdict.exempted).toEqual([]);
  });

  it('takes the lessons a block card moves away out of the world (excludeIds)', async () => {
    // The two locks are the block's own lessons, moving with the card: nothing stays at 11:00-12:00 to take the break from the lesson that lands at 12:00.
    const item = move(12 * 60, 13 * 60, { excludeIds: ['l-7a', 'l-7b'] });
    expect((await judge(world().tx, item)).ok).toBe(true);
    expect((await judge(world().tx, move(12 * 60, 13 * 60))).ok).toBe(false);
  });

  it('asks the lessons that land beside it with it (alongside): a set no landing breaks alone', async () => {
    const kept = [{ id: 'o', studentGroupId: '7A', startTime: time(11), endTime: time(11, 30), extraGroups: [] }];
    const { tx } = world({ kept });
    // N lands 11:30-12:00 (a start is left, 12:00) and a block fellow of 7A lands 12:00-12:30 on the same weekday: together no start is left.
    const fellow: DayLesson = { id: 'fellow', teacherId: null, coTeacherId: null, roomId: null, studentGroupId: '7A', subjectId: 's', startTime: time(12), endTime: time(12, 30), recurrence: 'ALL_WEEKS', startDate: null, endDate: null, subject: { name: 'x' }, extraGroups: [], participants: [] };
    expect((await judge(tx, move(11 * 60 + 30, 12 * 60))).ok).toBe(true);
    expect((await judge(tx, move(11 * 60 + 30, 12 * 60, { alongside: [fellow] }))).refusals.map((refusal) => refusal.reason)).toEqual(['LUNCH']);
  });
});
