import type { LessonRecurrence, Prisma, PrismaClient } from '@prisma/client';
import { holdsTheYearExclusively, lockLunchDays } from '../optimization/regeneration-lock';
import { classSpansOf, readLunchYear, type LunchYearReads } from '../common/lunch-year-reads';
import { pairsOf, type Pair } from '../common/placement-locks';
import { keptByGenerera } from '../optimization/preserved-lessons';
import { SLOT_MINUTES } from '../common/solver-grid';
import { corridorOfSpan, widestCorridor } from '../swaps/changeover';
import { minutesOfTime } from '../swaps/board-rules';
import type { ClassFrame, ClassReservation, ClassServing, PlacedMeal } from '../common/class-lunch';
import { lockOf, LunchBreakRule, standingLockOf, type CutEntry, type LockSource, type WindowedLock } from '../swaps/lunch-break';
import { lunchRuleOfSetting } from '../swaps/swap-snapshot';
import type { RosterBasis } from '../year-rollover/projected-rosters';
import { ConflictReads } from './conflict-reads';
import { exemptFromLunch } from './lesson-exemption';
import type { CapLesson } from './board-day-cap';
import { runsBetween } from './lesson-recurrence';
import { readYearSchoolDays } from './school-weeks';

/*
 * KLASSENS LUNCHRAST, READ FOR THE JUDGE: the engine's refusal as the hand edit asks it, from the database.
 *
 * swaps/lunch-break.ts is the rule and swaps/swap-context.ts asks it of a world held in memory (the swap search, Möjliga tider, Gör plats, the fill). The hand edit's judge
 * (lesson-judge.ts) holds no world: it reads what a landing is judged on, a weekday at a time. This is that read, for the one weekday a landing is on:
 *
 *   - the school's lunch rule (the setting), and the home classes that eat (not their halves);
 *   - every lesson on the board that weekday (not parked) and the förläggningar, which the engine is sent as locks and pinned lessons of their own (placement-locks.ts), each with the weeks it runs in
 *     (its dates, and the odd or the even weeks): a lock is a lock in the periods the engine cuts the läsår into, and the rule asks the break of each period. Which of the lessons Generera keeps
 *     (preserved-lessons.ts) is told by lunch-break.ts `lockOf`, as the memory reader's is: the rule asks one question of the kept and one of all;
 *   - when something the weekday asks of has weeks of its own, what cuts the läsår besides it: the dated lessons of the other weekdays and the dated posts (readCut), and the läsår's days and breaks;
 *   - the meals the school placed by hand that weekday (LunchSittings with isGenerated false), as the gateway sends them to the engine: for the whole läsår, whatever their dates;
 *   - which classes the pupils of every group in play sit in.
 *
 * Each is read once for the lifetime of the `reads` it is given (ConflictReads' `once`), so a fill that asks the judge about a hundred bricks reads a weekday once, and a
 * hand edit, which has no reads of its own, is given one for the call. A school with no lunch rule has none of this read after the setting.
 */

const hold = (time: Date): number => minutesOfTime(time);

/**
 * What a transaction may remember of the lunch read between two judgements: the school's rule, its classes, its placed meals and who sits in which group do not change
 * while one transaction writes lessons (Ta in writes a hundred), the locked lessons of a weekday do. So a judgement that is given no `reads` of its own is given the
 * transaction's, for those, and reads the weekday's locks again every time. A judgement that is (the fill's, whose laid lessons are not in the database) reads the locks once.
 */
/** The (year, weekday)s whose lunch lock this transaction holds already: a second ask on the same day takes no second statement. The year is part of the key: a transaction can judge two. */
const LOCKED_DAYS = new WeakMap<object, Set<string>>();
/**
 * The transactions that only ASK (a change of many lessons with `dryRun`: the writes are made and rolled back). A question takes no lock: it writes nothing that stays, and one that held
 * the weekday's lock for the length of its transaction (twenty lessons of some forty statements each, at 20 ms a statement, are some sixteen seconds) made every hand move into the window that weekday wait
 * for it and answer 409 after 5 s; two questions that named the weekdays in opposite orders deadlocked (g568).
 */
const QUESTIONS = new WeakSet<object>();
export const markAsQuestion = (tx: object): void => void QUESTIONS.add(tx);
const OF_TRANSACTION = new WeakMap<object, { reads: ConflictReads; at: number }>();
/** A transaction is short; an object that is not one (a client held for a long time) must not keep a school's lunch rule for longer than this. */
const KEPT_FOR_MS = 30_000;
export function readsOfTransaction(tx: object): ConflictReads {
  const kept = OF_TRANSACTION.get(tx);
  if (kept && Date.now() - kept.at < KEPT_FOR_MS) return kept.reads;
  const reads = new ConflictReads();
  OF_TRANSACTION.set(tx, { reads, at: Date.now() });
  return reads;
}

/** Whether Generera keeps a row read with the counts of its lists: preserved-lessons.ts's, which `lockOf` says the same as of the lesson read whole (lunch-break-reads.cut.spec.ts holds the two together). */
export { keptByGenerera };

/**
 * What cuts the läsår besides the weekday's own lessons (CutEntry): the dated lessons of every weekday and the dated posts, whose windows a förläggning's are. The two questions cut it apart:
 * the lessons Generera keeps and the posts are what the engine is sent (`kept`), and the rest of the board's dated lessons are the board's question's as well (`unkept`), as the reader that
 * holds the world in memory has them (swaps/lunch-break.ts). A post is read whether or not it has lessons left to place (the engine is sent only those that have): a post of a term that Generera
 * has nothing to place for cuts the year here and not there, which can make a period shorter than the engine's, and only for a school that dates its posts and has lessons of the odd or the even
 * weeks.
 */
async function readCut(tx: PrismaClient, academicYearId: string, reads: ConflictReads, lessonsAgain: boolean): Promise<{ kept: CutEntry[]; unkept: CutEntry[] }> {
  const dated = { OR: [{ startDate: { not: null } }, { endDate: { not: null } }] };
  const readLessons = () =>
    tx.masterLesson.findMany({
      where: { academicYearId, isParked: false, AND: [dated] },
      select: { id: true, startDate: true, endDate: true, isLocked: true, isGenerated: true, fromPlacement: true, _count: { select: { participants: true, extraGroups: true } } },
    });
  // The posts are read once for the reads in hand: nothing that asks the judge in a transaction writes a post (Ta in, Flera på en gång and the hand edit write lessons). The lessons are
  // read again when the caller says so (see the cut below), and that is one statement, not two.
  const [lessons, posts] = await Promise.all([
    lessonsAgain ? readLessons() : reads.once(`lunchCutLessons|${academicYearId}`, readLessons),
    reads.once(`lunchCutPosts|${academicYearId}`, () => tx.teachingRequirement.findMany({ where: { academicYearId, AND: [dated] }, select: { startDate: true, endDate: true } })),
  ]);
  const day = (date: Date | null): string | null => (date == null ? null : date.toISOString().slice(0, 10));
  const entry = (row: (typeof lessons)[number]): CutEntry => ({ id: row.id, windows: [{ startDate: day(row.startDate), endDate: day(row.endDate) }] });
  return {
    kept: [...lessons.filter(keptByGenerera).map(entry), ...posts.map((row): CutEntry => ({ windows: [{ startDate: day(row.startDate), endDate: day(row.endDate) }] }))],
    unkept: lessons.filter((row) => !keptByGenerera(row)).map(entry),
  };
}

/**
 * For a caller that reads the board, writes lessons and reads it again with the same reads: the lessons read again, every time, and so must the cut of the läsår by their dates be, which
 * is otherwise kept. The classes, the school's hours, the meals, the pupils and the posts are not written by a change of lessons.
 */
export function forgetWrittenLessons(reads: ConflictReads, academicYearId: string): void {
  reads.forget(`lunchCutLessons|${academicYearId}`);
  for (let weekday = 1; weekday <= 7; weekday += 1) reads.forget(`lunchLocks|${academicYearId}|${weekday}`);
}

/**
 * The school's setting as every reader under the key `lunchSetting|school` reads it: the lunch rule, and "Max lektioner per dag", which stands on the same row (the day cap of the board,
 * day-rules-judge.ts, reads it without a statement of its own).
 */
export const LUNCH_SETTING_SELECT = { lunchEnabled: true, lunchStartTime: true, lunchEndTime: true, lunchMinutes: true, maxLessonsPerDayPerGroup: true } satisfies Prisma.LunchSettingSelect;

/** What a lock is made of, of a lesson on the board. */
const STANDING = {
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
  // Whether a pupil is named on the lesson, which is enough to say that Generera keeps it. Counted in the same statement: a relation of rows would be a statement of its own for
  // every read, and a mass edit reads the weekday for each lesson it judges (MASS_EDIT_STATEMENT_BUDGET).
  _count: { select: { participants: true } },
} satisfies Prisma.MasterLessonSelect;

/**
 * The lessons of several weekdays in ONE statement, kept for `reads` under the keys `readLunchBreakRule` reads each day's by (asked with `locksOnce`): a change of several lessons reads the
 * board before and after itself, and a statement a day each time was over MASS_EDIT_STATEMENT_BUDGET.
 */
export async function readStandingDays(tx: PrismaClient, reads: ConflictReads, academicYearId: string, weekdays: readonly number[]): Promise<void> {
  const rows = await tx.masterLesson.findMany({ where: { academicYearId, dayOfWeek: { in: [...weekdays] }, isParked: false }, select: { ...STANDING, dayOfWeek: true } });
  for (const weekday of weekdays) await reads.once(`lunchLocks|${academicYearId}|${weekday}`, async () => rows.filter((row) => row.dayOfWeek === weekday));
}

/** One lesson of a weekday as the day cap counts it: the groups it is for, when it stands, and the weeks it runs in. */
export interface DayEntry extends CapLesson {
  id: string;
  groupIds: string[];
  startMinutes: number;
  endMinutes: number;
  /** The pair the entry is one side of, when a förläggning is counted for a written lesson (common/placement-locks.ts). */
  pair?: Pair;
}

/** The year's förläggningar, its school's hours and the written lessons a row is counted for (lunch-year-reads.ts), read once for `reads`. */
export function readRowsOfYear(tx: PrismaClient, input: { academicYearId: string; schoolId: string }, reads: ConflictReads): Promise<LunchYearReads> {
  const { academicYearId, schoolId } = input;
  return reads.once(`lunchHours|${academicYearId}`, async () => readLunchYear(tx, { academicYearId, schoolId }));
}

/**
 * The lessons a weekday holds, as "Max lektioner per dag" counts them: every lesson on the board that is not set aside, and the day's förläggningar (the engine holds each where its row says,
 * common/placement-locks.ts). A written lesson and its row are both here, each with its `pair`: a week the rule is held in counts one of them (ruledWeeksOf). Read once for `reads` where the
 * caller's laid lessons are not in the database (`once`), and again every time where it writes between judgements.
 */
export async function readDayEntries(tx: PrismaClient, input: { academicYearId: string; schoolId: string; weekday: number }, reads: ConflictReads, once: boolean): Promise<DayEntry[]> {
  const { academicYearId, schoolId, weekday } = input;
  const readStanding = async () => tx.masterLesson.findMany({ where: { academicYearId, dayOfWeek: weekday, isParked: false }, select: STANDING });
  const rows = once ? await reads.once(`lunchLocks|${academicYearId}|${weekday}`, readStanding) : await readStanding();
  const { placements, countedByRow, apart } = await readRowsOfYear(tx, { academicYearId, schoolId }, reads);
  const pairs = new Map(pairsOf(countedByRow, apart).flatMap((pair) => [[pair.lessonId, pair], [pair.rowId, pair]] as const));
  const paired = (id: string): { pair?: Pair } => (pairs.has(id) ? { pair: pairs.get(id)! } : {});
  const day = (date: Date | null | undefined): string | null => (date == null ? null : date.toISOString().slice(0, 10));
  const entries = rows.map((row): DayEntry => ({
    id: row.id,
    groupIds: [...new Set([row.studentGroupId, ...row.extraGroups.map((extra) => extra.studentGroupId)])],
    startMinutes: hold(row.startTime),
    endMinutes: hold(row.endTime),
    startDate: day(row.startDate),
    endDate: day(row.endDate),
    recurrence: row.recurrence ?? null,
    ...paired(row.id),
  }));
  for (const row of placements) {
    if (row.dayOfWeek !== weekday) continue;
    entries.push({ id: row.id, groupIds: [...row.groupIds], startMinutes: row.startMinutes, endMinutes: row.endMinutes, startDate: row.window?.startDate ?? null, endDate: row.window?.endDate ?? null, recurrence: row.window?.recurrence ?? 'ALL_WEEKS', ...paired(row.id) });
  }
  return entries;
}

/** The weekday's world as the engine's lunch refusal reads it, or null when the school has no lunch rule or no class that eats. */
export async function readLunchBreakRule(
  tx: PrismaClient,
  input: {
    academicYearId: string;
    schoolId: string;
    basis: RosterBasis;
    weekday: number;
    groupIds: readonly string[];
    /**
     * Where the lessons that land will stand, when the caller asks about landings only. A landing that is not in the lunch window (nor a meal the school placed) can
     * take no break and lie on no meal, so for it nothing more than the rule and the meals is read: the lessons Generera keeps, the classes and who sits where are not.
     */
    landings?: ReadonlyArray<{ startMinutes: number; endMinutes: number }>;
    /**
     * A landing the caller asks about has dates or weeks of its own (a lesson of a term, one half of a split lesson, one of the odd weeks): the läsår's days and breaks are read, once for the
     * reads in hand, so that the rule can cut the year into periods and ask the landing in its own (class-lunch.ts), and it is asked wherever it lies (its dates can move the periods for every class).
     * Left out when nothing is dated, and then nothing but the locks' own dates asks for them.
     */
    datedLanding?: boolean;
    /** The change moves where the periods begin (a lesson is cut, put together, given other weeks or made new with weeks of its own): then it is asked wherever it lies, since the periods are every class's. */
    cutMoves?: boolean;
    /**
     * The caller writes what it asks about, under the year's SHARED lock: the weekday's lunch lock (regeneration-lock.ts, lockLunchDays) is taken before the locks are read, when a
     * landing is in the window or on a meal, so that two edits that each leave a class its break do not take it together (g557 L-3).
     */
    lockDay?: boolean;
    /** The lessons the edit moves (their rows are held before the weekday's lock, the order a card's move and a swap hold them in: regeneration-lock.ts, g568). */
    lockRows?: readonly string[];
    /**
     * What a publication of these dates writes, for its check (publication-gates.reader.ts): the lessons of the board with a date of theirs in the range (their weekday, their dates, odd or even
     * weeks), the placed meals that hold on one, and no förläggning, which is no lesson until one is written from it.
     */
    published?: { from: string; to: string };
    /**
     * The förläggningar are not counted, the lessons of the board alone: what Skriv in förläggningarna asks of the week before and after it (L1b). A förläggning is a lesson to
     * Generera and counted everywhere else, so with it in the "before" the lesson written from it would take nothing, though the week the school sees had its break until then.
     */
    lessonsOnly?: boolean;
  },
  reads: ConflictReads,
  /** The weekday's locked lessons are read once for `reads` (a caller whose laid lessons are not in the database), not again every time (a caller that writes between judgements). */
  locksOnce: boolean,
): Promise<LunchBreakRule | null> {
  const { academicYearId, schoolId, basis, weekday } = input;
  const setting = await reads.once(`lunchSetting|${schoolId}`, async () =>
    tx.lunchSetting.findUnique({ where: { schoolId }, select: LUNCH_SETTING_SELECT }),
  );
  const rule = lunchRuleOfSetting(setting);
  if (rule === null) return null;

  const placedMeals = await reads.once(`lunchMeals|${academicYearId}|${weekday}`, async () =>
    tx.lunchSitting.findMany({ where: { academicYearId, dayOfWeek: weekday, isGenerated: false }, select: { studentGroupId: true, startTime: true, startDate: true, endDate: true } }),
  );
  // A publication's check reads what holds on a date of the range and nothing else (the judge of a change reads a meal for the whole läsår, as the engine is sent it: below).
  const range = input.published;
  const inRange = (row: { startDate: Date | null; endDate: Date | null; recurrence?: LessonRecurrence | null }): boolean =>
    range === undefined || runsBetween(row, weekday, new Date(`${range.from}T00:00:00.000Z`), new Date(`${range.to}T00:00:00.000Z`));
  const meals = placedMeals.filter(inRange);
  if (input.landings) {
    // The grid rounds a lock outward by less than a slot: a landing within a slot of the window is asked as one in it.
    const reach = (landing: { startMinutes: number; endMinutes: number }): boolean =>
      (landing.endMinutes > rule.start - SLOT_MINUTES && landing.startMinutes < rule.end + SLOT_MINUTES) ||
      meals.some((meal) => hold(meal.startTime) < landing.endMinutes + SLOT_MINUTES && landing.startMinutes < hold(meal.startTime) + rule.minutes + SLOT_MINUTES);
    // A change of weeks is asked all the same: a lesson that is cut, put together or given other dates moves where the periods begin, and that can take another class's break (the engine cuts
    // the läsår by every entry it is sent), wherever the lesson itself lies.
    if (!input.landings.some(reach) && input.cutMoves !== true) return null;
  }
  // From here the weekday's locks decide the answer, and a write that follows must not meet another's that it did not read: one lock per (year, weekday) for the transaction.
  if (input.lockDay === true && input.landings !== undefined && !QUESTIONS.has(tx) && !holdsTheYearExclusively(tx)) {
    const held = LOCKED_DAYS.get(tx) ?? new Set<string>();
    const key = `${academicYearId}:${weekday}`;
    if (!held.has(key)) {
      await lockLunchDays(tx, academicYearId, [weekday], input.lockRows ?? []);
      held.add(key);
      LOCKED_DAYS.set(tx, held);
    }
  }

  const classes = await reads.once(`lunchClasses|${academicYearId}`, async () =>
    tx.studentGroup.findMany({ where: { academicYearId, kind: 'CLASS', halfOfId: null }, select: { id: true, name: true, gradeLevel: true } }),
  );
  if (classes.length === 0) return null;
  const eating = new Set(classes.map((row) => row.id));

  // Every lesson on the board that weekday, and the förläggningar, each row a lock of its own whether or not a lesson stands for it (placement-locks.ts).
  const readStanding = async () => tx.masterLesson.findMany({ where: { academicYearId, dayOfWeek: weekday, isParked: false }, select: STANDING });
  const rows = locksOnce ? await reads.once(`lunchLocks|${academicYearId}|${weekday}`, readStanding) : await readStanding();
  const standing = rows.filter(inRange);
  // The year's rows are read ONCE for the reads in hand, not once for every landing or weekday: a change of many lessons judges each of its lessons as a hand edit, and nothing that writes
  // lessons writes a förläggning. With them, in the same statement, the school's own hours: a class's reservations and the frames (lunch-year-reads.ts), which narrow where a break may start.
  const yearReads = await readRowsOfYear(tx, { academicYearId, schoolId }, reads);
  const placements = range || input.lessonsOnly ? [] : yearReads.placements.filter((row) => row.dayOfWeek === weekday);
  const reservations = yearReads.reservations.flatMap((row): ClassReservation[] =>
    eating.has(row.groupId) && (row.dayOfWeek === null || row.dayOfWeek === weekday) ? [{ classId: row.groupId, dayOfWeek: row.dayOfWeek, startMinutes: row.startMinutes, endMinutes: row.endMinutes }] : [],
  );
  const frames = yearReads.frames.flatMap((row): ClassFrame[] => (row.dayOfWeek === null || row.dayOfWeek === weekday ? [{ minGrade: row.minGrade, maxGrade: row.maxGrade, dayOfWeek: row.dayOfWeek, startMinutes: row.startMinutes, endMinutes: row.endMinutes }] : []));
  const servings = yearReads.servings.flatMap((row): ClassServing[] =>
    row.dayOfWeek === null || row.dayOfWeek === weekday ? [{ minGrade: row.minGrade, maxGrade: row.maxGrade, dayOfWeek: row.dayOfWeek, startMinutes: row.startMinutes, endMinutes: row.endMinutes }] : [],
  );
  // A class's years as the engine is sent them (the proxy's gradeSpanByGroup): its own year, in NIOARIG, stated against the year's numbering. Only a frame or a serving asks for them.
  const spans = frames.length > 0 || servings.length > 0 ? classSpansOf(classes, yearReads.numbering) : new Map<string, readonly [number, number]>();
  // The corridor of a group (changeover.ts): a class's own years; a group whose years this reader does not know (a teaching group) takes the widest any frame has, which is never narrower than its own.
  const corridorFrames = yearReads.frames.map((row) => ({ min: row.minGrade, max: row.maxGrade, ...(row.changeover ? { changeover: row.changeover } : {}) }));
  const widest = widestCorridor(corridorFrames);
  const classSpans = widest === 0 ? new Map<string, readonly [number, number]>() : classSpansOf(classes, yearReads.numbering);
  const corridorOfGroup = (groupId: string): number => (classSpans.has(groupId) ? corridorOfSpan(corridorFrames, classSpans.get(groupId)) : widest);
  // The weeks a lock runs in are its own (E7a, lunchdomaren och datum): a lesson with dates is a lock in the periods it runs in, and one of the odd or the even weeks is told so, as the engine
  // is sent it. A lesson that runs every week, which is nearly every one, has no window to ask for.
  const dayText = (date: Date | null | undefined): string | null => (date == null ? null : date.toISOString().slice(0, 10));
  const sources = standing.map((row): LockSource => ({
    id: row.id,
    studentGroupId: row.studentGroupId,
    extraGroupIds: row.extraGroups.map((extra) => extra.studentGroupId),
    studentIds: [],
    named: (row._count?.participants ?? 0) > 0,
    dayOfWeek: weekday,
    startMinutes: hold(row.startTime),
    endMinutes: hold(row.endTime),
    // As the snapshot says them (swap-snapshot.ts): a lesson written from a förläggning is locked, and one nothing else keeps is the förläggning's alone.
    isLocked: row.isLocked || row.fromPlacement === true,
    isGenerated: row.isGenerated,
    startDate: dayText(row.startDate),
    endDate: dayText(row.endDate),
    recurrence: row.recurrence ?? null,
    ...(exemptFromLunch(row) ? { exemptFromLunch: true } : {}),
    ...(row.fromPlacement && row.isGenerated && row.extraGroups.length === 0 && (row._count?.participants ?? 0) === 0 ? { placedOnly: true as const } : {}),
  }));
  const locks: WindowedLock[] = [
    ...sources.flatMap((source) => {
      const lock = lockOf(source);
      return lock === null ? [] : [lock];
    }),
    ...placements,
  ];
  const unkept = sources.flatMap((source) => (lockOf(source) === null ? [standingLockOf(source)] : []));
  // A meal the school placed is read as the engine reads it, whatever its dates: the gateway sends every hand-placed meal for the whole läsår and without periods (the proxy's lunchPlacements,
  // AnonymousLunchPlacement.periods "not sent yet"), so it pins its class's day in every period and a lock that lies on it is refused in every period the lock runs in. A meal "of a part of the
  // läsår" (a generated meal the school has moved keeps its dates) is therefore no quiet meal: reading it as one said yes to a lesson Generera then refused (LUNCH_PLACEMENT_COLLIDES).
  const placed: PlacedMeal[] = meals.map((row) => ({
    groupId: row.studentGroupId,
    dayOfWeek: weekday,
    startMinutes: hold(row.startTime),
  }));
  // The läsår's days and breaks, for the cut, when anything the rule asks of has weeks of its own: a lock or a landing with dates or of the odd or the even weeks. Read once for the reads in hand (a hand
  // edit is given one for its call, a Ta in's batch shares it).
  const all = [...locks, ...unkept];
  const hasWeeks = input.datedLanding === true || all.some((lock) => lock.window !== undefined);
  const year = hasWeeks ? await reads.once(`lunchYear|${academicYearId}`, () => readYearSchoolDays(tx, academicYearId)) : null;
  // The engine cuts the läsår by EVERY entry it is sent, not by this weekday's locks alone: a lock of the odd weeks is taken out of a period that has no odd week (heldPeriodsOf), and where a period
  // begins is decided by the dates of the other weekdays' locks and of the posts too. So a weekday that has weeks of its own is cut by the dates of all the school's: two narrow reads (the
  // dated lessons of every weekday, the dated posts), once for the reads in hand and never for a weekday whose locks and landings run every week.
  // THE CUT IS THE LESSONS' DATES, and a transaction that writes (Ta in, Flera på en gång) changes them between two asks: it parks, unparks, locks or gives a lesson other weeks. A cut kept for the
  // transaction is then the cut of a school that is gone, and where the weekday has locks or a landing of the odd or the even weeks (which the engine takes out of a period that has no week of their
  // sort) the judge said yes to what Generera refuses (g602: a transaction that moves Z, parks the lesson that makes a week a period of its own, and moves Y into the window). So the cut is kept only for
  // a caller whose laid lessons are not in the database at all (the fill's proposal, `locksOnce`), and read again for a caller that writes when the weekday has weeks of the parity kind to ask of it.
  const parityAsked = input.datedLanding === true || all.some((lock) => lock.window?.recurrence === 'ODD_WEEKS' || lock.window?.recurrence === 'EVEN_WEEKS');
  const { kept: cut, unkept: unkeptCut } = hasWeeks && year !== null ? await readCut(tx, academicYearId, reads, !locksOnce && parityAsked) : { kept: [], unkept: [] };

  // Which classes a group's pupils sit in: the classes' own pupils say who is whose, and a teaching group's members are looked up in that. Read through the reads' caches
  // (the fill warms them for the whole year), so a group asked about twice is read once.
  const inPlay = [...new Set([...input.groupIds, ...all.flatMap((lock) => lock.groupIds)])];
  const facts = await reads.groupsInPlay(tx, inPlay, null);
  const halfOf = new Map(facts.filter((group) => group.halfOfId !== null).map((group) => [group.id, group.halfOfId!]));
  const pupils = await reads.pupilsOf(tx, basis, [...new Set([...eating, ...inPlay])]);
  const homeOf = new Map<string, string>();
  for (const row of pupils.home) if (row.studentGroupId !== null && eating.has(row.studentGroupId)) homeOf.set(row.id, row.studentGroupId);
  const reach = new Map<string, string[]>();
  const reaches = (group: string, klass: string | undefined): void => {
    if (klass === undefined || !eating.has(klass)) return;
    const list = reach.get(group) ?? [];
    if (!list.includes(klass)) list.push(klass);
    reach.set(group, list);
  };
  for (const group of inPlay) {
    reaches(group, group);
    reaches(group, halfOf.get(group));
  }
  for (const row of pupils.teaching) reaches(row.studentGroupId, homeOf.get(row.studentId));

  return new LunchBreakRule({ ...(widest > 0 ? { corridorOfGroup } : {}), ...(year ? { year } : {}), ...(cut.length > 0 ? { cut } : {}), ...(unkeptCut.length > 0 ? { unkeptCut } : {}), ...(reservations.length > 0 ? { reservations } : {}), ...(frames.length > 0 || servings.length > 0 ? { spans } : {}), ...(frames.length > 0 ? { frames } : {}), ...(servings.length > 0 ? { servings } : {}), rule: { startMinutes: rule.start, endMinutes: rule.end, minutes: rule.minutes }, eating, names: new Map(classes.map((row) => [row.id, row.name])), reach, locks, unkept, meals: placed });
}

/**
 * The weekdays' lunch locks for a write that judges in MEMORY, not through judgeLessons: Byt plats and Gör plats read the world once (readSwapData) and ask the board's rules of it
 * (SwapContext.boardVerdict), so two applies, or an apply and a hand edit, that each leave a class its one break took it together (measured: 20 of 20 rounds, g568). Taken after the
 * year's lock and the lessons' rows and before the world is read, in ascending weekday order, for every weekday a lesson lands on when the school has a lunch rule at all, or a day
 * maximum ("Max lektioner per dag", counted over the same days). The window is not asked of here: an apply is a heavy write, and a lock outside the window costs another hand edit
 * nothing, as a hand edit outside the window takes none. Not taken by a question, nor by a transaction that holds the year exclusively.
 */
export async function holdLunchDays(tx: PrismaClient, input: { academicYearId: string; schoolId: string }, weekdays: readonly number[]): Promise<void> {
  if (QUESTIONS.has(tx) || holdsTheYearExclusively(tx)) return;
  const { academicYearId, schoolId } = input;
  const setting = await readsOfTransaction(tx).once(`lunchSetting|${schoolId}`, async () =>
    tx.lunchSetting.findUnique({ where: { schoolId }, select: LUNCH_SETTING_SELECT }),
  );
  // "Max lektioner per dag" is counted over the same days and needs the same lock: two applies that each take a day's last place went past the cap together.
  if (lunchRuleOfSetting(setting) === null && (setting?.maxLessonsPerDayPerGroup ?? null) === null) return;
  const held = LOCKED_DAYS.get(tx) ?? new Set<string>();
  const fresh = [...new Set(weekdays)].filter((day) => !held.has(`${academicYearId}:${day}`)).sort((a, b) => a - b);
  if (fresh.length === 0) return;
  await lockLunchDays(tx, academicYearId, fresh);
  for (const day of fresh) held.add(`${academicYearId}:${day}`);
  LOCKED_DAYS.set(tx, held);
}
