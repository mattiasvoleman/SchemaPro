"use client";

/*
 * The timetable's Versioner dialog: save the grundschema under a name, rename
 * one, restore one (after being asked), delete one (after being asked), and
 * compare one with what is on screen or with another version, class by class, a
 * lesson that moved shown as moved (lib/version-diff.ts).
 *
 * A restore in Direkt reaches the published lessons, so it asks what a change
 * there asks: the school's question (useDirectReachAsk, once), and then, when the
 * restore would take lessons somebody had worked on, the numbers (409
 * RESTORE_LOSES_HAND_WORK), which the reader accepts by sending the count back.
 *
 * Lifted out of app/[locale]/(app)/admin/timetable/page.tsx and fetched the
 * first time Versioner is pressed, for the same reason as the room
 * optimisation dialog beside it: the page carries the most JavaScript in the
 * app, and this is a part of it a school opens a few times a term. The diff
 * — its key, its counting and its line — is most of the code, and nothing on
 * the grid needs it. The page keeps what it shares with the grid (the maps,
 * the group label, the undo stack) and passes them in.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { GitCompareArrows, Loader2, Pencil, Trash2 } from "lucide-react";
import { useScheduleVersionActions, useScheduleVersionDetail, useScheduleVersions, type RestoreResult } from "@/lib/queries";
import { ApiError } from "@/lib/api";
import { DirectReachDeclined } from "@/lib/direct-reach";
import { handWorkWords } from "@/lib/hand-work-words";
import { problemSentence } from "@/lib/problem-sentences";
import { useProblemCodes } from "@/lib/use-problem-codes";
import { useRestoreCheck } from "@/lib/restore-check";
import { useDirectReachAsk } from "@/lib/use-direct-reach-ask";
import { firstSentences, warningText } from "@/lib/staffing-warnings";
import { hasVisibleName, versionLabel } from "@/lib/version-name";
import { aspectsOf, classOf, countsOf, diffLessons, KIND_ORDER, placeOf, type Aspect, type DiffEntry, type DiffLesson } from "@/lib/version-diff";
import type { LessonRecurrence, MasterLesson, Person, Room, Subject } from "@/lib/types";
import { recurrenceBadge } from "@/components/schedule/recurrence-badge";
import { HistoryList } from "@/components/schedule/history-list";
import type { ScheduleHistory } from "@/lib/use-schedule-history";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
// Both already on the timetable page itself, so this chunk adds no copy.
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * The question a restore is asked with, held and said while the restore works (g529 L-9). A restore of a timetable that carries tens of thousands of
 * published lessons takes seconds (up to half a minute), and ConfirmDialog only disables its buttons: the reader saw a dialog that did nothing. This one is
 * ConfirmDialog with a status line, kept here rather than in the shared dialog, which 56 files and the bundle gate's shared chunk carry: this chunk is
 * fetched the first time Versioner is pressed and costs the page nothing.
 */
function RestoreQuestion({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive,
  pending,
  pendingText,
  onConfirm,
  details,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  destructive: boolean;
  pending: boolean;
  pendingText: string;
  onConfirm: () => void;
  /** Under the question and above its buttons: what the version would break, said before the reader confirms (R1). */
  details?: ReactNode;
}) {
  const tc = useTranslations("common");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-md"
        // While the restore is in flight the buttons are held, and so is everything else that would leave the dialog: Escape, a click outside and the X.
        closeDisabled={pending}
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {details}
        {pending ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
            {pendingText}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            {tc("cancel")}
          </Button>
          <Button variant={destructive ? "destructive" : "default"} onClick={onConfirm} disabled={pending}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The rules the summary names first, in the order a school thinks of them; any other the gateway names follows. */
const RULE_ORDER = ["FRAME", "LUNCH", "AVAILABILITY", "CHANGEOVER"];

/**
 * What the version's lessons would break, said in the question before the reader confirms it (R1, g480 L-3). The gateway asks them what a hand edit asks a lesson
 * (lib/restore-check.ts): the ramtid, the class's lunch, the weekly unavailability and the pupils' changeover. It is a warning and no stop: the restore goes on
 * when the reader confirms, and a lesson that stands twice at once is stopped by the database, which says so. A check that is still coming says that it is, and one
 * that does not come, or a gateway from before the route, says nothing: the question is asked as it was. A version too big for the check (RESTORE_CHECK_TOO_MANY, the gateway's
 * limit) says that, with its two numbers, and that the restore goes on all the same.
 */
function RestoreCheckNotice({ versionId }: { versionId: string | null }) {
  const t = useTranslations("timetable");
  const tDays = useTranslations("days");
  const tCommon = useTranslations("common");
  const { data, isLoading, error } = useRestoreCheck(versionId);
  // The check's reasons are said from the table of codes, which may come after the check (lib/use-problem-codes.ts).
  useProblemCodes();
  if (versionId === null) return null;
  if (isLoading) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("versionRestoreCheckChecking")}
      </p>
    );
  }
  if (error instanceof ApiError && error.code === "RESTORE_CHECK_TOO_MANY") {
    const said = problemSentence("RESTORE_CHECK_TOO_MANY", error.params, tCommon);
    return said ? <p className="text-sm text-muted-foreground">{said}</p> : null;
  }
  // An answer that is not the check's (a gateway that answers the route with something else) is no answer.
  if (!data || typeof data.breaking !== "number" || !Array.isArray(data.listed)) return null;
  // The question says that the restore can be taken back, which is true of the lessons and not of the calendar rows this one takes (g799b).
  const takes = data.takesCalendarLessons === true ? <p className="text-sm font-medium">{t("versionRestoreTakesCalendar")}</p> : null;
  if (data.breaking === 0) {
    return (
      <>
        {takes}
        <p className="text-sm text-muted-foreground">{t("versionRestoreCheckClean")}</p>
      </>
    );
  }
  const named = Object.entries(data.byReason ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === "number");
  named.sort((a, b) => {
    const rank = (reason: string) => (RULE_ORDER.includes(reason) ? RULE_ORDER.indexOf(reason) : RULE_ORDER.length);
    return rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]);
  });
  const rules = named.map(([reason, count]) => t("versionRestoreCheckRule", { reason, count })).join(", ");
  return (
    <>
    {takes}
    <Notice tone="warning" title={t("versionRestoreCheckTitle", { breaking: data.breaking, asked: data.asked })}>
      <p>{t("versionRestoreCheckBody")}</p>
      {rules ? <p className="mt-1">{t("versionRestoreCheckRules", { rules })}</p> : null}
      <ul tabIndex={0} aria-label={t("versionRestoreCheckTitle", { breaking: data.breaking, asked: data.asked })} className="mt-2 max-h-60 space-y-2 overflow-y-auto">
        {data.listed.map((lesson, index) => (
          <li key={`${lesson.dayOfWeek}-${lesson.startTime}-${index}`}>
            <span className="font-medium">
              {t("versionRestoreCheckLesson", {
                subject: lesson.subjectName,
                group: lesson.groupName,
                day: tDays(String(lesson.dayOfWeek)),
                start: toHHMM(lesson.startTime),
                end: toHHMM(lesson.endTime),
              })}
            </span>
            {lesson.reasons.map((reason, at) => (
              <span key={at} className="block">
                {problemSentence("MASTER_LESSON_REFUSED", { reason: reason.reason, ...reason.params }, tCommon) ?? reason.text}
              </span>
            ))}
          </li>
        ))}
      </ul>
      {data.listed.length < data.breaking ? <p className="mt-2">{t("versionRestoreCheckMore", { count: data.breaking - data.listed.length })}</p> : null}
    </Notice>
    </>
  );
}

/** Normalizes DB time values ("HH:MM:SS") to input-friendly "HH:MM". */
function toHHMM(time: string): string {
  return time.slice(0, 5);
}

/**
 * Whether a lesson is on the tray. A snapshot stored before the gateway
 * carried the flag has no key, read as false: restore gives an absent key the
 * same reading, so a diff against such a snapshot still says what restoring it
 * would do.
 */
function isOnTray(lesson: { isParked?: boolean }): boolean {
  return lesson.isParked ?? false;
}

/**
 * Which weeks a lesson runs. A snapshot stored before the gateway carried it
 * has no key, and restore writes ALL_WEEKS for that — so the diff reads it so.
 */
function weeksOf(lesson: { recurrence?: LessonRecurrence }): LessonRecurrence {
  return lesson.recurrence ?? "ALL_WEEKS";
}

/**
 * One end of a lesson's date window, read the way restore reads it: the first
 * ten characters, and null for an absent or empty value. Both sides send
 * YYYY-MM-DD, but restore takes a full timestamp too, and the diff must not
 * call a snapshot different for how it spelled a date restore reads the same.
 */
function dayOf(value: string | null | undefined): string | null {
  return value ? value.slice(0, 10) : null;
}

export interface VersionsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The year whose grundschema is saved, listed and compared. */
  academicYearId: string | null;
  /** The grundschema on screen, which a version is compared with. */
  lessons: MasterLesson[] | undefined;
  subjectById: ReadonlyMap<string, Subject>;
  teacherById: ReadonlyMap<string, Person>;
  roomById: ReadonlyMap<string, Room>;
  /** Everyone, pupils who have left included: a saved version still names them. */
  personById: ReadonlyMap<string, Person>;
  /** "4.2 + 4.1" — the page's own, shared with the card, the ICS and the PDF. */
  groupLabel: (lesson: Pick<MasterLesson, "studentGroupId" | "extraGroupIds">) => string;
  /** A restore replaced every lesson: the page drops its undo stack and selection. */
  onRestored: () => void;
  showError: (error: unknown) => void;
  /** The session's steps, listed with a way back to each (E9). Absent, the list is not shown. */
  history?: ScheduleHistory;
}

export function VersionsDialog({
  open,
  onOpenChange,
  academicYearId,
  lessons,
  subjectById,
  teacherById,
  roomById,
  personById,
  groupLabel,
  onRestored,
  showError,
  history,
}: VersionsDialogProps) {
  const t = useTranslations("timetable");
  const tDays = useTranslations("days");
  const tEngine = useTranslations("engineMessages");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  /** When a version was saved, in the app's language — not the browser's. */
  const savedAt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    [locale],
  );
  const [versionName, setVersionName] = useState("");
  const versionsQuery = useScheduleVersions(open ? academicYearId : null);
  const versions = versionsQuery.data;
  const versionActions = useScheduleVersionActions();
  /** The question before a change in Direkt that reaches families: asked once, by the same hook as the grid's. Its dialog is drawn at the foot of this one. */
  const reach = useDirectReachAsk();
  const [comparingId, setComparingId] = useState<string | null>(null);
  /** What the version is compared with: the grid on screen, or another version. */
  const [againstId, setAgainstId] = useState<string>("live");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  /** The version whose pencil gets focus back once its field has gone (saved or let be): the field had it, and focus must not fall to the top of the dialog. */
  const [refocusId, setRefocusId] = useState<string | null>(null);
  useEffect(() => {
    if (refocusId === null) return;
    document.getElementById(`version-rename-${refocusId}`)?.focus();
    setRefocusId(null);
  }, [refocusId]);
  const stopRenaming = () => {
    setRefocusId(renamingId);
    setRenamingId(null);
  };
  /** The version a restore is asked about (E9): nothing is replaced before the reader has said yes. */
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  /** The restore the gateway refused for the lessons somebody had worked on that it would take (409 RESTORE_LOSES_HAND_WORK), with its numbers: the second question. */
  const [handWork, setHandWork] = useState<{ id: string; removed: number; moved: number; handChanged: number; lapsed: number } | null>(null);
  /** What the last restore was told of the week it put back, every sentence: the toast says three and is gone in twelve seconds. */
  const [restoredWarnings, setRestoredWarnings] = useState<string[]>([]);
  /** The version a delete is asked about: nothing is deleted before the reader has said yes. */
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // A comparison belongs to the läsår it was picked in. The dialog stays
  // mounted while the page switches between this year and next, and a
  // version of one diffed against the other's grid lists every lesson as
  // added or removed — so a new year drops it (reset during render, as
  // React has it for state that follows a prop). So does a rename or a
  // question that was open: the version it names is another year's.
  const [comparedYear, setComparedYear] = useState(academicYearId);
  if (comparedYear !== academicYearId) {
    setComparedYear(academicYearId);
    setComparingId(null);
    setAgainstId("live");
    setRenamingId(null);
    setConfirmingId(null);
    setHandWork(null);
    setDeletingId(null);
    setRestoredWarnings([]);
  }
  // A version that is deleted (here or in another tab) is no longer a comparison: its detail stays in the query cache, and the dialog would go on saying
  // "changes since" a version that is gone, or beside a list that already shows the grid.
  if (versions) {
    if (comparingId !== null && !versions.some((version) => version.id === comparingId)) {
      setComparingId(null);
      setAgainstId("live");
    } else if (againstId !== "live" && !versions.some((version) => version.id === againstId)) {
      setAgainstId("live");
    }
  }
  /** The version's name as the list says it: the restore's safety version and the one a Ta in of Lägg det som går saves, in the reader's language (lib/version-name.ts). */
  const labelOf = useCallback(
    (version: { name: string } | undefined | null): string =>
      version
        ? versionLabel(
            version.name,
            (restored) => t("versionAutoRestore", { name: restored }),
            (what) =>
              what.kind === "CLASS" ? t("versionFillClass", { name: what.name }) : what.kind === "GRADE" ? (what.round === undefined ? t("versionFillGrade", { grade: what.grade }) : t("versionFillGradeRound", { grade: what.grade, round: what.round })) : what.kind === "SCHOOL" ? t("versionFillSchool") : t("versionFillPlain"),
          )
        : "",
    [t],
  );
  const { data: comparing } = useScheduleVersionDetail(comparingId);
  const { data: against } = useScheduleVersionDetail(againstId === "live" ? null : againstId);
  const { data: confirming } = useScheduleVersionDetail(confirmingId);

  const doSaveVersion = async () => {
    if (!academicYearId || !hasVisibleName(versionName)) return;
    try {
      await versionActions.save.mutateAsync({
        academicYearId,
        name: versionName.trim(),
      });
      setVersionName("");
      toast.success(t("versionSaved"));
    } catch (error) {
      showError(error);
    }
  };

  const doRenameVersion = async () => {
    const name = renameDraft.trim();
    if (!renamingId || !hasVisibleName(name)) return;
    try {
      await versionActions.rename.mutateAsync({ id: renamingId, name });
      stopRenaming();
      toast.success(t("versionRenamed", { name }));
    } catch (error) {
      showError(error);
    }
  };

  /**
   * What a restore says it did to the published lessons, when it did anything: the toast's second line. Said by what it did (`kind`), so that a count of
   * none is never read out ("0 lektioner flyttades och 3 togs bort") and each count has its own singular and plural.
   */
  const calendarText = (result: RestoreResult): string | undefined => {
    const moved = result.calendar?.moved ?? 0;
    const removed = result.calendar?.removed ?? 0;
    // A restore lays no row: the lessons it put on the board that the calendar does not have are the publication's to lay.
    const unlaid = result.calendar?.unlaid ?? 0;
    const waiting = unlaid > 0 ? t("versionRestoredUnlaid", { count: unlaid }) : "";
    if (moved === 0 && removed === 0) return waiting || undefined;
    const kind = moved > 0 && removed > 0 ? "both" : moved > 0 ? "moved" : "removed";
    // And how many people were told of it (g531 L-4): the restore reaches pupils and guardians, and the one who restored is the one who wants to know how many.
    // A gateway from before the notice leaves `told` out, and none is said then.
    const told = result.calendar?.told ?? 0;
    return [t("versionRestoredCalendar", { kind, moved, removed }), told > 0 ? t("versionRestoredTold", { count: told }) : "", waiting].filter(Boolean).join(" ");
  };

  /**
   * The restore, after the reader has said yes to it. In Direkt the school is asked first (reach.ask: once, and a no is no failure), then the gateway
   * answers what it did to the published lessons, or refuses (409 RESTORE_LOSES_HAND_WORK) because it would take lessons somebody had worked on: the
   * numbers are asked of the reader, who accepts them by the restore going again with the count (`confirmHandChanged`).
   */
  const doRestoreVersion = async (id: string, confirmHandChanged?: number) => {
    try {
      const result = await reach.ask(() => versionActions.restore.mutateAsync({ id, confirmHandChanged }));
      setConfirmingId(null);
      setHandWork(null);
      onRestored(); // full replace — the local command stack no longer applies
      // A restore is judged by nobody, so the gateway says what the restored week breaks that the week before did not: lunch breaks, rasts and the most lessons a day.
      // A lesson on a rast is said in words of its own here: the catalogue's sentence is about the one lesson a reader has just laid, and this is a whole week.
      const warnings = [
        ...new Set((result.warnings ?? []).map((warning) => (warning.code === "LESSON_ON_RAST" ? t("versionRestoredOnRast", warning.params) : warningText(tEngine, warning)))),
      ];
      const said = firstSentences(warnings, (count) => tCommon("andMore", { count }));
      setRestoredWarnings(warnings);
      if (said.length === 0) toast.success(t("versionRestored", { count: result.restoredLessons }), { description: calendarText(result) });
      else toast.warning(t("versionRestored", { count: result.restoredLessons }), { description: [calendarText(result), ...said].filter(Boolean).join(" "), duration: 12_000 });
    } catch (error) {
      setConfirmingId(null);
      setHandWork(null);
      // The school said no to the question of Direkt: nothing was done, and nothing is said.
      if (error instanceof DirectReachDeclined) return;
      if (error instanceof ApiError && error.status === 409 && error.code === "RESTORE_LOSES_HAND_WORK") {
        const params = error.params ?? {};
        const removed = Number(params["removed"] ?? 0);
        const handChanged = Number(params["handChanged"] ?? 0);
        // `lapsed` is the part of `handChanged` that stays in the calendar and lets go of a pupil's move (g531 L-5). A gateway from before it says nothing: then a
        // restore that takes no row off has only lapses to count, and one that takes rows is read as it always was.
        const lapsed = params["lapsed"] === undefined ? (removed === 0 ? handChanged : 0) : Number(params["lapsed"]);
        setHandWork({ id, removed, moved: Number(params["moved"] ?? 0), handChanged, lapsed });
        return;
      }
      // The year's regeneration lock (Schemaförslag): a Generera, an apply of
      // a schemaförslag or another restore is rewriting the year right now.
      if (error instanceof ApiError && error.code === "SCHEDULE_BUSY") toast.error(t("versionRestoreBusy"));
      else showError(error);
    }
  };

  /** The delete, after the reader has said yes to it: a failure is said, not swallowed. */
  const doDeleteVersion = async (id: string) => {
    try {
      await versionActions.remove.mutateAsync(id);
      setDeletingId(null);
      toast.success(t("versionDeleted"));
    } catch (error) {
      setDeletingId(null);
      showError(error);
    }
  };

  /** The dates a lesson runs between, when it has any: the part of its weeks that a badge cannot say. */
  const periodText = useCallback(
    (l: DiffLesson): string | null => {
      const startDate = dayOf(l.startDate);
      const endDate = dayOf(l.endDate);
      return startDate && endDate
        ? `${startDate}–${endDate}`
        : startDate
          ? t("diffFrom", { date: startDate })
          : endDate
            ? t("diffUntil", { date: endDate })
            : null;
    },
    [t],
  );

  /**
   * One line of the version diff. Every part of the diff's key shows here:
   * a part the key holds and the line leaves out turns a teacher swap into a
   * + and a − that read the same, a difference reported and then hidden.
   *
   * The pupils are counted unless `namePupils`. A list of them is too long for
   * every line, so they are named only where they are what differs.
   */
  const lessonLabel = useCallback(
    (l: DiffLesson, namePupils: boolean) => {
      const nameOf = (id: string) => {
        const teacher = teacherById.get(id);
        return teacher ? `${teacher.firstName[0]}. ${teacher.lastName}` : "?";
      };
      const startDate = dayOf(l.startDate);
      const endDate = dayOf(l.endDate);
      const period = periodText(l);
      const pupils = l.studentIds ?? [];
      const pupilNames = () =>
        pupils
          .map((id) => {
            const pupil = personById.get(id);
            return pupil ? `${pupil.firstName} ${pupil.lastName}` : "?";
          })
          .sort()
          .join(", ");
      return [
        subjectById.get(l.subjectId)?.name ?? "?",
        groupLabel({
          studentGroupId: l.studentGroupId,
          extraGroupIds: l.extraGroupIds ?? [],
        }) || "?",
        // Where a parked lesson was is not where it is: the tray is.
        isOnTray(l)
          ? t("diffOnTray")
          : `${tDays(String(l.dayOfWeek))} ${toHHMM(l.startTime)}–${toHHMM(l.endTime)}`,
        l.teacherId ? nameOf(l.teacherId) : null,
        l.coTeacherId ? t("diffCoTeacher", { name: nameOf(l.coTeacherId) }) : null,
        l.roomId ? t("diffRoom", { name: roomById.get(l.roomId)?.name ?? "?" }) : null,
        recurrenceBadge({ recurrence: weeksOf(l), startDate, endDate }, t),
        period,
        pupils.length === 0
          ? null
          : namePupils
            ? `⊕ ${pupilNames()}`
            : `⊕${pupils.length}`,
      ]
        .filter(Boolean)
        .join(" · ");
    },
    [subjectById, groupLabel, teacherById, roomById, personById, t, tDays, periodText],
  );

  /**
   * What the version says that the other side does not, by class. `from` is the version and `to` what it is compared with, so a lesson the grid has
   * and the version lacks is "added" and one the version has and the grid lacks is "removed" (the direction the dialog has always read).
   */
  /**
   * Two versions are compared in the order they were saved, whichever was pressed (g518 L-6): the older is where it starts and the newer where it ends, so a
   * "tillagd" is always something added since and the arrows never run backwards in time. A version is compared with the grid on screen the other way round:
   * the version is where it starts.
   */
  const savedOrder = useMemo(() => {
    if (!comparing || !against) return null;
    const savedAt = (id: string) => (versions ?? []).find((version) => version.id === id)?.createdAt;
    const pressed = savedAt(comparing.id);
    const picked = savedAt(against.id);
    return pressed !== undefined && picked !== undefined && new Date(picked) < new Date(pressed)
      ? { older: against, newer: comparing }
      : { older: comparing, newer: against };
  }, [comparing, against, versions]);

  const versionDiff = useMemo(() => {
    if (!comparing) return null;
    if (againstId === "live") return lessons ? byClass(diffLessons(comparing.lessons, lessons)) : null;
    return savedOrder ? byClass(diffLessons(savedOrder.older.lessons, savedOrder.newer.lessons)) : null;
  }, [comparing, lessons, againstId, savedOrder]);

  /** What restoring the version would do to the grid on screen: the grid is where it starts and the version where it ends. */
  const restoreCounts = useMemo(() => (confirming && lessons ? countsOf(diffLessons<DiffLesson>(lessons, confirming.lessons)) : null), [confirming, lessons]);

  const nameOfTeacher = useCallback(
    (id: string | null | undefined) => {
      const teacher = id ? teacherById.get(id) : undefined;
      return id ? (teacher ? `${teacher.firstName[0]}. ${teacher.lastName}` : "?") : t("diffNobody");
    },
    [teacherById, t],
  );
  const slotText = useCallback((lesson: DiffLesson) => (isOnTray(lesson) ? t("diffOnTray") : `${tDays(String(lesson.dayOfWeek))} ${toHHMM(lesson.startTime)}–${toHHMM(lesson.endTime)}`), [t, tDays]);
  const roomText = useCallback((id: string | null) => (id ? (roomById.get(id)?.name ?? "?") : t("diffNoRoom")), [roomById, t]);

  /** The weeks a lesson runs: the badge and the dates both, as "period" alone would say the same of two windows that are not the same. */
  const weeksText = useCallback(
    (lesson: DiffLesson): string =>
      [recurrenceBadge({ recurrence: weeksOf(lesson), startDate: dayOf(lesson.startDate), endDate: dayOf(lesson.endDate) }, t), periodText(lesson)].filter(Boolean).join(" · ") || t("diffEveryWeek"),
    [t, periodText],
  );

  /** What changed in a lesson that stands where it stood, one part at a time: "lärare: A. Ek → B. Lind". */
  const aspectText = useCallback(
    (aspect: Aspect, from: DiffLesson, to: DiffLesson): string => {
      const weeks = weeksText;
      const pupilName = (id: string) => {
        const pupil = personById.get(id);
        return pupil ? `${pupil.firstName} ${pupil.lastName}` : "?";
      };
      const before = new Set(from.studentIds ?? []);
      const after = new Set(to.studentIds ?? []);
      switch (aspect) {
        case "teacher":
          return `${t("diffAspectTeacher")}: ${nameOfTeacher(from.teacherId)} → ${nameOfTeacher(to.teacherId)}`;
        case "coTeacher":
          return `${t("diffAspectCoTeacher")}: ${nameOfTeacher(from.coTeacherId)} → ${nameOfTeacher(to.coTeacherId)}`;
        case "room":
          return `${t("diffAspectRoom")}: ${roomText(from.roomId)} → ${roomText(to.roomId)}`;
        case "weeks":
          return `${t("diffAspectWeeks")}: ${weeks(from)} → ${weeks(to)}`;
        case "groups":
          return `${t("diffAspectGroups")}: ${groupLabel({ studentGroupId: from.studentGroupId, extraGroupIds: from.extraGroupIds ?? [] })} → ${groupLabel({ studentGroupId: to.studentGroupId, extraGroupIds: to.extraGroupIds ?? [] })}`;
        case "locked":
          return `${t("diffAspectLocked")}: ${from.isLocked ? t("diffLocked") : t("diffUnlocked")} → ${to.isLocked ? t("diffLocked") : t("diffUnlocked")}`;
        case "owner":
          return `${t("diffAspectOwner")}: ${from.isGenerated ? t("diffOwnerGenerated") : t("diffOwnerHand")} → ${to.isGenerated ? t("diffOwnerGenerated") : t("diffOwnerHand")}`;
        case "placement":
          return `${t("diffAspectPlacement")}: ${from.fromPlacement ? t("diffPlaced") : t("diffNotPlaced")} → ${to.fromPlacement ? t("diffPlaced") : t("diffNotPlaced")}`;
        case "exempt": {
          const rules = (lesson: DiffLesson) => (lesson.exemptFrom ?? []).map((rule) => t(`exemptRule${rule}`)).join(t("exemptAnd")) || t("diffExemptNone");
          return `${t("diffAspectExempt")}: ${rules(from)} → ${rules(to)}`;
        }
        case "pupils":
          return `${t("diffAspectPupils")}: ${[...[...after].filter((id) => !before.has(id)).map((id) => `+${pupilName(id)}`), ...[...before].filter((id) => !after.has(id)).map((id) => `−${pupilName(id)}`)].sort().join(", ")}`;
      }
    },
    [t, nameOfTeacher, roomText, groupLabel, personById, weeksText],
  );

  /**
   * The classes of a lesson that more than one class has, on the line that says it moved or changed: the line stands under the lesson's own class, and the other
   * classes would otherwise not know it is theirs too ("Idrott · 4.2 + 4.1"). A lesson of one class says nothing, as the heading says it.
   */
  const sharedText = useCallback(
    (lesson: DiffLesson): string[] => ((lesson.extraGroupIds ?? []).length === 0 ? [] : [groupLabel({ studentGroupId: lesson.studentGroupId, extraGroupIds: lesson.extraGroupIds ?? [] })]),
    [groupLabel],
  );

  /** One entry of the diff as a line. A lesson that moved is told once, from where to where. */
  const entryText = useCallback(
    (entry: DiffEntry): string => {
      switch (entry.kind) {
        case "added":
          return lessonLabel(entry.to, false);
        case "removed":
          return lessonLabel(entry.from, false);
        case "moved":
          return [
            subjectById.get(entry.to.subjectId)?.name ?? "?",
            ...sharedText(entry.to),
            `${slotText(entry.from)} → ${slotText(entry.to)}`,
            ...(entry.room ? [`${t("diffAspectRoom")}: ${roomText(entry.from.roomId)} → ${roomText(entry.to.roomId)}`] : []),
          ].join(" · ");
        case "changed":
          return [
            subjectById.get(entry.to.subjectId)?.name ?? "?",
            ...(entry.aspects.includes("groups") ? [] : sharedText(entry.to)),
            slotText(entry.to),
            ...entry.aspects.map((aspect) => aspectText(aspect, entry.from, entry.to)),
          ].join(" · ");
        // A cut is one line that says it is a cut, with the weeks of the whole and of each half, and what a later half has that the first does not (its place, its teacher, its room).
        case "split":
        case "merged": {
          const whole = entry.kind === "split" ? entry.from : entry.to;
          const halves = entry.kind === "split" ? entry.to : entry.from;
          const first = halves[0]!;
          // A half is told by its dates (the halves of a cut run the same weeks, and differ in when), and by its weeks only when it has no dates to say.
          const halfText = (half: DiffLesson) => periodText(half) ?? weeksText(half);
          return [
            subjectById.get(whole.subjectId)?.name ?? "?",
            ...sharedText(whole),
            slotText(first),
            t(entry.kind === "split" ? "diffSplit" : "diffMerged", { whole: weeksText(whole), halves: halves.map(halfText).join(" + ") }),
            ...halves.slice(1).flatMap((half) => {
              // The arrow runs the way the comparison does: a cut makes the later half what it is from the first (first → half); a merge takes it away (half → first, the lesson the newer version has).
              const [before, after] = entry.kind === "split" ? [first, half] : [half, first];
              return [
                ...(placeOf(first) === placeOf(half) ? [] : [`${halfText(half)}: ${slotText(before)} → ${slotText(after)}`]),
                ...aspectsOf(first, half)
                  .filter((aspect) => aspect !== "weeks")
                  .map((aspect) => `${halfText(half)}: ${aspectText(aspect, before, after)}`),
              ];
            }),
          ].join(" · ");
        }
      }
    },
    [lessonLabel, subjectById, sharedText, slotText, roomText, aspectText, weeksText, t],
  );

  /** The classes of a diff, in their own order ("7A" before "7B" before "8A"), each with its entries in the order moved, changed, added, removed. */
  function byClass(entries: DiffEntry[]) {
    const classes = new Map<string, DiffEntry[]>();
    for (const entry of entries) classes.set(classOf(entry), [...(classes.get(classOf(entry)) ?? []), entry]);
    return {
      total: countsOf(entries),
      classes: [...classes.entries()]
        .map(([groupId, list]) => ({
          groupId,
          label: groupLabel({ studentGroupId: groupId, extraGroupIds: [] }) || "?",
          entries: [...list].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)),
          counts: countsOf(list),
        }))
        .sort((a, b) => a.label.localeCompare(b.label, "sv", { numeric: true })),
    };
  }

  /** "2 flyttade, 1 tillagd": the kinds that are there, in words. */
  const countsText = useCallback(
    (counts: Record<DiffEntry["kind"], number>) =>
      KIND_ORDER.filter((kind) => counts[kind] > 0)
        .map((kind) => t(`diffCount.${kind}`, { count: counts[kind] }))
        .join(", "),
    [t],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setRestoredWarnings([]);
        onOpenChange(next);
      }}
    >
      <DialogContent
        className="max-w-lg"
        // Escape lets a rename be, and only that: Radix listens on the document before the field does, so a field's own handler cannot keep the whole dialog from closing.
        onEscapeKeyDown={(event) => {
          if (renamingId === null) return;
          event.preventDefault();
          stopRenaming();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("versionsTitle")}</DialogTitle>
          <DialogDescription>{t("versionsBody")}</DialogDescription>
        </DialogHeader>
        {restoredWarnings.length > 0 ? (
          <div role="status" className="rounded-md border p-3 text-sm">
            <p className="font-medium">{t("versionRestoredWarnings")}</p>
            <ul tabIndex={0} aria-label={t("versionRestoredWarnings")} className="mt-1 max-h-40 space-y-1 overflow-y-auto">
              {restoredWarnings.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {history ? <HistoryList history={history} subjectById={subjectById} teacherById={teacherById} roomById={roomById} groupLabel={groupLabel} showError={showError} /> : null}
        <div className="flex gap-2" data-writes="SCHEMALAGGNING">
          {/* Named for a screen reader: the placeholder is an example, and
              it is gone as soon as a name is typed. */}
          <Input
            aria-label={t("versionNameLabel")}
            placeholder={t("versionNamePlaceholder")}
            value={versionName}
            onChange={(e) => setVersionName(e.target.value)}
          />
          <Button
            onClick={doSaveVersion}
            disabled={versionActions.save.isPending || !hasVisibleName(versionName)}
          >
            {versionActions.save.isPending ? (
              <Loader2 className="animate-spin" />
            ) : (
              t("versionSave")
            )}
          </Button>
        </div>
        {/* The list's own ladder: "no versions yet" only once the list has
            answered, and a failed read said as one rather than as none. */}
        <div className="max-h-80 space-y-2 overflow-y-auto">
          {versionsQuery.isLoading ? (
            <div aria-busy="true">
              <Skeleton className="h-16 w-full" />
            </div>
          ) : versionsQuery.isError ? (
            <Notice tone="destructive" title={t("versionsLoadFailed")}>
              {t("versionsLoadFailedHint")}
            </Notice>
          ) : (versions ?? []).length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {t("versionsEmpty")}
            </p>
          ) : (
            (versions ?? []).map((version) => (
              <div
                key={version.id}
                className="flex items-center justify-between gap-2 rounded-md border px-3 py-2"
              >
                {renamingId === version.id ? (
                  /* The name is the one thing a version lets be changed: it is a snapshot. Enter saves it and Escape lets it be. */
                  <form
                    className="flex min-w-0 flex-1 gap-1.5"
                    data-writes="SCHEMALAGGNING"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void doRenameVersion();
                    }}
                  >
                    <Input
                      autoFocus
                      aria-label={t("versionRenameLabel")}
                      maxLength={120}
                      value={renameDraft}
                      onChange={(event) => setRenameDraft(event.target.value)}
                    />
                    <Button type="submit" size="sm" disabled={versionActions.rename.isPending || !hasVisibleName(renameDraft)}>
                      {versionActions.rename.isPending ? <Loader2 className="animate-spin" /> : t("versionRenameSave")}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={stopRenaming}>
                      {t("versionRenameCancel")}
                    </Button>
                  </form>
                ) : (
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{labelOf(version)}</div>
                    <div className="text-xs tabular-nums text-muted-foreground">
                      {savedAt.format(new Date(version.createdAt))} ·{" "}
                      {t("lessonCount", { count: version.lessonCount })}
                    </div>
                  </div>
                )}
                {/* Each button names its version: a list of rows that all
                    say "Återställ" is one question asked many times. */}
                <div className="flex shrink-0 gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setComparingId(comparingId === version.id ? null : version.id);
                      setAgainstId("live");
                    }}
                    title={t("versionCompare")}
                    aria-label={t("versionCompareNamed", { name: labelOf(version) })}
                    aria-pressed={comparingId === version.id}
                  >
                    <GitCompareArrows />
                  </Button>
                  <Button
                    id={`version-rename-${version.id}`}
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setRenamingId(version.id);
                      setRenameDraft(version.name);
                    }}
                    data-writes="SCHEMALAGGNING"
                    title={t("versionRename")}
                    aria-label={t("versionRenameNamed", { name: labelOf(version) })}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setConfirmingId(version.id)}
                    disabled={versionActions.restore.isPending}
                    data-writes="SCHEMALAGGNING"
                    aria-label={t("versionRestoreNamed", { name: labelOf(version) })}
                  >
                    {t("versionRestore")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDeletingId(version.id)}
                    disabled={versionActions.remove.isPending}
                    data-writes="SCHEMALAGGNING"
                    title={t("versionDelete")}
                    aria-label={t("versionDeleteNamed", { name: labelOf(version) })}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>

        {comparingId ? (
          <section aria-labelledby="version-diff-title" className="space-y-2 rounded-md border p-3">
            <h3 id="version-diff-title" className="text-sm font-semibold">
              {againstId === "live"
                ? t("diffTitle", { name: labelOf(comparing) })
                : t("diffBetween", { from: labelOf(savedOrder?.older ?? comparing), to: labelOf(savedOrder?.newer ?? against) })}
            </h3>
            {/* A version is compared with the grid on screen, or with another version: what was done between two Saturdays. */}
            <div className="flex items-center gap-2 text-xs">
              <label htmlFor="version-against" className="shrink-0 text-muted-foreground">
                {t("diffAgainst")}
              </label>
              <NativeSelect id="version-against" value={againstId} onChange={(event) => setAgainstId(event.target.value)}>
                <option value="live">{t("diffAgainstLive")}</option>
                {(versions ?? [])
                  .filter((version) => version.id !== comparingId)
                  .map((version) => (
                    <option key={version.id} value={version.id}>
                      {labelOf(version)} · {savedAt.format(new Date(version.createdAt))}
                    </option>
                  ))}
              </NativeSelect>
            </div>
            {!versionDiff ? (
              <p className="text-sm text-muted-foreground" aria-busy="true">
                {t("diffLoading")}
              </p>
            ) : versionDiff.classes.length === 0 ? (
              <p className="text-sm text-muted-foreground">{againstId === "live" ? t("diffIdentical") : t("diffIdenticalVersions")}</p>
            ) : (
              /* Every class on its own, and every entry in it: a list cut at eight lines hid what the reader came to see. The ↔, ÷, ∪, ~, + and −
                 are for the eye, and the word before each is for the ear. */
              <div className="space-y-3">
                <p className="text-xs font-medium text-foreground">{countsText(versionDiff.total)}</p>
                <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
                  {versionDiff.classes.map((group) => (
                    <div key={group.groupId} className="space-y-1">
                      <h4 className="text-xs font-semibold text-foreground">
                        {group.label} <span className="font-normal text-muted-foreground">· {countsText(group.counts)}</span>
                      </h4>
                      <ul className="space-y-1 text-xs text-muted-foreground">
                        {group.entries.map((entry, index) => (
                          <li key={index} className="min-w-0 break-words">
                            <span aria-hidden="true">{KIND_MARK[entry.kind]} </span>
                            <span className="sr-only">{t(`diffKind.${entry.kind}`)}: </span>
                            {entryText(entry)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        ) : null}
      </DialogContent>
      {/* Restoring replaces the whole grundschema (E9): the reader is asked first, and told what changes and that a safety copy is saved. */}
      <RestoreQuestion
        open={confirmingId !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmingId(null);
        }}
        title={t("versionRestoreConfirmTitle", { name: labelOf((versions ?? []).find((version) => version.id === confirmingId)) })}
        description={[
          t("versionRestoreConfirmBody"),
          restoreCounts === null
            ? ""
            : countsText(restoreCounts)
              ? t("versionRestoreConfirmCounts", { counts: countsText(restoreCounts) })
              : t("versionRestoreConfirmSame"),
        ]
          .filter(Boolean)
          .join(" ")}
        confirmLabel={t("versionRestore")}
        destructive={false}
        pending={versionActions.restore.isPending}
        pendingText={t("versionRestoring")}
        onConfirm={() => confirmingId && void doRestoreVersion(confirmingId)}
        details={<RestoreCheckNotice versionId={confirmingId} />}
      />
      {/* The second question, asked every time (not once, as the school's): lessons somebody has worked on go, and what is done on the days is not in the safety version. */}
      <RestoreQuestion
        open={handWork !== null}
        onOpenChange={(next) => {
          if (!next) setHandWork(null);
        }}
        // The hand work is of two kinds (g531): rows that go with their lesson, and rows that stay and lose a pupil's move for the day (the database lets the move go
        // when the two lessons no longer overlap). "Tar bort 0 lektioner. 1 av dem har…" is false for the second, so each is said as what it is, and both when both.
        title={handWork ? t(handWorkWords(handWork).title) : ""}
        description={handWork ? t(handWorkWords(handWork).body, handWorkWords(handWork).values) : ""}
        confirmLabel={t("versionRestoreHandWorkConfirm")}
        destructive
        pending={versionActions.restore.isPending}
        pendingText={t("versionRestoring")}
        onConfirm={() => handWork && void doRestoreVersion(handWork.id, handWork.handChanged)}
      />
      <ConfirmDialog
        open={deletingId !== null}
        onOpenChange={(next) => {
          if (!next) setDeletingId(null);
        }}
        title={t("versionDeleteConfirmTitle", { name: labelOf((versions ?? []).find((version) => version.id === deletingId)) })}
        description={t("versionDeleteConfirmBody")}
        confirmLabel={t("versionDelete")}
        destructive
        loading={versionActions.remove.isPending}
        onConfirm={() => deletingId && void doDeleteVersion(deletingId)}
      />
      {reach.question}
    </Dialog>
  );
}

/** What stands before an entry of the diff. */
const KIND_MARK: Record<DiffEntry["kind"], string> = { moved: "↔", split: "÷", merged: "∪", changed: "~", added: "+", removed: "−" };
