"use client";

import { lazy, Suspense, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import {
  useCalendarLessons,
  useCalendarLunches,
  useCalendarRasts,
  useGroups,
  useRooms,
  useSubjects,
} from "@/lib/queries";
import {
  calendarLessonToGrid,
  calendarLunchToBand,
  calendarRastToBand,
} from "@/lib/lesson-mapper";
import { sheetFromGrid } from "@/lib/print-sheet";
import { addDays, startOfIsoWeek, toDateString } from "@/lib/utils";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { useProfile } from "@/components/profile-context";
import { WeekSchedule } from "@/components/schedule/week-schedule";

/*
 * "Undervisningstid" (timplan P4): the pupil's hours over their current
 * stadium, as the school published them. Fetched after the page with lazy()
 * — this route is in the core tier, and the card is not what the page is
 * for — and a chunk that does not arrive renders nothing: an optional card
 * must never take the week away.
 */
const TeachingTimeCard = lazy(() =>
  import("@/components/teaching-time-card").then(
    (module) => ({ default: module.TeachingTimeCard }),
    () => ({ default: () => null }),
  ),
);

/*
 * Ämne och läxa for the week (Lektionslogg): what the pupil's teachers wrote
 * for the week's lessons. Lazy for the same two reasons as the card above.
 */
type StudentLessonLogProps = React.ComponentProps<
  typeof import("@/components/lesson-log/student-lesson-log").StudentLessonLog
>;
const StudentLessonLog = lazy<React.ComponentType<StudentLessonLogProps>>(() =>
  import("@/components/lesson-log/student-lesson-log").then(
    (module) => ({ default: module.StudentLessonLog }),
    () => ({ default: () => null }),
  ),
);

/*
 * "Kommande": the pupil's tests, hand-ins, homework and booked exams ahead. A pupil of age reads their own as any other pupil does.
 */
type FamilyComingProps = React.ComponentProps<typeof import("@/components/coming/family-coming-card").FamilyComingCard>;
const FamilyComing = lazy<React.ComponentType<FamilyComingProps>>(() =>
  import("@/components/coming/family-coming-card").then(
    (module) => ({ default: module.FamilyComingCard }),
    () => ({ default: () => null }),
  ),
);

/*
 * A pupil of age applies for their own leave (K6b). Only a pupil whose day of age has come is offered it, and only they
 * download it. A chunk that does not arrive renders nothing, as the cards above.
 */
type AdultPupilLeaveProps = React.ComponentProps<typeof import("@/components/student/adult-leave").AdultPupilLeave>;
const AdultPupilLeave = lazy<React.ComponentType<AdultPupilLeaveProps>>(() =>
  import("@/components/student/adult-leave").then(
    (module) => ({ default: module.AdultPupilLeave }),
    () => ({ default: () => null }),
  ),
);

/*
 * Lärare och vikarie on the pupil's lessons, as the school names them: the
 * family's week read with the pupil's own id, in its own file (see there).
 */
type PupilWeekStaffProps = React.ComponentProps<typeof import("@/components/student/week-staff").PupilWeekStaff>;
const PupilWeekStaff = lazy<React.ComponentType<PupilWeekStaffProps>>(() =>
  import("@/components/student/week-staff").then(
    (module) => ({ default: module.PupilWeekStaff }),
    () => ({ default: () => null }),
  ),
);

export default function StudentSchedulePage() {
  const t = useTranslations("schedule");
  const tLunch = useTranslations("lunch");
  const { profile, school } = useProfile();
  const [weekStart, setWeekStart] = useState(() => startOfIsoWeek(new Date()));

  const fromDate = toDateString(weekStart);
  const toDate = toDateString(addDays(weekStart, 6));
  const [staffByLesson, setStaffByLesson] = useState<ReadonlyMap<string, string>>(() => new Map());

  // RLS scopes this to the student's own group automatically.
  const { data: lessons, isLoading, isError } = useCalendarLessons(fromDate, toDate);
  const { data: lunches } = useCalendarLunches(fromDate, toDate);
  const { data: rasts } = useCalendarRasts(fromDate, toDate);
  const { data: subjects } = useSubjects();
  const { data: groups } = useGroups();
  const { data: rooms } = useRooms();

  const subjectById = useMemo(
    () => new Map((subjects ?? []).map((subject) => [subject.id, subject])),
    [subjects],
  );
  const groupById = useMemo(
    () => new Map((groups ?? []).map((group) => [group.id, group])),
    [groups],
  );
  const roomById = useMemo(
    () => new Map((rooms ?? []).map((room) => [room.id, room])),
    [rooms],
  );

  const gridLessons = useMemo(
    () =>
      (lessons ?? []).map((lesson) => {
        const grid = calendarLessonToGrid(lesson, subjectById, groupById, roomById);
        const staff = staffByLesson.get(lesson.id);
        return staff ? { ...grid, subtitle: grid.subtitle ? `${grid.subtitle} · ${staff}` : staff } : grid;
      }),
    [lessons, subjectById, groupById, roomById, staffByLesson],
  );

  /**
   * The meal of the class whose week this is.
   *
   * Filtered here as well as in the policy, and not as belt and braces: a
   * guardian reading this page has more than one child's class in reach, and a
   * teacher or an administrator has the whole school's. The policy decides what
   * may be read; this decides whose week is on screen. Two comments used to
   * stand here claiming RLS made a filter unnecessary — they were written
   * against a policy that matched the entire school.
   */
  const lunchBands = useMemo(
    () => [
      ...(lunches ?? [])
        .filter((lunch) => lunch.studentGroupId === profile.studentGroupId)
        .map((lunch) => calendarLunchToBand(lunch, tLunch("bandLabel"))),
      // The rasts read the same way, filtered by the same rule and for the same
      // reason: a guardian opening this page has more than one child's class in
      // reach.
      ...(rasts ?? [])
        .filter((rast) => rast.studentGroupId === profile.studentGroupId)
        .map(calendarRastToBand),
    ],
    [lunches, rasts, profile.studentGroupId, tLunch],
  );

  return (
    <Page>
      <PageHeader title={t("title")} subtitle={t("subtitleStudent")} />
      {/* A failed read is said as one, under the week's own arrows, never
          drawn as an empty week. */}
      <WeekSchedule
        weekStart={weekStart}
        onWeekChange={setWeekStart}
        lessons={gridLessons}
        isLoading={isLoading}
        isError={isError}
        bands={lunchBands}
        // The pupil's own week only: any role may open this page, and a
        // teacher's or an admin's view of it is no pupil's week.
        printSheet={
          profile.role === "STUDENT"
            ? () =>
                sheetFromGrid({
                  kind: "PUPIL",
                  title: `${profile.firstName} ${profile.lastName}`,
                  school: school?.name ?? "",
                  weekStart,
                  lessons: gridLessons,
                  meals: (lunches ?? [])
                    .filter((lunch) => lunch.studentGroupId === profile.studentGroupId)
                    .map((lunch) => calendarLunchToBand(lunch, tLunch("bandLabel"))),
                })
            : undefined
        }
      />
      {profile.role === "STUDENT" ? (
        <Suspense fallback={null}>
          <FamilyComing childList={[{ id: profile.id, firstName: profile.firstName }]} />
        </Suspense>
      ) : null}
      {/* A pupil's own cards only: any role may open this page, and the
          gateway answers a STUDENT with their own statement and their own
          lessons' logs whatever is asked. A teacher is refused the route,
          so nobody else asks. */}
      {profile.role === "STUDENT" ? (
        <Suspense fallback={null}>
          <PupilWeekStaff
            studentId={profile.id}
            week={fromDate}
            substituteMarker={t("substituteMarker")}
            onStaff={setStaffByLesson}
          />
          <StudentLessonLog
            from={fromDate}
            to={toDate}
            lessons={lessons ?? []}
            subjectName={new Map((subjects ?? []).map((subject) => [subject.id, subject.name]))}
          />
          <TeachingTimeCard studentId={profile.id} />
        </Suspense>
      ) : null}
      {profile.role === "STUDENT" && profile.ofAge ? (
        <Suspense fallback={null}>
          <AdultPupilLeave pupilId={profile.id} name={`${profile.firstName} ${profile.lastName}`} school={school ?? null} />
        </Suspense>
      ) : null}
    </Page>
  );
}
