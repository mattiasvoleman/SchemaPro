import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { unstaffedRequirementsWhere } from '../staffing/unstaffed-requirements';
import { todayInZone } from '../common/utils/time';
import { plannedStartFrom, placementYearsOf, startsAfter } from '../users/placement';
import { pupilsOutsideDivisions, pupilsWithoutHalf, readClassGaps } from '../users/pupil-gaps.read';
import { PrismaService } from '../database/prisma.service';
import { assess, sortGapPupils, type IntakeFacts, type IntakeGapPupils, type IntakeView, type Named, type PupilGapCode } from './intake';
import { readPreparedYear } from './prepared-year';

/**
 * Vad kom in (/admin/intake): the school's base data counted against what Generera and the steps after it ask for.
 *
 * READ ONLY. The page's answer is counts: nothing in it selects a person's name, an e-mail address, a percentage of a
 * post or a signature, and a person is a row to count and a post is a row that exists. What it names is a class, a
 * subject, an årskurs. Who the pupils of the two gaps about pupils are (in no half, or in no group of a divided class)
 * is answered by `pupils` alone, when somebody asks to see them, and only that read is written in the läslogg (PEOPLE
 * and ROSTER). Both run as the person asking, under row security, so the answer is what that person's role sees of the
 * school: an administrator of any profile reads every table counted here (the tjänst's percentage is hidden from a
 * profile without HR-läs by the gateway, and never leaves here at all).
 *
 * The rules that decide what is a gap, and how hard, are intake.ts's. This reads the facts.
 */
@Injectable()
export class IntakeService {
  constructor(private readonly prisma: PrismaService) {}

  /** The school's base data for the active läsår, or for the one that follows it when that is asked for. */
  async read(user: AuthenticatedUser, academicYearId?: string): Promise<IntakeView> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => assess(await readFacts(tx, schoolId, user, academicYearId)));
  }

  /** Every pupil of one of the two gaps about pupils, with their class, for the same läsår as `read` counts them. */
  async pupils(user: AuthenticatedUser, gap: PupilGapCode, academicYearId?: string): Promise<IntakeGapPupils> {
    requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const { chosen } = await readYears(tx, academicYearId);
      if (chosen === null) return { pupils: [] };
      const of = gap === 'PUPILS_WITHOUT_HALF' ? pupilsWithoutHalf : pupilsOutsideDivisions;
      const listed = (await readClassGaps(tx, user, chosen.id)).flatMap((group) => of([group]).map((id) => ({ id, className: group.name })));
      const ids = listed.map((pupil) => pupil.id);
      const rows = ids.length === 0 ? [] : await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } });
      const names = new Map(rows.map((row) => [row.id, `${row.firstName} ${row.lastName}`]));
      // The pupils the answer names, and no other: who they are, and which groups they are not in.
      await recordRead(tx, 'PEOPLE', ids, user.channel);
      await recordRead(tx, 'ROSTER', ids, user.channel);
      return { pupils: sortGapPupils(listed.map((pupil) => ({ ...pupil, name: names.get(pupil.id) ?? '' }))) };
    });
  }
}

/**
 * The school's läsår, and the one the answer is for: the ACTIVE year unless the following one is asked for. Any other
 * year that is asked for is not there (404).
 */
async function readYears(tx: PrismaClient, wanted?: string) {
  const all = await tx.academicYear.findMany({
    select: { id: true, name: true, isActive: true, gradeNumbering: true, startDate: true, predecessorId: true },
    orderBy: { startDate: 'asc' },
  });
  const active = all.find((row) => row.isActive) ?? null;
  const placement = placementYearsOf(all);
  const next = all.find((row) => row.id === placement.nextId) ?? null;
  const prepared = wanted !== undefined && wanted !== active?.id;
  if (prepared && wanted !== next?.id) throw new NotFoundException('The requested record does not exist.');
  return { all, active, next, placement, prepared, chosen: prepared ? next : active };
}

/** Who teaches: a teacher, or an administrator marked as one (Users.teaches). */
const TEACHES = { isActive: true, OR: [{ role: 'TEACHER' as const }, { role: 'SCHOOL_ADMIN' as const, teaches: true }] };

// Every name, and never the first few in the order the database happened to give them: `assess` sorts them the way the page reads them (sv, numeric
// 7A before 10A) and then takes the first ITEM_CAP, so the card lists the first classes by name and not an arbitrary eight of them.
const named = (rows: readonly { name: string }[]): Named => ({ count: rows.length, names: rows.map((row) => row.name) });

/**
 * Every fact `assess` needs, read in one transaction. Exported for the database probe, which reads the same facts from a
 * school it builds; nothing else calls it.
 */
export async function readFacts(
  tx: PrismaClient,
  schoolId: string,
  viewer: { role: AuthenticatedUser['role'] },
  wanted?: string,
): Promise<IntakeFacts> {
  // This file counts what the school holds now (the roster-readers inventory classifies it CURRENT, on purpose); the
  // following year's pupils and classes are prepared-year.ts's, which reads them as its activation would leave them.
  const { all, active, next, placement, prepared, chosen } = await readYears(tx, wanted);
  const year = chosen && { id: chosen.id, name: chosen.name, isActive: chosen.isActive, gradeNumbering: chosen.gradeNumbering };
  // Next year's intake, placed already: in no count of this year's pupils.
  const notYet = placement.laterIds.size === 0 ? {} : { AND: [{ OR: [{ studentGroupId: null }, { studentGroup: { academicYearId: { notIn: [...placement.laterIds] } } }] }] };
  const choices = [active, next].flatMap((row) => (row ? [{ id: row.id, name: row.name, isActive: row.isActive }] : []));

  const [
    startingNext,
    subjects,
    rooms,
    roomTypes,
    rasts,
    frameTimes,
    teachers,
    students,
    studentsWithoutClass,
    plannedChangesRefused,
    policy,
    lunch,
    lunchServings,
    supervisionAreas,
    watch,
    ack,
    publication,
    cover,
  ] = await Promise.all([
    next ? tx.user.count({ where: { role: 'STUDENT', isActive: true, studentGroup: { academicYearId: next.id } } }) : Promise.resolve(0),
    tx.subject.count(),
    tx.room.count(),
    tx.roomType.count(),
    tx.rast.count(),
    tx.frameTime.findMany({ select: { minGradeLevel: true, maxGradeLevel: true } }),
    tx.user.count({ where: TEACHES }),
    // A pupil whose first day is planned ahead has not started, and one with a planned start is not without a class.
    tx.user.count({ where: { role: 'STUDENT', isActive: true, ...notYet, NOT: { pupilChanges: { some: startsAfter(new Date()) } } } }),
    tx.user.count({ where: { role: 'STUDENT', isActive: true, studentGroupId: null, pupilChanges: { none: plannedStartFrom(todayInZone('Europe/Stockholm')) } } }),
    tx.pupilChange.count({ where: { doneAt: null, refusedAt: { not: null } } }),
    tx.staffingPolicy.findUnique({ where: { schoolId }, select: { unstaffedGeneration: true } }),
    // The switches and settings below are each a row of the school's with no row meaning off (their defaults are all off), and each is
    // read by every administrator: a läsare sees the same as a full administrator. Only the one flag of each is selected.
    tx.lunchSetting.findUnique({ where: { schoolId }, select: { lunchEnabled: true } }),
    tx.lunchServing.count(),
    tx.supervisionArea.count(),
    tx.absenceWatchSetting.findUnique({ where: { schoolId }, select: { enabled: true } }),
    tx.ackSetting.findUnique({ where: { schoolId }, select: { enabled: true } }),
    tx.publicationSettings.findUnique({
      where: { schoolId },
      select: { viewerClassMode: true, viewerGroupMode: true, viewerTeacherMode: true, viewerStudentMode: true, viewerRoomMode: true },
    }),
    tx.coverSettings.findUnique({ where: { schoolId }, select: { teacherSelfReport: true } }),
  ]);

  // Schemavisaren is on when any kind of schedule is shown in it (a mode other than OFF): the audience says who may look, and with every
  // kind off there is nothing to look at.
  const viewerOn =
    publication != null &&
    [publication.viewerClassMode, publication.viewerGroupMode, publication.viewerTeacherMode, publication.viewerStudentMode, publication.viewerRoomMode].some(
      (mode) => mode !== 'OFF',
    );

  const school = {
    years: all.length,
    choices,
    startingNextYear: !prepared && next && startingNext > 0 ? { count: startingNext, yearName: next.name } : null,
    classSizes: [] as IntakeFacts['classSizes'],
    pupilsWithoutPlace: 0,
    subjects,
    rooms,
    roomTypes,
    frameTimes,
    rasts,
    lunchOn: lunch?.lunchEnabled === true,
    lunchServings,
    supervisionAreas,
    teachers,
    students,
    studentsWithoutClass,
    plannedChangesRefused,
    unstaffedMode: (policy?.unstaffedGeneration === 'REFUSE' ? 'REFUSE' : 'ALLOW') as IntakeFacts['unstaffedMode'],
    switches: { absenceWatch: watch?.enabled === true, ack: ack?.enabled === true, viewer: viewerOn, sickReport: cover?.teacherSelfReport === true },
  };

  const empty: Named = { count: 0, names: [] };
  if (year === null) {
    return {
      ...school,
      year: null,
      subjectsWithoutPost: empty,
      subjectsNeedingMissingRoomType: empty,
      breaks: 0,
      supervisionShifts: 0,
      classes: 0,
      classGrades: [],
      classesWithoutGrade: empty,
      classesWithoutPost: empty,
      teachingGroups: 0,
      teachingGroupsWithoutMembers: empty,
      pupilsWithoutHalf: 0,
      pupilsOutsideParallelGroups: 0,
      timplanGrades: [],
      requirements: 0,
      unstaffedRequirements: 0,
      posts: 0,
      postsWithoutSignature: 0,
      teachersWithoutPost: 0,
    };
  }

  const academicYearId = year.id;
  const [classes, teachingGroups, spanlessGroups, withoutPost, subjectsWithoutPost, needingMissingRoomType, timplans, requirements, unstaffed, posts, withoutSignature, withoutPostTeachers, breaks, supervisionShifts] =
    await Promise.all([
      tx.studentGroup.findMany({ where: { academicYearId, kind: 'CLASS' }, select: { name: true, gradeLevel: true } }),
      tx.studentGroup.count({ where: { academicYearId, kind: 'TEACHING_GROUP' } }),
      // The groups Generera binds to no årskurs: the gateway's own "spanless" (gradeSpanOf, shown on Generera as noYearTitle). A group the
      // timplan names whose year cannot be derived: no pupil sits in a class that has one, and the group has none of its own. A half is made
      // with its class's årskurs (student-groups.service.ts), and is planned before its pupils are placed: an empty half is not unbound.
      tx.studentGroup.findMany({
        where: {
          academicYearId,
          kind: 'TEACHING_GROUP',
          gradeLevel: null,
          teachingRequirements: { some: { academicYearId } },
          teachingMembers: { none: { student: { studentGroup: { gradeLevel: { not: null } } } } },
        },
        select: { name: true },
        orderBy: { name: 'asc' },
      }),
      classesWithoutPosts(tx, academicYearId),
      tx.subject.findMany({ where: { teachingRequirements: { none: { academicYearId } } }, select: { name: true }, orderBy: { name: 'asc' } }),
      // A post of the year that asks for a room type no room has: the engine refuses it by name (ROOM_NONE_ELIGIBLE_FOR_REQUIREMENT).
      // The same refusal has two more causes this does not count: no room big enough for the group, and no room for its årskurser.
      tx.subject.findMany({
        where: {
          requiredRoomTypeId: { not: null },
          requiredRoomType: { rooms: { none: {} } },
          teachingRequirements: { some: { academicYearId } },
        },
        select: { name: true },
        orderBy: { name: 'asc' },
      }),
      tx.academicYearTimplan.findMany({ where: { academicYearId }, select: { gradeLevel: true, localTimplan: { select: { status: true } } } }),
      tx.teachingRequirement.count({ where: { academicYearId } }),
      // The rows Generera's pre-flight and the publish gate call unstaffed: no lead, or a share nobody teaches (one predicate, theirs).
      tx.teachingRequirement.count({ where: unstaffedRequirementsWhere(academicYearId) }),
      tx.teacherEmployment.count({ where: { academicYearId } }),
      // The table refuses an empty signature (TeacherEmployments_signature_is_sane): no signature is a null.
      tx.teacherEmployment.count({ where: { academicYearId, signature: null } }),
      tx.user.count({ where: { ...TEACHES, employments: { none: { academicYearId } } } }),
      // The year's lov, and the year's passes in the school's rastvakt areas: rows to count, never a person (a shift names its teacher, and no
      // column of it is selected).
      tx.schoolBreak.count({ where: { academicYearId } }),
      tx.supervisionShift.count({ where: { academicYearId } }),
    ]);

  const noGrade = classes.filter((row) => row.gradeLevel === null);
  const classGaps = await readClassGaps(tx, viewer, academicYearId);
  const coming = prepared ? await readPreparedYear(tx, viewer, academicYearId) : null;

  return {
    ...school,
    ...(coming ? { students: coming.pupils, classSizes: coming.classSizes, pupilsWithoutPlace: coming.withoutPlace } : {}),
    year,
    subjectsWithoutPost: named(subjectsWithoutPost),
    subjectsNeedingMissingRoomType: named(needingMissingRoomType),
    classes: classes.length,
    classGrades: classes.map((row) => row.gradeLevel),
    classesWithoutGrade: named(noGrade),
    classesWithoutPost: coming ? coming.classesWithoutPost : withoutPost,
    teachingGroups,
    teachingGroupsWithoutMembers: named(spanlessGroups),
    pupilsWithoutHalf: pupilsWithoutHalf(classGaps).length,
    pupilsOutsideParallelGroups: pupilsOutsideDivisions(classGaps).length,
    timplanGrades: timplans.map((row) => ({ gradeLevel: row.gradeLevel, decided: row.localTimplan.status === 'DECIDED' })),
    requirements,
    unstaffedRequirements: unstaffed,
    posts,
    postsWithoutSignature: withoutSignature,
    teachersWithoutPost: withoutPostTeachers,
    breaks,
    supervisionShifts,
  };
}

/**
 * The classes the year's timplansposter give nothing to. A class has a post when it has one of its own, when a half of
 * it has one, or when a pupil of it sits in a teaching group that has one: a högstadium gives nearly every subject in
 * groups that cut across the classes, and a class that has no post of its own and every lesson in a group is not
 * unplanned. Only a class none of these reaches is listed.
 */
async function classesWithoutPosts(tx: PrismaClient, academicYearId: string): Promise<Named> {
  // The classes the year's posts reach, found once from the posts and not once per class: an OR between a class's own post and a subselect
  // over its halves cannot be hashed, so the planner nested-looped every class against every post (300 classes and 10 000 posts: 0,45 s,
  // against 0,015 s from this shape, the same classes). The three ways a class is reached are the three arms of `reached`.
  const rows = await tx.$queryRaw<{ name: string }[]>(Prisma.sql`
    WITH posts AS MATERIALIZED (
      SELECT r."studentGroupId" AS "groupId" FROM "TeachingRequirements" r WHERE r."academicYearId" = ${academicYearId}::uuid
    ),
    reached AS (
      -- a post of the class's own
      SELECT p."groupId" AS "classId" FROM posts p
      UNION
      -- a post of one of its halves
      SELECT h."halfOfId" FROM "StudentGroups" h JOIN posts p ON p."groupId" = h."id" WHERE h."halfOfId" IS NOT NULL
      UNION
      -- a post of a teaching group one of its pupils sits in
      SELECT u."studentGroupId"
      FROM "Users" u
      JOIN "StudentGroupMembers" m ON m."studentId" = u."id"
      JOIN posts p ON p."groupId" = m."studentGroupId"
      WHERE u."studentGroupId" IS NOT NULL
    )
    SELECT g."name"
    FROM "StudentGroups" g
    WHERE g."academicYearId" = ${academicYearId}::uuid
      AND g."kind" = 'CLASS'
      AND NOT EXISTS (SELECT 1 FROM reached x WHERE x."classId" = g."id")
    ORDER BY g."name"
  `);
  return named(rows);
}
