"use client";

import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import type { DayMoveStop } from "@/lib/day-move";
import type { MessageLookup } from "@/lib/engine-message";
import { savedToast } from "@/lib/staffing-warnings";
import { chainLookup } from "@/lib/chain-lookup";
import { shiftDate } from "@/lib/cover-absence-form";
import { toDateString } from "@/lib/utils";
import { useProfile } from "@/components/profile-context";
import {
  ArrowLeftRight,
  CalendarClock,
  CalendarPlus,
  CalendarX2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  MapPin,
  RotateCcw,
  Trash2,
  UserPlus,
} from "lucide-react";
import {
  useDayLessons,
  useGroups,
  useLessonActions,
  usePeople,
  useRooms,
  useSubjects,
  type DayLessonRow,
} from "@/lib/queries";
import type { ExtraLessonTarget } from "@/components/extra-lesson/extra-lesson";
import type { LessonActionTarget } from "@/components/schedule/lesson-action-dialogs";
import { DialogLoadBoundary } from "@/components/schedule/dialog-load-boundary";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterBar, FilterField } from "@/components/ui/filter-bar";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { TableCard } from "@/components/ui/table-card";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";

/*
 * Ställ in, Tilldela vikarie and Byt sal, fetched on the first click and
 * shared with Lärarfrånvaro (components/schedule/lesson-action-dialogs.tsx).
 * A chunk that does not arrive is caught by the DialogLoadBoundary, said in a
 * toast, and the lazy wrapper made again so the next click fetches afresh.
 */
const lazyLessonActionDialogs = () =>
  lazy(() =>
    import("@/components/schedule/lesson-action-dialogs").then((module) => ({
      default: module.LessonActionDialogs,
    })),
  );
let LessonActionDialogs = lazyLessonActionDialogs();

/*
 * Elevens lektion för dagen: the dialog that moves one pupil of the lesson to a
 * parallel lesson, fetched on the first click (React.lazy, not next/dynamic,
 * whose loader costs 1.4 KB of its own).
 */
const MovePupilDialog = lazy(() =>
  import("@/components/lesson-moves/move-pupil-dialog").then((module) => ({ default: module.MovePupilDialog })),
);

/* Lägg till lektion and Ta bort (G6), fetched on the first click. */
const lazyExtraLesson = () => lazy(() => import("@/components/extra-lesson/extra-lesson").then((module) => ({ default: module.ExtraLesson })));
let ExtraLesson = lazyExtraLesson();

/* Flytta lektionen (V1b), fetched on the first click; a chunk that does not arrive is said as the other dialogs' is, and asked for again on the next. */
/* What stands against a moved lesson where it is: fetched only for a day that has one. */
const lazyReinstateDialog = () => lazy(() => import("@/components/day-move/reinstate-dialog").then((module) => ({ default: module.ReinstateDialog })));
let ReinstateDialog = lazyReinstateDialog();
const DayMoveStandingNote = lazy(() => import("@/components/day-move/day-move-standing").then((module) => ({ default: module.DayMoveStandingNote })));

const lazyDayPlannerMove = () =>
  lazy(() => import("@/components/day-move/day-planner-move").then((module) => ({ default: module.DayPlannerMove })));
let DayPlannerMove = lazyDayPlannerMove();

/**
 * What the address asks for (?date=YYYY-MM-DD&filter=unreported), handed up whenever it changes: the start page's link to the lessons without a register. A component of its
 * own, because useSearchParams needs a Suspense boundary of its own to prerender, and the page must not wait for it.
 */
function DayOfAddress({ onDate, onUnreported }: { onDate: (date: string) => void; onUnreported: (on: boolean) => void }) {
  const params = useSearchParams();
  const date = params.get("date");
  const filter = params.get("filter");
  useEffect(() => {
    // A day that exists: "2026-13-45" from a hand-typed address would make the arrows throw.
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date))) onDate(date);
  }, [date, onDate]);
  useEffect(() => {
    if (filter === "unreported") onUnreported(true);
  }, [filter, onUnreported]);
  return null;
}

export default function DayPlannerPage() {
  const t = useTranslations("dayPlanner");
  const tMove = useTranslations("lessonMoves");
  // The lesson whose pupil is being moved; null when no dialog is open.
  const [movingLesson, setMovingLesson] = useState<string | null>(null);
  const tCommon = useTranslations("common");
  const tEngine = useTranslations("engineMessages") as unknown as MessageLookup;
  // The vikarie's warnings mix the engine's STAFF_* with the cover's COVER_*
  // (lunch, rest, the cap, the days, a walk between sites too short), as on
  // Lärarfrånvaro and the cover board.
  const tWarnings = chainLookup(useTranslations("coverErrors") as unknown as MessageLookup, tEngine);
  const tStatus = useTranslations("lessonStatus");
  const tDay = useTranslations("dayMove");
  // The lesson being moved for its day, and whether back to where it stood.
  const [asking, setAsking] = useState<string | null>(null);
  const [reinstating, setReinstating] = useState<{ lesson: DayLessonRow; stops: DayMoveStop[]; teacherAway: boolean } | null>(null);
  const [dayMoving, setDayMoving] = useState<{ lesson: DayLessonRow; back: boolean } | null>(null);
  const [extra, setExtra] = useState<ExtraLessonTarget | null>(null);
  const locale = useLocale();

  // "Today" on the school's wall clock, not in UTC: before 02:00 in summer,
  // toISOString() still named yesterday.
  const [date, setDate] = useState(() => toDateString(new Date()));
  const lessonsQuery = useDayLessons(date);
  // *Saknar närvaro*: only the lessons that have ended without a saved register. Which those are is the database's answer, the one the start page counts.
  const [unreportedOnly, setUnreportedOnly] = useState(false);
  // "Visa alla lektioner" takes itself away: the focus goes to the filter's button, not to the top of the document.
  const filterButton = useRef<HTMLButtonElement>(null);
  const showAll = () => {
    setUnreportedOnly(false);
    filterButton.current?.focus();
  };
  const unreported = useQuery({
    // Under the day's lessons, so what an action does to them asks this again too.
    queryKey: ["dayLessons", date, "unreported"],
    queryFn: () => api.get<{ lessonIds: string[] }>(`/api/v1/attendance/missing?date=${date}`),
    enabled: unreportedOnly,
    // Asked again like the figure on the start page that links here: a register is saved by teachers, elsewhere.
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const unreportedIds = new Set(unreported.data?.lessonIds ?? []);
  const lessons = unreportedOnly ? lessonsQuery.data?.filter((lesson) => unreportedIds.has(lesson.id)) : lessonsQuery.data;
  const subjectsQuery = useSubjects();
  const groupsQuery = useGroups();
  const roomsQuery = useRooms();
  const peopleQuery = usePeople();
  const { cancel, reinstate, substitute, changeRoom } = useLessonActions();
  const lookupsFailed =
    subjectsQuery.isError || groupsQuery.isError || roomsQuery.isError || peopleQuery.isError;

  const [target, setTarget] = useState<LessonActionTarget | null>(null);
  const [dialogsMounted, setDialogsMounted] = useState(false);
  const [dialogLoad, setDialogLoad] = useState(0);
  const open = (action: LessonActionTarget["action"], lesson: DayLessonRow) => {
    setDialogsMounted(true);
    setTarget({ action, lesson });
  };

  const clock = useMemo(
    () => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    [locale],
  );
  const timeText = (lesson: DayLessonRow) =>
    `${clock.format(new Date(lesson.startsAt))}–${clock.format(new Date(lesson.endsAt))}`;
  // On the school's clock, as Flytta lektionen takes a time; with the date when the lesson was moved from another week than its day's.
  const timeZone = useProfile().school?.timezone ?? "Europe/Stockholm";
  const mondayOf = (day: string) => shiftDate(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  const movedFromText = (startsAt: string, from: string | null | undefined, on: string) => {
    const otherWeek = from ? mondayOf(from) !== mondayOf(on) : false;
    const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", ...(otherWeek ? { day: "numeric", month: "short" } : {}) });
    const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return tDay("movedFrom", { when: `${day.format(new Date(startsAt))} ${time.format(new Date(startsAt))}` });
  };

  const subjectById = useMemo(
    () => new Map((subjectsQuery.data ?? []).map((subject) => [subject.id, subject.name])),
    [subjectsQuery.data],
  );
  const groupById = useMemo(
    () => new Map((groupsQuery.data ?? []).map((group) => [group.id, group.name])),
    [groupsQuery.data],
  );
  const roomById = useMemo(
    () => new Map((roomsQuery.data ?? []).map((room) => [room.id, room.name])),
    [roomsQuery.data],
  );
  // Two lists that were one: who may STEP IN on a lesson (the substitute dialog's pick) is the active teachers only
  // and stays so: an administrator who teaches (Users.teaches) is not in the pool and is never asked (SP409). The name
  // on a lesson is looked up in everybody, so a lesson never loses the name of the person it carries.
  const teachers = useMemo(
    () => (peopleQuery.data ?? []).filter((person) => person.role === "TEACHER" && person.isActive),
    [peopleQuery.data],
  );
  const teacherOptions = useMemo(
    () => teachers.map((teacher) => ({ id: teacher.id, name: `${teacher.firstName} ${teacher.lastName}` })),
    [teachers],
  );
  const teacherById = useMemo(
    () => new Map((peopleQuery.data ?? []).map((person) => [person.id, person])),
    [peopleQuery.data],
  );

  /** The row's name in its buttons' labels: "Ställ in lektion 08:00–09:00 Matematik 7A". */
  const lessonName = (lesson: DayLessonRow) =>
    [timeText(lesson), subjectById.get(lesson.subjectId), groupById.get(lesson.studentGroupId)]
      .filter(Boolean)
      .join(" ");
  const named = (action: string, lesson: DayLessonRow) =>
    tCommon("actionNamed", { action, name: lessonName(lesson) });

  const teacherLabel = (lesson: DayLessonRow) => {
    if (lesson.teachers.length === 0) {
      return <span className="text-muted-foreground">{t("noTeacher")}</span>;
    }
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        {lesson.teachers.map((assignment) => {
          const teacher = teacherById.get(assignment.teacherId);
          const name = teacher
            ? `${teacher.firstName} ${teacher.lastName}`
            : "—";
          return (
            <span key={assignment.teacherId} className="inline-flex items-center gap-1">
              {name}
              {assignment.role === "SUBSTITUTE" ? (
                <Badge variant="secondary">{t("substituteBadge")}</Badge>
              ) : null}
            </span>
          );
        })}
      </span>
    );
  };

  const doCancel = async (lesson: DayLessonRow, reason: string) => {
    try {
      await cancel.mutateAsync({
        id: lesson.id,
        ...(reason ? { reason } : {}),
      });
      toast.success(t("cancelledToast"));
      setTarget(null);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  // `shown`: what the reader has been told stands against it, null when the question could not be asked. The write answers what does when it is made, and the rest of that is said.
  const writeReinstate = async (id: string, shown: DayMoveStop[] | null) => {
    try {
      const result = await reinstate.mutateAsync(id);
      const stops = result?.stops;
      // Written by now: nothing here may be said as a failed reinstatement. What stands against the lesson is read by the question before the write or by the write's own answer,
      // and a module that does not arrive cannot show the answer's.
      let unread = stops === undefined && shown === null;
      let said = false;
      if (stops && stops.length > 0) {
        try {
          said = (await import("@/lib/reinstate-clashes")).sayUnshownStops(tDay, stops, shown ?? []);
        } catch {
          unread = true;
        }
      }
      if (unread) toast.warning(tDay("reinstate.unknown", { count: 1 }), { duration: 20_000 });
      else if (!said) toast.success(t("reinstatedToast"));
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    } finally {
      setReinstating(null);
    }
  };

  // Asked before it is written: the class and the guardians are told the moment it is.
  const doReinstate = async (lesson: DayLessonRow) => {
    setAsking(lesson.id);
    try {
      // A module that cannot be fetched (gone after a new release) is a question that failed: the reinstatement goes ahead.
      const asked = await import("@/lib/reinstate-clashes").then((module) => module.askBeforeReinstating(lesson.id)).catch(() => null);
      if (asked && (asked.stops.length > 0 || asked.teacherAway)) setReinstating({ lesson, ...asked });
      else await writeReinstate(lesson.id, asked?.stops ?? null);
    } finally {
      setAsking(null);
    }
  };

  const doSubstitute = async (lesson: DayLessonRow, teacherId: string, note: string) => {
    try {
      const result = await substitute.mutateAsync({
        id: lesson.id,
        teacherId,
        ...(note ? { note } : {}),
      });
      // A vikarie is never refused, only warned: the warning is the rektor's
      // one signal that the cover lacks behörighet, so it is said here.
      savedToast(tWarnings, t("substitutedToast"), result.warnings);
      setTarget(null);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const doChangeRoom = async (lesson: DayLessonRow, roomId: string | null) => {
    try {
      await changeRoom.mutateAsync({ id: lesson.id, roomId });
      toast.success(t("roomChangedToast"));
      setTarget(null);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  return (
    <Page>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <Button onClick={() => setExtra("add")} data-writes="DRIFT">
            <CalendarPlus />
            {t("addLesson")}
          </Button>
        }
      />
      <Suspense fallback={null}>
        <DayOfAddress onDate={setDate} onUnreported={setUnreportedOnly} />
      </Suspense>

      {/*
        A day navigator: the date field carries a visible label like every
        other field in a filter bar, and the chevrons and "Idag" sit on its
        baseline. Without a name the box announced as nothing at all, and its
        calendar button as a second "Öppna kalender" nobody could place.
      */}
      <FilterBar>
        <div className="flex items-end gap-2">
          <Button
            variant="outline"
            size="icon"
            onClick={() => setDate(shiftDate(date, -1))}
            aria-label={t("previousDay")}
          >
            <ChevronLeft />
          </Button>
          <FilterField id="day-planner-date" label={tCommon("date")}>
            <DateField
              id="day-planner-date"
              className="w-40"
              label={tCommon("date")}
              value={date}
              onChange={(value) => value && setDate(value)}
            />
          </FilterField>
          <Button
            variant="outline"
            size="icon"
            onClick={() => setDate(shiftDate(date, 1))}
            aria-label={t("nextDay")}
          >
            <ChevronRight />
          </Button>
          <Button variant="ghost" onClick={() => setDate(toDateString(new Date()))}>
            {tCommon("today")}
          </Button>
        </div>
        <Button ref={filterButton} variant={unreportedOnly ? "default" : "outline"} aria-pressed={unreportedOnly} onClick={() => setUnreportedOnly((on) => !on)}>
          {t("unreportedFilter")}
        </Button>
      </FilterBar>

      {lookupsFailed ? (
        <LoadError variant="inline" title={t("lookupsFailed")} hint={t("lookupsFailedHint")} />
      ) : null}

      {lessonsQuery.isLoading || (unreportedOnly && unreported.isPending) ? (
        <div aria-busy="true">
          <Skeleton className="h-64 w-full" />
        </div>
      ) : lessonsQuery.isError ? (
        <LoadError title={t("loadFailed")} hint={t("loadFailedHint")} headingLevel={2} />
      ) : unreportedOnly && unreported.isError ? (
        // Never the whole day under the filter's name, and never an empty list that reads as all reported.
        <LoadError title={t("unreportedFailed")} hint={t("loadFailedHint")} headingLevel={2} />
      ) : !lessons || lessons.length === 0 ? (
        unreportedOnly ? (
          <EmptyState
            icon={CalendarX2}
            title={t("unreportedEmptyTitle")}
            description={t("unreportedEmptyHint")}
            headingLevel={2}
            action={
              <Button variant="outline" onClick={showAll}>
                {t("unreportedShowAll")}
              </Button>
            }
          />
        ) : (
          <EmptyState icon={CalendarX2} title={t("emptyTitle")} description={t("emptyHint")} headingLevel={2} />
        )
      ) : (
        <TableCard caption={t("tableCaption")}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{tCommon("time")}</TableHead>
              <TableHead scope="col">{tCommon("subject")}</TableHead>
              <TableHead scope="col">{tCommon("group")}</TableHead>
              <TableHead scope="col">{tCommon("room")}</TableHead>
              <TableHead scope="col">{tCommon("teacher")}</TableHead>
              <TableHead scope="col">{tCommon("status")}</TableHead>
              <TableHead scope="col" className="text-right">
                {tCommon("actions")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lessons.map((lesson) => (
              <TableRow
                key={lesson.id}
                // Muted ink, not a fade: at 60 % opacity the row's "Inställd"
                // badge measured 2.69:1, the one word the row is about.
                className={lesson.status === "CANCELLED" ? "text-muted-foreground" : undefined}
              >
                <TableCell className="whitespace-nowrap tabular-nums">
                  {timeText(lesson)}
                  {lesson.movedFromStartsAt ? (
                    <span className="block text-xs text-muted-foreground">{movedFromText(lesson.movedFromStartsAt, lesson.movedFromDate, lesson.date)}</span>
                  ) : null}
                  {(lesson.movedFromStartsAt || lesson.addedAt) && lesson.status === "SCHEDULED" ? (
                    // A chunk that does not arrive draws nothing here: the row and its actions stand.
                    <DialogLoadBoundary onError={() => {}}>
                      <Suspense fallback={null}>
                        <DayMoveStandingNote date={date} lessonId={lesson.id} />
                      </Suspense>
                    </DialogLoadBoundary>
                  ) : null}
                </TableCell>
                <TableCell className="font-medium">
                  {subjectById.get(lesson.subjectId) ?? "—"}
                  {lesson.addedAt ? (
                    <Badge variant="secondary" className="ml-1.5">
                      {t("extraBadge")}
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell>{groupById.get(lesson.studentGroupId) ?? "—"}</TableCell>
                <TableCell>
                  {lesson.roomId ? (roomById.get(lesson.roomId) ?? "—") : "—"}
                </TableCell>
                <TableCell>{teacherLabel(lesson)}</TableCell>
                <TableCell>
                  <Badge
                    variant={lesson.status === "CANCELLED" ? "destructive" : "secondary"}
                  >
                    {tStatus(lesson.status)}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  {/* Text buttons, each named after its row: these verbs have
                      no icon a reader would recognise on its own. */}
                  <div className="flex flex-wrap justify-end gap-2">
                    {lesson.status === "SCHEDULED" ? (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={named(t("substituteAction"), lesson)}
                          onClick={() => open("substitute", lesson)}
                          data-writes="DRIFT"
                        >
                          <UserPlus />
                          {t("substituteAction")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={named(t("roomChangeAction"), lesson)}
                          onClick={() => open("room", lesson)}
                          data-writes="DRIFT"
                        >
                          <MapPin />
                          {t("roomChangeAction")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={named(tDay("action"), lesson)}
                          onClick={() => setDayMoving({ lesson, back: false })}
                          data-writes="DRIFT"
                        >
                          <CalendarClock />
                          {tDay("action")}
                        </Button>
                        {lesson.movedFromStartsAt ? (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={named(tDay("backAction"), lesson)}
                            onClick={() => setDayMoving({ lesson, back: true })}
                            data-writes="DRIFT"
                          >
                            <RotateCcw />
                            {tDay("backAction")}
                          </Button>
                        ) : null}
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={named(tMove("action"), lesson)}
                          onClick={() => setMovingLesson(lesson.id)}
                          data-writes="DRIFT"
                        >
                          <ArrowLeftRight />
                          {tMove("action")}
                        </Button>
                        {/* Neutral: the dialog it opens is the confirmation, and carries the red. */}
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={named(t("cancelAction"), lesson)}
                          onClick={() => open("cancel", lesson)}
                          data-writes="DRIFT"
                        >
                          <CalendarX2 />
                          {t("cancelAction")}
                        </Button>
                      </>
                    ) : lesson.status === "CANCELLED" ? (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={named(t("reinstateAction"), lesson)}
                        onClick={() => doReinstate(lesson)}
                        disabled={reinstate.isPending || asking !== null}
                        data-writes="DRIFT"
                      >
                        {asking === lesson.id || (reinstate.isPending && reinstate.variables === lesson.id) ? (
                          <Loader2 className="animate-spin" />
                        ) : (
                          <RotateCcw />
                        )}
                        {t("reinstateAction")}
                      </Button>
                    ) : null}
                    {/* Only before it begins: after that it is cancelled, which keeps the row. */}
                    {lesson.addedAt && new Date(lesson.startsAt) > new Date() ? (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={named(t("removeLesson"), lesson)}
                        onClick={() => setExtra({ id: lesson.id, name: lessonName(lesson), cancelled: lesson.status === "CANCELLED" })}
                        data-writes="DRIFT"
                      >
                        <Trash2 />
                        {t("removeLesson")}
                      </Button>
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableCard>
      )}

      {reinstating ? (
        <DialogLoadBoundary
          key={`reinstate-${dialogLoad}`}
          onError={() => {
            toast.error(t("dialogLoadFailed"));
            ReinstateDialog = lazyReinstateDialog();
            setReinstating(null);
            setDialogLoad((attempt) => attempt + 1);
          }}
        >
          <Suspense fallback={null}>
            <ReinstateDialog
              lesson={lessonName(reinstating.lesson)}
              day={new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", day: "numeric", month: "short" }).format(new Date(reinstating.lesson.startsAt))}
              stops={reinstating.stops}
              teacherAway={reinstating.teacherAway}
              loading={reinstate.isPending}
              onConfirm={() => void writeReinstate(reinstating.lesson.id, reinstating.stops)}
              onClose={() => setReinstating(null)}
            />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}

      {movingLesson ? (
        <Suspense fallback={null}>
          <MovePupilDialog
            lessonId={movingLesson}
            open
            onOpenChange={(open) => {
              if (!open) setMovingLesson(null);
            }}
          />
        </Suspense>
      ) : null}

      {extra ? (
        <DialogLoadBoundary
          key={`extra-${dialogLoad}`}
          onError={() => {
            toast.error(t("dialogLoadFailed"));
            ExtraLesson = lazyExtraLesson();
            setExtra(null);
            setDialogLoad((attempt) => attempt + 1);
          }}
        >
          <Suspense fallback={null}>
            <ExtraLesson target={extra} date={date} onClose={() => setExtra(null)} onAdded={setDate} />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}

      {dayMoving ? (
        <DialogLoadBoundary
          key={`move-${dialogLoad}`}
          onError={() => {
            toast.error(t("dialogLoadFailed"));
            DayPlannerMove = lazyDayPlannerMove();
            setDayMoving(null);
            setDialogLoad((attempt) => attempt + 1);
          }}
        >
          <Suspense fallback={null}>
            <DayPlannerMove
              lesson={dayMoving.lesson}
              title={lessonName(dayMoving.lesson)}
              back={dayMoving.back}
              rooms={roomsQuery.data ?? []}
              onClose={() => setDayMoving(null)}
            />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}

      {dialogsMounted ? (
        <DialogLoadBoundary
          key={dialogLoad}
          onError={() => {
            toast.error(t("dialogLoadFailed"));
            LessonActionDialogs = lazyLessonActionDialogs();
            setTarget(null);
            setDialogsMounted(false);
            setDialogLoad((attempt) => attempt + 1);
          }}
        >
          <Suspense fallback={null}>
            <LessonActionDialogs
              target={target}
              onClose={() => setTarget(null)}
              teachers={teacherOptions}
              rooms={roomsQuery.data ?? []}
              pending={{
                cancel: cancel.isPending,
                substitute: substitute.isPending,
                room: changeRoom.isPending,
              }}
              onCancel={(lesson, reason) => void doCancel(lesson, reason)}
              onSubstitute={(lesson, teacherId, note) => void doSubstitute(lesson, teacherId, note)}
              onChangeRoom={(lesson, roomId) => void doChangeRoom(lesson, roomId)}
            />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}
    </Page>
  );
}
