// Domain types mirrored from the Prisma schema (subset used by the web UI).
import type { AdminProfile } from "@/lib/admin-areas";
import type { GradeNumbering } from "@/lib/grade-numbering";
import type { ExemptRule } from "@/lib/exemptions";

export type UserRole = "STUDENT" | "TEACHER" | "SCHOOL_ADMIN" | "GUARDIAN";
export type AbsenceReportType = "SICK" | "APPOINTMENT" | "OTHER";
/**
 * GUARDIAN_DECLINED: a guardian did not consent (Ledighetspolicy), so nobody decides it. WITHDRAWN: the person who filed it took it back
 * before it was decided (K6), so nobody decides that either.
 */
export type LeaveRequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "GUARDIAN_DECLINED" | "WITHDRAWN";
/** A room type the school owns and names itself. */
export interface RoomType {
  id: string;
  name: string;
  /** Present only for the six values that predate school-owned types. */
  legacyKey?: string | null;
  _count?: { rooms: number; subjects: number };
}
export type LessonStatus = "SCHEDULED" | "CANCELLED" | "COMPLETED" | "RESCHEDULED";
/**
 * Why a cancelled lesson was cancelled, as a category (CalendarLessons.cancelCause,
 * migration 20261009090000): publish writes the two closures, the cancel
 * endpoint what it is sent, MANUAL by default. Null on a lesson cancelled
 * before P3 with a note nobody can categorise. The free-text reason stays in
 * `note`.
 */
export type LessonCancelCause = "TEACHER_UNAVAILABLE" | "ROOM_UNAVAILABLE" | "MANUAL" | "EVENT";
/**
 * The causes a single cancel may send (the gateway's LESSON_CANCEL_CAUSES).
 * EVENT is written only by a bulk avbokning (Publicering, migration
 * 20261011103000), which says the day's name in the note; a lesson cancelled
 * one by one is the school's own or a closure's.
 */
export type SingleCancelCause = Exclude<LessonCancelCause, "EVENT">;
export type AttendanceStatus = "UNKNOWN" | "PRESENT" | "ABSENT" | "LATE" | "EXCUSED";
/**
 * GRADE_LEVEL is the one target that is not a row anywhere: there is no
 * "årskurs 5" to point at, so such a rule carries a year range instead of an
 * id. One rule covers a whole stage, and it also reaches a teaching group whose
 * own year is unset but whose members are in that stage — which a rule aimed at
 * a single group never could.
 */
export type ConstraintResource =
  | "TEACHER"
  | "ROOM"
  | "STUDENT_GROUP"
  | "GRADE_LEVEL";
export type ConstraintType = "UNAVAILABLE" | "PREFERRED_FREE" | "PREFERRED_BUSY";

export interface Profile {
  id: string;
  authId: string;
  schoolId: string;
  role: UserRole;
  firstName: string;
  lastName: string;
  email: string;
  studentGroupId: string | null;
  /**
   * An administrator's profile (Roller i skolan), null for everybody else.
   * Optional so a profile built without it (a test's fixture) reads as a
   * profile always did; an administrator without one is shown no area.
   */
  adminProfile?: AdminProfile | null;
  /** HR-läs: a schemaläggare or expedition who reads tjänst % and nedsättning. */
  hrRead?: boolean;
  /**
   * Users.teaches: an administrator who also teaches (Administratör som
   * lärare). Optional so a profile built without it reads as it always did,
   * and read strictly, `teaches === true`: a profile without the field is not
   * marked. The rights are the administrator's either way; the mark adds the
   * teacher's own pages (the menu group "Min undervisning").
   */
  teaches?: boolean;
  /**
   * The signed-in pupil has come of age (public."ofAge", 20270402090000): they file their own leave requests on /student. The
   * day itself is not read here. Absent or false for everybody else.
   */
  ofAge?: boolean;
}

/**
 * One of the login's schools, as GET /api/v1/me/schools lists it for the
 * switcher (Flera skolor per inloggning).
 */
export interface MySchool {
  schoolId: string;
  schoolName: string;
  role: UserRole;
  adminProfile: AdminProfile | null;
  /** Why this session may not enter the school (sso_required, …); null when it may. */
  closed: string | null;
  current: boolean;
  /**
   * Huvudman (20261212090000): set when the login reads this school as its
   * huvudman's läsare, with no row of its own there; the member's own name.
   * Null (or absent, from a gateway before it) for the login's own rows.
   */
  huvudman?: HuvudmanOfSchool | null;
}

/** Who a login reads a school for, as /me/schools names it. */
export interface HuvudmanOfSchool {
  id: string;
  name: string;
  role: "KOMMUNADMINISTRATOR" | "PLANERARE";
  memberId: string;
  firstName: string;
  lastName: string;
}

export interface School {
  id: string;
  name: string;
  slug: string;
  timezone: string;
}

export interface Subject {
  id: string;
  name: string;
  code: string | null;
  color: string | null;
  /** When set, the optimizer only places this subject in rooms of this type. */
  requiredRoomTypeId: string | null;
  /**
   * The Skolverket ämneskod this school subject feeds (NationalSubject.code),
   * or null for a subject outside the national timplan. A group code (NO, SO)
   * is legal: lågstadiet teaches NO as one subject.
   */
  nationalCode: string | null;
  /**
   * False for Mentorstid, Resurs and the like — time that must not join any
   * undervisningstid sum. The column is NOT NULL with default true.
   */
  countsTowardTimplan: boolean;
  /**
   * Tjänstefördelningens faktor (Skola24's "Faktor ämne"), 0,5..3, 1 = the
   * minutes as they are. Read only when the policy's loadModel is FACTOR.
   * Optional because a row read before staffing Fas 3 has none; absent is 1.
   */
  loadFactor?: number;
  /**
   * Ämnesfördelning, the subject's default for every timplanspost without its
   * own (TeachingRequirement.ownDistribution): at most this many lessons a
   * weekday, 1..20, and lesson days at least this many weekdays apart, 2..6 —
   * 2 is "inte dagar i följd". Null is no rule, which is every subject until a
   * school writes one. Optional because only useSubjects names the columns.
   */
  maxLessonsPerDay?: number | null;
  minDaysBetween?: number | null;
  /**
   * Placeringsregler, regel 1: the subject may not be a class's first / last
   * lesson of the day. A marking only; it does nothing until the school turns
   * the rule on (LunchSettings.placementEdgeMode). Optional because only
   * useSubjects names the columns, and an API from before the rule sends none.
   */
  notFirstInDay?: boolean;
  notLastInDay?: boolean;
  /**
   * Behörighet som i ett annat ämne: the school's subject whose teachers'
   * behörigheter this one uses ("SO WS" → "SO"), with the same årskurser, kind
   * and validity. Null is the subject's own behörighet, which is every subject
   * until a school says otherwise. One level: a source inherits from nobody.
   * Optional because only useSubjects names the columns, and an API from
   * before the field sends none.
   */
  qualificationSubjectId?: string | null;
}

// ---------------------------------------------------------------------------
// The national timplan — reference data, no schoolId, read-only for every role.
// Mirrors NationalTimplansResponse in src/resources/national-timplans.service.ts.
// ---------------------------------------------------------------------------

export type SchoolForm =
  | "GRUNDSKOLA"
  | "ANPASSAD_GRUNDSKOLA_AMNEN"
  | "ANPASSAD_GRUNDSKOLA_AMNESOMRADEN"
  | "SPECIALSKOLA"
  | "SAMESKOLA";

export type TimplanStage = "LAG" | "MELLAN" | "HOG" | "LAG_MELLAN";

export interface NationalSubject {
  code: string;
  /** Swedish, as the statute spells it. */
  name: string;
  /** BI/FY/KE -> NO, GE/HI/RE/SH -> SO; null for a flat subject or a group. */
  parentCode: string | null;
  isGroup: boolean;
}

export interface NationalTimplanEntry {
  subjectCode: string;
  stage: TimplanStage;
  hours: number;
  minimumHoursPerChild: number | null;
  protectedFromReduction: boolean;
}

export interface NationalTimplanVersion {
  id: string;
  code: string;
  sfs: string;
  title: string;
  schoolForm: SchoolForm;
  totalHours: number;
  skolansValHours: number | null;
  reductionCapPercent: number | null;
  appliesFromCohortTerm: string;
  /**
   * How the lydelse applies (migration 20261010130000): SFS 2023:945 to the
   * stadier a pupil had not finished when it came into force
   * (övergångsbestämmelse 3), SFS 2025:729 to the cohorts starting from its
   * term (övergångsbestämmelse 12). lib/timplan-cohorts.ts reads it.
   */
  appliesBy: "STAGES_NOT_COMPLETED" | "COHORTS_STARTING";
  supersededByCode: string | null;
  /** Empty for a lydelse whose fördelning is not published yet (SFS 2025:729). */
  entries: NationalTimplanEntry[];
}

export interface NationalTimplans {
  versions: NationalTimplanVersion[];
  subjects: NationalSubject[];
}

export interface Room {
  id: string;
  name: string;
  code: string | null;
  capacity: number | null;
  roomTypeId: string | null;
  /** Inclusive year range the room may host; null at either end means no limit. */
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  requiresApproval: boolean;
  /**
   * Where the room is, for the room optimisation: which building, and which
   * floor of it. Both optional and school-authored — a school that fills in
   * neither still gets its room changes counted, just not the stairs.
   *
   * The floor is only ever compared for equality, so it does not matter
   * whether a school calls its ground floor 0 or 1 as long as every room
   * agrees. Null means unknown, and an unknown floor never counts as a climb.
   */
  building: string | null;
  floor: number | null;
  /**
   * The skolområde the room stands on (Skolområden och restid): what the
   * restid between two lessons is measured between. Null is unknown, and no
   * travel is counted to or from the room.
   */
  siteId: string | null;
  /**
   * Placeringsregler, regel 3: the room may hold several groups at once, as
   * long as their pupils together fit its capacity. A marking only; it does
   * nothing until the school turns the rule on
   * (LunchSettings.placementSharedMode). Optional for a row read before it.
   */
  canBeShared?: boolean;
}

export type RoomBookingStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";

export interface RoomBooking {
  id: string;
  roomId: string;
  bookedById: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: RoomBookingStatus;
  decidedById: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
}

export interface AcademicYear {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  isActive: boolean;
  /**
   * The läsår this one was rolled from (2026/27 → 2027/28), or null for a
   * year created by hand. Written once, by the rollover, and held by the
   * database: a year has at most one successor, and the link is never
   * re-pointed (migration 20261007150000).
   */
  predecessorId: string | null;
  /**
   * The årskurs that left school when this year was rolled into: activation
   * calls a pupil whose class has no successor a graduate at or above it and
   * unplaced below it. A label only — nothing is moved on its account.
   */
  graduatingGradeLevel: number | null;
  /**
   * The numbering of the year's årskurser (20261126091000): NIOARIG today's,
   * TIOARIG the tioårig grundskola's from HT 2028. Written once. Absent from
   * a payload older than the column: read it as NIOARIG.
   */
  gradeNumbering?: GradeNumbering;
}

/**
 * What kind of non-teaching day a break is. Both mean "no lessons"; the
 * difference is only what the school calls it, and it is worth carrying because
 * "Studiedag" on a pupil's empty week answers a different question than "Lov".
 */
export type BreakKind = "HOLIDAY" | "STAFF_DAY";

/**
 * A named stretch of days the school is not teaching (SchoolBreaks).
 *
 * Both dates are INCLUSIVE — a one-day studiedag has startDate === endDate —
 * and both are the plain YYYY-MM-DD the DATE column holds, from either door:
 * Supabase renders it that way and the API cuts its own instant to match (see
 * src/resources/school-breaks.service.ts, toResponse). So these compare as
 * strings and go straight into an `<input type="date">`, exactly like a
 * requirement's period.
 *
 * The grade span is all-or-nothing: both null is the whole school, which is
 * what a lov almost always is. It is the same shape as an availability
 * constraint's GRADE_LEVEL range for the same reason — a year is a property of
 * a group's members, so there is no row to point at.
 *
 * Structurally this is lib/teaching-hours.ts's `ClosedRange`, which is why a
 * list of these can be handed to annualMinutes without mapping.
 */
export interface SchoolBreak {
  id: string;
  academicYearId: string;
  name: string;
  kind: BreakKind;
  startDate: string;
  endDate: string;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
}

/** A home class (7A) or a teaching group cutting across classes (Ma71). */
export type StudentGroupKind = "CLASS" | "TEACHING_GROUP";

export interface StudentGroup {
  id: string;
  academicYearId: string;
  name: string;
  kind: StudentGroupKind;
  gradeLevel: number | null;
  /** The class this group is a half of (Halvklasser, "Dela klassen"), or null. */
  halfOfId?: string | null;
  /** Last year's group this one continues (läsårsrullning), or null. */
  predecessorId?: string | null;
  /**
   * Ersättande grupper: the subject whose other lessons this teaching group's
   * members leave (SvA7 replaces Svenska), or null. lib/replacing-groups.ts.
   */
  replacesSubjectId?: string | null;
}

export interface Person {
  id: string;
  role: UserRole;
  firstName: string;
  lastName: string;
  /**
   * null for a pupil or a guardian the school added without an address (Personer utan e-postadress): in the lists, attendance and
   * timetable, with no login until an address is added and the person is invited. A gateway older than the web sends a string.
   */
  email: string | null;
  phone: string | null;
  isActive: boolean;
  /**
   * When the invitation email was last sent, or null for somebody who has
   * been added to the roster but never contacted. They cannot sign in until
   * an admin invites them.
   */
  invitedAt: string | null;
  studentGroupId: string | null;
  /**
   * Users.teaches (GET /users answers with it since the gateway's part 2): an
   * administrator who also teaches. Optional because a gateway older than the
   * web does not send it; `undefined` is false.
   */
  teaches?: boolean;
  /** The day a pupil is of age (PupilAdultDates, YYYY-MM-DD): GET /users answers an administrator with it. */
  adultFrom?: string | null;
  /** A pupil in no class whose first day is planned: the day (YYYY-MM-DD) and the class. Only where there is one. */
  start?: { date: string; className: string };
}

/** A parallel block of one läsår: "Språkval åk 7". Its posts carry its id. */
export interface TeachingBlock {
  id: string;
  academicYearId: string;
  name: string;
  /**
   * The block whose times this one takes (Dela i halvklass: the second
   * period's on the first's), or null. Read by both readers of the key
   * ["teachingBlocks", year], so whichever fills the cache has it.
   */
  sameTimesAsBlockId?: string | null;
}

export interface TeachingRequirement {
  id: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  /** Optional second teacher scheduled together with the lead (co-teaching). */
  coTeacherId: string | null;
  /** On a split row, the count of lessons; on every row, Σ of the parts' counts. */
  lessonsPerWeek: number;
  /** On a split row, the LONGEST lesson (what a frame or a rast must hold). */
  minutesPerLesson: number;
  /**
   * Lektionslängder: one entry per lesson, longest first, when the lessons are
   * NOT all one length — {80,40} is "1 × 80 + 1 × 40". Empty on every uniform
   * row (the column's default, and the only form a uniform row is stored in).
   * Optional because only useRequirements names the column; a row from
   * anywhere else is uniform as far as it can tell. Every reader of a row's
   * MINUTES reads them through lib/lesson-lengths.ts weeklyMinutesOf, never as
   * lessonsPerWeek × minutesPerLesson.
   */
  lessonLengths?: number[];
  /**
   * Minutes the PUPILS are occupied before the lesson and after it — ombyte
   * before idrotten, dusch and ombyte after it. 0..60, and 0 for every subject
   * that needs none, which is nearly all of them.
   *
   * OUTSIDE the lesson, not part of it: 60 minutes of teaching with 10 before
   * and 20 after occupies the class for 90 and is still 60 minutes of
   * teaching, so `minutesPerLesson` keeps its number and so does every hour
   * figure derived from it (lib/teaching-hours.ts reads neither of these).
   *
   * And only the pupils. The teacher may take the slot on either side and the
   * sal stands empty while the class is in the omklädningsrummet — which is
   * why lib/conflicts.ts widens the group arm alone and leaves TEACHER and
   * ROOM on the teaching span.
   */
  minutesBefore: number;
  minutesAfter: number;
  /**
   * How much of the row each teacher is CHARGED in tjänstefördelningen, 0..200
   * and 100 for nearly every row — Skola24's "Justera längd för lärare (%)".
   *
   * A charge, not a length: 50 on a co-teacher who is in the room for every
   * minute of a lesson says the school counts half of that time against their
   * post, and the lesson, the pupils' hours and the grid are untouched. Neither
   * number reaches the schedule engine (ai-engine-contract.spec.ts).
   */
  teacherLoadPercent: number;
  coTeacherLoadPercent: number;
  /**
   * Ämnesfördelning of this row's own. False — the default — follows the
   * subject's rule and carries no numbers; true makes the two numbers this
   * row's whole rule, null in either meaning none, so a row can have no limit
   * although its subject has one. See lib/subject-distribution.ts. Optional
   * because only useRequirements names the columns; absent is false.
   */
  ownDistribution?: boolean;
  maxLessonsPerDay?: number | null;
  minDaysBetween?: number | null;
  /**
   * Parallella block: the block this post runs in, whose posts the generator
   * places at the same times, or null. Optional because only useRequirements
   * names the column; absent is no block. A post in a block has the lessons
   * and weeks of the rest of it (the database refuses anything else, 409
   * BLOCK_MEMBERS_DIFFER), so the dialog says so before a save does.
   */
  blockId?: string | null;
  /**
   * Which weeks the subject is read over
 — said once on the requirement and
   * inherited by every lesson generated from it, rather than corrected lesson
   * by lesson in the master timetable afterwards.
   */
  recurrence: LessonRecurrence;
  /**
   * YYYY-MM-DD, or null for the academic year's own boundary.
   *
   * Date-only from BOTH doors now. Supabase always rendered the DATE column
   * this way; the POST/PATCH response from NestJS used to send the same field
   * as "2027-01-11T00:00:00.000Z", so the shape of a requirement depended on
   * whether you had just saved it or just reloaded. The instant is cut at its
   * source (src/resources/teaching-requirements.service.ts, toResponse) rather
   * than here — see that comment for why the server and not the client.
   *
   * Consumers may therefore compare these as strings, which lib/teaching-hours.ts
   * and lib/ics.ts both do, and hand them straight to an `<input type="date">`.
   */
  startDate: string | null;
  endDate: string | null;
  /**
   * Delade lektioner: the lessons other teachers take. NOT a column of the
   * row PostgREST answers — the shares are read through the gateway
   * (useRequirementShares) and present only where a page merged them in.
   */
  shares?: import("@/lib/lesson-shares").LessonShare[];
}

export interface AvailabilityConstraint {
  id: string;
  resourceType: ConstraintResource;
  userId: string | null;
  roomId: string | null;
  studentGroupId: string | null;
  /** Inclusive year range for a GRADE_LEVEL rule; null at an open end. */
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  dayOfWeek: number | null;
  date: string | null;
  startTime: string;
  endTime: string;
  type: ConstraintType;
  reason: string | null;
}

/**
 * A ramtid: the hours one stage of the school may be taught in.
 *
 * Re-exported from lib/frame-times.ts, which owns the shape because it owns the
 * rules that read it — the intersection, the overlap match, the closed day. A
 * second declaration here would be a second thing to keep in step.
 */
export type { FrameTime } from "@/lib/frame-times";

/**
 * A lunchsittning: the window one stage of the school may eat in.
 *
 * Re-exported from lib/lunch-servings.ts, which owns the shape because it owns
 * the rules that read it — the union across spans and the weekday shadow.
 */
export type { LunchServing } from "@/lib/lunch-servings";
export type { Rast } from "@/lib/rasts";

/**
 * A teacher's own working time: the lunch they are owed and the night between
 * two teaching days.
 *
 * Re-exported from lib/teacher-work-rules.ts, which owns the shape because it
 * owns the rules that read it — the all-or-nothing lunch trio, the bounds and
 * what an empty field means. Unlike every other per-teacher row in this file it
 * is something the school OWES the teacher rather than an hour the teacher
 * closes, which is why it is not an AvailabilityConstraint.
 */
export type { TeacherWorkRule } from "@/lib/teacher-work-rules";

/** A published rast as PostgREST returns it. */
export interface CalendarRast {
  id: string;
  studentGroupId: string;
  name: string;
  /** YYYY-MM-DD */
  date: string;
  startsAt: string;
  endsAt: string;
}

/** WISH pays a price; LOCK forbids everywhere else. */
export type { RoomRuleKind } from "@/lib/queries";

/**
 * The lunch the solver gave one group on one weekday.
 *
 * Distinct from a LunchServing, which is the WINDOW a school declared. This is
 * the placement inside it, and the reason both exist is that the school writes
 * one and the solver writes the other.
 */
/** A dated meal, as publish materialised it. */
export interface CalendarLunch {
  id: string;
  studentGroupId: string;
  /** YYYY-MM-DD */
  date: string;
  startsAt: string;
  endsAt: string;
}

export interface LunchSitting {
  id: string;
  studentGroupId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  headcount: number;
  /**
   * Whether the SOLVER wrote this row. False for a meal the school placed by
   * hand in the Grundschema — which the next run keeps, and pins where it is.
   */
  isGenerated: boolean;
  /**
   * The weeks the meal holds, YYYY-MM-DD: a Monday and a Sunday, null for the
   * läsår's own first and last day. Null and null is the whole läsår, which is
   * every meal a school has until a class eats at another time in another part
   * of the year (20270209090000).
   */
  startDate: string | null;
  endDate: string | null;
}

/**
 * The school's lunch rules and the size of its dining hall — one row, so the
 * hooks read and write it as a single value rather than a collection.
 *
 * These used to live in one administrator's browser under
 * `schemapro.scheduleRules`, which meant a colleague pressing "generera" ran
 * under different rules and nothing anywhere said so.
 */
export interface LunchSettings {
  id: string;
  lunchEnabled: boolean;
  /**
   * HH:MM. The API serialises the `@db.Time` column rather than passing the row
   * through — Prisma reads one as a `Date` at 1970-01-01, and the endpoint used
   * to send "1970-01-01T11:00:00.000Z" under this very field. The comment here
   * said HH:MM:SS, which it never was.
   */
  lunchStartTime: string;
  lunchEndTime: string;
  lunchMinutes: number;
  /** Null means the school has no seat limit worth modelling. */
  diningSeats: number | null;
  maxLessonsPerDayPerGroup: number | null;
  /**
   * Restid i generatorn: the generator keeps the walk between the school's
   * skolområden. Off by default; the sites and the walks themselves are set
   * on the rooms page. Optional because an API from before the switch sends
   * no such field, which reads as the rule it then is: off.
   */
  generatorKeepsTravelTime?: boolean;
  /**
   * Elevernas håltimmar: the generator keeps the pupils' idle time between
   * their lessons down, counted as the Håltimmar page counts it. Off by
   * default; optional for an API from before the switch, read as off.
   */
  generatorKeepsPupilGapsDown?: boolean;
  /**
   * Sammanhängande undervisning: the generator TRIES to keep each teacher's
   * limit on teaching in a row (set on the teacher's post), weighed against the
   * rest of the week and never at the price of a refusal. Off by default; optional
   * for an API from before the switch, read as off. A hand edit and the
   * Vikarietavlan keep the limit whatever this says.
   */
  generatorKeepsConsecutiveTeaching?: boolean;
  /**
   * Bästa möjliga schema: Schemaförslag may lay a week with some of the
   * school's own rules broken when no week keeps them all, and says which gave
   * way (a candidate's `deviations`). The list that may give way is short
   * (a teacher's daily cap and days, the subject distribution, a room lock);
   * a double booking, the frame times and the walk between sites never do
   * (optimization-engine/app/solver/relaxation.py). Off by default; optional
   * for an API from before the switch, read as off.
   */
  generatorBestEffort?: boolean;
  /**
   * Placeringsregler. Three rules, each Av / Mjuk / Hård (OFF is the default
   * and sends the generator nothing). A weight, 1..1000, counts only while the
   * rule is SOFT; it is kept while the rule is off so a school does not lose
   * it by switching. All optional: an API from before the rules sends none,
   * which reads as the rule it then is, off.
   */
  placementEdgeMode?: PlacementRuleMode;
  placementEdgeWeight?: number;
  placementPlacesMode?: PlacementRuleMode;
  placementPlacesWeight?: number;
  placementSharedMode?: PlacementRuleMode;
  placementSharedWeight?: number;
  /**
   * Regel 2, the most DIFFERENT rooms and the most different buildings a day
   * for a class and for a teacher: 1..20, 1 meaning a single one all day, null
   * no limit. How many are visited, not in what order: A–B–A is two.
   */
  maxClassRoomsPerDay?: number | null;
  maxTeacherRoomsPerDay?: number | null;
  maxClassBuildingsPerDay?: number | null;
  maxTeacherBuildingsPerDay?: number | null;
}

/** Av, Mjuk (a wish with a weight) or Hård (a requirement). */
export type PlacementRuleMode = "OFF" | "SOFT" | "HARD";

export type LessonRecurrence = "ALL_WEEKS" | "ODD_WEEKS" | "EVEN_WEEKS";

export interface MasterLesson {
  id: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  /** Optional second teacher (co-teaching); published as ASSISTANT. */
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  /** Locked lessons survive regeneration and are pinned on the grid. */
  isLocked: boolean;
  /**
   * Set aside on the tray. Occupies nothing — not on the grid, not in a clash
   * check, not published — and keeps its day and time only as a memory of
   * where it was, so it can be put back.
   */
  isParked: boolean;
  /** Written by Generera from a förläggning: changed in Förlägg i veckan and never here. Absent reads as false. */
  fromPlacement?: boolean;
  /** Laid by Generera (true) or made by hand (false): with the lock it says whether the next run keeps the lesson (lib/motor-owner.ts). Absent: not read. */
  isGenerated?: boolean;
  /**
   * Undantag med flit: the rules of the board the lesson stands against on purpose, by name, for the time it was given for. An administrator
   * gave it by answering "Lägg ändå"; it locks the lesson and ends when the lesson's time, lock or place changes. Absent or empty is none.
   */
  exemptFrom?: ExemptRule[];
  /** Which weeks the lesson runs; ISO week parity, not a count from the start. */
  recurrence: LessonRecurrence;
  /** YYYY-MM-DD, or null for the academic year's own boundary. */
  startDate: string | null;
  endDate: string | null;
  /** Additional classes attending (beyond the primary group). */
  extraGroupIds: string[];
  /** Individual participating students (electives across classes). */
  studentIds: string[];
}

export interface CalendarLessonRow {
  id: string;
  subjectId: string;
  studentGroupId: string;
  roomId: string | null;
  date: string;
  startsAt: string;
  endsAt: string;
  status: LessonStatus;
  note: string | null;
}

export interface AttendanceRecordRow {
  id: string;
  calendarLessonId: string;
  studentId: string;
  status: AttendanceStatus;
  recordedAt: string | null;
  note: string | null;
}

export interface GuardianLink {
  id: string;
  guardianId: string;
  studentId: string;
}

export interface AbsenceReport {
  id: string;
  studentId: string;
  /** Null on a report that names no reporter. */
  reportedById: string | null;
  date: string;
  startTime: string | null;
  endTime: string | null;
  type: AbsenceReportType;
  note: string | null;
  createdAt: string;
  /** The gateway's own withdrawal rule, in the school's day; absent from a gateway older than the field. */
  removable?: boolean;
  /** To a guardian or a pupil: the report is not in their own name and is no granted leave. */
  byOther?: boolean;
  /** To the school only: whom the report is about, and who made it. */
  pupil?: { firstName: string; lastName: string; className: string | null; protectedIdentity: boolean };
  reporter?: { kind: "SCHOOL" | "GUARDIAN" | "PUPIL" | "LEAVE" | "UNKNOWN"; name: string | null };
}

export interface LeaveRequest {
  id: string;
  studentId: string;
  /** Null on a request that names no requester. */
  requestedById: string | null;
  startDate: string;
  endDate: string;
  reason: string;
  status: LeaveRequestStatus;
  decidedById: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  /** MENTOR or ADMIN once decided (20261023091000); null before, and for older decisions. */
  decidedAs: "MENTOR" | "ADMIN" | null;
  createdAt: string;
  /** Filed closer to its first day than the school's minimum, and let in (Ledighetspolicy). */
  shortNotice: boolean;
  /** The temporary contact during the leave, for the family that wrote it, rektor and the deciding mentor. */
  contact: LeaveContact | null;
  consent: LeaveConsent;
  /** The pupil, and who asked and decided, as row security lets the reader know them; absent from a gateway older than the fields. */
  student?: { id: string; name: string; className: string | null };
  requestedBy?: string | null;
  decidedByName?: string | null;
}

/** What the school asks of a leave request (GET /api/v1/leave-policy, Ledighetspolicy). Off as delivered. */
export interface LeavePolicy {
  requireAllGuardians: boolean;
  /** 1..90 calendar days before the first day; null is no minimum. */
  minDaysAhead: number | null;
  /** What a later request meets: refused by the form, or flagged for whoever decides. */
  shortNotice: "REFUSE" | "FLAG";
  contact: "OFF" | "OPTIONAL" | "REQUIRED";
}

/** A third party's details, written by the family: name, phone and relation to the child. */
export interface LeaveContact {
  name: string;
  phone: string;
  relation: string;
}

/** Where a request stands with the guardians' consent, as the reader may know it. */
export interface LeaveConsent {
  /** The school asked every guardian when the request was filed. */
  required: boolean;
  /** WAITING: somebody who can still answer has not. */
  state: "NOT_REQUIRED" | "WAITING" | "GIVEN" | "REFUSED";
  /** The signed-in guardian's own part; NOT_ASKED for anybody else and for the guardian who applied. */
  mine: "NOT_ASKED" | "WAITING" | "GIVEN" | "REFUSED" | "ENDED";
  /** How many were asked, have consented and still wait: staff only, never who. Null for a family. */
  asked: number | null;
  given: number | null;
  waiting: number | null;
}

// ---------------------------------------------------------------------------
// Tjänstefördelning (src/staffing). Three school-owned tables and the enums
// they share; the computed report's shape lives in lib/teacher-load.ts, which
// owns the arithmetic that produces it.
// ---------------------------------------------------------------------------

/** OFF says nothing, WARN flags, REFUSE is a 409 at the write — Fas 2 for the last. */
export type StaffingCheckMode = "OFF" | "WARN" | "REFUSE";
/** MINUTES is the base model; FACTOR enables per-subject weights in Fas 3. */
export type StaffingLoadModel = "MINUTES" | "FACTOR";
/** Ferietjänst (Bilaga M) or semestertjänst (40 h weeks all year). */
export type TeacherContractKind = "FERIE" | "SEMESTER";

/**
 * Anställningsform as SCB's Pedagogisk personal asks it (AnstForm T or V,
 * migration 20261111090000). Tjänstledig is no form but the post on SCB's
 * mätdatum, which the SCB file reads from the nedsättning.
 */
export type TeacherEmploymentForm = "TILLSVIDARE" | "VISSTID";
/**
 * Legitimerad och behörig, behörig utan legitimation, or får undervisa enligt
 * rektors beslut. Never defaulted: which of the three a teacher holds is a fact
 * about a person, stated by the school.
 */
export type TeacherQualificationKind = "LEGITIMATION" | "BEHORIG" | "TILLATEN";
/**
 * Whether a schema may be generated while a timplanspost has no teacher. Two
 * values, not the check modes' three: a generation starts or it does not.
 */
export type UnstaffedGenerationMode = "ALLOW" | "REFUSE";

/**
 * One row per school, like LunchSettings. The riktmärke is the one field with
 * no default: null means the school has not chosen a weekly teaching measure
 * and every teacher reads NO_TARGET.
 */
export interface StaffingPolicy {
  id: string;
  fullTimeTeachingMinutesPerWeek: number | null;
  fullTimeRegulatedHoursPerYear: number;
  fullTimeAnnualHours: number;
  workDaysPerYear: number;
  /** One decimal; the API sends it as a number. */
  semesterHoursPerWeek: number;
  qualificationMode: StaffingCheckMode;
  overAllocationMode: StaffingCheckMode;
  /**
   * What a write over the ordinance's highest level of teaching time may do (SFS 2026:1487 3 §, migration 20270301090000).
   * Optional for a gateway older than the column, which reads as WARN.
   */
  assignmentScopeMode?: StaffingCheckMode;
  overAllocationTolerancePercent: number;
  loadModel: StaffingLoadModel;
  unstaffedGeneration: UnstaffedGenerationMode;
  /**
   * Whether /ss12000/v1/duties carries dutyPercent (and a ferietjänst's
   * hoursPerYear). Off by default; optional for a gateway older than Fas 3.
   */
  shareEmploymentWithIntegrations?: boolean;
}

/** A teacher's post for ONE läsår; percentages carry up to three decimals. */
export interface TeacherEmployment {
  id: string;
  userId: string;
  academicYearId: string;
  /**
   * Tjänstgöringsgrad and nedsättning: null, with hrHidden, for an
   * administrator who neither decides nor has HR-läs (Roller i skolan). The
   * note goes with them.
   */
  employmentPercent: number | null;
  reductionPercent: number | null;
  contractKind: TeacherContractKind;
  /** The teacher's own riktmärke, overriding the policy's derivation. Null: derive. */
  teachingTargetMinutesPerWeek: number | null;
  /** Lärarsignatur, 1..8 characters, unique per school and year where set. */
  signature: string | null;
  note: string | null;
  /**
   * Löne-id (20270206090000): the payroll system's own number for the
   * anställning, which the löneunderlag's Löne-id column carries. HR data:
   * null, with hrHidden, for a reader without HR-läs. Absent from a gateway
   * before it.
   */
  payrollNumber?: string | null;
  /** True when the gateway left tjänst % and nedsättning out for this reader. */
  hrHidden?: true;
  /**
   * SCB's three (migration 20261111090000): the anställningsform, and the
   * share of the post the förstelärare and lektor karriärtjänster take, whole
   * per cent. Null: not said. Absent from a gateway before them.
   */
  employmentForm?: TeacherEmploymentForm | null;
  firstTeacherPercent?: number | null;
  lecturerPercent?: number | null;
  /**
   * Undervisningsdagar per vecka, deltid in days (migration 20261123090000):
   * the most weekdays with teaching the post allows, 1..6, hard for the
   * generator; null for no limit. HR data like the percentages: null for a
   * reader the gateway hides them from (hrHidden), so the web never tells a
   * hidden limit from none and shows neither. Absent from a gateway before it.
   */
  maxTeachingDaysPerWeek?: number | null;
  /**
   * Sammanhängande undervisning (migration 20261218090000): the most minutes
   * of teaching in a row (30..480) and the free minutes that end a stretch
   * (5..120), both or neither, on the five-minute grid. NOT HARD: the
   * generator tries (where the school has switched it on), a hand edit is
   * warned about and the Vikarietavlan never proposes a cover that would break
   * it. HR data like the days: both null for a reader the gateway hides them
   * from (hrHidden), so the web never tells a hidden limit from none and shows
   * neither. Absent from a gateway before it.
   */
  maxConsecutiveTeachingMinutes?: number | null;
  consecutiveBreakMinutes?: number | null;
  /**
   * The post from a date (migration 20261022120000), by Från. Absent from a
   * gateway before it; empty for a post that is the same all year, and for a
   * reader the percentages are hidden from (hrHidden): when and how a post
   * changes is HR data like the percentages.
   */
  periods?: TeacherEmploymentPeriod[];
}

/**
 * A stretch of a post with other figures: "80 % från 1 november". Overrides
 * the post on the days it covers; periods of one post never overlap.
 */
export interface TeacherEmploymentPeriod {
  id: string;
  employmentId: string;
  /** Från, yyyy-mm-dd inclusive. */
  validFrom: string;
  /** Till, yyyy-mm-dd inclusive; null = the läsår's last day. */
  validTo: string | null;
  employmentPercent: number;
  reductionPercent: number;
  /** Own riktmärke for the period; null = derived from the school's. */
  teachingTargetMinutesPerWeek: number | null;
}

/** One behörighet per (teacher, subject): an inclusive grade span and a kind. */
export interface TeacherQualification {
  id: string;
  userId: string;
  subjectId: string;
  minGradeLevel: number;
  maxGradeLevel: number;
  kind: TeacherQualificationKind;
  /** yyyy-mm-dd or null — tidsbegränsad legitimation. */
  validFrom: string | null;
  validTo: string | null;
  note: string | null;
  /**
   * Only on a row GET /teacher-qualifications?inherited=true derives, and only
   * on one: the subject whose stored row this is a copy of, `subjectId` being
   * the subject that uses it. Such a row is never one to save.
   */
  viaSubjectId?: string;
}

/** What an övrigt uppdrag is, as the gateway's TeacherDutyKind enum names it. */
export type TeacherDutyKind =
  | "MENTORSKAP"
  | "AMNESANSVAR"
  | "FORSTELARARE"
  | "RASTVAKT"
  | "PEDAGOGISK_LUNCH"
  | "APT_KONFERENS"
  | "VFU_HANDLEDNING"
  | "APL"
  | "ANNAT";

/** The weekly time an uppdrag keeps free in the schema; HH:MM. */
export interface TeacherDutySlot {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

/**
 * An uppdrag for one teacher and one läsår — mentorskap 7B, APT, rastvakt.
 *
 * `slots` are its fixed weekly times, Monday first, read back from the
 * UNAVAILABLE constraints the gateway writes in the same transaction (one
 * link each, migration 20261017090000); the client never names a
 * constraint. `validFrom`/`validTo` are its Från and Till, yyyy-mm-dd, null
 * for the läsår's own bound. `blockedSlot` (the first time) is the field
 * the web before 20261017090000 read, still served; nothing here reads it.
 */
export interface TeacherDuty {
  id: string;
  userId: string;
  academicYearId: string;
  kind: TeacherDutyKind;
  label: string;
  minutesPerWeek: number;
  /** Counted toward the teaching target (resurstid a school chooses to count). */
  countsAsTeaching: boolean;
  subjectId: string | null;
  studentGroupId: string | null;
  validFrom: string | null;
  validTo: string | null;
  slots: TeacherDutySlot[];
  blockedSlot?: TeacherDutySlot | null;
  note: string | null;
}

/**
 * One finding a staffing write came back with: a code from the engine
 * catalogue and the values its sentence is written from. WARN mode returns
 * these beside the saved row; REFUSE mode returns the same code and params
 * in a 409 instead.
 */
export interface StaffingWarning {
  code: string;
  params: Record<string, string | number>;
}

/** One person who could take a timplanspost, from GET /staffing/suggest-teachers. */
export interface TeacherCandidate {
  userId: string;
  qualificationKind: TeacherQualificationKind | null;
  teachesSubjectAlready: boolean;
  teachesGroupAlready: boolean;
  currentlyAssigned: boolean;
  /** target − counted after taking the row; null without a target. */
  remainingMinutesPerWeek: number | null;
  /** Taking the row would pass target × (1 + tolerance). */
  wouldExceed: boolean;
  status: "UNDER" | "OK" | "OVER" | "NO_TARGET";
  /**
   * Taught (or co-taught) this subject to the group's predecessor last läsår
   * (staffing Fas 5). Ranked after behörighet and before teachesGroupAlready.
   */
  taughtLastYear: boolean;
}

export interface TeacherSuggestions {
  requirementId: string;
  subjectId: string;
  studentGroupId: string;
  gradeSpan: { min: number; max: number } | null;
  teacherMinutesPerWeek: number;
  /** Delade lektioner: ranked for the row's teacherless share of this length, not its lead. */
  share?: { minutes: number };
  qualificationsRecorded: boolean;
  /** The group's predecessor and its läsår, or null without one (or without a row in the subject). */
  lastYear: { groupName: string; yearName: string } | null;
  /** Ranked: qualification, taught the group last year, teaches the group, room left. */
  candidates: TeacherCandidate[];
}

// ---------------------------------------------------------------------------
// Läsårsrullning (src/year-rollover)
//
// The answers of POST /academic-years/:id/rollover/preview and
// /activation/preview, as the gateway's planners shape them
// (src/year-rollover/rollover-plan.ts, RolloverPlan without `writes`, and
// activation-plan.ts, ActivationPlan without `writes`). Codes are English
// tokens the web translates (years.problems.*, years.reasons.*); names of
// groups, subjects and years arrive as written; pupils and teachers arrive
// as ids only, and the page names them from usePeople.
// ---------------------------------------------------------------------------

export type RolloverOutcomeCode = "PROMOTE" | "CARRY" | "SKIP" | "GRADUATE" | "INTAKE";

export interface RolloverProblem {
  code: string;
  blocking: boolean;
  params: Record<string, string | number | string[]>;
}

export interface RolloverPlannedGroup {
  sourceGroupId: string;
  sourceName: string;
  kind: StudentGroupKind;
  sourceGradeLevel: number | null;
  outcome: RolloverOutcomeCode;
  targetName: string | null;
  targetGradeLevel: number | null;
  /** INTAKE: the new class opened beside the promotion, same name and grade. */
  intakeName: string | null;
  nameStatus: string | null;
  noGrade: boolean;
  error: string | null;
  collision: boolean;
  caseCollision: boolean;
  homePupils: number;
  membersCopied: number;
  membersExcluded: { graduating: number; noSuccessor: number };
  membersStranded: number;
  requirementsCarried: number;
  volumeFindings: { subjectId: string; subjectName: string; carried: number; planned: number }[];
  volumePlanName: string | null;
}

/**
 * One årskurs of the new year's timplan per årskurs, and why it follows that
 * plan: CARRIED from the grade a class moves up from (a draft stays a draft),
 * DEFAULT (no cohort moves in: the newest decided plan for the lydelse the
 * entering cohort started under), or KEPT (no decided plan covers the grade,
 * so it keeps this year's). Every grade of the new year has a plan.
 */
export interface RolloverPlannedTimplan {
  gradeLevel: number;
  reason: "CARRIED" | "DEFAULT" | "KEPT";
  fromGradeLevel: number | null;
  localTimplanId: string;
  planName: string;
  planStatus: "DRAFT" | "DECIDED";
  /** DEFAULT: a later-decided plan skipped because its lydelse applies only to later cohorts. */
  laterPlan: { name: string; appliesFromCohortTerm: string } | null;
}

export interface RolloverRequirementRow {
  sourceRequirementId: string;
  subjectName: string;
  groupName: string;
}

export interface RolloverPreview {
  source: { id: string; name: string; startDate: string; endDate: string };
  target: {
    name: string;
    startDate: string;
    endDate: string;
    dateShiftDays: number;
    crossesIsoWeek53: boolean;
  };
  graduatingGradeLevel: number | null;
  graduatingGradeSource: "REQUEST" | "TIMPLAN" | "CLASSES" | "NONE";
  graduatingGradeConflict: { timplan: number[]; classes: number | null } | null;
  groups: RolloverPlannedGroup[];
  requirements: {
    carried: number;
    notCarried: number;
    periodShifted: number;
    periodBoundAnchored: number;
    periodDropped: (RolloverRequirementRow & { startDate: string | null; endDate: string | null })[];
    teachersCleared: (RolloverRequirementRow & {
      role: "TEACHER" | "CO_TEACHER";
      teacherId: string;
      reason: "INACTIVE" | "SAME_TEACHER_TWICE" | "NOT_QUALIFIED";
    })[];
    qualificationWarnings: (RolloverRequirementRow & {
      role: "TEACHER" | "CO_TEACHER";
      teacherId: string;
      grades: string;
    })[];
    oddEvenRows: number;
  };
  breaks: {
    sourceBreakId: string;
    name: string;
    startDate: string;
    endDate: string;
    proposedStart: string | null;
    proposedEnd: string | null;
    anchor: "CHRISTMAS" | "EASTER" | "FIXED_DATE" | "ISO_WEEK" | "NONE";
    fits: boolean;
    selected: boolean;
    startDateToWrite: string | null;
    endDateToWrite: string | null;
  }[];
  classRules: {
    sourceConstraintId: string;
    sourceGroupName: string;
    targetGroupName: string;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
    stageChange: boolean;
  }[];
  timplans: RolloverPlannedTimplan[];
  /** What carrying tjänster and uppdrag would do (staffing Fas 5); null without carryStaffing. */
  staffing: StaffingCarryPreview | null;
  /**
   * The rollover into HT 2028 (SFS 2025:729) and whether it renumbers: the
   * wizard names next year's groups with the same step. Null for every other
   * rollover; absent from a gateway before the tioårig grundskola.
   */
  reform2028?: { renumbers: boolean; numbering: GradeNumbering } | null;
  skipped: { model: string; reason: string; count: number | null }[];
  problems: RolloverProblem[];
  blocking: boolean;
  planHash: string;
}

/** The request of both rollover calls; execute adds G (required) and planHash. */
export interface RolloverOptions {
  name: string;
  startDate: string;
  endDate: string;
  graduatingGradeLevel?: number;
  groups?: { sourceGroupId: string; outcome?: "PROMOTE" | "CARRY" | "SKIP" | "INTAKE"; name?: string }[];
  carryTeachingGroups?: boolean;
  carryTeachingGroupMembers?: boolean;
  keepTeachers?: boolean;
  carryClassRules?: boolean;
  /** Ta med tjänster och uppdrag. The server reads an absent field as false; the wizard always sends it. */
  carryStaffing?: boolean;
  /** Into HT 2028: true renumbers into the tioårig numbering, false keeps it; absent lets the source year decide. */
  renumber2028?: boolean;
  breaks?: { sourceBreakId: string; startDate?: string; endDate?: string }[];
}

export interface RolloverResult {
  academicYear: AcademicYear;
  counts: {
    groups: number;
    members: number;
    requirements: number;
    breaks: number;
    classRules: number;
    timplans: number;
  };
  /** Tjänster, uppdrag and their new slots; null for a rollover without carryStaffing. */
  staffing: StaffingCarryCounts | null;
  planHash: string;
}

// ---------------------------------------------------------------------------
// Tjänster och uppdrag till nästa läsår (staffing Fas 5)
//
// The gateway's StaffingCarryPreview (src/year-rollover/rollover-staffing.ts):
// the same shape inside the rollover's preview and in the carry into an
// already rolled year (POST /academic-years/:id/staffing-rollover/preview).
// Teachers arrive as ids; the pages name them from usePeople.
// ---------------------------------------------------------------------------

interface StaffingDutyRef {
  sourceDutyId: string;
  userId: string;
  kind: TeacherDutyKind;
  label: string;
}

export interface StaffingCarryPreview {
  employments: {
    carried: number;
    /** A nedsättning carried: often agreed for one year only. */
    withReduction: string[];
    /** A per-teacher riktmärke carried, likewise. */
    withTargetOverride: string[];
    /**
     * Undervisningsdagar per vecka carried, likewise — and a hard rule the
     * generator refuses weeks over. HR data, in a preview shown to deciders
     * only (absent from an older gateway).
     */
    withDayLimit?: string[];
    /**
     * The limit on teaching in a row (Sammanhängande undervisning) carried,
     * likewise: it is set on the post and rolls with it. HR data, in a preview
     * shown to deciders only (absent from an older gateway).
     */
    withStretchLimit?: string[];
    notCarried: { userId: string; reason: "INACTIVE" | "NOT_STAFF" | "ALREADY_PRESENT" }[];
    signaturesDropped: { userId: string; signature: string }[];
    /** A period with no Till ran to the year's end: its figures are the carried post (absent from an older gateway). */
    fromPeriod?: { userId: string; validFrom: string }[];
    /** A post whose periods had a Till: they ended with the year and are not carried. */
    periodsEnded?: { userId: string; periods: number }[];
  };
  duties: {
    carried: number;
    slots: number;
    followedGroup: number;
    relabelled: { sourceDutyId: string; userId: string; from: string; to: string }[];
    groupDropped: (StaffingDutyRef & { groupName: string | null })[];
    slotDropped: (StaffingDutyRef & { reason: "OFF_GRID" })[];
    /** A carried uppdrag that started during the source year: it runs the whole new year. */
    fromCleared?: (StaffingDutyRef & { validFrom: string })[];
    overlapsTargetDuty: (StaffingDutyRef & { targetDutyId: string })[];
    successorHasMentor: (StaffingDutyRef & { groupName: string })[];
    notCarried: (StaffingDutyRef & {
      groupName: string | null;
      reason:
        | "GROUP_LEAVES"
        | "TEACHER_NOT_CARRIED"
        | "TEACHER_ALREADY_SET_UP"
        | "ALREADY_PRESENT"
        | "ENDS_BEFORE_YEAR";
    })[];
  };
  /** Per teacher, sorted by userId. */
  teachers: {
    userId: string;
    employment: "CARRIED" | "ALREADY_PRESENT" | "NOT_CARRIED" | "NONE";
    duties: number;
    dutyMinutesPerWeek: number;
  }[];
}

export interface StaffingCarryCounts {
  employments: number;
  duties: number;
  dutySlots: number;
}

/** POST /academic-years/:id/staffing-rollover/preview — `:id` is the TARGET year. */
export type StaffingRolloverPreview = StaffingCarryPreview & {
  source: { id: string; name: string };
  target: { id: string; name: string };
  problems: RolloverProblem[];
  blocking: false;
  planHash: string;
};

export interface StaffingRolloverResult {
  targetYearId: string;
  counts: StaffingCarryCounts;
  planHash: string;
}

export interface ActivationProblem {
  code: "YEAR_ACTIVATION_TOO_EARLY" | "YEAR_IS_SUPERSEDED" | "MEMBERSHIPS_OUT_OF_DATE";
  /** MEMBERSHIPS_OUT_OF_DATE is a notice; the other two refuse the activation. */
  blocking: boolean;
  params: Record<string, string | number>;
}

export interface ActivationPreview {
  year: { id: string; name: string; isActive: boolean };
  currentlyActive: { id: string; name: string } | null;
  chain: { id: string; name: string; endDate: string }[];
  /** With the pupils' ids (no names), so an active year's stragglers can be named. */
  moves: {
    fromGroupId: string;
    fromGroupName: string;
    toGroupId: string;
    toGroupName: string;
    count: number;
    studentIds: string[];
  }[];
  graduates: { count: number; studentIds: string[] };
  unplaced: {
    count: number;
    studentIds: string[];
    pupils: { studentId: string; fromGroupId: string; reason: "NO_SUCCESSOR" | "SUCCESSOR_NOT_A_CLASS" }[];
  };
  alreadyInYear: number;
  inLaterYear: number;
  otherOrNone: number;
  inactiveUntouched: number;
  /** Planned class changes and ends that wait; the class changes are not made once this year is active. */
  plannedChanges?: { classChanges: number; ends: number };
  problems: ActivationProblem[];
  blocking: boolean;
  planHash: string;
}

/**
 * GET /academic-years/:id/rosters — the förberäknade klasslistor the gateway's
 * roster readers use for the year (src/year-rollover/projected-rosters.ts).
 *
 * PROJECTED for a rolled year whose predecessor is the active year and whose
 * activation would move somebody: `homeClasses` holds exactly the pupils that
 * activation moves, each with the class it would give them — null for one who
 * graduates or is left without a class — sorted by id. Everyone else keeps the
 * studentGroupId they have. CURRENT for every other readable year, with an
 * empty list: its rows already are its rosters.
 */
export interface YearRosters {
  academicYearId: string;
  basis: "CURRENT" | "PROJECTED";
  homeClasses: { studentId: string; studentGroupId: string | null }[];
  counts: { moved: number; graduates: number; unplaced: number };
  /** planActivation's MEMBERSHIPS_OUT_OF_DATE for the same plan; zeros when none. */
  membershipsOutOfDate: { missing: number; stale: number };
}

export interface ActivationResult {
  year: { id: string; name: string; isActive: true };
  moved: number;
  graduated: number;
  unplaced: number;
}
