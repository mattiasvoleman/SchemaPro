import { Injectable, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { recordRead } from '../access-log/access-log';
import { STUDENT_NOT_FOUND } from '../common/problems';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { parseDateString, todayInZone } from '../common/utils/time';
import { PrismaService } from '../database/prisma.service';
import { CLASS_WITH_YEAR, classLabel } from '../users/placement';
import { markedIds } from '../users/person-protections';
import { Role } from '../auth/enums/role.enum';
import type { AbsenceReportsQueryDto, GuardianLinksQueryDto } from './dto/family-reads.dto';
import { absenceReportRemoval, guardianReportersOf, schoolToday } from './family-access';

/** A guardian's child, as the family's pages list them: no contact details. */
export interface ChildView {
  linkId: string;
  id: string;
  firstName: string;
  lastName: string;
  isActive: boolean;
  studentGroupId: string | null;
  /** The home class's name, for telling two children with one name apart. Null without a class, and for a child who has left, whose class row security does not show a guardian. */
  className: string | null;
  /**
   * The day the child's school is on, YYYY-MM-DD: what "today" means for a
   * report or a leave request about this child, whatever the reader's
   * device says. A phone in New York at 20:00 is already on tomorrow in
   * Stockholm, and one in Bangkok at 03:00 still on yesterday.
   */
  schoolToday: string;
  /** The child is of age (their day in PupilAdultDates has come): applies for their own leave, which the guardian no longer reads. No date. */
  ofAge: boolean;
}

/** An absence report as PostgREST answered it: a bare date, wall clocks, the note. */
export interface AbsenceReportView {
  id: string;
  studentId: string;
  /** Null on a report that names no reporter. */
  reportedById: string | null;
  date: string;
  startTime: string | null;
  endTime: string | null;
  type: string;
  note: string | null;
  createdAt: string;
  /**
   * Whether the caller may take the report back now: the withdrawal's own
   * rule (absenceReportRemoval), its reporter, the administrator or, for a
   * guardian's report, a pupil of age, from the school's today on. Not
   * PostgREST's, and added after it: a client that
   * does not know it decides as it did.
   */
  removable: boolean;
  /** To a guardian or a pupil, where true: the report is not in their own name and is no granted leave. Never who made it. */
  byOther?: true;
  /** To the school only: whom the report is about, and who made it. A name is said of the school's own staff alone. */
  pupil?: { firstName: string; lastName: string; className: string | null; protectedIdentity: boolean };
  reporter?: { kind: 'SCHOOL' | 'GUARDIAN' | 'PUPIL' | 'LEAVE' | 'UNKNOWN'; name: string | null };
}

export interface GuardianLinkView {
  id: string;
  guardianId: string;
  guardian: { id: string; firstName: string; lastName: string; email: string | null };
}

/**
 * One row of vardnadshavare.csv: a guardian and one pupil of theirs, the
 * pupil by address as the import reads it back.
 */
export interface GuardianExportRow {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  studentEmail: string;
}

/**
 * GET /api/v1/guardian-links/export: the file's rows, and how many links
 * were held out because the pupil or the guardian has a protected identity.
 */
export interface GuardianExport {
  rows: GuardianExportRow[];
  heldOut: number;
  /**
   * Links left out of the file because the pupil or the guardian has no address (Personer utan e-postadress): the file names a
   * pupil by address and cannot name one that has none. Counted, so the dialog can say how many are in the register and not in the
   * file; they are linked on the people page.
   */
  withoutAddress: number;
}

/** The newest this many: what the web and the app read directly before, each one at most. */
export const FAMILY_READ_LIMIT = 200;
/** The school's list of one day's reports is taken whole up to this many: a large school passes 200 on a morning of influenza. */
export const ABSENCE_REPORTS_DAY_LIMIT = 1000;

const day = (value: Date) => value.toISOString().slice(0, 10);

/**
 * Who the school's rows are about and who made them, each person read once however many rows name them: the pupil with
 * class and mark of protected identity, and of the reporter the kind, with the name only for the school's own staff.
 */
async function reportPeople(
  tx: PrismaClient,
  rows: ReadonlyArray<{ schoolId: string; studentId: string; reportedById: string | null }>,
): Promise<(row: { schoolId: string; studentId: string; reportedById: string | null; grantedLeave: boolean }) => Pick<AbsenceReportView, 'pupil' | 'reporter'>> {
  const ids = [...new Set(rows.flatMap((row) => [row.studentId, ...(row.reportedById === null ? [] : [row.reportedById])]))];
  const people = await tx.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, role: true, firstName: true, lastName: true, studentGroup: { select: CLASS_WITH_YEAR } },
  });
  const byId = new Map(people.map((person) => [person.id, person]));
  const marked = await markedIds(tx, rows[0]!.schoolId);
  const now = new Date();
  return (row) => {
    const pupil = byId.get(row.studentId);
    const reporter = row.reportedById === null ? undefined : byId.get(row.reportedById);
    const kind = row.grantedLeave
      ? 'LEAVE'
      : reporter === undefined
        ? 'UNKNOWN'
        : reporter.role === Role.GUARDIAN
          ? 'GUARDIAN'
          : reporter.role === Role.STUDENT
            ? 'PUPIL'
            : 'SCHOOL';
    return {
      ...(pupil
        ? { pupil: { firstName: pupil.firstName, lastName: pupil.lastName, className: classLabel(pupil.studentGroup, now), protectedIdentity: marked.has(pupil.id) } }
        : {}),
      reporter: { kind, name: kind === 'SCHOOL' ? `${reporter!.firstName} ${reporter!.lastName}` : null },
    };
  };
}

/** Each school's today, read once per school however many rows name it. */
async function schoolTodays(tx: PrismaClient, schoolIds: string[]): Promise<Map<string, Date>> {
  const now = new Date();
  const unique = [...new Set(schoolIds)];
  const days = await Promise.all(unique.map((schoolId) => schoolToday(tx, schoolId, now)));
  return new Map(unique.map((schoolId, index) => [schoolId, days[index]!]));
}

/** A `@db.Time` column as PostgREST spelled it: "HH:MM:SS", read in UTC (see toWallClock). */
function clock(value: Date | null): string | null {
  if (!value) return null;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`;
}

export interface DeskPupilView {
  /** With the active guardians each shares with the pupil asked about, by name: whoever answers sees whether that is who is calling. */
  siblings: Array<{ id: string; firstName: string; lastName: string; className: string | null; guardians: string[] }>;
}

const SWEDISH = new Intl.Collator('sv');

/**
 * The family's reads (Läslogg): a guardian's children, absence reports, and
 * an administrator's view of a pupil's guardians. The leave requests are
 * LeaveService's (GET /api/v1/leave-requests), which records them the same
 * way. The web and the app read these straight from PostgREST until now;
 * every one of them names other people, so they come through here, where
 * each response is recorded in the read log in the same transaction
 * (recordRead).
 *
 * Row security decides what each role sees, as it did for the direct reads:
 * a guardian their linked children's rows, a pupil their own, the
 * administrator the school's. Nothing here filters by role on top of it,
 * except that a guardian's children are the guardian's own links.
 */
@Injectable()
export class FamilyReadsService {
  constructor(private readonly prisma: PrismaService) {}

  /** GET /api/v1/family/children: the signed-in guardian's linked pupils. */
  async children(user: AuthenticatedUser): Promise<ChildView[]> {
    const guardianId = requireUserId(user);
    return this.prisma.withRls(user, async (tx) => {
      const links = await tx.guardianStudent.findMany({
        where: { guardianId },
        select: {
          id: true,
          schoolId: true,
          student: {
            select: { id: true, firstName: true, lastName: true, isActive: true, studentGroupId: true, studentGroup: { select: { ...CLASS_WITH_YEAR, kind: true } } },
          },
        },
        orderBy: { id: 'asc' },
      });
      const todays = await schoolTodays(tx, links.map((link) => link.schoolId));
      // The database's own rule for who is of age, as the arms that hide such a child's leave ask it (20270402090000).
      const adults = links.length ? await tx.$queryRaw<Array<{ ids: string[] }>>`SELECT app.current_guardian_adult_child_ids()::text[] AS "ids"` : [];
      const ofAge = new Set(adults?.[0]?.ids ?? []);
      const children = links.map((link) => {
        const { studentGroup, ...student } = link.student;
        return {
          linkId: link.id,
          ...student,
          // The class the pupil is in, never a teaching group; next year's intake with the year, "7A (2027/28)".
          // Not for one who has left: row security shows their old class where a sibling at school is in it.
          className: student.isActive && studentGroup?.kind === 'CLASS' ? classLabel(studentGroup, todays.get(link.schoolId)!) : null,
          schoolToday: day(todays.get(link.schoolId)!),
          ofAge: ofAge.has(link.student.id),
        };
      });
      await recordRead(tx, 'PEOPLE', children.map((child) => child.id), user.channel);
      return children;
    });
  }

  /** GET /api/v1/absence-reports: the reports row security shows the caller, newest day first. */
  async absenceReports(query: AbsenceReportsQueryDto, user: AuthenticatedUser): Promise<AbsenceReportView[]> {
    const date = query.date ? parseDateString(query.date) : undefined;
    const school = user.role === Role.SCHOOL_ADMIN;
    return this.prisma.withRls(user, async (tx) => {
      const rows = await tx.absenceReport.findMany({
        where: {
          ...(date ? { date } : {}),
          ...(query.studentId ? { studentId: query.studentId } : {}),
        },
        select: {
          id: true,
          schoolId: true,
          studentId: true,
          reportedById: true,
          date: true,
          startTime: true,
          endTime: true,
          type: true,
          note: true,
          createdAt: true,
          grantedLeave: true,
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        take: school && date ? ABSENCE_REPORTS_DAY_LIMIT : FAMILY_READ_LIMIT,
      });
      await recordRead(tx, 'ABSENCE_REPORTS', rows.map((row) => row.studentId), user.channel);
      const todays = await schoolTodays(tx, rows.map((row) => row.schoolId));
      const guardians = rows.length > 0 ? await guardianReportersOf(tx, user) : null;
      const named = school && rows.length > 0 ? await reportPeople(tx, rows) : null;
      return rows.map(({ schoolId, grantedLeave, ...row }) => ({
        ...row,
        date: day(row.date),
        startTime: clock(row.startTime),
        endTime: clock(row.endTime),
        createdAt: row.createdAt.toISOString(),
        removable: absenceReportRemoval({ ...row, grantedLeave }, user, todays.get(schoolId)!, guardians) === 'ALLOWED',
        ...(!school && !grantedLeave && row.reportedById !== user.userId ? { byOther: true as const } : {}),
        ...(named ? named({ ...row, schoolId, grantedLeave }) : {}),
      }));
    });
  }

  /** GET /api/v1/guardian-links?studentId: a pupil's guardians, for the administrator's people page. */
  async guardianLinks(query: GuardianLinksQueryDto, user: AuthenticatedUser): Promise<GuardianLinkView[]> {
    return this.prisma.withRls(user, async (tx) => {
      const links = await tx.guardianStudent.findMany({
        where: { studentId: query.studentId },
        select: {
          id: true,
          guardianId: true,
          guardian: { select: { id: true, firstName: true, lastName: true, email: true } },
        },
        orderBy: { id: 'asc' },
      });
      if (links.length > 0) {
        await recordRead(tx, 'GUARDIANS', [query.studentId, ...links.map((link) => link.guardianId)], user.channel);
      }
      return links;
    });
  }

  /**
   * GET /api/v1/guardian-links/siblings?studentId: what the school's box for an absence report asks about the pupil it is
   * about once a report is saved: who else is a pupil here with one of their guardians, so that the call can be taken
   * for them too, and which guardians those are. A pupil of age has no suggestions and is none, and one with a protected
   * identity is never named.
   */
  async siblings(query: GuardianLinksQueryDto, user: AuthenticatedUser): Promise<DeskPupilView> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const pupil = await tx.user.findFirst({
        where: { id: query.studentId, schoolId, role: 'STUDENT', isActive: true },
        select: { adultDate: { select: { adultFrom: true } } },
      });
      if (!pupil) throw new NotFoundException({ message: 'Student not found.', code: STUDENT_NOT_FOUND });
      // The day is Sweden's, as app.pupil_is_of_age counts it.
      const today = todayInZone('Europe/Stockholm').getTime();
      const ofAge = (dates: { adultFrom: Date } | null) => dates !== null && dates.adultFrom.getTime() <= today;
      if (ofAge(pupil.adultDate)) return { siblings: [] };

      const own = await tx.guardianStudent.findMany({
        where: { schoolId, studentId: query.studentId, guardian: { isActive: true } },
        select: { guardianId: true, guardian: { select: { firstName: true, lastName: true } } },
      });
      const guardianIds = own.map((link) => link.guardianId);
      if (guardianIds.length === 0) return { siblings: [] };
      const guardianNames = new Map(own.map((link) => [link.guardianId, `${link.guardian.firstName} ${link.guardian.lastName}`]));
      const shared = await tx.guardianStudent.findMany({
        where: { schoolId, guardianId: { in: guardianIds }, studentId: { not: query.studentId }, student: { isActive: true, role: 'STUDENT' } },
        select: {
          guardianId: true,
          student: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              adultDate: { select: { adultFrom: true } },
              studentGroup: { select: { ...CLASS_WITH_YEAR, kind: true } },
            },
          },
        },
      });
      const marked = shared.length > 0 ? await markedIds(tx, schoolId) : new Set<string>();
      // A link through a guardian with a protected identity is held out, as the guardians' file holds it out.
      const named = shared.filter((link) => !ofAge(link.student.adultDate) && !marked.has(link.student.id) && !marked.has(link.guardianId));
      const siblings = [...new Map(named.map((link) => [link.student.id, link.student])).values()]
        .map(({ id, firstName, lastName, studentGroup }) => ({
          id,
          firstName,
          lastName,
          className: studentGroup?.kind === 'CLASS' ? classLabel(studentGroup, new Date()) : null,
          guardians: named
            .filter((link) => link.student.id === id)
            .map((link) => guardianNames.get(link.guardianId)!)
            .sort(SWEDISH.compare),
        }))
        .sort((a, b) => SWEDISH.compare(a.firstName, b.firstName) || SWEDISH.compare(a.lastName, b.lastName) || SWEDISH.compare(a.id, b.id));
      if (siblings.length > 0) {
        await recordRead(tx, 'GUARDIANS', [query.studentId, ...siblings.map((sibling) => sibling.id), ...named.map((link) => link.guardianId)], user.channel);
      }
      return { siblings };
    });
  }

  /**
   * GET /api/v1/guardian-links/export: every link of the school between an
   * active guardian and an active pupil, written as the rows of
   * vardnadshavare.csv. A person of another role, or an inactive one, is not
   * in it: the import answers with an error for such a row.
   *
   * The response names guardians and pupils with their contact details and
   * says who is whose guardian, so it is two records, PEOPLE and GUARDIANS
   * (the kinds of access-log.ts), about everyone in it.
   *
   * A link where the pupil or the guardian has a protected identity
   * (PersonProtections, 20270107090000) is held out, both ways: the link
   * says where a protected child's guardian is, or a protected guardian's
   * child. It is counted, never named, so the dialog can say how many; the
   * läslogg names only those the file names. The marks are read under the
   * caller's RLS, which every administrator profile and the huvudman's
   * reader pass (person_protections_admin_select).
   */
  async guardianExport(user: AuthenticatedUser): Promise<GuardianExport> {
    return this.prisma.withRls(user, async (tx) => {
      const exportable = {
        guardian: { role: 'GUARDIAN' as const, isActive: true },
        student: { role: 'STUDENT' as const, isActive: true },
      };
      const unmarked = {
        guardian: { ...exportable.guardian, protections: { none: {} } },
        student: { ...exportable.student, protections: { none: {} } },
      };
      const all = await tx.guardianStudent.count({ where: exportable });
      // The file names a pupil by address (the import reads it back so), so a link where either has none is not in it.
      const addressed = {
        guardian: { ...unmarked.guardian, email: { not: null } },
        student: { ...unmarked.student, email: { not: null } },
      };
      const withoutAddress = await tx.guardianStudent.count({
        where: { AND: [unmarked, { OR: [{ guardian: { email: null } }, { student: { email: null } }] }] },
      });
      const links = await tx.guardianStudent.findMany({
        where: addressed,
        select: {
          guardianId: true,
          studentId: true,
          guardian: { select: { firstName: true, lastName: true, email: true, phone: true } },
          student: { select: { email: true } },
        },
        orderBy: [
          { guardian: { lastName: 'asc' } },
          { guardian: { firstName: 'asc' } },
          { guardianId: 'asc' },
          { student: { email: 'asc' } },
          { studentId: 'asc' },
        ],
      });
      const everyone = links.flatMap((link) => [link.guardianId, link.studentId]);
      await recordRead(tx, 'PEOPLE', everyone, user.channel);
      await recordRead(tx, 'GUARDIANS', everyone, user.channel);
      return {
        rows: links.map((link) => ({
          firstName: link.guardian.firstName,
          lastName: link.guardian.lastName,
          // Both are set: the query leaves out a link where either has none.
          email: link.guardian.email!,
          phone: link.guardian.phone,
          studentEmail: link.student.email!,
        })),
        heldOut: all - links.length - withoutAddress,
        withoutAddress,
      };
    });
  }
}
