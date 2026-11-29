"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowLeftRight, CalendarClock, Lock, LockOpen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { restorableInput } from "@/lib/lesson-restore";
import { MASS_EDIT_MAX } from "@/lib/mass-edit";
import { useLazyModule } from "@/lib/use-lazy-module";
import type {
  CreateMasterLessonInput,
  useCreateMasterLesson,
  useDeleteMasterLesson,
  useUpdateMasterLesson,
} from "@/lib/queries";
import type { MasterLesson } from "@/lib/types";
import type { ScheduleHistory } from "@/lib/use-schedule-history";

/*
 * The timetable's bar for a selection (shift+click): lock, unlock and delete
 * the selected lessons, or let them go.
 *
 * Needed only once a lesson is selected, so it rides in the lesson dialogs'
 * chunk (components/schedule/lesson-dialogs.ts) rather than in the page's
 * first load. The page draws it, empty, as soon as its lessons are read, so
 * the code is in hand when the first lesson is selected. The page keeps the
 * selection; the bar acts on it with the page's own mutations and undo history.
 */

export interface SelectionBarProps {
  /** Whether anything is selected; the bar draws nothing until then. */
  shown: boolean;
  /** The selected lessons, a card's by its lessons, each once; `whole`: a card's whole block. */
  selectedLessons: (whole?: boolean) => MasterLesson[];
  updateLesson: ReturnType<typeof useUpdateMasterLesson>;
  deleteLesson: ReturnType<typeof useDeleteMasterLesson>;
  createLesson: ReturnType<typeof useCreateMasterLesson>;
  history: ScheduleHistory;
  showError: (error: unknown) => void;
  /**
   * The question before a change in Direkt that reaches families (lib/use-direct-reach-ask.tsx), asked around each delete: the first one asks
   * when the school has not answered, and the answer holds for the rest. Left out, a delete is run as it is and the gateway's own guard
   * answers 409 DIRECT_REACH_UNANSWERED when it reached families unasked.
   */
  guard?: <T>(run: () => Promise<T>) => Promise<T>;
  /** How a lesson is named in the list of what cannot go in Flytta: the page's own, "Matematik 7A". */
  lessonName?: (lesson: MasterLesson) => string;
  /** Lets the selection go. */
  onClear: () => void;
  /** Ta bort's icon, from the page's first load (see where the page draws this bar). */
  deleteIcon: ReactNode;
}

export function SelectionBar({
  shown,
  selectedLessons,
  updateLesson,
  deleteLesson,
  createLesson,
  history,
  showError,
  guard,
  lessonName,
  onClear,
  deleteIcon,
}: SelectionBarProps) {
  const t = useTranslations("timetable");
  // Byt plats: whether the dialog is open, and whether it has ever been (its code is fetched at the first press and not before).
  const [pairOpen, setPairOpen] = useState(false);
  const [pairUsed, setPairUsed] = useState(false);
  /*
   * Byt plats (E5a): its code (swap-dialog.tsx, shared with the lists of Gör plats) is fetched at the first press. By useLazyModule and not by a
   * module-level lazy(): a lazy() keeps a rejected fetch for good (a tab left open over a deploy), so the next press would throw the same error into
   * the page's boundary for as long as the tab lives, and the boundary answers by letting the selection go. Here a chunk that does not arrive is said,
   * the press is undone, and the next press fetches again.
   */
  const pairModule = useLazyModule(
    () => import("./swap-dialog"),
    (error) => {
      setPairOpen(false);
      setPairUsed(false);
      showError(error);
    },
    pairUsed,
  );
  // Flytta (E5b): the same, for the dialog of the shift. It is modal, so the selection does not change under it, and it is fetched at the first press.
  const [massOpen, setMassOpen] = useState(false);
  const [massUsed, setMassUsed] = useState(false);
  const massModule = useLazyModule(
    () => import("./mass-edit-dialog"),
    (error) => {
      setMassOpen(false);
      setMassUsed(false);
      showError(error);
    },
    massUsed,
  );
  // The dialog is not modal, so the selection can change under it. It is for two lessons, and when the selection leaves two (a lesson marked or
  // unmarked, Rensa, a year or a filter that drops it) it is closed for good: left open in the state, it opened again by itself, and asked the
  // gateway about two lessons nobody had asked about, the next time two were marked.
  const markedCount = shown ? selectedLessons().length : 0;
  useEffect(() => {
    if (markedCount !== 2) setPairOpen(false);
  }, [markedCount]);
  // Flytta is modal, but the selection can still change under it (a colleague deletes the marked lessons, a filter drops them): the dialog is then shut by the bar's own test of the count,
  // and has to be shut in the state too. Left open there it opened again by itself, the next time any lesson was marked, as the pair dialog did before the effect above (g553).
  useEffect(() => {
    if (markedCount === 0 || markedCount > MASS_EDIT_MAX) setMassOpen(false);
  }, [markedCount]);

  const bulkSetLock = async (isLocked: boolean) => {
    // A card's whole block: the generation refuses a block locked in part.
    const targets = selectedLessons(true).filter((lesson) => lesson.isLocked !== isLocked);
    if (targets.length === 0) return;
    try {
      // What each lesson held of the lock when it was selected (E9): a colleague's lock or unlock since is not written over.
      for (const lesson of targets) {
        await updateLesson.mutateAsync({ id: lesson.id, isLocked, propagate: false, expected: { isLocked: lesson.isLocked } });
      }
      // A step of many lessons is taken lesson by lesson, and a try that stops halfway (the network falls, a colleague has changed lesson 3) has done the
      // ones before it: the next try goes on from the first it has not done. From the first again, it would ask those for the lock they no longer hold, and
      // be refused at once for a change that was its own (409 LESSON_CHANGED), every time, with the older steps shut behind it (E9, granskaren g521).
      let takenBack = 0;
      let doneAgain = 0;
      history.push({
        label: "bulk-lock",
        meta: { what: "bulk-lock", locked: isLocked, count: targets.length },
        // A colleague's change of one of the lessons is a no that the next try meets again, as the judge's is for a single lesson: the step goes.
        refusedUndo: (error) => error instanceof ApiError && error.code === "LESSON_CHANGED",
        undo: async () => {
          for (; takenBack < targets.length; takenBack++) {
            const lesson = targets[takenBack]!;
            await updateLesson.mutateAsync({
              id: lesson.id,
              isLocked: !isLocked,
              propagate: false,
              expected: { isLocked },
              // Undantag med flit rests on the lock: taking the lock off ended it (the gateway), and putting the lock back puts it back with it.
              ...(!isLocked && lesson.exemptFrom && lesson.exemptFrom.length > 0 ? { exempt: lesson.exemptFrom } : {}),
            });
          }
          takenBack = 0;
        },
        redo: async () => {
          for (; doneAgain < targets.length; doneAgain++) {
            await updateLesson.mutateAsync({ id: targets[doneAgain]!.id, isLocked, propagate: false, expected: { isLocked: !isLocked } });
          }
          doneAgain = 0;
        },
      });
      toast.success(t("bulkDone", { count: targets.length }));
    } catch (error) {
      showError(error);
    }
  };

  const bulkDelete = async () => {
    const targets = selectedLessons();
    if (targets.length === 0) return;
    try {
      // The SAME fields undoableDelete in the page restores, and for the
      // reason its own comment gives: without them undo quietly turns an
      // odd-week lesson into a weekly one. This path carried nine of the
      // fourteen, so a bulk undo also dropped the extra classes and the
      // individually named pupils — silently, on the lessons most likely to
      // have them.
      const inputs: CreateMasterLessonInput[] = targets.map(restorableInput);
      const refs = targets.map((lesson) => ({ id: lesson.id }));
      // One request per lesson, each asked on its own: a request that the gateway rolls back for the question is run again once it is
      // answered, which a loop of them cannot be (the lessons it had deleted are gone). Undo and redo are never asked.
      for (const lesson of targets) {
        const remove = () => deleteLesson.mutateAsync(lesson.id);
        await (guard ? guard(remove) : remove());
      }
      // As bulkSetLock's: a try that stopped halfway has made (or removed) the ones before it, and the next goes on from there, so that no lesson is made twice.
      let recreated = 0;
      let removedAgain = 0;
      history.push({
        label: "bulk-delete",
        meta: { what: "bulk-delete", count: targets.length },
        // The judge's no to putting one of them back (a colleague has used its time) is the same the next time: the step goes, as a single lesson's does.
        refusedUndo: (error) => error instanceof ApiError && error.code === "MASTER_LESSON_REFUSED",
        undo: async () => {
          for (; recreated < inputs.length; recreated++) {
            const again = await createLesson.mutateAsync(inputs[recreated]);
            refs[recreated].id = again.id;
          }
          recreated = 0;
        },
        redo: async () => {
          for (; removedAgain < refs.length; removedAgain++) {
            await deleteLesson.mutateAsync(refs[removedAgain].id);
          }
          removedAgain = 0;
        },
      });
      onClear();
      toast.success(t("bulkDeleted", { count: targets.length }));
    } catch (error) {
      showError(error);
    }
  };

  if (!shown) return null;
  const marked = selectedLessons();
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-accent/40 px-3 py-2">
      <span className="text-sm font-medium">
        {t("bulkSelected", { count: marked.length })}
      </span>
      {/* Byt plats: exactly two lessons marked, each to take the other's start (E5a). The gateway judges it as one move, and says why when it does not go. */}
      <Button
        size="sm"
        variant="outline"
        disabled={marked.length !== 2}
        title={marked.length !== 2 ? t("bulkSwapNeedsTwo") : undefined}
        onClick={() => {
          setPairUsed(true);
          setPairOpen(true);
        }}
        data-writes="SCHEMALAGGNING DRIFT"
      >
        <ArrowLeftRight />
        {t("bulkSwap")}
      </Button>
      {/* Flytta (E5b): the same shift for every marked lesson, asked about first and written in one request that has an Ångra. At most MASS_EDIT_MAX at a time, as the gateway takes. */}
      <Button
        size="sm"
        variant="outline"
        disabled={marked.length > MASS_EDIT_MAX}
        title={marked.length > MASS_EDIT_MAX ? t("bulkShiftTooMany", { max: MASS_EDIT_MAX }) : undefined}
        onClick={() => {
          setMassUsed(true);
          setMassOpen(true);
        }}
        data-writes="SCHEMALAGGNING DRIFT"
      >
        <CalendarClock />
        {t("bulkShift")}
      </Button>
      <Button size="sm" variant="outline" onClick={() => void bulkSetLock(true)} data-writes="SCHEMALAGGNING DRIFT">
        <Lock />
        {t("bulkLock")}
      </Button>
      <Button size="sm" variant="outline" onClick={() => void bulkSetLock(false)} data-writes="SCHEMALAGGNING DRIFT">
        <LockOpen />
        {t("bulkUnlock")}
      </Button>
      <Button size="sm" variant="destructive" onClick={() => void bulkDelete()} data-writes="SCHEMALAGGNING DRIFT">
        {deleteIcon}
        {t("bulkDelete")}
      </Button>
      <Button size="sm" variant="ghost" onClick={onClear}>
        <X />
        {t("bulkClear")}
      </Button>
      {massModule ? (
        <massModule.MassEditDialog
          open={massOpen && marked.length > 0 && marked.length <= MASS_EDIT_MAX}
          onOpenChange={setMassOpen}
          lessons={marked}
          lessonName={lessonName ?? ((lesson) => lesson.id)}
          lastDay={Math.max(5, ...marked.map((lesson) => lesson.dayOfWeek))}
          // The lessons moved under the page, as after a swap: the undo steps of the page's own list would replay over it. The selection stays, since it is the same lessons.
          onApplied={() => history.clear()}
          guard={guard}
        />
      ) : null}
      {pairModule ? (
        <pairModule.SwapPairDialog
          open={pairOpen && marked.length === 2}
          onOpenChange={setPairOpen}
          lessons={marked.map((lesson) => ({ id: lesson.id, dayOfWeek: lesson.dayOfWeek, startTime: lesson.startTime }))}
          // A swap rewrote lessons under the page, as the dialog of Föreslå byten says of its own.
          onApplied={() => {
            history.clear();
            onClear();
          }}
          guard={guard}
        />
      ) : null}
    </div>
  );
}
