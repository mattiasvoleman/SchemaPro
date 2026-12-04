import type { PrismaClient } from '@prisma/client';
import { PRESERVED_FROM_REGENERATION } from '../optimization/preserved-lessons';
import { holdsTheYearExclusively, lockLunchDays } from '../optimization/regeneration-lock';
import { placementKey, placementLockKeys } from '../common/placement-locks';
import { SLOT_MINUTES } from '../common/solver-grid';
import { minutesOfTime } from '../swaps/board-rules';
import type { PlacedMeal } from '../common/class-lunch';
import { closesTheWindow, LunchBreakRule, type CutEntry, type LunchBreakVerdict, type LunchWindow, type WindowedLock } from '../swaps/lunch-break';
import { lunchRuleOfSetting } from '../swaps/swap-snapshot';
import type { RosterBasis } from '../year-rollover/projected-rosters';
import { ConflictReads } from './conflict-reads';
import { exemptFromLunch } from './lesson-exemption';
import { readYearSchoolDays } from './school-weeks';

/*
 * KLASSENS LUNCHRAST, READ FOR THE JUDGE: the engine's refusal as the hand edit asks it, from the database.
 *
 * swaps/lunch-break.ts is the rule and swaps/swap-context.ts asks it of a world held in memory (the swap search, Möjliga tider, Gör plats, the fill). The hand edit's judge
 * (lesson-judge.ts) holds no world: it reads what a landing is judged on, a weekday at a time. This is that read, for the one weekday a landing is on:
 *
 *   - the school's lunch rule (the setting), and the home classes that eat (not their halves);
 *   - the lessons Generera keeps where they stand that weekday (preserved-lessons.ts) and the förläggningar that are locks (locked, with a room), each with the weeks it runs in (its dates, and
 *     the odd or the even weeks): a lock is a lock in the periods the engine cuts the läsår into, and the rule asks the break of each period;
 *   - when something the weekday asks of has weeks of its own, what cuts the läsår besides it: the dated locks of the other weekdays and the dated posts (readCut), and the läsår's days and breaks;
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

/**
 * What cuts the läsår besides the weekday's own locks (CutEntry): the dated locks of every weekday (the lessons Generera keeps, and the ones written from a förläggning) and the dated posts. A post
 * is read whether or not it has lessons left to place (the engine is sent only those that have): a post of a term that Generera has nothing to place for cuts the year here and not there, which
 * can make a period shorter than the engine's, and only for a school that dates its posts and has lessons of the odd or the even weeks.
 */
async function readCut(tx: PrismaClient, academicYearId: string, reads: ConflictReads, lessonsAgain: boolean): Promise<CutEntry[]> {
  const dated = { OR: [{ startDate: { not: null } }, { endDate: { not: null } }] };
  const readLessons = () =>
    tx.masterLesson.findMany({
      where: { academicYearId, isParked: false, OR: [...PRESERVED_FROM_REGENERATION, { fromPlacement: true }], AND: [dated] },
      select: { id: true, startDate: true, endDate: true },
    });
  // The posts are read once for the reads in hand: nothing that asks the judge in a transaction writes a post (Ta in, Flera på en gång and the hand edit write lessons). The locked lessons are
  // read again when the caller says so (see the cut below), and that is one statement, not two.
  const [lessons, posts] = await Promise.all([
    lessonsAgain ? readLessons() : reads.once(`lunchCutLessons|${academicYearId}`, readLessons),
    reads.once(`lunchCutPosts|${academicYearId}`, () => tx.teachingRequirement.findMany({ where: { academicYearId, AND: [dated] }, select: { startDate: true, endDate: true } })),
  ]);
  const day = (date: Date | null): string | null => (date == null ? null : date.toISOString().slice(0, 10));
  return [
    ...lessons.map((row): CutEntry => ({ id: row.id, windows: [{ startDate: day(row.startDate), endDate: day(row.endDate) }] })),
    ...posts.map((row): CutEntry => ({ windows: [{ startDate: day(row.startDate), endDate: day(row.endDate) }] })),
  ];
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
  },
  reads: ConflictReads,
  /** The weekday's locked lessons are read once for `reads` (a caller whose laid lessons are not in the database), not again every time (a caller that writes between judgements). */
  locksOnce: boolean,
): Promise<LunchBreakRule | null> {
  const { academicYearId, schoolId, basis, weekday } = input;
  const setting = await reads.once(`lunchSetting|${schoolId}`, async () =>
    tx.lunchSetting.findUnique({ where: { schoolId }, select: { lunchEnabled: true, lunchStartTime: true, lunchEndTime: true, lunchMinutes: true } }),
  );
  const rule = lunchRuleOfSetting(setting);
  if (rule === null) return null;

  const meals = await reads.once(`lunchMeals|${academicYearId}|${weekday}`, async () =>
    tx.lunchSitting.findMany({ where: { academicYearId, dayOfWeek: weekday, isGenerated: false }, select: { studentGroupId: true, startTime: true, startDate: true, endDate: true } }),
  );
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
    tx.studentGroup.findMany({ where: { academicYearId, kind: 'CLASS', halfOfId: null }, select: { id: true, name: true } }),
  );
  if (classes.length === 0) return null;
  const eating = new Set(classes.map((row) => row.id));

  const readKept = async () =>
    tx.masterLesson.findMany({
      where: {
        academicYearId,
        dayOfWeek: weekday,
        isParked: false,
        // The lessons Generera keeps, and the lessons it wrote from a förläggning, locked or not (the engine reads the row's lock whatever the lesson's own lock says), which are locks only when a row with a room stands behind them (placement-locks.ts, g557 L-1 and L-7, g568).
        OR: [...PRESERVED_FROM_REGENERATION, { fromPlacement: true }],
      },
      select: { id: true, studentGroupId: true, subjectId: true, fromPlacement: true, isGenerated: true, startTime: true, endTime: true, exemptFrom: true, recurrence: true, startDate: true, endDate: true, extraGroups: { select: { studentGroupId: true } } },
    });
  const readLocks = async () => {
    const rows = await readKept();
    // A lesson written from a förläggning is a lock as the row says: the row names a room. One whose row is gone, moved or without a room is a phantom, and the engine reads no lock of it.
    if (!rows.some((row) => row.fromPlacement)) return rows;
    // The rows of the weekday are read ONCE for the reads in hand, not once for every landing: a change of many lessons judges each of its lessons as a hand edit (a lesson that writes
    // between two judgements changes the lessons, never the rows), and the read is two statements (the rows and their posts) of the 20 ms every limit is to hold at (g568b).
    const rowsOfTheWeekday = await reads.once(`placementLocks|${academicYearId}|${weekday}`, async () => placementLockKeys(tx, academicYearId, weekday));
    // Only a lesson the row alone keeps is a phantom without it: one the school has since handed over (isGenerated false), given a second class or named pupils is kept by that arm of
    // PRESERVED_FROM_REGENERATION as any lesson is, and the engine reads its lock whether a row stands behind it or not (g568). Whether pupils are named is asked only of the lessons that would
    // be phantoms (a lesson without its row is rare), by id and as an EXISTS on the pupils' unique index: a count of every kept lesson's pupils (`_count`) is an aggregate over the whole table.
    const alone = rows.filter((row) => row.fromPlacement && row.isGenerated && row.extraGroups.length === 0 && !rowsOfTheWeekday.has(placementKey(row.studentGroupId, row.subjectId, weekday, hold(row.startTime))));
    if (alone.length === 0) return rows;
    const named = new Set((await tx.masterLesson.findMany({ where: { id: { in: alone.map((row) => row.id) }, participants: { some: {} } }, select: { id: true } })).map((row) => row.id));
    return rows.filter((row) => !alone.includes(row) || named.has(row.id));
  };
  const kept = locksOnce ? await reads.once(`lunchLocks|${academicYearId}|${weekday}`, readLocks) : await readLocks();
  // The weeks a lock runs in are its own (E7a, lunchdomaren och datum): a lesson with dates is a lock in the periods it runs in, and one of the odd or the even weeks is told so, as the engine
  // is sent it. A lesson that runs every week, which is nearly every one, has no window to ask for.
  const dayText = (date: Date | null | undefined): string | null => (date == null ? null : date.toISOString().slice(0, 10));
  const windowOf = (row: { recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS' | null; startDate?: Date | null; endDate?: Date | null }): LunchWindow | undefined =>
    row.startDate != null || row.endDate != null || (row.recurrence !== undefined && row.recurrence !== null && row.recurrence !== 'ALL_WEEKS')
      ? { startDate: dayText(row.startDate), endDate: dayText(row.endDate), recurrence: row.recurrence ?? null }
      : undefined;
  const locks: WindowedLock[] = kept.map((row) => {
    const window = windowOf(row);
    return {
      id: row.id,
      dayOfWeek: weekday,
      startMinutes: hold(row.startTime),
      endMinutes: hold(row.endTime),
      groupIds: [row.studentGroupId, ...row.extraGroups.map((extra) => extra.studentGroupId)],
      ...(exemptFromLunch(row) ? { exempt: true } : {}),
      ...(window ? { window } : {}),
    };
  });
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
  const hasWeeks = input.datedLanding === true || locks.some((lock) => lock.window !== undefined);
  const year = hasWeeks ? await reads.once(`lunchYear|${academicYearId}`, () => readYearSchoolDays(tx, academicYearId)) : null;
  // The engine cuts the läsår by EVERY entry it is sent, not by this weekday's locks alone: a lock of the odd weeks is taken out of a period that has no odd week (heldPeriodsOf), and where a period
  // begins is decided by the dates of the other weekdays' locks and of the posts too. So a weekday that has weeks of its own is cut by the dates of all the school's: two narrow reads (the
  // dated locks of every weekday, the dated posts), once for the reads in hand and never for a weekday whose locks and landings run every week.
  // THE CUT IS THE LOCKED LESSONS' DATES, and a transaction that writes (Ta in, Flera på en gång) changes them between two asks: it parks, unparks, locks or gives a lesson other weeks. A cut kept for the
  // transaction is then the cut of a school that is gone, and where the weekday has locks or a landing of the odd or the even weeks (which the engine takes out of a period that has no week of their
  // sort) the judge said yes to what Generera refuses (g602: a transaction that moves Z, parks the lesson that makes a week a period of its own, and moves Y into the window). So the cut is kept only for
  // a caller whose laid lessons are not in the database at all (the fill's proposal, `locksOnce`), and read again for a caller that writes when the weekday has weeks of the parity kind to ask of it.
  const parityAsked = input.datedLanding === true || locks.some((lock) => lock.window?.recurrence === 'ODD_WEEKS' || lock.window?.recurrence === 'EVEN_WEEKS');
  const cut: CutEntry[] = hasWeeks && year !== null ? await readCut(tx, academicYearId, reads, !locksOnce && parityAsked) : [];

  // Which classes a group's pupils sit in: the classes' own pupils say who is whose, and a teaching group's members are looked up in that. Read through the reads' caches
  // (the fill warms them for the whole year), so a group asked about twice is read once.
  const inPlay = [...new Set([...input.groupIds, ...locks.flatMap((lock) => lock.groupIds)])];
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

  return new LunchBreakRule({ ...(year ? { year } : {}), ...(cut.length > 0 ? { cut } : {}), rule: { startMinutes: rule.start, endMinutes: rule.end, minutes: rule.minutes }, eating, names: new Map(classes.map((row) => [row.id, row.name])), reach, locks, meals: placed });
}

/**
 * The verdicts of the classes the school has closed the whole lunch window on that weekday taken out: the engine owes such a class no meal and refuses nothing for it (class-lunch.ts
 * `closed`). Read only when there is something to refuse, so a landing that is let through reads nothing more for it.
 */
export async function withoutClosedClasses(
  tx: PrismaClient,
  input: { schoolId: string; rule: { startMinutes: number; endMinutes: number }; weekday: number },
  verdicts: readonly LunchBreakVerdict[],
): Promise<LunchBreakVerdict[]> {
  if (verdicts.length === 0) return [];
  const rows = await tx.availabilityConstraint.findMany({
    where: { schoolId: input.schoolId, resourceType: 'STUDENT_GROUP', type: 'UNAVAILABLE', date: null, dayOfWeek: input.weekday, studentGroupId: { in: [...new Set(verdicts.map((entry) => entry.classId))] } },
    select: { studentGroupId: true, startTime: true, endTime: true },
  });
  const closed = new Set(rows.filter((row) => closesTheWindow({ startMinutes: hold(row.startTime), endMinutes: hold(row.endTime) }, input.rule)).map((row) => row.studentGroupId));
  return verdicts.filter((entry) => !(entry.dayOfWeek === input.weekday && closed.has(entry.classId)));
}

/**
 * The weekdays' lunch locks for a write that judges in MEMORY, not through judgeLessons: Byt plats and Gör plats read the world once (readSwapData) and ask the board's rules of it
 * (SwapContext.boardVerdict), so two applies, or an apply and a hand edit, that each leave a class its one break took it together (measured: 20 of 20 rounds, g568). Taken after the
 * year's lock and the lessons' rows and before the world is read, in ascending weekday order, for every weekday a lesson lands on when the school has a lunch rule at all (the window
 * is not asked of here: an apply is a heavy write, and a lock outside the window costs another hand edit nothing, as a hand edit outside the window takes none). Not taken by a
 * question, nor by a transaction that holds the year exclusively.
 */
export async function holdLunchDays(tx: PrismaClient, input: { academicYearId: string; schoolId: string }, weekdays: readonly number[]): Promise<void> {
  if (QUESTIONS.has(tx) || holdsTheYearExclusively(tx)) return;
  const { academicYearId, schoolId } = input;
  const setting = await readsOfTransaction(tx).once(`lunchSetting|${schoolId}`, async () =>
    tx.lunchSetting.findUnique({ where: { schoolId }, select: { lunchEnabled: true, lunchStartTime: true, lunchEndTime: true, lunchMinutes: true } }),
  );
  if (lunchRuleOfSetting(setting) === null) return;
  const held = LOCKED_DAYS.get(tx) ?? new Set<string>();
  const fresh = [...new Set(weekdays)].filter((day) => !held.has(`${academicYearId}:${day}`)).sort((a, b) => a - b);
  if (fresh.length === 0) return;
  await lockLunchDays(tx, academicYearId, fresh);
  for (const day of fresh) held.add(`${academicYearId}:${day}`);
  LOCKED_DAYS.set(tx, held);
}
