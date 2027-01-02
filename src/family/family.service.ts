import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { requireUserId } from '../common/utils/request-context';
import { parseTimeString } from '../common/utils/time';
import { recordRead } from '../access-log/access-log';
import { coveredBy } from '../attendance/attendance.service';
import { parseUtcDate, toDateString } from '../calendar/publish-days';
import { readSchoolDayBasis, schoolDaysOf } from './school-days';
import type { CreateAbsenceReportDto, CreateGuardianLinkDto } from './dto/family.dto';
import { absenceReportRemoval, assertMayActForStudent, guardianReportersOf, pupilIsOfAge, schoolIdOfActivePupil, schoolToday } from './family-access';
import {
  ABSENCE_ALREADY_REPORTED,
  ABSENCE_ONLY_REPORTER,
  ABSENCE_PUPIL_IS_OF_AGE,
  ABSENCE_REPORT_NOT_FOUND,
  ABSENCE_REPORT_NO_SCHOOL_DAY,
  ABSENCE_REPORT_PAST,
  ABSENCE_REPORT_TOO_LONG,
  FAMILY_PUPIL_NOT_OF_AGE,
  GUARDIAN_LINK_NOT_FOUND,
  REQUEST_NOT_VALID,
} from '../common/problems';

/** The most school days one absence report covers (A1); a longer planned absence is a leave request. */
export const ABSENCE_REPORT_SCHOOL_DAYS_MAX = 5;
/** The most calendar days from its first to its last, both counted: five school days around the longest lov of a term. */
export const ABSENCE_REPORT_SPAN_DAYS_MAX = 31;

const tooLong = (): BadRequestException =>
  new BadRequestException({
    message: 'An absence report covers at most five school days; a longer planned absence is a leave request.',
    code: ABSENCE_REPORT_TOO_LONG,
    params: { max: ABSENCE_REPORT_SCHOOL_DAYS_MAX },
  });

/**
 * Guardian↔student links and guardian/adult-student absence reporting.
 * Leave requests (ledighetsansökan) and their decisions are LeaveService's.
 *
 * RLS enforces every access path at the database level; the service adds
 * friendly validation (role checks, guardianship checks, date sanity) so the
 * UI gets useful errors instead of empty RLS results.
 */
@Injectable()
export class FamilyService {
  private readonly logger = new Logger(FamilyService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------
  // Guardian links (admin)
  // ---------------------------------------------------------------------

  async createLink(dto: CreateGuardianLinkDto, user: AuthenticatedUser) {
    return this.prisma.withRls(user, async (tx) => {
      // The guardian's row is held to the commit. A change of role away from guardian (UsersService.update) holds it while
      // it counts and removes the links: it waits for this link and counts it, or this waits and reads the new role.
      await tx.$queryRaw`SELECT 1 FROM "Users" WHERE "id" = ${dto.guardianId}::uuid FOR SHARE`;
      const [guardian, student] = await Promise.all([
        tx.user.findUnique({
          where: { id: dto.guardianId },
          select: { id: true, role: true, schoolId: true },
        }),
        tx.user.findUnique({
          where: { id: dto.studentId },
          select: { id: true, role: true, schoolId: true },
        }),
      ]);
      if (!guardian || guardian.role !== 'GUARDIAN') {
        throw new BadRequestException({ message: 'guardianId must reference a GUARDIAN user.', code: REQUEST_NOT_VALID, params: { reason: 'GUARDIANID_MUST_REFERENCE_A_GUARDIAN' } });
      }
      if (!student || student.role !== 'STUDENT') {
        throw new BadRequestException({ message: 'studentId must reference a STUDENT user.', code: REQUEST_NOT_VALID, params: { reason: 'STUDENTID_MUST_REFERENCE_A_STUDENT' } });
      }
      if (guardian.schoolId !== student.schoolId) {
        throw new BadRequestException({ message: 'Guardian and student belong to different schools.', code: REQUEST_NOT_VALID, params: { reason: 'GUARDIAN_AND_STUDENT_BELONG_TO' } });
      }

      const link = await tx.guardianStudent.upsert({
        where: {
          guardianId_studentId: {
            guardianId: dto.guardianId,
            studentId: dto.studentId,
          },
        },
        create: {
          schoolId: student.schoolId,
          guardianId: dto.guardianId,
          studentId: dto.studentId,
        },
        update: {},
        select: { id: true, guardianId: true, studentId: true },
      });
      this.logger.log(`Guardian link ensured [link=${link.id}]`);
      return link;
    });
  }

  async removeLink(id: string, user: AuthenticatedUser) {
    return this.prisma.withRls(user, async (tx) => {
      const link = await tx.guardianStudent.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!link) throw new NotFoundException({ message: 'Guardian link not found.', code: GUARDIAN_LINK_NOT_FOUND });
      await tx.guardianStudent.delete({ where: { id } });
      return { id };
    });
  }

  // ---------------------------------------------------------------------
  // Absence reports (guardian or adult student)
  // ---------------------------------------------------------------------

  async createAbsenceReport(dto: CreateAbsenceReportDto, user: AuthenticatedUser) {
    const reportedById = requireUserId(user);
    if ((dto.startTime === undefined) !== (dto.endTime === undefined)) {
      throw new BadRequestException(
        { message: 'startTime and endTime must be provided together (omit both for full day).', code: REQUEST_NOT_VALID, params: { reason: 'STARTTIME_AND_ENDTIME_MUST_BE' } },
      );
    }
    // HH:MM compares as text. A span that ends before it starts covers no lesson
    // in the register, and SS12000 would hand it out as nonsense (AbsenceReports_ends_after_it_starts).
    if (dto.startTime !== undefined && dto.endTime !== undefined && dto.endTime <= dto.startTime) {
      throw new BadRequestException({ message: 'endTime must be after startTime.', code: REQUEST_NOT_VALID, params: { reason: 'ENDTIME_MUST_BE_AFTER_STARTTIME' } });
    }
    const until = dto.endDate ?? dto.date;
    if (until < dto.date) {
      throw new BadRequestException({ message: 'endDate must not be before date.', code: REQUEST_NOT_VALID, params: { reason: 'ENDDATE_MUST_NOT_BE_BEFORE_DATE' } });
    }
    const several = until > dto.date;
    if (several && dto.startTime !== undefined) {
      throw new BadRequestException({ message: 'startTime and endTime are one date’s: a report of several days is of whole days.', code: REQUEST_NOT_VALID, params: { reason: 'PART_OF_DAY_IS_ONE_DATE' } });
    }
    if (several && (parseUtcDate(until).getTime() - parseUtcDate(dto.date).getTime()) / 86_400_000 >= ABSENCE_REPORT_SPAN_DAYS_MAX) throw tooLong();
    return this.prisma.withRls(user, async (tx) => {
      await assertMayActForStudent(tx, dto.studentId, user);
      // A pupil reports their own absence from the day they are of age (absence_reports_student_insert asks the same):
      // said here as a 403 with a code, not as the database's 42501.
      if (user.role === Role.STUDENT && !(await pupilIsOfAge(tx, dto.studentId))) {
        throw new ForbiddenException({ message: 'Only the guardian and a pupil of age report absence.', code: FAMILY_PUPIL_NOT_OF_AGE });
      }
      const schoolId = await schoolIdOfActivePupil(tx, dto.studentId);
      // And a guardian only until then (absence_reports_guardian_insert). Asked after the pupil's place at the school: who
      // has left is answered so, whatever their age.
      if (user.role === Role.GUARDIAN && (await pupilIsOfAge(tx, dto.studentId))) {
        throw new ForbiddenException({ message: 'The pupil is of age and reports their own absence.', code: ABSENCE_PUPIL_IS_OF_AGE });
      }
      // A day before today at the pupil's school is reported to the school: a guardian and a pupil report from today on, the administrator any day.
      // `date` is the first of several, so a report that begins before today is refused whole and nothing is written.
      if (user.role !== Role.SCHOOL_ADMIN && parseUtcDate(dto.date) < (await schoolToday(tx, schoolId))) {
        throw new BadRequestException({ message: 'That day has passed: contact the school to report it.', code: ABSENCE_REPORT_PAST });
      }
      if (several) {
        const answer = await this.createForSchoolDays(tx, schoolId, reportedById, dto, until);
        return this.forTheSchool(tx, user, schoolId, answer, [...answer.dates, ...answer.alreadyReported], dto);
      }

      const report = await tx.absenceReport.create({
        data: {
          schoolId,
          studentId: dto.studentId,
          reportedById,
          date: new Date(`${dto.date}T00:00:00.000Z`),
          startTime: dto.startTime ? parseTimeString(dto.startTime) : null,
          endTime: dto.endTime ? parseTimeString(dto.endTime) : null,
          type: dto.type,
          note: dto.note ?? null,
        },
        select: { id: true, studentId: true, date: true },
      });
      this.logger.log(`Absence reported [report=${report.id}]`);
      return this.forTheSchool(tx, user, schoolId, report, [dto.date], dto);
    });
  }

  /**
   * What the school is told besides, and nobody else: how many lessons of the reported days the register already holds
   * the pupil as ABSENT for, within the report's time. A report changes no saved mark, so the one taking the call is told.
   */
  private async forTheSchool<T extends { studentId: string }>(
    tx: PrismaClient,
    user: AuthenticatedUser,
    schoolId: string,
    answer: T,
    days: readonly string[],
    dto: CreateAbsenceReportDto,
  ): Promise<T & { registeredAbsent?: number }> {
    if (user.role !== Role.SCHOOL_ADMIN) return answer;
    const marks = await tx.attendanceRecord.findMany({
      where: { studentId: answer.studentId, status: 'ABSENT', calendarLesson: { schoolId, date: { in: days.map(parseUtcDate) }, status: { not: 'CANCELLED' } } },
      select: { calendarLesson: { select: { date: true, startsAt: true, endsAt: true, school: { select: { timezone: true } } } } },
    });
    const span = {
      studentId: answer.studentId,
      startTime: dto.startTime ? parseTimeString(dto.startTime) : null,
      endTime: dto.endTime ? parseTimeString(dto.endTime) : null,
    };
    const registeredAbsent = marks.filter((mark) => coveredBy([span], mark.calendarLesson).has(answer.studentId)).length;
    await recordRead(tx, 'ATTENDANCE', marks.length > 0 ? [answer.studentId] : [], user.channel);
    return { ...answer, registeredAbsent };
  }

  /**
   * A row for each school day of the pupil from dto.date to `until`, as the register reads them (a report is one date's). Weekends and lov are no school days, and a day
   * that already has a full-day report is left as it is and named. The answer is the first day's row, with the days written and the days left.
   */
  private async createForSchoolDays(tx: Prisma.TransactionClient, schoolId: string, reportedById: string, dto: CreateAbsenceReportDto, until: string) {
    const days = schoolDaysOf(await readSchoolDayBasis(tx, schoolId, dto.studentId, dto.date, until), dto.date, until);
    if (days.length === 0) {
      throw new BadRequestException({ message: 'There is no school day in the period.', code: ABSENCE_REPORT_NO_SCHOOL_DAY });
    }
    if (days.length > ABSENCE_REPORT_SCHOOL_DAYS_MAX) throw tooLong();
    const reported = await tx.absenceReport.findMany({
      where: { studentId: dto.studentId, date: { in: days.map(parseUtcDate) }, startTime: null },
      select: { date: true },
    });
    const alreadyReported = days.filter((day) => reported.some((row) => toDateString(row.date) === day));
    const dates = days.filter((day) => !alreadyReported.includes(day));
    if (dates.length === 0) {
      throw new ConflictException({ message: 'Every school day of the period is already reported.', code: ABSENCE_ALREADY_REPORTED });
    }
    const rows = await tx.absenceReport.createManyAndReturn({
      data: dates.map((day) => ({ schoolId, studentId: dto.studentId, reportedById, date: parseUtcDate(day), type: dto.type, note: dto.note ?? null })),
      select: { id: true, studentId: true, date: true },
    });
    const first = rows.find((row) => toDateString(row.date) === dates[0])!;
    this.logger.log(`Absence reported [report=${first.id} days=${dates.length}]`);
    return { ...first, dates, alreadyReported };
  }

  async removeAbsenceReport(id: string, user: AuthenticatedUser) {
    return this.prisma.withRls(user, async (tx) => {
      const report = await tx.absenceReport.findUnique({
        where: { id },
        select: { id: true, schoolId: true, reportedById: true, date: true, grantedLeave: true },
      });
      if (!report) throw new NotFoundException({ message: 'Absence report not found.', code: ABSENCE_REPORT_NOT_FOUND });
      // The school's today, not UTC's: the report's date is a school-local
      // day, and for the hour or two after midnight in Stockholm UTC is still
      // on yesterday, which made yesterday's report removable in that window.
      const removal = absenceReportRemoval(report, user, await schoolToday(tx, report.schoolId), await guardianReportersOf(tx, user));
      if (removal === 'NOT_REPORTER') {
        throw new ForbiddenException({ message: 'Only the reporter may remove this report.', code: ABSENCE_ONLY_REPORTER });
      }
      if (removal === 'PAST') {
        throw new BadRequestException({ message: 'Past absence reports cannot be removed.', code: REQUEST_NOT_VALID, params: { reason: 'PAST_ABSENCE_REPORTS_CANNOT_BE' } });
      }
      await tx.absenceReport.delete({ where: { id } });
      return { id };
    });
  }
}
