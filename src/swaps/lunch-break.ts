import { ClassLunch, type ClassFrame, type ClassLunchRule, type ClassLunchWorld, type ClassReservation, type ClassServing, type ClassWithoutBreak, type LunchLock, type PlacedMeal } from '../common/class-lunch';
import { toNioarigSpan } from '../common/grade-numbering';
import { corridorOfSpan } from './changeover';
import type { SchoolDays } from '../calendar/school-weeks';
import { gradeSpanOf, type Rosters } from '../optimization/room-eligibility';
import { heldPeriodsOf, withPeriodDates, yearPeriodsOf, type HeldWindow, type YearPeriods } from '../optimization/year-periods';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson, SwapSlot } from './swap-types';

/*
 * KLASSENS LUNCHRAST, AS THE BOARD'S RULE: the gateway's facts, read the way the engine reads them (common/class-lunch.ts is the arithmetic, held to the engine by an oracle).
 *
 * The board's LUNCH rule holds a lesson to the meals of its own groups as they lie (board-rules.ts). A lesson laid or moved by hand is a locked lesson, and the engine
 * refuses Generera when the locked lessons of the school leave a class no break in the lunch window, counting every group that shares a pupil with the class
 * (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK), and when a meal the school placed by hand lies on one of them (LUNCH_PLACEMENT_COLLIDES). This is that rule, asked of a landing:
 * the classes it leaves without a break that had one, and the placed meals it lies on. It is the same reason, LUNCH, so every road that already says LUNCH says it (the
 * judge, Möjliga tider, the swaps, Gör plats, Att lägga, Flera på en gång, Lägg det som går), and Lägg ändå stays what it is.
 *
 * TWO QUESTIONS, ONE RULE (L1). The lessons are asked about in two ways, over the same facts and the same arithmetic:
 *
 *   - WOULD GENERERA REFUSE. Only the lessons Generera keeps where they stand count (preserved-lessons.ts: not parked, and made by hand, locked, with a second class or with named pupils):
 *     they are the engine's fixed lessons. A lesson Generera laid and nobody has taken over is the engine's to lay again around the locks, and takes nothing here (`introducedBy`, `standing`).
 *   - HAS THE CLASS ITS BREAK IN THE WEEK AS IT STANDS. Every lesson on the board counts, locked or not: it is what the pupils read and what a publication writes (`introducedOnBoard`,
 *     `standingOnBoard`). A week the engine would lay again is still the school's week until it does: *Lås upp omgången* handed a round back to the engine and the next round took the
 *     class's last break, the publication asked nothing, and no one was told.
 *
 * WHAT ASKS WHICH. A proposal of the machine (the fill, its chain and passes, Gör plats, Möjliga tider, Vad kan ligga här, Ta in) takes a class's break under NEITHER question
 * (`introducedByProposal`). A person's own edit is refused as before when Generera would refuse it, and when it takes the break only of the board it goes through and is told. A lesson
 * that lands (a move, a swap, a brick laid) is locked by the landing: that is decision 2 of the manual editing surface, and it is what the fill and Ta in write.
 * A LESSON WITH DATES is a lock in the periods it runs in (E7a, lunchdomaren och datum): the rule asks the engine's question of each period of the läsår on its own, with the locks and the
 * meals that run in it, and a landing that has dates is asked in its own periods and in no other. What a lock runs in is the cut of the läsår by the windows of the world's locks and meals and
 * the landings (optimization/year-periods.ts yearPeriodsOf, the function that makes the masks the engine is sent), so the arithmetic reads masks and not dates (class-lunch.ts).
 * A change that makes a new cut (a landing with a window the world has not, a merge of two halves) is compared WEEK BY WEEK with the world as it stands: a class that had a break in a week
 * and has none in it after the change is the change's, whatever the periods are called, and a class that had none is not blamed ("låt stå").
 */

/** What the rule needs of a lesson to say whether it is a lock: SwapLesson has all of it. */
export interface LockSource {
  id: string;
  studentGroupId: string;
  extraGroupIds: readonly string[];
  studentIds: readonly string[];
  /** A pupil is named on the lesson, for a reader that counted them and did not read who (lunch-break-reads.ts). */
  named?: boolean;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  isLocked: boolean;
  isGenerated: boolean;
  startDate: string | null;
  endDate: string | null;
  /** The weeks it runs in beside its dates (the engine reads it as every week, but takes a lock of one parity out of a period that has no week of it: heldPeriodsOf). */
  recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS' | null;
  /** Stands over its class's meal on purpose: the engine leaves it out of the question whether a meal the school placed lies on a lock. */
  exemptFromLunch?: boolean;
  /** Written from a förläggning and kept by nothing else: no lock to the engine, which is sent the row (placement-locks.ts). */
  placedOnly?: boolean;
}

/** Whether Generera keeps the lesson where it stands (preserved-lessons.ts PRESERVED_FROM_REGENERATION, as the swap snapshot's fields say it). */
export const isKept = (lesson: Pick<LockSource, 'isLocked' | 'isGenerated' | 'extraGroupIds' | 'studentIds' | 'named'>): boolean =>
  lesson.isLocked || !lesson.isGenerated || lesson.extraGroupIds.length > 0 || lesson.studentIds.length > 0 || lesson.named === true;

/** The weeks something runs in: its dates (the läsår's own bounds for a null one) and, for a lesson, its parity. */
export interface LunchWindow extends HeldWindow {
  recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS' | null;
}
const OPEN: LunchWindow = { startDate: null, endDate: null };
const isDated = (window: LunchWindow | undefined): boolean => window !== undefined && (window.startDate !== null || window.endDate !== null);
/** Which of the two sorts of weeks a lock or a landing runs in, when it is one of them. */
const parityOf = (window: LunchWindow | undefined): { parity?: 'ODD' | 'EVEN' } =>
  window?.recurrence === 'ODD_WEEKS' ? { parity: 'ODD' } : window?.recurrence === 'EVEN_WEEKS' ? { parity: 'EVEN' } : {};
/** A landing that runs every week of the läsår. */
const everyWeek = (landing: { window?: LunchWindow }): boolean => !isDated(landing.window) && (landing.window?.recurrence ?? 'ALL_WEEKS') === 'ALL_WEEKS';

/** A lock with the weeks it runs in, as dates: the rule makes the periods of them. */
export type WindowedLock = LunchLock & { window?: LunchWindow };
/**
 * An entry of the läsår that is no lock of the weekday asked (a lock of another weekday, a post to place) and cuts the läsår into periods all the same: the engine's periods are those of every
 * entry it is sent, so the weekday's own locks are not all that decide where a period begins and whether a period has a week of each parity (a lock of the odd weeks is taken out of a period with
 * none, heldPeriodsOf). Only its windows count; a lesson that leaves takes its entry (`id`) with it.
 */
export interface CutEntry {
  id?: string;
  windows: readonly HeldWindow[];
}

/** The lock a lesson is, or null when it is not one Generera keeps (not kept, or only its förläggning's). A lesson with dates is one, with its window. */
export function lockOf(lesson: LockSource): WindowedLock | null {
  if (lesson.placedOnly === true || !isKept(lesson)) return null;
  return standingLockOf(lesson);
}

/** The lock a lesson on the board is, whoever keeps it: what the class's day holds as the week stands. */
export function standingLockOf(lesson: LockSource): WindowedLock {
  const dated = lesson.startDate !== null || lesson.endDate !== null;
  const recurrence = lesson.recurrence ?? null;
  return {
    id: lesson.id,
    dayOfWeek: lesson.dayOfWeek,
    startMinutes: lesson.startMinutes,
    endMinutes: lesson.endMinutes,
    groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
    ...(lesson.exemptFromLunch === true ? { exempt: true } : {}),
    ...(dated || (recurrence !== null && recurrence !== 'ALL_WEEKS') ? { window: { startDate: lesson.startDate, endDate: lesson.endDate, recurrence } } : {}),
  };
}

/**
 * group -> the home classes that eat among the groups its pupils sit in, from the rosters: a class reaches itself, a teaching group the classes of its pupils, a half its
 * class. That is the engine's pairs (a pupil's groups, a class and its halves) read from the class's side, and all the arithmetic asks of them.
 */
export function classesOfGroups(
  rosters: Pick<Rosters, 'membersByGroup' | 'homeClassOf' | 'halfPairs'>,
  groupIds: Iterable<string>,
  eating: ReadonlySet<string>,
): Map<string, string[]> {
  const reach = new Map<string, Set<string>>();
  const add = (group: string, klass: string | null | undefined): void => {
    if (!klass || !eating.has(klass)) return;
    let set = reach.get(group);
    if (!set) reach.set(group, (set = new Set()));
    set.add(klass);
  };
  for (const group of groupIds) {
    add(group, group);
    for (const pupil of rosters.membersByGroup.get(group) ?? []) add(group, rosters.homeClassOf.get(pupil));
  }
  for (const [first, second] of rosters.halfPairs) {
    add(first, second);
    add(second, first);
  }
  return new Map([...reach].map(([group, classes]) => [group, [...classes]]));
}

export interface LunchBreakFacts {
  rule: ClassLunchRule;
  eating: ReadonlySet<string>;
  /**
   * The school's own hours (class-lunch.ts): the reservations of a class the engine reads for lunch (an undated UNAVAILABLE row of the class), the school's frames and the classes' years in NIOARIG. A
   * reservation of the whole window is the class not being here; the others narrow where a break may start, and the rule asks the engine's question with them.
   */
  reservations?: readonly ClassReservation[];
  frames?: readonly ClassFrame[];
  /** The school's servings (lunchsittningar): with the classes' years, when each class eats (class-lunch.ts). */
  servings?: readonly ClassServing[];
  spans?: ReadonlyMap<string, readonly [number, number]>;
  names: ReadonlyMap<string, string>;
  /** group -> the eating classes its pupils sit in (classesOfGroups). */
  reach: ReadonlyMap<string, readonly string[]>;
  locks: readonly WindowedLock[];
  /**
   * The lessons on the board that Generera does not keep (the ones it laid and nobody has taken over, and one written from a förläggning that nothing else keeps): no lock to the engine,
   * and part of the class's day all the same. Read by the board's question and by no other. Absent or empty: the two questions are one.
   */
  unkept?: readonly WindowedLock[];
  /**
   * The minutes after a group's lesson that a break may not start in (changeover.ts: the group's corridor), asked of every lock and of every landing by its first group, the lesson's own.
   * Absent: none, as a school that wrote no changeover.
   */
  corridorOfGroup?: (groupId: string) => number;
  /** The meals the school placed by hand: a meal with dates is `dated` (it pins its class's day and lies on nothing), as the gateway sends it, whole läsår, to the engine (the proxy's lunchPlacements). */
  meals: readonly PlacedMeal[];
  /** The entries the engine cuts the läsår by besides the locks and the landings above (CutEntry): what the caller read of the other weekdays and the posts, when the weekday asked has weeks of its own. */
  cut?: readonly CutEntry[];
  /**
   * The entries the BOARD's question cuts the läsår by besides those: the dated lessons of the other weekdays that Generera does not keep. A reader that holds only the weekday asked in `unkept`
   * names them here (lunch-break-reads.ts); one that holds the whole board in `unkept` has no need to.
   */
  unkeptCut?: readonly CutEntry[];
  /**
   * The läsår, for the cut: its days and the breaks that close its weeks. Read by the caller when something in the world has dates (a lesson or a meal) or a landing does; a world with
   * nothing dated has no need of it, and the rule asks it as a year without periods.
   */
  year?: { span: { startDate: string; endDate: string }; schoolDays?: SchoolDays };
}

export interface LunchBreakVerdict {
  classId: string;
  className: string;
  dayOfWeek: number;
  kind: ClassWithoutBreak['kind'];
  /** What takes part in a NO_BREAK that the locks do not cause alone (class-lunch.ts `causes`): `locked_closed`, `locked_declared` or `locked_closed_declared`. */
  causes?: string;
  /** What takes part, truthfully (class-lunch.ts `also`): `closed`, `declared` or `closed_declared`. */
  also?: string;
  /** Lessons of the odd weeks and of the even weeks are counted together in it (class-lunch.ts `bothWeeks`). */
  bothWeeks?: true;
  /** The period of the läsår it holds in and the first stretch of days of it (`periodStretches`: how many stretches), when the world has periods (the engine's own params of a refusal: withPeriodDates). */
  period?: number;
  periodFrom?: string;
  periodTo?: string;
  periodStretches?: number;
  /**
   * The school weeks the verdict holds in, counted from the week of the läsår's first day (YearPeriods.weekPeriods): every week of the period for a class that has no break as the world stands, and the weeks
   * the change takes the break from for one it introduces. What a probe holds the rule to the engine by, week by week. Not said to anyone.
   */
  weeks?: number[];
}

/** A world as one cut of the läsår has it: the periods and the arithmetic over them. */
interface Built {
  periods: YearPeriods | null;
  lunch: ClassLunch;
  /** The periods each landing runs in, as the cut makes them (absent: every period). */
  landingMasks: ReadonlyArray<readonly boolean[] | undefined>;
}

/** A landing: a lesson as it will stand, locked where it lands, and the weeks it runs in (absent: every week). */
export interface LunchLanding {
  id: string | null;
  groupIds: readonly string[];
  slot: SwapSlot;
  window?: LunchWindow;
}

/** The rule asked of landings, over one world. Built once per world: the index is the cost, and a question is cheap. */
export class LunchBreakRule {
  private readonly facts: LunchBreakFacts;
  /** The world as it stands, in its own cut (the cut of the windows of its locks and meals). */
  private readonly standing_: Built;
  /** The world after a change, in the cut of the locks that stay and the landings, by the change. */
  private readonly after = new Map<string, Built>();
  private board_: LunchBreakRule | undefined;
  /** Every class has its break on the board, and nothing on it is dated (introducedByProposal). */
  private boardWhole: boolean | undefined;

  /** The school's lunch: the window and the break, for the sentence that says which class lacks it. */
  get rule(): ClassLunchRule {
    return this.facts.rule;
  }

  constructor(facts: LunchBreakFacts) {
    this.facts = facts;
    this.standing_ = this.build([], new Set());
  }

  /** What the break may not start in after a lesson of these groups: its first group's corridor (changeover.ts), the lesson's own. */
  private corridorOfLock(groupIds: readonly string[]): { corridorMinutes?: number } {
    const minutes = groupIds[0] === undefined ? 0 : this.facts.corridorOfGroup?.(groupIds[0]) ?? 0;
    return minutes > 0 ? { corridorMinutes: minutes } : {};
  }

  /**
   * The world with these landings and without the locks that leave, in the cut of ITS windows: the periods the engine would cut the läsår into once the change is written, the masks of
   * every lock, meal and landing in them, and the arithmetic over them. A lock that leaves takes its window with it: a merge of two halves, which makes the weeks one period, is the
   * world of the merged lesson alone.
   */
  private build(landings: readonly LunchLanding[], leaving: ReadonlySet<string>): Built {
    const { facts } = this;
    const staying = facts.locks.filter((lock) => lock.id === undefined || !leaving.has(lock.id));
    // The entries of the cut, in the order their masks are read: the locks that stay, what lands, then the rest of what the engine is sent.
    const others = (facts.cut ?? []).filter((entry) => entry.id === undefined || !leaving.has(entry.id));
    const entries: HeldWindow[][] = [
      ...staying.map((lock) => [lock.window ?? OPEN]),
      ...landings.map((landing) => [landing.window ?? OPEN]),
      ...others.map((entry) => [...entry.windows]),
    ];
    const periods = facts.year !== undefined && entries.some((windows) => windows.some((window) => isDated(window))) ? yearPeriodsOf(facts.year.span, entries.map((windows) => windows.map(({ startDate, endDate }) => ({ startDate, endDate }))), facts.year.schoolDays) : null;
    const mask = (index: number): boolean[] | undefined => periods?.masks[index] ?? undefined;
    const locks = staying.map(({ window, ...lock }, index): LunchLock => {
      // The engine takes a lock of one parity out of a period that has no week of it (heldPeriodsOf), and reads a lock of either parity as the period's.
      const held = heldPeriodsOf(periods, mask(index), window?.recurrence);
      return { ...lock, ...this.corridorOfLock(lock.groupIds), ...(held ? { periods: held } : {}), ...parityOf(window) };
    });
    const landingMasks = landings.map((landing, index) => heldPeriodsOf(periods, mask(staying.length + index), landing.window?.recurrence));
    const arriving = landings.map((landing, index): LunchLock => {
      const held = landingMasks[index];
      return {
        ...(landing.id === null ? {} : { id: landing.id }),
        dayOfWeek: landing.slot.dayOfWeek,
        startMinutes: landing.slot.startMinutes,
        endMinutes: landing.slot.endMinutes,
        groupIds: landing.groupIds,
        ...this.corridorOfLock(landing.groupIds),
        ...(held ? { periods: held } : {}),
        ...parityOf(landing.window),
      };
    });
    const world: ClassLunchWorld = {
      rule: facts.rule,
      eating: facts.eating,
      sharing: facts.reach,
      locks: [...locks, ...arriving],
      meals: facts.meals,
      ...(periods ? { periodCount: periods.weeks.length } : {}),
      ...(facts.reservations ? { reservations: facts.reservations } : {}),
      ...(facts.frames ? { frames: facts.frames } : {}),
      ...(facts.servings ? { servings: facts.servings } : {}),
      ...(facts.spans ? { spans: facts.spans } : {}),
    };
    return { periods, lunch: new ClassLunch(world), landingMasks };
  }

  /** The classes that have no break, as the world stands: what the landings are measured against. */
  standing(): LunchBreakVerdict[] {
    return this.standing_.lunch.withoutBreak().map((entry) => this.verdictOf(entry, this.standing_.periods));
  }

  /** The same rule over every lesson on the board, built when first asked. It is this rule when every lesson is one Generera keeps. */
  private board(): LunchBreakRule {
    const { unkept = [], unkeptCut = [], ...facts } = this.facts;
    if (unkept.length === 0 && unkeptCut.length === 0) return this;
    return (this.board_ ??= new LunchBreakRule({ ...facts, locks: [...facts.locks, ...unkept], cut: [...(facts.cut ?? []), ...unkeptCut] }));
  }

  /** How many school weeks the week as it stands is cut into periods of: what a verdict's `weeks` are some of. 0 when it is not cut. */
  schoolWeeksOnBoard(): number {
    return this.board().standing_.periods?.weekPeriods.filter((period) => period !== null).length ?? 0;
  }

  /** The classes that have no break as the week stands, with every lesson on the board counted. */
  standingOnBoard(): LunchBreakVerdict[] {
    return this.board().standing();
  }

  /** What the lessons that land take from the week as it stands. A class that had no break on the board already is blamed for nothing ("låt stå"): the board does not lock up. */
  introducedOnBoard(landings: readonly LunchLanding[], leaving: ReadonlySet<string>): LunchBreakVerdict[] {
    return this.board().introducedBy(landings, leaving);
  }

  /**
   * What a proposal of the machine is held to: it takes no class's last break on the board, and none that Generera would be refused for. The second is asked only where it can find what the
   * first did not: a class with no break on the board is blamed for nothing by the first, though the locks may have left it one. With nothing dated, a board on which every class has its
   * break cannot hide one (the locks are some of the board's lessons).
   */
  introducedByProposal(landings: readonly LunchLanding[], leaving: ReadonlySet<string>): LunchBreakVerdict[] {
    const board = this.board();
    const found = board.introducedBy(landings, leaving);
    if (board === this || found.length > 0) return found;
    this.boardWhole ??= board.standing_.periods === null && board.standing().length === 0;
    if (this.boardWhole && landings.every(everyWeek)) return found;
    return this.introducedBy(landings, leaving);
  }

  /**
   * What the lessons that land introduce. `landings` are the lessons as they will stand (each locked where it lands, in the weeks it runs in), `leaving` the ids of the lessons that move:
   * they are gone from where they stood. Empty when the rule is no rule the engine reads (no lunch window, a window the engine refuses by name).
   *
   * A world with nothing dated is asked as it always was. Otherwise the question is asked of the WEEKS: what the engine says of each week of the läsår once the change is written (in the
   * periods the changed world has), against what it says of the week as it stands (in the periods it has now). The two cuts need not be the same: a lesson with weeks the world has not
   * made new periods, and a merge of two halves of a lesson, which takes their windows out and puts one in, makes longer ones. A class that had a break in a week and has none in it
   * is the change's, whatever the periods are called, and a class that had none is not blamed ("låt stå").
   */
  introducedBy(landings: readonly LunchLanding[], leaving: ReadonlySet<string>): LunchBreakVerdict[] {
    if (landings.every(everyWeek) && this.standing_.periods === null) {
      const arriving = landings.map((landing): LunchLock => ({
        ...(landing.id === null ? {} : { id: landing.id }),
        dayOfWeek: landing.slot.dayOfWeek,
        startMinutes: landing.slot.startMinutes,
        endMinutes: landing.slot.endMinutes,
        groupIds: landing.groupIds,
        ...this.corridorOfLock(landing.groupIds),
      }));
      return this.standing_.lunch.introducedBy(arriving, leaving).map((entry) => this.verdictOf(entry, null));
    }
    const key = JSON.stringify([landings.map((landing) => [landing.id, landing.groupIds, landing.slot, landing.window ?? null]), [...leaving].sort()]);
    let built = this.after.get(key);
    if (!built) {
      built = this.build(landings, leaving);
      this.after.set(key, built);
    }
    return this.introducedByWeeks(built, landings);
  }

  /** The weeks version of `introducedBy`: a (class, weekday, week) is the change's when the engine says something of it after and said something else of it before. */
  private introducedByWeeks(after: Built, landings: readonly LunchLanding[]): LunchBreakVerdict[] {
    const before = this.standing_;
    const found: ClassWithoutBreak[] = [];
    const seen = new Set<string>();
    const introducedWeeks = new Map<string, number[]>();
    const weeks = Math.max(before.periods?.weekPeriods.length ?? 0, after.periods?.weekPeriods.length ?? 0, 1);
    // The engine cuts the läsår by every entry it is sent, so a change that moves where the periods begin moves them for every class: another class's lock of the odd weeks can be taken out of a period, or put
    // back in one, by a lesson that is none of its own. Then the classes of the school are asked, not only those the landing reaches (the weekday is the landing's: its locks are what is held and read).
    const cutMoves = JSON.stringify(before.periods?.weekPeriods ?? null) !== JSON.stringify(after.periods?.weekPeriods ?? null);
    landings.forEach((landing, index) => {
      const day = landing.slot.dayOfWeek;
      for (const classId of cutMoves ? this.facts.eating : before.lunch.classesReached(landing.groupIds)) {
        for (let week = 0; week < weeks; week += 1) {
          // A week is asked after the change when it is a week of the changed world's cut, and before when it is one of the standing world's: a week of neither is no school week.
          const periodAfter = after.periods === null ? undefined : after.periods.weekPeriods[week] ?? null;
          if (periodAfter === null) continue;
          // The landing holds in the weeks of its own periods and in no other.
          const mask = after.landingMasks[index];
          if (mask !== undefined && periodAfter !== undefined && mask[periodAfter] !== true) continue;
          const detail = after.lunch.detailIn(classId, day, periodAfter);
          if (detail === null) continue;
          const { kind } = detail;
          const periodBefore = before.periods === null ? undefined : before.periods.weekPeriods[week] ?? null;
          const was = periodBefore === null ? null : before.lunch.verdictIn(classId, day, periodBefore);
          if (was === kind) continue;
          const id = `${classId}|${day}|${periodAfter ?? -1}|${kind}`;
          introducedWeeks.set(id, [...(introducedWeeks.get(id) ?? []), week]);
          if (seen.has(id)) continue;
          seen.add(id);
          found.push({ classId, dayOfWeek: day, ...detail, ...(periodAfter === undefined ? {} : { period: periodAfter }) });
        }
      }
    });
    return found
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.classId.localeCompare(b.classId) || (a.period ?? 0) - (b.period ?? 0) || a.kind.localeCompare(b.kind))
      .map((entry) => {
        const verdict = this.verdictOf(entry, after.periods);
        const weeks = introducedWeeks.get(`${entry.classId}|${entry.dayOfWeek}|${entry.period ?? -1}|${entry.kind}`);
        return weeks === undefined ? verdict : { ...verdict, weeks };
      });
  }

  private verdictOf(entry: ClassWithoutBreak, periods: YearPeriods | null): LunchBreakVerdict {
    const named = { classId: entry.classId, className: this.facts.names.get(entry.classId) ?? '', dayOfWeek: entry.dayOfWeek, kind: entry.kind, ...(entry.causes === undefined ? {} : { causes: entry.causes, also: entry.also }), ...(entry.bothWeeks ? { bothWeeks: true as const } : {}) };
    if (entry.period === undefined || periods === null) return named;
    const dated = withPeriodDates({ period: entry.period }, periods.stretches);
    const weeks = periods.weekPeriods.flatMap((period, week) => (period === entry.period ? [week] : []));
    return { ...named, period: entry.period, ...('periodFrom' in dated ? { periodFrom: dated.periodFrom, periodTo: dated.periodTo, periodStretches: dated.periodStretches } : {}), weeks };
  }
}

/** The years of the classes that eat, as the engine is sent them (the proxy's gradeSpanByGroup): from the pupils' home classes, in NIOARIG. Only needed when the school has a frame. */
function spansOfClasses(data: SwapData, eating: ReadonlySet<string>): Map<string, readonly [number, number]> {
  const spans = new Map<string, readonly [number, number]>();
  for (const classId of eating) {
    const span = toNioarigSpan(gradeSpanOf(data.rosters, [classId]), data.gradeNumbering);
    if (span !== null) spans.set(classId, [span.min, span.max]);
  }
  return spans;
}

/** Each group's corridor in the school's world (changeover.ts), computed when asked and kept; zero for a group with no known years or no frame with a changeover. */
function corridorsOfData(data: SwapData): (groupId: string) => number {
  const known = new Map<string, number>();
  const any = data.frames.some((frame) => (frame.changeover ?? 0) > 0);
  return (groupId) => {
    if (!any) return 0;
    let minutes = known.get(groupId);
    if (minutes === undefined) {
      const span = toNioarigSpan(gradeSpanOf(data.rosters, [groupId]), data.gradeNumbering);
      minutes = corridorOfSpan(data.frames, span ? [span.min, span.max] : null);
      known.set(groupId, minutes);
    }
    return minutes;
  };
}

/** The engine's lunch refusal for a school's world, or null when the school has no lunch rule the engine would read, or no class that eats. */
export function lunchBreakRuleOfData(data: SwapData): LunchBreakRule | null {
  if (data.lunch === null) return null;
  const eating = new Set(data.groups.filter((group) => group.kind === 'CLASS' && group.halfOfId === null).map((group) => group.id));
  if (eating.size === 0) return null;
  const rule = { startMinutes: data.lunch.start, endMinutes: data.lunch.end, minutes: data.lunch.minutes };
  return new LunchBreakRule({
    rule,
    eating,
    // The snapshot holds the undated UNAVAILABLE rows only (readSwapData); the engine reads those of a class (STUDENT_GROUP) for lunch, and no other kind.
    reservations: data.constraints.flatMap((row) =>
      row.resourceType === 'STUDENT_GROUP' && row.studentGroupId !== null && eating.has(row.studentGroupId) ? [{ classId: row.studentGroupId, dayOfWeek: row.dayOfWeek, startMinutes: row.startMinutes, endMinutes: row.endMinutes }] : [],
    ),
    // The ramtider, and the classes' years in NIOARIG as every school-wide span is stated: which frames reach a class.
    frames: data.frames.map((frame): ClassFrame => ({ minGrade: frame.min, maxGrade: frame.max, dayOfWeek: frame.day, startMinutes: frame.start, endMinutes: frame.end })),
    servings: data.servings.map((serving): ClassServing => ({ minGrade: serving.min, maxGrade: serving.max, dayOfWeek: serving.day, startMinutes: serving.start, endMinutes: serving.end })),
    spans: data.frames.length === 0 && data.servings.length === 0 ? new Map() : spansOfClasses(data, eating),
    names: new Map(data.groups.map((group) => [group.id, group.name])),
    corridorOfGroup: corridorsOfData(data),
    reach: classesOfGroups(data.rosters, data.groups.map((group) => group.id), eating),
    // The lessons Generera keeps, and the förläggningar with a room, which are locks of their own whether a lesson stands for them or not (placement-locks.ts).
    locks: [
      ...data.lessons.flatMap((lesson) => {
        const lock = lockOf(lesson);
        return lock === null ? [] : [lock];
      }),
      ...data.placementLocks,
    ],
    // The rest of the board (the snapshot holds the lessons that are not parked).
    unkept: data.lessons.flatMap((lesson) => (lockOf(lesson) === null ? [standingLockOf(lesson)] : [])),
    // A meal the school placed is read as the engine reads it, whatever its dates: the gateway sends every hand-placed meal for the whole läsår and without periods (the proxy's lunchPlacements), so it pins
    // its class's day in every period and a lock that lies on it is refused in every period the lock runs in.
    meals: data.sittings.flatMap((sitting) =>
      sitting.placed === true ? [{ groupId: sitting.studentGroupId, dayOfWeek: sitting.dayOfWeek, startMinutes: sitting.startMinutes }] : [],
    ),
    // The posts the school has dated cut the läsår as the locks do (the engine is sent both): their windows, and nothing of what they ask.
    cut: data.posts.flatMap((post) => (post.window !== undefined ? [{ windows: [post.window] }] : [])),
    // The läsår, for the cut: read by readSwapData when a lesson or a meal of the world has dates (a world with none asks as a year without periods).
    ...(data.year ? { year: { span: { startDate: data.year.startDate, endDate: data.year.endDate }, ...(data.year.schoolDays ? { schoolDays: data.year.schoolDays } : {}) } } : {}),
  });
}

/**
 * The classes that have no break already, over the locked lessons the school has, among those the given lessons reach: said to the schemaläggare before a fill lays anything, so
 * that a fill is never silent about a week the engine would refuse before it. They are not the fill's doing and the rule does not hold the bricks of that class and day off
 * (a landing is refused only for a break it takes).
 */
export function classesWithoutBreakAmong(data: SwapData, lessons: readonly Pick<SwapLesson, 'studentGroupId' | 'extraGroupIds'>[]): Array<{ className: string; dayOfWeek: number; also?: string; periodFrom?: string; periodTo?: string; periodStretches?: number }> {
  const rule = lunchBreakRuleOfData(data);
  if (rule === null) return [];
  const eating = new Set(data.groups.filter((group) => group.kind === 'CLASS' && group.halfOfId === null).map((group) => group.id));
  const reach = classesOfGroups(data.rosters, lessons.flatMap((lesson) => [lesson.studentGroupId, ...lesson.extraGroupIds]), eating);
  const reached = new Set([...reach.values()].flat());
  return rule
    .standing()
    .filter((entry) => reached.has(entry.classId))
    .map((entry) => ({ className: entry.className, dayOfWeek: entry.dayOfWeek, ...(entry.also ? { also: entry.also } : {}), ...(entry.periodFrom ? { periodFrom: entry.periodFrom, periodTo: entry.periodTo, periodStretches: entry.periodStretches } : {}) }));
}
