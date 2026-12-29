import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { DEFAULT_GATE_POLICY, gatesFor, settleGates } from './publication-gates';
import { weekRulesFindings, type GateLesson } from './publication-gates.reader';

/**
 * PUB_DISTRIBUTION and PUB_TEACHER_DAY (L2d): the posts and the teachers whose week breaks a rule, among the lessons the range writes.
 */
const RANGE = { from: '2026-08-17', to: '2027-06-11' };

const lesson = (id: string, over: Partial<GateLesson> = {}): GateLesson => ({
  id,
  subjectId: 'ma',
  studentGroupId: '7a',
  teacherId: 'anna',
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
  ...over,
});

const EMPTY = {
  studentGroupId: null,
  subjectId: null,
  ownDistribution: null,
  maxLessonsPerDay: null,
  minDaysBetween: null,
  subjectMaxLessonsPerDay: null,
  subjectMinDaysBetween: null,
  teacherId: null,
  teacherName: null,
  maxTeachingMinutesPerDay: null,
  maxTeachingDaysPerWeek: null,
  maxConsecutiveTeachingMinutes: null,
  consecutiveBreakMinutes: null,
};
const post = (over: Record<string, unknown> = {}) => ({ ...EMPTY, kind: 'D', studentGroupId: '7a', groupName: '7A', subjectId: 'ma', ownDistribution: false, ...over });
const teacher = (over: Record<string, unknown> = {}) => ({ ...EMPTY, kind: 'T', teacherId: 'anna', teacherName: 'Anna Ek', ...over });

let tx: TxMock;
const ask = async (rules: unknown[], lessons: GateLesson[], range = RANGE) => {
  // Two statements: the posts' rules, and the teachers'. Each is answered its own rows.
  tx.$queryRaw.mockImplementation(((strings: TemplateStringsArray) =>
    Promise.resolve((rules as Array<{ kind: 'D' | 'T' }>).filter((row) => row.kind === (strings.join('').includes('"TeachingRequirements"') ? 'D' : 'T')))) as never);
  return weekRulesFindings(tx as unknown as PrismaClient, 'y26', lessons, range);
};
const labels = async (...given: Parameters<typeof ask>) => (await ask(...given)).map((finding) => [finding.code, (finding.entries ?? []).map((entry) => entry.label)]);

beforeEach(() => {
  tx = createTxMock();
});

describe('weekRulesFindings, PUB_DISTRIBUTION', () => {
  it('names a post with more lessons on a day than its subject’s rule allows, and one with days too close by its own rule', async () => {
    await expect(
      labels(
        [post({ subjectMaxLessonsPerDay: 1 }), post({ subjectId: 'en', ownDistribution: true, minDaysBetween: 2, subjectMaxLessonsPerDay: 1 })],
        [
          lesson('a'),
          lesson('b', { startTime: '10:00', endTime: '11:00' }),
          lesson('c', { subjectId: 'en', subjectName: 'Engelska', dayOfWeek: 2 }),
          lesson('d', { subjectId: 'en', subjectName: 'Engelska', dayOfWeek: 3 }),
          // Two the same day: the post's own rule says nothing of a day's number, and the subject's is not the post's.
          lesson('e', { subjectId: 'en', subjectName: 'Engelska', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' }),
        ],
      ),
    ).resolves.toEqual([
      ['PUB_DISTRIBUTION', ['Engelska · 7A: tis och ons, dagar i följd', 'Matematik · 7A, mån: 2 lektioner (högst 1)']],
      ['PUB_TEACHER_DAY', []],
    ]);
  });

  it('counts a week cut by the range as the publication writes it: the days outside the range are no lessons of it', async () => {
    // Tuesday to the Monday after: no week of the publication holds both the Monday and the Tuesday lesson.
    const [distribution] = await ask(
      [post({ ownDistribution: true, minDaysBetween: 2 })],
      [lesson('a', { dayOfWeek: 1 }), lesson('b', { dayOfWeek: 2 })],
      { from: '2026-08-18', to: '2026-08-24' },
    );
    expect(distribution).toMatchObject({ count: 0 });
  });

  it('holds the subject’s days apart for a post with no rule of its own', async () => {
    const [distribution] = await ask([post({ subjectMinDaysBetween: 2 })], [lesson('a', { dayOfWeek: 2 }), lesson('b', { dayOfWeek: 3 })]);
    expect(distribution).toMatchObject({ count: 1 });
  });

  it('links each entry to the group’s week', async () => {
    const [distribution] = await ask([post({ subjectMaxLessonsPerDay: 1 })], [lesson('a'), lesson('b', { startTime: '10:00', endTime: '11:00' })]);
    expect(distribution).toMatchObject({ count: 1, entries: [{ groupId: '7a' }] });
  });

  it.each([
    ['lessons of two halves of the year share no week', [lesson('a', { endDate: '2026-12-18' }), lesson('b', { startDate: '2027-01-11' })], RANGE, 0],
    ['an odd and an even week share none', [lesson('a', { recurrence: 'ODD_WEEKS' }), lesson('b', { recurrence: 'EVEN_WEEKS' })], RANGE, 0],
    ['a lesson on the tray is in no week', [lesson('a'), lesson('b', { isParked: true })], RANGE, 0],
    ['the weeks two lessons share lie before the range', [lesson('a'), lesson('b', { endDate: '2026-12-18' })], { from: '2027-01-11', to: '2027-06-11' }, 0],
    ['they share a week of the range', [lesson('a'), lesson('b', { endDate: '2026-12-18' })], { from: '2026-12-14', to: '2027-06-11' }, 1],
    ['the other class’s lesson is another post’s', [lesson('a'), lesson('b', { studentGroupId: '7b', groupName: '7B' })], RANGE, 0],
  ] as const)('counts week by week over the range: %s', async (_, lessons, range, count) => {
    const [distribution] = await ask([post({ subjectMaxLessonsPerDay: 1 })], [...lessons], range);
    expect(distribution!.count).toBe(count);
  });

  it('counts a lesson in the post of every class that sits it, and names the post’s own class (samläsning)', async () => {
    // 7B's own Monday lesson beside 7A's, which 7B is read with: two Monday lessons for 7B's post, one for 7A's.
    const shared = lesson('a', { extraGroupIds: ['7b'] });
    const [distribution] = await ask(
      [post({ subjectMaxLessonsPerDay: 1 }), post({ studentGroupId: '7b', groupName: '7B', subjectMaxLessonsPerDay: 1 })],
      [shared, lesson('b', { studentGroupId: '7b', groupName: '7B', startTime: '10:00', endTime: '11:00' })],
    );
    expect(distribution).toMatchObject({ count: 1, entries: [{ label: 'Matematik · 7B, mån: 2 lektioner (högst 1)', groupId: '7b' }] });
  });
});

describe('weekRulesFindings, PUB_TEACHER_DAY', () => {
  const long = [lesson('a', { endTime: '10:00' }), lesson('b', { teacherId: 'bo', coTeacherId: 'anna', startTime: '10:00', endTime: '11:00' })];

  it('names the teacher and the day of a day over the cap, as lead and as medlärare, with no figure', async () => {
    const [, days] = await ask([teacher({ maxTeachingMinutesPerDay: 150 })], long);
    expect(days).toEqual({
      code: 'PUB_TEACHER_DAY',
      count: 1,
      entries: [{ label: 'Anna Ek, mån: över arbetstidsregelns tak för undervisning per dag', teacherId: 'anna' }],
    });
  });

  it('says of the post’s two limits that the entry is read from the post, and never the figure', async () => {
    const [, days] = await ask(
      [teacher({ maxTeachingDaysPerWeek: 1, maxConsecutiveTeachingMinutes: 120, consecutiveBreakMinutes: 30 })],
      [...long, lesson('c', { dayOfWeek: 2 })],
    );
    expect(days!.entries).toEqual([
      { label: 'Anna Ek, mån: längre undervisning i följd än tjänsten tillåter', teacherId: 'anna', post: true, unnamed: 'En lärare: längre undervisning i följd än tjänsten tillåter (namnet visas för den som har HR-läs)' },
      { label: 'Anna Ek: fler undervisningsdagar i veckan än tjänsten tillåter', teacherId: 'anna', post: true, unnamed: 'En lärare: fler undervisningsdagar i veckan än tjänsten tillåter (namnet visas för den som har HR-läs)' },
    ]);
    expect(JSON.stringify(days)).not.toMatch(/120|30|\b1\b/);
  });

  it('is information, asked of nobody’s policy', async () => {
    const findings = await ask([teacher({ maxTeachingMinutesPerDay: 150 }), post({ subjectMaxLessonsPerDay: 1 })], [...long, lesson('c', { startTime: '13:00', endTime: '14:00' })]);
    expect(settleGates(findings, { ...DEFAULT_GATE_POLICY, gateLunchBreak: 'REFUSE' }).map((item) => [item.code, item.severity])).toEqual([
      ['PUB_DISTRIBUTION', 'INFO'],
      ['PUB_TEACHER_DAY', 'INFO'],
    ]);
  });

  it('names a teacher for a limit of their post only to a reader with HR-läs, and puts those lines last for the others', async () => {
    const findings = await ask(
      [teacher({ maxTeachingDaysPerWeek: 1 }), teacher({ teacherId: 'bo', teacherName: 'Bo Ås', maxTeachingMinutesPerDay: 30 })],
      [...long, lesson('c', { dayOfWeek: 2 })],
    );
    const items = settleGates(findings, DEFAULT_GATE_POLICY);
    const shown = (showsHr: boolean) => gatesFor(items, showsHr).find((gate) => gate.code === 'PUB_TEACHER_DAY')!;
    expect(shown(true).items).toEqual([
      { label: 'Anna Ek: fler undervisningsdagar i veckan än tjänsten tillåter', teacherId: 'anna', post: true },
      { label: 'Bo Ås, mån: över arbetstidsregelns tak för undervisning per dag', teacherId: 'bo' },
    ]);
    expect(shown(false).items).toEqual([
      { label: 'Bo Ås, mån: över arbetstidsregelns tak för undervisning per dag', teacherId: 'bo' },
      { label: 'En lärare: fler undervisningsdagar i veckan än tjänsten tillåter (namnet visas för den som har HR-läs)', post: true },
    ]);
    expect(shown(false).count).toBe(2);
    expect(JSON.stringify(shown(false))).not.toMatch(/Anna|anna/);
  });

  it('asks the rules in two statements, the teachers’ of the teachers of the lessons written', async () => {
    await ask([], [...long, lesson('p', { teacherId: 'cia', isParked: true })]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    const [, ...values] = tx.$queryRaw.mock.calls[1] as unknown as [unknown, ...unknown[]];
    expect(values).toContainEqual(['anna', 'bo']);
  });

  describe('lärarens lunch and vila, from the work rule', () => {
    const at = (time: string) => new Date(`1970-01-01T${time}:00.000Z`);
    const lunchRule = { lunchMinutes: 30, lunchStartTime: at('11:00'), lunchEndTime: at('13:00') };
    const over = [lesson('a', { startTime: '11:00', endTime: '12:40' }), lesson('b', { startTime: '12:40', endTime: '13:30' })];

    it('says the day without a lunch and the night that is too short, named to every reader and read from no post', async () => {
      tx.availabilityConstraint.findMany.mockResolvedValue([]);
      const findings = await ask(
        [teacher({ ...lunchRule, minDailyRestMinutes: 960 })],
        [...over, lesson('c', { startTime: '16:00', endTime: '17:00' }), lesson('d', { dayOfWeek: 2 })],
      );
      const items = gatesFor(settleGates(findings, DEFAULT_GATE_POLICY), false).find((gate) => gate.code === 'PUB_TEACHER_DAY')!.items;
      expect(items).toEqual([
        { label: 'Anna Ek, mån: ingen lunch på 30 minuter inom arbetstidsregelns fönster', teacherId: 'anna' },
        { label: 'Anna Ek: för kort vila mellan mån och tis (960 minuter krävs)', teacherId: 'anna' },
      ]);
    });

    it('owes no lunch on a day the teacher’s reservation covers the window, and says nothing of another teacher’s', async () => {
      const reserved = (userId: string) => ({ resourceType: 'TEACHER', userId, roomId: null, studentGroupId: null, dayOfWeek: 1, startTime: at('10:00'), endTime: at('14:00') });
      tx.availabilityConstraint.findMany.mockResolvedValue([reserved('anna')]);
      expect((await ask([teacher(lunchRule)], over))[1]!.count).toBe(0);
      tx.availabilityConstraint.findMany.mockResolvedValue([reserved('bo')]);
      expect((await ask([teacher(lunchRule)], over))[1]!.count).toBe(1);
    });

    it('reads the reservations only for a school with a lunch rule, and counts the lunch week by week', async () => {
      tx.availabilityConstraint.findMany.mockResolvedValue([]);
      await ask([teacher({ minDailyRestMinutes: 660 })], over);
      expect(tx.availabilityConstraint.findMany).not.toHaveBeenCalled();
      const apart = [lesson('a', { startTime: '11:00', endTime: '12:20', recurrence: 'ODD_WEEKS' }), lesson('b', { startTime: '11:40', endTime: '13:00', recurrence: 'EVEN_WEEKS' })];
      expect((await ask([teacher(lunchRule)], apart))[1]!.count).toBe(0);
      expect(tx.availabilityConstraint.findMany).toHaveBeenCalledTimes(1);
    });
  });

  it('asks nothing of a range that writes no lesson', async () => {
    await expect(ask([teacher({ maxTeachingMinutesPerDay: 30 })], [lesson('a', { startDate: '2027-03-01' })], { from: '2026-08-17', to: '2026-12-18' })).resolves.toEqual([]);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});
