import { createTxMock } from '../../test/utils/prisma-mock';
import type { PrismaClient } from '@prisma/client';
import { DEFAULT_GATE_POLICY, GATE_POLICY_KEYS, gateVerdict, settleGates, type GatePolicy } from './publication-gates';
import { sharedOverFinding, type GateLesson } from './publication-gates.reader';

/**
 * PUB_SHARED_OVER: a class with more lessons of a subject in some week than its post gives, through a lesson it is read with another class for (samläsning).
 * Information: the policy can neither warn of it nor stop on it.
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

const own = (id: string, overrides: Partial<GateLesson> = {}) => lesson(id, { studentGroupId: '7b', groupName: '7B', ...overrides });
const post = (overrides: Record<string, unknown> = {}) => ({
  studentGroupId: '7b',
  subjectId: 'ma',
  lessonsPerWeek: 2,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  studentGroup: { name: '7B' },
  ...overrides,
});

const tx = createTxMock();
const finding = async (lessons: GateLesson[], posts: unknown[] = [post()]) => {
  tx.teachingRequirement.findMany.mockReset().mockResolvedValue(posts as never);
  return sharedOverFinding(tx as unknown as PrismaClient, YEAR, lessons);
};
/** 7A's lesson that 7B is read with. */
const shared = (overrides: Partial<GateLesson> = {}) => lesson('shared', { extraGroupIds: ['7b'], ...overrides });

describe('sharedOverFinding', () => {
  it('names the class, the subject, the most one week holds and the shared lesson, and links the class', async () => {
    const found = await finding([shared(), own('a', { dayOfWeek: 2 }), own('b', { dayOfWeek: 3 })]);

    expect(found).toEqual({
      code: 'PUB_SHARED_OVER',
      count: 1,
      entries: [{ label: 'Matematik · 7B: 3 lektioner i veckan, posten ger 2 (samläst med 7A mån 08:00–09:00)', groupId: '7b' }],
    });
    expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { academicYearId: YEAR.id, studentGroupId: { in: ['7b'] } } }));
  });

  it('names a shared lesson cut into halves of the year once: the halves stand on the same class, day and time', async () => {
    const found = await finding([
      shared({ id: 'autumn', endDate: '2026-12-18' }),
      shared({ id: 'spring', startDate: '2027-01-11' }),
      own('a', { dayOfWeek: 2 }),
      own('b', { dayOfWeek: 3 }),
    ]);

    expect(found.entries!.map((entry) => entry.label)).toEqual(['Matematik · 7B: 3 lektioner i veckan, posten ger 2 (samläst med 7A mån 08:00–09:00)']);
  });

  it.each([
    ['the class’s own and the shared lesson make what the post gives', [shared(), own('a', { dayOfWeek: 2 })]],
    ['the odd and the even week each hold what the post gives', [shared({ recurrence: 'ODD_WEEKS' }), own('a', { dayOfWeek: 2, recurrence: 'EVEN_WEEKS' }), own('b', { dayOfWeek: 3 })]],
    ['the halves of the year each hold what the post gives', [shared({ endDate: '2026-12-18' }), own('a', { dayOfWeek: 2, startDate: '2027-01-11' }), own('b', { dayOfWeek: 3 })]],
    ['the shared lesson is on the tray', [shared({ isParked: true }), own('a', { dayOfWeek: 2 }), own('b', { dayOfWeek: 3 })]],
    ['the post has too many with its own lessons alone, none of them in a week of the shared one', [shared({ recurrence: 'ODD_WEEKS' }), ...[2, 3, 4].map((dayOfWeek) => own(`e${dayOfWeek}`, { dayOfWeek, recurrence: 'EVEN_WEEKS' }))]],
    ['the shared lesson is of another subject', [shared({ subjectId: 'en' }), own('a', { dayOfWeek: 2 }), own('b', { dayOfWeek: 3 }), own('c', { dayOfWeek: 4 })]],
  ])('says nothing where %s', async (_, lessons) => {
    await expect(finding(lessons as GateLesson[])).resolves.toMatchObject({ count: 0 });
  });

  it('asks nothing of the database where no lesson has an extra class', async () => {
    await expect(finding([own('a'), own('b', { dayOfWeek: 2 }), own('c', { dayOfWeek: 3 })])).resolves.toMatchObject({ count: 0 });
    expect(tx.teachingRequirement.findMany).not.toHaveBeenCalled();
  });

  it('is information under any policy: nothing to acknowledge and nothing refused', async () => {
    const found = await finding([shared(), own('a', { dayOfWeek: 2 }), own('b', { dayOfWeek: 3 })]);
    const strict = Object.fromEntries(GATE_POLICY_KEYS.map((key) => [key, 'REFUSE'])) as unknown as GatePolicy;
    for (const policy of [DEFAULT_GATE_POLICY, strict]) {
      const items = settleGates([found], policy);
      expect(items).toMatchObject([{ code: 'PUB_SHARED_OVER', severity: 'INFO', count: 1 }]);
      expect(gateVerdict(items)).toEqual({ refused: false, needsAcknowledgement: false });
    }
  });
});
