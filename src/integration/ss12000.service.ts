import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import { readPlacementYears } from '../users/placement';
import { PrismaService } from '../database/prisma.service';
import { askNewMentors, leaveNoticeEntries, type LeaveNoticeRow } from '../family/leave-notices';
import { NotificationsService } from '../notifications/notifications.service';
import { holdTheSchoolsPeople } from '../common/lock-order';
import { keptByOf, lessonPupils, replacedSubjectOf, replacingBySubject, yearsOf } from '../common/replacing-groups';
import { todayInZone } from '../common/utils/time';
import { effectiveSegments } from '../publication/publication-validity';
import { readGrundschema, readPublishedMasters, snapshotFor, snapshotRanges, type PublishedMaster } from '../publication/published-grundschema';
import { publishModeOf } from '../publication/publish-mode';
import { dayOf } from '../staffing/duty-dates';
import { teachesLike } from '../staffing/teaching-staff';
import { dutyEmploymentSelect, dutySegments, toSs12000Duties, type DutyPeriod, type Ss12000Duty } from './ss12000-duties';
import { hasBands, shownHalves, type BandedLesson } from './ss12000-halves';
import { REQUEST_NOT_VALID } from '../common/problems';

/**
 * SS12000:2020-inspired read API + roster import.
 *
 * Every method receives the school id resolved by `IntegrationKeyGuard` and
 * acts for that one school; the tenancy note below says what holds it there.
 *
 * Field naming follows SS12000 conventions (persons, groups, activities,
 * calendarEvents, displayName, groupMemberships, …); see
 * docs/integration-api.md for the exact mapping table.
 */
/**
 * Tenancy note: every method runs inside `withServicePrincipal(schoolId, …)`.
 *
 * `schoolId` always originates from `IntegrationKeyGuard`, which resolves it
 * from a hashed `X-API-Key` — never from request input. Inside that
 * transaction the service-principal RLS policies constrain each statement to
 * that one school, so the `where: { schoolId }` clauses below are defence in
 * depth rather than the only thing standing between two tenants: a query that
 * forgets one returns nothing instead of leaking.
 *
 * The same property cuts the other way. A table with no service-principal
 * policy reads as empty here, not as denied: a required relation into it
 * throws "Inconsistent query result" (a 500), and a list relation silently
 * comes back `[]`. So every table a query below reads needs a policy, and a
 * row in section 3 of scripts/test/rls-policies.sql. The one table that is
 * denied instead is `_prisma_migrations`, which no API role may touch
 * (section 14 there); nothing below reads it.
 *
 * These methods previously used `withSystemTransaction` on the assumption that
 * it bypassed RLS. It does not, so every endpoint here returned empty payloads
 * — which an integrating system reads as "this school has no data".
 */
@Injectable()
export class Ss12000Service {
  private readonly logger = new Logger(Ss12000Service.name);

  /**
   * NotificationsService is optional for the scripts and specs that build
   * this one by hand; without it a class move tells no mentor (Nest always
   * injects it).
   */
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * withServicePrincipal as the key that asked, when the guard knows it: the
   * läslogg names the key of an integration's read (app.personal_data_read
   * takes it from app.service_key_id). Without one the statement is the one
   * it always was.
   */
  private asKey<T>(schoolId: string, keyId: string | undefined, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return keyId === undefined
      ? this.prisma.withServicePrincipal(schoolId, fn)
      : this.prisma.withServicePrincipal(schoolId, fn, { keyId });
  }

  /**
   * limit and offset, for the lists a municipality's system reads a page after a page. THE ORDER OF EVERY LIST PAGED BY THIS
   * ENDS IN THE ROW'S ID, whatever it is sorted on first: rows that tie on a surname, a weekday and a start time or a start
   * time come back in the order the plan gives them, and the plan is not the same for LIMIT 7 OFFSET 0 and LIMIT 7 OFFSET 7
   * (a top-N sort keeps offset + limit rows, and what it does with equal keys depends on how many), so a row that ties falls
   * between two pages or is on both. Read against a database in scripts/test/probe-paging-order.ts (sp-a to sp-c): sixty
   * people of one surname, seven at a time, came back as 57 different ones. groups is sorted on a name that is the school's own
   * in its year, and duties on the id.
   */
  private page(limit?: string, offset?: string): { take: number; skip: number } {
    const take = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const skip = Math.max(Number(offset) || 0, 0);
    return { take, skip };
  }

  async organisation(schoolId: string) {
    return this.prisma.withServicePrincipal(schoolId, async (tx) => {
      const school = await tx.school.findUnique({
        where: { id: schoolId },
        select: { id: true, name: true, timezone: true },
      });
      return {
        id: school?.id,
        displayName: school?.name,
        organisationType: 'Skolenhet',
        timezone: school?.timezone,
      };
    });
  }

  async persons(schoolId: string, limit?: string, offset?: string, role?: string, keyId?: string) {
    const { take, skip } = this.page(limit, offset);
    return this.asKey(schoolId, keyId, async (tx) => {
      const where = {
        schoolId,
        ...(role ? { role: role as never } : {}),
      };
      const [totalCount, users] = await Promise.all([
        tx.user.count({ where }),
        tx.user.findMany({
          where,
          // The id last (see page()): a surname is shared by many.
          orderBy: [{ lastName: 'asc' }, { id: 'asc' }],
          take,
          skip,
          select: {
            id: true,
            role: true,
            teaches: true,
            firstName: true,
            lastName: true,
            email: true,
            isActive: true,
            studentGroupId: true,
            // Whether the class is of the active läsår: /groups lists no other, and next year's intake waits for the activation.
            studentGroup: { select: { academicYear: { select: { isActive: true } } } },
            guardianLinks: { select: { studentId: true } },
            studentLinks: { select: { guardianId: true } },
          },
        }),
      ]);
      // The läslogg: everyone on the page (names, e-mail), and who is whose
      // guardian for those whose relations the page carries.
      await recordRead(tx, 'PEOPLE', users.map((user) => user.id));
      await recordRead(
        tx,
        'GUARDIANS',
        users
          .filter((user) => user.guardianLinks.length > 0 || user.studentLinks.length > 0)
          .flatMap((user) => [
            user.id,
            ...user.guardianLinks.map((link) => link.studentId),
            ...user.studentLinks.map((link) => link.guardianId),
          ]),
      );
      return {
        totalCount,
        limit: take,
        offset: skip,
        data: users.map((user) => ({
          id: user.id,
          givenName: user.firstName,
          familyName: user.lastName,
          // A person with no address (Personer utan e-postadress) has no principal name: an empty list, never a null in it.
          eduPersonPrincipalNames: user.email === null ? [] : [user.email],
          enabled: user.isActive,
          // An administrator who teaches is the school's teacher as well as its staff: the one label this version has
          // says Lärare for them. The `role` filter above is the row's own role and is unchanged (they are found
          // under SCHOOL_ADMIN), so a consumer that filters on TEACHER does not meet them.
          personRole: teachesLike(user)
            ? 'Lärare'
            : user.role === 'SCHOOL_ADMIN'
              ? 'Personal'
              : user.role === 'GUARDIAN'
                ? 'Vårdnadshavare'
                : 'Elev',
          enrolments: user.studentGroupId && user.studentGroup?.academicYear.isActive ? [{ groupId: user.studentGroupId }] : [],
          responsibleFor: user.guardianLinks.map((link) => ({
            personId: link.studentId,
          })),
          responsibles: user.studentLinks.map((link) => ({
            personId: link.guardianId,
          })),
        })),
      };
    });
  }

  async groups(schoolId: string, limit?: string, offset?: string, keyId?: string) {
    const { take, skip } = this.page(limit, offset);
    return this.asKey(schoolId, keyId, async (tx) => {
      // The active läsår's groups only. After a läsårsrullning the school
      // holds next year's classes beside this year's — "8A" twice, one of
      // them the promoted 7A with no pupils yet — and a kommun reading both
      // under one name cannot tell which roster is the one in session. The
      // pupils' own groupMemberships (persons) already point into the active
      // year only, so this keeps the two exports talking about the same year.
      const where = { schoolId, academicYear: { isActive: true } };
      const [totalCount, groups] = await Promise.all([
        tx.studentGroup.count({ where }),
        tx.studentGroup.findMany({
          where,
          orderBy: { name: 'asc' },
          take,
          skip,
          select: {
            id: true,
            name: true,
            gradeLevel: true,
            academicYearId: true,
            members: { select: { id: true }, where: { isActive: true } },
          },
        }),
      ]);
      await recordRead(tx, 'ROSTER', groups.flatMap((group) => group.members.map((member) => member.id)));
      return {
        totalCount,
        limit: take,
        offset: skip,
        data: groups.map((group) => ({
          id: group.id,
          displayName: group.name,
          groupType: 'Klass',
          schoolYear: group.gradeLevel,
          schoolYearId: group.academicYearId,
          groupMemberships: group.members.map((member) => ({
            person: { id: member.id },
          })),
        })),
      };
    });
  }

  /**
   * The active läsår's teaching posts as SS12000 2.1.0 Duty objects — the
   * one feed here that uses the standard's own property names and `meta`
   * (src/integration/ss12000-duties.ts, with the citation and every field's
   * source). Paging is the house's, ordered by the post's id.
   *
   * Posts of active users only. The principal reads TeacherEmployments and
   * TeacherDuties through their service arms (20261006100000,
   * 20261007090000) and the policy through 20261010110000's; the select
   * names exactly the Duty's columns, so reductionPercent, the target and the
   * note never leave the database. dutyPercent and hoursPerYear appear only
   * when the school has turned shareEmploymentWithIntegrations on.
   */
  async duties(
    schoolId: string,
    limit?: string,
    offset?: string,
    keyId?: string,
  ): Promise<{ totalCount: number; limit: number; offset: number; data: Ss12000Duty[] }> {
    const { take, skip } = this.page(limit, offset);
    return this.asKey(schoolId, keyId, async (tx) => {
      const year = await tx.academicYear.findFirst({
        where: { schoolId, isActive: true },
        select: { id: true, startDate: true, endDate: true },
      });
      if (!year) return { totalCount: 0, limit: take, offset: skip, data: [] };
      const policy = await tx.staffingPolicy.findUnique({
        where: { schoolId },
        select: { shareEmploymentWithIntegrations: true, fullTimeAnnualHours: true },
      });
      const share = policy?.shareEmploymentWithIntegrations === true;
      const where = { schoolId, academicYearId: year.id, user: { isActive: true } };
      const bounds = {
        startDate: year.startDate.toISOString().slice(0, 10),
        endDate: year.endDate.toISOString().slice(0, 10),
      };
      // A school that shares employment emits a changing post as one Duty
      // per stretch (toSs12000Duties), so its pages count Duties, not posts:
      // its periods are read first, and only then. A school without them
      // pages the posts as it always has.
      const periodRows = share
        ? await tx.teacherEmploymentPeriod.findMany({
            where: { schoolId, academicYearId: year.id },
            select: { employmentId: true, validFrom: true, validTo: true, employmentPercent: true, updatedAt: true },
            orderBy: [{ employmentId: 'asc' }, { validFrom: 'asc' }],
          })
        : [];
      const periodsOf = (employmentId: string): DutyPeriod[] =>
        periodRows
          .filter((period) => period.employmentId === employmentId)
          .map((period) => ({
            validFrom: dayOf(period.validFrom)!,
            validTo: dayOf(period.validTo ?? null),
            employmentPercent: Number(period.employmentPercent),
            updatedAt: period.updatedAt,
          }));
      // One statement after another: a transaction is one connection.
      const select = dutyEmploymentSelect(share);
      const paged = periodRows.length === 0;
      const totalPosts = paged ? await tx.teacherEmployment.count({ where }) : 0;
      const read = await tx.teacherEmployment.findMany({
        where,
        orderBy: { id: 'asc' },
        ...(paged ? { take, skip } : {}),
        select,
      });
      // Without periods a page is posts; with them, the Duties the posts make.
      const slice = paged
        ? null
        : read
            .flatMap((post) =>
              dutySegments(
                {
                  id: post.id,
                  employmentPercent: Number(post.employmentPercent),
                  ...('ss12000StretchKey' in post ? { stretchKey: post.ss12000StretchKey as string } : {}),
                },
                periodsOf(post.id),
                bounds,
              ).map((_, index) => ({ postId: post.id, index })),
            );
      const totalCount = slice ? slice.length : totalPosts;
      const page = slice ? slice.slice(skip, skip + take) : null;
      const posts = page ? read.filter((post) => page.some((entry) => entry.postId === post.id)) : read;
      const mentorships =
        posts.length === 0
          ? []
          : await tx.teacherDuty.findMany({
              where: {
                schoolId,
                academicYearId: year.id,
                kind: 'MENTORSKAP',
                userId: { in: posts.map((post) => post.userId) },
                studentGroup: { academicYearId: year.id },
              },
              select: { userId: true, studentGroupId: true, updatedAt: true, validFrom: true, validTo: true },
              orderBy: [{ userId: 'asc' }, { studentGroupId: 'asc' }],
            });
      await recordRead(tx, 'EMPLOYMENT', posts.map((post) => post.userId));
      const duties = posts.flatMap((post) =>
        toSs12000Duties({
            schoolId,
            year: bounds,
            share,
            fullTimeAnnualHours: policy?.fullTimeAnnualHours ?? null,
            employment: {
              id: post.id,
              userId: post.userId,
              employmentPercent: Number(post.employmentPercent),
              signature: post.signature,
              createdAt: post.createdAt,
              updatedAt: post.updatedAt,
              ...('contractKind' in post ? { contractKind: post.contractKind as 'FERIE' | 'SEMESTER' } : {}),
              ...('ss12000StretchKey' in post ? { stretchKey: post.ss12000StretchKey as string } : {}),
            },
            mentorships: mentorships
              .filter((duty) => duty.userId === post.userId && duty.studentGroupId !== null)
              .map((duty) => ({
                studentGroupId: duty.studentGroupId!,
                updatedAt: duty.updatedAt,
                validFrom: dayOf(duty.validFrom ?? null),
                validTo: dayOf(duty.validTo ?? null),
              })),
            periods: periodsOf(post.id),
          }).map((duty, index) => ({ postId: post.id, index, duty })),
      );
      // The page's Duties, in the order the posts and their stretches run.
      const data = page
        ? page.map((entry) => duties.find((row) => row.postId === entry.postId && row.index === entry.index)!.duty)
        : duties.map((row) => row.duty);
      return { totalCount, limit: take, offset: skip, data };
    });
  }

  /** Weekly master timetable as SS12000 activities. */
  async activities(schoolId: string, limit?: string, offset?: string, keyId?: string) {
    const { take, skip } = this.page(limit, offset);
    return this.asKey(schoolId, keyId, async (tx) => {
      // Set-aside lessons are not activities: the kommun reads this as the
      // weekly timetable, and a parked lesson is on nobody's.
      // One half of a lesson that was cut shows for the chain of halves (ss12000-halves.ts): the others are left out of the list and of its count. A school that never cut asks one
      // statement more and sends what it always sent.
      const hidden = await this.hiddenHalves(tx, schoolId, await this.liveBands(tx, schoolId));
      const where = { schoolId, academicYear: { isActive: true }, isParked: false, ...(hidden.size > 0 ? { id: { notIn: [...hidden.keys()] } } : {}) };
      const [totalCount, lessons] = await Promise.all([
        tx.masterLesson.count({ where }),
        tx.masterLesson.findMany({
          where,
          orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
          take,
          skip,
          select: {
            id: true,
            dayOfWeek: true,
            startTime: true,
            endTime: true,
            teacherId: true,
            coTeacherId: true,
            roomId: true,
            subject: { select: { id: true, name: true } },
            studentGroup: { select: { id: true, name: true } },
            extraGroups: { select: { studentGroupId: true } },
            participants: { select: { studentId: true } },
          },
        }),
      ]);
      // A DRAFT school (Publicering, 20261011100000) shows the service no
      // master lesson: the kommun reads the PUBLISHED weekly timetable, from
      // the snapshot, in the same order and shape. Asked only when the live
      // read found nothing, so DIRECT sends the statements it always sent.
      if (totalCount === 0) {
        const published = await this.publishedActivities(tx, schoolId);
        if (published !== null) {
          const rows = published.slice(skip, skip + take);
          const excluded = await this.excludedOf(tx, schoolId, rows.map(lessonOfMaster));
          const data = rows.map((row) => toActivity(row, excluded.get(row.id)));
          // Pupils named on a lesson one by one, and those it leaves out: ROSTER in the läslogg.
          await recordRead(tx, 'ROSTER', data.flatMap(namedIn));
          return {
            totalCount: published.length,
            limit: take,
            offset: skip,
            data,
          };
        }
      }
      const excluded = await this.excludedOf(tx, schoolId, lessons.map(lessonOfMaster));
      const data = lessons.map((lesson) => toActivity(lesson, excluded.get(lesson.id)));
      await recordRead(tx, 'ROSTER', data.flatMap(namedIn));
      return {
        totalCount,
        limit: take,
        offset: skip,
        data,
      };
    });
  }

  /**
   * Ersättande grupper (Elevlistan i uppföljningen): the active pupils of
   * each lesson's groups that THE RULE takes off it (common/replacing-groups.ts
   * lessonPupils: SvA7's pupils on 7A's svenska), by lesson id — what an
   * activity and an event send as excludedStudentIds. Only pupils of a
   * replacing group can be off, so only theirs are read; a school with no
   * replacing group reads one empty list and sends what it always sent.
   * Under the key's service principal, as every read here.
   */
  private async excludedOf(tx: PrismaClient, schoolId: string, lessons: ExcludedLesson[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const replacing = await tx.studentGroup.findMany({
      where: { schoolId, replacesSubjectId: { not: null } },
      select: { id: true, replacesSubjectId: true, academicYearId: true },
    });
    const bySubject = replacingBySubject(replacedSubjectOf(replacing));
    const asked = lessons.filter((lesson) => bySubject.has(lesson.subjectId));
    if (asked.length === 0) return out;
    // The pupils who may be off: the replacing groups' active members, with
    // every group they are in (home class and teaching groups).
    const theirs = await tx.studentGroupMember.findMany({
      where: { schoolId, studentGroupId: { in: replacing.map((group) => group.id) } },
      select: { studentId: true },
    });
    const pupils = await tx.user.findMany({
      where: { schoolId, id: { in: [...new Set(theirs.map((row) => row.studentId))] }, role: 'STUDENT', isActive: true },
      select: { id: true, studentGroupId: true },
    });
    const memberships = await tx.studentGroupMember.findMany({
      where: { schoolId, studentId: { in: pupils.map((pupil) => pupil.id) } },
      select: { studentGroupId: true, studentId: true },
    });
    const membersOf = new Map<string, Set<string>>();
    const add = (groupId: string, pupil: string) => membersOf.set(groupId, (membersOf.get(groupId) ?? new Set()).add(pupil));
    for (const pupil of pupils) if (pupil.studentGroupId) add(pupil.studentGroupId, pupil.id);
    for (const row of memberships) add(row.studentGroupId, row.studentId);
    // Each lesson's own group: its läsår, and whether it keeps its members on (keptByOf).
    const owners = await tx.studentGroup.findMany({
      where: { schoolId, id: { in: [...new Set(asked.map((lesson) => lesson.groupIds[0]!))] } },
      select: { id: true, kind: true, halfOfId: true, academicYearId: true },
    });
    const ownerOf = new Map(owners.map((group) => [group.id, group]));
    const yearOf = yearsOf(replacing);
    for (const lesson of asked) {
      const owner = ownerOf.get(lesson.groupIds[0]!);
      const { off } = lessonPupils(
        { subjectId: lesson.subjectId, groupIds: lesson.groupIds, keptBy: keptByOf(owner), academicYearId: owner?.academicYearId, named: lesson.named },
        membersOf,
        bySubject,
        yearOf,
      );
      if (off.length > 0) out.set(lesson.id, off);
    }
    return out;
  }

  /**
   * The lessons of the active year that are cut from another, with the lessons they were cut from (the bands of ss12000-halves.ts), as the live masters have them: one statement,
   * and a second only when the school has cut. A DRAFT school shows the key none of its masters, so for it the answer is empty and the snapshot is asked instead.
   */
  private async liveBands(tx: PrismaClient, schoolId: string): Promise<BandedLesson[]> {
    const select = { id: true, splitOfId: true, startDate: true, endDate: true, isParked: true } as const;
    const halves = await tx.masterLesson.findMany({ where: { schoolId, academicYear: { isActive: true }, splitOfId: { not: null } }, select });
    if (!hasBands(halves)) return [];
    const known = new Set(halves.map((half) => half.id));
    const donors = [...new Set(halves.map((half) => half.splitOfId).filter((id): id is string => typeof id === 'string' && !known.has(id)))];
    const roots = donors.length === 0 ? [] : await tx.masterLesson.findMany({ where: { schoolId, id: { in: donors } }, select });
    return [...halves, ...roots];
  }

  /** The halves v1 leaves out, by the half that stands for them: today by the school's own clock (its timezone is asked only when a lesson is cut). */
  private async hiddenHalves(tx: PrismaClient, schoolId: string, lessons: readonly BandedLesson[]): Promise<Map<string, string>> {
    if (!hasBands(lessons)) return new Map();
    const timezone = (await tx.school.findUnique({ where: { id: schoolId }, select: { timezone: true } }))?.timezone ?? 'Europe/Stockholm';
    return shownHalves(lessons, todayInZone(timezone).toISOString().slice(0, 10));
  }

  /**
   * The halves the events name by another half's id: those of the live masters, or, for a DRAFT school (whose masters the key does not see), of the snapshot that applies today, which is
   * read in full only when it has a band (a count of its own rows, by its key). A school that never cut asks two statements more than before in Direkt (the bands, and the mode) and a few
   * more in Utkast (the year, its snapshots and a count), and sends what it always sent.
   */
  private async halvesOfEvents(tx: PrismaClient, schoolId: string): Promise<Map<string, string>> {
    const live = await this.liveBands(tx, schoolId);
    if (live.length > 0) return this.hiddenHalves(tx, schoolId, live);
    if ((await publishModeOf(tx, schoolId)) === 'DIRECT') return new Map();
    const year = await tx.academicYear.findFirst({ where: { schoolId, isActive: true }, select: { id: true } });
    if (!year) return new Map();
    const timezone = (await tx.school.findUnique({ where: { id: schoolId }, select: { timezone: true } }))?.timezone ?? 'Europe/Stockholm';
    const publicationId = snapshotFor(effectiveSegments(await snapshotRanges(tx, year.id)), todayInZone(timezone).toISOString().slice(0, 10));
    if (publicationId === null || (await tx.publishedLesson.count({ where: { publicationId, splitOfId: { not: null } } })) === 0) return new Map();
    return this.hiddenHalves(tx, schoolId, await readPublishedMasters(tx, publicationId));
  }

  /**
   * The published weekly timetable of the active year, for a DRAFT school:
   * null in DIRECT (the masters are read as they are). Parked lessons are
   * not activities, as in the live read, and of a lesson that was cut only the half that shows (ss12000-halves.ts); ordered by (dayOfWeek, startTime,
   * id) — the live read's order with the id as the tie it leaves open.
   */
  private async publishedActivities(tx: PrismaClient, schoolId: string): Promise<PublishedMaster[] | null> {
    const year = await tx.academicYear.findFirst({ where: { schoolId, isActive: true }, select: { id: true } });
    if (!year) return null;
    const { rows, source } = await readGrundschema(tx, { role: null, schoolId }, year.id, async () => [] as PublishedMaster[]);
    if (source.kind === 'LIVE') return null;
    // One half of a lesson that was cut shows for the chain of halves, as in the live read.
    const hidden = await this.hiddenHalves(tx, schoolId, rows);
    return rows
      .filter((row) => !row.isParked && !hidden.has(row.id))
      .sort(
        (a, b) =>
          a.dayOfWeek - b.dayOfWeek ||
          a.startTime.getTime() - b.startTime.getTime() ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
  }

  /** Dated lessons (the "lesson export" consumed by Vklass-style systems). */
  async calendarEvents(
    schoolId: string,
    from?: string,
    to?: string,
    limit?: string,
    offset?: string,
    keyId?: string,
  ) {
    if (!from || !to) {
      throw new BadRequestException({ message: 'from and to (YYYY-MM-DD) are required.', code: REQUEST_NOT_VALID, params: { reason: 'FROM_AND_TO_YYYY_MM' } });
    }
    const { take, skip } = this.page(limit, offset);
    return this.asKey(schoolId, keyId, async (tx) => {
      const where = {
        schoolId,
        date: {
          gte: new Date(`${from}T00:00:00.000Z`),
          lte: new Date(`${to}T00:00:00.000Z`),
        },
      };
      const [totalCount, lessons] = await Promise.all([
        tx.calendarLesson.count({ where }),
        tx.calendarLesson.findMany({
          where,
          orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
          take,
          skip,
          select: {
            id: true,
            masterLessonId: true,
            startsAt: true,
            endsAt: true,
            status: true,
            subject: { select: { id: true, name: true } },
            studentGroup: { select: { id: true, name: true } },
            room: { select: { id: true, name: true } },
            teachers: { select: { teacherId: true, role: true } },
            extraGroups: { select: { studentGroupId: true } },
            participants: { select: { studentId: true } },
          },
        }),
      ]);
      // The published key (Publicering, 20261011100000): a lesson whose
      // template a DRAFT school deleted keeps that template as its activity
      // until a publish settles it. Asked only of a page holding a row with
      // no master lesson, so a page without one sends what it always sent.
      const orphans = lessons.filter((lesson) => lesson.masterLessonId === null).map((lesson) => lesson.id);
      const pendingKey = new Map(
        orphans.length === 0
          ? []
          : (
              await tx.publicationPendingRemoval.findMany({
                where: { calendarLessonId: { in: orphans } },
                select: { calendarLessonId: true, masterLessonId: true },
              })
            ).map((row) => [row.calendarLessonId, row.masterLessonId]),
      );
      // An event of a half that v1 does not show names the half that stands for it (ss12000-halves.ts), so that every event has the activity of the list.
      const standsFor = lessons.length === 0 ? new Map<string, string>() : await this.halvesOfEvents(tx, schoolId);
      const activityOf = (id: string | null): string | null => (id === null ? null : (standsFor.get(id) ?? id));
      const excluded = await this.excludedOf(
        tx,
        schoolId,
        lessons.map((lesson) => ({
          id: lesson.id,
          subjectId: lesson.subject.id,
          groupIds: [lesson.studentGroup.id, ...lesson.extraGroups.map((entry) => entry.studentGroupId)],
          named: lesson.participants.map((entry) => entry.studentId),
        })),
      );
      // Elevens lektion för dagen: the pupils moved off a lesson for the day are excluded from its event, a
      // named one included (the move is the later word), and a pupil moved onto it is a named pupil already.
      // Read under the service principal, which holds an arm on the moves of its school.
      const moved =
        lessons.length === 0
          ? []
          : await tx.lessonPupilMove.findMany({
              where: { fromLessonId: { in: lessons.map((lesson) => lesson.id) } },
              select: { fromLessonId: true, studentId: true },
            });
      const movedOff = new Map<string, Set<string>>();
      for (const row of moved) movedOff.set(row.fromLessonId, (movedOff.get(row.fromLessonId) ?? new Set()).add(row.studentId));
      for (const [lessonId, pupils] of movedOff) excluded.set(lessonId, [...new Set([...(excluded.get(lessonId) ?? []), ...pupils])].sort());
      await recordRead(tx, 'ROSTER', [
        ...lessons.flatMap((lesson) => lesson.participants.map((entry) => entry.studentId)),
        ...[...excluded.values()].flat(),
      ]);
      return {
        totalCount,
        limit: take,
        offset: skip,
        data: lessons.map((lesson) => ({
          id: lesson.id,
          activityId: activityOf(lesson.masterLessonId ?? pendingKey.get(lesson.id) ?? null),
          startTime: lesson.startsAt.toISOString(),
          endTime: lesson.endsAt.toISOString(),
          cancelled: lesson.status === 'CANCELLED',
          subject: { id: lesson.subject.id, displayName: lesson.subject.name },
          groupIds: [
            lesson.studentGroup.id,
            ...lesson.extraGroups.map((entry) => entry.studentGroupId),
          ],
          teachers: lesson.teachers.map((assignment) => ({
            personId: assignment.teacherId,
            role: assignment.role,
          })),
          studentIds: lesson.participants.map((entry) => entry.studentId).filter((studentId) => !movedOff.get(lesson.id)?.has(studentId)),
          ...excludedField(excluded.get(lesson.id)),
          room: lesson.room
            ? { id: lesson.room.id, displayName: lesson.room.name }
            : null,
        })),
      };
    });
  }

  /**
   * Roster sync from a municipal source system. Update-only for identity
   * safety: existing persons (matched by email) get names, group membership
   * and guardian relations synced; unknown persons are returned in
   * `needsProvisioning` for account creation via the People page.
   *
   * A pupil moved to another class may give a mentor a pending leave
   * request (app.leave_mentors reads the class): the push then asks
   * app.leave_requests_tell_new_mentors, which answers the service principal
   * for its own school (20261101090000), and hands the e-mail and the push
   * to the delivery once its transaction has committed.
   *
   * The fields of a person read here are the five of ROSTER_FIELDS (src/import/import-body-door.pipe.ts), which the door judges for a personnummer and a NUL
   * and judges nothing else: read a sixth and it goes in that list, and the spec of the door fails until it does (g718b N-2).
   */
  async importPersons(
    schoolId: string,
    persons: Array<{
      givenName?: string;
      familyName?: string;
      email?: string;
      groupDisplayName?: string;
      responsibleEmails?: string[];
    }>,
  ) {
    if (!Array.isArray(persons) || persons.length === 0 || persons.length > 2000) {
      throw new BadRequestException({ message: 'persons must be a non-empty array (max 2000).', code: REQUEST_NOT_VALID, params: { reason: 'PERSONS_MUST_BE_A_NON' } });
    }
    let told: LeaveNoticeRow[] = [];
    const result = await this.prisma.withServicePrincipal(schoolId, async (tx) => {
      // The school's people lock, shared, before any row (src/common/lock-order.ts):
      // the roster writes a pupil's row after pupil's row in the order it was
      // sent, while an SS12000 apply holds every pupil of the school in the
      // table's order and then the groups, so each could hold the row the
      // other waits for. The pupils themselves are still taken in the order of
      // the roster, against a bulk write that takes them in id order.
      await holdTheSchoolsPeople(tx, schoolId);
      const activeYear = await tx.academicYear.findFirst({
        where: { schoolId, isActive: true },
        select: { id: true, predecessorId: true, graduatingGradeLevel: true },
      });
      // Last year's classes that graduated into no successor (9A when G = 9):
      // a pupil with no class whom the roster still lists in one of them is
      // a graduate the source system has not rolled yet, not a new 9A pupil.
      const graduatedNames = new Set(
        activeYear?.predecessorId && activeYear.graduatingGradeLevel != null
          ? (
              await tx.studentGroup.findMany({
                where: {
                  schoolId,
                  academicYearId: activeYear.predecessorId,
                  kind: 'CLASS',
                  gradeLevel: { gte: activeYear.graduatingGradeLevel },
                  successor: { is: null },
                },
                select: { name: true },
              })
            ).map((group) => group.name)
          : [],
      );

      // A pupil placed in a class of a läsår after the active one (next year's intake, users/placement.ts) is not
      // moved by a push before that year is activated, whatever class the roster names: "7A" for next year's 7A
      // would otherwise be this year's 7A, and the activation would take them on to 8A.
      const later = activeYear ? [...(await readPlacementYears(tx, schoolId)).laterIds] : [];
      const laterClasses = new Set(
        later.length === 0
          ? []
          : (await tx.studentGroup.findMany({ where: { schoolId, academicYearId: { in: later } }, select: { id: true } })).map((group) => group.id),
      );

      let updated = 0;
      let groupsCreated = 0;
      let guardianLinks = 0;
      let classesKept = 0;
      let classesMoved = 0;
      const needsProvisioning: string[] = [];

      for (const person of persons) {
        const email = person.email?.trim().toLowerCase();
        if (!email) continue;
        const user = await tx.user.findFirst({
          where: { schoolId, email: { in: [email], mode: 'insensitive' } }, // `in`: ILIKE (`equals`) reads `_` and `%` in an address as wildcards
          select: { id: true, role: true, studentGroupId: true },
        });
        if (!user) {
          needsProvisioning.push(email);
          continue;
        }

        // Group membership (students only), creating the class if unknown.
        let studentGroupId: string | undefined;
        if (person.groupDisplayName && user.role === 'STUDENT' && user.studentGroupId && laterClasses.has(user.studentGroupId)) {
          classesKept++;
        } else if (
          person.groupDisplayName &&
          user.role === 'STUDENT' &&
          activeYear &&
          (await this.namesAnotherYearsClass(tx, schoolId, user.id, person.groupDisplayName, graduatedNames))
        ) {
          classesKept++;
        } else if (person.groupDisplayName && user.role === 'STUDENT' && activeYear) {
          // Matched within the active läsår, where the class is created too.
          // Group names are unique per (school, year), not per school: after
          // a läsårsrullning "8A" is both this year's 8A and next year's (the
          // promoted 7A), and a name match across years could put this
          // year's 8A pupil into next year's 8A — where activation counts
          // them as already placed, so they never reach 9A.
          const existing = await tx.studentGroup.findFirst({
            where: { schoolId, academicYearId: activeYear.id, name: person.groupDisplayName },
            select: { id: true },
          });
          if (existing) {
            studentGroupId = existing.id;
          } else {
            const created = await tx.studentGroup.create({
              data: {
                schoolId,
                academicYearId: activeYear.id,
                name: person.groupDisplayName,
              },
              select: { id: true },
            });
            groupsCreated++;
            studentGroupId = created.id;
          }
        }

        // The class is written by the statement that checks the role, because
        // the role above was read without a lock. Under READ COMMITTED an
        // admin's PATCH making this person a teacher can commit between that
        // read and this write, and an UPDATE keyed on the id alone would then
        // put a teacher in the class — handing them the pupils' read path,
        // since app.current_user_group_id() never looks at the role. An UPDATE
        // that waits on the row lock re-evaluates its WHERE against the row
        // that committed, so `role: 'STUDENT'` is judged at the moment of the
        // write rather than at the read.
        //
        // Users_only_a_student_has_a_class states the same rule in the table;
        // this is what keeps the sync from meeting that CHECK. Without it the
        // lost race is a check violation, and the whole batch rolls back with
        // a 500 over one person.
        //
        // When the role has moved, the person gets their names and no class:
        // exactly what the sync does for someone already a teacher when read,
        // so the race ends in one of its two serial outcomes. They are still
        // counted in `updated` — their row was written — and nothing new is
        // reported, as nothing is for a teacher the roster lists in a class.
        // A class created for them above stays; the roster named it.
        //
        // The same statement asks whether the pupil is in another class, so
        // `moved` counts the moves that happened at the write, whatever a
        // PATCH committed since the read: a move may give a mentor a pending
        // leave request (20261101090000). A pupil already in the class gets
        // their names alone, which is all the class write would have changed.
        const names = {
          ...(person.givenName ? { firstName: person.givenName } : {}),
          ...(person.familyName ? { lastName: person.familyName } : {}),
        };
        const moved =
          studentGroupId !== undefined &&
          (
            await tx.user.updateMany({
              // The classes of later years are asked of the row as it is written, as the role is: a PATCH that placed the pupil
              // there since the read above is not overwritten.
              where: { id: user.id, role: 'STUDENT', OR: [{ studentGroupId: null }, { studentGroupId: { notIn: [studentGroupId, ...laterClasses] } }] },
              data: { ...names, studentGroupId },
            })
          ).count === 1;
        if (moved) {
          classesMoved++;
        } else {
          await tx.user.update({ where: { id: user.id }, data: names });
        }
        updated++;

        // Guardian relations by email (existing guardian accounts only).
        for (const guardianEmail of person.responsibleEmails ?? []) {
          const guardian = await tx.user.findFirst({
            where: {
              schoolId,
              role: 'GUARDIAN',
              email: { in: [guardianEmail.trim().toLowerCase()], mode: 'insensitive' },
            },
            select: { id: true },
          });
          // Held to the commit and asked again in the same statement: a change of role away from guardian
          // (UsersService.update) waits for this link and counts it, or this waits and reads the new role.
          const [held] = guardian
            ? await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Users" WHERE "id" = ${guardian.id}::uuid AND "role" = 'GUARDIAN' FOR SHARE`
            : [];
          if (!guardian || !held) {
            needsProvisioning.push(guardianEmail.trim().toLowerCase());
            continue;
          }
          await tx.guardianStudent.upsert({
            where: {
              guardianId_studentId: { guardianId: guardian.id, studentId: user.id },
            },
            create: { schoolId, guardianId: guardian.id, studentId: user.id },
            update: {},
          });
          guardianLinks++;
        }
      }

      if (classesMoved > 0 && this.notifications) told = await askNewMentors(tx);

      this.logger.log(
        `SS12000 import [school=${schoolId}, updated=${updated}, groupsCreated=${groupsCreated}, classesKept=${classesKept}, classesMoved=${classesMoved}, mentorsTold=${told.length}]`,
      );
      return {
        updated,
        groupsCreated,
        guardianLinks,
        classesKept,
        needsProvisioning: [...new Set(needsProvisioning)],
      };
    });
    if (this.notifications && told.length > 0) this.notifications.deliverCommitted(leaveNoticeEntries(schoolId, told));
    return result;
  }

  /**
   * Whether the roster names the pupil's class by its name in the year
   * before or after — the source system and SchemaPro rolling the läsår on
   * different days. Then the class is kept and counted (classesKept), not
   * moved.
   *
   * WHY. The sync matches a class by name within the active läsår, and
   * names repeat across years by design: next year's 8A is the promoted 7A.
   * A municipal register usually switches its placements on 1 July or in
   * August, while SchemaPro activates the new year the day after the old one
   * ends. In between, a nightly sync sends last year's names:
   *  - a pupil now in B's 8A (promoted from A's 7A) arrives as "7A", and the
   *    sync put them in B's intake 7A — or created an ungraded "7A" — one
   *    grade down;
   *  - a graduate (no class since the activation) arrives as "9A", and was
   *    put in B's 9A, the promoted 8A.
   * The other way round, a register that switched before the activation
   * sends A's 7A pupil as "8A", which in the active year A is the outgoing
   * cohort; the activation then follows A-8A → B-9A, and the pupil skips a
   * grade. Each silently undoes the activation for that pupil.
   *
   * The rule: the name sent is the name of the pupil's current class's
   * predecessor or successor (and not the class's own name), or the pupil
   * has no class and the name is one of last year's graduated classes. A
   * pupil genuinely moved back into a class named like their old one in the
   * same window is kept too, and shows in classesKept for the admin to move
   * on the people page.
   */
  private async namesAnotherYearsClass(
    tx: PrismaClient,
    schoolId: string,
    userId: string,
    name: string,
    graduatedNames: ReadonlySet<string>,
  ): Promise<boolean> {
    const current = await tx.studentGroup.findFirst({
      where: { schoolId, members: { some: { id: userId } } },
      select: {
        name: true,
        predecessor: { select: { name: true } },
        successor: { select: { name: true } },
      },
    });
    if (!current) return graduatedNames.has(name);
    if (current.name === name) return false;
    return current.predecessor?.name === name || current.successor?.name === name;
  }
}

function toHHMMSS(time: Date): string {
  const h = time.getUTCHours().toString().padStart(2, '0');
  const m = time.getUTCMinutes().toString().padStart(2, '0');
  return `${h}:${m}:00`;
}

// Re-exported so the controller can type the system transaction if needed.
export type SystemTx = PrismaClient;

/** A lesson as excludedOf reads it: its subject, its groups (own first) and the pupils named on it. */
interface ExcludedLesson {
  id: string;
  subjectId: string;
  groupIds: string[];
  named: string[];
}

/** A master lesson, live or published, as excludedOf reads it. */
function lessonOfMaster(lesson: {
  id: string;
  subject: { id: string };
  studentGroup: { id: string };
  extraGroups: { studentGroupId: string }[];
  participants: { studentId: string }[];
}): ExcludedLesson {
  return {
    id: lesson.id,
    subjectId: lesson.subject.id,
    groupIds: [lesson.studentGroup.id, ...lesson.extraGroups.map((entry) => entry.studentGroupId)],
    named: lesson.participants.map((entry) => entry.studentId),
  };
}

/**
 * excludedStudentIds, sent only when a pupil is off: a school with no
 * replacing group sends every activity and event byte for byte as before.
 */
function excludedField(excluded: string[] | undefined): { excludedStudentIds?: string[] } {
  return excluded && excluded.length > 0 ? { excludedStudentIds: excluded } : {};
}

/** The pupils an activity names: individually, and as left out. */
function namedIn(activity: { studentIds: string[]; excludedStudentIds?: string[] }): string[] {
  return [...activity.studentIds, ...(activity.excludedStudentIds ?? [])];
}

/** One master lesson — live, or a published snapshot's — as an SS12000 activity. */
function toActivity(lesson: {
  id: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  subject: { id: string; name: string };
  studentGroup: { id: string; name: string };
  extraGroups: { studentGroupId: string }[];
  participants: { studentId: string }[];
}, excluded?: string[]) {
  return {
    id: lesson.id,
    displayName: `${lesson.subject.name} — ${lesson.studentGroup.name}`,
    activityType: 'Undervisning',
    subject: { id: lesson.subject.id, displayName: lesson.subject.name },
    groupIds: [lesson.studentGroup.id, ...lesson.extraGroups.map((entry) => entry.studentGroupId)],
    teacherIds: [lesson.teacherId, lesson.coTeacherId].filter(Boolean),
    studentIds: lesson.participants.map((entry) => entry.studentId),
    ...excludedField(excluded),
    roomId: lesson.roomId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: toHHMMSS(lesson.startTime),
    endTime: toHHMMSS(lesson.endTime),
  };
}
