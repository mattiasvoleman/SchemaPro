import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { CURRENT } from '../year-rollover/projected-rosters';
import { ConflictReads } from './conflict-reads';
import { forgetWrittenLessons } from './lunch-break-reads';
import { judgeLessons, lunchLackingOnBoard, lunchParamsOf, lunchTakenBy, lunchWarningsOf, LUNCH_BREAK_TAKEN, oneAClassDay, type JudgeItem, type LunchLacking, type LunchWarning } from './lesson-judge';

/*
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
    { id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(12), extraGroups: [], isLocked: true, isGenerated: true, fromPlacement: false, _count: { participants: 0 } },
    { id: 'l-7b', studentGroupId: '7B', startTime: time(11), endTime: time(12), extraGroups: [], isLocked: true, isGenerated: true, fromPlacement: false, _count: { participants: 0 } },
  ];
  // The locked lessons are Monday's: the query asks for a weekday, and a fake database that ignored it would give Tuesday Monday's.
  const monday = (kept as object[]).map((row) => ({ dayOfWeek: 1, ...row }));
  tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where?: { dayOfWeek?: number | { in: number[] } } }) => {
    const asked = args.where?.dayOfWeek;
    return (typeof asked === 'number' ? asked === 1 : asked?.in.includes(1) === true) ? monday : [];
  });
  tx['lunchSitting']!['findMany']!.mockResolvedValue(over.meals ?? []);
  return tx;
}

const move = (start: number, end: number, extra: Partial<JudgeItem> = {}): JudgeItem => ({
  lesson: { id: 'moving', studentGroupId: 'N', subjectId: 's' },
  candidate: { dayOfWeek: 1, startMinutes: start, endMinutes: end, teacherId: null, roomId: null },
  ...extra,
});
const judge = async (tx: ReturnType<typeof createTxMock>, item: JudgeItem) => (await judgeLessons(tx as unknown as PrismaClient, nothing, WORLD, [item]))[0]!;

describe('the hand edit\'s judge and the class that has no break', () => {
  it('refuses a nivågrupp lesson that takes the only 30 minutes both classes have to eat in, as LUNCH, naming the class and the figures', async () => {
    const verdict = await judge(world(), move(12 * 60, 13 * 60));
    expect(verdict.ok).toBe(false);
    expect(verdict.refusals).toEqual([
      { reason: 'LUNCH', params: { noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30' } },
    ]);
    // Lägg ändå stays what it was for the lunch: the refusal is the class's meal.
    expect(verdict.exemptable).toBe(true);
  });

  it('lets through a lesson that leaves each class a start for its break, and a lesson on another weekday', async () => {
    expect((await judge(world(), move(11 * 60, 12 * 60))).ok).toBe(true);
    expect((await judge(world(), { ...move(12 * 60, 13 * 60), candidate: { dayOfWeek: 2, startMinutes: 12 * 60, endMinutes: 13 * 60, teacherId: null, roomId: null } })).ok).toBe(true);
  });

  it('reads every lesson of the weekday that is not parked, with what says whether Generera keeps it and its dates (a lesson with dates is a lock in its periods)', async () => {
    const tx = world();
    await judge(tx, move(12 * 60, 13 * 60));
    expect(tx['masterLesson']!['findMany']).toHaveBeenCalledWith({
      where: { academicYearId: YEAR, dayOfWeek: 1, isParked: false },
      select: {
        id: true,
        studentGroupId: true,
        subjectId: true,
        startTime: true,
        endTime: true,
        exemptFrom: true,
        recurrence: true,
        startDate: true,
        endDate: true,
        isLocked: true,
        isGenerated: true,
        fromPlacement: true,
        extraGroups: { select: { studentGroupId: true } },
        _count: { select: { participants: true } },
      },
    });
  });

  describe('two questions of one rule (L1): a lesson the generation laid and nobody has taken over takes the break of the week as it stands, and takes none of Generera\'s', () => {
    const loose = (id: string, group_: string, over: Record<string, unknown> = {}) => ({ id, studentGroupId: group_, startTime: time(11), endTime: time(12), extraGroups: [], isLocked: false, isGenerated: true, fromPlacement: false, _count: { participants: 0 }, ...over });
    const unkept = [loose('l-7a', '7A'), loose('l-7b', '7B')];
    const taken = { noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30' };
    const ask = async (tx: ReturnType<typeof createTxMock>, item: JudgeItem, proposal = false) => (await judgeLessons(tx as unknown as PrismaClient, nothing, WORLD, [item], { proposal }))[0]!;

    it("lets a person's own move through and says which class and day lose the break", async () => {
      const verdict = await ask(world({ kept: unkept }), move(12 * 60, 13 * 60));
      expect(verdict.ok).toBe(true);
      expect(verdict.refusals).toEqual([]);
      expect(verdict.lunchTaken).toEqual(taken);
      // The lesson is a group's that sits in both classes: every class it takes the break from is told, not the first alone.
      expect(verdict.lunchAlsoTaken).toEqual([{ ...taken, className: '7B' }]);
      expect(lunchWarningsOf([verdict]).map((warning) => warning.params['className'])).toEqual(['7A', '7B']);
    });

    it('refuses the same move when the system proposes it, and says the lessons of the whole board are counted', async () => {
      const verdict = await ask(world({ kept: unkept }), move(12 * 60, 13 * 60), true);
      expect(verdict.ok).toBe(false);
      expect(verdict.refusals).toEqual([{ reason: 'LUNCH', params: { ...taken, board: 1 } }]);
      expect(verdict.lunchTaken).toBeUndefined();
    });

    it("says Generera's own refusal of a proposal when the locked lessons take the break", async () => {
      const verdict = await ask(world(), move(12 * 60, 13 * 60), true);
      expect(verdict.refusals).toEqual([{ reason: 'LUNCH', params: taken }]);
    });

    it('tells nothing of a class that has no break on the board already: the board does not lock up', async () => {
      const full = [...unkept, loose('l-7a-2', '7A', { startTime: time(12), endTime: time(12, 30) }), loose('l-7b-2', '7B', { startTime: time(12), endTime: time(12, 30) })];
      const verdict = await ask(world({ kept: full }), move(12 * 60, 13 * 60), true);
      expect(verdict.ok).toBe(true);
      expect((await ask(world({ kept: full }), move(12 * 60, 13 * 60))).lunchTaken).toBeUndefined();
    });

    it('counts a lesson a pupil is named on as one Generera keeps', async () => {
      const named = [loose('l-7a', '7A', { _count: { participants: 1 } }), loose('l-7b', '7B')];
      const verdict = await ask(world({ kept: named }), move(12 * 60, 13 * 60));
      expect(verdict.refusals).toEqual([{ reason: 'LUNCH', params: taken }]);
    });

    it('does not ask Generera of a lesson that is no lock once it is written (`loose`), and tells the board of it when it moves', async () => {
      const verdict = await ask(world(), move(12 * 60, 13 * 60, { loose: true, stands: { dayOfWeek: 2, startMinutes: 720, endMinutes: 780, teacherId: null, roomId: null } }));
      expect(verdict.ok).toBe(true);
      expect(verdict.lunchTaken).toEqual(taken);
      expect((await ask(world(), move(12 * 60, 13 * 60, { loose: true, locks: true, stands: move(12 * 60, 13 * 60).candidate }))).lunchTaken).toBeUndefined();
    });
  });

  describe('a förläggning is a lock as the engine is sent it, whether a lesson stands for it or not (g557 L-1 and L-7, g568 M-5, L2e)', () => {
    // 7A's own lock 11:00-11:30 and a förläggning of 7A 12:00-12:30: with the row the break 11:30-12:00 is all 7A has.
    const own = [{ id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(11, 30), extraGroups: [] }];
    // A row as the read gives it: the förläggning joined to its post.
    const rowOf = (hours: number, minutes = 0, over: { id?: string; group?: string; recurrence?: string; startDate?: Date | null; endDate?: Date | null } = {}) => ({
      kind: 'P',
      id: over.id ?? 'r1',
      dayOfWeek: 1,
      startTime: time(hours, minutes),
      minutes: 30,
      recurrence: over.recurrence ?? 'ALL_WEEKS',
      studentGroupId: over.group ?? '7A',
      startDate: over.startDate ?? null,
      endDate: over.endDate ?? null,
    });
    const isRowRead = (query: unknown): boolean => ((query as { strings?: readonly string[] } | undefined)?.strings ?? []).join('?').includes('FROM "TeachingRequirementPlacements"');
    const rowReads = (tx: ReturnType<typeof createTxMock>) => tx.$queryRaw.mock.calls.map((call: unknown[]) => call[0] as { strings: readonly string[]; values: unknown[] }).filter(isRowRead);
    const withRows = (rows: unknown[], kept: unknown[] = own) => {
      const tx = world({ kept });
      const other = tx.$queryRaw.getMockImplementation()!;
      tx.$queryRaw.mockImplementation(async (query?: { strings?: readonly string[] }) => (isRowRead(query) ? rows : other(query)));
      return tx;
    };
    const landing = move(11 * 60 + 30, 12 * 60);

    it('counts the row as a lock where no lesson stands for it: a förläggning saved and not written in, or one whose lesson was parked', async () => {
      const verdict = await judge(withRows([rowOf(12)]), landing);
      expect(verdict.refusals.map((refusal) => refusal.reason)).toEqual(['LUNCH']);
    });

    it('counts the row where it stands now: moved away since its lesson was written, nothing is refused for the break it would have taken', async () => {
      expect((await judge(withRows([rowOf(13)]), landing)).ok).toBe(true);
      expect((await judge(withRows([]), landing)).ok).toBe(true);
    });

    it('counts a row of the group a lesson of a teaching group takes pupils from: the pupils\' classes are the ones that lose the break', async () => {
      const tx = withRows([rowOf(11, 0, { id: 'a', group: 'N' }), rowOf(11, 30, { id: 'b', group: 'N' })], []);
      const verdict = await judge(tx, move(12 * 60, 12 * 60 + 30));
      expect(verdict.refusals.map((refusal) => refusal.reason)).toEqual(['LUNCH']);
    });

    it('reads the year\'s rows, a block\'s among them, and the lessons written from them, in one statement', async () => {
      const tx = withRows([]);
      await judge(tx, landing);
      const reads = rowReads(tx);
      expect(reads).toHaveLength(1);
      const sql = reads[0]!.strings.join('?').replace(/\s+/g, ' ');
      expect(sql).toContain('JOIN "TeachingRequirements" r ON r."id" = p."requirementId" AND r."schoolId" = p."schoolId"');
      expect(sql).toContain('WHERE r."academicYearId" = ?::uuid UNION ALL SELECT \'P\', bp."id"');
      // The same statement reads the school's own hours (lunch-year-reads.ts): the year twice (the posts' rows and the blocks'), the written lessons by school and year, the school three times
      // (reservations, frames, servings), and the year's numbering.
      expect(reads[0]!.values).toEqual([YEAR, YEAR, SCHOOL, YEAR, SCHOOL, SCHOOL, SCHOOL, YEAR]);
    });

    it('reads no rows for a landing nowhere near the lunch window, nor at a school with no lunch rule', async () => {
      const early = withRows([rowOf(12)]);
      await judge(early, move(8 * 60, 9 * 60));
      expect(rowReads(early)).toHaveLength(0);
      const none = world({ setting: null });
      await judge(none, landing);
      expect(rowReads(none)).toHaveLength(0);
    });

    it('reads the rows ONCE for the transaction however many landings and weekdays are judged: a change of many lessons judges each of its lessons, and every statement is 20 ms of the limits (g568b)', async () => {
      const tx = withRows([rowOf(12)]);
      await judgeLessons(tx as unknown as PrismaClient, nothing, WORLD, [landing, { ...landing, lesson: { id: 'moving-2', studentGroupId: 'N', subjectId: 's' } }]);
      await judgeLessons(tx as unknown as PrismaClient, nothing, WORLD, [landing]);
      expect(rowReads(tx)).toHaveLength(1);
      // the lessons are read each time, as they are written between two judgements
      expect(tx['masterLesson']!['findMany']!.mock.calls.filter((call: unknown[]) => (call[0] as { where: { dayOfWeek?: number } }).where.dayOfWeek === 1)).toHaveLength(3);
      // another weekday asks no more of the database
      const other = withRows([rowOf(12)]);
      await judgeLessons(other as unknown as PrismaClient, nothing, WORLD, [landing, { ...landing, candidate: { ...landing.candidate, dayOfWeek: 2 } }]);
      expect(rowReads(other)).toHaveLength(1);
    });

    it('takes the row of the weekday it asks about and no other: a row of another day is no lock of this one', async () => {
      const tuesday = { ...rowOf(12), dayOfWeek: 2 };
      expect((await judge(withRows([tuesday]), landing)).ok).toBe(true);
      expect((await judge(withRows([tuesday, rowOf(12, 0, { id: 'm' })]), landing)).ok).toBe(false);
    });

    it('reads nothing of the läsår for a dated row of another weekday: it is no lock of the day asked, and gives it no weeks of its own', async () => {
      const termOnTuesday = { ...rowOf(12, 0, { startDate: new Date('2026-08-24T00:00:00.000Z') }), dayOfWeek: 2 };
      const tx = withRows([termOnTuesday]);
      await judge(tx, landing);
      expect(tx['schoolBreak']!['findMany']).not.toHaveBeenCalled();
      expect(tx['teachingRequirement']!['findMany']).not.toHaveBeenCalled();
    });

    it('counts a row of a term, or of the odd weeks, in the weeks it runs in and in no other: the rest of the year keeps the break', async () => {
      // The row of 7A runs one week (2026-08-24), the 11:00-11:30 lock every week: the landing takes the break of that week alone, and the refusal says so.
      const dated = (over: { recurrence?: string; startDate?: Date | null; endDate?: Date | null }) => {
        const tx = withRows([rowOf(12, 0, over)]);
        const read = tx['masterLesson']!['findMany']!;
        const weekday = read.getMockImplementation()!;
        read.mockImplementation(async (args: { where?: { AND?: unknown } }) => (args.where?.AND !== undefined ? [] : weekday(args)));
        const day = (text: string): Date => new Date(`${text}T00:00:00.000Z`);
        tx['academicYear']!['findUnique']!.mockResolvedValue({ startDate: day('2026-08-17'), endDate: day('2026-10-11') });
        tx['schoolBreak']!['findMany']!.mockResolvedValue([]);
        tx['teachingRequirement']!['findMany']!.mockResolvedValue([{ startDate: over.startDate ?? null, endDate: over.endDate ?? null }].filter((post) => post.startDate !== null));
        return tx;
      };
      const week = { startDate: new Date('2026-08-24T00:00:00.000Z'), endDate: new Date('2026-08-30T00:00:00.000Z') };
      const verdict = await judge(dated(week), landing);
      expect(verdict.refusals[0]?.params).toMatchObject({ noBreak: 1, className: '7A', dated: 1, periodFrom: '2026-08-24', periodTo: '2026-08-30' });
    });
  });

  it('takes the lesson that moves out of where it stood: it leaves the break it took, and a lesson that stays does not give it back', async () => {
    // 7A has a lock 11:00-11:30 and the moving lesson 12:00-12:30: the break is 11:30-12:00. The lesson moves to 11:30-12:00 and leaves 12:00-12:30: still a break. Left where
    // it stood as well, the world would have no start for it at all.
    const kept = [
      { id: 'o', studentGroupId: '7A', startTime: time(11), endTime: time(11, 30), extraGroups: [] },
      { id: 'moving', studentGroupId: '7A', startTime: time(12), endTime: time(12, 30), extraGroups: [] },
    ];
    const item: JudgeItem = { lesson: { id: 'moving', studentGroupId: '7A', subjectId: 's' }, candidate: { dayOfWeek: 1, startMinutes: 11 * 60 + 30, endMinutes: 12 * 60, teacherId: null, roomId: null } };
    expect((await judge(world({ kept }), item)).ok).toBe(true);
    // The same landing for a lesson that is not the one at 12:00 (a new lesson, or another) is the refusal: the lock at 12:00 stands.
    const other: JudgeItem = { ...item, lesson: { id: 'someone-else', studentGroupId: '7A', subjectId: 's' } };
    expect((await judge(world({ kept }), other)).refusals.map((refusal) => refusal.reason)).toEqual(['LUNCH']);
  });

  it('does not blame a lesson for a class that had no break already (låt stå), and asks nothing of a lesson that stays where it stands', async () => {
    const full = [
      { id: 'a', studentGroupId: '7A', startTime: time(11), endTime: time(12), extraGroups: [] },
      { id: 'b', studentGroupId: '7A', startTime: time(12), endTime: time(13), extraGroups: [] },
    ];
    expect((await judge(world({ kept: full }), move(11 * 60, 11 * 60 + 30))).ok).toBe(true);
    const standing = move(12 * 60, 13 * 60, { stands: { dayOfWeek: 1, startMinutes: 12 * 60, endMinutes: 13 * 60, teacherId: null, roomId: null } });
    expect((await judge(world(), standing)).ok).toBe(true);
  });

  it('refuses a lesson that lies on a meal the school placed, in the pupils\' space, with a sentence about the meal and not about a break', async () => {
    const meals = [{ studentGroupId: '7A', dayOfWeek: 1, startTime: time(12), endTime: time(12, 30), startDate: null, endDate: null }];
    const verdict = await judge(world({ meals }), move(12 * 60 + 15, 13 * 60));
    expect(verdict.refusals).toEqual([{ reason: 'LUNCH', params: { onMeal: 1, className: '7A', day: 1 } }]);
  });

  it('warns nothing of a meal it refuses the lesson for, nor of one "Lägg ändå" has answered: the person has been told about the lunch already (L1)', async () => {
    // A lesson that is no lock once written (`loose`): Generera is not asked of it, the week as it stands is, and the meal is a board rule all the same.
    const meals = [{ studentGroupId: '7A', dayOfWeek: 1, startTime: time(12), endTime: time(12, 30), startDate: null, endDate: null }];
    const onMeal = move(12 * 60 + 15, 13 * 60, { loose: true, lesson: { id: 'moving', studentGroupId: '7A', subjectId: 's' } });
    const refused = await judge(world({ meals }), onMeal);
    expect(refused.refusals.map((refusal) => refusal.reason)).toEqual(['LUNCH']);
    expect(refused).not.toHaveProperty('lunchTaken');
    const answered = await judge(world({ meals }), { ...onMeal, exempt: ['LUNCH'] });
    expect(answered).toMatchObject({ ok: true, exempted: ['LUNCH'] });
    expect(answered).not.toHaveProperty('lunchTaken');
  });

  it('refuses a lesson that lies on a placed meal that has dates, as one that has none: the engine is sent every placed meal for the whole läsår (g602 M-1)', async () => {
    // A generated meal the school has moved keeps its dates and is a placed meal; the gateway sends it to the engine without periods, and Generera refuses a lesson on it in every week the lesson runs.
    const meals = [{ studentGroupId: '7A', dayOfWeek: 1, startTime: time(12), endTime: time(12, 30), startDate: new Date('2026-09-21T00:00:00.000Z'), endDate: new Date('2026-10-18T00:00:00.000Z') }];
    const verdict = await judge(world({ meals }), move(12 * 60 + 15, 13 * 60));
    expect(verdict.refusals).toEqual([{ reason: 'LUNCH', params: { onMeal: 1, className: '7A', day: 1 } }]);
  });

  it('reads no more than the rule and the placed meals for a landing that is nowhere near the lunch window, and does read the rest for one in it', async () => {
    const early = world();
    expect((await judge(early, move(8 * 60, 9 * 60))).ok).toBe(true);
    expect(early['masterLesson']!['findMany']).not.toHaveBeenCalled();
    expect(early['lunchSetting']!['findUnique']).toHaveBeenCalledTimes(1);
    // On a placed meal outside the window the landing is asked all the same: the meal is the engine's fact wherever it lies.
    const meals = [{ studentGroupId: '7A', dayOfWeek: 1, startTime: time(14), endTime: time(14, 30), startDate: null, endDate: null }];
    const late = world({ meals });
    expect((await judge(late, move(14 * 60, 15 * 60))).refusals).toEqual([{ reason: 'LUNCH', params: { onMeal: 1, className: '7A', day: 1 } }]);
  });

  it('says nothing of a break at a school with no lunch rule, and reads nothing but the setting', async () => {
    const tx = world({ setting: null });
    expect((await judge(tx, move(12 * 60, 13 * 60))).ok).toBe(true);
    expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
    expect(tx['studentGroup']!['findMany']).not.toHaveBeenCalledWith(expect.objectContaining({ where: { academicYearId: YEAR, kind: 'CLASS', halfOfId: null } }));
  });

  it('is told "Lägg ändå" for the lunch as it was: the exemption lets the time through and is recorded', async () => {
    const verdict = await judge(world(), move(12 * 60, 13 * 60, { exempt: ['LUNCH'] }));
    expect(verdict.ok).toBe(true);
    expect(verdict.exempted).toEqual(['LUNCH']);
  });
});

describe('the hand edit\'s judge cuts the läsår by every entry the engine is sent, not by the weekday asked alone (E7a, lunchdomaren och datum)', () => {
  // 7A's Monday: a lock of the odd weeks 11:00-11:45 and one of the even weeks 11:45-12:30, in a läsår of eight weeks from Monday 2026-08-17. In a period of both kinds of week the engine reads both and 7A has no
  // break; in a period of the one odd week 2026-08-24 (made a period of its own by a lock of ANOTHER weekday that runs that week alone) the even lock is taken out and 7A has the break 11:45-12:30. A lesson
  // of 7A laid 11:45-12:30 every week takes it from that week, and from none other.
  const day = (text: string): Date => new Date(`${text}T00:00:00.000Z`);
  const kept = [
    { id: 'odd', studentGroupId: '7A', startTime: time(11), endTime: time(11, 45), recurrence: 'ODD_WEEKS', startDate: null, endDate: null, extraGroups: [] },
    { id: 'even', studentGroupId: '7A', startTime: time(11, 45), endTime: time(12, 30), recurrence: 'EVEN_WEEKS', startDate: null, endDate: null, extraGroups: [] },
  ];
  const dated = (over: { cut?: unknown[]; posts?: unknown[] } = {}) => {
    const tx = world({ kept });
    const read = tx['masterLesson']!['findMany']!;
    const weekday = read.getMockImplementation()!;
    read.mockImplementation(async (args: { where?: { AND?: unknown } }) => (args.where?.AND !== undefined ? (over.cut ?? []) : weekday(args)));
    tx['teachingRequirement']!['findMany']!.mockResolvedValue(over.posts ?? []);
    tx['academicYear']!['findUnique']!.mockResolvedValue({ startDate: day('2026-08-17'), endDate: day('2026-10-11') });
    tx['schoolBreak']!['findMany']!.mockResolvedValue([]);
    return tx;
  };
  const laysThe = (start: number, end: number): JudgeItem => ({ lesson: { id: 'x', studentGroupId: '7A', subjectId: 's' }, candidate: { dayOfWeek: 1, startMinutes: start, endMinutes: end, teacherId: null, roomId: null } });
  // A row of the cut's read: a dated lesson of another weekday, with what says whether Generera keeps it (a locked one, unless the test says otherwise).
  const secondWeek = { id: 'tuesday', startDate: day('2026-08-24'), endDate: day('2026-08-30'), isLocked: true, isGenerated: true, fromPlacement: false, _count: { participants: 0, extraGroups: 0 } };

  it('reads the dated lessons of every weekday and the dated posts once, and refuses what takes the break from the one week the other weekday\'s lock makes a period of', async () => {
    const tx = dated({ cut: [secondWeek] });
    const verdict = await judge(tx, laysThe(11 * 60 + 45, 12 * 60 + 30));
    expect(verdict.refusals).toEqual([
      { reason: 'LUNCH', params: { noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30', dated: 1, periodFrom: '2026-08-24', periodTo: '2026-08-30' } },
    ]);
    const cut = (tx['masterLesson']!['findMany'] as jest.Mock).mock.calls.filter((call) => (call[0] as { where: { AND?: unknown } }).where.AND !== undefined);
    expect(cut).toHaveLength(1);
    expect(cut[0]![0]).toEqual({
      where: {
        academicYearId: YEAR,
        isParked: false,
        AND: [{ OR: [{ startDate: { not: null } }, { endDate: { not: null } }] }],
      },
      select: { id: true, startDate: true, endDate: true, isLocked: true, isGenerated: true, fromPlacement: true, _count: { select: { participants: true, extraGroups: true } } },
    });
    expect(tx['teachingRequirement']!['findMany']).toHaveBeenCalledWith({ where: { academicYearId: YEAR, AND: [{ OR: [{ startDate: { not: null } }, { endDate: { not: null } }] }] }, select: { startDate: true, endDate: true } });
  });

  it('reads the cut again for every ask of a transaction that writes when the weekday has locks of the odd or the even weeks, since the lessons it writes are the cut (g602)', async () => {
    const tx = dated({ cut: [secondWeek] });
    await judge(tx, laysThe(11 * 60 + 45, 12 * 60 + 30));
    await judge(tx, laysThe(11 * 60 + 45, 12 * 60 + 30));
    const cutReads = (tx['masterLesson']!['findMany'] as jest.Mock).mock.calls.filter((call) => (call[0] as { where: { AND?: unknown } }).where.AND !== undefined);
    expect(cutReads).toHaveLength(2);
    // What does not change under a transaction is read once: the läsår's days and breaks.
    expect(tx['schoolBreak']!['findMany']).toHaveBeenCalledTimes(1);
  });

  it('without the other weekday\'s lock the year is one period of both kinds of week, 7A has no break at all, and the lesson takes none from it (låt stå)', async () => {
    expect((await judge(dated(), laysThe(11 * 60 + 45, 12 * 60 + 30))).ok).toBe(true);
  });

  it('cuts the board\'s question, and not Generera\'s, by a dated lesson of another weekday that nobody keeps (L1b, g784 LÅG 4): a proposal is refused and says the whole board is counted, a move of a person\'s own is told', async () => {
    const loose = { ...secondWeek, isLocked: false };
    const landing = laysThe(11 * 60 + 45, 12 * 60 + 30);
    const taken = { noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30', dated: 1, periodFrom: '2026-08-24', periodTo: '2026-08-30' };
    const own = await judge(dated({ cut: [loose] }), landing);
    expect({ ok: own.ok, refusals: own.refusals, lunchTaken: own.lunchTaken }).toEqual({ ok: true, refusals: [], lunchTaken: taken });
    const proposed = (await judgeLessons(dated({ cut: [loose] }) as unknown as PrismaClient, nothing, WORLD, [landing], { proposal: true }))[0]!;
    expect(proposed.refusals).toEqual([{ reason: 'LUNCH', params: { ...taken, board: 1 } }]);
  });

  it('cuts by a dated post as by a lock', async () => {
    const verdict = await judge(dated({ posts: [{ startDate: day('2026-08-24'), endDate: day('2026-08-30') }] }), laysThe(11 * 60 + 45, 12 * 60 + 30));
    expect(verdict.refusals?.[0]?.params).toMatchObject({ dated: 1, periodFrom: '2026-08-24', periodTo: '2026-08-30' });
  });

  it('holds a landing of the even weeks to the periods that have an even week and a landing of the odd weeks to those that have an odd one, as the engine does (g602)', async () => {
    // 2026-08-24 is one odd week, a period of its own: the lock of the even weeks is out of it (7A has 11:45-12:30 there), and a lesson of the even weeks laid 11:45-12:30 is out of it too.
    const evenLesson: JudgeItem = { ...laysThe(11 * 60 + 45, 12 * 60 + 30), candidate: { ...laysThe(11 * 60 + 45, 12 * 60 + 30).candidate, recurrence: 'EVEN_WEEKS' } };
    expect((await judge(dated({ cut: [secondWeek] }), evenLesson)).ok).toBe(true);
    const oddLesson: JudgeItem = { ...laysThe(11 * 60 + 45, 12 * 60 + 30), candidate: { ...laysThe(11 * 60 + 45, 12 * 60 + 30).candidate, recurrence: 'ODD_WEEKS' } };
    expect((await judge(dated({ cut: [secondWeek] }), oddLesson)).refusals?.[0]?.params).toMatchObject({ noBreak: 1, dated: 1, periodFrom: '2026-08-24', periodTo: '2026-08-30' });
  });

  it('reads no cut for a weekday whose locks and landing run every week', async () => {
    const tx = world();
    tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
    expect((await judge(tx, move(11 * 60, 12 * 60))).ok).toBe(true);
    expect(tx['teachingRequirement']!['findMany']).not.toHaveBeenCalled();
  });
});

describe('a landing with weeks of its own is asked wherever it lies (E7a, lunchdomaren och datum)', () => {
  it('reads the weekday, and the cut, for a dated lesson at 08:00 (it can move the periods for another class), and none of it for the same lesson every week', async () => {
    const dated = world();
    dated['teachingRequirement']!['findMany']!.mockResolvedValue([]);
    dated['academicYear']!['findUnique']!.mockResolvedValue({ startDate: new Date('2026-08-17T00:00:00.000Z'), endDate: new Date('2026-10-11T00:00:00.000Z') });
    dated['schoolBreak']!['findMany']!.mockResolvedValue([]);
    const item: JudgeItem = { ...move(8 * 60, 9 * 60), candidate: { dayOfWeek: 1, startMinutes: 8 * 60, endMinutes: 9 * 60, teacherId: null, roomId: null, startDate: new Date('2026-08-24T00:00:00.000Z'), endDate: new Date('2026-09-06T00:00:00.000Z') } };
    expect((await judge(dated, item)).ok).toBe(true);
    expect(dated['masterLesson']!['findMany']).toHaveBeenCalled();
    expect(dated['teachingRequirement']!['findMany']).toHaveBeenCalledTimes(1);
    const every = world();
    expect((await judge(every, move(8 * 60, 9 * 60))).ok).toBe(true);
    expect(every['masterLesson']!['findMany']).not.toHaveBeenCalled();
  });

  it('reads nothing of a dated lesson that only moves in the day and keeps its weeks (it moves no period), and reads it all when its weeks change', async () => {
    const weeks = { startDate: new Date('2026-08-24T00:00:00.000Z'), endDate: new Date('2026-09-06T00:00:00.000Z') };
    const there = { dayOfWeek: 1, startMinutes: 8 * 60, endMinutes: 9 * 60, teacherId: null, roomId: null, ...weeks };
    const keeps = world();
    const item: JudgeItem = { ...move(8 * 60, 9 * 60), candidate: { ...there, startMinutes: 8 * 60 + 15, endMinutes: 9 * 60 + 15 }, stands: there };
    expect((await judge(keeps, item)).ok).toBe(true);
    expect(keeps['masterLesson']!['findMany']).not.toHaveBeenCalled();
    const changes = world();
    changes['teachingRequirement']!['findMany']!.mockResolvedValue([]);
    changes['academicYear']!['findUnique']!.mockResolvedValue({ startDate: new Date('2026-08-17T00:00:00.000Z'), endDate: new Date('2026-10-11T00:00:00.000Z') });
    changes['schoolBreak']!['findMany']!.mockResolvedValue([]);
    expect((await judge(changes, { ...item, candidate: { ...item.candidate, endDate: new Date('2026-09-13T00:00:00.000Z') } })).ok).toBe(true);
    expect(changes['masterLesson']!['findMany']).toHaveBeenCalled();
  });
});

describe('the params of a lunch refusal (lunchParamsOf, E7a)', () => {
  const rule = { startMinutes: 660, endMinutes: 750, minutes: 30 };
  const verdict = { classId: '7A', className: '7A', dayOfWeek: 1, kind: 'NO_BREAK' as const, periodFrom: '2026-08-17', periodTo: '2026-09-13', periodStretches: 1 };

  it('says the part of the läsår in flat params, "many" only for a period of more than one stretch, and a cut or a merge for what the change is', () => {
    expect(lunchParamsOf(verdict, rule)).toEqual({ noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30', dated: 1, periodFrom: '2026-08-17', periodTo: '2026-09-13' });
    expect(lunchParamsOf({ ...verdict, periodStretches: 2 }, rule)).toMatchObject({ dated: 1, periodMany: 1 });
    expect(lunchParamsOf(verdict, rule, 'CUT')).toMatchObject({ cut: 1 });
    expect(lunchParamsOf(verdict, rule, 'CUT')).not.toHaveProperty('merged');
    expect(lunchParamsOf(verdict, rule, 'MERGED')).toMatchObject({ merged: 1 });
    expect(lunchParamsOf(verdict, rule, 'MERGED')).not.toHaveProperty('cut');
    expect(lunchParamsOf({ ...verdict, kind: 'MEAL_ON_LOCK' }, rule, 'CUT')).toEqual({ onMeal: 1, className: '7A', day: 1, dated: 1, periodFrom: '2026-08-17', periodTo: '2026-09-13', cut: 1 });
    // A refusal of a school that dates nothing says no part of the läsår.
    expect(lunchParamsOf({ classId: '7A', className: '7A', dayOfWeek: 1, kind: 'NO_BREAK' }, rule)).not.toHaveProperty('dated');
  });
});

describe('what a change of many lessons takes of the classes\' breaks (L1b)', () => {
  // A class-day that lacks the break as the board reads it: the warning, the weeks it lacks in and how many school weeks the läsår has (neither, in a läsår with no periods).
  const lacking = (over: Record<string, string | number> = {}, weeks?: number[], schoolWeeks = 40): LunchLacking => ({
    code: LUNCH_BREAK_TAKEN,
    params: { noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30', ...over },
    ...(weeks === undefined ? {} : { weeks, schoolWeeks }),
  });
  const weeksFrom = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const said = (warnings: LunchWarning[]) => warnings.map((warning) => warning.params);
  const autumn = { dated: 1, periodFrom: '2095-08-15', periodTo: '2095-10-28' };

  it('says a class-day that lacked nothing before, and not one that lacked as many weeks already', () => {
    expect(said(lunchTakenBy([], [lacking()]))).toEqual([lacking().params]);
    expect(lunchTakenBy([lacking()], [lacking()])).toEqual([]);
    expect(lunchTakenBy([lacking(autumn, weeksFrom(0, 10))], [lacking(autumn, weeksFrom(0, 10))])).toEqual([]);
  });

  it('asks week by week: a period that grew, a second period of its own and a week that was outside every earlier stretch are new (S1, S2 and S5 of g789)', () => {
    const before = [lacking(autumn, weeksFrom(0, 10))];
    // S1: all year after, and one period, so no dates and no weeks.
    expect(said(lunchTakenBy(before, [lacking()]))).toEqual([lacking().params]);
    // S2: two periods after, the first of which begins where the old one did.
    const two = [lacking({ dated: 1, periodFrom: '2095-08-15', periodTo: '2096-01-08' }, weeksFrom(0, 20)), lacking({ dated: 1, periodFrom: '2096-01-09', periodTo: '2096-06-10' }, weeksFrom(21, 39))];
    expect(said(lunchTakenBy(before, two))).toEqual([{ noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30', dated: 1, periodFrom: '2095-08-15', periodTo: '2096-06-10', periodMany: 1 }]);
    // S5: two stretches before (November to January and three weeks of March), every week after.
    const stretches = [lacking({ ...autumn, periodMany: 1 }, [...weeksFrom(12, 22), ...weeksFrom(30, 32)])];
    expect(said(lunchTakenBy(stretches, [lacking({ dated: 1, periodFrom: '2095-08-15', periodTo: '2096-06-10' }, weeksFrom(0, 39))]))).toHaveLength(1);
    // Fewer weeks than before are nothing new, and the same weeks cut in another way are nothing new either.
    expect(lunchTakenBy([lacking(autumn, weeksFrom(0, 20))], [lacking(autumn, weeksFrom(0, 10)), lacking({ dated: 1, periodFrom: '2095-11-07', periodTo: '2095-12-01' }, weeksFrom(11, 20))])).toEqual([]);
  });

  it('counts an undated statement as every week of the läsår, on both sides', () => {
    expect(lunchTakenBy([lacking()], [lacking(autumn, weeksFrom(0, 10))])).toEqual([]);
    expect(lunchTakenBy([lacking(autumn, weeksFrom(0, 39))], [lacking()])).toEqual([]);
  });

  it('keeps the kinds, the classes and the days apart', () => {
    const before = [lacking()];
    const others = [lacking({ className: '7B' }), lacking({ day: 2 }), { code: LUNCH_BREAK_TAKEN as typeof LUNCH_BREAK_TAKEN, params: { onMeal: 1, className: '7A', day: 1 } }];
    expect(said(lunchTakenBy(before, others))).toEqual(others.map((warning) => warning.params));
  });

  it('says one sentence for a class and a day, and an undated statement swallows the dated ones', () => {
    const first = lacking({ dated: 1, periodFrom: '2096-01-09', periodTo: '2096-06-10' });
    const second = lacking(autumn);
    expect(said(oneAClassDay([first, second]))).toEqual([{ ...second.params, periodFrom: '2095-08-15', periodTo: '2096-06-10', periodMany: 1 }]);
    expect(said(oneAClassDay([second, lacking()]))).toEqual([lacking().params]);
    expect(said(oneAClassDay([second, second]))).toEqual([second.params]);
    expect(oneAClassDay([lacking({ className: '7B' }), first])).toHaveLength(2);
    expect(said(lunchWarningsOf([{ lunchTaken: first.params }, { lunchTaken: second.params }]))).toHaveLength(1);
  });

  it('reads the lessons and their cut of the läsår again after a write, and nothing else (forgetWrittenLessons)', async () => {
    const autumn_ = { startDate: new Date('2095-08-15'), endDate: new Date('2095-12-20'), recurrence: null };
    const lesson = (id: string, group_: string, from: Date, to: Date) => ({ id, studentGroupId: group_, startTime: from, endTime: to, extraGroups: [], isLocked: true, isGenerated: true, fromPlacement: false, _count: { participants: 0 }, ...autumn_ });
    const tx = world({ kept: [lesson('a', '7A', time(11), time(12))] });
    tx['academicYear']!['findUnique']!.mockResolvedValue({ id: YEAR, startDate: new Date('2095-08-15'), endDate: new Date('2096-06-10') });
    tx['schoolBreak']!['findMany']!.mockResolvedValue([]);
    const reads = new ConflictReads();
    const ask = () => lunchLackingOnBoard(tx as unknown as PrismaClient, WORLD, [1], false, reads);
    expect(await ask()).toEqual([]);
    const cuts = () => tx['masterLesson']!['findMany']!.mock.calls.filter((call) => (call[0] as { where: { AND?: unknown } }).where.AND !== undefined).length;
    expect(cuts()).toBe(1);
    // 7A loses its break by a write: the same reads answer as before it until the lessons are forgotten.
    tx['masterLesson']!['findMany'] = world({ kept: [lesson('a', '7A', time(11), time(12)), lesson('b', '7A', time(12), time(12, 30))] })['masterLesson']!['findMany']!;
    expect(await ask()).toEqual([]);
    forgetWrittenLessons(reads, YEAR);
    expect((await ask()).map((entry) => entry.params['className'])).toEqual(['7A']);
    expect(cuts()).toBe(1);
    expect(tx['lunchSetting']!['findUnique']).toHaveBeenCalledTimes(1);
  });

  it('reads the board of every weekday asked in one statement, and every lesson counted, locked or not', async () => {
    const loose = (id: string, group_: string, from: Date, to: Date) => ({ id, studentGroupId: group_, startTime: from, endTime: to, extraGroups: [], isLocked: false, isGenerated: true, fromPlacement: false, _count: { participants: 0 } });
    // 7A has no break (11:00-12:00 and 12:00-12:30), 7B has one.
    const tx = world({ kept: [loose('a', '7A', time(11), time(12)), loose('b', '7A', time(12), time(12, 30)), loose('c', '7B', time(11), time(12))] });
    const found = await lunchLackingOnBoard(tx as unknown as PrismaClient, WORLD, [2, 1, 1]);
    expect(found.map((entry) => [entry.params['className'], entry.params['day']])).toEqual([['7A', 1]]);
    const days = (tx['masterLesson']!['findMany'] as jest.Mock).mock.calls.map((call) => (call[0] as { where: { dayOfWeek?: unknown } }).where.dayOfWeek).filter((day) => day !== undefined);
    expect(days).toEqual([{ in: [1, 2] }]);
    expect(await lunchLackingOnBoard(world({ setting: null }) as unknown as PrismaClient, WORLD, [1])).toEqual([]);
  });
});
