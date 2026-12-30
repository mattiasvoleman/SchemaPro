import { ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { EXEMPTION_WORDS, exemptionsOf } from '../calendar/lesson-exemption';
import { capWeeksFor, capWeeksOfYear, isDatedLesson, mostOnDay, type CapWeek } from '../calendar/board-day-cap';
import { askedStretchesOf, asksALessonBefore, lessonBeforeLost } from '../calendar/board-rast-before';
import { rastBlocksOf, rastHit } from '../calendar/board-rasts';
import { gradeNumberingOf } from '../calendar/lesson-judge';
import { runsBetween } from '../calendar/lesson-recurrence';
import { readLunchBreakRule } from '../calendar/lunch-break-reads';
import { ConflictReads } from '../calendar/conflict-reads';
import { addDays, dayOf, parseDay, readClosedWeeks, readYearSchoolDays } from '../calendar/school-weeks';
import { halfPairs, type GroupHalf } from '../common/class-halves';
import { readLunchYear } from '../common/lunch-year-reads';
import type { PlacementLock } from '../common/placement-locks';
import { keptByGenerera } from '../optimization/preserved-lessons';
import { readSharedMode, readSharedSeats } from '../common/shared-rooms.reader';
import { classesOf, isSharedInto, lessonsByPost, postKey } from '../common/lesson-posts';
import { distributionBreaches, effectiveDistribution, hasDistributionRule, type DistributionRule } from '../common/subject-distribution';
import { hasTeacherDayRule, teacherDayBreaches, type TeacherDayRule, type TeachingLesson } from '../common/teacher-day';
import { teacherTimesBreaches, teacherTimesOf, type TeacherTimesRule } from '../common/teacher-times';
import { clashPairs, yearClashes, type YearClashKind } from '../common/year-clashes';
import { lessonsBesidePost, mostLessonsInAWeek, type SharedWeeks } from '../optimization/lessons-beside-post';
import { coveringGroups, lessonKindOf } from '../optimization/locked-coverage';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import { readUnstaffedRequirements } from '../staffing/unstaffed-requirements';
import { readBoardFacts } from '../swaps/board-rules';
import { frameWindow } from '../swaps/swap-gaps';
import { lunchRuleOfSetting } from '../swaps/swap-snapshot';
import { CURRENT, readHomeClassesOf, readHomePupils, rostersOfYear, type RosterBasis } from '../year-rollover/projected-rosters';
import type { GateEntry, GateFinding } from './publication-gates';

/**
 * The grundschema checks of the gate list, read inside the publish's own
 * transaction so they judge exactly the lessons the publish materialises.
 * The checks that need another module's whole report (the timplan layers,
 * the staffing load) are the service's: those modules answer in a
 * transaction of their own, through their public methods, so the gate reads
 * the figure the admin sees on their page and never a second copy of it.
 */

export const WEEKDAY = ['', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör', 'sön'];

const clock = (value: Date): string => value.toISOString().slice(11, 16);
const minutesOfClock = (value: Date): number => value.getUTCHours() * 60 + value.getUTCMinutes();
const day = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);
const minutes = (value: Date): number => value.getUTCHours() * 60 + value.getUTCMinutes();
const clockOfMinutes = (value: number): string => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;

/** The year's master lessons as the gates read them, names included. */
export interface GateLesson {
  id: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  recurrence: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS';
  startDate: string | null;
  endDate: string | null;
  isParked: boolean;
  /** S2b: the calendar rows a lesson on the tray may keep (tray-rows.ts). The publication's digest reads it; absent is nothing waiting. */
  trayRows?: unknown;
  /** Written from a förläggning: the school's own placed lesson of the post. */
  fromPlacement?: boolean;
  /** With fromPlacement, the two that say whether Generera keeps the lesson (preserved-lessons.ts keptByGenerera). */
  isGenerated?: boolean;
  isLocked?: boolean;
  /** Undantag med flit: the rules of the board the lesson stands against on purpose. Absent is none. */
  exemptFrom?: string[];
  extraGroupIds: string[];
  studentIds: string[];
  subjectName: string;
  groupName: string;
}

export async function readGateLessons(tx: PrismaClient, academicYearId: string): Promise<GateLesson[]> {
  const rows = await tx.masterLesson.findMany({
    where: { academicYearId },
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
      recurrence: true,
      startDate: true,
      endDate: true,
      isParked: true,
      trayRows: true,
      fromPlacement: true,
      isGenerated: true,
      isLocked: true,
      exemptFrom: true,
      extraGroups: { select: { studentGroupId: true } },
      participants: { select: { studentId: true } },
      subject: { select: { name: true } },
      studentGroup: { select: { name: true } },
    },
    orderBy: { id: 'asc' },
  });
  return rows.map((row) => ({
    id: row.id,
    subjectId: row.subjectId,
    studentGroupId: row.studentGroupId,
    teacherId: row.teacherId,
    coTeacherId: row.coTeacherId,
    roomId: row.roomId,
    dayOfWeek: row.dayOfWeek,
    startTime: clock(row.startTime),
    endTime: clock(row.endTime),
    recurrence: row.recurrence,
    startDate: day(row.startDate),
    endDate: day(row.endDate),
    isParked: row.isParked,
    ...(row.trayRows ? { trayRows: row.trayRows } : {}),
    fromPlacement: row.fromPlacement,
    isGenerated: row.isGenerated,
    isLocked: row.isLocked,
    exemptFrom: row.exemptFrom,
    extraGroupIds: row.extraGroups.map((entry) => entry.studentGroupId).sort(),
    studentIds: row.participants.map((entry) => entry.studentId).sort(),
    subjectName: row.subject.name,
    groupName: row.studentGroup.name,
  }));
}

/** "Matematik · 7B, mån 08:00–09:00": the lesson as the board names it. */
export function lessonLabel(lesson: GateLesson): string {
  return `${lesson.subjectName} · ${lesson.groupName}, ${WEEKDAY[lesson.dayOfWeek] ?? lesson.dayOfWeek} ${lesson.startTime}–${lesson.endTime}`;
}

const entryOf = (lesson: GateLesson): GateEntry => ({ label: lessonLabel(lesson), masterLessonId: lesson.id });

/**
 * PUB_EXEMPTIONS: the placed lessons that stand against the ramtid or the class's meal on purpose (Undantag med flit), counted, and named with
 * the rule each stands against. Information: it asks for nothing, it says how many there are.
 */
export function exemptionFinding(lessons: readonly GateLesson[]): GateFinding {
  const exempt = lessons.filter((lesson) => !lesson.isParked && exemptionsOf(lesson.exemptFrom).length > 0);
  return {
    code: 'PUB_EXEMPTIONS',
    count: exempt.length,
    entries: exempt.map((lesson) => ({ label: `${lessonLabel(lesson)} (${exemptionsOf(lesson.exemptFrom).map((rule) => EXEMPTION_WORDS[rule].toLowerCase()).join(', ')})`, masterLessonId: lesson.id })),
    info: true,
  };
}

/** PUB_PARKED, PUB_NO_TEACHER, PUB_NO_ROOM: read off the lessons alone. */
export function lessonFindings(lessons: readonly GateLesson[]): GateFinding[] {
  const parked = lessons.filter((lesson) => lesson.isParked);
  const placed = lessons.filter((lesson) => !lesson.isParked);
  const noTeacher = placed.filter((lesson) => !lesson.teacherId && !lesson.coTeacherId);
  const noRoom = placed.filter((lesson) => !lesson.roomId);
  return [
    { code: 'PUB_PARKED', count: parked.length, entries: parked.map(entryOf) },
    { code: 'PUB_NO_TEACHER', count: noTeacher.length, entries: noTeacher.map(entryOf) },
    { code: 'PUB_NO_ROOM', count: noRoom.length, entries: noRoom.map(entryOf) },
  ];
}

const RECURRENCE_WORDS = { ALL_WEEKS: '', ODD_WEEKS: 'udda veckor', EVEN_WEEKS: 'jämna veckor' } as const;

/** "udda veckor, 2027-01-11 – 2027-06-11", or "varje vecka" for a lesson and a post that share every week. */
function weeksWords({ recurrence, from, to }: SharedWeeks): string {
  const span = from && to ? `${day(from)} – ${day(to)}` : from ? `från ${day(from)}` : to ? `till ${day(to)}` : '';
  return [RECURRENCE_WORDS[recurrence], span].filter(Boolean).join(', ') || 'varje vecka';
}

const clockMinutes = (value: string): number => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

/**
 * PUB_EXTRA_LESSONS: a post that holds more lessons in some week than it gives, beside a lesson of it that runs other weeks than the post does (lessons-beside-post.ts). Generera does not count such a
 * lesson and lays the post in full beside it; the check before a run names the same lessons, this one says it of the timetable as it stands. Named by the lesson that does not run the post's weeks,
 * with the most lessons one of its weeks holds. A post with too many lessons that all run its weeks is not this check's: the school put them there to be counted.
 */
export async function extraLessonsFinding(
  tx: PrismaClient,
  year: { id: string; startDate: Date; endDate: Date },
  lessons: readonly GateLesson[],
): Promise<GateFinding> {
  const posts = await tx.teachingRequirement.findMany({
    where: { academicYearId: year.id },
    select: { studentGroupId: true, subjectId: true, lessonsPerWeek: true, recurrence: true, startDate: true, endDate: true },
  });
  const byPost = new Map<string, GateLesson[]>();
  for (const lesson of lessons) {
    if (lesson.isParked) continue;
    const key = `${lesson.studentGroupId}:${lesson.subjectId}`;
    const held = byPost.get(key);
    if (held) held.push(lesson);
    else byPost.set(key, [lesson]);
  }
  const entries: GateEntry[] = [];
  for (const post of posts) {
    const held = (byPost.get(`${post.studentGroupId}:${post.subjectId}`) ?? []).map((lesson) => ({
      lesson,
      dayOfWeek: lesson.dayOfWeek,
      recurrence: lesson.recurrence,
      startDate: lesson.startDate === null ? null : parseDay(lesson.startDate),
      endDate: lesson.endDate === null ? null : parseDay(lesson.endDate),
    }));
    const answering = coveringGroups(held, post, ({ lesson }) => lessonKindOf(clockMinutes(lesson.endTime) - clockMinutes(lesson.startTime), lesson.teacherId));
    for (const { lesson: beside, weeks } of lessonsBesidePost(held, answering, post)) {
      // A förläggning's lesson is in the week's count and is not named, as the check before a run names none: an odd and an even one are one lesson of the post between them.
      if (beside.lesson.fromPlacement) continue;
      const most = mostLessonsInAWeek(beside, held, post, year);
      if (most <= post.lessonsPerWeek) continue;
      entries.push({ label: `${lessonLabel(beside.lesson)} (${weeksWords(weeks)}): ${most} lektioner i veckan, posten ger ${post.lessonsPerWeek}`, masterLessonId: beside.lesson.id });
    }
  }
  entries.sort((a, b) => a.label.localeCompare(b.label, 'sv'));
  return { code: 'PUB_EXTRA_LESSONS', count: entries.length, entries };
}

/**
 * PUB_SHARED_OVER: a class that has more lessons of a subject in some week than its post gives, and among them a lesson it is read with another class for (samläsning,
 * lesson-posts.ts). Nothing under the class says so, so it is named here, as the check before a run names it. Information: the school may mean it, and nothing is asked.
 * No statement where no lesson has an extra class.
 */
export async function sharedOverFinding(
  tx: PrismaClient,
  year: { id: string; startDate: Date; endDate: Date },
  lessons: readonly GateLesson[],
): Promise<GateFinding> {
  const none: GateFinding = { code: 'PUB_SHARED_OVER', count: 0, entries: [] };
  const placed = lessons.filter((lesson) => !lesson.isParked);
  const extraClasses = [...new Set(placed.flatMap((lesson) => lesson.extraGroupIds))];
  if (extraClasses.length === 0) return none;
  const posts = await tx.teachingRequirement.findMany({
    where: { academicYearId: year.id, studentGroupId: { in: extraClasses } },
    select: { studentGroupId: true, subjectId: true, lessonsPerWeek: true, recurrence: true, startDate: true, endDate: true, studentGroup: { select: { name: true } } },
  });
  const byPost = lessonsByPost(
    placed.map((lesson) => ({
      lesson,
      studentGroupId: lesson.studentGroupId,
      subjectId: lesson.subjectId,
      extraGroupIds: lesson.extraGroupIds,
      dayOfWeek: lesson.dayOfWeek,
      recurrence: lesson.recurrence,
      startDate: lesson.startDate === null ? null : parseDay(lesson.startDate),
      endDate: lesson.endDate === null ? null : parseDay(lesson.endDate),
    })),
    (entry) => entry,
    (entry) => classesOf(entry.studentGroupId, entry.extraGroupIds),
  );
  const entries: GateEntry[] = [];
  for (const post of posts) {
    const held = byPost.get(postKey(post.studentGroupId, post.subjectId)) ?? [];
    const shared = held.filter((entry) => isSharedInto(entry, post));
    // The most lessons in a week that one of the shared lessons runs in: odd and even weeks, and halves of the year, are told apart by the week.
    const most = Math.max(0, ...shared.map((entry) => mostLessonsInAWeek(entry, held, post, year)));
    if (most <= post.lessonsPerWeek) continue;
    // The halves of a lesson cut from a week stand on the same class, day and time: named once.
    const beside = [
      ...new Set(
        shared
          .map(({ lesson }) => lesson)
          .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime))
          .map((lesson) => `${lesson.groupName} ${WEEKDAY[lesson.dayOfWeek] ?? lesson.dayOfWeek} ${lesson.startTime}–${lesson.endTime}`),
      ),
    ];
    entries.push({
      label: `${shared[0]!.lesson.subjectName} · ${post.studentGroup.name}: ${most} lektioner i veckan, posten ger ${post.lessonsPerWeek} (samläst med ${beside.join(', ')})`,
      groupId: post.studentGroupId,
    });
  }
  entries.sort((a, b) => a.label.localeCompare(b.label, 'sv'));
  return { code: 'PUB_SHARED_OVER', count: entries.length, entries };
}

/** The year's weekly UNAVAILABLE rules, read once for the checks that ask for them: the clashes, and the teachers' lunches (weekRulesFindings). */
export function weeklyClosedOfYear(tx: PrismaClient, academicYearId: string) {
  const read = () =>
    tx.availabilityConstraint.findMany({
      where: { type: 'UNAVAILABLE', date: null, AND: [constraintsOfYear(academicYearId)] },
      select: {
        type: true,
        resourceType: true,
        userId: true,
        roomId: true,
        studentGroupId: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
      },
    });
  let held: ReturnType<typeof read> | null = null;
  return () => (held ??= read());
}

export const KIND_LABEL: Record<YearClashKind, string> = {
  TEACHER: 'Lärare dubbelbokad',
  ROOM: 'Sal dubbelbokad',
  GROUP: 'Elever dubbelbokade',
  AVAILABILITY: 'Otillgänglig tid',
};

/** What pairing two lessons asks of one: whose it is, which pupils it names and where it is. */
export interface ClashSubject {
  studentGroupId: string;
  extraGroupIds: string[];
  studentIds: string[];
  roomId: string | null;
}

/**
 * Who shares pupils with whom among the groups of the lessons given, and which rooms hold several at once: what PUB_CLASHES and PUB_PARKED_CLASHES (parked-clashes.ts) both pair lessons by.
 * `others` adds the groups and rooms of rows that are not lessons (the förläggningar).
 */
export async function clashPeopleOf(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  own: readonly ClashSubject[],
  others: ReadonlyArray<{ groupIds: string[]; roomId: string | null }> = [],
): Promise<Pick<Parameters<typeof yearClashes>[0], 'studentGroupOf' | 'memberships' | 'halves' | 'replacing' | 'academicYearId' | 'kept' | 'sharedRooms'>> {
  const groupIds = [...new Set([...own.flatMap((lesson) => [lesson.studentGroupId, ...lesson.extraGroupIds]), ...others.flatMap((row) => row.groupIds)])];
  const participantIds = [...new Set(own.flatMap((lesson) => lesson.studentIds))];

  // Halvklasser: a half among the groups, or a class with halves, brings the
  // class and its halves into the reads below — a half answers for the pupils
  // it may hold, a question about its whole class (class-halves.ts).
  const yearHalves = await readHalves(tx, academicYearId);
  const inPlay = new Set(groupIds);
  const halves = yearHalves.filter((half) => inPlay.has(half.id) || inPlay.has(half.halfOfId));
  const classes = [...new Set(halves.map((half) => half.halfOfId))];
  const halfClassIds = new Set(classes);
  const allHalves = yearHalves.filter((half) => halfClassIds.has(half.halfOfId));
  groupIds.push(...[...classes, ...allHalves.map((half) => half.id)].filter((id) => !inPlay.has(id)));
  // Ersättande grupper: the year's groups replacing a subject, and their
  // members with every other group's, so SvA7 beside 7A's svenska is no
  // double booking (replacing-groups.ts) — as the board and the generator see it.
  const replacing = (
    (await tx.studentGroup.findMany({
      where: { academicYearId, replacesSubjectId: { not: null } },
      select: { id: true, replacesSubjectId: true, academicYearId: true },
    })) ?? []
  ).flatMap((group) =>
    group.replacesSubjectId
      ? [{ id: group.id, replacesSubjectId: group.replacesSubjectId, academicYearId: group.academicYearId }]
      : [],
  );
  // The lessons' own groups that keep their members on their own lessons
  // (keptByOf: teaching groups, not halves). Read only beside a replacing group.
  const kept =
    replacing.length === 0
      ? []
      : (
          (await tx.studentGroup.findMany({
            where: { id: { in: [...new Set(own.map((lesson) => lesson.studentGroupId))] }, kind: 'TEACHING_GROUP', halfOfId: null },
            select: { id: true },
          })) ?? []
        ).map((group) => group.id);
  const known = new Set(groupIds);
  groupIds.push(...replacing.map((group) => group.id).filter((id) => !known.has(id)));
  // Active STUDENTs, on both sides, as the generator and the hand edit read
  // them: a pupil who left a split class unplaced would otherwise pair both
  // halves with all their groups at every publish, on the generator's own
  // week, with no placement able to clear it (master-lessons.service rosterOf).
  const memberships = await tx.studentGroupMember.findMany({
    where: { studentGroupId: { in: groupIds }, student: { role: 'STUDENT', isActive: true } },
    select: { studentId: true, studentGroupId: true },
  });
  // The pupils whose class decides a shared-pupil clash, through the year's
  // roster basis — the one the API's own findConflicts reads. A year two
  // steps ahead has no basis (R6, 409); its classes are then read as they
  // stand, which is what the board shows for it too.
  let homes: Array<[string, string | null]> = [];
  try {
    const basis = await rostersOfYear(tx, user, academicYearId);
    const studentIds = [...new Set(memberships.map((row) => row.studentId).concat(participantIds))];
    const home = await readHomePupils(tx, basis, { role: 'STUDENT', isActive: true }, groupIds);
    const named = studentIds.length > 0 ? await readHomeClassesOf(tx, basis, studentIds) : [];
    homes = [
      ...home.map((row) => [row.id, row.studentGroupId] as [string, string | null]),
      ...named.map((row) => [row.id, row.studentGroupId] as [string, string | null]),
    ];
  } catch (error) {
    if (!(error instanceof ConflictException)) throw error;
  }

  // Delade salar: the rooms the school lets hold several lessons at once, with
  // their seats, while Skolregler hold the rule on. Read only when the year has
  // a lesson in a room at all, and then one setting and, with the rule on, one
  // room read; a school that never turned it on is asked nothing more.
  const roomIds = [...new Set([...own, ...others].flatMap((lesson) => (lesson.roomId ? [lesson.roomId] : [])))];
  const sharedMode = roomIds.length === 0 ? 'OFF' : await readSharedMode(tx, { academicYearId });
  const sharedRooms = [...(await readSharedSeats(tx, sharedMode, roomIds))].map(([roomId, seats]) => ({ roomId, seats }));

  return {
    studentGroupOf: homes,
    memberships,
    halves: allHalves,
    ...(replacing.length > 0 ? { replacing, academicYearId, kept } : {}),
    ...(sharedRooms.length > 0 ? { sharedRooms } : {}),
  };
}

/**
 * PUB_CLASHES: what the board paints red (src/common/year-clashes.ts), over
 * the placed lessons, with the board's own inputs — weekly UNAVAILABLE rules
 * of the year, pupils' home classes and teaching groups, pupil buffers.
 */
export async function clashFinding(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  lessons: readonly GateLesson[],
  weekly = weeklyClosedOfYear(tx, academicYearId),
): Promise<GateFinding> {
  return (await clashFindings(tx, user, academicYearId, lessons, weekly))[0]!;
}

/**
 * PUB_CLASHES, and with the year's förläggningar PUB_PLACEMENT_CLASHES (L2e): the förlagda lessons that meet a lesson Generera keeps, by the same rule and on the same reads. A lesson
 * Generera lays again is not listed (it moves by itself), and two förläggningar are the week of förläggningar's own question. Information only: the publish is not held for it.
 */
export async function clashFindings(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  lessons: readonly GateLesson[],
  weekly = weeklyClosedOfYear(tx, academicYearId),
  rows: readonly PlacementLock[] = [],
): Promise<GateFinding[]> {
  const placed = lessons.filter((lesson) => !lesson.isParked);
  if (placed.length === 0) return [{ code: 'PUB_CLASHES', count: 0 }];
  const beside = rows.map((row) => ({
    id: row.id,
    subjectId: row.subjectId!,
    dayOfWeek: row.dayOfWeek,
    startTime: clockOfMinutes(row.startMinutes),
    endTime: clockOfMinutes(row.endMinutes),
    teacherId: row.teacherId ?? null,
    coTeacherId: row.coTeacherId ?? null,
    roomId: row.roomId ?? null,
    studentGroupId: row.groupIds[0]!,
    extraGroupIds: row.groupIds.slice(1),
    recurrence: row.window?.recurrence ?? ('ALL_WEEKS' as const),
    startDate: row.window?.startDate ?? null,
    endDate: row.window?.endDate ?? null,
  }));
  const constraints = await weekly();
  const buffers = await tx.teachingRequirement.findMany({
    where: { academicYearId, OR: [{ minutesBefore: { gt: 0 } }, { minutesAfter: { gt: 0 } }] },
    select: { studentGroupId: true, subjectId: true, minutesBefore: true, minutesAfter: true },
  });
  const people = await clashPeopleOf(tx, user, academicYearId, placed, rows.map((row) => ({ groupIds: row.groupIds, roomId: row.roomId ?? null })));

  // The weeks of a lov no lesson is written in: two lessons that meet only there are no double booking, as the
  // board and the hand edit read them (school-weeks.ts). One query for a year with no break.
  const closedWeeks = await readClosedWeeks(tx, academicYearId);
  const rules: Omit<Parameters<typeof yearClashes>[0], 'lessons'> = {
    constraints: constraints.map((row) => ({
      ...row,
      date: null,
      startTime: clock(row.startTime),
      endTime: clock(row.endTime),
    })),
    ...people,
    pupilBuffers: buffers,
    ...(closedWeeks ? { closedWeeks: { from: closedWeeks.from, to: closedWeeks.to, mondays: [...closedWeeks.mondays] } } : {}),
  };
  const byId = new Map(placed.map((lesson) => [lesson.id, lesson]));
  const pairs = clashPairs(yearClashes({ lessons: placed, ...rules }));
  const found: GateFinding[] = [
    {
      code: 'PUB_CLASHES',
      count: pairs.length,
      entries: pairs.map((pair) => ({
        label: `${KIND_LABEL[pair.kind]}: ${pair.lessonIds
          .map((id) => byId.get(id))
          .filter((lesson): lesson is GateLesson => Boolean(lesson))
          .map(lessonLabel)
          .join(' och ')}`,
        masterLessonId: pair.lessonIds[0],
      })),
    },
  ];
  if (rows.length === 0) return found;

  const stays = new Set(
    placed
      .filter((lesson) =>
        keptByGenerera({
          isGenerated: lesson.isGenerated === true,
          isLocked: lesson.isLocked === true,
          fromPlacement: lesson.fromPlacement === true,
          _count: { extraGroups: lesson.extraGroupIds.length, participants: lesson.studentIds.length },
        }),
      )
      .map((lesson) => lesson.id),
  );
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const meeting = clashPairs(yearClashes({ lessons: [...placed, ...beside], ...rules })).flatMap((pair) => {
    const row = pair.lessonIds.map((id) => rowById.get(id)).find((entry) => entry !== undefined);
    const lessonId = pair.lessonIds.find((id) => !rowById.has(id));
    if (row === undefined || lessonId === undefined || pair.lessonIds.length !== 2 || !stays.has(lessonId)) return [];
    const laid = `${row.subjectName} · ${row.groupName}, ${WEEKDAY[row.dayOfWeek] ?? row.dayOfWeek} ${clockOfMinutes(row.startMinutes)}–${clockOfMinutes(row.endMinutes)}`;
    return [{ label: `${KIND_LABEL[pair.kind]}: ${lessonLabel(byId.get(lessonId)!)} och förlagd ${laid}`, masterLessonId: lessonId }];
  });
  meeting.sort((a, b) => a.label.localeCompare(b.label, 'sv'));
  return [...found, { code: 'PUB_PLACEMENT_CLASHES', count: meeting.length, entries: meeting, info: true }];
}

/** PUB_UNSTAFFED: the timplansposter with no teacher (the generate pre-flight's query). */
export async function unstaffedFinding(tx: PrismaClient, academicYearId: string): Promise<GateFinding> {
  const rows = await readUnstaffedRequirements(tx, academicYearId);
  const named = rows
    .map((row) => ({ id: row.id, label: `${row.subject.name} för ${row.studentGroup.name}` }))
    .sort((a, b) => a.label.localeCompare(b.label, 'sv') || a.id.localeCompare(b.id));
  return {
    code: 'PUB_UNSTAFFED',
    count: named.length,
    entries: named.map((row) => ({ label: row.label, requirementId: row.id })),
  };
}

/** A post of a parallel block, as blockSplitFinding reads it. */
export interface BlockPost {
  studentGroupId: string;
  subjectId: string;
  blockId: string;
  blockName: string;
}

/**
 * PUB_BLOCK_SPLIT: the parallel blocks whose lessons do not all stand
 * together — a member moved by hand away from the others (Block i schemat,
 * src/calendar/block-lessons.ts). Information, never asked about: the board
 * warned when the block was split, and the generation refuses it as partly
 * locked unless all of it is locked; the publish names it so a split nobody meant is seen before the
 * calendar takes it.
 *
 * A block stands together when every slot (day, clock, weeks) holding a
 * lesson of one of its members holds one of every member that has a placed
 * lesson. A member with none is unplaced, which PUB_UNPLACED says; it splits
 * nothing. Counted per lesson standing apart, as the entries name them,
 * each after its block's name. Positions only, not owners: a block made over
 * a timetable that never placed it together stands apart too, and the
 * generation places that one together again, so the finding says where the
 * lessons stand, not what the generation will do.
 */
export function blockSplits(lessons: readonly GateLesson[], posts: readonly BlockPost[]): GateFinding {
  const blocks = new Map<string, { name: string; keys: Set<string> }>();
  for (const post of posts) {
    const block = blocks.get(post.blockId) ?? { name: post.blockName, keys: new Set<string>() };
    block.keys.add(`${post.studentGroupId}:${post.subjectId}`);
    blocks.set(post.blockId, block);
  }
  const placed = new Map<string, GateLesson[]>();
  for (const lesson of lessons) {
    if (lesson.isParked) continue;
    const key = `${lesson.studentGroupId}:${lesson.subjectId}`;
    placed.set(key, [...(placed.get(key) ?? []), lesson]);
  }
  const entries: GateEntry[] = [];
  for (const { name, keys } of [...blocks.values()].sort((a, b) => a.name.localeCompare(b.name, 'sv'))) {
    const standing = [...keys].filter((key) => (placed.get(key) ?? []).length > 0);
    if (standing.length < 2) continue;
    const slots = new Map<string, { keys: Set<string>; lessons: GateLesson[] }>();
    for (const key of standing) {
      for (const lesson of placed.get(key)!) {
        const slot = [lesson.dayOfWeek, lesson.startTime, lesson.endTime, lesson.recurrence, lesson.startDate, lesson.endDate].join('|');
        const entry = slots.get(slot) ?? { keys: new Set<string>(), lessons: [] };
        entry.keys.add(key);
        entry.lessons.push(lesson);
        slots.set(slot, entry);
      }
    }
    const apart = [...slots.values()]
      .filter((slot) => slot.keys.size < standing.length)
      .flatMap((slot) => slot.lessons);
    entries.push(
      ...apart
        .map((lesson) => ({ label: `${name}: ${lessonLabel(lesson)}`, masterLessonId: lesson.id }))
        .sort((a, b) => a.label.localeCompare(b.label, 'sv')),
    );
  }
  return { code: 'PUB_BLOCK_SPLIT', count: entries.length, entries, info: true };
}

/** PUB_BLOCK_SPLIT over the year's blocks, read once. */
export async function blockSplitFinding(
  tx: PrismaClient,
  academicYearId: string,
  lessons: readonly GateLesson[],
): Promise<GateFinding> {
  const rows = await tx.teachingRequirement.findMany({
    where: { academicYearId, blockId: { not: null } },
    select: { studentGroupId: true, subjectId: true, blockId: true, block: { select: { name: true } } },
  });
  return blockSplits(
    lessons,
    rows.flatMap((row) =>
      row.blockId && row.block
        ? [{ studentGroupId: row.studentGroupId, subjectId: row.subjectId, blockId: row.blockId, blockName: row.block.name }]
        : [],
    ),
  );
}

/** The year's halves (Halvklasser), with their class. */
async function readHalves(tx: PrismaClient, academicYearId: string) {
  const rows = await tx.studentGroup.findMany({
    where: { academicYearId, halfOfId: { not: null } },
    select: { id: true, name: true, halfOfId: true, halfOf: { select: { name: true } } },
    orderBy: { name: 'asc' },
  });
  return rows.flatMap((row) =>
    row.halfOfId ? [{ id: row.id, name: row.name, halfOfId: row.halfOfId, className: row.halfOf?.name ?? '' }] : [],
  );
}

/**
 * PUB_EMPTY_HALF (Halvklasser): a half of a class that has lessons in the
 * timetable and no pupil placed in it. Its lessons would reach nobody's
 * week, while the pupils who are meant to have them see nothing — so it is
 * named before the calendar takes it, by the half and its class, and the
 * school's policy says whether that warns or refuses (gateEmptyHalf). A half
 * with no lessons is no business of the publish.
 */
export async function emptyHalfFinding(
  tx: PrismaClient,
  academicYearId: string,
  lessons: readonly GateLesson[],
): Promise<GateFinding> {
  const taught = new Set(
    lessons.filter((lesson) => !lesson.isParked).flatMap((lesson) => [lesson.studentGroupId, ...lesson.extraGroupIds]),
  );
  const halves = (await readHalves(tx, academicYearId)).filter((half) => taught.has(half.id));
  // The active pupils placed in each, as the memberships stand: a pupil who
  // left holds no half.
  const placed =
    halves.length === 0
      ? []
      : await tx.studentGroupMember.findMany({
          where: { studentGroupId: { in: halves.map((half) => half.id) }, student: { role: 'STUDENT', isActive: true } },
          select: { studentGroupId: true },
        });
  const held = new Set(placed.map((row) => row.studentGroupId));
  const empty = halves.filter((half) => !held.has(half.id));
  return {
    code: 'PUB_EMPTY_HALF',
    count: empty.length,
    entries: empty.map((half) => ({ label: `${half.name} (halva av ${half.className})` })),
  };
}

/** A range cut where a dated meal starts to hold and where it has stopped, so that the same meals hold on every day of a part. */
export function mealStretches(range: { from: string; to: string }, meals: ReadonlyArray<{ startDate: Date | null; endDate: Date | null }>): Array<{ from: string; to: string }> {
  const cuts = meals.flatMap((meal) => [...(meal.startDate === null ? [] : [dayOf(meal.startDate)]), ...(meal.endDate === null ? [] : [dayOf(addDays(meal.endDate, 1))])]);
  const starts = [range.from, ...[...new Set(cuts)].filter((day) => day > range.from && day <= range.to).sort()];
  return starts.map((from, index) => ({ from, to: index + 1 < starts.length ? dayOf(addDays(parseDay(starts[index + 1]!), -1)) : range.to }));
}

/**
 * PUB_LUNCH_BREAK: the class-days of the week that is published on which a class has no lunch break (or a lesson on the sitting it is placed in), every lesson that runs in the range counted,
 * locked or not. The engine's own rule asked of the week as it stands (lunch-break.ts `standingOnBoard`), one statement set per weekday; nothing is asked when the school has no lunch rule
 * (PUB_LUNCH_NOT_SET says that). Named by class and weekday, once, whichever periods of the läsår lack it: the lessons that lack it in one period of the range all run at one time in it.
 *
 * A meal the school placed for a part of the läsår is one in the weeks it holds and in no other (g784 LÅG 11): the range is asked in the stretches its dates cut it into, so that a meal of the
 * spring does not stand for the autumn.
 */
export async function lunchBreakFinding(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  schoolId: string,
  range: { from: string; to: string },
): Promise<GateFinding> {
  let basis: RosterBasis = CURRENT;
  try {
    basis = await rostersOfYear(tx, user, academicYearId);
  } catch (error) {
    // A year two steps ahead has no roster basis (R6): its classes are read as they stand, as the clash check does.
    if (!(error instanceof ConflictException)) throw error;
  }
  const reads = new ConflictReads();
  const found = new Map<string, { className: string; dayOfWeek: number }>();
  const dated = await tx.lunchSitting.findMany({ where: { academicYearId, isGenerated: false, OR: [{ startDate: { not: null } }, { endDate: { not: null } }] }, select: { startDate: true, endDate: true } });
  for (const stretch of mealStretches(range, dated)) {
    for (const weekday of [1, 2, 3, 4, 5]) {
      const rule = await readLunchBreakRule(tx, { academicYearId, schoolId, basis, weekday, groupIds: [], published: stretch }, reads, true);
      if (rule === null) return { code: 'PUB_LUNCH_BREAK', count: 0 };
      for (const verdict of rule.standingOnBoard()) found.set(`${verdict.classId}|${weekday}`, { className: verdict.className, dayOfWeek: weekday });
    }
  }
  const days = [...found.values()].sort((a, b) => a.className.localeCompare(b.className, 'sv') || a.dayOfWeek - b.dayOfWeek);
  return { code: 'PUB_LUNCH_BREAK', count: days.length, entries: days.map((entry) => ({ label: `${entry.className}, ${WEEKDAY[entry.dayOfWeek]}` })) };
}

/**
 * PUB_RAST, PUB_DAY_CAP and PUB_RAST_BEFORE: the lessons of the week that is published that lie on a rast of their class's years, the class-days that hold more lessons than the school's Max
 * lektioner per dag, and those with a lesson after a rast that asks for one before it and none before it (board-rast-before.ts, as Generera holds it: a class's day holds the lessons of every
 * group that shares a pupil with it). Each lesson and each day is named with its group, so that the page can open that group's week. A locked lesson counts as any other: Generera does not move it, and says nothing of a rast.
 * The board's reading of both rules (board-rasts.ts, board-day-cap.ts), of the lessons a publication writes and no förläggning, as the lunch break's check reads them. A school with no rast
 * and no maximum is asked nothing more than those two questions.
 */
export async function dayRulesFindings(
  tx: PrismaClient,
  user: AuthenticatedUser,
  academicYearId: string,
  schoolId: string,
  range: { from: string; to: string },
): Promise<GateFinding[]> {
  const rasts = await tx.rast.findMany({ where: { schoolId }, select: { name: true, minGradeLevel: true, maxGradeLevel: true, dayOfWeek: true, startTime: true, endTime: true, requiresLessonBefore: true } });
  const cap = (await tx.lunchSetting.findUnique({ where: { schoolId }, select: { maxLessonsPerDayPerGroup: true } }))?.maxLessonsPerDayPerGroup ?? null;
  if (rasts.length === 0 && cap === null) return [];

  const rows = await tx.masterLesson.findMany({
    where: { academicYearId, isParked: false },
    select: {
      id: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      startDate: true,
      endDate: true,
      recurrence: true,
      studentGroupId: true,
      studentGroup: { select: { name: true } },
      subject: { select: { name: true } },
      extraGroups: { select: { studentGroupId: true, studentGroup: { select: { name: true } } } },
    },
  });
  // What this publication writes: the lessons with a date of theirs in the range (their weekday, their dates, odd or even weeks), as the lunch break's check reads them.
  const from = new Date(`${range.from}T00:00:00.000Z`);
  const to = new Date(`${range.to}T00:00:00.000Z`);
  const lessons = rows
    .filter((row) => runsBetween(row, row.dayOfWeek, from, to))
    .map((row) => ({
      id: row.id,
      day: row.dayOfWeek,
      start: minutes(row.startTime),
      end: minutes(row.endTime),
      startDate: day(row.startDate),
      endDate: day(row.endDate),
      recurrence: row.recurrence,
      subject: row.subject.name,
      groups: [{ id: row.studentGroupId, name: row.studentGroup.name }, ...row.extraGroups.map((extra) => ({ id: extra.studentGroupId, name: extra.studentGroup.name }))],
    }))
    .sort((a, b) => a.day - b.day || a.start - b.start || a.groups[0]!.name.localeCompare(b.groups[0]!.name, 'sv') || (a.id < b.id ? -1 : 1));

  const findings: GateFinding[] = [];
  if (rasts.length > 0 && lessons.length > 0) {
    let basis: RosterBasis = CURRENT;
    try {
      basis = await rostersOfYear(tx, user, academicYearId);
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
    }
    // The rule of a lesson before a rast is the CLASS's, as the generator asks it: every class of the year, whether or not a lesson names it. Its halves are read beside it, for who is in
    // none of them is a question about all of them.
    const yearGroups = asksALessonBefore(rasts) ? await tx.studentGroup.findMany({ where: { academicYearId }, select: { id: true, name: true, kind: true, halfOfId: true } }) : [];
    const classes = yearGroups.filter((group) => group.kind === 'CLASS');
    const groupIds = [
      ...new Set([...lessons.flatMap((lesson) => lesson.groups.map((group) => group.id)), ...classes.map((group) => group.id), ...yearGroups.filter((group) => group.halfOfId !== null).map((group) => group.id)]),
    ];
    const { spans, frames } = await readBoardFacts(tx, {
      academicYearId,
      schoolId,
      basis,
      gradeNumbering: await gradeNumberingOf(tx, academicYearId),
      groupIds,
      weekday: 1,
    });
    const entries: GateEntry[] = [];
    for (const lesson of lessons) {
      for (const group of lesson.groups) {
        const span = spans.get(group.id);
        const hit = span ? rastHit(rastBlocksOf(rasts, { min: span[0], max: span[1] }, lesson.day), lesson.start, lesson.end) : null;
        if (!hit) continue;
        entries.push({ label: `${lesson.subject} · ${group.name}, ${WEEKDAY[lesson.day]} ${clockOfMinutes(lesson.start)} (${hit.name} ${hit.from}–${hit.to})`, masterLessonId: lesson.id, groupId: group.id });
        break;
      }
    }
    findings.push({ code: 'PUB_RAST', count: entries.length, entries });

    if (asksALessonBefore(rasts)) {
      const sharers = await sharersOfGroups(tx, basis, groupIds, yearGroups);
      const lunch = lunchRuleOfSetting(await tx.lunchSetting.findUnique({ where: { schoolId }, select: { lunchEnabled: true, lunchStartTime: true, lunchEndTime: true, lunchMinutes: true } }));
      const servings = lunch === null ? [] : (await readLunchYear(tx, { academicYearId, schoolId })).servings.map((row) => ({ min: row.minGrade, max: row.maxGrade, day: row.dayOfWeek, start: row.startMinutes, end: row.endMinutes }));
      const missing: Array<{ groupId: string; name: string; day: number; rast: string }> = [];
      for (const { id: groupId, name } of classes) {
        const span = spans.get(groupId);
        if (!span) continue;
        const members = sharers.get(groupId) ?? new Set([groupId]);
        for (const weekday of [1, 2, 3, 4, 5]) {
          const stretches = askedStretchesOf({ rasts, years: { min: span[0], max: span[1] }, dayOfWeek: weekday, frame: frameWindow(frames, span, weekday), lunch, servings });
          if (stretches.length === 0) continue;
          const held = lessons
            .filter((lesson) => lesson.day === weekday && lesson.groups.some((group) => members.has(group.id)))
            .map((lesson) => ({ id: lesson.id, dayOfWeek: lesson.day, startMinutes: lesson.start, endMinutes: lesson.end, recurrence: lesson.recurrence, startDate: lesson.startDate, endDate: lesson.endDate }));
          const lost = lessonBeforeLost(stretches, [], held, { startDate: range.from, endDate: range.to });
          if (lost) missing.push({ groupId, name, day: weekday, rast: lost.rast });
        }
      }
      const rows = missing.sort((a, b) => a.name.localeCompare(b.name, 'sv') || a.day - b.day).map((found): GateEntry => ({ label: `${found.name}, ${WEEKDAY[found.day]}: ingen lektion före ${found.rast}`, groupId: found.groupId }));
      findings.push({ code: 'PUB_RAST_BEFORE', count: rows.length, entries: rows });
    }
  }

  if (cap !== null) {
    const byDay = new Map<string, { groupId: string; name: string; day: number; lessons: typeof lessons }>();
    for (const lesson of lessons) {
      for (const group of lesson.groups) {
        const key = `${group.id}|${lesson.day}`;
        const held = byDay.get(key) ?? { groupId: group.id, name: group.name, day: lesson.day, lessons: [] };
        held.lessons.push(lesson);
        byDay.set(key, held);
      }
    }
    const full = [...byDay.values()].filter((held) => held.lessons.length > cap);
    // The läsår's weeks are read only where a lesson of a fuller day has dates: the odd and the even week say the rest.
    const year = full.some((held) => held.lessons.some(isDatedLesson)) ? await readYearSchoolDays(tx, academicYearId) : null;
    const weeks: CapWeek[] | null = year ? capWeeksOfYear(year) : null;
    const entries = full
      .map((held) => ({
        ...held,
        count: mostOnDay(
          held.lessons,
          held.day,
          capWeeksFor(held.lessons, () => weeks?.filter((week) => week.monday === null || dayOf(addDays(parseDay(week.monday), held.day - 1)) >= range.from && dayOf(addDays(parseDay(week.monday), held.day - 1)) <= range.to) ?? null),
        ),
      }))
      .filter((held) => held.count > cap)
      .sort((a, b) => a.name.localeCompare(b.name, 'sv') || a.day - b.day)
      .map((held): GateEntry => ({ label: `${held.name}, ${WEEKDAY[held.day]}: ${held.count} lektioner (högst ${cap})`, groupId: held.groupId }));
    findings.push({ code: 'PUB_DAY_CAP', count: entries.length, entries });
  }
  return findings;
}

/** A post with a distribution rule of its own or of its subject. */
interface PostRuleRow {
  studentGroupId: string;
  subjectId: string;
  ownDistribution: boolean;
  maxLessonsPerDay: number | null;
  minDaysBetween: number | null;
  subjectMaxLessonsPerDay: number | null;
  subjectMinDaysBetween: number | null;
  groupName: string;
}

/** A teacher of a written lesson with a rule of their day. */
interface TeacherRuleRow {
  teacherId: string;
  teacherName: string;
  maxTeachingMinutesPerDay: number | null;
  maxTeachingDaysPerWeek: number | null;
  maxConsecutiveTeachingMinutes: number | null;
  consecutiveBreakMinutes: number | null;
  lunchMinutes: number | null;
  lunchStartTime: Date | null;
  lunchEndTime: Date | null;
  minDailyRestMinutes: number | null;
}

const IN_A_ROW = 'längre undervisning i följd än tjänsten tillåter';
const TOO_MANY_DAYS = 'fler undervisningsdagar i veckan än tjänsten tillåter';

/**
 * PUB_DISTRIBUTION and PUB_TEACHER_DAY (L2d): the posts whose week breaks their ämnesfördelning, and the teachers whose week breaks a rule of their day, among the lessons this publication
 * writes. Week by week over the days of the range, by the two functions the warnings of a hand edit ask (distributionBreaches, teacherDayBreaches); a förläggning that no lesson stands for
 * is not written by a publication and is not counted, as the other checks of the list. No figure of a post is said, to any reader: the days and the stretch are HR's (the entry says `post`,
 * the service records the read, and gatesFor leaves the teacher out for a reader without HR-läs). The lessons are the publish's own, so the rules cost two statements.
 *
 * A lunch or a rest the teacher's work rule owes and the week does not give (common/teacher-times.ts) is a line of PUB_TEACHER_DAY too, named to every reader as the cap is: the work rule
 * is read by all staff. The lunch counts the teacher's reservations (`weekly`, the statement the clashes send), not their lessons at another school.
 */
export async function weekRulesFindings(
  tx: PrismaClient,
  academicYearId: string,
  lessons: readonly GateLesson[],
  range: { from: string; to: string },
  weekly = weeklyClosedOfYear(tx, academicYearId),
): Promise<GateFinding[]> {
  const from = new Date(`${range.from}T00:00:00.000Z`);
  const to = new Date(`${range.to}T00:00:00.000Z`);
  const date = (value: string | null): Date | null => (value === null ? null : new Date(`${value}T00:00:00.000Z`));
  const written = lessons
    .filter((lesson) => !lesson.isParked && runsBetween({ startDate: date(lesson.startDate), endDate: date(lesson.endDate), recurrence: lesson.recurrence }, lesson.dayOfWeek, from, to))
    .map((lesson) => {
      const [hours, mins] = [lesson.startTime, lesson.endTime].map((clockTime) => Number(clockTime.slice(0, 2)) * 60 + Number(clockTime.slice(3, 5)));
      // Held to the range: a week before it or after it is not this publication's.
      const held: TeachingLesson = {
        id: lesson.id,
        dayOfWeek: lesson.dayOfWeek,
        startMinutes: hours!,
        endMinutes: mins!,
        recurrence: lesson.recurrence,
        startDate: lesson.startDate !== null && lesson.startDate > range.from ? lesson.startDate : range.from,
        endDate: lesson.endDate !== null && lesson.endDate < range.to ? lesson.endDate : range.to,
      };
      return { lesson, held };
    });
  if (written.length === 0) return [];

  const teacherIds = [...new Set(written.flatMap(({ lesson }) => [lesson.teacherId, lesson.coTeacherId]).filter((id): id is string => id !== null))];
  // Two statements: the posts are keyed by their class, and a statement that also named "Users" would read as a read of pupils' home classes (roster-readers.inventory.spec.ts).
  const postRows = await tx.$queryRaw<PostRuleRow[]>`
    SELECT r."studentGroupId"::text AS "studentGroupId", r."subjectId"::text AS "subjectId", r."ownDistribution", r."maxLessonsPerDay", r."minDaysBetween",
           s."maxLessonsPerDay" AS "subjectMaxLessonsPerDay", s."minDaysBetween" AS "subjectMinDaysBetween", g."name" AS "groupName"
      FROM "TeachingRequirements" r
      JOIN "Subjects" s ON s."id" = r."subjectId"
      JOIN "StudentGroups" g ON g."id" = r."studentGroupId"
     WHERE r."academicYearId" = ${academicYearId}::uuid AND (r."ownDistribution" OR s."maxLessonsPerDay" IS NOT NULL OR s."minDaysBetween" IS NOT NULL)`;
  const teacherRows = await tx.$queryRaw<TeacherRuleRow[]>`
    SELECT u."id"::text AS "teacherId", u."firstName" || ' ' || u."lastName" AS "teacherName",
           w."maxTeachingMinutesPerDay", e."maxTeachingDaysPerWeek", e."maxConsecutiveTeachingMinutes", e."consecutiveBreakMinutes",
           w."lunchMinutes", w."lunchStartTime", w."lunchEndTime", w."minDailyRestMinutes"
      FROM "Users" u
      LEFT JOIN "TeacherWorkRules" w ON w."userId" = u."id"
            AND (w."maxTeachingMinutesPerDay" IS NOT NULL OR w."lunchMinutes" IS NOT NULL OR w."minDailyRestMinutes" IS NOT NULL)
      LEFT JOIN "TeacherEmployments" e ON e."userId" = u."id" AND e."academicYearId" = ${academicYearId}::uuid
            AND (e."maxTeachingDaysPerWeek" IS NOT NULL OR e."maxConsecutiveTeachingMinutes" IS NOT NULL)
     WHERE u."id" = ANY(${teacherIds}::uuid[]) AND (w."id" IS NOT NULL OR e."id" IS NOT NULL)`;

  const posts = new Map<string, { rule: DistributionRule; groupId: string; groupName: string }>();
  for (const row of postRows ?? []) {
    const rule = effectiveDistribution(row, { maxLessonsPerDay: row.subjectMaxLessonsPerDay, minDaysBetween: row.subjectMinDaysBetween });
    if (hasDistributionRule(rule)) posts.set(`${row.studentGroupId}|${row.subjectId}`, { rule, groupId: row.studentGroupId, groupName: row.groupName });
  }
  const teachers: Array<{ id: string; name: string; rule: TeacherDayRule }> = [];
  const owed: Array<{ id: string; name: string; rule: TeacherTimesRule }> = [];
  for (const row of teacherRows ?? []) {
    const rule: TeacherDayRule = {
      maxTeachingMinutesPerDay: row.maxTeachingMinutesPerDay,
      maxTeachingDaysPerWeek: row.maxTeachingDaysPerWeek,
      maxConsecutiveTeachingMinutes: row.maxConsecutiveTeachingMinutes,
      consecutiveBreakMinutes: row.consecutiveBreakMinutes,
    };
    if (hasTeacherDayRule(rule)) teachers.push({ id: row.teacherId, name: row.teacherName, rule });
    const times = teacherTimesOf({
      lunchMinutes: row.lunchMinutes ?? null,
      lunchStart: row.lunchStartTime ? minutesOfClock(row.lunchStartTime) : null,
      lunchEnd: row.lunchEndTime ? minutesOfClock(row.lunchEndTime) : null,
      restMinutes: row.minDailyRestMinutes ?? null,
    });
    if (times !== null) owed.push({ id: row.teacherId, name: row.teacherName, rule: times });
  }

  // A lesson counts in the post of every class that sits it (lesson-posts.ts), as the generator counts its day for each.
  const ofPost = new Map<string, typeof written>();
  for (const entry of written) {
    for (const groupId of classesOf(entry.lesson.studentGroupId, entry.lesson.extraGroupIds)) {
      const key = `${groupId}|${entry.lesson.subjectId}`;
      if (posts.has(key)) (ofPost.get(key) ?? ofPost.set(key, []).get(key)!).push(entry);
    }
  }
  const distribution: Array<{ name: string; entry: GateEntry }> = [];
  for (const [key, held] of ofPost) {
    const { rule, groupId, groupName } = posts.get(key)!;
    const name = `${held[0]!.lesson.subjectName} · ${groupName}`;
    for (const breach of distributionBreaches(rule, held.map((one) => one.held))) {
      const label =
        breach.kind === 'PER_DAY'
          ? `${name}, ${WEEKDAY[breach.dayOfWeek]}: ${breach.count} lektioner (högst ${breach.maxLessonsPerDay})`
          : `${name}: ${WEEKDAY[breach.firstDay]} och ${WEEKDAY[breach.secondDay]}, ${breach.minDaysBetween === 2 ? 'dagar i följd' : `mindre än ${breach.minDaysBetween} dagar isär`}`;
      distribution.push({ name, entry: { label, groupId } });
    }
  }

  const unnamed = (what: string): string => `En lärare: ${what} (namnet visas för den som har HR-läs)`;
  const days: Array<{ name: string; entry: GateEntry }> = [];
  for (const { id, name, rule } of teachers) {
    const theirs = written.filter(({ lesson }) => lesson.teacherId === id || lesson.coTeacherId === id).map((one) => one.held);
    for (const breach of teacherDayBreaches(rule, theirs)) {
      const entry: GateEntry =
        breach.kind === 'DAILY_CAP'
          ? { label: `${name}, ${WEEKDAY[breach.dayOfWeek]}: över arbetstidsregelns tak för undervisning per dag`, teacherId: id }
          : breach.kind === 'CONSECUTIVE'
            ? { label: `${name}, ${WEEKDAY[breach.dayOfWeek]}: ${IN_A_ROW}`, teacherId: id, post: true, unnamed: unnamed(IN_A_ROW) }
            : { label: `${name}: ${TOO_MANY_DAYS}`, teacherId: id, post: true, unnamed: unnamed(TOO_MANY_DAYS) };
      days.push({ name, entry });
    }
  }

  const reserved = owed.some(({ rule }) => rule.lunch !== null) ? await weekly() : [];
  for (const { id, name, rule } of owed) {
    const theirs = written.filter(({ lesson }) => lesson.teacherId === id || lesson.coTeacherId === id).map((one) => one.held);
    const closed = reserved.flatMap((row) =>
      row.resourceType === 'TEACHER' && row.userId === id && row.dayOfWeek !== null
        ? [{ dayOfWeek: row.dayOfWeek, startMinutes: minutesOfClock(row.startTime), endMinutes: minutesOfClock(row.endTime) }]
        : [],
    );
    // Every lesson is one the publication writes, so each lunch and night they leave short is said once.
    for (const breach of teacherTimesBreaches(rule, theirs, closed, new Set(theirs.map((lesson) => lesson.id)))) {
      const label =
        breach.kind === 'LUNCH'
          ? `${name}, ${WEEKDAY[breach.dayOfWeek]}: ingen lunch på ${breach.minutes} minuter inom arbetstidsregelns fönster`
          : `${name}: för kort vila mellan ${WEEKDAY[breach.firstDay]} och ${WEEKDAY[breach.secondDay]} (${breach.min} minuter krävs)`;
      days.push({ name, entry: { label, teacherId: id } });
    }
  }

  // By name; a post's or a teacher's own entries stay in the order of the week the functions gave them.
  const sorted = (list: typeof days): GateEntry[] => list.sort((a, b) => a.name.localeCompare(b.name, 'sv')).map((found) => found.entry);
  return [
    { code: 'PUB_DISTRIBUTION', count: distribution.length, entries: sorted(distribution) },
    { code: 'PUB_TEACHER_DAY', count: days.length, entries: sorted(days) },
  ];
}

/** group -> itself, every group of `groupIds` that holds a pupil of it, and what the halves of a class add before its pupils are placed (class-halves.ts). */
async function sharersOfGroups(tx: PrismaClient, basis: RosterBasis, groupIds: readonly string[], groups: readonly GroupHalf[]): Promise<Map<string, Set<string>>> {
  const { home, teaching } = await new ConflictReads().pupilsOf(tx, basis, groupIds);
  const groupsOf = new Map<string, Set<string>>();
  const membersOf = new Map<string, Set<string>>();
  const hold = (studentId: string, groupId: string) => {
    (groupsOf.get(studentId) ?? groupsOf.set(studentId, new Set()).get(studentId)!).add(groupId);
    (membersOf.get(groupId) ?? membersOf.set(groupId, new Set()).get(groupId)!).add(studentId);
  };
  for (const row of home) if (row.studentGroupId) hold(row.id, row.studentGroupId);
  for (const row of teaching) hold(row.studentId, row.studentGroupId);
  const sharers = new Map<string, Set<string>>(groupIds.map((id) => [id, new Set([id])]));
  for (const held of groupsOf.values()) for (const one of held) for (const other of held) sharers.get(one)?.add(other);
  for (const [first, second] of halfPairs(groups, membersOf, groupsOf)) {
    sharers.get(first)?.add(second);
    sharers.get(second)?.add(first);
  }
  return sharers;
}

/** PUB_LUNCH_NOT_SET: the publish dialog's old warning, now a named check. */
export async function lunchFinding(tx: PrismaClient, schoolId: string): Promise<GateFinding> {
  const setting = await tx.lunchSetting.findUnique({
    where: { schoolId },
    select: { lunchEnabled: true },
  });
  return { code: 'PUB_LUNCH_NOT_SET', count: setting?.lunchEnabled === true ? 0 : 1 };
}
