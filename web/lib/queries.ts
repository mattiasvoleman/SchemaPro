"use client";

import { useEffect } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { createClient } from "@/utils/supabase/client";
import { ApiError, api } from "@/lib/api";
import type { DayMoveStop } from "@/lib/day-move";
import { sortByName, sortByPersonName } from "@/lib/sorting";
import { STAFFING_KEYS } from "@/lib/staffing-keys";
import { GUARDIAN_KEYS } from "@/lib/guardian-keys";
import type { Suggestions } from "@/lib/suggestion-types";
import type { StartedFrom, StartFrom } from "@/lib/start-from";
import type {
  SingleCancelCause,
  LessonRecurrence,
  LunchSettings,
  PlacementRuleMode,
  RoomType,
  AcademicYear,
  AttendanceRecordRow,
  AvailabilityConstraint,
  BreakKind,
  CalendarLessonRow,
  MasterLesson,
  NationalTimplans,
  Person,
  Room,
  RoomBooking,
  RoomBookingStatus,
  SchoolBreak,
  StudentGroup,
  Subject,
  TeachingRequirement,
  FrameTime,
  LunchServing,
  LunchSitting,
  Rast,
  CalendarRast,
  TeacherQualificationKind,
  StaffingWarning,
} from "@/lib/types";
import type { ExemptRule } from "@/lib/exemptions";
import { problemCodesReady } from "@/lib/problem-code-loader";

// ---------------------------------------------------------------------------
// Reads — the school's own tables straight from Supabase under RLS; other
// people's personal data (people, memberships, attendance, guardian links)
// through the gateway, which records each such read in the läslogg.
// ---------------------------------------------------------------------------

/**
 * PostgREST caps a response at 1000 rows, and Supabase does not say so — the
 * body simply arrives short. A school with 5400 teaching-group memberships got
 * the first thousand and nothing else: some groups showed their students,
 * every group after the cut showed zero, and the schedule editor's clash
 * checks silently stopped covering the missing ones.
 */
const PAGE_SIZE = 1000;

/**
 * Runs a windowed query until it returns a short page.
 *
 * Every caller must order by something unique last — paging relies on a total
 * order, and rows tying on the primary sort column are free to shuffle between
 * requests, which duplicates some rows and loses others.
 *
 * The page ceiling is a runaway guard, not a limit anyone should reach: 50
 * pages is 50 000 rows, well past any single Swedish school.
 */
async function fetchAllPages<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];

  for (let index = 0; index < 50; index++) {
    const from = index * PAGE_SIZE;
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);

    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }

  return rows;
}

/**
 * Fetches an entire table, one page at a time. Exported for the hooks kept
 * in modules of their own for the bundle (lib/work-rule-queries.ts).
 */
export async function selectAll<T>(table: string, columns: string, orderBy: string): Promise<T[]> {
  const supabase = createClient();
  return fetchAllPages<T>((from, to) =>
    supabase.from(table).select(columns).order(orderBy).order("id").range(from, to),
  );
}

export function useSubjects() {
  return useQuery({
    queryKey: ["subjects"],
    queryFn: async () =>
      // Re-sorted in Swedish. The database orders by name too, but under its
      // own collation — which puts Övrigt in the middle of the list and
      // Ämnesval before Bild. Every consumer reads this hook, so the subject
      // page, the timplan columns and every subject dropdown agree.
      sortByName(
        (
          await selectAll<Subject>(
            "Subjects",
            // nationalCode, countsTowardTimplan and loadFactor are part of the
            // row the subjects form writes back: left out of this list, the
            // dialog would open on "Utanför timplanen" for every mapped subject
            // (or on factor 1) and the next save would clear the mapping.
            // maxLessonsPerDay and minDaysBetween too, for the same reason: the
            // dialog would open on "no rule" and the next save would clear it.
            // notFirstInDay and notLastInDay too (Placeringsregler): the
            // dialog's two boxes would open unticked and the next save clear them.
            // qualificationSubjectId too (Behörighet som i ett annat ämne): the
            // field would open on "Egen behörighet" and the next save clear it.
            "id, name, code, color, requiredRoomTypeId, nationalCode, countsTowardTimplan, loadFactor, maxLessonsPerDay, minDaysBetween, notFirstInDay, notLastInDay, qualificationSubjectId",
            "name",
          )
        ).map((subject) => ({
          ...subject,
          // A NUMERIC column: a number, never the string a driver may hand over.
          loadFactor: Number(subject.loadFactor ?? 1),
        })),
        (subject) => subject.name,
      ),
  });
}

/**
 * The national timplan: every seeded lydelse with its cells, and the national
 * ämnen a Subject.nationalCode may name.
 *
 * Read through the gateway rather than Supabase, for the same reason room
 * types are: the endpoint hands the three reference tables out as ONE document
 * with an ETag, and the subjects dialog, a coverage page and a timplan grid all
 * want the same document. It is statute text that changes when the riksdag
 * says so, not when a school saves something, so it is held for an hour before
 * refetching and never invalidated by a mutation.
 */
export function useNationalTimplans() {
  return useQuery({
    queryKey: ["national-timplans"],
    queryFn: () => api.get<NationalTimplans>("/api/v1/national-timplans"),
    staleTime: 60 * 60 * 1000,
  });
}

/**
 * Room types the school defined. Read through the API rather than Supabase so
 * the usage counts (_count) that gate deletion come with the row.
 */
export function useRoomTypes() {
  return useQuery({
    queryKey: ["roomTypes"],
    // The API sorts these in PostgreSQL too, so they arrive with Övrigt in the
    // middle of the list — the same symptom subjects had. Re-sorted here for
    // the same reason: the collation belongs to the reader's language, not to
    // the server's locale settings.
    queryFn: async () =>
      sortByName(await api.get<RoomType[]>("/api/v1/room-types"), (type) => type.name),
  });
}

/** Room types touch both rooms and subjects, so both caches are refreshed. */
export function useRoomTypeActions() {
  return useCrudMutations<{ name: string }>("/api/v1/room-types", [
    ["roomTypes"],
    ["rooms"],
    ["subjects"],
  ]);
}

export function useRooms() {
  return useQuery({
    queryKey: ["rooms"],
    queryFn: async () =>
      // Room names are where a Swedish school actually puts its accented
      // letters: Ängen, Åsen, Örnen, Slöjdsalen.
      sortByName(
        await selectAll<Room>(
          "Rooms",
          // canBeShared too (Placeringsregler, Delade salar), for the same
          // reason: the room dialog writes it back.
          "id, name, code, capacity, roomTypeId, minGradeLevel, maxGradeLevel, requiresApproval, building, floor, siteId, canBeShared",
          "name",
        ),
        (room) => room.name,
      ),
  });
}

export function useAcademicYears() {
  return useQuery({
    queryKey: ["academicYears"],
    queryFn: () =>
      selectAll<AcademicYear>(
        "AcademicYears",
        "id, name, startDate, endDate, isActive, predecessorId, graduatingGradeLevel, gradeNumbering",
        "startDate",
      ),
  });
}

export function useActiveYear() {
  const years = useAcademicYears();
  return { ...years, activeYear: years.data?.find((year) => year.isActive) ?? null };
}

export function useGroups() {
  return useQuery({
    queryKey: ["groups"],
    queryFn: async () =>
      // Swedish order, like useSubjects. The timplan puts these two lists at
      // right angles to each other — groups down the side, subjects across the
      // top — so sorting one and not the other makes a single table disagree
      // with itself about where å, ä and ö belong.
      sortByName(
        await selectAll<StudentGroup>(
          "StudentGroups",
          "id, academicYearId, name, kind, gradeLevel, halfOfId, predecessorId, replacesSubjectId",
          "name",
        ),
        (group) => group.name,
      ),
  });
}

export function usePeople() {
  return useQuery({
    queryKey: ["people"],
    queryFn: async () =>
      // The school's largest list, and the one an admin scrolls most. Sorted
      // in Swedish here rather than in each of its dozen consumers — the
      // register, every teacher and student dropdown, the group-member picker
      // and the people CSV export all read this array as it comes. The
      // gateway orders by surname too, but under the database's collation.
      //
      // From the gateway, not PostgREST: every pupil's and colleague's
      // contact details in one answer is the read the läslogg exists to
      // record, and PostgREST shows a signed-in user no one's row but their
      // own once the läslogg migration lands.
      sortByPersonName(await api.get<Person[]>("/api/v1/users")),
  });
}

export function useRequirements(academicYearId: string | null) {
  return useQuery({
    queryKey: ["requirements", academicYearId],
    enabled: academicYearId !== null,
    queryFn: async () => {
      const supabase = createClient();
      // A secondary school's timplan is one row per group per subject —
      // ninety groups and a dozen subjects already passes the page cap.
      return fetchAllPages<TeachingRequirement>((from, to) =>
        supabase
          .from("TeachingRequirements")
          .select(
            // The column list is explicit, so a column the API has gained is
            // invisible here until it is named — minutesBefore/minutesAfter
            // would have read as `undefined` on every requirement, which the
            // timplan dialog would then have saved back as 0.
            // The same holds for the two load percentages: left out, the
            // dialog would save every row back at 100.
            // And lessonLengths: left out, a split row (1 × 80 + 1 × 40) would
            // read as 2 × 80 everywhere, and the dialog save it back so.
            // And the ämnesfördelning: left out, a row with its own rule would
            // open as following its subject, and the dialog save it back so.
            // And the block: left out, a post in one would open as free to
            // change its lessons alone.
            "id, academicYearId, subjectId, studentGroupId, teacherId, coTeacherId, lessonsPerWeek, minutesPerLesson, lessonLengths, minutesBefore, minutesAfter, teacherLoadPercent, coTeacherLoadPercent, ownDistribution, maxLessonsPerDay, minDaysBetween, blockId, recurrence, startDate, endDate",
          )
          .eq("academicYearId", academicYearId!)
          .order("id")
          .range(from, to),
      );
    },
  });
}

export function useConstraints() {
  return useQuery({
    queryKey: ["constraints"],
    queryFn: () =>
      selectAll<AvailabilityConstraint>(
        "AvailabilityConstraints",
        "id, resourceType, userId, roomId, studentGroupId, minGradeLevel, maxGradeLevel, dayOfWeek, date, startTime, endTime, type, reason",
        "createdAt",
      ),
  });
}

/**
 * The school's ramtider — the hours each stage may be taught in.
 *
 * NOT keyed on the läsår, because the row is not: a frame describes the shape
 * of the school's day, which is the scope AvailabilityConstraints uses and for
 * the same reason. The migration argues the tradeoff.
 *
 * Not paged either. A Swedish school has three or four stages and five
 * weekdays; even one row per single year per day is under a hundred, and
 * wrapping this in fetchAllPages would suggest a volume that cannot happen.
 */
export function useFrameTimes() {
  return useQuery({
    queryKey: ["frame-times"],
    queryFn: () =>
      selectAll<FrameTime>(
        "FrameTimes",
        "id, minGradeLevel, maxGradeLevel, dayOfWeek, startTime, endTime, changeoverMinutes",
        "minGradeLevel",
      ),
  });
}

/**
 * The school's raster — when each stage is not taught.
 *
 * School-scoped and unpaged for the same reasons useFrameTimes and
 * useLunchServings are: the shape of the day describes the building and the
 * yard rather than one läsår, and three or four stages across five weekdays is
 * a table of tens.
 */
export function useRasts() {
  return useQuery({
    queryKey: ["rasts"],
    queryFn: () =>
      selectAll<Rast>(
        "Rasts",
        "id, name, minGradeLevel, maxGradeLevel, dayOfWeek, startTime, endTime",
        "minGradeLevel",
      ),
  });
}

/*
 * The teachers' working-time rules (useTeacherWorkRules and
 * useTeacherWorkRuleActions) are in lib/work-rule-queries.ts: only
 * /admin/people and its lazy Arbetstid dialog read them, and this module is
 * in every route's chunk graph.
 */

/**
 * The school's lunchsittningar — when each stage eats.
 *
 * School-scoped and unpaged for the same reasons useFrameTimes is: the flow
 * describes the building and the kitchen rather than one läsår, and three or
 * four stages across five weekdays is a table of tens, not thousands.
 */
export function useLunchServings() {
  return useQuery({
    queryKey: ["lunch-servings"],
    queryFn: () =>
      selectAll<LunchServing>(
        "LunchServings",
        "id, minGradeLevel, maxGradeLevel, dayOfWeek, startTime, endTime, seats",
        "minGradeLevel",
      ),
  });
}

/**
 * The lunch the solver gave each group, one row per group per weekday.
 *
 * Year-scoped and disabled until one is picked, unlike the SITTINGS a school
 * declares: this is what the solver decided against ONE läsår's lessons, and it
 * is meaningless against another's.
 */
export function useLunchSittings(academicYearId: string | null) {
  return useQuery({
    queryKey: ["lunch-sittings", academicYearId],
    enabled: academicYearId !== null,
    queryFn: async () => {
      const supabase = createClient();
      return fetchAllPages<LunchSitting>((from, to) =>
        supabase
          .from("LunchSittings")
          .select("id, studentGroupId, dayOfWeek, startTime, endTime, headcount, isGenerated, startDate, endDate")
          .eq("academicYearId", academicYearId!)
          .order("dayOfWeek")
          .order("id")
          .range(from, to),
      );
    },
  });
}

/**
 * The dated rasts in one week — one row per class per break.
 *
 * Its own table rather than a band computed in the client, for the two reasons
 * the migration gives: a lov makes a Monday differ from the declaration, and an
 * admin editing a rast in March must not rewrite February. Scoped by RLS to the
 * reader's own class, their children's, or the whole school for staff; the
 * caller filters as well, because a guardian legitimately has more than one
 * class in reach.
 */
/**
 * The dated meals in one week.
 *
 * Its own table rather than a lesson, which is what makes it safe to read here
 * at all: everything downstream of CalendarLessons assumes teaching, and a meal
 * in that table would be exported to the kommun as undervisning and would tell
 * a guardian their child was absent from "Lunch".
 *
 * This docblock used to say "a pupil's own, by RLS", and it was false for as
 * long as it stood: calendar_lunches_member_select matched the whole school.
 * It is true now — see calendar_lunches_student_select in
 * 20260904090000_en_lunch_hor_till_en_klass — and the caller filters anyway.
 * A staff account and a guardian both legitimately read more than one class
 * here, so who is asking decides what is shown, not the policy alone.
 */
export function useCalendarRasts(fromDate: string, toDate: string) {
  return useQuery({
    queryKey: ["calendar-rasts", fromDate, toDate],
    queryFn: async () => {
      const supabase = createClient();
      return fetchAllPages<CalendarRast>((from, to) =>
        supabase
          .from("CalendarRasts")
          .select("id, studentGroupId, name, date, startsAt, endsAt")
          .gte("date", fromDate)
          .lte("date", toDate)
          .order("date")
          .order("startsAt")
          .range(from, to),
      );
    },
  });
}

/**
 * The läsår's lov och studiedagar, earliest first.
 *
 * Keyed on the year like ["requirements", yearId], and disabled until one is
 * picked, because a break only means anything inside its own läsår — the same
 * argument the timplan makes for its year picker. A caller that measured next
 * autumn's hours against this autumn's lov would be quietly wrong.
 *
 * NOT paged, unlike its neighbours, and that is a statement about the table
 * rather than an oversight: a Swedish läsår has höstlov, jullov, sportlov,
 * påsklov, a few röda dagar and a handful of studiedagar. Twenty rows, not a
 * thousand. `fetchAllPages` exists for the tables that really do exceed
 * PostgREST's cap (memberships, the timplan), and wrapping this one in it would
 * suggest a volume that cannot happen here.
 *
 * Ordered by startDate because a lov list is read as a calendar — the same
 * order the API's own `list` returns, so the two doors agree.
 */
export function useSchoolBreaks(academicYearId: string | null) {
  return useQuery({
    queryKey: ["schoolBreaks", academicYearId],
    enabled: academicYearId !== null,
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("SchoolBreaks")
        .select(
          "id, academicYearId, name, kind, startDate, endDate, minGradeLevel, maxGradeLevel",
        )
        .eq("academicYearId", academicYearId!)
        .order("startDate")
        // Two lov may start on the same day (a studiedag inside a longer
        // break), and rows tying on the sort column are free to shuffle between
        // requests — which makes the list jump about as it refetches.
        .order("id");
      if (error) throw new Error(error.message);
      return (data ?? []) as SchoolBreak[];
    },
  });
}

/**
 * Writes to a break, typed on what the write ANSWERS.
 *
 * `useCrudMutations` would have done the three calls, and it types its result
 * `unknown` — which is exactly the field that must not be lost here. Creating
 * or moving a lov DELETES published calendar lessons, and the endpoint answers
 * with how many; a hook that throws the number away leaves the UI unable to say
 * what it just did, which is the one thing this feature exists to do.
 *
 * The schedule caches are invalidated alongside the break list for the same
 * reason: rows were deleted, and a calendar left holding them shows lessons the
 * database no longer has.
 */
export interface SchoolBreakInput {
  academicYearId: string;
  name: string;
  kind: BreakKind;
  startDate: string;
  endDate: string;
  /** Both null is the whole school; the API refuses one without the other. */
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
}

/**
 * A lesson a lov takes that taking the lov back will not give again: added by hand or moved there, or with a lektionslogg.
 * The day and the clock are the school's.
 */
export interface RemovedLesson {
  date: string;
  startTime: string;
  subjectName: string;
  groupName: string;
  kind: "EXTRA" | "MOVED" | "LOG";
}

/**
 * What a save of a lov did, or (the preview) what it would do. Everything but the count of lessons taken is absent from a
 * gateway that does not say it.
 */
export interface SchoolBreakEffects {
  /** Published, still-scheduled, register-free lessons the break threw away. */
  removedCalendarLessons: number;
  /** Of those, the ones added by hand or moved there. */
  removedExtraOrMovedLessons?: RemovedLesson[];
  removedLoggedLessons?: RemovedLesson[];
  lessonsWithSubstitute?: number;
  lessonsWithMovedPupils?: number;
  questionsClosed?: number;
  /** Lessons that stay on the days closed. */
  keptLessons?: { begun: number; cancelled: number; registered: number };
  /** Lessons put back on days opened, and those laid there as inställda. */
  restoredLessons?: number;
  restoredCancelled?: number;
  notRestored?: Array<{ reason: "BEGUN" | "NOT_PUBLISHED" | "HANDOVER" | "HANDOVER_DIRECT"; from: string; to: string }>;
  /** How many people the save's notice reaches. */
  notified?: number;
  notificationsFailed?: boolean;
}

export type SchoolBreakWriteResult = SchoolBreak & SchoolBreakEffects;

/** Both default to true on the gateway; sent only when turned off, so an older gateway is never sent them. */
export interface SchoolBreakChoices {
  fill?: false;
  notify?: false;
}

/** A change as the preview takes it: rows to write (with an id to move one) and lov to remove. */
export interface SchoolBreakChange {
  academicYearId: string;
  breaks: Array<Omit<SchoolBreakInput, "academicYearId"> & { id?: string }>;
  removeIds?: string[];
}

export function useSchoolBreakActions() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["schoolBreaks"] });
    void queryClient.invalidateQueries({ queryKey: ["calendarLessons"] });
    void queryClient.invalidateQueries({ queryKey: ["dayLessons"] });
    void queryClient.invalidateQueries({ queryKey: ["teacherLessons"] });
  };

  return {
    create: useMutation({
      mutationFn: (input: SchoolBreakInput & SchoolBreakChoices) =>
        api.post<SchoolBreakWriteResult>("/api/v1/school-breaks", input),
      onSuccess: invalidate,
    }),
    update: useMutation({
      // No academicYearId: moving a lov to another läsår is not an edit, it is
      // a different lov, and the DTO leaves the field out for that reason.
      mutationFn: ({ id, ...input }: Omit<SchoolBreakInput, "academicYearId"> & SchoolBreakChoices & { id: string }) =>
        api.patch<SchoolBreakWriteResult>(`/api/v1/school-breaks/${id}`, input),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: ({ id, fill, notify }: SchoolBreakChoices & { id: string }) => {
        const query = [fill === false ? "fill=false" : "", notify === false ? "notify=false" : ""].filter(Boolean).join("&");
        // A gateway older than the fill answers nothing.
        return api.delete<SchoolBreakEffects | undefined>(`/api/v1/school-breaks/${id}${query ? `?${query}` : ""}`);
      },
      onSuccess: invalidate,
    }),
    /** What a save would do, with nothing written (the gateway rolls it back). */
    preview: useMutation({
      mutationFn: (change: SchoolBreakChange) => api.post<SchoolBreakEffects>("/api/v1/school-breaks/preview", change),
    }),
  };
}

/**
 * The school's lunch rules. One row, so one value — null until somebody defines
 * it, which is a different fact from "defined and switched off" and the reason
 * the publish warning can tell them apart.
 *
 * Read through the API rather than Supabase: the row is admin-only, and the
 * validation that keeps a window on the solver's quarter-hour grid lives on the
 * same endpoint that writes it.
 */
export function useLunchSettings() {
  return useQuery({
    queryKey: ["lunchSettings"],
    queryFn: async () =>
      (await api.get<LunchSettings | null>("/api/v1/lunch-settings")) ?? null,
  });
}

export interface LunchSettingsInput {
  lunchEnabled: boolean;
  /** HH:MM as the form holds it; the API accepts both HH:MM and HH:MM:SS. */
  lunchStartTime: string;
  lunchEndTime: string;
  lunchMinutes: number;
  diningSeats: number | null;
  maxLessonsPerDayPerGroup: number | null;
  /** Left out to keep what is stored; an API from before the switch refuses it. */
  generatorKeepsTravelTime?: boolean;
  /** The same for the pupils' håltimmar. */
  generatorKeepsPupilGapsDown?: boolean;
  /** The same for the teachers' limit on teaching in a row. */
  generatorKeepsConsecutiveTeaching?: boolean;
  /** The same for Bästa möjliga schema. */
  generatorBestEffort?: boolean;
  /**
   * Placeringsregler: the ten keys go together, or none do (an API from before
   * them refuses the first it does not know). Weights are 1..1000, limits
   * 1..20 or null.
   */
  placementEdgeMode?: PlacementRuleMode;
  placementEdgeWeight?: number;
  placementPlacesMode?: PlacementRuleMode;
  placementPlacesWeight?: number;
  placementSharedMode?: PlacementRuleMode;
  placementSharedWeight?: number;
  maxClassRoomsPerDay?: number | null;
  maxTeacherRoomsPerDay?: number | null;
  maxClassBuildingsPerDay?: number | null;
  maxTeacherBuildingsPerDay?: number | null;
}

export function useSaveLunchSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: LunchSettingsInput) =>
      api.put<LunchSettings>("/api/v1/lunch-settings", input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["lunchSettings"] });
    },
  });
}

export function useMasterLessons(academicYearId: string | null) {
  return useQuery({
    queryKey: ["masterLessons", academicYearId],
    enabled: academicYearId !== null,
    queryFn: async () => {
      const supabase = createClient();
      // The base timetable itself. A partial answer here is the worst kind:
      // the grid renders, looks complete, and quietly omits lessons — which
      // then get "rescheduled" on top of slots that were never free.
      const rows = await fetchAllPages<
        Omit<MasterLesson, "extraGroupIds" | "studentIds"> & {
          extraGroups: Array<{ studentGroupId: string }>;
          participants: Array<{ studentId: string }>;
        }
      >((from, to) =>
        supabase
          .from("MasterLessons")
          .select(
            "id, academicYearId, subjectId, studentGroupId, teacherId, coTeacherId, roomId, dayOfWeek, startTime, endTime, isLocked, isParked, fromPlacement, isGenerated, exemptFrom, recurrence, startDate, endDate, extraGroups:MasterLessonGroups(studentGroupId), participants:MasterLessonStudents(studentId)",
          )
          .eq("academicYearId", academicYearId!)
          .order("dayOfWeek")
          .order("startTime")
          .order("id")
          .range(from, to),
      );
      return rows.map(({ extraGroups, participants, ...lesson }) => ({
        ...lesson,
        extraGroupIds: extraGroups.map((entry) => entry.studentGroupId),
        studentIds: participants.map((entry) => entry.studentId),
      })) as MasterLesson[];
    },
  });
}

export function useCalendarLessons(fromDate: string, toDate: string) {
  return useQuery({
    queryKey: ["calendarLessons", fromDate, toDate],
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("CalendarLessons")
        .select(
          "id, subjectId, studentGroupId, roomId, date, startsAt, endsAt, status, note",
        )
        .gte("date", fromDate)
        .lte("date", toDate)
        .order("startsAt");
      if (error) throw new Error(error.message);
      return (data ?? []) as CalendarLessonRow[];
    },
  });
}

export interface TeacherLessonRow extends CalendarLessonRow {
  assignmentRole: string;
  /** Where the lesson stood before it was first moved for its day (V1a); null on one that stands where it was laid. */
  movedFromDate?: string | null;
  movedFromStartsAt?: string | null;
  /** The room it stood in before somebody changed it for the day (A4b); null on one whose room nobody changed. */
  roomChangedFromId?: string | null;
}

export function useTeacherLessons(teacherId: string, fromDate: string, toDate: string) {
  return useQuery({
    queryKey: ["teacherLessons", teacherId, fromDate, toDate],
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("CalendarLessonTeachers")
        .select(
          "role, lesson:CalendarLessons!inner(id, subjectId, studentGroupId, roomId, date, startsAt, endsAt, status, note, movedFromDate, movedFromStartsAt, roomChangedFromId)",
        )
        .eq("teacherId", teacherId)
        .gte("lesson.date", fromDate)
        .lte("lesson.date", toDate);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as unknown as Array<{
        role: string;
        lesson: Omit<TeacherLessonRow, "assignmentRole">;
      }>;
      return rows
        .map((row) => ({ ...row.lesson, assignmentRole: row.role }))
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    },
  });
}

export function useLesson(lessonId: string) {
  return useQuery({
    queryKey: ["lesson", lessonId],
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("CalendarLessons")
        .select("id, subjectId, studentGroupId, roomId, date, startsAt, endsAt, status, note")
        .eq("id", lessonId)
        .single();
      if (error) throw new Error(error.message);
      return data as CalendarLessonRow;
    },
  });
}

/** A pupil on a register: who, and the name the list shows. */
export interface RosterPupil {
  id: string;
  firstName: string;
  lastName: string;
}

/**
 * Who the register lists for a calendar lesson: its active pupils, as the
 * gateway's one roster reader answers it (src/calendar/lesson-roster.ts). The
 * teacher app's broadcast carries the same list, and the register is checked
 * against the same reader when it is sent. This hook assembled the union
 * itself until then, from four reads of its own: a second definition of who
 * attends, which a change to the reader would not have reached.
 */
export function useLessonRoster(calendarLessonId: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["lessonRoster", calendarLessonId],
    enabled: calendarLessonId !== null,
    // One retry, as every query has (app-providers.tsx), but none for a 403:
    // asking again cannot put the teacher back on the lesson.
    retry: (failureCount, error) => !isNotOnLesson(error) && failureCount < 1,
    queryFn: async () => {
      try {
        const { students } = await api.get<{ students: RosterPupil[] }>(
          `/api/v1/attendance/lessons/${calendarLessonId}/roster`,
        );
        // The list a teacher ticks down, lesson by lesson. Out of Swedish order
        // it is worse than unsorted: the teacher scans for Åkesson where the
        // A-names are and does not find her.
        return sortByPersonName(students);
      } catch (error) {
        // The lesson list that led here is out of date: read it again, so the
        // way back shows the teacher's lessons as they are now.
        if (isNotOnLesson(error)) void queryClient.invalidateQueries({ queryKey: ["teacherLessons"] });
        throw error;
      }
    },
  });
}

/**
 * The register's 403: the teacher is not on the lesson. Typically a vikarie
 * was put in, or they were removed as a co-teacher, after the lesson list
 * that led here was read; the list keeps its rows for 30 s and does not
 * refetch on focus. A failure to wait out is anything else.
 */
export function isNotOnLesson(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

/**
 * What the register already holds for a lesson, one row per pupil marked.
 * From the gateway, which answers the teacher on the lesson (or an admin)
 * and records the read in the läslogg; the roster beside it is read the same
 * way. A 403 is the roster's: the teacher is not on the lesson, and asking
 * again cannot change that, so it is not retried.
 */
export function useLessonAttendance(calendarLessonId: string) {
  return useQuery({
    queryKey: ["lessonAttendance", calendarLessonId],
    retry: (failureCount, error) => !isNotOnLesson(error) && failureCount < 1,
    queryFn: async () =>
      (
        await api.get<{ records: AttendanceRecordRow[] }>(
          `/api/v1/attendance/lessons/${encodeURIComponent(calendarLessonId)}/records`,
        )
      ).records,
  });
}

/**
 * The lesson's pupils whose absence was reported before it, as ids. From the
 * gateway, not from PostgREST: a teacher reads no AbsenceReports row, and
 * with it no note and no type (20261015120000). The gateway answers only for
 * a lesson the teacher is assigned to and decides coverage in the school's
 * timezone, the same rule as the guardian alert.
 */
export function useLessonReportedAbsences(calendarLessonId: string) {
  return useQuery({
    queryKey: ["lessonReportedAbsences", calendarLessonId],
    queryFn: () =>
      api.get<{ studentIds: string[] }>(
        `/api/v1/attendance/lessons/${calendarLessonId}/reported-absences`,
      ),
  });
}

// ---------------------------------------------------------------------------
// Mutations — through the NestJS gateway.
// ---------------------------------------------------------------------------

export interface CrudMutations<TBody> {
  create: UseMutationResult<unknown, Error, TBody>;
  update: UseMutationResult<unknown, Error, { id: string } & Partial<TBody>>;
  remove: UseMutationResult<unknown, Error, string>;
}

export function useCrudMutations<TBody>(
  apiPath: string,
  invalidateKeys: string[][],
): CrudMutations<TBody> {
  const queryClient = useQueryClient();
  const invalidate = () => {
    for (const key of invalidateKeys) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const create = useMutation({
    mutationFn: (body: TBody) => api.post(apiPath, body),
    onSuccess: invalidate,
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string } & Partial<TBody>) =>
      api.patch(`${apiPath}/${id}`, body),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`${apiPath}/${id}`),
    onSuccess: invalidate,
  });

  return { create, update, remove };
}

/**
 * Meals placed by hand in the Grundschema: place, move, remove.
 *
 * The same three verbs as every CRUD screen, over a resource that has no GET —
 * the sittings are read above, straight from PostgREST, like every other screen
 * that shows a meal. A move names only what changed; the meal's length is the
 * school's lunchMinutes and is never sent.
 */
export function useLunchSittingMutations() {
  return useCrudMutations<{
    academicYearId: string;
    studentGroupId: string;
    dayOfWeek: number;
    startTime: string;
  }>("/api/v1/lunch-sittings", [["lunch-sittings"]]);
}

// ---------------------------------------------------------------------------
// Optimization job polling
// ---------------------------------------------------------------------------

export interface ConflictDetail {
  category: string;
  message: string;
  /**
   * The sentence's own name and the values it substitutes, so the page can
   * render it in Swedish. Absent on a run stored before the engine named its
   * sentences, and then `message` — the engine's English — is what shows.
   */
  code?: string | null;
  params?: Record<string, string | number> | null;
  /**
   * The school's names for the groups the sentence is about; empty when it
   * names none. On a note (OptimizationJob.notes) the teacher whose wish it
   * was, named by the gateway at read time.
   */
  resourceNames?: string[];
}

/**
 * Where a run that ran out of time spent it and how far its search got (omgång 13, M2; the gateway's TimeoutReportView). Measured,
 * never a rule: `conflicts` and `branches` are the work CP-SAT did and not how near it came, and a search for a timetable has no
 * bound to report.
 */
export interface TimeoutReport {
  totalSeconds: number;
  /** What the search was given, and what the engine is set to give a run of this kind. */
  budgetSeconds: number;
  configuredBudgetSeconds: number;
  /** How long the caller said it waits; null when it did not say. */
  callerWaitSeconds: number | null;
  /** A first pass with the locked lessons counted went before and took this long; `budgetSeconds` is then the second pass's alone. */
  lockedPassSeconds?: number;
  stages: {
    stage: "PRECHECKS" | "START" | "BUILD" | "SITES" | "SEARCH_CLEAN" | "YEARS" | "SEARCH_CLONE" | "PROBE";
    seconds: number;
  }[];
  /** The seconds of steps the gateway has no name for and left out of `stages`: the list adds up to `totalSeconds` less these. Absent when there were none, and from a gateway before it. */
  otherSeconds?: number;
  search: {
    solutions: number;
    phases: { phase: "CLEAN" | "CLONE"; seconds: number; conflicts: number | null; branches: number | null }[];
  };
  /** The year's week load stopped at its deadline before every year was counted: a year with no row was NOT counted. */
  weekLoadCut: boolean;
}

export interface OptimizationJob {
  id: string;
  status: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED";
  solverStatus: "OPTIMAL" | "FEASIBLE" | "INFEASIBLE" | "TIMEOUT" | null;
  lessonsGenerated: number;
  conflictSummary: string | null;
  conflictSummaryCode: string | null;
  conflictSummaryParams: Record<string, string | number> | null;
  /**
   * The teachers a days-bearing summary is about, for a reader with HR-läs —
   * what a conflict carries in resourceNames, for a sentence whose `limit` is
   * a post's id no screen resolves. Empty for every other summary and every
   * other reader; absent from a gateway before Lärarens dag.
   */
  conflictSummaryNames?: string[];
  /**
   * The longest a run can take, in seconds: how long the gateway waits for the
   * engine (AI_ENGINE_TIMEOUT_MS), which the page quotes while a run is going
   * instead of a number written into a sentence. Absent from a gateway before
   * this field, and before the first read of a run just started, which then
   * reads as "a few minutes".
   */
  waitSeconds?: number;
  /**
   * The run ended after the engine had answered and before the week was written, and the answer is kept (24 hours): the page offers "Skriv in det"
   * (POST jobs/:id/answer/apply). Absent from a gateway before it.
   */
  answerKept?: boolean;
  conflicts: ConflictDetail[];
  /**
   * The schedule the run was asked to start from and what became of its lessons (Ett schema som start): how many were held where they
   * were, moved and laid new. Null for a run that started from nothing; absent from a gateway before M9.
   */
  startedFrom?: StartedFrom | null;
  /**
   * What a FINISHED run could not keep of the soft wishes (Lärarens dag:
   * TEACHER_FREE_DAY_WISH_NOT_KEPT; Sammanhängande undervisning:
   * TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT), in the conflicts' shape so the
   * page renders them the same way. Not refusals: the week was laid, and
   * these are what it cost. Absent from a gateway before 20261123090100, which
   * reads as none. The sentence names only the weekday ({day}), and whose
   * wish it was is the note's resourceNames — the teacher's name, which the
   * gateway resolves from the Users id it keeps beside the note on the
   * server, for every reader (a free-day wish is staff-readable, not HR).
   * A limit on teaching in a row is HR, set on the teacher's post: for a
   * reader with HR-läs the note carries the longest stretch's length and the
   * limit and names the teacher; for everyone else it is the single note
   * TEACHER_CONSECUTIVE_TEACHING_HIDDEN, with no figure and no name.
   */
  notes?: ConflictDetail[];
  error: string | null;
  errorCode: string | null;
  errorParams: Record<string, string | number> | null;
  /**
   * The same for a days-bearing failure — the engine's pre-flight
   * TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK, the likeliest way a post's days stop
   * a run. Empty or absent on the same terms.
   */
  errorNames?: string[];
  /**
   * The schemaförslag applied over the year since this run, newest first,
   * from the year's change log: its notes describe a timetable that has been
   * replaced. Null when none was; absent from the history and an older
   * gateway. Ordinal and variant are null for an entry that does not say;
   * runId is the candidate's run, which the comparison shows only while it
   * is the year's batch.
   */
  supersededBy?: { appliedAt: string; ordinal: number | null; variant: string | null; runId: string | null } | null;
  /**
   * Where a run that ran out of time spent it, or null: every other run, a TIMEOUT from an engine older than the field, and every
   * run before it. Absent from a gateway before it. The page then says what a TIMEOUT has always said.
   */
  report?: TimeoutReport | null;
  /**
   * The changes that would let this run's week be laid (Åtgärdsförslag vid vägran, G6; lib/suggestion-types.ts), or null: nobody asked.
   * RUNNING while the engine counts them. Absent from a gateway before it.
   */
  suggestions?: Suggestions | null;
  /** Whether the page may offer the button: the run ended without a timetable, and the end is one the five rules can have given. */
  suggestionsOffered?: boolean;
  createdAt: string;
  finishedAt: string | null;
}

export interface ObjectiveWeights {
  preferredFree?: number;
  preferredBusy?: number;
  disruption?: number;
  spread?: number;
  teacherGap?: number;
}

export interface ScheduleRules {
  /** HH:MM:SS */
  lunchStartTime?: string;
  lunchEndTime?: string;
  lunchMinutes?: number;
  maxLessonsPerDayPerGroup?: number;
}

export function useStartOptimization() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      academicYearId: string;
      weights?: ObjectiveWeights;
      rules?: ScheduleRules;
      /** Ett schema som start: absent starts from nothing, as before. */
      startFrom?: StartFrom;
    }) => api.post<{ jobId: string }>("/api/v1/optimization/jobs", body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["masterLessons"] });
      // The meal is written in the same transaction as the lessons and read by
      // a different query. Left out, the grid showed the new lessons at once and
      // last run's lunch — or none — until the page was reloaded, while the
      // rasts (derived in the client) appeared instantly. That gap was reported
      // as "rasterna syns men inte luncherna".
      void queryClient.invalidateQueries({ queryKey: ["lunch-sittings"] });
      void queryClient.invalidateQueries({ queryKey: ["optimizationHistory"] });
    },
  });
}

/**
 * "Skriv in det": writes the engine's answer that a run kept when its write failed or the service restarted under it (ENGINE_ANSWER_KEPT). The school read again
 * by the gateway, and a school that has changed since is told so (409 KEPT_ANSWER_STALE), the answer thrown away.
 */
export function useApplyKeptAnswer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (jobId: string) =>
      api.post<{ lessonsCreated: number; versionId: string }>(`/api/v1/optimization/jobs/${jobId}/answer/apply`, {}),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["masterLessons"] });
      void queryClient.invalidateQueries({ queryKey: ["lunch-sittings"] });
      void queryClient.invalidateQueries({ queryKey: ["optimizationHistory"] });
      void queryClient.invalidateQueries({ queryKey: ["optimizationJob"] });
    },
  });
}

/** Latest optimization runs for an academic year (durable job history). */
export function useOptimizationHistory(academicYearId: string | null) {
  return useQuery({
    queryKey: ["optimizationHistory", academicYearId],
    enabled: academicYearId !== null,
    queryFn: () =>
      api.get<OptimizationJob[]>(
        `/api/v1/optimization/jobs?academicYearId=${academicYearId}`,
      ),
  });
}

export function useOptimizationJob(jobId: string | null) {
  return useQuery({
    queryKey: ["optimizationJob", jobId],
    enabled: jobId !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "PENDING" || status === "RUNNING" ? 2000 : false;
    },
    // A run stores the code that ended it, and the page chooses its sentence by whether the code table holds it (run-ending.ts): the two come together.
    queryFn: async () => {
      const [job] = await Promise.all([api.get<OptimizationJob>(`/api/v1/optimization/jobs/${jobId}`), problemCodesReady()]);
      return job;
    },
  });
}

// ---------------------------------------------------------------------------
// Timetable adjustments & lesson operations
// ---------------------------------------------------------------------------

export interface UpdateMasterLessonInput {
  id: string;
  dayOfWeek?: number;
  startTime?: string;
  endTime?: string;
  roomId?: string | null;
  teacherId?: string | null;
  isLocked?: boolean;
  /**
   * Undantag med flit: the rules the administrator answered "Lägg ändå" to for THIS time (FRAME, LUNCH); the gateway lets through those the
   * time breaks, saves their names on the lesson and locks it. `[]` takes an exemption back. Absent leaves what the lesson has.
   */
  exempt?: ExemptRule[];
  propagate?: boolean;
  extraGroupIds?: string[];
  studentIds?: string[];
  /**
   * What the page saw of the fields this write sets (lib/lesson-expected.ts): the gateway refuses it, 409 LESSON_CHANGED, when somebody else
   * has changed one of them since. Absent, the write is as it always was.
   */
  expected?: Record<string, unknown>;
  /** The board's Ångra of a lift from the tray: the weeks the lift answered (`trayWeeks`), so that the lesson keeps only the rows it had then (S2b). */
  trayWeeks?: TrayWeeks[];
  /** The number of rows with hand work such an Ångra may take (409 TRAY_UNDO_LOSES_HAND_WORK). */
  confirmHandChanged?: number;
}

/** A run of weeks with rows in the calendar, by the Mondays of its first and last. */
export interface TrayWeeks {
  from: string;
  to: string;
}

export interface CreateMasterLessonInput {
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId?: string | null;
  /**
   * The second teacher of a co-taught lesson.
   *
   * Missing here and from the server's create DTO until now, so a co-taught
   * lesson lost its second teacher the moment a delete was undone — on both the
   * single and the bulk path. The solver writes the column directly and never
   * went through this type, which is why nothing noticed.
   */
  coTeacherId?: string | null;
  roomId?: string | null;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isLocked?: boolean;
  /** Which weeks the lesson runs; omitted means every week. */
  recurrence?: LessonRecurrence;
  startDate?: string | null;
  endDate?: string | null;
  extraGroupIds?: string[];
  studentIds?: string[];
  /**
   * Undantag med flit: the rules answered "Lägg ändå" to for this time (FRAME, LUNCH), as on an update. Said by the undo of a delete of a lesson
   * that had an exemption, which would otherwise be refused as a new lesson on a time that breaks the rule.
   */
  exempt?: ExemptRule[];
}

export interface MasterLessonResponse {
  id: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  roomId: string | null;
  teacherId: string | null;
  isLocked: boolean;
}

/**
 * What a write of one lesson leaves to read again: the calendar's lists, as before. The year's own list is the lesson cache's
 * (lib/master-lesson-cache.ts), which patches it with what the gateway answers and says whether it needs a read besides; a
 * cache that did not come leaves the read to this.
 */
function useInvalidateSchedule() {
  const queryClient = useQueryClient();
  return (year: "read" | "keep" = "read") => {
    void queryClient.invalidateQueries({
      queryKey: ["masterLessons"],
      ...(year === "keep" ? { refetchType: "none" as const } : {}),
    });
    void queryClient.invalidateQueries({ queryKey: ["calendarLessons"] });
    void queryClient.invalidateQueries({ queryKey: ["teacherLessons"] });
  };
}

/**
 * What patches the year's lists around a write, in a chunk of its own: the 43 routes that share this module would each carry
 * it for the one page that writes lessons (the timetable and its bulk bar). The page fetches it as it opens, so the first drop
 * finds it there. A chunk that does not come (a dropped connection) must not stop a write: it is left out, and the write is
 * followed by a read of the year, as it was before the cache.
 */
const lessonCache = () => import("@/lib/master-lesson-cache");
async function withLessonCache<T>(use: (cache: Awaited<ReturnType<typeof lessonCache>>) => T): Promise<T | undefined> {
  try {
    return use(await lessonCache());
  } catch {
    return undefined;
  }
}

/** The three callbacks every write of a lesson hands to its mutation. */
function useLessonWrite(kind: "update" | "create" | "delete") {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateSchedule();
  useEffect(() => {
    void withLessonCache(() => 0);
  }, []);
  return {
    onMutate: (input: unknown) => withLessonCache((cache) => cache.began(queryClient, kind, input)),
    onError: (_error: unknown, _input: unknown, context: unknown) =>
      withLessonCache((cache) => cache.refused(queryClient, context)),
    onSuccess: async (result: unknown, input: unknown, context: unknown) =>
      invalidate((await withLessonCache((cache) => cache.answered(queryClient, kind, result, input, context))) ?? "read"),
  };
}

export function useUpdateMasterLesson() {
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateMasterLessonInput) =>
      // removedCalendarLessons: narrowing a lesson's weeks or its date window
      // takes the future calendar rows the new window no longer covers. The
      // admin has to be told — it is the one part of an edit that a widening
      // edit does not put back on its own.
      api.patch<
        MasterLessonResponse & {
          propagatedLessons: number;
          removedCalendarLessons: number;
          /** Of the removed rows, how many carried what the school had put on the day (a vikarie, a note, a room for the day, ...); absent from a gateway that does not say. */
          removedWithDayWork?: number;
          /** Published lessons that were given the lesson's new classes or pupils (E9); absent from a gateway that does not say. */
          audienceLessons?: number;
          /** The staffing policy's WARN for a new teacher (staffing-warnings.ts). */
          warnings?: StaffingWarning[];
          /** Låset vid en flytt (E4): the gateway locked the lesson this edit moved, or the next Generera lays it again. */
          lockedByMove?: true;
          /** A lift from the tray: the weeks the lesson had rows in, which the Ångra of the lift sends back (S2b). */
          trayWeeks?: TrayWeeks[];
        }
      >(
        `/api/v1/master-lessons/${id}`,
        body,
      ),
    // The card moves when the write is asked for, and not when it has been answered and
    // the year read again. Refused, it goes back.
    ...useLessonWrite("update"),
  });
}

export function useCreateMasterLesson() {
  return useMutation({
    mutationFn: (body: CreateMasterLessonInput) =>
      // `warnings`: the ämnesfördelning the new lesson breaks, if any — a
      // hand-placed lesson may, and is told so beside the save.
      api.post<MasterLessonResponse & { warnings?: StaffingWarning[] }>(
        "/api/v1/master-lessons",
        body,
      ),
    // The lesson is in the grid when it is answered, and not after the year is read.
    ...useLessonWrite("create"),
  });
}

export function useDeleteMasterLesson() {
  return useMutation({
    mutationFn: (id: string) =>
      api.delete<{ id: string; removedCalendarLessons: number }>(
        `/api/v1/master-lessons/${id}`,
      ),
    ...useLessonWrite("delete"),
  });
}

export interface DayLessonRow extends CalendarLessonRow {
  teachers: Array<{ role: string; teacherId: string }>;
  /** Where the lesson stood before it was first moved for its day (V1a); all null on a lesson that stands where it was laid. */
  movedFromDate?: string | null;
  movedFromStartsAt?: string | null;
  movedFromEndsAt?: string | null;
  movedFromRoomId?: string | null;
  /** When the lesson was added for its date (G6); null on one from the grundschema. */
  addedAt?: string | null;
}

/** Calendar lessons for one date, including teacher assignments (admin day view). */
export function useDayLessons(date: string) {
  return useQuery({
    queryKey: ["dayLessons", date],
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("CalendarLessons")
        .select(
          "id, subjectId, studentGroupId, roomId, date, startsAt, endsAt, status, note, movedFromDate, movedFromStartsAt, movedFromEndsAt, movedFromRoomId, addedAt, teachers:CalendarLessonTeachers(role, teacherId)",
        )
        .eq("date", date)
        .order("startsAt");
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as DayLessonRow[];
    },
  });
}

export function useLessonActions() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["dayLessons"] });
    void queryClient.invalidateQueries({ queryKey: ["calendarLessons"] });
    void queryClient.invalidateQueries({ queryKey: ["teacherLessons"] });
    void queryClient.invalidateQueries({ queryKey: ["teacherAbsenceLessons"] });
    void queryClient.invalidateQueries({ queryKey: ["coverBoard"] });
  };

  const cancel = useMutation({
    // `cause`: why, as a category the timplan's lost minutes are split by
    // (CalendarLessons.cancelCause). The absence page says TEACHER_UNAVAILABLE;
    // a cancel without one is the school's own, MANUAL on the gateway.
    mutationFn: ({ id, reason, cause }: { id: string; reason?: string; cause?: SingleCancelCause }) =>
      api.patch(`/api/v1/calendar-lessons/${id}/cancel`, {
        ...(reason ? { reason } : {}),
        ...(cause ? { cause } : {}),
      }),
    onSuccess: invalidate,
  });
  const reinstate = useMutation({
    // `stops`: what the lesson meets now that it goes ahead again. Said, never refused.
    mutationFn: (id: string) => api.patch<{ stops?: DayMoveStop[] }>(`/api/v1/calendar-lessons/${id}/reinstate`, {}),
    onSuccess: invalidate,
  });
  const substitute = useMutation({
    mutationFn: ({ id, teacherId, note }: { id: string; teacherId: string; note?: string }) =>
      // `warnings`: the staffing policy's behörighet question, asked of the
      // vikarie on the lesson's date. Never a refusal — see the gateway.
      api.patch<{ warnings?: StaffingWarning[] }>(`/api/v1/calendar-lessons/${id}/substitute`, {
        teacherId,
        ...(note ? { note } : {}),
      }),
    onSuccess: invalidate,
  });
  const changeRoom = useMutation({
    mutationFn: ({ id, roomId, note }: { id: string; roomId: string | null; note?: string }) =>
      api.patch(`/api/v1/calendar-lessons/${id}/room-change`, {
        roomId,
        ...(note ? { note } : {}),
      }),
    onSuccess: invalidate,
  });

  return { cancel, reinstate, substitute, changeRoom };
}

export interface SubstituteSuggestion {
  teacherId: string;
  isPrimary: boolean;
  /**
   * The strongest behörighet the candidate holds for the lesson's subject and
   * grade span, or null when they hold none — the gateway ranks on it when
   * the school has recorded any qualifications at all, and still lists the
   * teachers who merely teach the subject, ranked last. Absent on an older
   * API build, which the picker reads as null.
   */
  qualificationKind?: TeacherQualificationKind | null;
}

/** Qualified, currently-free teachers who can cover a lesson (server-ranked). */
export function useSubstituteSuggestions(lessonId: string | null) {
  return useQuery({
    queryKey: ["substituteSuggestions", lessonId],
    enabled: lessonId !== null,
    queryFn: () =>
      api.get<SubstituteSuggestion[]>(
        `/api/v1/calendar-lessons/${lessonId}/substitute-suggestions`,
      ),
  });
}

/**
 * Scheduled lessons taught by one teacher over a date range — the affected
 * lessons a school admin needs to cover when a teacher is out. Direct Supabase
 * read under RLS (admins see all school lessons); the inner join restricts to
 * lessons where this teacher is assigned.
 */
export function useTeacherAbsenceLessons(
  teacherId: string | null,
  from: string,
  to: string,
) {
  return useQuery({
    queryKey: ["teacherAbsenceLessons", teacherId, from, to],
    enabled: teacherId !== null,
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("CalendarLessons")
        .select(
          "id, subjectId, studentGroupId, roomId, date, startsAt, endsAt, status, note, teachers:CalendarLessonTeachers!inner(role, teacherId)",
        )
        .gte("date", from)
        .lte("date", to)
        .eq("status", "SCHEDULED")
        .eq("teachers.teacherId", teacherId!)
        .order("startsAt");
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as DayLessonRow[];
    },
  });
}

// ---------------------------------------------------------------------------
// Schedule versions (snapshots / restore)
// ---------------------------------------------------------------------------

export interface ScheduleVersion {
  id: string;
  academicYearId: string;
  name: string;
  lessonCount: number;
  createdAt: string;
}

export interface VersionLesson {
  /**
   * The lesson's id when the version was saved, said only on a lesson that is in a band (a lesson cut from another, or one another was cut from). A label inside the version and no key into
   * the year: `splitOfId` of another lesson of the same version names it. Absent on a version saved before E6-2b del 3 — see VersionLesson in src/calendar/schedule-versions.service.ts.
   */
  id?: string;
  /** The `id` of the lesson of this version that this one was cut from. */
  splitOfId?: string | null;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId?: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isLocked: boolean;
  /** Laid by Generera (true) or by hand (false). Absent in a snapshot from before the field, read as by hand: see VersionLesson in the gateway. */
  isGenerated?: boolean;
  /** Written by Generera from a förläggning. Absent is false. */
  fromPlacement?: boolean;
  /** The rules the lesson stands against on purpose (`FRAME`, `LUNCH`). Said only on a lesson that has one. */
  exemptFrom?: string[];
  /**
   * On the tray when the snapshot was taken. Absent in snapshots stored before
   * the gateway carried it, and read there as false — see VersionLesson in
   * src/calendar/schedule-versions.service.ts.
   */
  isParked?: boolean;
  extraGroupIds?: string[];
  studentIds?: string[];
  /**
   * Absent in snapshots stored before the gateway carried it, and restored as
   * ALL_WEEKS — see VersionLesson in src/calendar/schedule-versions.service.ts.
   */
  recurrence?: LessonRecurrence;
  /** YYYY-MM-DD. Absent or null means from the start of the academic year. */
  startDate?: string | null;
  /** YYYY-MM-DD. Absent or null means until the year ends. */
  endDate?: string | null;
}

/** Snapshot content, used for diffing a version against the live timetable. */
export function useScheduleVersionDetail(versionId: string | null) {
  return useQuery({
    queryKey: ["scheduleVersionDetail", versionId],
    enabled: versionId !== null,
    queryFn: () =>
      api.get<ScheduleVersion & { lessons: VersionLesson[] }>(
        `/api/v1/schedule-versions/${versionId}`,
      ),
  });
}

export function useScheduleVersions(academicYearId: string | null) {
  return useQuery({
    queryKey: ["scheduleVersions", academicYearId],
    enabled: academicYearId !== null,
    queryFn: () =>
      api.get<ScheduleVersion[]>(
        `/api/v1/schedule-versions?academicYearId=${academicYearId}`,
      ),
  });
}

/**
 * What a restore answers. In Direkt `calendar` says what it did to the published lessons (src/calendar/restore-calendar.ts): the
 * rows that stand under a lesson the version holds unchanged (kept as it is), the rows moved to where the restored lesson stands, the rows taken off, how many of those somebody had
 * worked on and, of them, how many only let go of a pupil's move (`lapsed`, which a gateway from before it leaves out), and how many people were told (`told`, which a gateway from
 * before the notice leaves out). It is in every answer in Direkt, with zeros for a year with nothing published (g531 L-1); a gateway from before that leaves it out for such a year,
 * and it is absent in Utkast.
 */
export interface RestoreResult {
  restoredLessons: number;
  safetyVersionId: string;
  calendar?: { kept: number; moved: number; removed: number; handChanged: number; lapsed?: number; told?: number; unlaid?: number };
  /**
   * What the restored week breaks and the week before did not: class-days with no lunch break (LUNCH_BREAK_TAKEN), lessons on a rast (LESSON_ON_RAST) and
   * days past "Max lektioner per dag" (DAY_CAP_PASSED).
   */
  warnings?: StaffingWarning[];
}

export function useScheduleVersionActions() {
  const queryClient = useQueryClient();
  const invalidateVersions = () => {
    void queryClient.invalidateQueries({ queryKey: ["scheduleVersions"] });
  };
  const invalidateSchedule = () => {
    invalidateVersions();
    void queryClient.invalidateQueries({ queryKey: ["masterLessons"] });
    void queryClient.invalidateQueries({ queryKey: ["calendarLessons"] });
    void queryClient.invalidateQueries({ queryKey: ["teacherLessons"] });
  };

  const save = useMutation({
    mutationFn: (body: { academicYearId: string; name: string }) =>
      api.post<ScheduleVersion>("/api/v1/schedule-versions", body),
    onSuccess: invalidateVersions,
  });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api.patch<ScheduleVersion>(`/api/v1/schedule-versions/${id}`, { name }),
    // The list says the new name, and so does a version that is being compared.
    onSuccess: () => {
      invalidateVersions();
      void queryClient.invalidateQueries({ queryKey: ["scheduleVersionDetail"] });
    },
  });
  const restore = useMutation({
    // A bare id is a restore that has been told nothing; `confirmHandChanged` is the count the gateway said (409 RESTORE_LOSES_HAND_WORK) and the reader accepted.
    mutationFn: (input: string | { id: string; confirmHandChanged?: number }) => {
      const { id, confirmHandChanged } = typeof input === "string" ? { id: input, confirmHandChanged: undefined } : input;
      return api.post<RestoreResult>(
        `/api/v1/schedule-versions/${id}/restore`,
        confirmHandChanged === undefined ? {} : { confirmHandChanged },
      );
    },
    onSuccess: invalidateSchedule,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/schedule-versions/${id}`),
    onSuccess: invalidateVersions,
  });

  return { save, rename, restore, remove };
}

// ---------------------------------------------------------------------------
// Room optimisation (salsoptimering)
// ---------------------------------------------------------------------------

/** Whose walking the optimisation minimises. Both kinds are always reported. */
export type RoomWalkers = "TEACHERS" | "GROUPS" | "BOTH";

/**
 * How much somebody walks, counted over each pair of consecutive lessons.
 *
 * A building change is never also counted as a floor change, and an unknown
 * floor never counts — the engine owns the rule; the web only displays it.
 */
export interface Walk {
  roomChanges: number;
  floorChanges: number;
  buildingChanges: number;
}

export interface RoomMove {
  lessonId: string;
  fromRoomId: string;
  toRoomId: string;
}

export interface RoomProposal {
  status: "OPTIMAL" | "FEASIBLE";
  /** A digest of everything the proposal read; apply refuses it once stale. */
  basis: string;
  changes: RoomMove[];
  teachers: { before: Walk; after: Walk };
  groups: { before: Walk; after: Walk };
  missedWishes: { before: number; after: number };
  /** Every teacher or group whose walk changed — ids only, never names. */
  walkers: Array<{ kind: "TEACHER" | "GROUP"; id: string; before: Walk; after: Walk }>;
  /** Lessons already sharing a room with an overlapping lesson, left alone. */
  frozenLessonIds: string[];
  roomsTotal: number;
  roomsWithoutFloor: number;
}

export interface RoomApplyResult {
  updated: number;
  /** The basis AFTER the change — what an undo has to present. */
  basis: string;
  versionId: string;
  /**
   * Published calendar lessons whose room followed along: future, still
   * SCHEDULED and without attendance — the rule a hand-made room change
   * follows. Past lessons and ones already taken or moved by hand keep theirs.
   */
  calendarUpdated: number;
}

export function useRoomOptimization() {
  const queryClient = useQueryClient();

  /*
   * A mutation, not a query, although nothing is written. It is a solve of up
   * to ten seconds that the admin asks for by pressing a button; as a query it
   * would be cached under a key and re-run on window focus, starting the
   * solver again behind a dialog that already shows its answer.
   */
  const propose = useMutation({
    mutationFn: (body: { academicYearId: string; walkers: RoomWalkers }) =>
      api.post<RoomProposal>("/api/v1/optimization/rooms/proposal", body),
  });

  /*
   * Apply writes the lessons' rooms and a "Före salsoptimering" version in one
   * transaction, and moves the room of the future calendar lessons made from
   * them, so every one of those lists is out of date afterwards. Undo is this
   * same call with the moves reversed, and moves the calendar back.
   *
   * The calendar keys are every query that shows a calendar lesson's room —
   * the month view, a teacher's schedule, the day planner, the absence list and
   * a single lesson. With a 30-second staleTime, one left out would show the
   * old room to somebody who looked a moment before.
   */
  const apply = useMutation({
    mutationFn: (body: { academicYearId: string; basis: string; changes: RoomMove[] }) =>
      api.post<RoomApplyResult>("/api/v1/optimization/rooms/apply", body),
    onSuccess: () => {
      for (const key of [
        "masterLessons",
        "scheduleVersions",
        "calendarLessons",
        "teacherLessons",
        "dayLessons",
        "teacherAbsenceLessons",
        "lesson",
      ]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });

  return { propose, apply };
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export interface GroupAttendanceRow {
  studentId: string;
  status: "UNKNOWN" | "PRESENT" | "ABSENT" | "LATE" | "EXCUSED";
  lesson: { id: string; date: string; startsAt: string; endsAt: string } | null;
}

/**
 * All attendance records for a class within a date window (admin reports).
 *
 * The gateway filters by the PUPIL's home class, not the lesson's primary
 * class, so electives and multi-class lessons count toward the right class;
 * the window is the lessons' dates, both ends included, and the answer stops
 * at 20 000 records as the PostgREST read did. A whole class's attendance is
 * a read the läslogg records, which is why it is not PostgREST's any more.
 */
/** The longest period the class report reads at once: the gateway's GROUP_ATTENDANCE_MAX_DAYS. */
export const GROUP_ATTENDANCE_MAX_DAYS = 400;

/**
 * Why a class report's period cannot be read, or null when it can: one that
 * ends before it begins, or one longer than the gateway answers (a 400 it
 * would refuse, which the page would only show as "try again later").
 */
export function attendanceRangeProblem(fromDate: string, toDate: string): "ORDER" | "TOO_LONG" | null {
  if (toDate < fromDate) return "ORDER";
  const days = (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000;
  return days > GROUP_ATTENDANCE_MAX_DAYS ? "TOO_LONG" : null;
}

export function useGroupAttendance(
  groupId: string | null,
  fromDate: string,
  toDate: string,
) {
  return useQuery({
    queryKey: ["groupAttendance", groupId, fromDate, toDate],
    // A period the gateway would refuse is not asked: the page says why.
    enabled: groupId !== null && attendanceRangeProblem(fromDate, toDate) === null,
    queryFn: async () =>
      (
        await api.get<{ records: GroupAttendanceRow[] }>(
          `/api/v1/attendance/groups/${encodeURIComponent(groupId!)}/records?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`,
        )
      ).records,
  });
}

export interface AttendanceEntryInput {
  studentId: string;
  status: "PRESENT" | "ABSENT" | "LATE" | "EXCUSED" | "UNKNOWN";
  note?: string;
}

export function useReportAttendance() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { calendarLessonId: string; records: AttendanceEntryInput[] }) =>
      api.post<{ created: number; updated: number }>("/api/v1/attendance/report", body),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: ["lessonAttendance", variables.calendarLessonId],
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Guardian links (admin). The guardian dashboard's own reads and writes —
// children, absence reports, leave requests — live in lib/guardian-queries.ts.
// ---------------------------------------------------------------------------

/**
 * Guardians linked to one student (admin management view), from the gateway:
 * who a pupil's guardians are is a read of two people's data, which the
 * läslogg records.
 */
export function useStudentGuardians(studentId: string | null) {
  return useQuery({
    queryKey: ["studentGuardians", studentId],
    enabled: studentId !== null,
    queryFn: () =>
      api.get<
        Array<{
          id: string;
          guardianId: string;
          guardian: Pick<Person, "id" | "firstName" | "lastName" | "email">;
        }>
      >(`/api/v1/guardian-links?studentId=${encodeURIComponent(studentId!)}`),
  });
}

export function useGuardianLinkActions() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["studentGuardians"] });
    void queryClient.invalidateQueries({ queryKey: GUARDIAN_KEYS.myChildren });
  };
  const link = useMutation({
    mutationFn: (body: { guardianId: string; studentId: string }) =>
      api.post("/api/v1/guardian-links", body),
    onSuccess: invalidate,
  });
  const unlink = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/guardian-links/${id}`),
    onSuccess: invalidate,
  });
  return { link, unlink };
}

// ---------------------------------------------------------------------------
// Room bookings (Skola24 Lokal parity)
// ---------------------------------------------------------------------------

/**
 * Room bookings overlapping a date range. Direct Supabase read under RLS:
 * teachers see their own + all school bookings; admins see everything.
 * `status` filters the set (e.g. the admin approval inbox).
 */
export function useRoomBookings(
  fromDate: string,
  toDate: string,
  status?: RoomBookingStatus,
) {
  return useQuery({
    queryKey: ["roomBookings", fromDate, toDate, status ?? null],
    queryFn: async () => {
      const supabase = createClient();
      let query = supabase
        .from("RoomBookings")
        .select(
          "id, roomId, bookedById, title, startsAt, endsAt, status, decidedById, decidedAt, decisionNote, createdAt",
        )
        // Bookings that overlap [from, to): start before the range end AND end
        // after the range start (dates are day-granular here).
        .lt("startsAt", `${toDate}T23:59:59.999Z`)
        .gt("endsAt", `${fromDate}T00:00:00.000Z`)
        .order("startsAt");
      if (status) query = query.eq("status", status);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return (data ?? []) as RoomBooking[];
    },
  });
}

/** Admin approval inbox: all school bookings by status (most recent first). */
export function useRoomBookingRequests(status?: RoomBookingStatus) {
  return useQuery({
    queryKey: ["roomBookings", "inbox", status ?? null],
    queryFn: async () => {
      const supabase = createClient();
      let query = supabase
        .from("RoomBookings")
        .select(
          "id, roomId, bookedById, title, startsAt, endsAt, status, decidedById, decidedAt, decisionNote, createdAt",
        )
        .order("createdAt", { ascending: false })
        .limit(200);
      if (status) query = query.eq("status", status);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return (data ?? []) as RoomBooking[];
    },
  });
}

/** The signed-in user's own room bookings (upcoming first). */
export function useMyRoomBookings(userId: string) {
  return useQuery({
    queryKey: ["myRoomBookings", userId],
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("RoomBookings")
        .select(
          "id, roomId, bookedById, title, startsAt, endsAt, status, decidedById, decidedAt, decisionNote, createdAt",
        )
        .eq("bookedById", userId)
        .order("startsAt", { ascending: false })
        .limit(100);
      if (error) throw new Error(error.message);
      return (data ?? []) as RoomBooking[];
    },
  });
}

export function useRoomBookingActions() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["roomBookings"] });
    void queryClient.invalidateQueries({ queryKey: ["myRoomBookings"] });
  };

  const book = useMutation({
    mutationFn: (body: {
      roomId: string;
      title: string;
      startsAt: string;
      endsAt: string;
    }) => api.post("/api/v1/room-bookings", body),
    onSuccess: invalidate,
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api.patch(`/api/v1/room-bookings/${id}/cancel`, {}),
    onSuccess: invalidate,
  });
  const decide = useMutation({
    mutationFn: ({
      id,
      status,
      note,
    }: {
      id: string;
      status: "APPROVED" | "REJECTED";
      note?: string;
    }) =>
      api.patch(`/api/v1/room-bookings/${id}/decide`, {
        status,
        ...(note ? { note } : {}),
      }),
    onSuccess: invalidate,
  });

  return { book, cancel, decide };
}

export interface GroupMembershipRow {
  studentId: string;
  studentGroupId: string;
}

/**
 * Every teaching-group membership in the school, as id pairs.
 *
 * From the gateway in one answer. This is the table that exceeds PostgREST's
 * thousand-row cap — one row per student per group, so an ordinary secondary
 * school passes it several times over — and it was paged for that until the
 * läslogg moved it: which pupils sit in which groups is a read of every
 * pupil's data, which the gateway records.
 */
export function useGroupMemberships() {
  return useQuery({
    queryKey: ["groupMemberships"],
    queryFn: () => api.get<GroupMembershipRow[]>("/api/v1/student-groups/memberships"),
  });
}

export interface GroupMember {
  id: string;
  firstName: string;
  lastName: string;
  homeGroupId: string | null;
}

export function useGroupMembers(groupId: string | null) {
  return useQuery({
    queryKey: ["groupMembers", groupId],
    enabled: groupId !== null,
    queryFn: () => api.get<GroupMember[]>(`/api/v1/student-groups/${groupId}/members`),
  });
}

export function useSetGroupMembers() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ groupId, studentIds }: { groupId: string; studentIds: string[] }) =>
      api.put<{ count: number }>(`/api/v1/student-groups/${groupId}/members`, {
        studentIds,
      }),
    onSuccess: (_data, { groupId }) => {
      void queryClient.invalidateQueries({ queryKey: ["groupMembers", groupId] });
      void queryClient.invalidateQueries({ queryKey: ["groupMemberships"] });
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
      void queryClient.invalidateQueries({ queryKey: ["lessonRoster"] });
      // Next year's förberäknade klasslistor count the teaching-group rows that
      // no longer fit (YEAR_ROSTERS_KEY in lib/projected-rosters.ts, spelled
      // out here so this module does not import that one).
      void queryClient.invalidateQueries({ queryKey: ["people", "yearRosters"] });
    },
  });
}

// ---------------------------------------------------------------------------
// CSV import — browser-parsed rows (web/lib/csv.ts) posted to the typed
// import endpoints (src/import). ESM hoists this import; it lives down here
// so the section stays a pure append.
// ---------------------------------------------------------------------------

import type { ImportKind } from "@/lib/csv";

/** Mirror of the API's ImportReport (src/import/dto/import.dto.ts). */
export interface ImportReport {
  created: number;
  skipped: number;
  /**
   * Rows that matched something already there and were WRITTEN OVER.
   *
   * Optional, and deliberately so: the six older kinds are create-or-skip and
   * never touch an existing row, so they answer without this field and the
   * result view they render must stay exactly what it was. Only the timplan
   * import updates, because a timplan is a document a school iterates on —
   * see IMPORT_UPDATES_ROWS below.
   */
  updated?: number;
  /**
   * Links between a guardian and a pupil the upload wrote. Only the guardian
   * import answers it; there `created` is the guardians made and `skipped`
   * the rows whose link was there already.
   */
  linked?: number;
  /**
   * The file's rows as Excel numbers them, when the dialog posted them; else 1-based positions.
   *
   * `failure` is on the row a LATER batch stopped at: the gateway's refusal itself (an ApiError), which the result says in the
   * reader's language (lib/api-error-text.ts) where `message` is its English `detail`. A row the gateway named in its own report
   * has none: its `message` is the import service's Swedish sentence.
   */
  errors: { row: number; message: string; failure?: unknown }[];
  /**
   * Rows that were SAVED but that the school's tjänstefördelning policy warns
   * about (src/import/dto/import.dto.ts ImportWarning): an obehörig lärare or
   * one taken past their mål. Only the timplan import sends it; a row the
   * policy REFUSES is in `errors` instead, because it was not written.
   * `message` is the gateway's Swedish sentence, the same voice as `errors`.
   */
  warnings?: {
    row: number;
    code: string;
    /** The catalogue's arguments, so the sentence renders in the reader's language. */
    params?: Record<string, string | number>;
    /** The gateway's Swedish sentence: the fallback for a code the web lacks. */
    message: string;
  }[];
}

const IMPORT_ENDPOINTS: Record<ImportKind, string> = {
  subjects: "/api/v1/import/subjects",
  students: "/api/v1/import/students",
  teachers: "/api/v1/import/teachers",
  classes: "/api/v1/import/groups",
  teachingGroups: "/api/v1/import/group-members",
  roomTypes: "/api/v1/import/room-types",
  rooms: "/api/v1/import/rooms",
  requirements: "/api/v1/import/requirements",
  teacherQualifications: "/api/v1/import/teacher-qualifications",
  teacherDuties: "/api/v1/import/teacher-duties",
  guardians: "/api/v1/import/guardians",
};

/** Kinds whose payload carries the academic year the rows belong to. */
export const IMPORT_NEEDS_YEAR: Record<ImportKind, boolean> = {
  // Subjects belong to the school, like room types — not to a läsår.
  subjects: false,
  students: true,
  teachers: false,
  classes: true,
  teachingGroups: true,
  // Room types belong to the school, not to a läsår — the same slöjdsal
  // exists across every year. So do the salar.
  roomTypes: false,
  rooms: false,
  // A timplan is written for one läsår and only means anything inside it: the
  // same 7A reads three NO one year and two the next. The year comes from the
  // dialog, like teachingGroups — never from a column in the file, where it
  // would let one upload scatter rows across several years.
  requirements: true,
  // A legitimation belongs to the person, not to a läsår: the same row is
  // true in August and the next August. The teachers import's optional post
  // columns DO land in a year — the active one, resolved on the gateway,
  // because the people page has no year picker to hand over.
  teacherQualifications: false,
  // An uppdrag is per läsår, like the post it sits beside: Mentor 7B is a
  // different 7B next year.
  teacherDuties: true,
  // A guardian and the link to a pupil are not per läsår.
  guardians: false,
};

/** Result of inviting one person. */
export interface InvitationResult {
  id: string;
  /** False when the address already had an account — no mail was sent. */
  emailSent: boolean;
  /**
   * True when the invitation moved the person's login to the address their
   * row now has. With `emailSent` false nobody has told them; their old
   * address no longer signs in. Optional while a gateway without it may
   * still answer.
   */
  loginMoved?: boolean;
  /**
   * True when the login is another school's too (Flera skolor per
   * inloggning): the person signs in as before and finds this school in
   * their switcher. Optional while a gateway without it may still answer.
   */
  sharedLogin?: boolean;
}

/** Result of inviting a selection. */
export interface BulkInvitationReport {
  sent: number;
  alreadyRegistered: number;
  /** People with no address to send to (Personer utan e-postadress); absent from a gateway older than the web. */
  noAddress?: number;
  /** People skipped because they were invited already: they get no second invitation. Absent from a gateway older than the web. */
  alreadyInvited?: number;
  errors: { userId: string; message: string }[];
  /** The project's mail limit was spent: the rest of the people were not tried (`notTried` says how many). */
  stopped?: "RATE_LIMITED";
  notTried?: number;
}

/** GET /api/v1/users/invitation-channel: how an invitation reaches the person (the administrator's start page, the mass invitation). */
export interface InvitationChannel {
  /** False where the API has no way to make a login: no invitation can go. */
  configured: boolean;
  /** What the operator has said of the project's sender (AUTH_SMTP): its own SMTP, or nothing. */
  smtp: "CUSTOM" | "NOT_STATED";
  /** The project's mail limit an hour, as the operator said it (AUTH_EMAIL_LIMIT_PER_HOUR), or null. */
  perHour: number | null;
}

export function useInvitationChannel() {
  return useQuery({
    queryKey: ["dashboard", "invitationChannel"],
    queryFn: () => api.get<InvitationChannel>("/api/v1/users/invitation-channel"),
    staleTime: 5 * 60_000,
  });
}

/**
 * Sending invitations is deliberately separate from creating people: a school
 * builds its roster long before term starts, and adding somebody to the
 * catalog must not put mail in their inbox.
 */
export function useInvitations() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["people"] });
  };

  return {
    inviteOne: useMutation({
      mutationFn: (userId: string) =>
        api.post<InvitationResult>(`/api/v1/users/${userId}/invite`, {}),
      onSuccess: invalidate,
    }),
    // One part of a mass invitation (web/lib/mass-invitation.ts sends twenty at a time). It does not invalidate the people: a run of
    // fifteen parts would read the school's whole register fifteen times, and every read of it is recorded in the läslogg. The dialog says
    // when the run has ended (`endRun`).
    inviteMany: useMutation({
      mutationFn: (userIds: string[]) =>
        api.post<BulkInvitationReport>("/api/v1/users/invitations", { userIds }),
    }),
    /** The register as it is now, read again and put in the cache: what a run taken up again is asked of, never what the page remembers. */
    readPeople: async (): Promise<Person[]> => {
      const people = sortByPersonName(await api.get<Person[]>("/api/v1/users"));
      queryClient.setQueryData(["people"], people);
      return people;
    },
    endRun: invalidate,
  };
}

/**
 * WISH pays a price per lesson placed elsewhere; LOCK forbids everywhere else.
 *
 * One table, two kinds, because they differ in one field — and two lists on
 * screen, because they compose differently and a school must not state a wish
 * believing it is a promise.
 */
export type RoomRuleKind = "WISH" | "LOCK";

export interface RoomPreference {
  id: string;
  subjectId: string;
  kind: RoomRuleKind;
  /** Both null means every year. Matched by containment, not overlap. */
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  roomTypeId: string | null;
  weight: number;
  rooms: { roomId: string }[];
}

export interface RoomPreferenceInput {
  subjectId: string;
  kind?: RoomRuleKind;
  minGradeLevel?: number | null;
  maxGradeLevel?: number | null;
  roomTypeId?: string | null;
  roomIds?: string[];
  weight?: number;
}

/**
 * Soft room wishes — "NO helst i labbet".
 *
 * Read through the API rather than straight from Supabase like the other
 * lists: the rule spans two tables, and the join belongs on the server rather
 * than in every page that wants to show it.
 */
export function useRoomPreferences() {
  return useQuery({
    queryKey: ["roomPreferences"],
    queryFn: () => api.get<RoomPreference[]>("/api/v1/room-preferences"),
  });
}

export function useRoomPreferenceActions() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["roomPreferences"] });
  };

  return {
    create: useMutation({
      mutationFn: (input: RoomPreferenceInput) =>
        api.post<RoomPreference>("/api/v1/room-preferences", input),
      onSuccess: invalidate,
    }),
    update: useMutation({
      mutationFn: ({ id, ...input }: RoomPreferenceInput & { id: string }) =>
        api.patch<RoomPreference>(`/api/v1/room-preferences/${id}`, input),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api.delete(`/api/v1/room-preferences/${id}`),
      onSuccess: invalidate,
    }),
  };
}

export interface ImportCsvInput {
  kind: ImportKind;
  /** Required where IMPORT_NEEDS_YEAR says so; stripped everywhere else. */
  academicYearId?: string;
  /** Typed rows from the map*Rows helpers in web/lib/csv.ts. */
  rows: Array<Record<string, unknown>>;
  /**
   * Which columns the FILE had, for a kind that updates rather than skips.
   *
   * The rows themselves cannot carry it. They omit a key whose column was
   * absent, but the API's ValidationPipe runs class-transformer, which
   * materialises every declared property — so the omission is gone by the time
   * the service reads the row, and an absent column looks exactly like a cell
   * the school cleared on purpose. For an import that overwrites, those two
   * mean opposite things, and getting it wrong empties a field across a whole
   * läsår without a single error in the report.
   *
   * Travels with every batch, because each batch is validated on its own.
   */
  columns?: string[];
  /**
   * Each row's row in the file (ParsedCsv.rowNumbers), sliced with the rows:
   * the gateway then names the line the school edits, and its rows need no
   * shifting by the batch offset.
   */
  rowNumbers?: number[];
}

/**
 * One mutation for every import kind: the kind picks the endpoint and the body
 * shape (IMPORT_NEEDS_YEAR decides whether the läsår travels with it). Every
 * reader an import can affect is refreshed — people (students/teachers),
 * groups (classes and on-the-fly teaching groups), both membership views, and
 * the timplan.
 */
/**
 * Rows the API accepts in one request, per kind — the @ArrayMaxSize on each
 * import DTO. A school's real file routinely exceeds these (5400 teaching-group
 * memberships is an ordinary secondary school), so uploads are split here
 * rather than refused: the caps exist to bound one request, not to cap what a
 * school may import.
 */
export const IMPORT_MAX_ROWS: Record<ImportKind, number> = {
  subjects: 500,
  students: 500,
  teachers: 500,
  classes: 500,
  teachingGroups: 2000,
  roomTypes: 200,
  rooms: 500,
  // A full timplan is groups × subjects: forty groups and fifteen subjects is
  // 600 rows before anyone has done anything unusual, so this cap is reached by
  // an ordinary school and the batching above is what carries it. 1000 rather
  // than the 500 people get, because a requirement row is nine short fields and
  // an ordinary school's whole timplan then fits in one request instead of two.
  //
  // The number is ImportRequirementsDto's `@ArrayMaxSize`, and every entry in
  // this map is its DTO's. import-batching.test.ts asserts the whole map
  // against a literal, which catches a cap CHANGED here without a thought — it
  // does not read the DTO, so it cannot catch the two drifting apart if the
  // server side moves. Keeping them equal is a discipline, not something the
  // suite enforces: a client value below the DTO's still works, which is
  // exactly why the drift is easy to miss.
  requirements: 1000,
  // ImportTeacherQualificationsDto's @ArrayMaxSize: a school's whole table is
  // teachers × subjects, a few hundred rows, so one request carries it.
  teacherQualifications: 2000,
  // ImportTeacherDutiesDto's: eighty teachers with five uppdrag each is 400.
  teacherDuties: 2000,
  // ImportGuardiansDto's: a row can make a person, as the people files' rows can.
  guardians: 500,
};

/**
 * Kinds whose import WRITES OVER a row that is already there.
 *
 * The timplan is the only one, and it is not an oversight in the other six: a
 * timplan is a document a school iterates on — export it, change two numbers
 * in Excel, upload it again — and a create-only import would have made that
 * round trip do nothing at all, every row skipped as "already exists".
 *
 * What it does NOT do is delete. A row removed from the file stays in the
 * timplan, because the file is an addendum and not the truth: an admin who
 * uploads a spreadsheet holding only årskurs 7 has not said the rest of the
 * school teaches nothing. That is a surprise if you assume otherwise, so the
 * dialog says it in words before the upload rather than leaving it here.
 */
export const IMPORT_UPDATES_ROWS: Record<ImportKind, boolean> = {
  subjects: false,
  students: false,
  teachers: false,
  classes: false,
  teachingGroups: false,
  roomTypes: false,
  rooms: false,
  requirements: true,
  // An existing (teacher, subject) row takes the file's span and kind: a
  // behörighet is a document the school corrects, like the timplan, and a
  // create-only import would skip every correction as "already exists".
  teacherQualifications: true,
  // Identified by teacher, typ and benämning; a changed row is updated.
  teacherDuties: true,
  // A guardian who exists gets the link and nothing else, and a link is there or not.
  guardians: false,
};

/**
 * Uploads `rows` in sequential batches and merges the reports into one.
 *
 * Sequential, not parallel: people imports send one invitation per created row
 * and the endpoint is rate-limited, so overlapping batches would trade a
 * working import for a 429.
 *
 * A failing batch does not discard the ones before it. Every import is
 * row-wise idempotent — re-uploading the same file skips what already
 * exists — so reporting the partial result and what stopped it lets the admin
 * simply upload the file again, rather than wondering which half landed.
 *
 * If the FIRST batch fails there is no partial result to preserve, and the
 * error is rethrown: a small file that failed outright is a failure, not a
 * report saying nothing was imported.
 */
export async function importCsvInBatches({
  kind,
  academicYearId,
  rows,
  columns,
  rowNumbers,
}: ImportCsvInput): Promise<ImportReport> {
  const size = IMPORT_MAX_ROWS[kind];
  const merged: ImportReport = { created: 0, skipped: 0, errors: [] };

  for (let offset = 0; offset < rows.length; offset += size) {
    const batch = rows.slice(offset, offset + size);
    try {
      const report = await api.post<ImportReport>(
        IMPORT_ENDPOINTS[kind],
        {
          ...(IMPORT_NEEDS_YEAR[kind] ? { academicYearId } : {}),
          ...(columns ? { columns } : {}),
          ...(rowNumbers ? { rowNumbers: rowNumbers.slice(offset, offset + size) } : {}),
          rows: batch,
        },
      );
      // Tolerant of a sparse body: a proxy or an older API build may answer
      // without every field, and losing the whole import over a missing
      // counter would be a worse failure than an under-reported one.
      merged.created += report?.created ?? 0;
      merged.skipped += report?.skipped ?? 0;
      // Only summed when the answer actually carried it, so the field stays
      // absent for the six create-only kinds and their result view is
      // untouched. `(merged.updated ?? 0) + …` unconditionally would have put
      // a 0 on every import there is, and "0 uppdaterade" on a student upload
      // is a sentence about a thing that cannot happen.
      if (typeof report?.updated === "number") {
        merged.updated = (merged.updated ?? 0) + report.updated;
      }
      if (typeof report?.linked === "number") {
        merged.linked = (merged.linked ?? 0) + report.linked;
      }
      // Row numbers come back as the file's when they were posted, and
      // 1-based within the batch otherwise; shift only those.
      const shift = rowNumbers ? 0 : offset;
      for (const error of report?.errors ?? []) {
        merged.errors.push({ ...error, row: error.row + shift });
      }
      // Same shift, and the same "only when it came back" as `updated`: a
      // students upload has no policy to warn about and must not grow an
      // empty list in its result.
      if (Array.isArray(report?.warnings)) {
        merged.warnings ??= [];
        for (const warning of report.warnings) {
          merged.warnings.push({
            row: warning.row + shift,
            code: warning.code,
            params: warning.params ?? {},
            message: warning.message,
          });
        }
      }

    } catch (error) {
      if (offset === 0) throw error;
      merged.errors.push({
        row: rowNumbers?.[offset] ?? offset + 1,
        message:
          error instanceof Error
            ? error.message
            : "Importen avbröts. Ladda upp filen igen — rader som redan lagts in hoppas över.",
        // The gateway's refusal, read as a shape: a test that replaces "@/lib/api" brings no ApiError class.
        ...(error instanceof Error && typeof (error as { status?: unknown }).status === "number" ? { failure: error } : {}),
      });
      break;
    }
  }

  return merged;
}

export function useImportCsv() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: importCsvInBatches,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["people"] });
      // The guardians a pupil's row opens: vardnadshavare.csv links them.
      void queryClient.invalidateQueries({ queryKey: ["studentGuardians"] });
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
      void queryClient.invalidateQueries({ queryKey: ["groupMemberships"] });
      void queryClient.invalidateQueries({ queryKey: ["groupMembers"] });
      // Prefix match, so every year's timplan is refetched and not just the
      // one the dialog was opened from — ["requirements", yearId] is the key,
      // and an import that landed on the active year while the matrix showed
      // next autumn would otherwise leave the stale one on screen.
      void queryClient.invalidateQueries({ queryKey: ["requirements"] });
      // The staffing surfaces: a teachers file may carry posts, a behörighet
      // file changes the qualification list, and the load report reads both.
      // Their hooks live in lib/staffing-queries.ts, which this module must
      // not import — see lib/staffing-keys.ts for why only the keys are shared.
      void queryClient.invalidateQueries({ queryKey: STAFFING_KEYS.employments });
      void queryClient.invalidateQueries({ queryKey: STAFFING_KEYS.qualifications });
      void queryClient.invalidateQueries({ queryKey: STAFFING_KEYS.load });
      void queryClient.invalidateQueries({ queryKey: STAFFING_KEYS.duties });
      void queryClient.invalidateQueries({ queryKey: STAFFING_KEYS.history });
      // A requirements file staffs and unstaffs rows; any file can move a
      // ranking's figures.
      void queryClient.invalidateQueries({ queryKey: STAFFING_KEYS.unstaffed });
      void queryClient.invalidateQueries({ queryKey: STAFFING_KEYS.suggestions });
      // A requirements file that gives a post another teacher takes the post's release for the engine back.
      void queryClient.invalidateQueries({ queryKey: STAFFING_KEYS.releases });
      // The catalogues a file can add to: salar.csv on the Salar page (and a
      // salstyper.csv beside it), amnen.csv on Ämnen. Without these the page
      // showed the list from before the import for staleTime's 30 s.
      void queryClient.invalidateQueries({ queryKey: ["rooms"] });
      void queryClient.invalidateQueries({ queryKey: ["roomTypes"] });
      void queryClient.invalidateQueries({ queryKey: ["subjects"] });
    },
  });
}
