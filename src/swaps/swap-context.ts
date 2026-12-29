import { toNioarigSpan } from '../common/grade-numbering';
import { classesOf } from '../common/lesson-posts';
import { pairsOf, rowsBeside, ruledWeeksOf, teachingLessonOfRow, type PlacedRows, type PlacementLock, type RowResource, type RuledWeek } from '../common/placement-locks';
import { hasDistributionRule, type DistributionRule } from '../common/subject-distribution';
import { NO_TEACHER_DAY_RULE, type TeacherDayRule, type TeachingLesson } from '../common/teacher-day';
import { teacherTimesWorsened, type ClosedTime, type TeacherTimesLesson, type TeacherTimesRule, type TeacherTimesWorse } from '../common/teacher-times';
import { distributionWorsened, holdsTeacherDay, teacherDayWorsened, type DistributionWorse, type TeacherDayWorse } from '../common/week-rules';
import { pupilCohortsOf, lockMarginOf } from '../optimization/pupil-cohorts';
import { gradeSpanOf } from '../optimization/room-eligibility';
import type { OtherSchoolHold } from '../optimization/other-school-holds';
import { meetOnlyInClosedWeeks, type ClosedWeeks } from '../calendar/school-weeks';
import { capWeeksFor, capWeeksOfYear, dayCapPassed, type CapLesson, type CapWeek } from '../calendar/board-day-cap';
import { askedStretchesOf, asksALessonBefore, firstAskedEnd, lessonBeforeLost, liesBefore, runsEveryWeek, type AskedStretch } from '../calendar/board-rast-before';
import { rastBlocksOf, rastHit, rastTaken, type RastBlock } from '../calendar/board-rasts';
import { boardCodeOf, indexSittings, type BoardFacts } from './board-rules';
import { corridorOfSpan, marginPastTheDay } from './changeover';
import { lunchBreakRuleOfData, type LunchBreakRule } from './lunch-break';
import { frameWindow, type GapConstraint, type GapSpan } from './swap-gaps';
import { buildSoftMeasure, type SoftMeasure } from './swap-soft';
import type { SwapData } from './swap-snapshot';
import { buildUnits, weeksMeet } from './swap-units';
import type {
  ExternalTouch,
  HardCode,
  SwapLesson,
  SwapMove,
  SwapSlot,
  SwapUnit,
} from './swap-types';

/*
 * THE SEARCH'S WORLD: the snapshot, indexed.
 *
 * Built once per request from SwapData. It answers the three questions the
 * search asks without touching the database:
 *
 *   mayStand   a necessary condition for a unit at a slot (the prune)
 *   soft       what a set of moves costs (swap-soft.ts)
 *   board      the hard kinds the clash rule does not hold but the grid paints
 *              red and the generator keeps — ramtider, the class's meal, a
 *              weekly rule on årskurser, another school's hold — as a verdict
 *
 * The clash rule itself is NOT here. It is MasterLessonsService.findConflicts,
 * called by the service on the survivors; this file only prunes with the
 * parts of it that are a plain overlap, which is a subset by construction.
 */

const overlaps = (a0: number, a1: number, b0: number, b1: number): boolean => a0 < b1 && b0 < a1;

const holdMinutes = (time: string): number => {
  const [h, m] = time.split(':');
  return Number(h) * 60 + Number(m);
};

/** A förläggning as the prune holds it against a landing: its weeks, and the pupils' own minutes its post writes before and after. */
interface PlacedRow {
  row: PlacementLock;
  recurrence: SwapLesson['recurrence'];
  startDate: string | null;
  endDate: string | null;
  buffer: { before: number; after: number };
}

/** A förläggning a landing lands on (SwapContext.rowsInTheWay): what the two share, the heaviest, and whether they share no minute. */
export interface RowInTheWay {
  row: PlacementLock;
  resource: RowResource;
  near: boolean;
}

/** What stands in a landing's way (SwapContext.inTheWay). */
export interface InTheWay {
  /** The lessons that hold its teacher, room or class at the new time, each once. */
  lessons: SwapLesson[];
  /** The weekly rows that close its teacher, room or class there: the resource each closes. */
  closures: Array<'TEACHER' | 'ROOM' | 'GROUP'>;
}

export interface Landing {
  lesson: SwapLesson;
  to: SwapSlot;
}

/** What the landings make worse of a post's ämnesfördelning, a teacher's day (common/week-rules.ts) or their lunch and rest (common/teacher-times.ts), by the board's code for it. */
export type WeekRuleBreach =
  | { code: 'DISTRIBUTION'; groupId: string; subjectId: string; worse: DistributionWorse }
  | { code: 'TEACHER_DAY_MINUTES'; teacherId: string; worse: Extract<TeacherDayWorse, { kind: 'DAILY_CAP' }> }
  | { code: 'TEACHER_DAYS'; teacherId: string; worse: Extract<TeacherDayWorse, { kind: 'WORK_DAYS' }> }
  | { code: 'TEACHER_LUNCH'; teacherId: string; worse: Extract<TeacherTimesWorse, { kind: 'LUNCH' }> }
  | { code: 'TEACHER_DAILY_REST'; teacherId: string; worse: Extract<TeacherTimesWorse, { kind: 'REST' }> };

/** The flat params a breach is said with. The days a week are a limit of the teacher's post (HR data): no figure of it, for any reader. The others are the work rule's, which every member of staff reads. */
export const weekRuleParams = (breach: WeekRuleBreach): Record<string, number> => {
  if (breach.code === 'TEACHER_DAY_MINUTES') return { cap: breach.worse.cap };
  if (breach.code === 'TEACHER_LUNCH') return { minutes: breach.worse.minutes };
  return breach.code === 'TEACHER_DAILY_REST' ? { minutes: breach.worse.min } : {};
};

/** A group whose day the landings leave without a lesson before a rast that asks for one (board-rast-before.ts). */
export interface RastBeforeBreach {
  groupId: string;
  dayOfWeek: number;
  rast: string;
}

/** A breach and the stretch that wants a lesson: what a repair needs to know where to put one (board-fill/fill-rast.ts). */
export interface RastLoss extends RastBeforeBreach {
  stretch: AskedStretch;
}

/** A lesson and where it goes, as much of it as the week's rules read: the board's landing, or a lesson a write has laid. */
export interface WeekLanding {
  lesson: Pick<SwapLesson, 'id' | 'teacherId' | 'coTeacherId' | 'studentGroupId' | 'extraGroupIds' | 'subjectId' | 'recurrence' | 'startDate' | 'endDate'>;
  to: SwapSlot;
}

/** The posts with a distribution rule and the teachers with a hard limit of their day or a lunch or rest, and the lessons each of them has standing. */
interface WeekFacts {
  posts: Map<string, { rule: DistributionRule; lessons: TeachingLesson[] }>;
  teachers: Map<string, { rule: TeacherDayRule; times: TeacherTimesRule | null; closed: ClosedTime[]; lessons: TeacherTimesLesson[] }>;
}

/** A group whose day the landings bring past "Max lektioner per dag", and how many it would hold. */
export interface DayCapBreach {
  groupId: string;
  dayOfWeek: number;
  count: number;
  cap: number;
}

export class SwapContext {
  readonly unitOf: ReadonlyMap<string, SwapUnit>;
  readonly soft: SoftMeasure;
  readonly lessonById: ReadonlyMap<string, SwapLesson>;
  private readonly byTeacherDay = new Map<string, SwapLesson[]>();
  private readonly byRoomDay = new Map<string, SwapLesson[]>();
  private readonly byGroupDay = new Map<string, SwapLesson[]>();
  private readonly buffer = new Map<string, { before: number; after: number }>();
  private readonly spans = new Map<string, GapSpan>();
  /**
   * group -> the minutes its lessons need after them (changeover.ts: `FrameTimes.changeoverMinutes`, the widest over the frames its years touch). A group with no
   * corridor, and a group whose years are unknown, are not in it. Held for the teacher and the pupils, as the engine holds it; NOT for the room (the engine pads no room).
   */
  private readonly corridors = new Map<string, number>();
  private readonly sittings: Map<string, SwapData['sittings'][number][]>;
  /** What FRAME, LUNCH and GRADE_RULE are judged on (board-rules.ts, the judge G5 asks too). */
  private readonly board: BoardFacts;
  private readonly holdsByResource = new Map<string, OtherSchoolHold[]>();
  /** `years|weekday` -> the rasts those years may not be taught in (board-rasts.ts), made when first asked. */
  private readonly rastBlocks = new Map<string, RastBlock[]>();
  /** `group|weekday` -> the förläggningar: the engine counts each as a lesson of the day, so the day cap does too. */
  private readonly rowsByGroupDay = new Map<string, Array<CapLesson & { id: string }>>();
  /** The förläggningar no lesson of their weekday stands for (common/placement-locks.ts rowsBeside), with their weeks and their pupils' own minutes: a proposal lands on none of them. */
  private readonly placedByDay = new Map<number, PlacedRow[]>();
  /** The rows a lesson is written from: none of them stands beside a lesson that is itself written from one (rowsBeside). */
  private readonly writtenRows: ReadonlySet<string>;
  /** The weeks the rules of a week and a day are held in, for a change of these lessons (common/placement-locks.ts ruledWeeksOf). */
  private readonly weeksOf: (changed?: Iterable<string | null>) => readonly RuledWeek[];
  private capWeeksOfTheYear: readonly CapWeek[] | null | undefined;
  /** Made when first asked; null at a school with no rule of either kind, which then pays nothing for them. */
  private readonly weekFactsByWeek = new Map<RuledWeek['key'], WeekFacts | null>();
  /** Whether any rast asks for a lesson before it: without one nothing of that is asked. */
  private readonly asksBefore: boolean;
  /** `years|weekday` -> what the rasts ask of those years' day, made when first asked. */
  private readonly stretches = new Map<string, AskedStretch[]>();
  /** By week: `group|weekday` -> every lesson and förläggning the week holds there; made when first asked. */
  private readonly groupDays = new Map<string, Map<string, TeachingLesson[]>>();
  /** The relation of pupils as the rosters give it, for the rast rule: made when first asked, at a school where the prune keeps none (`sharing`). */
  private pupilSharing: Map<string, string[]> | null = null;
  /** The pairs the halves add to it (class-halves.ts), and the year's classes: of the same rule, made with it. */
  private halfSharing: Map<string, string[]> | null = null;
  private classIds: ReadonlySet<string> | null = null;
  /** `group` -> the group and every group that holds a pupil of it, made when first asked. */
  private readonly sharerSets = new Map<string, ReadonlySet<string>>();
  /** `week|group`, by weekday -> what stands there of the group and of those that share its pupils, each lesson once; made when first asked. */
  private readonly sharedDays = new Map<string, TeachingLesson[][]>();
  /** The earliest a rast that asks for a lesson before it ends: a move that lands before it and takes nothing away loses none. */
  private readonly firstAskedEnd: number;
  private readonly gapConstraints: GapConstraint[];
  /** The lessons the school plans that stand nowhere yet (the constructor's `unplaced`). */
  private readonly unplacedIds: ReadonlySet<string>;
  /** The weeks of the läsår in which no lesson is written (jullov): two lessons that meet only in them are no double booking. */
  private readonly closedWeeks: ClosedWeeks | null;
  /** The rooms the school lets hold several lessons at once (Placeringsregel 3): whether one more fits is the judge's count, not the prune's. */
  private readonly sharedRooms: ReadonlySet<string>;
  /**
   * group -> the groups that hold a pupil of it, or null at a school with a
   * replacing group. A class and a teaching group cut across it (språkval,
   * elevens val) clash when they share a pupil, and the clash rule says so; the
   * prune says it too, so that the judge is not asked about every slot a block
   * stands in. With a replacing group the rule lets a replaced pupil be
   * elsewhere (common/replacing-groups.ts), so the plain relation could refuse
   * what the rule allows: there the prune keeps to the groups themselves.
   */
  private readonly sharing: ReadonlyMap<string, readonly string[]> | null;
  /**
   * The class's break, asked of a landing as a proposal of the machine asks it (lunch-break.ts `introducedByProposal`): null at a school with no lunch rule. Every lesson of the world
   * counts, and a lesson that lands is one Generera keeps.
   */
  private readonly lunchRule: LunchBreakRule | null;

  /**
   * `unplaced`: lessons that are in the school's plan but stand nowhere yet (E3: a brick the schemaläggare asks the possible times
   * of). They belong to the pupils' cohorts, the teacher's week and the post's distribution, and each is a unit of its own, but they
   * occupy nothing and count for nothing until a move lays them somewhere: the figures before a move are the school without them.
   * Their `dayOfWeek`/`startMinutes`/`endMinutes` are a placeholder nothing reads.
   */
  constructor(
    readonly data: SwapData,
    options: {
      unplaced?: readonly SwapLesson[];
      /**
       * The läsår's closed weeks (school-weeks.ts readClosedWeeks), for the reader that must say what the judge says: findConflicts
       * does not count two lessons that meet only in a week no one sits (a jullov) as a double booking. Absent: every shared week
       * counts, as it did (the swap search keeps its prune a subset of the judge's, which is looser here and never stricter).
       */
      closedWeeks?: ClosedWeeks | null;
      /**
       * The rooms that may hold several lessons together while their pupils fit the seats (shared-rooms.ts, only when the school
       * holds the rule on). findConflicts counts the pupils and does not call such a room taken, so the prune must not hold a lesson
       * in one against another lesson of the room: the judge is asked, and it counts.
       */
      sharedRooms?: ReadonlySet<string>;
    } = {},
  ) {
    this.closedWeeks = options.closedWeeks ?? null;
    this.weeksOf = ruledWeeksOf(pairsOf(data.countedByRow, data.apart));
    this.asksBefore = asksALessonBefore(data.rasts);
    this.firstAskedEnd = firstAskedEnd(data.rasts);
    this.sharedRooms = options.sharedRooms ?? new Set();
    const unplaced = options.unplaced ?? [];
    const everyLesson = [...data.lessons, ...unplaced];
    this.lessonById = new Map(everyLesson.map((lesson) => [lesson.id, lesson]));

    // Pupil buffers per (group, subject), then the widest over a lesson's groups.
    const buffers = new Map<string, { before: number; after: number }>();
    for (const post of data.posts) {
      if (post.minutesBefore === 0 && post.minutesAfter === 0) continue;
      buffers.set(`${post.studentGroupId}:${post.subjectId}`, { before: post.minutesBefore, after: post.minutesAfter });
    }
    for (const lesson of everyLesson) {
      let before = 0;
      let after = 0;
      for (const groupId of [lesson.studentGroupId, ...lesson.extraGroupIds]) {
        const row = buffers.get(`${groupId}:${lesson.subjectId}`);
        if (!row) continue;
        before = Math.max(before, row.before);
        after = Math.max(after, row.after);
      }
      if (before > 0 || after > 0) this.buffer.set(lesson.id, { before, after });
    }

    // Indices of who stands where.
    const push = (map: Map<string, SwapLesson[]>, key: string, lesson: SwapLesson) => {
      const list = map.get(key);
      if (list) list.push(lesson);
      else map.set(key, [lesson]);
    };
    for (const lesson of data.lessons) {
      for (const teacherId of [lesson.teacherId, lesson.coTeacherId]) {
        if (teacherId !== null) push(this.byTeacherDay, `${teacherId}|${lesson.dayOfWeek}`, lesson);
      }
      if (lesson.roomId !== null) push(this.byRoomDay, `${lesson.roomId}|${lesson.dayOfWeek}`, lesson);
      for (const groupId of [lesson.studentGroupId, ...lesson.extraGroupIds]) {
        push(this.byGroupDay, `${groupId}|${lesson.dayOfWeek}`, lesson);
      }
    }

    const placed: PlacedRows = { placements: data.placementLocks, countedByRow: data.countedByRow ?? new Map() };
    this.writtenRows = new Set(placed.countedByRow.values());
    for (const day of new Set(data.placementLocks.map((row) => row.dayOfWeek))) {
      this.placedByDay.set(
        day,
        rowsBeside(placed, day, null, data.lessons.filter((lesson) => lesson.dayOfWeek === day)).map((row) => ({
          row,
          recurrence: row.window?.recurrence ?? 'ALL_WEEKS',
          startDate: row.window?.startDate ?? null,
          endDate: row.window?.endDate ?? null,
          buffer: buffers.get(`${row.groupIds[0]}:${row.subjectId}`) ?? { before: 0, after: 0 },
        })),
      );
    }

    for (const row of data.maxLessonsPerDay == null ? [] : data.placementLocks) {
      const recurrence = row.window?.recurrence ?? 'ALL_WEEKS';
      for (const groupId of row.groupIds) {
        const key = `${groupId}|${row.dayOfWeek}`;
        const list = this.rowsByGroupDay.get(key) ?? [];
        list.push({ id: row.id, startDate: row.window?.startDate ?? null, endDate: row.window?.endDate ?? null, recurrence });
        this.rowsByGroupDay.set(key, list);
      }
    }

    // A group's years, in NIOARIG, as every school-wide span is stated.
    for (const group of data.groups) {
      const span = toNioarigSpan(gradeSpanOf(data.rosters, [group.id]), data.gradeNumbering);
      if (span) {
        this.spans.set(group.id, [span.min, span.max]);
        const corridor = corridorOfSpan(data.frames, [span.min, span.max]);
        if (corridor > 0) this.corridors.set(group.id, corridor);
      }
    }
    this.sittings = indexSittings(data.sittings);
    this.board = {
      frames: data.frames,
      sittings: this.sittings,
      gradeRules: data.constraints.filter((row) => row.resourceType === 'GRADE_LEVEL'),
      spans: this.spans,
    };
    for (const hold of data.holds) {
      const key = `${hold.resourceKind}|${hold.resourceId}`;
      const list = this.holdsByResource.get(key);
      if (list) list.push(hold);
      else this.holdsByResource.set(key, [hold]);
    }
    this.gapConstraints = data.constraints.flatMap((row): GapConstraint[] =>
      (row.resourceType === 'STUDENT_GROUP' || row.resourceType === 'GRADE_LEVEL') && row.endMinutes > row.startMinutes
        ? [
            {
              kind: row.resourceType,
              group: row.studentGroupId,
              min: row.minGradeLevel,
              max: row.maxGradeLevel,
              day: row.dayOfWeek,
              start: row.startMinutes,
              end: row.endMinutes,
            },
          ]
        : [],
    );

    this.sharing = data.groups.some((group) => group.replacesSubjectId !== null) ? null : sharingOf(data);
    this.lunchRule = lunchBreakRuleOfData(data);

    // Units: what the school laid beside what.
    const blockOfPost = new Map(data.posts.map((post) => [`${post.studentGroupId}:${post.subjectId}`, post.blockId]));
    const sameTimes = new Map(data.blocks.map((block) => [block.id, block.sameTimesAsBlockId]));
    const groupFacts = new Map(
      data.groups.map((group) => [group.id, { halfOfId: group.halfOfId, replacesSubjectId: group.replacesSubjectId }]),
    );
    const placedUnits = buildUnits(data.lessons, {
      blockOf: (lesson) => blockOfPost.get(`${lesson.studentGroupId}:${lesson.subjectId}`) ?? null,
      sameTimesOf: (blockId) => sameTimes.get(blockId) ?? null,
      groupFacts,
      sharesPupils: (a, b) => {
        const members = data.rosters.membersByGroup.get(a);
        const other = data.rosters.membersByGroup.get(b);
        if (!members || !other) return false;
        for (const id of members) if (other.has(id)) return true;
        return false;
      },
    });
    this.unitOf = new Map([
      ...placedUnits,
      ...unplaced.map((lesson): [string, SwapUnit] => [
        lesson.id,
        { id: lesson.id, members: [lesson], links: [], slot: { dayOfWeek: lesson.dayOfWeek, startMinutes: lesson.startMinutes, endMinutes: lesson.endMinutes }, locked: false },
      ]),
    ]);
    this.unplacedIds = new Set(unplaced.map((lesson) => lesson.id));

    this.soft = this.softMeasure();
  }


  /** The cohorts, the margins and the rules behind the figures (swap-soft.ts). */
  private softMeasure(): SoftMeasure {
    const { data } = this;
    const lessons = [...this.lessonById.values()];
    const classes = new Set(data.groups.filter((group) => group.kind === 'CLASS').map((group) => group.id));
    const homeOf = new Map<string, string>();
    for (const row of data.rosters.homeMembers) {
      if (row.studentGroupId && classes.has(row.studentGroupId)) homeOf.set(row.id, row.studentGroupId);
    }
    // Every placed lesson is a "lock" to the cohort builder: pupils booked alike
    // are the pupils who sit the same lessons, by the report's own rule.
    const cohorts = pupilCohortsOf({
      homeOf,
      groupsOf: data.rosters.groupsByStudent,
      groups: data.groups,
      derivedKeys: [],
      locks: lessons.map((lesson) => ({
        id: lesson.id,
        groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
        subjectId: lesson.subjectId,
        pupilIds: lesson.studentIds,
      })),
    });
    const margins = new Map<string, { before: number; after: number }>();
    const rows = new Map(
      data.posts.map((post) => [
        `${post.studentGroupId}:${post.subjectId}`,
        { minutesBefore: post.minutesBefore, minutesAfter: post.minutesAfter },
      ]),
    );
    for (const lesson of lessons) {
      const margin = lockMarginOf(rows, {
        groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
        subjectId: lesson.subjectId,
      });
      if (margin) margins.set(lesson.id, { before: margin.minutesBefore, after: margin.minutesAfter });
    }
    return buildSoftMeasure({
      lessons,
      absent: this.unplacedIds,
      cohorts: cohorts.map((cohort) => ({
        pupils: cohort.pupils,
        lessonIds: new Set(cohort.fixedLessonIds),
        groups: cohort.groupIds,
      })),
      margins,
      spans: this.spans,
      constraints: this.gapConstraints,
      frames: data.frames,
      lunch: data.lunch,
      teacherRules: data.teacherRules,
      distribution: new Map(
        data.posts
          .filter((post) => hasDistributionRule(post.distribution))
          .map((post) => [`${post.studentGroupId}:${post.subjectId}`, post.distribution]),
      ),
    });
  }

  /** A unit's members laid at a slot, each keeping its own length. */
  landingsOf(unit: SwapUnit, to: SwapSlot): Landing[] {
    return unit.members.map((lesson) => ({
      lesson,
      to: {
        dayOfWeek: to.dayOfWeek,
        startMinutes: to.startMinutes,
        endMinutes: to.startMinutes + (lesson.endMinutes - lesson.startMinutes),
      },
    }));
  }

  // ---------------------------------------------------------------------------
  // The prune: teacher, room, class and the weekly rows, a plain overlap each.
  // ---------------------------------------------------------------------------

  /**
   * Whether `unit` may stand at `to`, the lessons in `vacating` gone. Every
   * test is one the clash rule makes too (findConflicts: same teacher, same
   * room, same class, the weekly rows), so a "no" is a "no" from the judge as
   * well; a "yes" is not a verdict. The board's kinds below are the verdict.
   */
  mayStand(unit: SwapUnit, to: SwapSlot, vacating: ReadonlySet<string>): boolean {
    // The lessons that move are gone from where they stood: the ones that vacate, and the unit's own members.
    const leaving = this.lunchRule === null ? vacating : new Set([...vacating, ...unit.members.map((member) => member.id)]);
    for (const landing of this.landingsOf(unit, to)) {
      if (!this.freeOfLessons(landing, vacating)) return false;
      if (this.pastTheDay(landing)) return false;
      // The day maximum is the whole move's: a chain takes lessons off the day this one lands on, and every chain the prune lets through is asked as one move (boardVerdict).
      if (this.boardRefusal(landing, leaving, false, false) !== null) return false;
    }
    return true;
  }

  /**
   * Whether the lesson's own margins would cross the engine's day there (changeover.ts marginPastTheDay): the judge refuses such a move, so the search proposes none.
   * Public for the planner of *Lägg det som går* (fill-plan.ts), which lays through `probeAt` and not through `mayStand`.
   */
  pastTheDay({ lesson, to }: Landing): boolean {
    const own = this.buffer.get(lesson.id);
    return marginPastTheDay(to, { before: own?.before ?? 0, after: own?.after ?? 0, corridor: this.corridorOf(lesson) }) > 0;
  }

  /** The minutes a group's lessons need after them (changeover.ts), none for a school with none: the engine reads the requirement's group. */
  corridorOfGroup(groupId: string): number {
    return this.corridors.get(groupId) ?? 0;
  }

  private corridorOf(lesson: SwapLesson): number {
    return this.corridorOfGroup(lesson.studentGroupId);
  }

  /**
   * Whether the lesson at `to` and another lesson stand closer than their corridors allow, or overlap: the plain overlap, with the corridor of each lesson
   * added after its end (the teacher's interval in the engine; a room's is the lesson alone). A school with no corridor reads the plain overlap, as before.
   */
  private standsInCorridorOf(lesson: SwapLesson, to: SwapSlot, other: SwapLesson): boolean {
    return overlaps(to.startMinutes, to.endMinutes + this.corridorOf(lesson), other.startMinutes, other.endMinutes + this.corridorOf(other));
  }

  private freeOfLessons(landing: Landing, vacating: ReadonlySet<string>): boolean {
    const way = this.inTheWay(landing, vacating, true);
    return way.lessons.length === 0 && way.closures.length === 0;
  }

  /**
   * What stands in a landing's way: the lessons that hold its teacher, its room or its class (the pupils' own minutes before and
   * after counted) at the new time, and the weekly rows that close one of them. The one body of the prune: `mayStand` asks
   * whether it is empty, and the possible times (E3) ask what it holds, so the two can never disagree about a plain overlap.
   * `firstOnly` stops at the first hit, which is all the prune needs.
   */
  inTheWay({ lesson, to }: Landing, vacating: ReadonlySet<string>, firstOnly = false): InTheWay {
    const way: InTheWay = { lessons: [], closures: [] };
    const seen = new Set<string>();
    const hit = (other: SwapLesson): boolean => {
      if (!seen.has(other.id)) {
        seen.add(other.id);
        way.lessons.push(other);
      }
      return firstOnly;
    };
    const day = to.dayOfWeek;
    const closed = this.closedWeeks;
    const meets = (other: SwapLesson) =>
      !vacating.has(other.id) &&
      other.id !== lesson.id &&
      weeksMeet(lesson, other) &&
      !(closed !== null && meetOnlyInClosedWeeks(lesson, other, closed, day));
    for (const teacherId of [lesson.teacherId, lesson.coTeacherId]) {
      if (teacherId === null) continue;
      for (const other of this.byTeacherDay.get(`${teacherId}|${day}`) ?? []) {
        if (meets(other) && this.standsInCorridorOf(lesson, to, other) && hit(other)) return way;
      }
    }
    if (lesson.roomId !== null && !this.sharedRooms.has(lesson.roomId)) {
      for (const other of this.byRoomDay.get(`${lesson.roomId}|${day}`) ?? []) {
        if (meets(other) && overlaps(to.startMinutes, to.endMinutes, other.startMinutes, other.endMinutes) && hit(other)) return way;
      }
    }
    const own = this.buffer.get(lesson.id);
    const pupilStart = to.startMinutes - (own?.before ?? 0);
    // The corridor is added to the pupils' own minutes after, not taken as the widest of the two (changeover.ts).
    const pupilEnd = to.endMinutes + (own?.after ?? 0) + this.corridorOf(lesson);
    const sharing = this.sharing;
    for (const groupId of [lesson.studentGroupId, ...lesson.extraGroupIds]) {
      for (const sharedWith of sharing ? [groupId, ...(sharing.get(groupId) ?? [])] : [groupId]) {
        for (const other of this.byGroupDay.get(`${sharedWith}|${day}`) ?? []) {
          if (!meets(other)) continue;
          const theirs = this.buffer.get(other.id);
          if (
            overlaps(
              pupilStart,
              pupilEnd,
              other.startMinutes - (theirs?.before ?? 0),
              other.endMinutes + (theirs?.after ?? 0) + this.corridorOf(other),
            ) &&
            hit(other)
          ) {
            return way;
          }
        }
      }
    }
    // The weekly rows the clash rule reads: the lesson's teachers, room and classes.
    const groups = [lesson.studentGroupId, ...lesson.extraGroupIds];
    for (const row of this.data.constraints) {
      if (row.dayOfWeek !== day) continue;
      const resource =
        row.resourceType === 'TEACHER' && row.userId !== null && (row.userId === lesson.teacherId || row.userId === lesson.coTeacherId)
          ? 'TEACHER'
          : row.resourceType === 'ROOM' && lesson.roomId !== null && row.roomId === lesson.roomId
            ? 'ROOM'
            : row.resourceType === 'STUDENT_GROUP' && row.studentGroupId !== null && groups.includes(row.studentGroupId)
              ? 'GROUP'
              : null;
      if (resource !== null && overlaps(to.startMinutes, to.endMinutes, row.startMinutes, row.endMinutes)) {
        way.closures.push(resource);
        if (firstOnly) return way;
      }
    }
    return way;
  }

  /**
   * The förläggningar a landing lands on (L2e): a row of the weekday that no lesson stands for, that holds the lesson's teacher, its room or its pupils at once, by the plain overlaps `inTheWay`
   * makes of a lesson (the corridor and the pupils' own minutes counted, a room several lessons may share left to the judge). A lesson written from a förläggning meets only the rows nothing is written from (rowsBeside).
   *
   * `kept`: what a person's own change is told, of a lesson Generera keeps. The engine lays no changeover between such a lesson and a förläggning with a room (both are fixed), so none is asked
   * then; a row it is sent as a pinned lesson (no room, a block's) is padded as a lesson is. A proposal of the machine's asks the changeover of every row.
   */
  rowsInTheWay({ lesson, to }: Landing, kept = false): RowInTheWay[] {
    const rows = this.placedByDay.get(to.dayOfWeek);
    if (rows === undefined) return [];
    const closed = this.closedWeeks;
    const written = this.data.countedByRow?.has(lesson.id) === true;
    const teachers = [lesson.teacherId, lesson.coTeacherId].filter((id): id is string => id !== null);
    const mine = this.buffer.get(lesson.id);
    const pupilStart = to.startMinutes - (mine?.before ?? 0);
    const pupilEnd = to.endMinutes + (mine?.after ?? 0);
    const groups = [lesson.studentGroupId, ...lesson.extraGroupIds];
    const sharing = this.sharing;
    const held = new Set(groups.flatMap((groupId) => (sharing ? [groupId, ...(sharing.get(groupId) ?? [])] : [groupId])));
    return rows.flatMap((entry) => {
      const { row } = entry;
      if ((written && this.writtenRows.has(row.id)) || !weeksMeet(lesson, entry) || (closed !== null && meetOnlyInClosedWeeks(lesson, entry, closed, to.dayOfWeek))) return [];
      const padded = !kept || row.pinned === true;
      const before = padded ? this.corridorOf(lesson) : 0;
      const after = padded ? this.corridorOfGroup(row.groupIds[0]!) : 0;
      const together = overlaps(to.startMinutes, to.endMinutes + before, row.startMinutes, row.endMinutes + after);
      const teacher = together && ((row.teacherId !== undefined && teachers.includes(row.teacherId)) || (row.coTeacherId !== undefined && teachers.includes(row.coTeacherId)));
      // A room has no corridor (the engine pads none): the plain overlap.
      const room =
        row.roomId !== undefined && lesson.roomId === row.roomId && !this.sharedRooms.has(row.roomId) && overlaps(to.startMinutes, to.endMinutes, row.startMinutes, row.endMinutes);
      const pupils =
        row.groupIds.some((groupId) => held.has(groupId)) &&
        overlaps(pupilStart, pupilEnd + before, row.startMinutes - entry.buffer.before, row.endMinutes + entry.buffer.after + after);
      if (!teacher && !room && !pupils) return [];
      const resource = teacher ? 'TEACHER' : room ? 'ROOM' : row.groupIds.some((groupId) => groups.includes(groupId)) ? 'GROUP' : 'PUPILS';
      return [{ row, resource, near: !overlaps(to.startMinutes, to.endMinutes, row.startMinutes, row.endMinutes) }];
    });
  }

  /**
   * Whether two lessons, each at its own landing, hold the same teacher, room or class at once: `inTheWay`'s plain overlaps asked of
   * a PAIR instead of everything that stands (E5a, Gör plats: two units that both move must not land on each other, and the index
   * only knows where lessons stood). The pupils' own minutes before and after count, as there; the weekly rows are about one
   * landing and one resource, so they are not here. `swap-context.spec.ts` holds the two to the same answer for every pair.
   */
  landingsClash(a: Landing, b: Landing): boolean {
    if (a.lesson.id === b.lesson.id || a.to.dayOfWeek !== b.to.dayOfWeek) return false;
    const day = a.to.dayOfWeek;
    const closed = this.closedWeeks;
    if (!weeksMeet(a.lesson, b.lesson) || (closed !== null && meetOnlyInClosedWeeks(a.lesson, b.lesson, closed, day))) return false;
    const together = overlaps(a.to.startMinutes, a.to.endMinutes + this.corridorOf(a.lesson), b.to.startMinutes, b.to.endMinutes + this.corridorOf(b.lesson));
    const teachersOf = (lesson: SwapLesson) => [lesson.teacherId, lesson.coTeacherId].filter((id): id is string => id !== null);
    if (together) {
      const mine = teachersOf(a.lesson);
      if (teachersOf(b.lesson).some((id) => mine.includes(id))) return true;
    }
    // A room has no corridor (the engine pads none): the plain overlap.
    if (
      a.lesson.roomId !== null &&
      a.lesson.roomId === b.lesson.roomId &&
      !this.sharedRooms.has(a.lesson.roomId) &&
      overlaps(a.to.startMinutes, a.to.endMinutes, b.to.startMinutes, b.to.endMinutes)
    ) {
      return true;
    }
    const own = this.buffer.get(a.lesson.id);
    const theirs = this.buffer.get(b.lesson.id);
    if (
      !overlaps(
        a.to.startMinutes - (own?.before ?? 0),
        a.to.endMinutes + (own?.after ?? 0) + this.corridorOf(a.lesson),
        b.to.startMinutes - (theirs?.before ?? 0),
        b.to.endMinutes + (theirs?.after ?? 0) + this.corridorOf(b.lesson),
      )
    ) {
      return false;
    }
    const sharing = this.sharing;
    const holdersOf = (lesson: SwapLesson) => new Set([lesson.studentGroupId, ...lesson.extraGroupIds]);
    const others = holdersOf(b.lesson);
    for (const groupId of holdersOf(a.lesson)) {
      for (const sharedWith of sharing ? [groupId, ...(sharing.get(groupId) ?? [])] : [groupId]) {
        if (others.has(sharedWith)) return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // The board's other hard kinds, as a verdict.
  // ---------------------------------------------------------------------------

  /**
   * The hard rule a landing breaks that the clash rule does not hold, or null.
   * Each is a rule the grid paints red and the generator keeps: FRAME
   * (frame-times.ts, the engine's frames.py), LUNCH (the class's sitting),
   * GRADE_RULE (a weekly row on whole årskurser) and OTHER_SCHOOL (a shared
   * teacher's lessons elsewhere, a room lent out or borrowed).
   */
  boardRefusal({ lesson, to }: Landing, leaving?: ReadonlySet<string>, own = false, countDay = true): Exclude<HardCode, 'CLASH'> | null {
    const groups = [lesson.studentGroupId, ...lesson.extraGroupIds];
    const gone = leaving ?? new Set([lesson.id]);
    return (
      boardCodeOf(this.board, groups, to, { startDate: lesson.startDate, endDate: lesson.endDate }) ??
      (this.lunchBreakBroken([{ lesson, to }], gone, own) ? 'LUNCH' : null) ??
      // The rasts and the day cap are held by the machine's proposals; a person's own change is told instead (rastAt, dayCapPassedBy).
      (own || this.standsAt(lesson, to) || this.rastAt(groups, to) === null ? null : 'RAST') ??
      // `countDay` false: the caller moves other lessons out of the way, or asks what stands there, and one landing alone cannot say how full the day is once they are gone. It counts the day itself,
      // over the whole move (boardVerdict, the judge, fill-move.ts) or with what stands there gone (probeAt, fill-blockers.ts).
      (own || !countDay || this.dayCapPassedBy([{ lesson, to }], gone).length === 0 ? null : 'DAY_CAP') ??
      (this.holdsAt(lesson, to).length > 0 ? 'OTHER_SCHOOL' : null) ??
      // A förläggning is held by the machine's proposals; a person's own change is told (placementsTakenByMoves, the judge).
      (own || this.standsAt(lesson, to) || this.rowsInTheWay({ lesson, to }).length === 0 ? null : 'PLACEMENT') ??
      // The post's ämnesfördelning and the teachers' days, lunches and rests, held for the machine's proposals as the cap is, and over the whole move as the cap is (`countDay`).
      (own || !countDay || this.standsAt(lesson, to) ? null : (this.weekRulesPassedBy([{ lesson, to }], gone)?.code ?? null)) ??
      // The lesson a rast asks before it, asked of a landing only when it is the whole move. With others gone and not yet landed a day lacks what the next landing brings it: unlike the
      // counts above, taking lessons away breaks this one, so a longer move is asked it as one (countedRefusal).
      (own || !countDay || this.standsAt(lesson, to) || [...gone].some((id) => id !== lesson.id) || this.rastBeforeLost([{ lesson, to }], gone) === null ? null : 'RAST_BEFORE')
    );
  }

  /**
   * The teachers whose limit of days a count of this world has stopped something at. The number is the post's (HR data), so whoever is told of it has read that much, and the service that
   * answers records the read (week-rules-of-a-write.ts logDaysRefusal, swaps.service.ts). The minutes a day are a work rule every member of staff reads, and are not kept here.
   */
  readonly shutByDays = new Set<string>();

  /**
   * The first post or teacher whose week the landings make worse (common/week-rules.ts), the lessons in `leaving` gone from where they stood, or null. A post's lessons are those of its
   * subject that its class sits, its own and those of another class it is read with (lesson-posts.ts); a teacher's those they lead or co-teach. A förläggning and the lesson written from it are
   * counted once, in each of the weeks the rule is held in (placement-locks.ts).
   */
  weekRulesPassedBy(landings: readonly WeekLanding[], leaving: ReadonlySet<string>): WeekRuleBreach | null {
    if (landings.length === 0) return null;
    for (const week of this.weeksFor(landings, leaving)) {
      const breach = this.weekRulesPassedIn(week, landings, leaving);
      if (breach) return breach;
    }
    return null;
  }

  private weeksFor(landings: readonly WeekLanding[], leaving: ReadonlySet<string>): readonly RuledWeek[] {
    return this.weeksOf([...landings.map(({ lesson }) => lesson.id), ...leaving]);
  }

  private weekRulesPassedIn(week: RuledWeek, landings: readonly WeekLanding[], leaving: ReadonlySet<string>): WeekRuleBreach | null {
    const facts = this.weekFacts(week);
    if (facts === null) return null;
    const posts = new Map<string, { groupId: string; subjectId: string; arriving: TeachingLesson[] }>();
    const teachers = new Map<string, TeacherTimesLesson[]>();
    for (const { lesson, to } of landings) {
      if (week.skips(lesson.id)) continue;
      const arrival = { ...teachingLessonOf(lesson, to), afterMinutes: this.corridorOfGroup(lesson.studentGroupId) };
      for (const groupId of classesOf(lesson.studentGroupId, lesson.extraGroupIds)) {
        const key = `${groupId}:${lesson.subjectId}`;
        if (!facts.posts.has(key)) continue;
        const entry = posts.get(key) ?? { groupId, subjectId: lesson.subjectId, arriving: [] };
        entry.arriving.push(arrival);
        posts.set(key, entry);
      }
      for (const teacherId of new Set([lesson.teacherId, lesson.coTeacherId])) {
        if (teacherId === null || !facts.teachers.has(teacherId)) continue;
        const list = teachers.get(teacherId) ?? [];
        list.push(arrival);
        teachers.set(teacherId, list);
      }
    }
    const year = this.data.year;
    for (const [key, { groupId, subjectId, arriving }] of posts) {
      const { rule, lessons } = facts.posts.get(key)!;
      const worse = distributionWorsened(rule, lessons, [...lessons.filter((lesson) => !leaving.has(lesson.id)), ...arriving], year);
      if (worse) return { code: 'DISTRIBUTION', groupId, subjectId, worse };
    }
    for (const [teacherId, arriving] of teachers) {
      const { rule, times, closed, lessons } = facts.teachers.get(teacherId)!;
      const after = [...lessons.filter((lesson) => !leaving.has(lesson.id)), ...arriving];
      const worse = teacherDayWorsened(rule, lessons, after, year);
      if (worse?.kind === 'DAILY_CAP') return { code: 'TEACHER_DAY_MINUTES', teacherId, worse };
      if (worse) {
        this.shutByDays.add(teacherId);
        return { code: 'TEACHER_DAYS', teacherId, worse };
      }
      const missed = times === null ? null : teacherTimesWorsened(times, lessons, after, closed, year);
      if (missed?.kind === 'LUNCH') return { code: 'TEACHER_LUNCH', teacherId, worse: missed };
      if (missed) return { code: 'TEACHER_DAILY_REST', teacherId, worse: missed };
    }
    return null;
  }

  private weekFacts(week: RuledWeek): WeekFacts | null {
    const made = this.weekFactsByWeek.get(week.key);
    if (made !== undefined) return made;
    const { data } = this;
    const posts = new Map(
      data.posts.filter((post) => hasDistributionRule(post.distribution)).map((post) => [`${post.studentGroupId}:${post.subjectId}`, { rule: post.distribution, lessons: [] as TeachingLesson[] }]),
    );
    const held = new Set([...data.teacherRules].filter(([, rule]) => holdsTeacherDay(rule)).map(([teacherId]) => teacherId));
    const teachers: WeekFacts['teachers'] = new Map(
      [...new Set([...held, ...(data.teacherTimes?.keys() ?? [])])].map((teacherId) => {
        const times = data.teacherTimes?.get(teacherId) ?? null;
        return [teacherId, { rule: data.teacherRules.get(teacherId) ?? NO_TEACHER_DAY_RULE, times, closed: times === null ? [] : this.closedTimesOf(teacherId), lessons: [] }];
      }),
    );
    if (posts.size === 0 && teachers.size === 0) {
      this.weekFactsByWeek.set(week.key, null);
      return null;
    }
    const hold = (entry: TeacherTimesLesson, groupIds: readonly string[], subjectId: string | undefined, teacherIds: ReadonlyArray<string | null>) => {
      for (const groupId of groupIds) posts.get(`${groupId}:${subjectId}`)?.lessons.push(entry);
      for (const teacherId of new Set(teacherIds)) if (teacherId !== null) teachers.get(teacherId)?.lessons.push(entry);
    };
    // A lesson takes its corridor after it, as the generator pads the lessons it places. A förläggning with a room is sent as a lock, which it pads not; one with none, and a block's, is pinned and
    // padded as a lesson is (PlacementLock.pinned).
    for (const lesson of data.lessons) {
      if (week.skips(lesson.id)) continue;
      hold({ ...teachingLessonOf(lesson, lesson), afterMinutes: this.corridorOfGroup(lesson.studentGroupId) }, classesOf(lesson.studentGroupId, lesson.extraGroupIds), lesson.subjectId, [lesson.teacherId, lesson.coTeacherId]);
    }
    for (const row of data.placementLocks) {
      if (week.skips(row.id)) continue;
      const entry = teachingLessonOfRow(row);
      for (const groupId of row.groupIds) {
        hold(row.pinned ? { ...entry, afterMinutes: this.corridorOfGroup(groupId) } : entry, [groupId], row.subjectId, [row.teacherId ?? null, row.coTeacherId ?? null]);
      }
    }
    const facts = { posts, teachers };
    this.weekFactsByWeek.set(week.key, facts);
    return facts;
  }

  /** When the teacher is not there, week by week: their reservations and the other schools' holds. */
  private closedTimesOf(teacherId: string): ClosedTime[] {
    const reserved = this.data.constraints.flatMap((row) =>
      row.resourceType === 'TEACHER' && row.userId === teacherId && row.dayOfWeek !== null ? [{ dayOfWeek: row.dayOfWeek, startMinutes: row.startMinutes, endMinutes: row.endMinutes }] : [],
    );
    const held = this.data.holds.filter((hold) => hold.resourceKind === 'TEACHER' && hold.resourceId === teacherId);
    return [
      ...reserved,
      ...held.map((hold) => ({ dayOfWeek: hold.dayOfWeek, startMinutes: holdMinutes(hold.startTime), endMinutes: holdMinutes(hold.endTime) })),
    ];
  }

  /**
   * Why the landings, as ONE move, would not be a proposal's: the day's cap, a post's ämnesfördelning, a teacher's day or a lesson before a rast. Null when they bring none past.
   *
   * `whole` false: lessons in `leaving` are lifted and not yet put down (a look at what stands in a time's way). The counts only grow with what stands, so they are asked all the same.
   * The lesson before a rast is not: a lifted lesson put down somewhere else before the rast may be that lesson, so it is asked of a whole move only.
   */
  countedRefusal(landings: readonly Landing[], leaving: ReadonlySet<string>, whole = true): 'DAY_CAP' | WeekRuleBreach['code'] | 'RAST_BEFORE' | null {
    if (this.dayCapPassedBy(landings, leaving).length > 0) return 'DAY_CAP';
    return this.weekRulesPassedBy(landings, leaving)?.code ?? (!whole || this.rastBeforeLost(landings, leaving) === null ? null : 'RAST_BEFORE');
  }

  /**
   * The first group whose day the landings leave with no lesson before a rast that asks for one, the lessons in `leaving` gone from where they stood, or null. A group's day holds its own
   * lessons and those of every group that shares a pupil with it, as the generator reads it (board-rast-before.ts). A later lesson can give what an earlier one took, so this is asked of
   * a whole move and never landing by landing.
   */
  rastBeforeLost(landings: readonly WeekLanding[], leaving: ReadonlySet<string>): RastBeforeBreach | null {
    const first = this.lossesBefore(landings, leaving).next();
    if (first.done) return null;
    const { groupId, dayOfWeek, rast } = first.value;
    return { groupId, dayOfWeek, rast };
  }

  /** Every group's day the landings bring to miss a lesson before a rast, as one move: each with the stretch that wants it. */
  rastLosses(landings: readonly WeekLanding[], leaving: ReadonlySet<string>): RastLoss[] {
    return [...this.lossesBefore(landings, leaving)];
  }

  private *lossesBefore(landings: readonly WeekLanding[], leaving: ReadonlySet<string>): Generator<RastLoss, void> {
    if (!this.asksBefore || landings.length === 0) return;
    const told = new Set<string>();
    for (const week of this.weeksFor(landings, leaving)) {
      for (const loss of this.lossesIn(week, landings, leaving)) {
        const key = `${loss.groupId}|${loss.dayOfWeek}|${loss.stretch.from}|${loss.stretch.after}`;
        if (told.has(key)) continue;
        told.add(key);
        yield loss;
      }
    }
  }

  private *lossesIn(week: RuledWeek, landings: readonly WeekLanding[], leaving: ReadonlySet<string>): Generator<RastLoss, void> {
    const gone: SwapLesson[] = [];
    for (const id of leaving) {
      const lesson = this.unplacedIds.has(id) ? undefined : this.lessonById.get(id);
      if (lesson) gone.push(lesson);
    }
    if (gone.length === 0 && landings.every(({ to }) => to.startMinutes < this.firstAskedEnd)) return;
    /** weekday -> the groups whose day the move can change. */
    const touched = new Map<number, Set<string>>();
    const touch = (groups: readonly string[], dayOfWeek: number) => {
      let found = touched.get(dayOfWeek);
      if (!found) touched.set(dayOfWeek, (found = new Set()));
      for (const groupId of groups) for (const reached of this.sharersOf(groupId)) found.add(reached);
    };
    for (const { lesson, to } of landings) touch([lesson.studentGroupId, ...lesson.extraGroupIds], to.dayOfWeek);
    for (const lesson of gone) touch([lesson.studentGroupId, ...lesson.extraGroupIds], lesson.dayOfWeek);
    const classes = (this.classIds ??= new Set(this.data.groups.filter((group) => group.kind === 'CLASS').map((group) => group.id)));
    for (const [dayOfWeek, groupIds] of touched) for (const groupId of groupIds) {
      // The rule is the CLASS's, as the generator asks it (scheduler_solver.py `_add_rast_ordering_constraints` goes over `request.groups`, the classes): a teaching group's and a
      // half's lessons count for the classes of their pupils, and neither is asked anything of its own.
      if (!classes.has(groupId)) continue;
      const stretches = this.stretchesFor(groupId, dayOfWeek);
      if (stretches.length === 0) continue;
      const members = this.sharersOf(groupId);
      const holds = (lesson: { studentGroupId: string; extraGroupIds: readonly string[] }) => [lesson.studentGroupId, ...lesson.extraGroupIds].some((id) => members.has(id));
      const arriving = landings.filter(({ lesson, to }) => to.dayOfWeek === dayOfWeek && !week.skips(lesson.id) && holds(lesson));
      // A break is lost only by a lesson that arrives after it, or one that leaves the stretch before it: every other day is as it was.
      const asked = stretches.filter(
        (stretch) =>
          arriving.some(({ to }) => to.startMinutes >= stretch.after) ||
          gone.some((lesson) => lesson.dayOfWeek === dayOfWeek && lesson.startMinutes >= stretch.from && lesson.endMinutes <= stretch.to && holds(lesson)),
      );
      const before = this.lessonsSharedDay(week, groupId, dayOfWeek);
      // A lesson that stays, runs every week and lies before the rast holds the stretch in each of them: the day need not be put together.
      const open = asked.filter((stretch) => !before.some((lesson) => !leaving.has(lesson.id) && runsEveryWeek(lesson) && liesBefore(stretch, lesson)));
      if (open.length === 0) continue;
      const after = [...before.filter((lesson) => !leaving.has(lesson.id)), ...arriving.map(({ lesson, to }) => teachingLessonOf(lesson, to))];
      // Each stretch on its own, so that a day that loses the lesson before both its rasts is told of both.
      for (const stretch of open) {
        if (lessonBeforeLost([stretch], before, after, this.data.year)) yield { groupId, dayOfWeek, rast: stretch.rast, stretch };
      }
    }
  }

  private lessonsSharedDay(week: RuledWeek, groupId: string, dayOfWeek: number): readonly TeachingLesson[] {
    const key = `${week.key}|${groupId}`;
    let days = this.sharedDays.get(key);
    if (!days) this.sharedDays.set(key, (days = []));
    let found = days[dayOfWeek];
    if (!found) {
      const once = new Map<string, TeachingLesson>();
      for (const member of this.sharersOf(groupId)) for (const lesson of this.lessonsOfGroupDay(week, member, dayOfWeek)) once.set(lesson.id, lesson);
      days[dayOfWeek] = found = [...once.values()];
    }
    return found;
  }

  /** The group and every group that holds a pupil of it, a class and its halves among them before anyone is placed (class-halves.ts): the generator's groupConflicts. */
  sharersOf(groupId: string): ReadonlySet<string> {
    let found = this.sharerSets.get(groupId);
    if (!found) {
      const sharing = this.sharing ?? (this.pupilSharing ??= sharingOf(this.data));
      const halves = (this.halfSharing ??= pairedBy(this.data.rosters.halfPairs));
      this.sharerSets.set(groupId, (found = new Set([groupId, ...(sharing.get(groupId) ?? []), ...(halves.get(groupId) ?? [])])));
    }
    return found;
  }

  private stretchesFor(groupId: string, dayOfWeek: number): AskedStretch[] {
    const span = this.spans.get(groupId);
    if (!span) return [];
    const key = `${span[0]}-${span[1]}|${dayOfWeek}`;
    let found = this.stretches.get(key);
    if (!found) {
      found = askedStretchesOf({
        rasts: this.data.rasts ?? [],
        years: { min: span[0], max: span[1] },
        dayOfWeek,
        frame: frameWindow(this.data.frames, span, dayOfWeek),
        lunch: this.data.lunch,
        servings: this.data.servings,
      });
      this.stretches.set(key, found);
    }
    return found;
  }

  private lessonsOfGroupDay(week: RuledWeek, groupId: string, dayOfWeek: number): readonly TeachingLesson[] {
    let days = this.groupDays.get(week.key);
    if (!days) {
      const held = new Map<string, TeachingLesson[]>();
      const hold = (group: string, entry: TeachingLesson) => {
        const key = `${group}|${entry.dayOfWeek}`;
        const list = held.get(key);
        if (list) list.push(entry);
        else held.set(key, [entry]);
      };
      for (const lesson of this.data.lessons) if (!week.skips(lesson.id)) for (const group of [lesson.studentGroupId, ...lesson.extraGroupIds]) hold(group, teachingLessonOf(lesson, lesson));
      for (const row of this.data.placementLocks) if (!week.skips(row.id)) for (const group of row.groupIds) hold(group, teachingLessonOfRow(row));
      this.groupDays.set(week.key, (days = held));
    }
    return days.get(`${groupId}|${dayOfWeek}`) ?? [];
  }

  /** Whether the lesson stands at `to` already: a change that takes it nowhere (another room) lays it on nothing it did not lie on. */
  private standsAt(lesson: SwapLesson, to: SwapSlot): boolean {
    const now = this.unplacedIds.has(lesson.id) ? undefined : this.lessonById.get(lesson.id);
    return now !== undefined && now.dayOfWeek === to.dayOfWeek && now.startMinutes === to.startMinutes && now.endMinutes === to.endMinutes;
  }

  /**
   * The first rast a lesson of these groups lies on at `to`, or null: each group's rasts are those of its own years, matched as the engine matches a requirement's group (board-rasts.ts).
   * A group whose years are unknown is reached by none, as by no frame.
   */
  rastAt(groups: readonly string[], to: SwapSlot): { groupId: string; rast: RastBlock } | null {
    for (const groupId of groups) {
      const rast = rastHit(this.rastBlocksFor(groupId, to.dayOfWeek), to.startMinutes, to.endMinutes);
      if (rast) return { groupId, rast };
    }
    return null;
  }

  /** For a person's own change: every class of the lesson the move lays on a rast, or on more of one, than it had (rastTaken). */
  rastsTakenBy(lesson: SwapLesson, to: SwapSlot): Array<{ groupId: string; rast: RastBlock }> {
    const now = this.unplacedIds.has(lesson.id) ? undefined : this.lessonById.get(lesson.id);
    const before = now && now.dayOfWeek === to.dayOfWeek ? now : null;
    return [...new Set([lesson.studentGroupId, ...lesson.extraGroupIds])].flatMap((groupId) => {
      const rast = rastTaken(this.rastBlocksFor(groupId, to.dayOfWeek), to, before);
      return rast ? [{ groupId, rast }] : [];
    });
  }

  private rastBlocksFor(groupId: string, dayOfWeek: number): RastBlock[] {
    const rasts = this.data.rasts;
    const span = this.spans.get(groupId);
    if (!rasts || rasts.length === 0 || !span) return [];
    const key = `${span[0]}-${span[1]}|${dayOfWeek}`;
    let blocks = this.rastBlocks.get(key);
    if (!blocks) this.rastBlocks.set(key, (blocks = rastBlocksOf(rasts, { min: span[0], max: span[1] }, dayOfWeek)));
    return blocks;
  }

  /**
   * The groups whose day the landings bring past the cap (board-day-cap.ts), the lessons in `leaving` gone from where they stood. A lesson counts for every group it is for. Empty when
   * the school has no cap, and for a day that passes it and gains nothing: it locks nothing.
   */
  dayCapPassedBy(landings: readonly Landing[], leaving: ReadonlySet<string>): DayCapBreach[] {
    const cap = this.data.maxLessonsPerDay ?? null;
    if (cap === null) return [];
    const weeks = this.weeksFor(landings, leaving);
    if (weeks.length === 1) return this.dayCapPassedIn(weeks[0]!, cap, landings, leaving);
    const found = new Map<string, DayCapBreach>();
    for (const week of weeks) {
      for (const breach of this.dayCapPassedIn(week, cap, landings, leaving)) {
        const key = `${breach.groupId}|${breach.dayOfWeek}`;
        if ((found.get(key)?.count ?? 0) < breach.count) found.set(key, breach);
      }
    }
    return [...found.values()];
  }

  private dayCapPassedIn(week: RuledWeek, cap: number, landings: readonly Landing[], leaving: ReadonlySet<string>): DayCapBreach[] {
    const arriving = new Map<string, { groupId: string; dayOfWeek: number; lessons: SwapLesson[] }>();
    for (const { lesson, to } of landings) {
      if (week.skips(lesson.id)) continue;
      for (const groupId of new Set([lesson.studentGroupId, ...lesson.extraGroupIds])) {
        const key = `${groupId}|${to.dayOfWeek}`;
        const entry = arriving.get(key) ?? { groupId, dayOfWeek: to.dayOfWeek, lessons: [] };
        entry.lessons.push(lesson);
        arriving.set(key, entry);
      }
    }
    const found: DayCapBreach[] = [];
    for (const [key, { groupId, dayOfWeek, lessons }] of arriving) {
      const standing = (this.byGroupDay.get(key) ?? []).filter((lesson) => !week.skips(lesson.id));
      const rows = (this.rowsByGroupDay.get(key) ?? []).filter((row) => !week.skips(row.id));
      const after: CapLesson[] = [...standing.filter((lesson) => !leaving.has(lesson.id)), ...rows, ...lessons];
      if (after.length <= cap) continue;
      // The weeks of both sides: a dated lesson that leaves holds its own weeks in "before", and counted in every week it would hide the one that arrives (as the judge counts it, day-rules-judge.ts).
      const before: CapLesson[] = [...standing, ...rows];
      const count = dayCapPassed(before, after, cap, dayOfWeek, this.capWeeks([...before, ...after]));
      if (count !== null) found.push({ groupId, dayOfWeek, count, cap });
    }
    return found;
  }

  private capWeeks(lessons: readonly CapLesson[]): readonly CapWeek[] {
    return capWeeksFor(lessons, () => {
      if (this.capWeeksOfTheYear === undefined) {
        const year = this.data.year;
        this.capWeeksOfTheYear = year ? capWeeksOfYear({ span: { startDate: year.startDate, endDate: year.endDate }, schoolDays: year.schoolDays }) : null;
      }
      return this.capWeeksOfTheYear;
    });
  }

  /**
   * Whether the lessons that land take a class's lunch break, which it did not lack before: the break as the week stands, with every lesson counted, locked or not, and the engine's own
   * refusal (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK and LUNCH_PLACEMENT_COLLIDES, in the pupils' space). `leaving` are the lessons that move: gone from where they stood. A lesson with
   * dates lands in its own periods and takes the break of a class in no other (class-lunch.ts, lunch-break.ts).
   */
  lunchBreakBroken(landings: readonly Landing[], leaving: ReadonlySet<string>, own = false): boolean {
    return this.lunchVerdicts(landings, leaving, own).length > 0;
  }

  /** The classes and days those landings leave without a break, named, and the period of the läsår when the world has periods: what the judge says in its sentence. */
  lunchVerdicts(landings: readonly Landing[], leaving: ReadonlySet<string>, own = false) {
    if (this.lunchRule === null || landings.length === 0) return [];
    // What this context proposes is the machine's (the swap search, Gör plats, Möjliga tider, the fill): it takes no class's break on the board, and none Generera would be refused for. `own`: a
    // Byt plats of two lessons the person marked, their own edit, held to what Generera would be refused for and told the rest (the pair's preview).
    const asked = asLandings(landings);
    return own ? this.lunchRule.introducedBy(asked, leaving) : this.lunchRule.introducedByProposal(asked, leaving);
  }

  /** What the moves, all landed, take of the week as it stands: what a person's own change is told beside the write (lesson-judge.ts LUNCH_BREAK_TAKEN). A proposal that passed takes nothing. */
  lunchTakenOnBoard(moves: readonly SwapMove[]) {
    if (this.lunchRule === null) return [];
    const landings = moves.flatMap((move): Landing[] => {
      const lesson = this.standingAt(move);
      return lesson ? [{ lesson, to: move.to }] : [];
    });
    return this.lunchRule.introducedOnBoard(asLandings(landings), new Set(moves.map((move) => move.lessonId)));
  }

  /** The rule the engine's lunch refusal is, for a caller that names the class and the figures (the judge's sentence). */
  get lunchBreakRule(): LunchBreakRule | null {
    return this.lunchRule;
  }

  /** The group's name, for a sentence that says whose rast or whose day it is. */
  groupName(groupId: string): string {
    return this.data.groups.find((group) => group.id === groupId)?.name ?? '';
  }

  /** A room the school lets several lessons share while their pupils fit: the prune does not hold a lesson in it, the judge counts. */
  isSharedRoom(roomId: string): boolean {
    return this.sharedRooms.has(roomId);
  }

  /** The other schools, by name, whose hold on a lesson's teachers or room a landing sits inside (E3 names the closed stretch with them). */
  holdSchoolsAt({ lesson, to }: Landing): string[] {
    const schools = new Set<string>();
    for (const hold of this.holdsAt(lesson, to)) for (const school of hold.schools) schools.add(school);
    return [...schools].sort((a, b) => a.localeCompare(b, 'sv'));
  }

  /** The other schools' holds that a lesson at `to` would sit inside. */
  private holdsAt(lesson: SwapLesson, to: SwapSlot): OtherSchoolHold[] {
    const hits: OtherSchoolHold[] = [];
    const resources: Array<['TEACHER' | 'ROOM', string]> = [];
    for (const teacherId of [lesson.teacherId, lesson.coTeacherId]) if (teacherId !== null) resources.push(['TEACHER', teacherId]);
    if (lesson.roomId !== null) resources.push(['ROOM', lesson.roomId]);
    for (const [kind, id] of resources) {
      for (const hold of this.holdsByResource.get(`${kind}|${id}`) ?? []) {
        if (hold.dayOfWeek !== to.dayOfWeek) continue;
        if (overlaps(to.startMinutes, to.endMinutes, holdMinutes(hold.startTime), holdMinutes(hold.endTime))) hits.push(hold);
      }
    }
    return hits;
  }

  /**
   * The other schools' holds a proposal's lessons stand beside on their new
   * day: named, never moved. A shared teacher's lessons elsewhere and a room
   * lent or borrowed are the school's to know about when a lesson lands there.
   */
  externalTouches(moves: readonly SwapMove[]): ExternalTouch[] {
    const touches: ExternalTouch[] = [];
    for (const move of moves) {
      const lesson = this.standingAt(move);
      if (!lesson) continue;
      const resources: Array<['TEACHER' | 'ROOM', string]> = [];
      for (const teacherId of [lesson.teacherId, lesson.coTeacherId]) if (teacherId !== null) resources.push(['TEACHER', teacherId]);
      if (lesson.roomId !== null) resources.push(['ROOM', lesson.roomId]);
      for (const [kind, id] of resources) {
        for (const hold of this.holdsByResource.get(`${kind}|${id}`) ?? []) {
          if (hold.dayOfWeek !== move.to.dayOfWeek) continue;
          touches.push({
            kind: hold.kind === 'TEACHER_BUSY' ? 'SHARED_TEACHER' : hold.kind,
            lessonId: lesson.id,
            resourceId: id,
            schools: hold.schools,
            dayOfWeek: hold.dayOfWeek,
            startMinutes: holdMinutes(hold.startTime),
            endMinutes: holdMinutes(hold.endTime),
          });
        }
      }
    }
    return touches;
  }

  /** The lesson as a move leaves it: in the room the move gives it (Annan ledig sal) and otherwise as it stands. */
  standingAt(move: Pick<SwapMove, 'lessonId' | 'room'>): SwapLesson | undefined {
    const lesson = this.lessonById.get(move.lessonId);
    return lesson && move.room ? { ...lesson, roomId: move.room.to } : lesson;
  }

  /**
   * Whether the moves, as ONE move, bring no day past "Max lektioner per dag" and make no post's or teacher's week worse: every lesson they take is gone from where it stood and stands where it
   * lands. A search that moves lessons out of the way asks this of a whole set, never of one landing (the day is often full until the set's other lessons have left it).
   */
  wholeMoveHolds(moves: readonly SwapMove[]): boolean {
    const landings = moves.flatMap((move) => {
      const lesson = this.lessonById.get(move.lessonId);
      return lesson ? [{ lesson, to: move.to }] : [];
    });
    return this.countedRefusal(landings, new Set(moves.map((move) => move.lessonId))) === null;
  }

  /** The first board rule any of the moves breaks, or null. */
  boardVerdict(moves: readonly SwapMove[], own = false): Exclude<HardCode, 'CLASH'> | null {
    const leaving = new Set(moves.map((move) => move.lessonId));
    const landings: Landing[] = [];
    for (const move of moves) {
      const lesson = this.standingAt(move);
      if (!lesson) continue;
      // Each landing as its own, with every lesson of the set gone from where it stood...
      const refusal = this.boardRefusal({ lesson, to: move.to }, leaving, own);
      if (refusal !== null) return refusal;
      landings.push({ lesson, to: move.to });
    }
    // ...and the set as one: a class whose break two of the landings take between them, or whose day two of them fill past the cap or a rule, is refused by neither alone.
    if (landings.length < 2) return null;
    if (this.lunchBreakBroken(landings, leaving, own)) return 'LUNCH';
    return own ? null : this.countedRefusal(landings, leaving);
  }
}

/** A lesson where it stands or lands, as the breach functions read it. */
function teachingLessonOf(lesson: WeekLanding['lesson'], at: SwapSlot): TeachingLesson {
  return {
    id: lesson.id,
    dayOfWeek: at.dayOfWeek,
    startMinutes: at.startMinutes,
    endMinutes: at.endMinutes,
    recurrence: lesson.recurrence,
    startDate: lesson.startDate,
    endDate: lesson.endDate,
  };
}

/** The landings as the lunch rule asks them: who the lesson is for, where it comes to stand, and the weeks it runs in, which are the lesson's own (a move changes the hour and not the weeks). */
function asLandings(landings: readonly Landing[]) {
  return landings.map(({ lesson, to }) => ({
    id: lesson.id,
    groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
    slot: { dayOfWeek: to.dayOfWeek, startMinutes: to.startMinutes, endMinutes: to.endMinutes },
    ...(lesson.startDate !== null || lesson.endDate !== null || (lesson.recurrence !== undefined && lesson.recurrence !== 'ALL_WEEKS')
      ? { window: { startDate: lesson.startDate, endDate: lesson.endDate, recurrence: lesson.recurrence } }
      : {}),
  }));
}

/** group -> the groups it is paired with. */
function pairedBy(pairs: readonly (readonly [string, string])[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [first, second] of pairs) {
    out.set(first, [...(out.get(first) ?? []), second]);
    out.set(second, [...(out.get(second) ?? []), first]);
  }
  return out;
}

/** group -> the other groups holding at least one of its pupils, from the rosters the clash rule reads. */
function sharingOf(data: SwapData): Map<string, string[]> {
  const related = new Map<string, Set<string>>();
  for (const groups of data.rosters.groupsByStudent.values()) {
    if (groups.size < 2) continue;
    for (const a of groups) {
      let set = related.get(a);
      if (!set) related.set(a, (set = new Set()));
      for (const b of groups) if (a !== b) set.add(b);
    }
  }
  return new Map([...related].map(([group, others]) => [group, [...others]]));
}
