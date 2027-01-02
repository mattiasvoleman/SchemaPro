"use client";

import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { dayWithYear, lessonMarks, type FamilySchedule } from "@/lib/family-schedule";
import { Notice } from "@/components/ui/notice";
import { useFamilySchedule } from "@/lib/guardian-schedule-queries";
import { pupilWeekGrid } from "@/lib/pupil-week";
import { sheetFromGrid } from "@/lib/print-sheet";
import { startOfIsoWeek, toDateString } from "@/lib/utils";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { LoadError } from "@/components/ui/load-error";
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
 * The two parts of a pupil of age below are theirs to use, so one whose chunk does not arrive says so. The cards above are
 * optional and render nothing.
 */
function PartFailed({ leave }: { leave?: boolean }) {
  const tOwn = useTranslations("pupilAbsence");
  return <LoadError variant="inline" title={leave ? tOwn("leaveLoadFailed") : tOwn("loadFailed")} hint={tOwn("loadFailedHint")} />;
}

/*
 * A pupil of age applies for their own leave (K6b). Only a pupil whose day of age has come is offered it, and only they
 * download it. The id is the one the absence form's link points at.
 */
type AdultPupilLeaveProps = React.ComponentProps<typeof import("@/components/student/adult-leave").AdultPupilLeave>;
const AdultPupilLeave = lazy<React.ComponentType<AdultPupilLeaveProps>>(() =>
  import("@/components/student/adult-leave").then(
    (module) => ({ default: module.AdultPupilLeave }),
    () => ({ default: () => <div id="own-leave-request"><PartFailed leave /></div> }),
  ),
);

/*
 * A pupil of age reports their own absence. Offered to them alone, and downloaded by them alone, as the leave above.
 */
type OwnAbsenceProps = React.ComponentProps<typeof import("@/components/student/own-absence").OwnAbsence>;
const OwnAbsence = lazy<React.ComponentType<OwnAbsenceProps>>(() =>
  import("@/components/student/own-absence").then(
    (module) => ({ default: module.OwnAbsence }),
    () => ({ default: () => <PartFailed /> }),
  ),
);

/* The menu of the week shown (Matsedel). Lazy, and nothing where its chunk does not arrive: the week never depends on it. */
const WeekMenu = lazy<React.ComponentType<{ from: string }>>(() =>
  import("@/components/school-menu/week-menu").then(
    (module) => ({ default: module.WeekMenu }),
    () => ({ default: () => null }),
  ),
);

export default function StudentSchedulePage() {
  const t = useTranslations("schedule");
  const tLunch = useTranslations("lunch");
  const locale = useLocale();
  const { profile, school } = useProfile();
  const [weekStart, setWeekStart] = useState(() => startOfIsoWeek(new Date()));
  const fromDate = toDateString(weekStart);

  // The pupil's own published week, the read the app makes (GET
  // family/schedule): the class history, the day's moves, the replacing groups,
  // how teachers are named and how far back the arrows go are the gateway's.
  const { data, isError } = useFamilySchedule(profile.id, fromDate);
  // The hook keeps the last week while the next is asked for. That week's
  // lessons are not this one's, so they are not drawn.
  const week = data?.week.from === fromDate ? data : undefined;
  // How far the arrows go, as last heard: they stand still until the first
  // answer, and a read that fails later does not open them.
  const [bounds, setBounds] = useState<FamilySchedule["bounds"] | null>(null);
  if (data && (bounds?.earliest !== data.bounds.earliest || bounds.latest !== data.bounds.latest)) {
    setBounds(data.bounds);
  }

  const substitute = t("substituteMarker");
  const meal = tLunch("bandLabel");
  const moved = t("mark.moved");
  const study = t("mark.study");
  const otherGroup = t("mark.otherGroup");
  const newRoom = t("mark.newRoom");
  const movedFrom = useCallback((when: string) => t("mark.movedFrom", { when }), [t]);
  const grid = useMemo(
    () => (week ? pupilWeekGrid(week, { substitute, meal, marks: (lesson) => lessonMarks(lesson, locale, { moved, movedFrom, study, otherGroup, newRoom }) }) : null),
    [week, substitute, meal, locale, moved, movedFrom, study, otherGroup, newRoom],
  );
  const lessons = grid?.lessons ?? [];
  const bands = useMemo(() => (grid ? [...grid.meals, ...grid.rasts] : []), [grid]);

  return (
    <Page>
      <PageHeader title={t("title")} subtitle={t("subtitleStudent")} />
      {data?.upcomingClass ? (
        <Notice tone="neutral">{t("upcomingClass", { className: data.upcomingClass.name, date: dayWithYear(data.upcomingClass.from, locale) })}</Notice>
      ) : null}
      {data?.classChange ? (
        <Notice tone="neutral">
          {t(data.classChange.kind === "MOVE" && data.classChange.currentClassName ? "classMove" : "classStart", {
            className: data.classChange.className,
            current: data.classChange.currentClassName ?? "",
            date: dayWithYear(data.classChange.date, locale),
          })}
        </Notice>
      ) : null}
      {/* A failed read is said as one, under the week's own arrows, never
          drawn as an empty week. */}
      <WeekSchedule
        weekStart={weekStart}
        onWeekChange={setWeekStart}
        bounds={bounds}
        lessons={lessons}
        isLoading={!week && !isError}
        isError={isError}
        bands={bands}
        printSheet={() =>
          sheetFromGrid({
            kind: "PUPIL",
            title: `${profile.firstName} ${profile.lastName}`,
            school: school?.name ?? "",
            weekStart,
            lessons,
            meals: grid?.meals ?? [],
          })
        }
      />
      <Suspense fallback={null}>
        <WeekMenu from={fromDate} />
      </Suspense>
      <Suspense fallback={null}>
        <FamilyComing childList={[{ id: profile.id, name: profile.firstName }]} />
      </Suspense>
      <Suspense fallback={null}>
        <StudentLessonLog lessons={week?.lessons} isError={isError} />
        <TeachingTimeCard studentId={profile.id} />
      </Suspense>
      {profile.ofAge ? (
        <Suspense fallback={null}>
          <OwnAbsence pupilId={profile.id} school={school ?? null} />
        </Suspense>
      ) : null}
      {profile.ofAge ? (
        <Suspense fallback={null}>
          <AdultPupilLeave pupilId={profile.id} name={`${profile.firstName} ${profile.lastName}`} school={school ?? null} />
        </Suspense>
      ) : null}
    </Page>
  );
}
