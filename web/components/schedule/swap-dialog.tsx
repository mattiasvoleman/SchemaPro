"use client";

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, Lock } from "lucide-react";
import { ApiError } from "@/lib/api";
import { LESSON_IS_PLACED } from "@/lib/lesson-is-placed";
import {
  applyBody,
  clockOf,
  SWAP_LOCKED,
  SWAP_SPLITS_PARALLEL,
  SWAP_STALE,
  useSwaps,
  type ExternalTouch,
  type SoftCost,
  type SwapMove,
  type SwapPair,
  type SwapProposal,
  type SwapSlot,
  type SwapSuggestion,
} from "@/lib/swaps";
import { swapPreview, type PreviewedProposal } from "@/lib/swap-store";
import { brickSubject, layBodyOf, REQUIREMENT_PLACEMENTS_STALE, type TrayBrick } from "@/lib/board-tray";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Notice } from "@/components/ui/notice";
import { apiErrorText } from "@/lib/api-error-text";
import { placementLinkOfRefusal } from "@/lib/placement-link";
import { Link } from "@/i18n/navigation";
import { warningSentences, warningText } from "@/lib/staffing-warnings";
import { DirectReachDeclined } from "@/lib/direct-reach";
import { placementWarningLink } from "@/components/schedule/placement-warning-link";
import { handWorkOf, releaseFill, RESTORE_CHANGED_SINCE, undoFill, type HandWork } from "@/lib/board-fill";
import { markedBricks } from "@/lib/marked-bricks";

/** How long the applied toast, and with it Ångra, stays up (as after the room optimisation). */
const UNDO_TOAST_MS = 15_000;
/** How long Ångra stands on its own after *Föreslå det som blev över* took the toast it stood on: the fill's dialog is over it meanwhile. */
const UNDO_KEPT_MS = 120_000;

/** The soft rules in the order a school feels them: the pupils' day first. */
const SOFT_ORDER = ["PUPIL_GAPS", "TEACHER_GAPS", "DISTRIBUTION", "TEACHER_DAY"] as const;

/** The names a proposal's lines are told in: the page's own lists, since a proposal names ids only. */
export interface SwapNames {
  teacherName: (id: string) => string | null;
  roomName: (id: string) => string | null;
}

/** What one apply is: who was picked, and so which lessons may be locked. */
interface ApplyHow {
  /** The lesson the schemaläggare picked. None for a brick or a lesson on the tray: the moves make room for it, and no lesson of them was chosen. */
  lessonId: string | null;
  /** Byt plats: the other lesson of the two, whom the person chose as well and who may therefore be locked. */
  alsoPicked?: string[];
  /** Gör plats for a brick: the brick the moves make room for, which the apply lays in the room made, in the same transaction. */
  brick?: { brick: TrayBrick; yearId: string };
}

interface Applying {
  /** Whether the tray holds more bricks than the one this apply lays (E20): the toast of a Gör plats that laid a brick offers *Föreslå det som blev över* only then. Absent: it is offered. */
  othersLeft?: boolean;
  /** `moved`: lessons were moved under the page (an apply, or its undo). False: the host is only to read again, nothing moved (a brick's part that had changed). */
  onApplied: (moved: boolean) => void;
  /** The question before a change in Direkt that reaches families (lib/use-direct-reach-ask.tsx), asked around an apply and never around its undo. */
  guard?: <T>(run: () => Promise<T>) => Promise<T>;
  /** The proposals no longer describe the timetable: ask again. */
  again: () => void;
  /** The question of hand work before an Ångra in Direkt takes published lessons somebody has worked on. Held by whoever outlives the toast (the tray's panel). */
  askHandWork?: (work: HandWork) => Promise<boolean>;
}

/**
 * Applying a proposal and taking it back, the one way for every list of them (Föreslå byten, Byt plats, Gör plats): the gateway's own sentence
 * for every 409, an Ångra on the toast that sends the same moves reversed (for a brick laid in the room made, a restore of the version before), and what was said of the calendar. `done` runs when the apply went
 * through, before the toast, so that the list that asked can close.
 */
function useApplyProposal({ onApplied, guard, again, othersLeft, askHandWork }: Applying) {
  const t = useTranslations("swaps");
  const tCommon = useTranslations("common");
  const tTray = useTranslations("boardTray");
  const tEngine = useTranslations("engineMessages");
  const { apply } = useSwaps();
  const message = (error: unknown) => (error instanceof Error ? apiErrorText(error, tCommon) : t("failed"));
  /** Toastens text, med länken till förläggningen när svaret säger att en lektion lades på en (LESSON_ON_PLACEMENT). */
  const withLink = (description: string, warnings: Parameters<typeof placementWarningLink>[0]) => {
    const link = placementWarningLink(warnings, t("showPlacement"));
    return link ? (
      <>
        {description} {link}
      </>
    ) : (
      description
    );
  };

  /**
   * The same moves sent back: the apply's answer names them. What it says is what it did: the timetable's lessons stand on their old times and
   * the published ones that followed are moved back. The calendar lessons the swap removed (`removedBySwap`), and any the undo had to remove in
   * its turn, do not come back with it, nor does what hung on them. A lesson the person chose that was locked is still locked and is the
   * person's to move back, so `alsoPicked` goes with the undo.
   */
  const undo = async (how: ApplyHow, moves: SwapMove[], removedBySwap: number) => {
    try {
      const result = await apply.mutateAsync(applyBody(how.lessonId, moves, "Före ångra", { alsoPicked: how.alsoPicked }));
      onApplied(true);
      const gone = removedBySwap + result.removedCalendarLessons;
      const description = [
        result.propagatedLessons > 0 ? t("undoneCalendar", { count: result.propagatedLessons }) : null,
        gone > 0 ? t("undoneNotRestored", { count: gone }) : null,
        // The same moves back are a change like any other: a class whose break they take is told (LUNCH_BREAK_TAKEN).
        ...warningSentences(tEngine, (count) => tCommon("andMore", { count }), result.warnings ?? []),
      ]
        .filter((part) => part !== null)
        .join(" ");
      const say = result.warnings?.length ? toast.warning : toast.success;
      if (description) say(t("undone"), { description: withLink(description, result.warnings), duration: UNDO_TOAST_MS });
      else toast.success(t("undone"));
    } catch (error) {
      // Only a stale answer is "the timetable has changed": a lesson locked or a rule the moves back break are refused in their own words (g784).
      toast.error(error instanceof ApiError && error.code === SWAP_STALE ? t("undoStale") : message(error));
    }
  };

  /**
   * A swap that laid a brick is taken back by restoring the version it saved first: the moves reversed would land on the laid lesson. The gateway restores only while the
   * year still holds what the write left (`after`), so that nothing done since is lost.
   */
  const undoLaid = async (versionId: string, after: string, removedBySwap: number) => {
    try {
      let confirmed: number | undefined;
      let result: Awaited<ReturnType<typeof undoFill>>;
      for (;;) {
        try {
          result = await undoFill(versionId, confirmed, after);
          break;
        } catch (failure) {
          const work = handWorkOf(failure);
          if (work === null || !askHandWork) throw failure;
          if (!(await askHandWork(work))) {
            toast.message(t("undoneLaidNot"));
            return;
          }
          confirmed = work.handChanged;
        }
      }
      onApplied(true);
      const moved = result.calendar?.moved ?? 0;
      const gone = removedBySwap + (result.calendar?.removed ?? 0);
      const description = [moved > 0 ? t("undoneCalendar", { count: moved }) : null, gone > 0 ? t("undoneNotRestored", { count: gone }) : null].filter((part) => part !== null).join(" ");
      toast.success(t("undoneLaid"), description ? { description, duration: UNDO_TOAST_MS } : undefined);
    } catch (error) {
      toast.error(error instanceof ApiError && error.code === RESTORE_CHANGED_SINCE ? t("undoStale") : message(error));
    }
  };

  const run = async (proposal: SwapProposal, how: ApplyHow, done: () => void) => {
    try {
      // A brick is laid where the proposal says and in the room it says (the room the brick was asked in, or the one the search found for it).
      const lay =
        how.brick && proposal.lay
          ? layBodyOf(how.brick.brick, how.brick.yearId, {
              dayOfWeek: proposal.lay.slot.dayOfWeek,
              startTime: clockOf(proposal.lay.slot.startMinutes),
              roomId: proposal.lay.roomId,
            })
          : undefined;
      const send = () =>
        apply.mutateAsync(applyBody(how.lessonId, proposal.moves, undefined, { alsoPicked: how.alsoPicked, ...(how.brick ? { forBrick: true } : {}), ...(lay ? { lay } : {}) }));
      const result = await (guard ? guard(send) : send());
      onApplied(true);
      done();
      const description = [
        result.propagatedLessons > 0 ? t("calendarUpdated", { count: result.propagatedLessons }) : null,
        // What the rows that went carried is said when the gateway says it: rows that carried nothing are then said to have been taken, and without the vikarie, log and homework the older
        // text promised them; the ones that carried something are counted.
        result.removedCalendarLessons > 0
          ? result.removedWithDayWork === undefined
            ? t("calendarRemoved", { count: result.removedCalendarLessons })
            : [t("calendarRemovedCount", { count: result.removedCalendarLessons }), result.removedWithDayWork > 0 ? t("calendarRemovedCarried", { count: result.removedWithDayWork, removed: result.removedCalendarLessons }) : null].filter((part) => part !== null).join(" ")
          : null,
        // Låset vid en flytt (E4): the swap locked what it moved, and Ångra takes the lock off with it. A laid brick's Ångra restores the version before, which does too.
        result.lockedByMove && result.lockedLessonIds?.length ? t(result.laid && result.after === undefined ? "lockedByMoveKept" : "lockedByMove", { count: result.lockedLessonIds.length }) : null,
        // Undantag med flit (E1b): a lesson moved by hand loses the exemption it stood on, and Ångra does not give it back.
        result.exemptionsEnded?.length ? t("exemptionsEnded", { count: result.exemptionsEnded.length }) : null,
        // A class the moves leave with no lunch break (LUNCH_BREAK_TAKEN): the preview said it, and the write says it again, since the week may have changed in between.
        ...warningSentences(tEngine, (count) => tCommon("andMore", { count }), result.warnings ?? []),
      ]
        .filter((part) => part !== null)
        .join(" ");
      // A swap that laid a brick is taken back as a whole, by the version before it (undoLaid), and only while nothing else has changed the year since.
      if (result.laid) {
        // The board has changed under what the fill left over (E20): the toast offers *Föreslå det som blev över* again, which lays 0 to 9 more each time (DEPLOYMENT §35.18), on the whole school.
        const after = result.after;
        // Sonner closes a toast when its second button is pressed, and Ångra with it: the Ångra is put back on a toast of its own (a Ta in that follows makes it stale, which the gateway says).
        const takeBack = after === undefined ? null : { label: t("undo"), onClick: () => void undoLaid(result.versionId, after, result.removedCalendarLessons) };
        const askLeftOver =
          othersLeft !== false && how.brick
            ? {
                label: t("askLeftOver"),
                onClick: () => {
                  markedBricks.askLeftOver(how.brick!.yearId);
                  if (takeBack) toast.message(t("undoKept"), { duration: UNDO_KEPT_MS, action: takeBack });
                },
              }
            : null;
        toast.success(t(result.laid.noRoom ? "appliedAndLaidNoRoom" : "appliedAndLaid", { count: proposal.moves.length }), {
          ...(description ? { description: withLink(description, result.warnings) } : {}),
          duration: UNDO_TOAST_MS,
          ...(takeBack
            ? { action: takeBack, ...(askLeftOver ? { cancel: askLeftOver } : {}) }
            : askLeftOver
              ? { action: askLeftOver }
              : {}),
        });
        return;
      }
      (result.warnings?.length ? toast.warning : toast.success)(t("applied", { count: proposal.moves.length }), {
        ...(description ? { description: withLink(description, result.warnings) } : {}),
        duration: UNDO_TOAST_MS,
        action: {
          label: t("undo"),
          onClick: () => void undo(how, result.undo, result.removedCalendarLessons),
        },
      });
    } catch (error) {
      // Avbryt on the question before a change in Direkt is an answer and not a failure: the proposal stands, nothing was changed.
      if (error instanceof DirectReachDeclined) return;
      // A brick whose part has changed since its form was opened (Att lägga's own 409, which the whole request is rolled back for): asking again with the
      // same brick is the same answer, so the tray is read again and the form closes, as the tray's own lay does (g526).
      if (how.brick && error instanceof ApiError && error.status === 409 && error.code === REQUIREMENT_PLACEMENTS_STALE) {
        toast.error(tTray("errors.stale"));
        // The whole request was rolled back: the host reads the tray again, and no lesson moved under the page (g532).
        onApplied(false);
        done();
        return;
      }
      if (error instanceof ApiError && error.status === 409) {
        // Stale, parted, locked or placed: the proposals no longer describe the
        // timetable, and the clash rule's own sentence is the reason otherwise.
        toast.error(
          error.code === SWAP_STALE
            ? t("stale")
            : error.code === SWAP_SPLITS_PARALLEL
              ? t("splitsParallel")
              : error.code === SWAP_LOCKED
                ? t("lockedPartner")
                : error.code === LESSON_IS_PLACED
                  ? t("placed")
                  : apiErrorText(error, tCommon),
        );
        again();
        return;
      }
      toast.error(message(error));
    }
  };

  return { run, applying: apply.isPending };
}

/** "Tisdag 10:00–11:00", the way a move line says where a lesson stands. */
function useSlotLabel() {
  const tDays = useTranslations("days");
  return useCallback((slot: SwapSlot) => `${tDays(String(slot.dayOfWeek))} ${clockOf(slot.startMinutes)}–${clockOf(slot.endMinutes)}`, [tDays]);
}

interface ProposalCardProps extends SwapNames {
  proposal: SwapProposal;
  /** The lessons the schemaläggare chose themselves: marked "Vald". */
  pickedIds: ReadonlySet<string>;
  applying: boolean;
  onApply: () => void;
  /** Gör plats and Byt plats: the board shows one proposal at a time, and this says which, and lets another be shown. */
  shown?: boolean;
  onShow?: () => void;
}

/** One proposal: what moves where, what goes along, what it takes out of the calendar, what it holds and what it costs. */
function ProposalCard({ proposal, pickedIds, teacherName, roomName, applying, onApply, shown, onShow }: ProposalCardProps) {
  const t = useTranslations("swaps");
  const slotLabel = useSlotLabel();
  /** The board's layer did not arrive, so the proposal is not drawn: the card does not say that it is (g548 L-2, as Lägg det som går' dialog does). */
  const drawFailed = useSyncExternalStore(swapPreview.subscribe, swapPreview.drawFailed, () => false);
  const lessonOf = (id: string) => proposal.lessons.find((lesson) => lesson.id === id);
  const labelOf = (id: string) => {
    const lesson = lessonOf(id);
    return lesson ? `${lesson.subjectName} ${lesson.groupName}` : "?";
  };

  const costText = (cost: SoftCost) => {
    const text = (value: number) => (cost.unit === "MINUTES" ? t("minutes", { count: Math.round(value) }) : t("breaches", { count: value }));
    return (
      <span className={cn("tabular-nums", cost.delta < 0 && "font-semibold text-foreground", cost.delta > 0 && "font-semibold text-destructive")}>
        {text(cost.before)} → {text(cost.after)}
      </span>
    );
  };

  const externalText = (touch: ExternalTouch) =>
    t(`external.${touch.kind}`, {
      teacher: teacherName(touch.resourceId) ?? t("unnamedTeacher"),
      room: roomName(touch.resourceId) ?? "?",
      schools: touch.schools.join(", "),
      when: slotLabel(touch),
    });

  // Annan ledig sal: the room a lesson is given, in the page's own names. Told as "byter sal" when the page cannot name them.
  const roomLine = (room: { from: string; to: string }) => {
    const from = roomName(room.from);
    const to = roomName(room.to);
    return from && to ? t("roomLine", { from, to }) : t("roomChanged");
  };
  const heading = proposal.kind === "SWAP" ? t("swap") : proposal.kind === "CHAIN" ? t("chain") : t("makeRoom");
  return (
    <li className={cn("space-y-2 rounded-md border p-3", shown && "border-primary ring-1 ring-primary")} data-swap-proposal={proposal.kind} aria-current={shown ? "true" : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`swap-${proposal.id}`} className="text-sm font-semibold">
          {heading}
          {/* What the heading is about, for the reader of a list of twelve of them. */}
          <span className="sr-only">
            {": "}
            {proposal.moves.map((move) => labelOf(move.lessonId)).join(", ")}
          </span>
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {/* The state is in the label ("Visas på brädet"): a toggle with aria-pressed keeps ONE label, and this one changes, so a reader would be told it twice and differently (g516 L-5). */}
          {onShow ? (
            <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" aria-describedby={`swap-${proposal.id}`} onClick={onShow}>
              {shown && !drawFailed ? t("shownOnBoard") : t("showOnBoard")}
            </Button>
          ) : null}
          <Button
            size="sm"
            className="min-h-11 sm:min-h-8"
            onClick={onApply}
            aria-describedby={proposal.removedCalendarLessons > 0 ? `swap-${proposal.id} swap-${proposal.id}-removes` : `swap-${proposal.id}`}
            disabled={applying}
            data-writes="SCHEMALAGGNING DRIFT"
          >
            {applying ? <Loader2 className="animate-spin" /> : null}
            {t("apply")}
          </Button>
        </div>
      </div>
      {shown && drawFailed ? (
        <p className="text-sm text-muted-foreground" data-swap-draw-failed>
          {t("drawFailed")}
        </p>
      ) : null}

      <ul className="space-y-1 text-sm">
        {proposal.moves.map((move) => {
          const lesson = lessonOf(move.lessonId);
          const level = proposal.levels?.[move.lessonId];
          return (
            <li key={move.lessonId} className="flex flex-wrap gap-x-2">
              <span className="font-medium">{labelOf(move.lessonId)}</span>
              <span className="text-muted-foreground">{t("moveLine", { from: slotLabel(move.from), to: slotLabel(move.to) })}</span>
              {move.room ? (
                <span className="text-muted-foreground" data-swap-room-change>
                  {roomLine(move.room)}
                </span>
              ) : null}
              {pickedIds.has(move.lessonId) ? (
                <span className="text-xs text-muted-foreground">({t("picked")})</span>
              ) : level !== undefined && level > 0 ? (
                <span className="text-xs text-muted-foreground">({t("level", { level })})</span>
              ) : null}
              {lesson?.isLocked ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Lock className="size-3" aria-hidden />
                  {t("locked")}
                </span>
              ) : null}
            </li>
          );
        })}
        {/* Gör plats for a brick or a lesson on the tray: what the moves make room for, and where it is laid. */}
        {proposal.lay ? (
          <li className="flex flex-wrap gap-x-2" data-swap-lay>
            <span className="font-medium">{`${proposal.lay.subjectName} ${proposal.lay.groupName}`}</span>
            <span className="text-muted-foreground">
              {proposal.lay.roomId && roomName(proposal.lay.roomId)
                ? t("layLineRoom", { to: slotLabel(proposal.lay.slot), room: roomName(proposal.lay.roomId) ?? "" })
                : proposal.lay.roomId
                  ? t("layLine", { to: slotLabel(proposal.lay.slot) })
                  : t("layLineNoRoom", { to: slotLabel(proposal.lay.slot) })}
            </span>
          </li>
        ) : null}
      </ul>

      {proposal.removedCalendarLessons > 0 ? (
        <Notice tone="warning" role={null} id={`swap-${proposal.id}-removes`}>
          <p>{t("removesCalendar", { count: proposal.removedCalendarLessons })}</p>
        </Notice>
      ) : null}

      {proposal.parallels.length > 0 ? (
        <p className="text-sm">
          <span className="font-medium">{t("follows")}: </span>
          {proposal.parallels.map((link) => t("followsBecause", { lesson: labelOf(link.lessonId), reason: t(`parallel.${link.kind}`) })).join("; ")}
        </p>
      ) : null}

      {proposal.external.length > 0 ? (
        <div className="text-sm">
          <p className="font-medium">{t("otherSchools")}</p>
          <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
            {proposal.external.map((touch, index) => (
              <li key={`${touch.lessonId}-${touch.resourceId}-${index}`}>{externalText(touch)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{t("hardTitle")}: </span>
        {proposal.hard.map((code) => t(`hard.${code}`)).join("; ")}
      </p>

      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" aria-label={t("softTitle")}>
        {SOFT_ORDER.map((code) => {
          const cost = proposal.soft.find((entry) => entry.code === code);
          if (!cost) return null;
          return (
            <div key={code} className="contents">
              <dt className="text-muted-foreground">{t(`soft.${code}`)}</dt>
              <dd className="text-right">{costText(cost)}</dd>
            </div>
          );
        })}
        <dt className="text-muted-foreground">{t("soft.MOVED_LESSONS")}</dt>
        <dd className="text-right tabular-nums">{t("lessons", { count: proposal.moves.length })}</dd>
      </dl>
    </li>
  );
}

export interface SwapDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The picked lesson; null while nothing is. */
  lessonId: string | null;
  /** What it is called, for the description. */
  lessonName: string | null;
  /** The page's own lists: the proposal names ids only, and the names are the page's. */
  teacherName: (id: string) => string | null;
  roomName: (id: string) => string | null;
  /** Called after an apply and after its undo: each rewrote lessons under the page. */
  onApplied: () => void;
  /**
   * The question before a change in Direkt that reaches families (lib/use-direct-reach-ask.tsx), asked around an apply and never around its
   * undo. Left out, an apply is run as it is and the gateway's own guard answers 409 DIRECT_REACH_UNANSWERED when it reached families unasked.
   */
  guard?: <T>(run: () => Promise<T>) => Promise<T>;
}

/**
 * Byten och flyttar: the swaps and chains of three a picked lesson can take
 * part in, each with the lessons that go along with it, the hard rules it was
 * judged by and what it costs in the soft ones.
 *
 * It decides nothing itself. The gateway judges every proposal by the write
 * path's own clash rule, as one move, and this only shows the verdict and the
 * costs and sends the moves it was given back to apply — whole, parallel
 * lessons included, so a proposal is never finished on the page's behalf.
 */
export function SwapDialog({
  open,
  onOpenChange,
  lessonId,
  lessonName,
  teacherName,
  roomName,
  onApplied,
  guard,
}: SwapDialogProps) {
  const t = useTranslations("swaps");
  const { suggest } = useSwaps();
  const [suggestion, setSuggestion] = useState<SwapSuggestion | null>(null);
  const [failed, setFailed] = useState(false);
  /*
   * Which ask an answer belongs to. Closing the dialog, or picking another
   * lesson, abandons the ask in flight; a late answer must not land in the
   * next lesson's list (as in the room optimisation dialog).
   */
  const ask = useRef(0);

  const search = useCallback(async () => {
    if (!lessonId) return;
    const mine = ++ask.current;
    setFailed(false);
    setSuggestion(null);
    try {
      const answer = await suggest.mutateAsync({ lessonId });
      if (mine === ask.current) setSuggestion(answer);
    } catch {
      if (mine === ask.current) setFailed(true);
    }
    // `suggest` is a fresh object each render; its mutation function is the same one.
  }, [lessonId]);

  useEffect(() => {
    if (open && lessonId) void search();
    if (!open) {
      ask.current += 1;
      setSuggestion(null);
      setFailed(false);
    }
  }, [open, lessonId, search]);

  const { run, applying } = useApplyProposal({ onApplied, guard, again: () => void search() });
  const doApply = (proposal: SwapProposal) => {
    if (!lessonId) return Promise.resolve();
    return run(proposal, { lessonId }, () => onOpenChange(false));
  };

  const pending = suggest.isPending;
  const pickedIds = new Set(lessonId ? [lessonId] : []);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {lessonName !== null ? <span className="block font-medium text-foreground">{lessonName}</span> : null}
            {t("body")}
          </DialogDescription>
        </DialogHeader>

        {pending ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" />
            {t("computing")}
          </p>
        ) : null}

        {failed ? (
          <Notice tone="warning">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>{t("failed")}</p>
              <Button size="sm" variant="outline" onClick={() => void search()}>
                {t("retry")}
              </Button>
            </div>
          </Notice>
        ) : null}

        {suggestion?.immovable ? (
          <Notice tone="warning">
            <p>{suggestion.immovable === "PARKED" ? t("parked") : suggestion.immovable === "PLACED" ? t("placed") : t("notPlaced")}</p>
          </Notice>
        ) : null}

        {suggestion && !suggestion.immovable ? (
          <>
            {suggestion.selectedLocked ? <p className="text-sm text-muted-foreground">{t("lockedPicked")}</p> : null}
            {suggestion.unit.links.length > 0 ? (
              <p className="text-sm text-muted-foreground">{t("withParallel", { count: suggestion.unit.lessonIds.length - 1 })}</p>
            ) : null}

            {suggestion.proposals.length === 0 ? (
              <p className="text-sm font-medium" role="status">{t("none")}</p>
            ) : (
              <>
                <p className="text-sm font-medium" role="status">{t("found", { count: suggestion.proposals.length })}</p>
                <ul className="space-y-3" aria-label={t("title")}>
                  {suggestion.proposals.map((proposal) => (
                    <ProposalCard
                      key={proposal.id}
                      proposal={proposal}
                      pickedIds={pickedIds}
                      teacherName={teacherName}
                      roomName={roomName}
                      applying={applying}
                      onApply={() => void doApply(proposal)}
                    />
                  ))}
                </ul>
              </>
            )}

            {suggestion.proposals.length > 0 ? <p className="text-xs text-muted-foreground">{t("notChecked")}</p> : null}
            {suggestion.stats.truncated ? <p className="text-xs text-muted-foreground">{t("truncated")}</p> : null}
          </>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("closeAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// E5a: Byt plats and Gör plats, the lists that sit beside the board
// ---------------------------------------------------------------------------

/**
 * What a list of proposals is asked: two marked lessons that trade starts (`pair`), what has to move for a lesson to stand at a time (`room`),
 * or, for a lesson let go on a taken time, the swap with the one lesson that stands there (`swap`).
 */
export type ProposalAsk =
  | { kind: "pair"; lessonId: string; otherLessonId: string; /** Where the two stand as the page holds them: it is in the key of the question, so that a lesson moved under an open dialog asks again (g516 L-6). */ standing?: string }
  | { kind: "room"; lessonId: string; target: { dayOfWeek: number; startMinutes: number } }
  | { kind: "swap"; lessonId: string; target: { dayOfWeek: number; startMinutes: number } }
  /**
   * What has to move for a brick (or a lesson on the tray) to be laid at a time, and the lay itself: applied, the moves and the lay are one
   * transaction. `roomId` is the room the brick would be laid in, which the search keeps if it can and changes if it must (null: none).
   */
  | { kind: "brick"; brick: TrayBrick; yearId: string; roomId: string | null; /** The schemaläggare chose *Utan sal* (E19): the brick is not given a room that is free. */ noRoom?: boolean; target: { dayOfWeek: number; startMinutes: number } };

/** What the loader found, in the form the list shows: proposals to choose from, and the words for when there are none. */
interface Found {
  proposals: SwapProposal[];
  /** The year the question was asked of (Gör plats): the one a hand-over of the lessons in the way is made in. */
  yearId?: string;
  /** How an apply of these is made: who was picked, and who else the person chose. */
  how: ApplyHow;
  /** The key under `swaps.room` that says why there is nothing. */
  none?: string;
  /** Gör plats: what stands at the time. */
  blockers?: NonNullable<SwapSuggestion["makeRoom"]>["blockers"];
  /** Byt plats: the judge's reasons, by lesson. */
  refusals?: SwapPair["refusals"];
  /** Byt plats: what the swap takes of the week that Generera would not be refused for, said with the proposal. */
  warnings?: SwapPair["warnings"];
  truncated?: boolean;
}

export interface SwapProposalsProps extends SwapNames {
  ask: ProposalAsk;
  /** Names a lesson by its id for a refusal, when the host knows how; the reason is told without it otherwise. */
  labelOf?: (lessonId: string) => string | null;
  /** After an apply and its undo (`moved`), and after a brick's part had changed and nothing moved (not `moved`): the host reads again. */
  onApplied: (moved: boolean) => void;
  guard?: <T>(run: () => Promise<T>) => Promise<T>;
  /** The apply went through: the host closes. */
  onDone: () => void;
  /** Whether the tray holds more bricks than the one a Gör plats lays (E20): the toast offers *Föreslå det som blev över* only then. Absent: it does. */
  othersLeft?: boolean;
  /** See Applying: only the brick's host has a lay to take back, and it outlives the toast. */
  askHandWork?: (work: HandWork) => Promise<boolean>;
}

/**
 * THE LIST OF PROPOSALS (E5a): asks the gateway, shows what it answers with each proposal's price before and after, draws the one in view on the
 * board (lib/swap-store.ts), and applies the one chosen. The host is a dialog that is not modal, so the board stays in view and in reach.
 *
 * It decides nothing: the gateway judges every proposal by the one judge of the hand edit as one move (src/swaps), and what is shown is what
 * it said, in its words. Nothing is applied by showing.
 */
export function SwapProposals({ ask, labelOf, teacherName, roomName, onApplied, guard, onDone, othersLeft, askHandWork }: SwapProposalsProps) {
  const t = useTranslations("swaps");
  const tFill = useTranslations("fillDialog");
  const tCommon = useTranslations("common");
  const tEngine = useTranslations("engineMessages");
  const { suggest, pair, refresh } = useSwaps();
  const [found, setFound] = useState<Found | null>(null);
  const [failed, setFailed] = useState(false);
  const [shownId, setShownId] = useState<string | null>(null);
  const asked = useRef(0);
  const askRef = useRef(ask);
  askRef.current = ask;
  const key = JSON.stringify(ask);

  const search = useCallback(async () => {
    const current = askRef.current;
    const mine = ++asked.current;
    setFailed(false);
    setFound(null);
    try {
      let answer: Found;
      if (current.kind === "brick") {
        // A lesson on the tray is asked about as the lesson it is (the gateway knows its extra classes and its pupils); a brick, by what its post says
        // of it and the room it would be laid in. Gör plats may give it another room when that one is held then (`otherRooms`).
        const { brick, yearId } = current;
        const room = await suggest.mutateAsync({
          ...(brick.lessonId !== null ? { lessonId: brick.lessonId } : { brick: { ...brickSubject(brick, yearId), ...(current.roomId ? { roomId: current.roomId } : {}) } }),
          makeRoom: { dayOfWeek: current.target.dayOfWeek, startTime: clockOf(current.target.startMinutes), otherRooms: true, ...(current.noRoom === true && current.roomId === null ? { keepRoomless: true } : {}) },
          limit: 8,
        });
        answer = roomFound(room, { lessonId: null, brick: { brick, yearId } });
      } else if (current.kind === "pair") {
        answer = pairFound(await pair.mutateAsync({ lessonId: current.lessonId, otherLessonId: current.otherLessonId }), {
          lessonId: current.lessonId,
          alsoPicked: [current.otherLessonId],
        });
      } else {
        const room = await suggest.mutateAsync({
          lessonId: current.lessonId,
          // Annan ledig sal: Gör plats may give a lesson that moves another room when its own is held, and this page sends the room of each move back.
          makeRoom: { dayOfWeek: current.target.dayOfWeek, startTime: clockOf(current.target.startMinutes), ...(current.kind === "room" ? { otherRooms: true } : {}) },
          limit: 8,
        });
        if (current.kind === "room" || room.immovable) {
          answer = roomFound(room, { lessonId: current.lessonId });
        } else {
          // A swap is with the one lesson that stands there; with none, or with several, there is no one to swap with.
          const blockers = room.makeRoom?.blockers ?? [];
          const only = blockers.length === 1 ? blockers[0]!.lessonIds[0]! : null;
          answer =
            only === null
              ? { proposals: [], how: { lessonId: current.lessonId }, none: blockers.length === 0 ? "dropNoOne" : "dropSeveral", blockers }
              : {
                  ...pairFound(await pair.mutateAsync({ lessonId: current.lessonId, otherLessonId: only }), { lessonId: current.lessonId, alsoPicked: [only] }),
                  blockers,
                };
        }
      }
      if (mine === asked.current) {
        setFound(answer);
        setShownId(answer.proposals[0]?.id ?? null);
      }
    } catch {
      if (mine === asked.current) setFailed(true);
    }
    // The mutations are fresh objects each render; their functions are the same ones.
  }, []);

  useEffect(() => {
    void search();
    return () => {
      asked.current += 1;
    };
  }, [key, search]);

  // The board draws the proposal in view, and nothing when there is none or when this list goes. The names of the rooms it draws are this page's.
  const shown = found?.proposals.find((proposal) => proposal.id === shownId) ?? null;
  // The names go with the proposal into the store, as one value: the layer reads them from what it draws. By a key and not by the function, so that a host
  // whose `roomName` is a new function at every render does not set the preview again at every render.
  const roomNames = shown ? namesOfRooms(shown, roomName) : undefined;
  const roomNamesKey = JSON.stringify(roomNames ?? null);
  const roomNamesRef = useRef(roomNames);
  roomNamesRef.current = roomNames;
  // What this list has put on the board and the board still shows: the value to take away when the list goes, and the one a late name may redraw.
  const onBoard = useRef<PreviewedProposal | null>(null);
  useEffect(() => {
    const previewed = shown ? { ...shown, ...(roomNamesRef.current ? { roomNames: roomNamesRef.current } : {}) } : null;
    onBoard.current = previewed;
    // A list with nothing to show writes nothing: what stands on the board is then another list's, and if it is this list's own the cleanup below has taken it away.
    if (previewed) swapPreview.set(previewed);
    // Only what this list put there: the brick form's list and the drop dialog's can stand at the same time, and the one that goes must not take away the
    // proposal the other still shows (g526 L-6).
    return () => {
      if (swapPreview.get() === onBoard.current) swapPreview.set(null);
      onBoard.current = null;
    };
  }, [shown]);
  // A name that comes after the proposal is in view draws it again (g526 L-7), but only while the proposal on the board is still this list's: a list whose
  // rooms come late must not take the board from the one that took it after it (g532 L-4).
  useEffect(() => {
    const mine = onBoard.current;
    if (!mine || swapPreview.get() !== mine || JSON.stringify(mine.roomNames ?? null) === roomNamesKey) return;
    const { roomNames: _before, ...proposal } = mine;
    const redrawn = { ...proposal, ...(roomNamesRef.current ? { roomNames: roomNamesRef.current } : {}) };
    onBoard.current = redrawn;
    swapPreview.set(redrawn);
  }, [roomNamesKey]);

  const { run, applying } = useApplyProposal({ onApplied, guard, again: () => void search(), othersLeft, askHandWork });

  // A locked lesson stands in the way and no automat moves it (LOCKED_IN_THE_WAY): what a lay and a move have locked is the hand's, and the person may hand it to the engine, as *Lås upp omgången*
  // does for a round (E20, DEPLOYMENT §35.21). Nothing is handed over until the person presses it, and the question is asked again once it is. The gateway keeps what it does not hand over (the tray,
  // a förläggning, an exemption, other classes) and says so.
  //
  // Only the lessons that are locked and that the hand-over gives to the engine are named and sent (the gateway says which, `releasableLessonIds`): a unit that stands there holds the lessons that stand
  // beside the locked one, a block's other parts say, and they are not the school's to lose by this button (g768 M1). A locked lesson that the hand-over leaves with the school (a förläggning's, one with an
  // exemption or another class) is counted and said, and the button is not offered for it (M2).
  const lockedThere = found?.none === "stuck.LOCKED_IN_THE_WAY" && found.yearId ? (found.blockers ?? []).filter((blocker) => blocker.isLocked) : [];
  // Gör plats moves every unit that stands there, and a unit with one locked lesson that the hand-over keeps stays locked when its other lessons are handed over: the question is answered the same
  // again. The button is for the time only when the hand-over frees every locked unit whole; else the lessons are said (below) and nothing is handed over for nothing (g768b).
  const freesAll = lockedThere.every((blocker) => (blocker.lockedLessonIds ?? []).length > 0 && (blocker.lockedLessonIds ?? []).every((id) => (blocker.releasableLessonIds ?? []).includes(id)));
  const inTheWay = freesAll ? [...new Set(lockedThere.flatMap((blocker) => blocker.releasableLessonIds ?? []))] : [];
  const keptThere = new Set(lockedThere.flatMap((blocker) => (blocker.lockedLessonIds ?? []).filter((id) => !(blocker.releasableLessonIds ?? []).includes(id)))).size;
  const [unlocking, setUnlocking] = useState(false);
  // What pressing it does is said under the button, and read with it (two lists can stand at once, so the id is this list's own).
  const unlockHintId = useId();
  const unlock = async () => {
    if (!found?.yearId || inTheWay.length === 0 || unlocking) return;
    setUnlocking(true);
    try {
      const handed = await releaseFill(found.yearId, inTheWay);
      toast.success(tFill("handedOver", { released: handed.released, already: handed.already, kept: handed.kept.length }));
      // The gateway kept every one of them (a förläggning, an exemption, the tray, other classes): nothing changed, so there is nothing to read again, and the question would be the same.
      if (handed.released === 0 && handed.already === 0) return;
      // Nothing moved, but the locks of lessons did: the host reads the board again and lets go of its earlier steps, as after a hand-over in the fill dialog.
      refresh();
      onApplied(true);
      await search();
    } catch (failure) {
      toast.error(failure instanceof ApiError && failure.code === "BOARD_FILL_STALE" ? t("room.unlockStale") : apiErrorText(failure, tCommon));
    } finally {
      setUnlocking(false);
    }
  };
  const askedLessonId = ask.kind === "brick" ? null : ask.lessonId;
  const how: ApplyHow = found?.how ?? { lessonId: askedLessonId };
  const pickedIds = new Set([...(askedLessonId !== null ? [askedLessonId] : []), ...(how.alsoPicked ?? [])]);
  const pending = suggest.isPending || pair.isPending;

  return (
    <div className="space-y-3" data-swap-proposals={ask.kind}>
      {pending ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" />
          {t("computing")}
        </p>
      ) : null}

      {failed ? (
        <Notice tone="warning">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p>{t("failed")}</p>
            <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={() => void search()}>
              {t("retry")}
            </Button>
          </div>
        </Notice>
      ) : null}

      {found?.blockers && found.blockers.length > 0 ? (
        <p className="text-sm" data-swap-blockers>
          <span className="font-medium">{t("room.standsThere")}: </span>
          {found.blockers.map((blocker) => `${blocker.subjectName} ${blocker.groupName}${blocker.isLocked ? ` (${t("locked").toLowerCase()})` : ""}`).join(", ")}
        </p>
      ) : null}

      {found && found.proposals.length === 0 && found.none ? (
        <Notice tone="warning" role="status">
          <p>{t(`room.${found.none}`)}</p>
        </Notice>
      ) : null}

      {inTheWay.length > 0 || keptThere > 0 ? (
        <div className="space-y-1" data-swap-unlock>
          {inTheWay.length > 0 ? (
            <>
              <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8" disabled={unlocking || pending} onClick={() => void unlock()} aria-describedby={unlockHintId} data-writes="SCHEMALAGGNING DRIFT">
                {unlocking ? t("room.unlocking") : t("room.unlockInTheWay", { count: inTheWay.length })}
              </Button>
              <p id={unlockHintId} className="text-xs text-muted-foreground">{t("room.unlockInTheWayHint", { count: inTheWay.length })}</p>
            </>
          ) : null}
          {keptThere > 0 ? <p className="text-xs text-muted-foreground" data-swap-unlock-kept>{t("room.unlockKeptNote", { count: keptThere })}</p> : null}
        </div>
      ) : null}

      {/* The live region is on the page before the question is answered, empty, so that what is put in it is read: "Bytet går inte" is said when it comes (g516 L-5). */}
      <div role="status" aria-live="polite" className="empty:!mt-0 empty:h-0">
        {found?.refusals && found.refusals.length > 0 ? (
          <div className="space-y-1 text-sm" data-swap-refusals>
            <p className="font-medium">{t("pair.refused")}</p>
            <ul className="list-disc space-y-1 pl-5">
              {found.refusals.map((refusal, index) => (
                <li key={`${refusal.lessonId}-${index}`}>
                  {labelOf?.(refusal.lessonId) ? <span className="font-medium">{labelOf(refusal.lessonId)}: </span> : null}
                  {refusal.text}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {found?.warnings && found.warnings.length > 0 ? (
          <Notice tone="warning" role={null}>
            {found.warnings.map((warning, index) => {
              const href = warning.code === "LESSON_ON_PLACEMENT" ? placementLinkOfRefusal(warning.params, String(warning.params.academicYearId)) : null;
              return (
                <p key={index}>
                  {warningText(tEngine, warning)}
                  {href ? <> <Link href={href} className="font-medium underline underline-offset-4">{t("showPlacement")}</Link></> : null}
                </p>
              );
            })}
          </Notice>
        ) : null}
      </div>

      {found && found.proposals.length > 0 ? (
        <>
          <p className="text-sm font-medium" role="status">{t("found", { count: found.proposals.length })}</p>
          <ul className="space-y-3" aria-label={t(ask.kind === "pair" ? "pair.title" : ask.kind === "swap" ? "pair.dropTitle" : "room.title")}>
            {found.proposals.map((proposal) => (
              <ProposalCard
                key={proposal.id}
                proposal={proposal}
                pickedIds={pickedIds}
                teacherName={teacherName}
                roomName={roomName}
                applying={applying}
                shown={proposal.id === shownId}
                onShow={() => {
                  setShownId(proposal.id);
                  // The proposal that is already in view says "shown on the board" whether or not the board shows it: another list took the board and went (g533).
                  if (shown && proposal.id === shown.id && swapPreview.get() !== onBoard.current) {
                    onBoard.current = { ...shown, ...(roomNamesRef.current ? { roomNames: roomNamesRef.current } : {}) };
                    swapPreview.set(onBoard.current);
                  }
                }}
                onApply={() => void run(proposal, how, onDone)}
              />
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t("notChecked")}</p>
          {found.truncated ? <p className="text-xs text-muted-foreground">{t("truncated")}</p> : null}
        </>
      ) : null}
    </div>
  );
}

/** The names of the rooms a proposal gives or lays a lesson in, by the page's own list: what the board's layer says beside where a lesson arrives. */
function namesOfRooms(proposal: SwapProposal, roomName: (id: string) => string | null): Record<string, string> | undefined {
  const ids = [...proposal.moves.flatMap((move) => (move.room ? [move.room.to] : [])), ...(proposal.lay?.roomId ? [proposal.lay.roomId] : [])];
  const named = ids.flatMap((id) => {
    const name = roomName(id);
    return name ? [[id, name] as const] : [];
  });
  return named.length > 0 ? Object.fromEntries(named) : undefined;
}

function roomFound(answer: SwapSuggestion, how: ApplyHow): Found {
  const blockers = answer.makeRoom?.blockers;
  const named = { ...(blockers ? { blockers } : {}), yearId: answer.academicYearId };
  if (answer.immovable) return { proposals: [], how, none: `immovable.${answer.immovable}`, ...named };
  if (answer.proposals.length === 0) return { proposals: [], how, none: answer.makeRoom?.stuck ? `stuck.${answer.makeRoom.stuck}` : "none", ...named };
  return { proposals: answer.proposals, how, truncated: answer.stats.truncated, ...named };
}

function pairFound(answer: SwapPair, how: ApplyHow): Found {
  if (answer.immovable) return { proposals: [], how, none: `pairImmovable.${answer.immovable}` };
  if (!answer.ok || !answer.proposal) return { proposals: [], how, refusals: answer.refusals };
  return { proposals: [answer.proposal], how, ...(answer.warnings ? { warnings: answer.warnings } : {}) };
}

/**
 * The dialog the two lists sit in: not modal, so that the board stays in reach and the proposal in view is drawn on it, and set at the bottom
 * of the window with its own scroll. A pointer on the board does not dismiss it (it is the point that the board can be used), and Esc does.
 */
export const sheetClassName = "top-auto bottom-2 max-h-[55dvh] translate-y-0 sm:max-w-2xl";

export interface SwapPairDialogProps extends Partial<SwapNames> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The two lessons that were marked, as the page holds them: the day and clock say which is which when a reason is told. */
  lessons: ReadonlyArray<{ id: string; dayOfWeek: number; startTime: string }>;
  onApplied: () => void;
  guard?: <T>(run: () => Promise<T>) => Promise<T>;
}

/** Byt plats: two marked lessons that each take the other's start (POST /api/v1/swaps/pair), with the swap's price or the reasons it cannot be. */
export function SwapPairDialog({ open, onOpenChange, lessons, teacherName, roomName, onApplied, guard }: SwapPairDialogProps) {
  const t = useTranslations("swaps");
  const tDays = useTranslations("days");
  const [first, second] = lessons;
  const labelOf = (id: string) => {
    const lesson = lessons.find((entry) => entry.id === id);
    return lesson ? `${tDays(String(lesson.dayOfWeek))} ${lesson.startTime.slice(0, 5)}` : null;
  };
  return (
    <Dialog open={open} modal={false} onOpenChange={onOpenChange}>
      <DialogContent className={sheetClassName} onInteractOutside={(event) => event.preventDefault()} onFocusOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t("pair.title")}</DialogTitle>
          <DialogDescription>{t("pair.body")}</DialogDescription>
        </DialogHeader>
        {open && first && second ? (
          <SwapProposals
            ask={{ kind: "pair", lessonId: first.id, otherLessonId: second.id, standing: `${first.dayOfWeek} ${first.startTime}|${second.dayOfWeek} ${second.startTime}` }}
            labelOf={labelOf}
            teacherName={teacherName ?? (() => null)}
            roomName={roomName ?? (() => null)}
            onApplied={onApplied}
            guard={guard}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
        <DialogFooter>
          <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => onOpenChange(false)}>
            {t("closeAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
