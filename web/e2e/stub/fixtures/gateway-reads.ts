import type { AccessLogAnswer } from "../../../app/[locale]/(app)/admin/dataskydd/use-access-log";
import type { TodayView } from "../../../app/[locale]/(app)/admin/today-block";
import type { GuardianChild } from "../../../lib/guardian-queries";
import type { GroupAttendanceRow, GroupMembershipRow, InvitationChannel } from "../../../lib/queries";
import type { SearchedPerson, SearchView } from "../../../lib/school-search";
import type { PupilDayResult } from "../../../lib/pupil-day";
import type { AbsenceReport, AttendanceRecordRow, Person } from "../../../lib/types";
import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";
import { HUVUDMAN_MEMBER, MULTI_GUARDIAN, TEACHING_ADMIN, type SignedInPerson } from "../sessions";
import { familyWeek } from "./gateway-family";
import { HUVUDMAN_OF_STUB, HUVUDMAN_READER } from "./gateway-huvudman";
import { mondayOf, TODAY, thisWeek } from "./calendar";
import { CALENDAR_LESSONS_WITH_COVER } from "./cover-world";
import { ABSENCE_REPORTS, ATTENDANCE_RECORDS, GROUP_MEMBERS } from "./school-days";
import { ALL_PEOPLE, byId, GROUPS, GUARDIAN_LINKS, GUARDIANS, ROOMS, SCHOOL, SECOND_SCHOOL, STUDENT_LIST, STUDENTS, TEACHERS, TEACHING_ADMIN_LISTED } from "./world";
import type { MySchool } from "../../../lib/types";

/** MULTI_GUARDIAN's child at Granskolan, the only person the stub keeps there. */
const SECOND_SCHOOL_CHILD: GuardianChild = {
  linkId: "00000090-0000-4000-8000-000000000901",
  id: "00000010-0000-4000-8000-000000000901",
  firstName: "Olle",
  lastName: "Granlund",
  isActive: true,
  studentGroupId: null,
  className: null,
};

const ROLE_OF = { admin: "SCHOOL_ADMIN", teacher: "TEACHER", student: "STUDENT", guardian: "GUARDIAN" } as const;

/**
 * The reads of other people's data that the läslogg moved from PostgREST to
 * the gateway (src/access-log): the school's people, group memberships,
 * attendance, absence reports and guardians. Leave requests, which #142
 * made the mentor's and rektor's inbox too, are in gateway-leave.ts. The gateway
 * scopes them by role as RLS did, so these do too: a guardian gets their
 * own children's rows, a pupil their own, staff the school's.
 *
 * Writing the läslogg is the gateway's business and has no effect a page can
 * see, so nothing here records anything.
 */

const unauthorised = new Reply(401, { message: "Not authenticated." });

/** The pupils a person may read family data of; null for staff, who read the school's. */
function pupilsOf(person: SignedInPerson): Set<string> | null {
  if (person.persona === "student") return new Set([person.userId]);
  if (person.persona === "guardian") {
    return new Set(GUARDIAN_LINKS.filter((link) => link.guardianId === person.userId).map((link) => link.studentId));
  }
  return null;
}

function scoped<T extends { studentId: string }>(context: GatewayContext, rows: T[]): T[] | Reply {
  if (!context.person) return unauthorised;
  const pupils = pupilsOf(context.person);
  return pupils ? rows.filter((row) => pupils.has(row.studentId)) : rows;
}

const staffOnly = (context: GatewayContext) =>
  !context.person ? unauthorised : context.person.persona === "admin" || context.person.persona === "teacher" ? null : new Reply(403, { message: "Forbidden." });

const lessonOf = (id: string) => CALENDAR_LESSONS_WITH_COVER.find((lesson) => lesson.id === id) ?? null;

/** A person as Sök answers one, with the class of a pupil. */
const searched = (person: Person, classOf: { id: string; name: string } | null = null): SearchedPerson => ({
  id: person.id,
  role: person.role,
  firstName: person.firstName,
  lastName: person.lastName,
  isActive: person.isActive,
  teaches: false,
  classId: classOf?.id ?? null,
  className: classOf?.name ?? null,
});

export const readRoutes: GatewayRoute[] = [
  // Sök (/admin/search): one hit of each kind, whatever is typed, so that each kind of link can be followed: a class, a room, a pupil of the class, a guardian and a teacher.
  route("POST", "/api/v1/search", (context): SearchView | Reply => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    const { g7A } = GROUPS;
    return {
      groups: [{ id: g7A.id, name: g7A.name }],
      rooms: [{ id: ROOMS.r101.id, name: ROOMS.r101.name }],
      people: [searched(STUDENTS.ella, g7A), searched(GUARDIANS.sara), searched(TEACHERS.anna)],
      more: false,
    };
  }),

  // The administrator who teaches is listed to herself and to nobody else (world.ts TEACHING_ADMIN_LISTED).
  route("GET", "/api/v1/users", (context): Person[] | Reply =>
    staffOnly(context) ?? (context.person?.userId === TEACHING_ADMIN.userId ? [...ALL_PEOPLE, TEACHING_ADMIN_LISTED] : ALL_PEOPLE),
  ),

  // How an invitation reaches the person (Första veckan utan operatören): an administrator's, and nothing of any person. The start page
  // and the people page ask it of every administrator, so a stub without it fails every a11y spec that opens either.
  route("GET", "/api/v1/users/invitation-channel", (context): InvitationChannel | Reply => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    return { configured: true, smtp: "CUSTOM", perHour: 30 };
  }),

  // *I dag* on the start page: counts that name nobody. Fixed figures on the stub's own week, so the page's tree is the same every week.
  route("GET", "/api/v1/today", (context): TodayView | Reply => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    return {
      date: TODAY,
      cover: { today: { lessons: 2, passes: 0 }, next: { date: thisWeek(4), lessons: 1, passes: 0 } },
      attendance: 1,
      leave: { admin: 1, mentor: 0 },
      bookings: { rooms: 0, resources: 0 },
      invitations: { staff: 0, guardians: 3, students: 0 },
    };
  }),

  // *Saknar närvaro* on Dagsplanering: the stub keeps no registers to judge by.
  route("GET", "/api/v1/attendance/missing", (context) => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    return { lessonIds: [] };
  }),

  // De som går ut (D5): the stub's year has no leavers, so Personer shows no button for them.
  route("GET", "/api/v1/users/students/left-school", (context) => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    return { years: [] };
  }),
  route("GET", "/api/v1/users/students/left-school/counts", (context) => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    return { years: [] };
  }),

  route("GET", "/api/v1/users/counts", (context) => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    const count = (role: Person["role"]) => ALL_PEOPLE.filter((person) => person.role === role).length;
    return {
      byRole: { STUDENT: count("STUDENT"), TEACHER: count("TEACHER"), GUARDIAN: count("GUARDIAN"), SCHOOL_ADMIN: count("SCHOOL_ADMIN") },
    };
  }),

  route("GET", "/api/v1/attendance/summary", (context) => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    const since = context.query.get("since") ?? "";
    const rows = ATTENDANCE_RECORDS.filter((row) => (row.recordedAt ?? "") >= `${since}T00:00:00Z`);
    return { recorded: rows.length, present: rows.filter((row) => row.status === "PRESENT" || row.status === "LATE").length };
  }),

  route("GET", "/api/v1/student-groups/memberships", (context): GroupMembershipRow[] | Reply => staffOnly(context) ?? GROUP_MEMBERS),

  /*
   * The login's schools (Flera skolor per inloggning): one for every person
   * the stub knows, and two for the guardian with a second school. The one
   * the request names is the chosen one; none named is the fixture school.
   */
  route("GET", "/api/v1/me/schools", (context): MySchool[] | Reply => {
    if (!context.person) return unauthorised;
    const own = (school: { id: string; name: string }, role: MySchool["role"]): MySchool => ({
      schoolId: school.id,
      schoolName: school.name,
      role,
      adminProfile: role === "SCHOOL_ADMIN" ? "FULL" : null,
      closed: null,
      current: (context.school ?? SCHOOL.id) === school.id,
    });
    const role = ROLE_OF[context.person.persona];
    // Huvudman: the member reads the fixture school as its läsare, with no row there.
    if (context.person.authId === HUVUDMAN_MEMBER.authId) {
      return [
        {
          schoolId: SCHOOL.id,
          schoolName: SCHOOL.name,
          role: "SCHOOL_ADMIN",
          adminProfile: "LASARE",
          closed: null,
          current: context.school === SCHOOL.id,
          huvudman: { ...HUVUDMAN_READER, id: HUVUDMAN_OF_STUB.id, name: HUVUDMAN_OF_STUB.name },
        },
      ];
    }
    if (context.person.authId !== MULTI_GUARDIAN.authId) return [own(SCHOOL, role)];
    return [own(SCHOOL, "GUARDIAN"), own(SECOND_SCHOOL, "GUARDIAN")];
  }),

  route("GET", "/api/v1/family/children", (context): GuardianChild[] | Reply => {
    if (!context.person) return unauthorised;
    if (context.school === SECOND_SCHOOL.id) {
      return context.person.authId === MULTI_GUARDIAN.authId ? [SECOND_SCHOOL_CHILD] : new Reply(403, { code: "SCHOOL_NOT_AVAILABLE" });
    }
    return GUARDIAN_LINKS.filter((link) => link.guardianId === context.person!.userId).map((link) => {
      const child = byId(STUDENT_LIST, link.studentId)!;
      return {
        linkId: link.id,
        id: child.id,
        firstName: child.firstName,
        lastName: child.lastName,
        isActive: child.isActive,
        studentGroupId: child.studentGroupId,
        className: Object.values(GROUPS).find((group) => group.id === child.studentGroupId)?.name ?? null,
      };
    });
  }),

  route("GET", "/api/v1/absence-reports", (context): AbsenceReport[] | Reply => {
    const date = context.query.get("date");
    const studentId = context.query.get("studentId");
    const rows = ABSENCE_REPORTS.filter(
      (row) => (!date || row.date === date) && (!studentId || row.studentId === studentId),
    ).sort((a, b) => (a.date < b.date ? 1 : -1));
    const answer = scoped(context, rows);
    if (!Array.isArray(answer) || context.person?.persona !== "admin") return answer;
    // The school is also told whom each report is about and who made it, and which it may take back.
    return answer.map((row) => {
      const pupil = byId(STUDENT_LIST, row.studentId);
      const reporter = byId(ALL_PEOPLE, row.reportedById ?? "");
      return {
        ...row,
        removable: row.date >= TODAY,
        ...(pupil
          ? {
              pupil: {
                firstName: pupil.firstName,
                lastName: pupil.lastName,
                className: Object.values(GROUPS).find((group) => group.id === pupil.studentGroupId)?.name ?? null,
                protectedIdentity: false,
              },
            }
          : {}),
        reporter:
          reporter?.role === "GUARDIAN" || reporter?.role === "STUDENT"
            ? { kind: reporter.role === "GUARDIAN" ? ("GUARDIAN" as const) : ("PUPIL" as const), name: null }
            : reporter
              ? { kind: "SCHOOL" as const, name: `${reporter.firstName} ${reporter.lastName}` }
              : { kind: "UNKNOWN" as const, name: null },
      };
    });
  }),


  route("GET", "/api/v1/attendance/lessons/:lessonId/records", (context): { records: AttendanceRecordRow[] } | Reply => {
    const refused = staffOnly(context);
    if (refused) return refused;
    return { records: ATTENDANCE_RECORDS.filter((row) => row.calendarLessonId === context.params.lessonId) };
  }),

  // Elevens dag: the lessons of the family's week that day, so that the page can join the two; the first is invalid,
  // reported absence and the second late with a note, so that every part of a row is on screen.
  route("GET", "/api/v1/attendance/pupils/:studentId", (context): PupilDayResult | Reply => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden resource" }) : unauthorised;
    const date = context.query.get("date");
    const pupil = byId(STUDENT_LIST, context.params["studentId"]);
    if (!date) return new Reply(400, { message: "date must be YYYY-MM-DD." });
    if (!pupil) return new Reply(404, { message: "Eleven finns inte.", code: "STUDENT_NOT_FOUND" });
    const week = familyWeek(pupil, mondayOf(date), { earliest: date, latest: date });
    return {
      lessons: week.lessons
        .filter((lesson) => lesson.date === date)
        .map((lesson, index) => ({
          lessonId: lesson.id,
          subject: lesson.subject,
          startsAt: lesson.startsAt,
          endsAt: lesson.endsAt,
          cancelled: lesson.status === "CANCELLED",
          status: index === 0 ? "ABSENT" : index === 1 ? "LATE" : null,
          note: index === 1 ? "Kom tio minuter in." : null,
          covered: index === 0,
          registerMissing: index === 2,
          ended: index < 4,
          onRoster: true,
        })),
      classSince: null,
    };
  }),

  route("GET", "/api/v1/attendance/groups/:groupId/records", (context): { records: GroupAttendanceRow[] } | Reply => {
    const refused = staffOnly(context);
    if (refused) return refused;
    const from = context.query.get("from") ?? "0000-00-00";
    const to = context.query.get("to") ?? "9999-12-31";
    // By the pupil's home class, as the gateway counts it.
    const pupils = new Set(STUDENT_LIST.filter((pupil) => pupil.studentGroupId === context.params.groupId).map((pupil) => pupil.id));
    const records = ATTENDANCE_RECORDS.filter((row) => pupils.has(row.studentId)).flatMap((row) => {
      const lesson = lessonOf(row.calendarLessonId);
      if (!lesson || lesson.date < from || lesson.date > to) return [];
      return [{ studentId: row.studentId, status: row.status, lesson: { id: lesson.id, date: lesson.date, startsAt: lesson.startsAt, endsAt: lesson.endsAt } }];
    });
    return { records };
  }),

  route("GET", "/api/v1/guardian-links", (context) => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    const studentId = context.query.get("studentId");
    return GUARDIAN_LINKS.filter((link) => link.studentId === studentId).map((link) => {
      const guardian = byId(ALL_PEOPLE, link.guardianId)!;
      return {
        id: link.id,
        guardianId: link.guardianId,
        guardian: { id: guardian.id, firstName: guardian.firstName, lastName: guardian.lastName, email: guardian.email },
      };
    });
  }),

  // The box for an absence report asks it once a report is saved: nobody in the stub's school is of age or protected.
  route("GET", "/api/v1/guardian-links/siblings", (context) => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    const studentId = context.query.get("studentId");
    const guardians = new Set(GUARDIAN_LINKS.filter((link) => link.studentId === studentId).map((link) => link.guardianId));
    const shared = new Set(GUARDIAN_LINKS.filter((link) => guardians.has(link.guardianId) && link.studentId !== studentId).map((link) => link.studentId));
    return {
      siblings: STUDENT_LIST.filter((pupil) => shared.has(pupil.id)).map((pupil) => ({
        id: pupil.id,
        firstName: pupil.firstName,
        lastName: pupil.lastName,
        className: Object.values(GROUPS).find((group) => group.id === pupil.studentGroupId)?.name ?? null,
        guardians: GUARDIAN_LINKS.filter((link) => link.studentId === pupil.id && guardians.has(link.guardianId)).map((link) => {
          const guardian = byId(ALL_PEOPLE, link.guardianId)!;
          return `${guardian.firstName} ${guardian.lastName}`;
        }),
      })),
    };
  }),

  // /admin/dataskydd's "Vem har läst om …": asked only by the form's button.
  route("GET", "/api/v1/access-log", (context): AccessLogAnswer | Reply => {
    if (context.person?.persona !== "admin") return context.person ? new Reply(403, { message: "Forbidden." }) : unauthorised;
    const person = byId(ALL_PEOPLE, context.query.get("personId"));
    if (!person) return new Reply(404, { message: "Not found." });
    return {
      person: { id: person.id, firstName: person.firstName, lastName: person.lastName, role: person.role },
      timezone: SCHOOL.timezone,
      from: context.query.get("from"),
      to: context.query.get("to"),
      entries: [],
      truncated: false,
    };
  }),
];
