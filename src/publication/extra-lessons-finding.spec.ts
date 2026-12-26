import { createTxMock } from '../../test/utils/prisma-mock';
import type { PrismaClient } from '@prisma/client';
import { DEFAULT_GATE_POLICY, GATE_POLICY_KEYS, gateVerdict, settleGates, type GatePolicy } from './publication-gates';
import { extraLessonsFinding, type GateLesson } from './publication-gates.reader';

/**
 * PUB_EXTRA_LESSONS: a post with more lessons in some week than it gives, named
 * by the lesson that runs other weeks than the post. Warned, never stopped.
 */

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const YEAR = { id: '99999999-9999-4999-8999-999999999999', startDate: day('2026-08-17'), endDate: day('2027-06-11') };

const lesson = (id: string, overrides: Partial<GateLesson> = {}): GateLesson => ({
  id,
  subjectId: 'ma',
  studentGroupId: '7a',
  teacherId: 't1',
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1,
  startTime: '08:00',
  endTime: '09:00',
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isParked: false,
  extraGroupIds: [],
  studentIds: [],
  subjectName: 'Matematik',
  groupName: '7A',
  ...overrides,
});

const post = (overrides: Record<string, unknown> = {}) => ({
  studentGroupId: '7a',
  subjectId: 'ma',
  lessonsPerWeek: 1,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  ...overrides,
});

const finding = async (lessons: GateLesson[], posts: unknown[] = [post()]) => {
  const tx = createTxMock();
  tx.teachingRequirement.findMany.mockResolvedValue(posts as never);
  const found = await extraLessonsFinding(tx as unknown as PrismaClient, YEAR, lessons);
  expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith({
    where: { academicYearId: YEAR.id },
    select: { studentGroupId: true, subjectId: true, lessonsPerWeek: true, recurrence: true, startDate: true, endDate: true },
  });
  return found;
};

describe('extraLessonsFinding', () => {
  it('names the part lesson that stands beside a whole one, with its weeks and the most one week holds', async () => {
    const found = await finding([lesson('whole', { dayOfWeek: 3 }), lesson('part', { recurrence: 'ODD_WEEKS', startTime: '10:00', endTime: '11:00', endDate: '2027-03-12' })]);

    expect(found).toEqual({
      code: 'PUB_EXTRA_LESSONS',
      count: 1,
      entries: [{ label: 'Matematik · 7A, mån 10:00–11:00 (udda veckor, till 2027-03-12): 2 lektioner i veckan, posten ger 1', masterLessonId: 'part' }],
    });
  });

  it('says every week for a lesson of all weeks on a post of the odd ones', async () => {
    const found = await finding([lesson('a', { dayOfWeek: 2 }), lesson('b', { dayOfWeek: 4, recurrence: 'ODD_WEEKS' })], [post({ recurrence: 'ODD_WEEKS' })]);

    expect(found.entries).toEqual([{ label: 'Matematik · 7A, tis 08:00–09:00 (udda veckor): 2 lektioner i veckan, posten ger 1', masterLessonId: 'a' }]);
  });

  it('says nothing where the post holds no more than it gives: halves with a gap, an odd and an even lesson', async () => {
    await expect(finding([lesson('autumn', { endDate: '2026-12-18' }), lesson('spring', { startDate: '2027-01-11' })])).resolves.toMatchObject({ count: 0 });
    await expect(finding([lesson('odd', { recurrence: 'ODD_WEEKS' }), lesson('even', { recurrence: 'EVEN_WEEKS', dayOfWeek: 3 })])).resolves.toMatchObject({ count: 0 });
  });

  it('is not about too many lessons that all run the post’s weeks, and counts neither a parked one nor another post’s', async () => {
    await expect(finding([lesson('a'), lesson('b', { dayOfWeek: 3 })])).resolves.toMatchObject({ count: 0 });
    await expect(finding([lesson('whole'), lesson('part', { dayOfWeek: 3, endDate: '2026-12-18', isParked: true })])).resolves.toMatchObject({ count: 0 });
    await expect(finding([lesson('whole'), lesson('part', { dayOfWeek: 3, endDate: '2026-12-18', subjectId: 'en' })])).resolves.toMatchObject({ count: 0 });
  });

  it('leaves halves that follow on from each other: together they are the post’s one lesson', async () => {
    const halves = [lesson('a', { endDate: '2027-01-10' }), lesson('b', { startDate: '2027-01-11' })];

    await expect(finding(halves)).resolves.toMatchObject({ count: 0 });
    // And a part lesson beside the two is the one too many.
    await expect(finding([...halves, lesson('c', { dayOfWeek: 5, startDate: '2027-04-05' })])).resolves.toMatchObject({ count: 1, entries: [{ masterLessonId: 'c' }] });
  });

  it('names them in the order of their labels', async () => {
    const autumn = { endDate: '2026-12-18' };
    const lessons = [lesson('b', { dayOfWeek: 3, startTime: '13:00', endTime: '14:00', ...autumn }), lesson('whole'), lesson('a', { dayOfWeek: 3, startTime: '09:00', endTime: '10:00', ...autumn })];
    const labels = ((await finding(lessons)).entries ?? []).map((entry) => entry.label);

    expect(labels).toHaveLength(2);
    expect(labels).toEqual([...labels].sort((one, other) => one.localeCompare(other, 'sv')));
    expect(labels[0]).toContain('09:00');
  });

  it('names no förläggning lesson, whose odd and even rows are one lesson between them, and counts them in the week', async () => {
    const pair = [lesson('odd', { recurrence: 'ODD_WEEKS', fromPlacement: true }), lesson('even', { recurrence: 'EVEN_WEEKS', dayOfWeek: 2, fromPlacement: true })];

    await expect(finding([...pair, lesson('autumn', { dayOfWeek: 3, endDate: '2026-12-18' })])).resolves.toMatchObject({
      count: 1,
      entries: [{ masterLessonId: 'autumn', label: expect.stringContaining('2 lektioner i veckan') }],
    });
  });

  it('warns whatever the school has set, and never refuses', () => {
    const found = { code: 'PUB_EXTRA_LESSONS' as const, count: 1, entries: [{ label: 'x' }] };
    const refusing = Object.fromEntries(GATE_POLICY_KEYS.map((key) => [key, 'REFUSE'])) as unknown as GatePolicy;

    for (const policy of [DEFAULT_GATE_POLICY, refusing]) {
      const items = settleGates([found], policy);
      expect(items).toMatchObject([{ code: 'PUB_EXTRA_LESSONS', severity: 'WARN' }]);
      expect(gateVerdict(items)).toEqual({ refused: false, needsAcknowledgement: true });
    }
  });
});
