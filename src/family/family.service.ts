import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { requireUserId } from '../common/utils/request-context';
import { parseTimeString } from '../common/utils/time';
import type { CreateAbsenceReportDto, CreateGuardianLinkDto } from './dto/family.dto';
import { absenceReportRemoval, assertMayActForStudent, pupilIsOfAge, schoolIdOf, schoolToday } from './family-access';
import { ABSENCE_ONLY_REPORTER, ABSENCE_REPORT_NOT_FOUND, FAMILY_PUPIL_NOT_OF_AGE, GUARDIAN_LINK_NOT_FOUND, REQUEST_NOT_VALID } from '../common/problems';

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
    return this.prisma.withRls(user, async (tx) => {
      await assertMayActForStudent(tx, dto.studentId, user);
      // A pupil reports their own absence from the day they are of age (absence_reports_student_insert asks the same):
      // said here as a 403 with a code, not as the database's 42501.
      if (user.role === Role.STUDENT && !(await pupilIsOfAge(tx, dto.studentId))) {
        throw new ForbiddenException({ message: 'Only the guardian and a pupil of age report absence.', code: FAMILY_PUPIL_NOT_OF_AGE });
      }
      const schoolId = await schoolIdOf(tx, dto.studentId);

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
      return report;
    });
  }

  async removeAbsenceReport(id: string, user: AuthenticatedUser) {
    return this.prisma.withRls(user, async (tx) => {
      const report = await tx.absenceReport.findUnique({
        where: { id },
        select: { id: true, schoolId: true, reportedById: true, date: true },
      });
      if (!report) throw new NotFoundException({ message: 'Absence report not found.', code: ABSENCE_REPORT_NOT_FOUND });
      // The school's today, not UTC's: the report's date is a school-local
      // day, and for the hour or two after midnight in Stockholm UTC is still
      // on yesterday, which made yesterday's report removable in that window.
      const removal = absenceReportRemoval(report, user, await schoolToday(tx, report.schoolId));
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
