import { asksALessonBefore, type AskingRast } from '../calendar/board-rast-before';
import { readLunchYear } from '../common/lunch-year-reads';
import type { PlacementLock } from '../common/placement-locks';
import { NotFoundException } from '@nestjs/common';
import type { LessonRecurrence, PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { GradeNumbering } from '../common/grade-numbering';
import type { DistributionRule } from '../common/subject-distribution';
import type { TeacherDayRule } from '../common/teacher-day';
import { teacherTimesOf, type TeacherTimesRule } from '../common/teacher-times';
import { effectiveDistribution } from '../common/subject-distribution';
import { hasWeekRules } from '../common/week-rules';
import { answeringTogether, releaseKeptReason } from '../board-fill/fill-release-kept';
import { exemptFromLunch } from '../calendar/lesson-exemption';
import type { SchoolDays } from '../calendar/school-weeks';
import { loadRosters, type Rosters } from '../optimization/room-eligibility';
import { readOtherSchoolHolds, type OtherSchoolHold } from '../optimization/other-school-holds';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import { rostersOfYear, type RosterBasis } from '../year-rollover/projected-rosters';
import { constraintOf, frameOf, minutesOfTime, sittingOf } from './board-rules';
import type { LunchRule } from './swap-gaps';
import type { SwapLesson } from './swap-types';
import { ACADEMIC_YEAR_NOT_FOUND } from '../common/problems';

/*
 * WHAT THE SEARCH READS, ONCE.
 *
 * The year's placed grundschema and the facts the rules about it stand on, read
 * inside one RLS transaction of the scheduler's own, then left to memory: a
 * search asks the clash rule hundreds of times and must not ask the database
 * each time. Every read is a read the hand edit, the generator or the publish
 * gate already makes, of the same rows by the same filters; none is a new
 * view of the school. Nothing here names a person beyond the ids the grid has.
 */

const WEEKDAY_MAX = 7;

export interface SwapPost {
  /** The dates the post is read between, when it has any: it cuts the läsår into periods for the engine as a lock does (the class lunch rule, swaps/lunch-break.ts). */
  window?: { startDate: string | null; endDate: string | null };
  studentGroupId: string;
  subjectId: string;
  blockId: string | null;
  minutesBefore: number;
  minutesAfter: number;
  distribution: DistributionRule;
}

export interface SwapGroup {
  id: string;
  name: string;
  kind: 'CLASS' | 'TEACHING_GROUP';
  halfOfId: string | null;
  replacesSubjectId: string | null;
  gradeLevel: number | null;
}

/** A weekly UNAVAILABLE row, in minutes. */
export interface SwapConstraint {
  resourceType: 'TEACHER' | 'ROOM' | 'STUDENT_GROUP' | 'GRADE_LEVEL' | string;
  userId: string | null;
  roomId: string | null;
  studentGroupId: string | null;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  dayOfWeek: number | null;
  startMinutes: number;
  endMinutes: number;
}

export interface SwapFrame {
  min: number;
  max: number;
  day: number | null;
  start: number;
  end: number;
  /**
   * `FrameTimes.changeoverMinutes`: the minutes a body needs between two lessons of the stage (changeover.ts). Absent is 0, which is every frame of a
   * school that has written no number, and the servings (lunchsittningar), which are not a stage's day and have none.
   */
  changeover?: number;
}

export interface SwapSitting {
  studentGroupId: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  /**
   * The weeks the meal holds, 'YYYY-MM-DD', null (or absent) for the läsår's
   * own bound (20270209090000; src/common/lunch-window.ts).
   */
  startDate?: string | null;
  endDate?: string | null;
  /**
   * The school placed this meal by hand (LunchSittings.isGenerated false): a fact the engine keeps and holds the locked lessons to. A meal a generation laid is loose
   * (Generera deletes it and lays it again). Absent reads as loose, which is what a world that never said is.
   */
  placed?: boolean;
}

export interface SwapData {
  schoolId: string;
  academicYearId: string;
  gradeNumbering: GradeNumbering;
  basis: RosterBasis;
  lessons: SwapLesson[];
  posts: SwapPost[];
  blocks: Array<{ id: string; sameTimesAsBlockId: string | null }>;
  groups: SwapGroup[];
  rosters: Rosters;
  constraints: SwapConstraint[];
  frames: SwapFrame[];
  lunch: LunchRule | null;
  sittings: SwapSitting[];
  holds: OtherSchoolHold[];
  /** The förläggningar, which the engine is sent as locks and pinned lessons of their own (placement-locks.ts): what the rules read beside the lessons. Read when the school has a lunch rule, a rast that asks for a lesson before it, or a rule on a post's or a teacher's week; empty otherwise. */
  placementLocks: PlacementLock[];
  /** The written lessons a förläggning is counted for, lesson's id and row's (common/placement-locks.ts); absent where there is none. The rules count the row and not the lesson. */
  countedByRow?: ReadonlyMap<string, string>;
  /** Those of them that do not say what their row says (common/placement-locks.ts apartOf). */
  apart?: ReadonlySet<string>;
  /** The school's servings (lunchsittningar), read when the school has a lunch rule: with the classes' years, when each class eats (class-lunch.ts). */
  servings: SwapFrame[];
  /** The school's raster, which a proposal lays no lesson on (calendar/board-rasts.ts). Absent: none, as a world built by hand in a spec. */
  rasts?: AskingRast[];
  /** "Max lektioner per dag" (LunchSettings), which a proposal brings no day past (calendar/board-day-cap.ts). Absent or null: no cap. */
  maxLessonsPerDay?: number | null;
  /** Only the teachers who have a rule of their day, caps and the post's limits. */
  teacherRules: Map<string, TeacherDayRule>;
  /** The teachers whose rule includes a limit of their post (HR data). */
  postLimited: Set<string>;
  /** The teachers who are owed a lunch or a rest between days (common/teacher-times.ts), from the work rule as every member of staff reads it. Absent: none, as a world built by hand in a spec. */
  teacherTimes?: Map<string, TeacherTimesRule>;
  /**
   * The läsår's days and, when the world has a lesson or a meal with dates, the breaks that close its weeks: what the class lunch rule cuts the year into periods by (lunch-break.ts). Absent
   * in a world nothing is dated in: the rule asks it as a year without periods.
   */
  year?: { startDate: string; endDate: string; schoolDays?: SchoolDays };
}

const minutesOf = minutesOfTime;
const dayOf = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);

/**
 * The school's lunch rule from its setting row: null when lunch is off or the window is empty, and never a break longer than the window. One reading, for the swap
 * snapshot and for the judge's reader of the engine's lunch refusal (calendar/lunch-break-reads.ts).
 */
export function lunchRuleOfSetting(
  row: { lunchEnabled: boolean; lunchStartTime: Date; lunchEndTime: Date; lunchMinutes: number | null } | null | undefined,
): LunchRule | null {
  if (!row || !row.lunchEnabled || !row.lunchStartTime || !row.lunchEndTime || minutesOf(row.lunchEndTime) <= minutesOf(row.lunchStartTime)) return null;
  return {
    start: minutesOf(row.lunchStartTime),
    end: minutesOf(row.lunchEndTime),
    minutes: Math.min(Math.max(row.lunchMinutes ?? 0, 0), minutesOf(row.lunchEndTime) - minutesOf(row.lunchStartTime)),
  };
}

export async function readSwapData(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  /**
   * Teachers whose day rules are read though none of their lessons stands (g567 L-9): the teachers of bricks on the tray, which a proposal lays. Without them a teacher whose lessons are all
   * out (a school filled from nothing) is ranked with no day limit, and his post is never read, so nothing of it is recorded as read.
   */
  options: {
    alsoTeacherIds?: readonly string[];
    /**
     * Only what a rast that asks for a lesson before it is judged by (SwapContext.rastBeforeLost), of these weekdays: a hand edit asks nothing else, and waits for every statement. The rest of the
     * world comes back empty, so a reader that asks it any other question is answered wrongly (swap-snapshot.rast-days.spec.ts holds the answer to the whole reading's).
     */
    rastDays?: readonly number[];
  } = {},
): Promise<SwapData> {
  const rastDays = options.rastDays;
  /** A read the rast rule has no use for. */
  const unasked = <T>(read: () => Promise<T[]>): Promise<T[]> => (rastDays ? Promise.resolve([]) : read());
  const year = await tx.academicYear.findUnique({
    where: { id: academicYearId },
    select: { id: true, schoolId: true, isActive: true, predecessorId: true, gradeNumbering: true, startDate: true, endDate: true },
  });
  if (!year) throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
  const schoolId = year.schoolId;
  const basis = await rostersOfYear(tx, user, academicYearId, year);

  const [lessonRows, postRows, blockRows, groupRows, constraintRows, frameRows, lunchRow, sittingRows, rastRows] =
    await Promise.all([
      tx.masterLesson.findMany({
        where: { academicYearId, isParked: false, ...(rastDays ? { dayOfWeek: { in: [...rastDays] } } : {}) },
        select: {
          id: true,
          subjectId: true,
          studentGroupId: true,
          teacherId: true,
          coTeacherId: true,
          roomId: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          isLocked: true,
          isGenerated: true,
          fromPlacement: true,
          exemptFrom: true,
          recurrence: true,
          startDate: true,
          endDate: true,
          // A name is a statement of its own, and the rast rule names a class by the year's groups.
          ...(rastDays ? {} : { subject: { select: { name: true } }, studentGroup: { select: { name: true } } }),
          extraGroups: { select: { studentGroupId: true } },
          participants: { select: { studentId: true } },
        },
        orderBy: { id: 'asc' },
      }),
      unasked(() => tx.teachingRequirement.findMany({
        where: { academicYearId },
        select: {
          studentGroupId: true,
          subjectId: true,
          blockId: true,
          recurrence: true,
          startDate: true,
          endDate: true,
          minutesBefore: true,
          minutesAfter: true,
          ownDistribution: true,
          maxLessonsPerDay: true,
          minDaysBetween: true,
          subject: { select: { maxLessonsPerDay: true, minDaysBetween: true } },
          // How many förläggningar the post has: a count joined into this statement, so that a school without any reads no rows below and no statement more (L2e).
          _count: { select: { placements: true } },
        },
      })),
      unasked(() => tx.teachingBlock.findMany({
        where: { academicYearId },
        select: { id: true, sameTimesAsBlockId: true, _count: { select: { placements: true } } },
      })),
      tx.studentGroup.findMany({
        where: { academicYearId },
        select: { id: true, name: true, kind: true, halfOfId: true, replacesSubjectId: true, gradeLevel: true },
      }),
      unasked(() => tx.availabilityConstraint.findMany({
        where: { type: 'UNAVAILABLE', date: null, AND: [constraintsOfYear(academicYearId)] },
        select: {
          resourceType: true,
          userId: true,
          roomId: true,
          studentGroupId: true,
          minGradeLevel: true,
          maxGradeLevel: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
        },
      })),
      tx.frameTime.findMany({
        where: { school: { academicYears: { some: { id: academicYearId } } } },
        select: { minGradeLevel: true, maxGradeLevel: true, dayOfWeek: true, startTime: true, endTime: true, changeoverMinutes: true },
      }),
      tx.lunchSetting.findUnique({
        where: { schoolId },
        select: { lunchEnabled: true, lunchStartTime: true, lunchEndTime: true, lunchMinutes: true, maxLessonsPerDayPerGroup: true },
      }),
      unasked(() => tx.lunchSitting.findMany({
        where: { academicYearId },
        select: { studentGroupId: true, dayOfWeek: true, startTime: true, endTime: true, startDate: true, endDate: true, isGenerated: true },
      })),
      tx.rast.findMany({
        where: { schoolId },
        select: { name: true, minGradeLevel: true, maxGradeLevel: true, dayOfWeek: true, startTime: true, endTime: true, requiresLessonBefore: true },
      }),
    ]);

  const groups: SwapGroup[] = groupRows.map((group) => ({
    id: group.id,
    name: group.name,
    kind: group.kind as SwapGroup['kind'],
    halfOfId: group.halfOfId,
    replacesSubjectId: group.replacesSubjectId,
    gradeLevel: group.gradeLevel,
  }));
  // The engine holds every förläggning where its row says, and not the lesson written from it (placement-locks.ts).
  const lunch = lunchRuleOfSetting(lunchRow);
  // The same one statement as the judge's (lunch-year-reads.ts): the rows, and the school's servings with them, which the lunch rule reads and nothing else of the snapshot does.
  // The förläggningar are read for the day cap as well: the engine counts them as the lessons they are.
  const maxLessonsPerDay = lunchRow?.maxLessonsPerDayPerGroup ?? null;
  // A narrow reading comes here because a rast asks, so it takes the förläggningar in either case.
  const lunchYear = lunch === null && maxLessonsPerDay === null && !rastDays ? null : await readLunchYear(tx, { academicYearId, schoolId });
  const placementLocks = lunchYear?.placements ?? [];
  // The lessons that answer their post only together, which Lås upp keeps with the school (releaseKeptReason, CUT): the same rule over the same rows as the write's.
  const together = answeringTogether(lessonRows, postRows);
  const lessons: SwapLesson[] = lessonRows
    .filter((row) => row.dayOfWeek >= 1 && row.dayOfWeek <= WEEKDAY_MAX && row.endTime > row.startTime)
    .map((row) => ({
      id: row.id,
      subjectId: row.subjectId,
      subjectName: row.subject?.name ?? '',
      studentGroupId: row.studentGroupId,
      groupName: row.studentGroup?.name ?? '',
      teacherId: row.teacherId,
      coTeacherId: row.coTeacherId,
      roomId: row.roomId,
      dayOfWeek: row.dayOfWeek,
      startMinutes: minutesOf(row.startTime),
      endMinutes: minutesOf(row.endTime),
      recurrence: row.recurrence as LessonRecurrence,
      startDate: dayOf(row.startDate),
      endDate: dayOf(row.endDate),
      // A lesson Generera wrote from a förläggning is never a partner, locked
      // or not: the next Generera puts it back where its förläggning stands.
      isLocked: row.isLocked || row.fromPlacement,
      isGenerated: row.isGenerated,
      extraGroupIds: row.extraGroups.map((entry) => entry.studentGroupId).sort(),
      studentIds: row.participants.map((entry) => entry.studentId).sort(),
      ...(exemptFromLunch(row) ? { exemptFromLunch: true as const } : {}),
      // Kept by nothing but the förläggning it was written from: a lesson handed over (isGenerated false), given a second class or named pupils is kept by those arms of PRESERVED_FROM_REGENERATION and
      // is a lock of its own beside its row (g568).
      ...(row.fromPlacement && row.isGenerated && row.extraGroups.length === 0 && row.participants.length === 0 ? { placedOnly: true as const } : {}),
      // What Lås upp would leave with the school (a parked lesson is not in this snapshot): the button that hands over the lessons in the way of Gör plats is offered only for the others (E20).
      ...(() => {
        const kept = releaseKeptReason({ ...row, answersWithOthers: together.has(row.id) });
        return kept !== null && kept !== 'PARKED' ? { releaseKept: kept } : {};
      })(),
    }));

  // The pupils behind the groups, through the year's basis as the clash rule reads them.
  const groupIds = [...new Set([...groups.map((group) => group.id), ...lessons.flatMap((l) => [l.studentGroupId, ...l.extraGroupIds])])];
  const rosters = await loadRosters(
    tx,
    basis,
    groupIds,
    groups.map((group) => ({ id: group.id, gradeLevel: group.gradeLevel, halfOfId: group.halfOfId })),
    lessons.flatMap((lesson) => lesson.studentIds),
  );

  // The other schools' hold on this school's teachers and rooms: the shared
  // teacher's lessons elsewhere, a room lent out or borrowed.
  const holds = rastDays ? [] : (await readOtherSchoolHolds(tx, academicYearId, schoolId)).holds;

  // The teachers' day rules: the cap, the lunch and the rest are the work rule's,
  // every member of staff reads it; the day limit and the limit for teaching in a
  // row are the post's.
  const teacherIds = [...new Set([...lessons.flatMap((l) => [l.teacherId, l.coTeacherId]), ...(options.alsoTeacherIds ?? [])].filter((id): id is string => id !== null))];
  const [workRules, posts] = teacherIds.length === 0 || rastDays
    ? [[], []]
    : await Promise.all([
        tx.teacherWorkRule.findMany({
          where: {
            userId: { in: teacherIds },
            OR: [{ maxTeachingMinutesPerDay: { not: null } }, { lunchMinutes: { not: null } }, { minDailyRestMinutes: { not: null } }],
          },
          select: { userId: true, maxTeachingMinutesPerDay: true, lunchMinutes: true, lunchStartTime: true, lunchEndTime: true, minDailyRestMinutes: true },
        }),
        tx.teacherEmployment.findMany({
          where: {
            academicYearId,
            userId: { in: teacherIds },
            OR: [{ maxTeachingDaysPerWeek: { not: null } }, { maxConsecutiveTeachingMinutes: { not: null } }],
          },
          select: {
            userId: true,
            maxTeachingDaysPerWeek: true,
            maxConsecutiveTeachingMinutes: true,
            consecutiveBreakMinutes: true,
          },
        }),
      ]);
  const teacherRules = new Map<string, TeacherDayRule>();
  // The class lunch rule cuts the läsår into periods by the dates of the world's locks and meals and of what lands (a lesson that is moved has its own window), so a world in which
  // something has dates is given the läsår's days and the breaks that close its weeks (one statement more, once: a world nothing is dated in asks as a year without periods).
  const sittings = sittingRows.map(sittingOf);
  // A narrow reading has no posts to ask, and a förläggning's dates are its post's.
  const dated =
    lessons.some((lesson) => lesson.startDate !== null || lesson.endDate !== null) ||
    postRows.some((row) => row.startDate != null || row.endDate != null) ||
    (rastDays !== undefined && placementLocks.some((row) => row.window?.startDate != null || row.window?.endDate != null));
  const schoolDays: SchoolDays | undefined = dated
    ? { breaks: await tx.schoolBreak.findMany({ where: { academicYearId }, select: { startDate: true, endDate: true, minGradeLevel: true, maxGradeLevel: true } }), grades: groups.map((group) => group.gradeLevel) }
    : undefined;
  const teacherTimes = new Map<string, TeacherTimesRule>();
  for (const row of workRules) {
    const times = teacherTimesOf({
      lunchMinutes: row.lunchMinutes ?? null,
      lunchStart: row.lunchStartTime ? minutesOfTime(row.lunchStartTime) : null,
      lunchEnd: row.lunchEndTime ? minutesOfTime(row.lunchEndTime) : null,
      restMinutes: row.minDailyRestMinutes ?? null,
    });
    if (times !== null) teacherTimes.set(row.userId, times);
  }
  const postLimited = new Set<string>();
  for (const id of teacherIds) {
    const cap = workRules.find((row) => row.userId === id)?.maxTeachingMinutesPerDay ?? null;
    const post = posts.find((row) => row.userId === id);
    if (post) postLimited.add(id);
    if (cap === null && !post) continue;
    teacherRules.set(id, {
      maxTeachingMinutesPerDay: cap,
      maxTeachingDaysPerWeek: post?.maxTeachingDaysPerWeek ?? null,
      maxConsecutiveTeachingMinutes: post?.maxConsecutiveTeachingMinutes ?? null,
      consecutiveBreakMinutes: post?.consecutiveBreakMinutes ?? null,
    });
  }

  const snapshotPosts = postRows.map((row) => ({
    ...(row.startDate != null || row.endDate != null ? { window: { startDate: dayOf(row.startDate), endDate: dayOf(row.endDate) } } : {}),
    studentGroupId: row.studentGroupId,
    subjectId: row.subjectId,
    blockId: row.blockId,
    minutesBefore: row.minutesBefore,
    minutesAfter: row.minutesAfter,
    distribution: effectiveDistribution(row, row.subject),
  }));
  // A post's ämnesfördelning and a teacher's day count the förläggningar, as the day cap does. A school with a lunch rule or a day cap read them above; one with a rule
  // of either of these two and neither of those reads them here, and a school with none of the four reads nothing.
  const weekRules = hasWeekRules(snapshotPosts, teacherRules) || teacherTimes.size > 0;
  // And the clash rule holds every förläggning (L2e): a year that has any is read for that alone. The counts are absent in a mocked read, which has none.
  const placed = [...postRows, ...blockRows].some((row) => (row._count?.placements ?? 0) > 0);
  const rowReads = lunchYear ?? (weekRules || asksALessonBefore(rastRows) || placed ? await readLunchYear(tx, { academicYearId, schoolId }) : null);

  return {
    schoolId,
    academicYearId,
    gradeNumbering: year.gradeNumbering as GradeNumbering,
    basis,
    lessons,
    posts: snapshotPosts,
    blocks: blockRows.map(({ id, sameTimesAsBlockId }) => ({ id, sameTimesAsBlockId })),
    groups,
    rosters,
    constraints: constraintRows.map(constraintOf),
    frames: frameRows.map(frameOf),
    lunch,
    sittings,
    holds,
    placementLocks: rowReads?.placements ?? [],
    ...(rowReads && rowReads.countedByRow.size > 0 ? { countedByRow: rowReads.countedByRow, apart: rowReads.apart } : {}),
    servings: (lunchYear?.servings ?? []).map((row) => ({ min: row.minGrade, max: row.maxGrade, day: row.dayOfWeek, start: row.startMinutes, end: row.endMinutes })),
    teacherRules,
    postLimited,
    teacherTimes,
    rasts: rastRows,
    maxLessonsPerDay,
    ...(dated ? { year: { startDate: year.startDate.toISOString().slice(0, 10), endDate: year.endDate.toISOString().slice(0, 10), ...(schoolDays ? { schoolDays } : {}) } } : {}),
  };
}
