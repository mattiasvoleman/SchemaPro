"use client";

import { useContext, useEffect, useState, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowLeftRight, CalendarClock, DoorOpen, ListChecks, Lock, LockOpen, ParkingSquare, UserRound, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { api, ApiError } from "@/lib/api";
import { lockUnits, MASS_DELETE_CAP, MASS_EDIT_CAPS, MASS_EDIT_MAX_LOCK_UNITS, wholeBlock, type MassCappedKind, type MassKind } from "@/lib/mass-edit";
import { useLazyModule } from "@/lib/use-lazy-module";
import type { MasterLesson, StaffingWarning } from "@/lib/types";
import { warningText } from "@/lib/staffing-warnings";
import type { ScheduleHistory } from "@/lib/use-schedule-history";

/*
 * The timetable's bar for a selection (shift+click): move, change the room or
 * the teacher of, park, lock, unlock and delete the selected lessons, or let
 * them go.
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
  /** What the bar writes with: a write, and the clearing a swap or a shift asks for. Not `push`: a step handed in after its write has been answered is one that Ctrl+Z does not know of meanwhile. */
  history: Pick<ScheduleHistory, "write" | "clear">;
  showError: (error: unknown) => void;
  /**
   * The question before a change in Direkt that reaches families (lib/use-direct-reach-ask.tsx), asked around Ta bort. Left out, the removal is run as it is and the
   * gateway's own guard answers 409 DIRECT_REACH_UNANSWERED when it reached families unasked.
   */
  guard?: <T>(run: () => Promise<T>) => Promise<T>;
  /** How a lesson is named in the lists of the dialog: the page's own, "Matematik 7A". */
  lessonName?: (lesson: MasterLesson) => string;
  /** The last day of the school's week (5, or 7 when the school has lessons at the weekend): how far Flytta may carry a lesson. The school's own, and not the last day of the marked lessons. */
  lastDay?: number;
  /** Lets the selection go. */
  onClear: () => void;
  /** Marks the view's other lessons of the marked lessons' subjects (E5b). Left out, there is no button for it. */
  onSameSubject?: () => void;
  /** Ta bort's icon, from the page's first load (see where the page draws this bar). */
  deleteIcon: ReactNode;
}

const noop = () => undefined;

export function SelectionBar({
  shown,
  selectedLessons,
  history,
  showError,
  guard,
  lessonName,
  lastDay = 5,
  onClear,
  onSameSubject,
  deleteIcon,
}: SelectionBarProps) {
  const t = useTranslations("timetable");
  const tEngine = useTranslations("engineMessages");
  const locale = useLocale();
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
  // Flytta, Byt sal, Byt lärare, Parkera, Lås and Lås upp (E5b): one dialog for all of them, which kind it is open for being the last pressed. It is modal, so the selection does
  // not change under it, and it is fetched at the first press.
  const [massOpen, setMassOpen] = useState(false);
  const [massUsed, setMassUsed] = useState(false);
  const [massKind, setMassKind] = useState<MassKind>("shift");
  const openMass = (kind: MassKind) => {
    setMassKind(kind);
    setMassUsed(true);
    setMassOpen(true);
  };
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
  const marked = shown ? selectedLessons() : [];
  // Lås and Lås upp go to a card's whole block, which can be more lessons than are marked.
  const whole = shown ? selectedLessons(true) : [];
  const markedCount = marked.length;
  useEffect(() => {
    if (markedCount !== 2) setPairOpen(false);
  }, [markedCount]);
  // What each kind may be asked of: the kinds that are judged hold at most what a request of the kind takes (MASS_EDIT_CAPS: a lesson costs what its published lessons cost), and Lås and Lås upp the units of the lock-only request (a lesson with an exemption
  // counts two; the card's whole block is counted, as it is what is sent). The dialog is modal, but the selection can still change under it (a colleague deletes the marked lessons, a filter drops them):
  // the dialog is then shut by the bar's own test, and has to be shut in the state too. Left open there it opened again by itself, the next time any lesson was marked, as the pair dialog did (g553).
  const lockedUnits = { lock: lockUnits(whole, true), unlock: lockUnits(whole, false) };
  const fits = (kind: MassKind): boolean => (wholeBlock(kind) ? whole.length > 0 && lockedUnits[kind as "lock" | "unlock"] <= MASS_EDIT_MAX_LOCK_UNITS : marked.length > 0 && marked.length <= MASS_EDIT_CAPS[kind as MassCappedKind]);
  const massFits = fits(massKind);
  useEffect(() => {
    if (!massFits) setMassOpen(false);
  }, [massFits]);

  // Ta bort (g683 F2): asked first, then done as one request in one transaction after a version, and undone by one request that makes the lessons again.
  const [doomed, setDoomed] = useState<MasterLesson[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const queryClient = useContext(QueryClientContext);
  const refresh = () => {
    for (const key of ["masterLessons", "calendarLessons", "teacherLessons", "boardTray"]) void queryClient?.invalidateQueries({ queryKey: [key] });
  };
  const bulkDelete = async (targets: MasterLesson[]) => {
    setDeleting(true);
    try {
      const lessonIds = targets.map((lesson) => lesson.id);
      // The version the removal saved first, which the Ångra puts the lessons back from, and whether published lessons left the calendar with them (Direkt).
      let removed = { versionId: "", removedCalendarLessons: 0 };
      const remove = async () => {
        removed = await api.post<typeof removed>("/api/v1/master-lessons/bulk/delete", { lessonIds });
      };
      // The whole of it is one write, with the question it is asked in it: an undo pressed under way takes back all of it, once all of it is done.
      await history.write(async (push) => {
        await (guard ? guard(remove) : remove());
        refresh();
        push({
          label: "bulk-delete",
          meta: { what: "bulk-delete", count: targets.length },
          // A no to putting them back (a colleague has used a time, or changed them) is the same the next time: the step goes, as a single lesson's does. Its sentence names the version that has them.
          refusedUndo: (error) => error instanceof ApiError && /^RESTORE_/.test(error.code ?? ""),
          undo: async () => {
            const back = await api.post<{ warnings?: StaffingWarning[] }>("/api/v1/master-lessons/bulk/restore", { versionId: removed.versionId, lessonIds });
            refresh();
            // No judge puts a removed lesson back, so the gateway says which classes the put-back leaves without their lunch break (L1b).
            if (back.warnings?.length) toast.warning(back.warnings.map((warning) => warningText(tEngine, warning)).join(" "), { duration: 12_000 });
            // Back in the grundschema, but not in the calendar: said when published lessons left it with them.
            if (removed.removedCalendarLessons > 0) toast.info(t("bulkRestoredNotPublished", { count: removed.removedCalendarLessons }));
          },
          redo: async () => {
            await remove();
            refresh();
          },
        });
      });
      onClear();
      toast.success(t("bulkDeleted", { count: targets.length }));
    } catch (error) {
      showError(error);
    } finally {
      setDeleting(false);
      setDoomed(null);
    }
  };

  if (!shown) return null;
  // The kinds that are off for the marked lessons, and what each says: grouped by the number they take, so that one sentence says it for the kinds that take the same.
  const caps: Record<MassCappedKind | "delete", number> = { ...MASS_EDIT_CAPS, delete: MASS_DELETE_CAP };
  const capped = Object.keys(caps) as Array<keyof typeof caps>;
  const tooManyFor = (kind: keyof typeof caps) => marked.length > caps[kind];
  const hintOf = (kind: keyof typeof caps) => (tooManyFor(kind) ? `bulk-too-many-${caps[kind]}` : undefined);
  const labels: Record<keyof typeof caps, string> = { shift: t("bulkShift"), room: t("bulkRoom"), teacher: t("bulkTeacher"), park: t("bulkPark"), delete: t("bulkDelete") };
  const capGroups = [...new Set(capped.filter(tooManyFor).map((kind) => caps[kind]))].map((cap) => ({ cap, kinds: capped.filter((kind) => caps[kind] === cap && tooManyFor(kind)) }));
  const lockTooMany = (locked: boolean) => lockedUnits[locked ? "lock" : "unlock"] > MASS_EDIT_MAX_LOCK_UNITS;
  const dialogLessons = wholeBlock(massKind) ? whole : marked;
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
        aria-describedby={marked.length !== 2 ? "bulk-swap-needs-two" : undefined}
        onClick={() => {
          setPairUsed(true);
          setPairOpen(true);
        }}
        data-writes="SCHEMALAGGNING DRIFT"
      >
        <ArrowLeftRight />
        {t("bulkSwap")}
      </Button>
      {/* The reason the button is off, for a keyboard and a screen reader, which a `title` does not reach (g516 L-4). */}
      {marked.length !== 2 ? (
        <span id="bulk-swap-needs-two" className="sr-only">
          {t("bulkSwapNeedsTwo")}
        </span>
      ) : null}
      {/*
        E5b: the same change for every marked lesson, asked about first (the shift, the room, the teacher, the tray) and written in one request that has an Ångra. At most MASS_EDIT_MAX lessons at a time for what is
        judged, as the gateway takes, and for the lock alone as many as fit in the gateway's units. A button that is off says why in text that stays on the bar and that the button points to (aria-describedby): a
        `title` is a pointer's and does not reach a keyboard or a screen reader (g553 L-8).
      */}
      <Button size="sm" variant="outline" disabled={tooManyFor("shift")} aria-describedby={hintOf("shift")} onClick={() => openMass("shift")} data-writes="SCHEMALAGGNING DRIFT">
        <CalendarClock />
        {t("bulkShift")}
      </Button>
      <Button size="sm" variant="outline" disabled={tooManyFor("room")} aria-describedby={hintOf("room")} onClick={() => openMass("room")} data-writes="SCHEMALAGGNING DRIFT">
        <DoorOpen />
        {t("bulkRoom")}
      </Button>
      <Button size="sm" variant="outline" disabled={tooManyFor("teacher")} aria-describedby={hintOf("teacher")} onClick={() => openMass("teacher")} data-writes="SCHEMALAGGNING DRIFT">
        <UserRound />
        {t("bulkTeacher")}
      </Button>
      <Button size="sm" variant="outline" disabled={tooManyFor("park")} aria-describedby={hintOf("park")} onClick={() => openMass("park")} data-writes="SCHEMALAGGNING DRIFT">
        <ParkingSquare />
        {t("bulkPark")}
      </Button>
      <Button size="sm" variant="outline" disabled={lockTooMany(true)} aria-describedby={lockTooMany(true) ? "bulk-lock-too-many" : undefined} onClick={() => openMass("lock")} data-writes="SCHEMALAGGNING DRIFT">
        <Lock />
        {t("bulkLock")}
      </Button>
      <Button size="sm" variant="outline" disabled={lockTooMany(false)} aria-describedby={lockTooMany(false) ? "bulk-lock-too-many" : undefined} onClick={() => openMass("unlock")} data-writes="SCHEMALAGGNING DRIFT">
        <LockOpen />
        {t("bulkUnlock")}
      </Button>
      <Button size="sm" variant="destructive" disabled={tooManyFor("delete")} aria-describedby={hintOf("delete")} onClick={() => setDoomed(selectedLessons())} data-writes="SCHEMALAGGNING DRIFT">
        {deleteIcon}
        {t("bulkDelete")}
      </Button>
      {onSameSubject ? (
        <Button size="sm" variant="ghost" onClick={onSameSubject} data-writes="SCHEMALAGGNING DRIFT">
          <ListChecks />
          {t("bulkSameSubject")}
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" onClick={onClear}>
        <X />
        {t("bulkClear")}
      </Button>
      <ConfirmDialog
        open={doomed !== null}
        onOpenChange={(open) => {
          if (!open) setDoomed(null);
        }}
        title={t("bulkDeleteTitle", { count: doomed?.length ?? 0 })}
        description={t("bulkDeleteHint")}
        confirmLabel={t("bulkDelete")}
        loading={deleting}
        onConfirm={() => {
          if (doomed) void bulkDelete(doomed);
        }}
      />
      {capGroups.map(({ cap, kinds }) => (
        <p key={cap} id={`bulk-too-many-${cap}`} role="status" className="basis-full text-xs text-muted-foreground">
          {t("bulkTooMany", { max: cap, count: kinds.length, kinds: new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(kinds.map((kind) => labels[kind])) })}
        </p>
      ))}
      {lockTooMany(true) && lockTooMany(false) ? (
        <p id="bulk-lock-too-many" role="status" className="basis-full text-xs text-muted-foreground">
          {t("bulkLockTooMany", { max: MASS_EDIT_MAX_LOCK_UNITS, units: Math.max(lockedUnits.lock, lockedUnits.unlock), lessons: whole.length })}
        </p>
      ) : lockTooMany(true) || lockTooMany(false) ? (
        <p id="bulk-lock-too-many" role="status" className="basis-full text-xs text-muted-foreground">
          {t("bulkLockTooMany", { max: MASS_EDIT_MAX_LOCK_UNITS, units: lockTooMany(true) ? lockedUnits.lock : lockedUnits.unlock, lessons: whole.length })}
        </p>
      ) : null}
      {massModule ? (
        <massModule.MassEditDialog
          open={massOpen && massFits}
          onOpenChange={setMassOpen}
          kind={massKind}
          lessons={dialogLessons}
          markedCount={marked.length}
          lessonName={lessonName ?? ((lesson) => lesson.id)}
          lastDay={lastDay}
          // A shift moved the lessons under the page, as a swap does: the undo steps of the page's own list would replay over it. The other kinds change a room, a teacher, the tray or
          // the lock, which the list's steps wait for field by field (`expected`): one that meets such a change is refused and goes, and the reader's earlier steps stay. The selection
          // stays in all of them, since it is the same lessons.
          onApplied={massKind === "shift" ? () => history.clear() : noop}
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
