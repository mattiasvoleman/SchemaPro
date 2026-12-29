"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { HandoverPreview } from "@/components/handover/handover-preview";
import { HandoverEarlierList, HandoverRunPanel } from "@/components/handover/handover-run";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { useReadOnly } from "@/components/profile-context";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateField } from "@/components/ui/date-field";
import { LoadError } from "@/components/ui/load-error";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Notice } from "@/components/ui/notice";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { apiErrorText } from "@/lib/api-error-text";
import { DirectReachDeclined } from "@/lib/direct-reach";
import { periodDay } from "@/lib/period-note";
import { useAcademicYears, usePeople } from "@/lib/queries";
import {
  continueHandover,
  fetchUpcoming,
  handoverKey,
  isActive,
  previewHandover,
  startHandover,
  stopHandover,
  undoHandover,
  upcomingKey,
  weekdayInSentence,
  type HandoverChoice,
} from "@/lib/teacher-handover";
import { teachesLike } from "@/lib/teaching-staff";
import type { HandoverPreviewView } from "@/lib/teacher-handover-types";
import { useDirectReachAsk } from "@/lib/use-direct-reach-ask";
import { useHandoverRun } from "@/lib/use-teacher-handover";

/** Today, or the year's first or last day when today is outside it. */
function defaultDate(start: string, end: string): string {
  const today = new Date().toLocaleDateString("sv-SE");
  return today < start ? start : today > end ? end : today;
}

export function HandoverView({ teacherId, yearId: linkedYearId }: { teacherId: string | null; yearId: string | null }) {
  const t = useTranslations("teacherHandover");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const writable = !useReadOnly();
  const queryClient = useQueryClient();
  const reach = useDirectReachAsk();
  const ids = { year: useId(), from: useId(), to: useId(), date: useId() };

  const years = useAcademicYears();
  const people = usePeople();
  const [chosenYear, setChosenYear] = useState<string | null>(linkedYearId);
  const year = years.data?.find((candidate) => candidate.id === chosenYear) ?? years.data?.find((candidate) => candidate.isActive) ?? years.data?.[0] ?? null;
  const yearId = year?.id ?? null;
  const [fromId, setFromId] = useState(teacherId ?? "");
  const [toId, setToId] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const date = picked ?? (year ? defaultDate(year.startDate.slice(0, 10), year.endDate.slice(0, 10)) : "");

  const read = useHandoverRun(yearId);
  const run = read.data?.run ?? null;
  const earlier = read.data?.earlier ?? [];
  const upcoming = useQuery({ queryKey: upcomingKey(yearId ?? ""), queryFn: () => fetchUpcoming(yearId!), enabled: yearId !== null });

  const said = (error: unknown) => {
    if (error instanceof DirectReachDeclined) return;
    toast.error(apiErrorText(error as Error, tCommon));
  };
  // The last answer and what it was asked with, kept on screen while a tick is checked again (a mutation forgets its data when it is run again).
  const [checked, setChecked] = useState<{ choice: HandoverChoice; preview: HandoverPreviewView } | null>(null);
  const check = useMutation({ mutationFn: (choice: HandoverChoice) => previewHandover(choice), onError: said });
  // The callback is given to `mutate` itself: it is dropped when the form changes (reset) or the choice is asked again, so an answer to an old question is never shown.
  const ask = (choice: HandoverChoice) => check.mutate(choice, { onSuccess: (preview) => setChecked({ choice, preview }) });
  const forget = () => {
    check.reset();
    setChecked(null);
  };
  const readRun = () => queryClient.invalidateQueries({ queryKey: handoverKey(yearId ?? "") });
  // After *Starta*, *Fortsätt* and a question about a run, focus goes to the run's heading: what was pressed is gone or greyed by then. The heading of a year's first run is
  // not there until the run has been read, so it is asked for and given when it comes.
  const runHeading = useRef<HTMLSpanElement>(null);
  const wantsRun = useRef(false);
  const [, setAsked] = useState(0);
  const toRun = () => {
    wantsRun.current = true;
    setAsked((times) => times + 1);
  };
  useEffect(() => {
    if (!wantsRun.current || !runHeading.current) return;
    wantsRun.current = false;
    runHeading.current.focus();
  });
  const start = useMutation({
    mutationFn: ({ choice, hash }: { choice: HandoverChoice; hash: string }) =>
      reach.ask(() => startHandover(choice, hash), { change: "teacherHandover", academicYearId: choice.academicYearId }),
    onSuccess: () => {
      toast.success(t("start.started"));
      forget();
      void readRun().then(toRun);
    },
    onError: (error, { choice }) => {
      // What was checked is not what there is now: it is checked again, and the person starts again from what it says.
      if ((error as { code?: unknown }).code === "TEACHER_HANDOVER_CHANGED") {
        toast.error(t("start.changed"));
        ask(choice);
        return;
      }
      said(error);
      void readRun();
    },
  });
  // A refusal usually means the run is not as the page shows it (somebody else pressed first): it is read again.
  const refusedRun = (error: unknown) => {
    said(error);
    void readRun();
  };
  const stop = useMutation({ mutationFn: (runId: string) => stopHandover(runId), onSuccess: readRun, onError: refusedRun });
  const resume = useMutation({
    mutationFn: (runId: string) => reach.ask(() => continueHandover(runId), { change: "teacherHandover", academicYearId: yearId! }),
    onSuccess: () => void readRun().then(toRun),
    onError: refusedRun,
  });
  const undo = useMutation({
    mutationFn: (runId: string) => reach.ask(() => undoHandover(runId), { change: "teacherHandoverUndo", academicYearId: yearId! }),
    onSuccess: readRun,
    onError: refusedRun,
  });

  const teachers = (people.data ?? []).filter(teachesLike);
  // A link may name somebody who is not a teacher: nobody is then chosen, rather than a choice the list does not show.
  const leaving = teachers.some((person) => person.id === fromId) ? fromId : "";
  const base: HandoverChoice | null = yearId && leaving && toId && date ? { academicYearId: yearId, fromTeacherId: leaving, toTeacherId: toId, fromDate: date } : null;
  const choice = checked?.choice;
  const preview = checked?.preview;
  const running = run ? isActive(run) : false;
  const acting = stop.isPending || resume.isPending || undo.isPending;

  const fullName = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`;
  const option = (person: (typeof teachers)[number]) => (
    <option key={person.id} value={person.id}>
      {person.isActive ? fullName(person) : t("form.inactive", { name: fullName(person) })}
    </option>
  );

  return (
    <Page width="wide">
      <PageHeader title={t("title")} subtitle={t("subtitle")} back={{ href: "/admin/staffing", label: t("back") }} />
      {reach.question}
      {/* Always in the page, so that the answer to Pröva is read out when it comes. */}
      <p className="sr-only" aria-live="polite" data-testid="handover-said">
        {check.isPending
          ? t("form.checking")
          : preview
            ? `${t("preview.summary", { posts: preview.summary.posts, lessons: preview.summary.lessonsGoing, date: periodDay(preview.fromDate, locale) })}${preview.canRun ? "" : ` ${t("preview.cannotRun")}`}`
            : ""}
      </p>
      {/* A later read that fails leaves what was read on the page: the progress and *Stoppa* stay. */}
      {(years.isError && !years.data) || (people.isError && !people.data) || (read.isError && !read.data) ? (
        <LoadError
          title={t("loadError")}
          headingLevel={2}
          action={
            <Button variant="outline" onClick={() => void Promise.all([years.refetch(), people.refetch(), read.refetch()])}>
              {tCommon("retry")}
            </Button>
          }
        />
      ) : years.isLoading || people.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : !year ? (
        <Notice>
          <p>{t("noYear")}</p>
        </Notice>
      ) : (
        <div className="space-y-6">
          {read.isError ? (
            <Notice tone="warning">
              <p>{t("stale")}</p>
              <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={() => void read.refetch()}>
                {tCommon("retry")}
              </Button>
            </Notice>
          ) : null}
          {run ? (
            <SectionCard
              id="handover-run"
              title={
                <span ref={runHeading} tabIndex={-1}>
                  {t("run.heading")}
                </span>
              }
            >
              <HandoverRunPanel
                run={run}
                writable={writable}
                busy={acting}
                onStop={(runId) => stop.mutate(runId)}
                onContinue={(runId) => resume.mutate(runId)}
                onUndo={(runId) => undo.mutate(runId)}
                onAsked={toRun}
              />
            </SectionCard>
          ) : null}

          {writable && !running ? (
            <SectionCard id="handover-form" title={t("form.heading")}>
              <form
                className="space-y-3"
                data-writes="PLANERING SCHEMALAGGNING"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (base && !check.isPending) ask(base);
                }}
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor={ids.year}>{t("form.year")}</Label>
                    <NativeSelect
                      id={ids.year}
                      value={year.id}
                      onChange={(event) => {
                        setChosenYear(event.target.value);
                        setPicked(null);
                        forget();
                      }}
                    >
                      {(years.data ?? []).map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {candidate.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={ids.date}>{t("form.date")}</Label>
                    <DateField
                      id={ids.date}
                      value={date}
                      min={year.startDate.slice(0, 10)}
                      max={year.endDate.slice(0, 10)}
                      onChange={(value) => {
                        setPicked(value);
                        forget();
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={ids.from}>{t("form.from")}</Label>
                    <NativeSelect
                      id={ids.from}
                      value={leaving}
                      onChange={(event) => {
                        setFromId(event.target.value);
                        if (event.target.value === toId) setToId("");
                        forget();
                      }}
                    >
                      <option value="">{t("form.choose")}</option>
                      {teachers.map(option)}
                    </NativeSelect>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={ids.to}>{t("form.to")}</Label>
                    <NativeSelect
                      id={ids.to}
                      value={toId}
                      onChange={(event) => {
                        setToId(event.target.value);
                        forget();
                      }}
                    >
                      <option value="">{t("form.choose")}</option>
                      {teachers.filter((person) => person.isActive && person.id !== leaving).map(option)}
                    </NativeSelect>
                  </div>
                </div>
                <p className="text-sm text-muted-foreground">{t("form.hint")}</p>
                <Button type="submit" className="min-h-11 sm:min-h-9" disabled={!base} aria-disabled={check.isPending || !base}>
                  {check.isPending ? t("form.checking") : t("form.check")}
                </Button>
              </form>
            </SectionCard>
          ) : null}

          {writable && !running && preview && choice ? (
            <SectionCard id="handover-preview" title={t("preview.heading")}>
              <div className="space-y-6">
                <HandoverPreview
                  preview={preview}
                  checking={check.isPending}
                  onPosts={(requirementIds) => ask({ ...choice, requirementIds })}
                  onLessons={(lessonIds) => ask({ ...choice, lessonIds })}
                />
                <HandoverByHand preview={preview} />
                <div className="space-y-2" data-writes="PLANERING SCHEMALAGGNING">
                  <p className="max-w-prose text-sm">{preview.mode === "DIRECT" ? t("start.direct") : t("start.draft")}</p>
                  <Button
                    type="button"
                    // Wraps: at 200 % text on a narrow phone the words are wider than the page.
                    className="h-auto min-h-11 whitespace-normal py-2 sm:min-h-9"
                    disabled={!preview.canRun || check.isPending || start.isPending || (preview.summary.posts === 0 && preview.summary.lessonsGoing === 0 && preview.calendar.manual === 0)}
                    onClick={() => setConfirming(true)}
                  >
                    {t("start.button")}
                  </Button>
                </div>
              </div>
              <ConfirmDialog
                open={confirming}
                onOpenChange={setConfirming}
                title={t("start.title")}
                description={t("start.body", {
                  posts: preview.summary.posts,
                  lessons: preview.summary.lessonsGoing,
                  from: fullName(preview.fromTeacher),
                  to: fullName(preview.toTeacher),
                  date: periodDay(preview.fromDate, locale),
                })}
                confirmLabel={t("start.confirm")}
                destructive={false}
                onConfirm={() => {
                  setConfirming(false);
                  start.mutate({ choice, hash: preview.hash });
                }}
              >
                <p className="text-sm">{preview.mode === "DIRECT" ? t("start.direct") : t("start.draft")}</p>
              </ConfirmDialog>
            </SectionCard>
          ) : null}

          {earlier.length > 0 ? (
            <SectionCard id="handover-earlier" title={t("earlier.heading")}>
              <HandoverEarlierList
                runs={earlier}
                more={read.data?.earlierMore ?? false}
                writable={writable}
                busy={acting}
                running={running}
                onContinue={(runId) => resume.mutate(runId)}
                onUndo={(runId) => undo.mutate(runId)}
                onAsked={toRun}
              />
            </SectionCard>
          ) : null}

          {upcoming.data && upcoming.data.length > 0 ? (
            <SectionCard id="handover-upcoming" title={t("upcoming.title")}>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {upcoming.data.map((post) => (
                  <li key={`${post.groupName} ${post.subjectName} ${post.from}`}>{t("upcoming.line", { subject: post.subjectName, group: post.groupName, date: periodDay(post.from, locale) })}</li>
                ))}
              </ul>
            </SectionCard>
          ) : null}
        </div>
      )}
    </Page>
  );
}

/** What the handover does not move: the duties, rota shifts, klasslärarskap and exams of the leaving teacher, each named, with the page where it is changed. */
function HandoverByHand({ preview }: { preview: HandoverPreviewView }) {
  const t = useTranslations("teacherHandover");
  const tDays = useTranslations("days");
  const locale = useLocale();
  const groups = [
    { key: "duties", href: "/admin/staffing", link: t("manual.goDuties"), names: preview.duties.filter((duty) => duty.action !== "ENDED").map((duty) => duty.label) },
    {
      key: "shifts",
      href: "/admin/supervision",
      link: t("manual.goShifts"),
      names: preview.shifts
        .filter((shift) => shift.action !== "ENDED")
        .map((shift) => `${shift.areaName} ${weekdayInSentence(tDays(String(shift.dayOfWeek)), locale)} ${shift.startTime}–${shift.endTime}`),
    },
    { key: "classes", href: "/admin/class-teachers", link: t("manual.goClasses"), names: preview.classes.map((row) => row.groupName) },
    { key: "exams", href: "/admin/activities/exams", link: t("manual.goExams"), names: preview.exams.map((exam) => exam.name) },
  ].filter((group) => group.names.length > 0);
  if (groups.length === 0) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">{t("manual.title")}</h3>
      <p className="max-w-prose text-sm text-muted-foreground">{t("manual.intro")}</p>
      <ul className="space-y-1 text-sm">
        {groups.map((group) => (
          <li key={group.key}>
            <span className="font-medium">{t(`manual.${group.key}`)}: </span>
            {group.names.join(", ")}.{" "}
            <Link href={group.href} className="underline underline-offset-2">
              {group.link}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
