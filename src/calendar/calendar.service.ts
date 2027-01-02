import { toNioarig } from '../common/grade-numbering';
import { sittingHoldsDay, windowOf, type SittingWindow } from '../common/lunch-window';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { claimYearPublication } from '../publication/publish-mode';
import { teacherHandoverRunning, yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';
import { runsOn } from './lesson-recurrence';
import { takesOf } from './moved-from';
import {
  breakCoversGroup as breakCoversGrade,
  breakDaysOf,
  clampDate,
  closuresByDateOf,
  coversTime,
  isoWeekday,
  iterateDates,
  maxDate,
  parseUtcDate,
  publishSkips,
  timeToString,
  toDateString,
  type PublishDaysContext,
} from './publish-days';
import { publishedRastsFor } from './rasts-for-span';
import { writeLessons, writeLunches, writeRasts, type LessonInsert, type LunchUpsert, type RastInsert } from './materialise-writes';
import { asModelError } from './materialise-refusals';
import { createBreather } from '../common/breather';
import { requireSchoolId } from '../common/utils/request-context';
import { todayInZone, zonedTimeToUtc } from '../common/utils/time';
import type { PublishScheduleDto } from './dto/publish-schedule.dto';
import { ACADEMIC_YEAR_NOT_FOUND, DATE_RANGE_ORDER, NO_MASTER_TIMETABLE } from '../common/problems';

/**
 * The notes publish writes on a lesson it cancels for a closed teacher or
 * room. Fixed text, read by pupils and guardians; migration 20261009090000
 * backfilled `cancelCause` from exactly these two strings, so they are not
 * reworded without a migration saying what the old rows were.
 */
export const PUBLISH_NOTE_TEACHER_UNAVAILABLE = 'Inställd: läraren är inte tillgänglig detta datum.';
export const PUBLISH_NOTE_ROOM_UNAVAILABLE = 'Inställd: salen är inte tillgänglig detta datum.';

export interface PublishResult {
  /** SCHEDULED rows written. Never includes a lesson nobody can hold. */
  created: number;
  /**
   * Rows written CANCELLED because the teacher or the room was already spoken
   * for that date. The class is still here and expecting the lesson, so a hole
   * in their schedule with no explanation would be the worse answer — and the
   * substitute workflow finds these by querying the calendar, so a lesson that
   * was never written is invisible to the very process meant to cover it.
   */
  cancelled: number;
  /**
   * Lessons deliberately not written: already materialized, or on a day the
   * class is not in school at all — a dated group closure, or a lov. They are
   * one number because they have one meaning for the caller ("nothing to do
   * here"), and no counter separates the reasons; a report that wants to know
   * how many lessons a lov cost has to ask the breaks, not this.
   */
  skipped: number;
  fromDate: string;
  toDate: string;
}

/** One template as materialise reads it: the master lesson select below. */
export interface MaterialiseTemplate {
  id: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  extraGroups: { studentGroupId: string }[];
  participants: { studentId: string }[];
  roomId: string | null;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
}

/**
 * What only Publicering asks of the materialiser. Absent — the old route, and
 * every DIRECT publish — the materialiser is what it always was.
 */
export interface MaterialiseOptions {
  /**
   * The templates to materialise instead of the year's master lessons: a
   * DRAFT school's refill publishes its PUBLISHED snapshot, not its draft.
   * The caller leaves the parked ones out, as the default read does.
   */
  templates?: MaterialiseTemplate[];
  /**
   * The meals to materialise instead of the year's lunch sittings: the
   * refill's PUBLISHED snapshot of them (PublishedLunchSittings), since in
   * DRAFT the sittings are the draft as much as the masters are.
   */
  sittings?: MaterialiseSitting[];
  /** Write no lesson starting at or before this instant (DRAFT never writes the past). */
  notBefore?: Date;
  /**
   * Count and write nothing (G2: the board's "Inte i kalendern"). The same walk
   * answers, so the figure is the one a publication of the window would give.
   * Meals and rasts are neither read nor cleared: neither decides whether a
   * lesson is written.
   */
  countOnly?: boolean;
  /**
   * Lay only these groups' days: their lessons, meals and rasts, and clear
   * only their rasts. A lov taken back puts back what it closed and nothing of
   * the classes whose days it did not open (school-break-opening.ts).
   */
  onlyGroups?: ReadonlySet<string>;
}

/**
 * One lunch sitting as materialise reads it. `startDate` and `endDate` are the
 * weeks it holds (src/common/lunch-window.ts): a class may eat at another time
 * in another part of the läsår, and the sitting for a date is the one that
 * holds it. Absent or null is the whole läsår, as every sitting was.
 */
export interface MaterialiseSitting {
  studentGroupId: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  startDate?: Date | null;
  endDate?: Date | null;
}

/**
 * The window a publish materialises: the request's dates clamped to the
 * läsår, from the school's today when no start is given. POST /publications
 * asks the same function, so its validity range is exactly the window the
 * calendar was materialised over.
 *
 * "Today" was the UTC day, and for the hour or two after local midnight that
 * is yesterday in Stockholm. A regeneration sweeps the calendar from the
 * school's today and keeps yesterday's lessons; the publish that refills it is
 * the other half of the same replacement. Both ask todayInZone of the school's
 * Schools.timezone: the sweep through regenerationSweepDay
 * (OptimizationProxyService), this through the läsår's school. Each asks at
 * its own instant, so they name the same day when the regeneration and the
 * publish fall on the same school day. Started on UTC's, a dateless publish at
 * 00:30 wrote yesterday over again for the new masters, beside the yesterday
 * the sweep had kept. The web always sends the start, and sends the
 * school's today (defaultPublishWindow), so only a caller that leaves the
 * dates out ever reads this default.
 */
export function publishWindow(
  year: { startDate: Date; endDate: Date; timezone: string },
  dto: { fromDate?: string; toDate?: string },
  now: Date = new Date(),
): { fromDate: string; toDate: string } {
  const yearStart = toDateString(year.startDate);
  const yearEnd = toDateString(year.endDate);
  const today = toDateString(todayInZone(year.timezone, now));
  const fromDate = clampDate(dto.fromDate ?? maxDate(yearStart, today), yearStart, yearEnd);
  const toDate = clampDate(dto.toDate ?? yearEnd, yearStart, yearEnd);
  if (fromDate > toDate) {
    throw new BadRequestException({ message: 'fromDate must not be after toDate.', code: DATE_RANGE_ORDER });
  }
  return { fromDate, toDate };
}

/**
 * Materializes the weekly `MasterLesson` template into concrete, dated
 * `CalendarLessons` — the records that schedule views, attendance and the
 * mobile app operate on.
 *
 * Idempotency: a (masterLessonId, date) pair is only materialized once, so
 * re-publishing after regenerating part of the schedule is safe and never
 * duplicates lessons or touches lessons that already carry attendance.
 *
 * That key is the *template* id, which is why it only holds as long as no
 * dated lesson outlives its template. The FK is ON DELETE SET NULL, so an
 * orphaned row carries `masterLessonId = null`, matches no key below, and is
 * published straight over — a regenerated week used to come back doubled for
 * exactly that reason. Whoever replaces a generated timetable therefore
 * deletes its future materializations in the same transaction; see
 * OptimizationProxyService.persistMasterLessons.
 *
 * Concurrency: the idempotency set is read once, at the start, so two
 * publications of one läsår at the same moment would each see the other's rows
 * as absent and both insert. materialise() does not separate them itself: every
 * publication holds the läsår's publication before it reads anything
 * (claimYearPublication, publish-mode.ts; in Utkast the exclusive publication
 * lock too), and a refill holds the exclusive publication lock alone. The second
 * one answers 409 PUBLISH_IN_PROGRESS.
 *
 * Holidays: two independent sources, and neither ever writes anything — they
 * only suppress. A full-day `UNAVAILABLE` constraint on a student group with a
 * concrete `date` closes that one group's day. A `SchoolBreak` closes the day
 * for the whole school, or for the span of years it names; it has no clock
 * part at all, because a lov takes the day. Both are decided on the school's
 * local calendar date, which is the unit this method walks in.
 */
@Injectable()
export class CalendarService {
  private readonly logger = new Logger(CalendarService.name);

  constructor(private readonly prisma: PrismaService) {}

  async publish(dto: PublishScheduleDto, user: AuthenticatedUser): Promise<PublishResult> {
    const schoolId = requireSchoolId(user);

    return this.prisma.withRls(
      user,
      async (tx) => {
        await claimYearPublication(tx, schoolId, dto.academicYearId);
        if (await yearHasRunningHandover(tx, dto.academicYearId)) throw teacherHandoverRunning();
        return this.materialise(tx, schoolId, dto);
      },
      { timeoutMs: 120_000 },
    );
  }

  /**
   * publish() inside a transaction the CALLER holds: the one materialiser.
   *
   * POST /publications (src/publication) runs its gates, this, and its log
   * row in one transaction, and its preview runs this in a transaction it
   * rolls back — so the counts an admin is shown before publishing are this
   * method's own, not an estimate of them. publish() is exactly this in a
   * transaction of its own, so the legacy route writes what it always wrote.
   */
  async materialise(
    tx: PrismaClient,
    schoolId: string,
    dto: PublishScheduleDto,
    options: MaterialiseOptions = {},
  ): Promise<PublishResult> {
    const year = await tx.academicYear.findUnique({
      where: { id: dto.academicYearId },
      select: {
        id: true,
        startDate: true,
        endDate: true,
        gradeNumbering: true,
        school: { select: { timezone: true } },
      },
    });
    if (!year) {
      throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
    }

    const timezone = year.school.timezone;
    const { fromDate, toDate } = publishWindow({ startDate: year.startDate, endDate: year.endDate, timezone }, dto);

    const yearLessons = options.templates ?? await tx.masterLesson.findMany({
      // A parked lesson is not on the timetable, so it is not on the
      // calendar either. Its remembered slot is not a placement.
      where: { academicYearId: dto.academicYearId, isParked: false },
      select: {
        id: true,
        subjectId: true,
        studentGroupId: true,
        teacherId: true,
    coTeacherId: true,
    extraGroups: { select: { studentGroupId: true } },
    participants: { select: { studentId: true } },
        roomId: true,
        recurrence: true,
        startDate: true,
        endDate: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
      },
    });
    if (yearLessons.length === 0) {
      throw new BadRequestException(
        { message: 'No master timetable exists for this academic year. Generate a schedule first.', code: NO_MASTER_TIMETABLE },
      );
    }
    const only = options.onlyGroups;
    const masterLessons = only ? yearLessons.filter((lesson) => only.has(lesson.studentGroupId)) : yearLessons;

    // Group templates by ISO weekday for fast per-date lookup.
    const byWeekday = new Map<number, typeof masterLessons>();
    for (const lesson of masterLessons) {
      const list = byWeekday.get(lesson.dayOfWeek) ?? [];
      list.push(lesson);
      byWeekday.set(lesson.dayOfWeek, list);
    }

    // Existing materializations in the window (idempotency set).
    const existing = await tx.calendarLesson.findMany({
      where: {
        masterLessonId: { in: masterLessons.map((lesson) => lesson.id) },
        date: { gte: parseUtcDate(fromDate), lte: parseUtcDate(toDate) },
      },
      select: { masterLessonId: true, date: true, movedFromDate: true, startsAt: true, status: true },
    });
    // A row takes its own day (takesOf): one moved in from another week is not this day’s lesson, and stands in its way only at the very time it is held.
    const existingKeys = new Set(existing.flatMap((row) => takesOf(row).map((key) => `${row.masterLessonId}:${key}`)));
    // A lesson moved for its date is that week's lesson still (movedFromDate, moved-from.ts): neither the day it was moved from nor the day its lesson of the grundschema has in that week, which
    // may be another one since (movedRowUnder leaves the row where the new place has begun), gets a second one. Read a week wider, since the two days may lie on each side of the window's ends.
    const movedAway = await tx.$queryRaw<Array<{ masterLessonId: string; date: string }>>(Prisma.sql`
      SELECT "masterLessonId", "movedFromDate"::text AS "date"
        FROM "CalendarLessons"
       WHERE "schoolId" = ${schoolId}::uuid AND "masterLessonId" = ANY(${masterLessons.map((lesson) => lesson.id)}::uuid[])
         AND "movedFromDate" >= ${fromDate}::date - 6 AND "movedFromDate" <= ${toDate}::date + 6
    `);
    const weekdayOf = new Map(masterLessons.map((lesson) => [lesson.id, lesson.dayOfWeek]));
    for (const move of movedAway) {
      const origin = parseUtcDate(move.date);
      origin.setUTCDate(origin.getUTCDate() + weekdayOf.get(move.masterLessonId)! - isoWeekday(move.date));
      existingKeys.add(`${move.masterLessonId}:${move.date}`);
      existingKeys.add(`${move.masterLessonId}:${toDateString(origin)}`);
    }

    /*
     * Every dated closure in the window, not only whole-day class holidays.
     *
     * This used to ask for STUDENT_GROUP rows and then throw away anything
     * that was not a full day, so a teacher marked away on a Tuesday, or a
     * room closed for two hours, was materialised over regardless: the
     * school had said the lesson could not be held and the calendar said it
     * would be.
     *
     * PREFERRED_FREE and PREFERRED_BUSY stay out on purpose. They are
     * wishes the solver trades off, not statements that a date cannot be
     * held, and treating a wish as a closure would silently delete lessons
     * a school only nudged.
     */
    const closures = await tx.availabilityConstraint.findMany({
      where: {
        type: 'UNAVAILABLE',
        date: { not: null, gte: parseUtcDate(fromDate), lte: parseUtcDate(toDate) },
      },
      select: {
        resourceType: true,
        userId: true,
        roomId: true,
        studentGroupId: true,
        minGradeLevel: true,
        maxGradeLevel: true,
        date: true,
        startTime: true,
        endTime: true,
      },
    });
    const closuresByDate = closuresByDateOf(closures);

    /*
     * Lov och studiedagar overlapping the window.
     *
     * A break is a named range belonging to the school rather than to a
     * resource, which is exactly why it is a second query and not more
     * rows in the one above: a constraint names ONE resource on ONE date
     * and can say "åk 7 cannot be taught on the 26th", but nothing in
     * `ConstraintResource` means "everybody", and a sportlov entered that
     * way was a row per day per group.
     *
     * `kind` is not selected, and that is the point: HOLIDAY and STAFF_DAY
     * suppress identically. What separates them is what the day MEANS for
     * staff — a studiedag is a working day, a jullov is not — not whether
     * anyone is taught, and nobody is taught on either. Do not add a branch
     * on it here; the reports that count the two apart read the breaks.
     */
    const breaks = await tx.schoolBreak.findMany({
      where: {
        academicYearId: dto.academicYearId,
        // Inclusive at both ends, so overlap is start<=windowEnd and
        // end>=windowStart — not containment. A jullov that begins before
        // the window still closes the days of it that fall inside.
        startDate: { lte: parseUtcDate(toDate) },
        endDate: { gte: parseUtcDate(fromDate) },
      },
      select: {
        startDate: true,
        endDate: true,
        minGradeLevel: true,
        maxGradeLevel: true,
      },
    });

    /*
     * Expanded onto local calendar days, clipped to the window.
     *
     * The dates are the unit the loop below walks in and the unit each
     * `startsAt` is BUILT from, so a break and a lesson meet here as two
     * "YYYY-MM-DD" strings and never as a range and an instant. Testing
     * the instant against the range is the off-by-a-day this keeps out:
     * 22:15Z on the 25th is a lesson at 00:15 on the 26th in Stockholm,
     * and a lov starting the 26th has to take it. Same trap `coversTime`
     * exists for, one level up.
     *
     * Expanding rather than scanning the ranges per date because a läsår
     * holds a few dozen breaks against a couple of hundred dates, and the
     * map keeps the shape of `closuresByDate` right above it.
     */
    const breakDays = breakDaysOf(breaks, fromDate, toDate);

    // The year of each class, for GRADE_LEVEL closures and for breaks that
    // narrow themselves to a span of years. Read only when something in the
    // window actually asks the question, so an ordinary publish — no grade
    // closures, a school-wide lov — still pays nothing for it.
    //
    // The rasts add a third reason to want it, and an unconditional one: a
    // rast is declared for a SPAN OF YEARS and published to a CLASS, so the
    // walk below cannot start without knowing which year each class is in.
    const rasts = options.countOnly ? [] : await tx.rast.findMany({
      where: { school: { academicYears: { some: { id: dto.academicYearId } } } },
      select: {
        name: true,
        minGradeLevel: true,
        maxGradeLevel: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
      },
      // Of two rasts with the same start and end the first is published: the web board's order, so the name does not turn with the heap.
      orderBy: [{ minGradeLevel: 'asc' }, { id: 'asc' }],
    });

    const gradeOfGroup = new Map<string, number | null>();
    const classIds: string[] = [];
    if (
      rasts.length > 0 ||
      closures.some((closure) => closure.resourceType === 'GRADE_LEVEL') ||
      breaks.some(
        (entry) => entry.minGradeLevel !== null || entry.maxGradeLevel !== null,
      )
    ) {
      const groups = await tx.studentGroup.findMany({
        where: { academicYearId: dto.academicYearId },
        select: { id: true, gradeLevel: true, kind: true },
      });
      for (const group of groups) {
        gradeOfGroup.set(group.id, group.gradeLevel);
        // Classes only, and with a year. A teaching group is nobody's home
        // and has no year of its own, so a rast published to it would be a
        // second copy of a break its members already have through their
        // class — the same answer the meal's own persist gives.
        if (group.kind === 'CLASS' && typeof group.gradeLevel === 'number' && (!only || only.has(group.id))) {
          classIds.push(group.id);
        }
      }
    }

    /**
     * Is this class inside the break — that is, off school that day?
     *
     * Both bounds null is the ordinary lov: the whole school, answered
     * without asking any group about its year. A span narrows it to prao
     * för åk 9 or a studiedag for the lower years, and then the group's own
     * year has to sit inside it. A group that has no year — a nivågrupp
     * drawn across several — cannot be shown to be inside, so its lesson
     * survives: the same call the GRADE_LEVEL closure makes below, for the
     * same reason, that erasing a lesson on a guess is the worse mistake.
     */
    const breakCoversGroup = (
      entry: { minGradeLevel: number | null; maxGradeLevel: number | null },
      studentGroupId: string,
    ): boolean => breakCoversGrade(entry, gradeOfGroup.get(studentGroupId));

    // The class-level skips — the lov above and a dated class or grade
    // closure — are publish-days.ts's, the one rule the timplan's
    // projection walks the rest of the year by.
    const skipContext: PublishDaysContext = { breakDays, closuresByDate, gradeOfGroup, timezone };

    let created = 0;
    let cancelled = 0;
    let skipped = 0;
    // Everything the walk decides to lay out is collected here and written together at the end (materialise-writes.ts): about four statements a row became a handful.
    const lessonRows: LessonInsert[] = [];
    const lunchRows: LunchUpsert[] = [];
    const rastRows: RastInsert[] = [];

    /*
     * The meals, dated by the very same walk the lessons take.
     *
     * Deriving "which days does this school teach" a second time — in the
     * pupil portal, the guardian portal and the day planner — is how the
     * lov stops being honoured in two of the three. Here the break check
     * below is the same object, the same `breakCoversGroup`, and the same
     * date string.
     *
     * Their own table, not CalendarLessons: everything downstream of that
     * one assumes teaching. SS12000 stamps every row `activityType:
     * 'Undervisning'` and would report lunch to the kommun as a lesson, and
     * the absence notice would tell a guardian their child was away from
     * "Lunch". Both are read straight from the browser through PostgREST
     * with no server DTO to filter at.
     */
    const yearSittings: MaterialiseSitting[] = options.countOnly ? [] : options.sittings ?? await tx.lunchSitting.findMany({
      where: { academicYearId: dto.academicYearId },
      select: {
        studentGroupId: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        startDate: true,
        endDate: true,
      },
    });
    const sittings = only ? yearSittings.filter((sitting) => only.has(sitting.studentGroupId)) : yearSittings;
    /*
     * By weekday, each with the weeks it holds read once. A class may have
     * several meals on one weekday (a different time in the autumn and in the
     * spring), and the date below takes the one that holds it; the database
     * keeps two of one class from holding the same day, so at most one does.
     */
    const sittingsByWeekday = new Map<number, Array<{ sitting: MaterialiseSitting; window: SittingWindow }>>();
    for (const sitting of sittings) {
      const held = { sitting, window: windowOf(sitting) };
      const list = sittingsByWeekday.get(sitting.dayOfWeek);
      if (list) list.push(held);
      else sittingsByWeekday.set(sitting.dayOfWeek, [held]);
    }
    let lunchesCreated = 0;
    let rastsCreated = 0;

    /*
     * The window's rasts are cleared before they are written.
     *
     * An upsert alone keeps a rast the school has DELETED: nothing would
     * ever remove the row, and a pupil would go on being told about a break
     * that no longer exists. Delete-then-create is safe here for the reason
     * it is not safe for a lesson — a CalendarRast carries no attendance,
     * no status and no participants, so there is nothing in it to lose.
     *
     * Scoped to this publish's own window and this year's classes, so a
     * republish of one week does not touch another.
     */
    if (!options.countOnly) {
      await tx.calendarRast.deleteMany({
        where: {
          studentGroup: { is: { academicYearId: dto.academicYearId } },
          date: { gte: parseUtcDate(fromDate), lte: parseUtcDate(toDate) },
          ...(only ? { studentGroupId: { in: [...only] } } : {}),
        },
      });
    }

    // A läsår is a couple of hundred dates and every lesson, meal and rast of a date is converted to the school's time zone: given back between dates, or nobody else is answered meanwhile.
    const breathe = createBreather();
    // Many classes share the few clock times of a date (their lessons, meals and rasts): each pair is converted once. A date object of its own for every row.
    const instants = new Map<string, number>();
    const instantOf = (date: string, time: string): Date => {
      const key = `${date} ${time}`;
      let instant = instants.get(key);
      if (instant === undefined) instants.set(key, (instant = zonedTimeToUtc(date, time, timezone).getTime()));
      return new Date(instant);
    };
    for (const date of iterateDates(fromDate, toDate)) {
      await breathe();
      const weekday = isoWeekday(date);

      for (const { sitting, window } of sittingsByWeekday.get(weekday) ?? []) {
        // Another part of the läsår's meal, not this date's.
        if (!sittingHoldsDay(window, date)) continue;
        // The class is not in school, so there is no meal to serve — the
        // same answer, and the same call, the lessons make below.
        if (
          (breakDays.get(date) ?? []).some((entry) =>
            breakCoversGroup(entry, sitting.studentGroupId),
          )
        ) {
          continue;
        }
        /*
         * REPLACED, not skipped.
         *
         * This used to read the already-materialised meals into a set and
         * `continue` past every one of them, calling it "the same
         * idempotency the lessons get from existingKeys". It is not the
         * same, and the difference is the whole bug: a CalendarLesson may
         * carry AttendanceRecords, so rewriting one would rewrite what
         * happened and skipping is the only honest answer. A CalendarLunch
         * carries no attendance, no status and no participants — nothing
         * about it records the past — so when the sitting has moved, the
         * published meal is simply out of date, and skipping it kept last
         * month's lunch time on a pupil's phone for ever.
         *
         * Upsert rather than delete-then-create so the (group, date) unique
         * key is what makes it idempotent, rather than an ordering this
         * loop would have to maintain.
         */
        const startsAt = instantOf(date, timeToString(sitting.startTime));
        const endsAt = instantOf(date, timeToString(sitting.endTime));
        lunchRows.push({ studentGroupId: sitting.studentGroupId, date, startsAt, endsAt });
        lunchesCreated++;
      }

      /*
       * The rasts, in the same walk and through the same lov question.
       *
       * Resolved per class rather than per span because that is what a
       * pupil reads, and resolved through rastsForSpan (publishedRastsFor) so the every-day and
       * weekday rows compose by the ONE rule the engine also applies — a
       * second reading of "which rasts does this stage have on a Friday"
       * would be the third copy, and the one that drifts.
       */
      for (const studentGroupId of classIds) {
        const grade = gradeOfGroup.get(studentGroupId);
        if (typeof grade !== 'number') continue;
        if (
          (breakDays.get(date) ?? []).some((entry) =>
            breakCoversGroup(entry, studentGroupId),
          )
        ) {
          continue;
        }
        // Rasts are school-wide and NIOARIG (grade-numbering.ts): the class's
        // årskurs is read so.
        for (const rast of publishedRastsFor(rasts, toNioarig(grade, year.gradeNumbering ?? 'NIOARIG')!, weekday)) {
          const startsAt = instantOf(date, timeToString(rast.startTime));
          const endsAt = instantOf(date, timeToString(rast.endTime));
          rastRows.push({ studentGroupId, name: rast.name, date, startsAt, endsAt });
          rastsCreated++;
        }
      }

      const templates = byWeekday.get(weekday);
      if (!templates) continue;

      for (const template of templates) {
        // Alternating weeks and half-term subjects are decided here, when
        // the weekly template becomes dated lessons — see
        // lesson-recurrence.ts for the rule the conflict checker shares.
        if (!runsOn(template, parseUtcDate(date))) continue;

        // First, always: an already-materialised row may carry attendance,
        // and rewriting it would rewrite what happened.
        if (existingKeys.has(`${template.id}:${date}`) || existingKeys.has(`${template.id}:${instantOf(date, timeToString(template.startTime)).toISOString()}`)) {
          skipped++;
          continue;
        }

        /*
         * Then the class itself, before anything is asked about teachers
         * or rooms: a lov, or a dated closure of the class or its årskurs
         * over the lesson's hours. The class is not in school, so there is
         * no lesson to hold and nobody to cancel one for — and a class
         * closure outranks a resource closure.
         */
        if (publishSkips(template, date, skipContext) !== null) {
          skipped++;
          continue;
        }

        const startsAt = instantOf(date, timeToString(template.startTime));
        const endsAt = instantOf(date, timeToString(template.endTime));

        // A DRAFT publish never writes a lesson that has already begun
        // (Publicering): the past is not rewritten, and a row created there
        // would be one the calendar says was held. The old route has no
        // such bound, and is untouched by this line.
        if (options.notBefore !== undefined && startsAt <= options.notBefore) {
          skipped++;
          continue;
        }

        /*
         * Who is unavailable decides what to write, and the split is the
         * point. If the CLASS is away — lov, studiedag, PRAO — nothing was
         * written (above). If the teacher or the room is spoken for, the
         * class is still here: the lesson is written CANCELLED so the
         * pupils' schedule says what happened and the substitute workflow,
         * which searches the calendar by teacher and date, can find it.
         */
        let blocked: 'teacher' | 'room' | null = null;
        for (const closure of closuresByDate.get(date) ?? []) {
          if (!coversTime(closure, date, startsAt, endsAt, timezone)) continue;

          if (
            closure.resourceType === 'TEACHER' &&
            closure.userId !== null &&
            (closure.userId === template.teacherId ||
              closure.userId === template.coTeacherId)
          ) {
            blocked = blocked ?? 'teacher';
          }
          if (
            closure.resourceType === 'ROOM' &&
            closure.roomId !== null &&
            closure.roomId === template.roomId
          ) {
            blocked = blocked ?? 'room';
          }
        }

        // Never the constraint's own `reason`: that field holds "sjukskriven",
        // and `note` is read by every pupil and guardian. The cause goes
        // beside it as a category, for the timplan's lost-minutes split.
        const cancelledNote =
          blocked === 'teacher' ? PUBLISH_NOTE_TEACHER_UNAVAILABLE : PUBLISH_NOTE_ROOM_UNAVAILABLE;
        const cancelCause = blocked === 'teacher' ? 'TEACHER_UNAVAILABLE' : 'ROOM_UNAVAILABLE';

        lessonRows.push({
          masterLessonId: template.id,
          subjectId: template.subjectId,
          studentGroupId: template.studentGroupId,
          roomId: template.roomId,
          date,
          startsAt,
          endsAt,
          status: blocked === null ? 'SCHEDULED' : 'CANCELLED',
          note: blocked === null ? null : cancelledNote,
          cancelCause: blocked === null ? null : cancelCause,
          teachers: [
            ...(template.teacherId ? [{ teacherId: template.teacherId, role: 'LEAD' as const }] : []),
            // A person has one place on a row: a lesson whose lead was set to its co-teacher (an edit that named the lead alone) is laid with the lead only.
            // Both were written before, and the unique key refused the whole publication.
            ...(template.coTeacherId && template.coTeacherId !== template.teacherId ? [{ teacherId: template.coTeacherId, role: 'ASSISTANT' as const }] : []),
          ],
          extraGroupIds: template.extraGroups.map((entry) => entry.studentGroupId),
          studentIds: template.participants.map((entry) => entry.studentId),
        });
        if (blocked === null) created++;
        else cancelled++;
      }
    }

    if (options.countOnly) return { created, cancelled, skipped, fromDate, toDate };

    // The rows, then the meals and the rasts, each as set statements.
    try {
      await writeLessons(tx, schoolId, lessonRows);
      await writeLunches(tx, schoolId, lunchRows);
      await writeRasts(tx, schoolId, rastRows);
    } catch (error) {
      // A refusal of a unique or a foreign key answers as the nested `create` did (409 and 400), not as a raw statement does (500).
      throw asModelError(error);
    }

    this.logger.log(
      `Published schedule [year=${dto.academicYearId}, ${fromDate}..${toDate}, created=${created}, lunches=${lunchesCreated}, rasts=${rastsCreated}, skipped=${skipped}]`,
    );

    return { created, cancelled, skipped, fromDate, toDate };
  }
}
