import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { CURRENT } from '../year-rollover/projected-rosters';
import { judgeLessons, type JudgeItem } from './lesson-judge';

/*
 * THE SCHOOL'S OWN HOURS IN THE HAND EDIT'S JUDGE (g557, then E7a stängda timmar och ramtid): a class the school has closed the whole lunch window on a weekday is owed no meal by the engine (its EXEMPT
 * day) and is refused nothing; a reservation of the class in part of the window, and a frame (ramtid) that cuts it, narrow where a break may start and are asked with the locks. They change the
 * answer in both directions, so they are read BEFORE the judge answers, in the one statement the förläggningar are read in (lunch-year-reads.ts): no read of their own.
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
    args.where?.kind === 'CLASS' ? groups.filter((row) => row.kind === 'CLASS').map(({ id, name }) => ({ id, name, gradeLevel: 7 })) : groups,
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



const closure = (group: string, from: number, to: number, day: number | null = 1) => ({ kind: 'R', id: `r-${group}-${from}`, dayOfWeek: day, startTime: time(Math.floor(from / 60), from % 60), endTime: time(Math.floor(to / 60), to % 60), studentGroupId: group });
const frame = (from: number, to: number, low = 7, high = 9, day: number | null = null) => ({ kind: 'F', id: `f-${from}`, dayOfWeek: day, startTime: time(Math.floor(from / 60), from % 60), endTime: time(Math.floor(to / 60), to % 60), low, high });
const serving = (from: number, to: number, low = 7, high = 9, day: number | null = null) => ({ kind: 'S', id: `s-${from}`, dayOfWeek: day, startTime: time(Math.floor(from / 60), from % 60), endTime: time(Math.floor(to / 60), to % 60), low, high });
const isYearRead = (query: unknown): boolean => ((query as { strings?: readonly string[] } | undefined)?.strings ?? []).join('?').includes('FROM "FrameTimes"');
/** The school's rows as the one statement gives them: the hours, and the year's numbering. */
const withHours = (rows: unknown[], kept?: unknown[]) => {
  const tx = world(kept === undefined ? {} : { kept });
  const other = tx.$queryRaw.getMockImplementation()!;
  tx.$queryRaw.mockImplementation(async (query?: { strings?: readonly string[] }) => (isYearRead(query) ? [...rows, { kind: 'N', id: YEAR, numbering: 'NIOARIG' }] : other(query)));
  return tx;
};
const yearReads = (tx: ReturnType<typeof createTxMock>) => tx.$queryRaw.mock.calls.map((call: unknown[]) => call[0] as { strings: readonly string[] }).filter(isYearRead);
const params = (verdict: Awaited<ReturnType<typeof judge>>) => verdict.refusals.map((refusal) => refusal.params);
const LUNCH = { noBreak: 1, day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30' };

describe("the hand edit's judge and the school's own hours", () => {
  it('reads the school\'s hours in the statement the förläggningar are read in, once, and nowhere else: a landing that is let through costs the same as before', async () => {
    const tx = withHours([]);
    expect((await judge(tx, move(12 * 60, 13 * 60))).refusals.map((refusal) => refusal.reason)).toEqual(['LUNCH']);
    expect(yearReads(tx)).toHaveLength(1);
    // The board's own readings (a year range's rules, the frames for a lesson's own FRAME rule) are other reads; nothing asks for a class's rows by itself.
    const asksFor = (mock: jest.Mock, resourceType: string) => mock.mock.calls.filter((call) => (call[0] as { where?: { resourceType?: string } }).where?.resourceType === resourceType);
    expect(asksFor(tx['availabilityConstraint']!['findMany']!, 'STUDENT_GROUP')).toHaveLength(0);
    const text = yearReads(tx)[0]!.strings.join('?');
    // What the engine reads for lunch: an undated UNAVAILABLE row of a group, and the school's frames. Not a teacher's, a room's, a year range's, nor a dated one.
    expect(text).toContain(`c."resourceType" = 'STUDENT_GROUP'`);
    expect(text).toContain('c."date" IS NULL');
    expect(text).toContain(`c."type" = 'UNAVAILABLE'`);
    const free = withHours([]);
    expect((await judge(free, move(11 * 60, 12 * 60))).ok).toBe(true);
    expect(yearReads(free)).toHaveLength(1);
  });

  it('refuses nothing for a class closed the whole window that weekday, and names the class that is not closed', async () => {
    expect((await judge(withHours([closure('7A', 8 * 60, 18 * 60), closure('7B', 8 * 60, 18 * 60)]), move(12 * 60, 13 * 60))).ok).toBe(true);
    expect(params(await judge(withHours([closure('7A', 8 * 60, 18 * 60)]), move(12 * 60, 13 * 60)))).toEqual([{ ...LUNCH, className: '7B' }]);
  });

  it("reads the closure on the engine's grid: a row from 11:02 is the whole window closed", async () => {
    expect((await judge(withHours([closure('7A', 11 * 60 + 2, 18 * 60), closure('7B', 11 * 60 + 2, 18 * 60)]), move(12 * 60, 13 * 60))).ok).toBe(true);
  });

  it("keeps refusing for a reservation that covers a part of the window only, and for one of another weekday, and counts a row with no weekday as every day's", async () => {
    expect((await judge(withHours([closure('7A', 11 * 60, 12 * 60), closure('7B', 11 * 60, 12 * 60)]), move(12 * 60, 13 * 60))).ok).toBe(false);
    expect((await judge(withHours([closure('7A', 8 * 60, 18 * 60, 2), closure('7B', 8 * 60, 18 * 60, 2)]), move(12 * 60, 13 * 60))).ok).toBe(false);
    expect((await judge(withHours([closure('7A', 8 * 60, 18 * 60, null), closure('7B', 8 * 60, 18 * 60, null)]), move(12 * 60, 13 * 60))).ok).toBe(true);
  });

  it("reads a row with no weekday as every school day's, on a Tuesday as on a Monday (the read must not give it a day of its own)", async () => {
    const onTuesday = (start: number, end: number): JudgeItem => move(start, end, { candidate: { dayOfWeek: 2, startMinutes: start, endMinutes: end, teacherId: null, roomId: null } });
    // N is the pupils of both classes: a lesson of it over the whole window leaves each class no break, and the engine refuses it, unless the classes are not here that day.
    expect((await judge(withHours([]), onTuesday(11 * 60, 12 * 60 + 30))).ok).toBe(false);
    expect((await judge(withHours([closure('7A', 8 * 60, 18 * 60, null), closure('7B', 8 * 60, 18 * 60, null)]), onTuesday(11 * 60, 12 * 60 + 30))).ok).toBe(true);
    // A row of another weekday does not close Tuesday.
    expect((await judge(withHours([closure('7A', 8 * 60, 18 * 60, 1), closure('7B', 8 * 60, 18 * 60, 1)]), onTuesday(11 * 60, 12 * 60 + 30))).ok).toBe(false);
  });

  it("refuses a landing that takes the last start a reservation leaves, and says that the class's own hours took part", async () => {
    // Each class has a lock 11:00-11:30. A reservation 12:15-12:30 takes the starts 11:46-12:29, so 11:30-11:45 are what is left; a lesson 11:30-11:50 takes 11:01-11:49 and leaves none.
    const kept = [
      { id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(11, 30), extraGroups: [] },
      { id: 'l-7b', studentGroupId: '7B', startTime: time(11), endTime: time(11, 30), extraGroups: [] },
    ];
    const landing = move(11 * 60 + 30, 11 * 60 + 50);
    expect(params(await judge(withHours([closure('7A', 12 * 60 + 15, 12 * 60 + 30), closure('7B', 12 * 60 + 15, 12 * 60 + 30)], kept), landing))).toEqual([{ ...LUNCH, className: '7A', also: 'closed' }]);
    // Without the reservation the same lesson leaves 11:50-12:00 and is let through.
    expect((await judge(withHours([], kept), landing)).ok).toBe(true);
  });

  it('refuses a landing that takes the last start a frame leaves, for the classes whose years it reaches and for no other', async () => {
    // The stage's day ends 12:00 (years 7-9): the break may start 11:00-11:30. Each class has a lock 11:00-11:15; a lesson 11:15-11:45 takes 10:46-11:44 and leaves 11:45-12:00, which the frame does not allow.
    const kept = [
      { id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(11, 15), extraGroups: [] },
      { id: 'l-7b', studentGroupId: '7B', startTime: time(11), endTime: time(11, 15), extraGroups: [] },
    ];
    const landing = move(11 * 60 + 15, 11 * 60 + 45);
    expect(params(await judge(withHours([frame(8 * 60, 12 * 60)], kept), landing))).toEqual([{ ...LUNCH, className: '7A', also: 'declared' }]);
    // A frame of other years, or of another weekday, takes nothing from them.
    expect((await judge(withHours([frame(8 * 60, 12 * 60, 1, 6)], kept), landing)).ok).toBe(true);
    expect((await judge(withHours([frame(8 * 60, 12 * 60, 7, 9, 2)], kept), landing)).ok).toBe(true);
  });

  it("states a class's years in the nine-year numbering the frames are stated in: a class of åk 8 of a ten-year läsår is a year 7 to a frame", async () => {
    const kept = [
      { id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(11, 15), extraGroups: [] },
      { id: 'l-7b', studentGroupId: '7B', startTime: time(11), endTime: time(11, 15), extraGroups: [] },
    ];
    const landing = move(11 * 60 + 15, 11 * 60 + 45);
    const tenYear = (rows: unknown[]) => {
      const tx = world({ kept });
      tx['studentGroup']!['findMany']!.mockImplementation(async (args: { where?: { kind?: string } }) => (args.where?.kind === 'CLASS' ? [{ id: '7A', name: '7A', gradeLevel: 8 }, { id: '7B', name: '7B', gradeLevel: 8 }] : [group('7A', 'CLASS'), group('7B', 'CLASS'), group('N', 'TEACHING_GROUP')]));
      const other = tx.$queryRaw.getMockImplementation()!;
      tx.$queryRaw.mockImplementation(async (query?: { strings?: readonly string[] }) => (isYearRead(query) ? [...rows, { kind: 'N', id: YEAR, numbering: 'TIOARIG' }] : other(query)));
      return tx;
    };
    // The class is 8 in the läsår's numbering and 7 in the frames': a frame of the years 7 closing 12:00 reaches it, one of the years 8 to 9 does not.
    expect(params(await judge(tenYear([frame(8 * 60, 12 * 60, 7, 7)]), landing)).map((one) => one['also'])).toEqual(['declared']);
    expect((await judge(tenYear([frame(8 * 60, 12 * 60, 8, 9)]), landing)).ok).toBe(true);
  });

  it('binds a class whose year is not known by no frame: the engine leaves it the whole day', async () => {
    const kept = [
      { id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(11, 15), extraGroups: [] },
      { id: 'l-7b', studentGroupId: '7B', startTime: time(11), endTime: time(11, 15), extraGroups: [] },
    ];
    const tx = withHours([frame(8 * 60, 12 * 60, 0, 12)], kept);
    tx['studentGroup']!['findMany']!.mockImplementation(async (args: { where?: { kind?: string } }) => (args.where?.kind === 'CLASS' ? [{ id: '7A', name: '7A', gradeLevel: null }, { id: '7B', name: '7B', gradeLevel: null }] : [group('7A', 'CLASS'), group('7B', 'CLASS'), group('N', 'TEACHING_GROUP')]));
    expect((await judge(tx, move(11 * 60 + 15, 11 * 60 + 45))).ok).toBe(true);
  });

  it('refuses a landing that takes the last start a serving leaves, for the classes whose years it reaches and for no other, and for the weekday it is a serving of', async () => {
    // Each class has a lock 11:00-11:15; the sitting 11:00-12:00 for the years 7-9 leaves the starts 11:00-11:30, and a lesson 11:15-11:45 takes 10:46-11:44.
    const kept = [
      { id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(11, 15), extraGroups: [] },
      { id: 'l-7b', studentGroupId: '7B', startTime: time(11), endTime: time(11, 15), extraGroups: [] },
    ];
    const landing = move(11 * 60 + 15, 11 * 60 + 45);
    expect(params(await judge(withHours([serving(11 * 60, 12 * 60)], kept), landing))).toEqual([{ ...LUNCH, className: '7A', also: 'served' }]);
    expect((await judge(withHours([serving(11 * 60, 12 * 60, 1, 6)], kept), landing)).ok).toBe(true);
    // Monday's landing is not asked of a Tuesday sitting.
    expect((await judge(withHours([serving(11 * 60, 12 * 60, 7, 9, 2)], kept), landing)).ok).toBe(true);
    // The statement that reads it is the one the rows are read in, and nothing else asks for servings.
    const tx = withHours([serving(11 * 60, 12 * 60)], kept);
    await judge(tx, landing);
    expect(yearReads(tx)).toHaveLength(1);
    expect(yearReads(tx)[0]!.strings.join('?')).toContain('FROM "LunchServings"');
  });

  it('reads where a serving ends, whatever its length: a sitting of 40 minutes is not one of an hour (g663)', async () => {
    // The sitting 11:00-11:40 leaves the starts 11:00-11:10 for a break of 30 minutes. A lesson 11:00-11:30 takes 10:31-11:29: nothing of the sitting is left, and 11:30 (which an hour-long sitting would leave) is not its start.
    const landing = move(11 * 60, 11 * 60 + 30);
    const tx = withHours([serving(11 * 60, 11 * 60 + 40)], []);
    expect(params(await judge(tx, landing)).map((one) => one['also'])).toEqual(['served']);
    expect((await judge(withHours([serving(11 * 60, 12 * 60)], []), landing)).ok).toBe(true);
    // A sitting that holds the break at its very end: 11:00-11:30 leaves the one start 11:00, and a lesson 11:00-11:05 takes it.
    expect(params(await judge(withHours([serving(11 * 60, 11 * 60 + 30)], []), move(11 * 60, 11 * 60 + 5))).map((one) => one['also'])).toEqual(['served']);
  });

  it("blames no landing for the school's own hours: a frame that leaves the class no start whatever lands refuses nothing here", async () => {
    expect((await judge(withHours([frame(8 * 60, 11 * 60 + 15)]), move(12 * 60, 13 * 60))).ok).toBe(true);
  });
});
