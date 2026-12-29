"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { DirectReachDeclined } from "@/lib/direct-reach";
import { fetchGenerateRunning, invalidateAfterWriteIn, fetchWriteInPreview, writeIn, writeInKey, type WriteInAnswer, type WriteInNotWritten } from "@/lib/placement-write-in";
import { verdictSentence } from "@/lib/requirement-placement-text";
import { warningText } from "@/lib/staffing-warnings";
import { useDirectReachAsk } from "@/lib/use-direct-reach-ask";

/*
 * SKRIV IN FÖRLÄGGNINGARNA (E4b, spår E:s rest PR 2): the button's dialog on Förlägg i veckan. It asks the gateway what a write would do (GET, which writes nothing), says it in whole sentences, names every förläggning
 * that is left and why, and writes when the scheduler says so (POST), after the question the school is asked once in Direkt (useDirectReachAsk).
 *
 * Behind a lazy import on the page, with the module of its requests (lib/placement-write-in.ts): the route has no bytes to spare and the dialog is for a school that cannot get Generera to finish, which presses the button once.
 */

export interface WriteInDialogProps {
  year: { id: string; name: string; isActive: boolean };
  onClose: () => void;
  /** A förläggning left, in the words the week uses of a lesson: the post and the day and clock of the row ("Matematik 7A tisdag 10:00–11:00"); the block's name for a block's lesson. */
  nameOf: (left: WriteInNotWritten) => string;
}

/** The reasons the generator would not take a room (placement-room-refusal.ts), by the code the gateway says them with. */
const ROOM_REASONS = ["SEATS", "TYPE", "YEARS", "LOCK"] as const;

/** The reasons a förläggning is left (WriteInNotWritten), in the order the summary counts them. */
const LEFT_REASONS = ["REFUSED", "NO_ROOM", "BLOCK", "PARKED"] as const;

export function WriteInDialog({ year, onClose, nameOf }: WriteInDialogProps) {
  const t = useTranslations("writeIn");
  const tEngine = useTranslations("engineMessages");
  const tCommon = useTranslations("common");
  const tPlacements = useTranslations("requirements.placements");
  const queryClient = useQueryClient();
  const reach = useDirectReachAsk();

  // What a write would do, read now and never kept: the week moves under the rows, and a preview an hour old is not what a write does.
  const preview = useQuery({ queryKey: writeInKey(year.id), queryFn: () => fetchWriteInPreview(year.id), staleTime: 0, gcTime: 0, retry: false });
  // A Generera run of the year that is going: asked when the dialog opens, and again while it is going. An answer that fails says nothing.
  const running = useQuery({ queryKey: ["generateRunning", year.id], queryFn: () => fetchGenerateRunning(year.id), staleTime: 0, retry: false, refetchInterval: (query) => (query.state.data ? 5000 : false) }).data === true;
  const [written, setWritten] = useState<WriteInAnswer | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  // The press of Skriv in takes its button away (the answer has Stäng and the way to the board instead), and a live region that is mounted with its words in it is often not read: the answer is where focus is put, so that it is.
  const answerRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (written !== null) answerRef.current?.focus();
  }, [written]);

  // The preview is read again when the dialog is opened again, and not by a window that comes back to the page while it is open (nothing the reader has not seen is written).
  useEffect(() => () => void queryClient.removeQueries({ queryKey: writeInKey(year.id) }), [queryClient, year.id]);

  const answer = written ?? preview.data ?? null;
  const nothingToWrite = answer !== null && answer.lessonsWritten === 0 && answer.lessonsReplaced === 0;
  // A write that writes nothing new and takes away what an earlier one wrote: it is not "0 lessons are written" (g671 L-10).
  const onlyRemoves = answer !== null && answer.lessonsWritten === 0 && answer.lessonsReplaced > 0;

  const sentenceOfLeft = (left: WriteInNotWritten): string => {
    if (left.reason === "NO_ROOM") return t("left.NO_ROOM");
    if (left.reason === "BLOCK") return t("left.BLOCK");
    if (left.reason === "PARKED") return t("left.PARKED");
    const reason = left.verdict?.reason;
    if (reason === "BOARD_ROOM_NOT_ALLOWED") {
      const why = left.verdict?.params?.["reason"];
      return typeof why === "string" && (ROOM_REASONS as readonly string[]).includes(why) ? t(`roomNotAllowed.${why as (typeof ROOM_REASONS)[number]}`) : t("roomNotAllowed.OTHER");
    }
    return reason ? verdictSentence(tPlacements, reason, left.verdict?.params as Record<string, string | number> | undefined) : t("left.REFUSED");
  };

  const write = async () => {
    setWriting(true);
    setFailure(null);
    try {
      const result = await reach.ask(() => writeIn(year.id));
      setWritten(result);
      // Not waited for: the write is done and said, and the dialog may be closed while what is on the page is read again.
      void invalidateAfterWriteIn(queryClient);
    } catch (error) {
      // The reader said no to the question before a change in Direkt: not a failure, nothing was written.
      if (error instanceof DirectReachDeclined) return;
      if (error instanceof ApiError && error.status === 409 && error.code === "SCHEDULE_BUSY") setFailure(t("busy"));
      else if (error instanceof ApiError && error.status === 409 && error.code === "DIRECT_REACH_UNANSWERED") setFailure(t("reachUnanswered"));
      else if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) {
        // No answer, or the service's own failure: the write may have happened. The preview and what reads the grundschema are read again, and the preview says what is left.
        setFailure(t("unknown"));
        void invalidateAfterWriteIn(queryClient);
      } else setFailure(t("failed"));
    } finally {
      setWriting(false);
    }
  };

  const boardHref = year.isActive ? "/admin/timetable" : `/admin/timetable?year=${year.id}`;

  return (
    <Dialog open onOpenChange={(next) => (next || writing ? undefined : onClose())}>
      {/* A write that is on its way is not taken back by Avbryt, Escape or a click outside: the answer would be lost and the lessons written all the same (as the question of Direkt, which this is asked through, does not let go while it is busy). */}
      <DialogContent
        className="max-w-2xl"
        closeDisabled={writing}
        onEscapeKeyDown={(event) => {
          if (writing) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (writing) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description", { year: year.name })}</DialogDescription>
        </DialogHeader>

        {preview.isPending && written === null ? (
          <div className="space-y-2" role="status" aria-label={t("loading")}>
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : null}
        {preview.isError && written === null ? <Notice tone="warning">{t("previewFailed")}</Notice> : null}

        {answer !== null ? (
          <div className="space-y-3 text-sm" data-testid="write-in-answer">
            {written !== null ? (
              <>
                <p ref={answerRef} tabIndex={-1} className="font-medium focus:outline-none" role="status">
                  {nothingToWrite
                    ? // "The lessons were already exactly what the placements give" is not true of a row that was left: then only that nothing changed (g671 L-10).
                      t(written.notWritten.length > 0 ? "nothingWritten" : "nothingChanged")
                    : onlyRemoves
                      ? t("removed", { count: written.lessonsReplaced })
                      : t("written", { lessons: written.lessonsWritten, posts: written.postsWritten })}
                </p>
                {written.lessonsReplaced > 0 && !onlyRemoves ? <p>{t("replaced", { count: written.lessonsReplaced })}</p> : null}
                {written.calendarLessonsRemoved > 0 ? <Notice tone="warning">{t("calendarRemoved", { count: written.calendarLessonsRemoved })}</Notice> : null}
                {/* No judge lays these lessons against a class's break, so the gateway says which classes the written week leaves without one (L1b). */}
                {written.warnings?.length ? (
                  <Notice tone="warning">
                    {written.warnings.map((warning) => (
                      <p key={JSON.stringify(warning.params)}>{warningText(tEngine, warning)}</p>
                    ))}
                  </Notice>
                ) : null}
                {written.safetyVersionId !== null ? <p>{t("restorePoint")}</p> : null}
              </>
            ) : nothingToWrite ? (
              <p className="font-medium">{t("nothingToWrite")}</p>
            ) : (
              <>
                <p className="font-medium">{onlyRemoves ? t("willRemove", { count: answer.lessonsReplaced }) : t("willWrite", { lessons: answer.lessonsWritten, posts: answer.postsWritten })}</p>
                {answer.lessonsReplaced > 0 && !onlyRemoves ? <p>{t("willReplace", { count: answer.lessonsReplaced })}</p> : null}
                {answer.calendarLessonsRemoved > 0 ? <Notice tone="warning">{t("willRemoveCalendar", { count: answer.calendarLessonsRemoved })}</Notice> : null}
                {running ? <Notice tone="warning">{t("runningNote")}</Notice> : null}
                <p className="text-muted-foreground">{t("willRestorePoint")}</p>
              </>
            )}

            {answer.notWritten.length > 0 ? (
              <section aria-labelledby="write-in-left" className="space-y-1.5">
                <h3 id="write-in-left" className="font-medium">
                  {t(written !== null ? "leftTitleWritten" : "leftTitle", { count: answer.notWritten.length })}
                </h3>
                {/* A school with hundreds of posts and no rooms has hundreds of lines in a box of 256 px: how many for each reason comes before them (g671 L-8). */}
                {answer.notWritten.length > 1 ? (
                  <p className="text-muted-foreground" data-testid="write-in-summary">
                    {LEFT_REASONS.map((reason) => ({ reason, count: answer.notWritten.filter((left) => left.reason === reason).length }))
                      .filter((entry) => entry.count > 0)
                      .map((entry) => t(`leftSummary.${entry.reason}`, { count: entry.count }))
                      .join(" · ")}
                  </p>
                ) : null}
                <ul className="max-h-64 space-y-1 overflow-y-auto pr-1" tabIndex={0} aria-labelledby="write-in-left">
                  {answer.notWritten.map((left) => (
                    <li key={left.rowId} className="break-words" data-testid="write-in-left">
                      <span className="font-medium">{nameOf(left)}</span>: {sentenceOfLeft(left)}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : null}

        {failure !== null ? <Notice tone="destructive">{failure}</Notice> : null}
        {reach.question}

        <DialogFooter>
          {written !== null ? (
            <>
              <Button variant="outline" onClick={onClose}>
                {tCommon("close")}
              </Button>
              <Button asChild>
                <Link href={boardHref}>{t("toTheBoard")}</Link>
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={writing}>
                {tCommon("cancel")}
              </Button>
              <Button onClick={() => void write()} disabled={writing || preview.isPending || preview.isError || nothingToWrite} data-writes="SCHEMALAGGNING DRIFT">
                {writing ? <Loader2 className="animate-spin" /> : null}
                {writing ? t("writing") : t("confirm")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
