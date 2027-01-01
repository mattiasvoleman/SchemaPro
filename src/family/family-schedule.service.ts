import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { keptByOf, leavesLesson, replacedSubjectOf, replacementsOf, yearsOf } from '../common/replacing-groups';
import { requireSchoolId } from '../common/utils/request-context';
import { asDay, dayDate, isoWeekOf, localDateOf, schoolTimezone, shiftDay } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { SUPERVISED_STUDY_NOTE } from '../cover/cover-decisions';
import { hasNewRoom } from '../calendar/room-change';
import type { FamilyScheduleQueryDto } from './dto/family-schedule.dto';
import { STUDENT_NOT_FOUND } from '../common/problems';
import { FAMILY_WEEK_INVALID } from '../common/kept-sentences';

/**
 * A child's PUBLISHED week, as the school shows it to the family.
 *
 * GET /api/v1/family/schedule, for a GUARDIAN (their own children), a STUDENT
 * (themselves) and the SCHOOL_ADMIN (any pupil of the school: "see what a
 * family sees"). A pupil's lessons are bounded by their own arms, which also
 * take them off what a replacing group or a day's move takes them off; of the
 * groups they read only their home class, so the replacing filter below has
 * nothing to do for them and the database's answer stands. Runs in
 * one transaction under the caller's own RLS, where the arms of
 * 20261013090000 are the boundary on WHICH lessons: a guardian reads the
 * lessons their children are taught in and nothing else, whatever this
 * service does. Which COLUMNS, which weeks and the class history are this
 * service's alone, so the lesson arms are granted to the API's role
 * (app_authenticated) and not to PostgREST's: a direct read would carry the
 * note and cancel cause of a whole year of cancellations. On top of RLS it
 * adds three things:
 *
 *   * the per-child split. A guardian of two children reads both children's
 *     lessons in one table, so a sibling's lesson must not appear under the
 *     wrong child: the lessons are matched by THIS child's groups and name;
 *   * the class history (C6). A lesson matched only through the home class is
 *     kept on the dates the child's enrollment segment names that class; a
 *     child who moved class this week shows no lessons of the new class on
 *     the days before the move (and, the arm being keyed on today's class,
 *     none of the old class's either). Teaching groups have no history and
 *     count as of today;
 *   * the whitelist. No note (it carries "Inställd: <aktivitet>" and
 *     "Självstudier under tillsyn"), no cancel cause, no teacher id, no other
 *     pupil, no roster. What a lesson is marked with is a fact and not the
 *     text it was read from: that it is held as supervised study, that it has
 *     another room for the day, and the day and start it had before it was
 *     moved. The lesson's topic and homework (Lektionslogg) are
 *     the teacher's, written for the class; the note to the substitute is
 *     never read here. Teachers are named only by app.family_lesson_staff,
 *     the SECURITY DEFINER function that applies the school's
 *     publicTeacherDisplay as the public viewer does; a substituted or
 *     cancelled lesson names nobody, and the substitute is a boolean.
 *
 * The calendar is the published layer (Publicering, 20261011100000), so no
 * draft is ever read. Times are HH:MM on the school's clock.
 *
 * How far back depends on who asks (assertWeekInRange): a guardian and the
 * administrator from last week, the pupil themselves from the first week of
 * the active läsår.
 */

const SHOWN_STATUSES = ['SCHEDULED', 'COMPLETED', 'CANCELLED'] as const;
type ShownStatus = (typeof SHOWN_STATUSES)[number];

export interface FamilyLesson {
  id: string;
  date: string;
  start: string;
  end: string;
  startsAt: string;
  endsAt: string;
  subjectId: string;
  subject: string;
  subjectColor: string | null;
  room: string | null;
  teachers: string[];
  status: ShownStatus;
  substitute: boolean;
  /**
   * The lesson's log (Lektionslogg, 20261203090000): what it is about and
   * what is to be done before the next one, as its teacher chose to write
   * it; null when nothing is written. Never the note to the substitute.
   */
  topic: string | null;
  homework: string | null;
  /**
   * True when the child is on this lesson because they were moved to it for the day (Elevens lektion
   * för dagen): the lesson is a parallel one to the one they would have had. Nothing of who moved
   * them, and nothing of the lesson they left.
   */
  movedHere: boolean;
  /**
   * The day and start the lesson had before it was moved for its day (CalendarLessons.movedFrom*); null where it stands where it
   * was laid, and on a cancelled one. Nothing of why or by whom, and no room.
   */
  movedFrom: { date: string; start: string } | null;
  /** The lesson is held as supervised study: its teacher is away and nobody stands in. Never true of a cancelled one. */
  supervisedStudy: boolean;
  /** Somebody gave the lesson another room for this day (CalendarLessons.roomChangedFromId). Never true of a cancelled one, and nothing of the room it left. */
  newRoom: boolean;
}

export interface FamilyMeal {
  id: string;
  date: string;
  start: string;
  end: string;
}

export interface FamilyRast extends FamilyMeal {
  name: string;
}

export interface FamilySchedule {
  student: { id: string; firstName: string };
  /**
   * The class a pupil is placed in before they start in it: next year's intake (users/placement.ts). Null once the
   * läsår is the active one or its first day has come, and for a pupil in this year's class.
   */
  upcomingClass: { name: string; from: string } | null;
  /**
   * A class change or a start planned for a later day (PupilChanges), as the family is told it: never a last day, and
   * nothing for the administrator, who has the person's row. Present only where there is one.
   */
  classChange?: PlannedClassChange;
  week: { from: string; to: string; isoWeek: string };
  /** The school's today, so the reader's "i dag" is the school's and not the device's. */
  today: string;
  /**
   * The Mondays of the first and the last week this reader may ask for
   * (assertWeekInRange); `latest` null without an active year. The pages and
   * the app disable stepping past them rather than meeting WEEK_OUT_OF_RANGE.
   */
  bounds: { earliest: string; latest: string | null };
  timezone: string;
  lessons: FamilyLesson[];
  lunches: FamilyMeal[];
  rasts: FamilyRast[];
}

export interface PlannedClassChange {
  kind: 'START' | 'MOVE';
  /** The first day in the class. */
  date: string;
  className: string;
  /** The class the pupil is in until then; null before a start. */
  currentClassName: string | null;
}

interface StaffRow {
  lesson_id: string;
  substitute: boolean;
  labels: string[] | null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const WEEK_OUT_OF_RANGE = 'WEEK_OUT_OF_RANGE';

/** One answer for every pupil the caller may not see: unknown, another family's, another school's, inactive, not a pupil. */
export function studentNotFound(): NotFoundException {
  return new NotFoundException({ message: 'Eleven finns inte.', code: STUDENT_NOT_FOUND });
}

/** A YYYY-MM-DD that exists in the calendar. */
export function isRealDay(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const day = dayDate(value);
  return !Number.isNaN(day.getTime()) && asDay(day) === value;
}

/** "2026-W42" for the week whose Monday is given: the week of its Thursday, counted in the Thursday's year. */
export function isoWeekLabel(monday: string): string {
  const thursday = dayDate(shiftDay(monday, 3));
  const year = thursday.getUTCFullYear();
  const dayOfYear = Math.round((thursday.getTime() - Date.UTC(year, 0, 1)) / 86_400_000);
  return `${year}-W${String(Math.floor(dayOfYear / 7) + 1).padStart(2, '0')}`;
}

/** HH:MM of an instant on the school's clock. */
export function schoolClock(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(instant);
}

/** The child as far as which lessons and which groups are theirs. */
export interface ChildFacts {
  home: string | null;
  teaching: string[];
  /** Home class and teaching groups. */
  groups: string[];
  replacements: ReturnType<typeof replacementsOf>;
  childGroupById: Map<string, { id: string; replacesSubjectId: string | null; academicYearId: string; kind: string; halfOfId: string | null }>;
  yearOf: Map<string, string>;
}

/**
 * Ersättande grupper: the child's replacing groups take them off the class's lessons in their subject, of their läsår (common/replacing-groups.ts). The child's groups, read through
 * student_groups_guardian_select for a guardian (20261211090000), say which replace a subject, the läsår of each, and which are teaching groups that keep the child on their own lessons
 * (keptByOf). A child in no teaching group asks nothing.
 */
export async function childFacts(tx: PrismaClient, child: { id: string; studentGroupId: string | null }): Promise<ChildFacts> {
  const home = child.studentGroupId;
  const teaching = (await tx.studentGroupMember.findMany({ where: { studentId: child.id }, select: { studentGroupId: true } })).map(
    (row) => row.studentGroupId,
  );
  const groups = [...new Set([...(home ? [home] : []), ...teaching])];
  const childGroups =
    teaching.length === 0
      ? []
      : ((await tx.studentGroup.findMany({
          where: { id: { in: groups } },
          select: { id: true, replacesSubjectId: true, academicYearId: true, kind: true, halfOfId: true },
        })) ?? []);
  const yearOf = yearsOf(childGroups);
  return {
    home,
    teaching,
    groups,
    replacements: replacementsOf(teaching, replacedSubjectOf(childGroups), yearOf),
    childGroupById: new Map(childGroups.map((group) => [group.id, group])),
    yearOf,
  };
}

/**
 * The child's own lessons among those `where` finds, dated within [from, to]: the per-child split, the class history, the replacing groups and the day's moves. The one answer to "is this
 * lesson this child's", for the week and for Kommande's homework.
 */
export async function childLessonsAmong(
  tx: PrismaClient,
  schoolId: string,
  childId: string,
  facts: ChildFacts,
  from: string,
  to: string,
  where: Prisma.CalendarLessonWhereInput,
) {
  const { home, teaching, groups, replacements, childGroupById, yearOf } = facts;
  const homeDays = await homeClassDays(tx, childId, home, from, to);
  // A lesson's läsår is its own group's, as the database's readers take it. A guardian reads only the child's groups, so a lesson the child reaches as an extra group (7B's svenska with 7A
  // added) takes the läsår its date lies in instead: a lesson is published within its group's läsår, so the two agree. Where two läsår overlap on the date, the one of the child's group on
  // the lesson decides, else the earlier start (and then the id), so the answer never depends on the read's order. Read only when a replacing group exists.
  const years =
    replacements.length === 0
      ? []
      : ((await tx.academicYear.findMany({
          where: { startDate: { lte: dayDate(to) }, endDate: { gte: dayDate(from) } },
          select: { id: true, startDate: true, endDate: true },
          orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
        })) ?? []);
  const yearOfDate = (date: string, groupIds: readonly string[]): string | undefined => {
    const holding = years.filter((year) => asDay(year.startDate) <= date && date <= asDay(year.endDate));
    if (holding.length <= 1) return holding[0]?.id;
    const childs = new Set(groupIds.map((id) => yearOf.get(id)).filter((year): year is string => year !== undefined));
    return (holding.find((year) => childs.has(year.id)) ?? holding[0])!.id;
  };

  const rows =
    (await tx.calendarLesson.findMany({
      where: {
        ...where,
        // Named here as well as by the callers: a question of the calendar on a day says its school where it is asked.
        schoolId,
        status: { in: [...SHOWN_STATUSES] },
        OR: [
          ...(groups.length > 0 ? [{ studentGroupId: { in: groups } }, { extraGroups: { some: { studentGroupId: { in: groups } } } }] : []),
          { participants: { some: { studentId: childId } } },
        ],
      },
      select: {
        id: true,
        date: true,
        startsAt: true,
        endsAt: true,
        movedFromDate: true,
        movedFromStartsAt: true,
        roomId: true,
        roomChangedFromId: true,
        status: true,
        subjectId: true,
        studentGroupId: true,
        subject: { select: { name: true, color: true } },
        room: { select: { name: true } },
        extraGroups: { select: { studentGroupId: true } },
        participants: { where: { studentId: childId }, select: { studentId: true } },
      },
      orderBy: [{ startsAt: 'asc' }, { endsAt: 'asc' }, { id: 'asc' }],
    })) ?? [];

  // Elevens lektion för dagen: the lessons the child was moved off for a day are not theirs that day, and those they were moved to are. The guardian's arm on the lessons is per guardian and
  // knows nothing of the move (calendar_lessons_guardian_select), so the move is read here, through the guardian's own arm on LessonPupilMoves.
  const rowIds = rows.map((row) => row.id);
  const moves =
    rowIds.length === 0
      ? []
      : ((await tx.lessonPupilMove.findMany({
          where: { studentId: childId, OR: [{ fromLessonId: { in: rowIds } }, { toLessonId: { in: rowIds } }] },
          select: { fromLessonId: true, toLessonId: true },
        })) ?? []);
  const movedOff = new Set(moves.map((move) => move.fromLessonId));
  const movedHere = new Set(moves.map((move) => move.toLessonId));

  const teachingSet = new Set(teaching);
  const own = rows.filter((row) => {
    if (movedOff.has(row.id)) return false;
    if (movedHere.has(row.id)) return true;
    const date = asDay(row.date);
    const named = row.participants.length > 0;
    const viaTeaching = teachingSet.has(row.studentGroupId) || row.extraGroups.some((x) => teachingSet.has(x.studentGroupId));
    const viaHome = home !== null && (row.studentGroupId === home || row.extraGroups.some((x) => x.studentGroupId === home));
    if (named) return true;
    if (!viaTeaching && !(viaHome && homeDays.has(date))) return false;
    if (replacements.length === 0) return true;
    const groupIds = [row.studentGroupId, ...row.extraGroups.map((x) => x.studentGroupId)];
    const year = yearOf.get(row.studentGroupId) ?? yearOfDate(date, groupIds);
    // A läsår it cannot tell takes nobody off: no answer beats last year's.
    if (year === undefined) return true;
    const keptBy = keptByOf(childGroupById.get(row.studentGroupId));
    return !leavesLesson(
      replacements,
      { subjectId: row.subjectId, groupIds, academicYearId: year, ...(keptBy === undefined ? {} : { keptBy }) },
      false,
      teaching,
    );
  });
  return { rows: own, movedHere, homeDays };
}

/**
 * The dates of [from, to] on which the child's home class was `home`, according to the enrollment segments ([validFrom, validTo), validTo null open). A date no segment covers is not one:
 * before a pupil's first segment, the class's lessons were not theirs.
 */
async function homeClassDays(tx: PrismaClient, studentId: string, home: string | null, from: string, to: string): Promise<Set<string>> {
  const days = new Set<string>();
  if (!home) return days;
  const segments =
    (await tx.studentEnrollment.findMany({
      where: {
        studentId,
        studentGroupId: home,
        validFrom: { lte: dayDate(to) },
        OR: [{ validTo: null }, { validTo: { gt: dayDate(from) } }],
      },
      select: { validFrom: true, validTo: true },
    })) ?? [];
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    if (segments.some((s) => asDay(s.validFrom) <= day && (s.validTo === null || day < asDay(s.validTo)))) days.add(day);
  }
  return days;
}

/**
 * The database says which change the family may see (app.family_planned_class_changes: a waiting start or move of their
 * own, or a linked child's, class; the planned end never). A day that has come is the job's, and no news.
 */
async function plannedClassChange(tx: PrismaClient, studentId: string, today: string): Promise<PlannedClassChange | undefined> {
  const rows = await tx.$queryRaw<Array<{ kind: 'START' | 'MOVE'; day: Date; class_name: string; current_class_name: string | null }>>(
    Prisma.sql`SELECT kind, day, class_name, current_class_name FROM app.family_planned_class_changes() WHERE student_id = ${studentId}::uuid`,
  );
  const row = rows?.[0];
  if (!row) return undefined;
  const date = asDay(row.day);
  return date > today ? { kind: row.kind, date, className: row.class_name, currentClassName: row.current_class_name } : undefined;
}

type HomeClass = { name: string; academicYear: { isActive: boolean; startDate: Date } } | null | undefined;

function upcomingClassOf(home: HomeClass, today: string): FamilySchedule['upcomingClass'] {
  if (!home || home.academicYear.isActive) return null;
  const from = asDay(home.academicYear.startDate);
  return from > today ? { name: home.name, from } : null;
}

@Injectable()
export class FamilyScheduleService {
  constructor(private readonly prisma: PrismaService) {}

  async week(query: FamilyScheduleQueryDto, user: AuthenticatedUser): Promise<FamilySchedule> {
    const schoolId = requireSchoolId(user);
    if (query.week !== undefined && !isRealDay(query.week)) {
      throw new BadRequestException({ message: 'week: ett datum som finns, ÅÅÅÅ-MM-DD.', code: FAMILY_WEEK_INVALID });
    }
    // A pupil asks about themselves alone: any other id is the same 404 as a stranger's, before anything is read.
    if (user.role === Role.STUDENT && query.studentId !== user.userId) throw studentNotFound();
    return this.prisma.withRls(user, async (tx) => {
      // For a guardian, users_guardian_children_select answers linked children
      // only; isActive and role make a pupil who left, or a linked adult, the
      // same 404 as a stranger.
      const child = await tx.user.findFirst({
        where: { id: query.studentId, role: 'STUDENT', isActive: true },
        select: {
          id: true,
          firstName: true,
          studentGroupId: true,
          studentGroup: { select: { name: true, academicYear: { select: { isActive: true, startDate: true } } } },
        },
      });
      if (!child) throw studentNotFound();

      const timezone = await schoolTimezone(tx, schoolId);
      const today = await this.schoolToday(tx, timezone);
      const upcomingClass = upcomingClassOf(child.studentGroup, today);
      const classChange =
        user.role === Role.STUDENT || user.role === Role.GUARDIAN ? await plannedClassChange(tx, child.id, today) : undefined;
      const { from, to } = isoWeekOf(query.week ?? today);
      const { bounds, pastYear } = await this.assertWeekInRange(tx, from, to, today, user.role === Role.STUDENT);
      if (pastYear) {
        // A week past the active year (the summer): nothing is published
        // there, so it is empty rather than a 400 the pages would show before
        // the reader did anything.
        return {
          student: { id: child.id, firstName: child.firstName },
          upcomingClass,
          ...(classChange ? { classChange } : {}),
          week: { from, to, isoWeek: isoWeekLabel(from) },
          today,
          bounds,
          timezone,
          lessons: [],
          lunches: [],
          rasts: [],
        };
      }

      const facts = await childFacts(tx, child);
      const { home } = facts;
      const { rows: lessons, movedHere, homeDays } = await childLessonsAmong(tx, schoolId, child.id, facts, from, to, {
        date: { gte: dayDate(from), lte: dayDate(to) },
      });

      const staff = await this.staff(
        tx,
        lessons.map((lesson) => lesson.id),
      );
      const logs = await this.logs(
        tx,
        lessons.map((lesson) => lesson.id),
      );
      const study = await this.supervisedStudy(
        tx,
        lessons.filter((lesson) => lesson.status !== 'CANCELLED').map((lesson) => lesson.id),
      );

      const [lunches, rasts] = home
        ? await Promise.all([
            tx.calendarLunch.findMany({
              where: { studentGroupId: home, date: { gte: dayDate(from), lte: dayDate(to) } },
              select: { id: true, date: true, startsAt: true, endsAt: true },
              orderBy: [{ startsAt: 'asc' }],
            }),
            tx.calendarRast.findMany({
              where: { studentGroupId: home, date: { gte: dayDate(from), lte: dayDate(to) } },
              select: { id: true, date: true, startsAt: true, endsAt: true, name: true },
              orderBy: [{ startsAt: 'asc' }],
            }),
          ])
        : [[], []];

      // The week is the pupil's (SCHEDULE): their lessons, the ones they are
      // named on alone included. Recorded for the guardian, whose only way to
      // it this is, and for the admin who looks at what the family sees (a
      // pupil's own read is nobody else's data, and the function writes none). The
      // teachers are named only as the public viewer names them, so they are
      // not. A summer week past the year (above) reads no lesson and writes no
      // row.
      await recordRead(tx, 'SCHEDULE', [child.id], user.channel);

      return {
        student: { id: child.id, firstName: child.firstName },
        upcomingClass,
        ...(classChange ? { classChange } : {}),
        week: { from, to, isoWeek: isoWeekLabel(from) },
        today,
        bounds,
        timezone,
        lessons: lessons.map((row) => {
          const said = staff.get(row.id);
          return {
            id: row.id,
            date: asDay(row.date),
            start: schoolClock(row.startsAt, timezone),
            end: schoolClock(row.endsAt, timezone),
            startsAt: row.startsAt.toISOString(),
            endsAt: row.endsAt.toISOString(),
            subjectId: row.subjectId,
            subject: row.subject.name,
            subjectColor: row.subject.color ?? null,
            room: row.room?.name ?? null,
            teachers: said?.labels ?? [],
            status: row.status as ShownStatus,
            substitute: said?.substitute ?? false,
            topic: logs.get(row.id)?.topic ?? null,
            homework: logs.get(row.id)?.homework ?? null,
            movedHere: movedHere.has(row.id),
            movedFrom:
              row.status !== 'CANCELLED' && row.movedFromDate && row.movedFromStartsAt
                ? { date: asDay(row.movedFromDate), start: schoolClock(row.movedFromStartsAt, timezone) }
                : null,
            // The note stays where a vikarie is put in afterwards (assignSubstitute writes a note only when one is sent): then somebody does stand in.
            supervisedStudy: study.has(row.id) && !said?.substitute,
            newRoom: hasNewRoom(row),
          };
        }),
        lunches: (lunches ?? [])
          .filter((meal) => homeDays.has(asDay(meal.date)))
          .map((meal) => ({
            id: meal.id,
            date: asDay(meal.date),
            start: schoolClock(meal.startsAt, timezone),
            end: schoolClock(meal.endsAt, timezone),
          })),
        rasts: (rasts ?? [])
          .filter((rast) => homeDays.has(asDay(rast.date)))
          .map((rast) => ({
            id: rast.id,
            date: asDay(rast.date),
            start: schoolClock(rast.startsAt, timezone),
            end: schoolClock(rast.endsAt, timezone),
            name: rast.name,
          })),
      };
    });
  }

  /** The school's today, on the database's clock (app.school_today()). */
  private async schoolToday(tx: PrismaClient, timezone: string): Promise<string> {
    const rows = await tx.$queryRaw<{ today: string }[]>`SELECT app.school_today()::text AS today`;
    return rows?.[0]?.today ?? localDateOf(new Date(), timezone);
  }

  /**
   * Which weeks a reader is shown.
   *
   * For a guardian and the administrator, the viewer's bound
   * (20261011133000): a week that ended more than seven days before today, or
   * starts after the active läsår has ended, is not shown. Paging through
   * history would rebuild a record of cancellations; a week past the year has
   * nothing published. Without an active year only the first bound applies.
   *
   * The pupil reads their own week back to the first week of the active
   * läsår: what a lesson they have had was about, and its läxa, is theirs to
   * look up before a test. The class history still decides which of the home
   * class's lessons were theirs (childLessonsAmong).
   *
   * One exception for everybody: the week holding today is always answered,
   * empty when it starts past the year (`pastYear`). Between the year's end
   * and the next year's activation the default request would otherwise be a
   * 400 that no reader can step out of. The pupil is also answered, empty,
   * for the weeks between the year's end and that one, or the arrows could not
   * take them back to the year.
   */
  private async assertWeekInRange(
    tx: PrismaClient,
    from: string,
    to: string,
    today: string,
    pupil: boolean,
  ): Promise<{ bounds: { earliest: string; latest: string | null }; pastYear: boolean }> {
    const year = await tx.academicYear.findFirst({ where: { isActive: true }, select: { startDate: true, endDate: true } });
    const yearEnd = year ? asDay(year.endDate) : null;
    const thisWeek = isoWeekOf(today).from;
    const pastYear = yearEnd !== null && from > yearEnd;
    // The first day a shown week has to reach.
    const recent = shiftDay(today, -7);
    const yearStart = pupil && year ? asDay(year.startDate) : null;
    const floor = yearStart !== null && yearStart < recent ? yearStart : recent;
    if (to < floor || (pastYear && (pupil ? from > thisWeek : from !== thisWeek))) {
      throw new BadRequestException({ message: 'Veckan ligger utanför det som går att visa.', code: WEEK_OUT_OF_RANGE });
    }
    // The same rule read as Mondays: the week holding the floor is the first
    // whose Sunday is not before it, the week holding the year's last day the
    // last that starts inside the year; this week is always one of them. A
    // floor of today − 7 past the year leaves this week alone.
    const floorWeek = isoWeekOf(floor).from;
    const earliest = yearEnd !== null && floorWeek > yearEnd ? thisWeek : floorWeek;
    const yearsLast = yearEnd === null ? null : isoWeekOf(yearEnd).from;
    const latest = yearsLast === null ? null : yearsLast < thisWeek ? thisWeek : yearsLast;
    return { bounds: { earliest, latest }, pastYear };
  }

  /**
   * The logs of the week's lessons (lesson_logs_family_select: a lesson the
   * caller can read, which these are). Topic and homework only: the note to
   * the substitute is another table, which no family arm reaches. Part of the
   * week, and recorded with it (SCHEDULE).
   */
  private async logs(
    tx: PrismaClient,
    lessonIds: string[],
  ): Promise<Map<string, { topic: string | null; homework: string | null }>> {
    if (lessonIds.length === 0) return new Map();
    const rows =
      (await tx.lessonLog.findMany({
        where: { calendarLessonId: { in: lessonIds } },
        select: { calendarLessonId: true, topic: true, homework: true },
      })) ?? [];
    return new Map(rows.map((row) => [row.calendarLessonId, { topic: row.topic, homework: row.homework }]));
  }

  /**
   * Which of these lessons are held as supervised study. The note says it: cover.service.ts writes SUPERVISED_STUDY_NOTE, and a
   * later move may add words of its own after " · " (calendar-lessons.service.ts). The database decides that and answers with
   * ids only, so no note's text is read here.
   */
  private async supervisedStudy(tx: PrismaClient, lessonIds: string[]): Promise<Set<string>> {
    if (lessonIds.length === 0) return new Set();
    const rows =
      (await tx.calendarLesson.findMany({
        where: {
          id: { in: lessonIds },
          OR: [{ note: SUPERVISED_STUDY_NOTE }, { note: { startsWith: `${SUPERVISED_STUDY_NOTE} · ` } }],
        },
        select: { id: true },
      })) ?? [];
    return new Set(rows.map((row) => row.id));
  }

  /** app.family_lesson_staff: the substitute flag and the teachers as the school names them to families. */
  private async staff(tx: PrismaClient, lessonIds: string[]): Promise<Map<string, { substitute: boolean; labels: string[] }>> {
    if (lessonIds.length === 0) return new Map();
    const rows =
      (await tx.$queryRaw<StaffRow[]>(
        Prisma.sql`SELECT lesson_id::text AS lesson_id, substitute, labels FROM app.family_lesson_staff(${lessonIds}::uuid[])`,
      )) ?? [];
    return new Map(rows.map((row) => [row.lesson_id, { substitute: row.substitute === true, labels: row.labels ?? [] }]));
  }
}
