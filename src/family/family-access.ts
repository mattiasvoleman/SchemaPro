import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { todayInZone } from '../common/utils/time';
import { schoolTimezone } from '../cover/cover-context';
import { FAMILY_NOT_GUARDIAN, FAMILY_PUPIL_INACTIVE, FAMILY_ROLE_CANNOT_REPORT, FAMILY_STUDENT_ONLY_SELF, STUDENT_NOT_FOUND } from '../common/problems';

/*
 * Who may act for a pupil: report an absence (FamilyService) or file a leave
 * request (LeaveService). RLS decides it again at the write; these give the
 * caller a 403 that says why, instead of an empty result or a 42501.
 */

/** Guardians act for linked children; students for themselves; admins for anyone. */
export async function assertMayActForStudent(
  tx: PrismaClient,
  studentId: string,
  user: AuthenticatedUser,
): Promise<void> {
  if (user.role === Role.SCHOOL_ADMIN) return;
  if (user.role === Role.STUDENT) {
    if (user.userId !== studentId) {
      throw new ForbiddenException({ message: 'Students may only report for themselves.', code: FAMILY_STUDENT_ONLY_SELF });
    }
    return;
  }
  if (user.role === Role.GUARDIAN) {
    const link = await tx.guardianStudent.findFirst({
      where: { guardianId: user.userId, studentId },
      select: { id: true },
    });
    if (!link) {
      throw new ForbiddenException({ message: 'Not a guardian of this student.', code: FAMILY_NOT_GUARDIAN });
    }
    return;
  }
  throw new ForbiddenException({ message: 'This role cannot report absences.', code: FAMILY_ROLE_CANNOT_REPORT });
}

/** Has the pupil come of age? The database's answer: the day itself is read by administrators alone (PupilAdultDates). */
export async function pupilIsOfAge(tx: PrismaClient, studentId: string): Promise<boolean> {
  const [pupil] = await tx.$queryRaw<Array<{ ofAge: boolean }>>`SELECT app.leave_pupil_of_age(${studentId}::uuid) AS "ofAge"`;
  return pupil?.ofAge === true;
}

/**
 * The pupil's school, for a new report or request about the pupil, as the
 * caller reads the pupil: 404 when they cannot, 409 for a pupil who has left
 * (inactive), about whom neither is filed, whoever asks.
 */
export async function schoolIdOfActivePupil(tx: PrismaClient, studentId: string): Promise<string> {
  const student = await tx.user.findUnique({
    where: { id: studentId },
    select: { schoolId: true, isActive: true },
  });
  if (!student) throw new NotFoundException({ message: 'Student not found.', code: STUDENT_NOT_FOUND });
  if (!student.isActive) {
    throw new ConflictException({ message: 'The pupil is no longer at the school.', code: FAMILY_PUPIL_INACTIVE });
  }
  return student.schoolId;
}

/**
 * A school's today, as the UTC midnight a `@db.Date` column stores: the day
 * the school is on, not UTC's, which is still yesterday for the hour or two
 * after midnight in Stockholm. The school row is read as the caller reads it,
 * and one row security hides is Stockholm's (schoolTimezone).
 */
export async function schoolToday(tx: PrismaClient, schoolId: string, now: Date = new Date()): Promise<Date> {
  return todayInZone(await schoolTimezone(tx, schoolId), now);
}

/**
 * Whose reports about themselves a pupil of age may take back beside their own: their guardians'. Null for anyone else.
 * The database answers both (app.leave_pupil_of_age, app.current_pupil_guardian_reporter_ids): a pupil cannot read who
 * a reporter is.
 */
export async function guardianReportersOf(tx: PrismaClient, user: AuthenticatedUser): Promise<ReadonlySet<string> | null> {
  if (user.role !== Role.STUDENT || !user.userId || !(await pupilIsOfAge(tx, user.userId))) return null;
  const [row] = await tx.$queryRaw<Array<{ ids: string[] }>>`SELECT app.current_pupil_guardian_reporter_ids()::text[] AS "ids"`;
  return new Set(row?.ids ?? []);
}

/**
 * Whether the caller may take an absence report back, and if not, why: its
 * reporter or the administrator, and a pupil of age also what a guardian
 * reported about them (a report whose reporter is removed counts as one), never
 * a granted leave; and only from the school's today on. The database's DELETE
 * arms ask the same of the person (absence_reports_student_delete). The
 * withdrawal refuses by it (403, 400), and the read answers it per row
 * (removable), so a phone or a browser in another timezone offers exactly the
 * withdrawals the gateway will make.
 */
export function absenceReportRemoval(
  report: { reportedById: string | null; date: Date; grantedLeave: boolean },
  user: AuthenticatedUser,
  today: Date,
  guardianReporters: ReadonlySet<string> | null = null,
): 'ALLOWED' | 'NOT_REPORTER' | 'PAST' {
  const guardians = guardianReporters !== null && !report.grantedLeave && (report.reportedById === null || guardianReporters.has(report.reportedById));
  if (user.role !== Role.SCHOOL_ADMIN && report.reportedById !== user.userId && !guardians) return 'NOT_REPORTER';
  return report.date < today ? 'PAST' : 'ALLOWED';
}
