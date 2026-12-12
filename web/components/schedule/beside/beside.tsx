"use client";

import { useEffect, useMemo, useRef, type ComponentProps } from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { besideIsBelow, readerMovedOn } from "@/lib/beside-layout";
import type { MasterLesson } from "@/lib/types";
import type { BlockKit } from "../block-cards";
import { TimetableGrid, type TimetableLesson } from "../timetable-grid";
import { besideBoards, type BesideNames } from "./beside-model";

/*
 * VYN BREDVID (E8): the weeks of everything the followed lesson concerns (its class, its teacher, its room), drawn beside the board, each as the board's own grid with the board's
 * own writes. A lesson moved in one of them is moved by the page's `onLessonChange`, the function the board calls, so it is the same write, is undone in the same history and says
 * the same things after it; and the page draws the result in all of them at once, since they are drawn from the same lessons.
 *
 * ONE lazy module, fetched the first time a lesson is shown beside the board. It carries the grid it draws with only as a reference (the page has the grid in its own chunk).
 */

type GridProps = ComponentProps<typeof TimetableGrid>;

export interface BesideViewProps {
  /** The lesson that is followed. */
  lesson: MasterLesson;
  /** Every lesson of the year: the weeks are made of the ones on the board (not the parked), whatever the board's filters are. */
  lessons: readonly MasterLesson[];
  /** The grid's own card for a lesson, and the board's blocks: a parallel block is one card, as on the board. */
  toGrid: (lesson: MasterLesson) => TimetableLesson;
  blocks: BlockKit | null;
  names: BesideNames;
  /** The followed lesson as the page names it ("Matematik · 7A · A. Ek · A12"). */
  title: string;
  editable: boolean;
  /** The lessons ticked on the board: drawn with the outline in every week (the followed lesson is not one of them). */
  selectedIds: ReadonlySet<string>;
  /** What the board does with the same events. They are the page's, so that nothing is written by a path of this module's own. */
  grid: Pick<GridProps, "onLessonCommand" | "onLessonClick" | "onLessonChange" | "validateChange" | "onInvalidDrop" | "onDropOutside" | "onToggleSelect">;
  /**
   * How many times the reader has asked for the view (B, the dialog's button) that it has not answered yet; 0 for a view that an address opened, and for one that is drawn again after it has answered (g652b G5: a view
   * that went and came back, with its lesson gone for a moment, is not asked for again). Each ask, where the view stands under the board and so out of sight, takes the page to the view's first week and the focus to its
   * heading (a lesson that is followed by being opened or ticked does not: it is not an ask), unless the reader is already in the view (g652b G3).
   */
  asked: number;
  /** The view has answered the asks it was given: it has taken the page and the focus, or has left them where the reader is. The page sets `asked` back to 0. */
  onAnswered?: () => void;
  /** The lesson that is opened in the editor: the view follows it. */
  editingId?: string;
  /** The view follows a lesson (the one that is opened, or the one that is ticked alone). */
  onFollow: (id: string) => void;
  onClose: () => void;
}

export function BesideView({ lesson, lessons, toGrid, blocks, names, title, editable, selectedIds, grid, asked, onAnswered, editingId, onFollow, onClose }: BesideViewProps) {
  const t = useTranslations("timetable");
  const placed = useMemo(() => lessons.filter((candidate) => !candidate.isParked), [lessons]);
  const boards = useMemo(() => besideBoards({ lesson, lessons: placed, names }), [lesson, placed, names]);
  // As the board draws its own: once for the lessons it was given, and not again for a render of the page that changed nothing of them (each week by the array that is its own).
  const cards = useMemo(() => new Map(boards.map((board) => [board.lessons, blocks ? blocks.grid(board.lessons, toGrid) : board.lessons.map(toGrid)])), [boards, blocks, toGrid]);
  const drawn = (these: MasterLesson[]) => cards.get(these)!;
  // It follows the lesson that is opened and the one that is ticked alone (a block's card is not a lesson, and does not move it), from the next change on: what is ticked or opened when it
  // is first shown is not what it was asked to show.
  const known = useMemo(() => new Set(lessons.map((candidate) => candidate.id)), [lessons]);
  const was = useRef({ editingId, selectedIds });
  useEffect(() => {
    const [only] = selectedIds;
    if (editingId !== was.current.editingId && editingId !== undefined && known.has(editingId)) onFollow(editingId);
    else if (selectedIds !== was.current.selectedIds && selectedIds.size === 1 && only !== undefined && known.has(only)) onFollow(only);
    was.current = { editingId, selectedIds };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId, selectedIds]);
  // What is ticked on the board and nothing else: the followed lesson is in every week, and a card drawn and read as selected is one that the bar counts.
  const marked = selectedIds;
  // Under the board (below 1536 px) the view is out of sight and nothing said that it was there: the page is scrolled to its first week and the focus goes to its heading. A dialog that was
  // closed to show it (Justera lektion's button) gives the focus back to what opened it once it has gone, so the view waits for that, and takes the focus after.
  const asideRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const answered = useRef(onAnswered);
  answered.current = onAnswered;
  useEffect(() => {
    // A view that is opened from an address (nobody has asked for it: asked is 0) is not scrolled to, nor given the focus: the page is as the link says, from the top. Nor is one that answered and was drawn again.
    if (asked === 0) return undefined;
    // From 1536 px the view stands beside the board, in sight: there is nothing to take the reader to.
    if (!besideIsBelow()) {
      answered.current?.();
      return undefined;
    }
    const take = () => {
      answered.current?.();
      // The module came after the reader had gone on (a key, a press, the wheel): they are not taken from it.
      if (readerMovedOn()) return;
      // B on a card in the view itself: the reader is where they were asking from, in the weeks, and the page does not jump to the top of the view with the focus off the card they were on (the status line says what is shown).
      if (asideRef.current?.contains(document.activeElement)) return;
      asideRef.current?.scrollIntoView?.({ block: "start" });
      headingRef.current?.focus({ preventScroll: true });
    };
    // Asked for with no dialog open (B): at once, so that the next key the reader presses is pressed in the view that was asked for, and not in the moment before the focus has moved.
    if (!document.querySelector('[role="dialog"]')) {
      take();
      return undefined;
    }
    let frame = 0;
    let timer = 0;
    let tries = 0;
    const go = () => {
      if (document.querySelector('[role="dialog"]') && tries++ < 60) {
        frame = requestAnimationFrame(go);
        return;
      }
      timer = window.setTimeout(take, 0);
    };
    frame = requestAnimationFrame(go);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [asked]);
  const kindWord = { group: "besideGroup", teacher: "besideTeacher", room: "besideRoom" } as const;
  // "Klass 7A", "Lärare A. Ek", "Sal A12": the kind of the week before its name, unless the name says it already ("Sal 101" is not "Sal Sal 101").
  const named = (kind: keyof typeof kindWord, name: string) => {
    const word = t(kindWord[kind], { name: "" }).trim().toLocaleLowerCase();
    // The word and then a space or the end of the name: "Sal" is in "Sal 101" and not in "Salong 3" (g653 F14).
    const lower = name.toLocaleLowerCase();
    // A digit straight after it says it too: "Sal101" is a room called Sal and a number, as "Sal 101" is (g653 F14, g471 L-2).
    const says = lower === word || lower.startsWith(`${word} `) || (lower.startsWith(word) && /\d/.test(lower.charAt(word.length)));
    return says ? name : t(kindWord[kind], { name });
  };
  // Stäng takes its own button away, and focus with it (to <body>, where Tab starts from the top of the page): focus is handed on first, to the lesson's own card on the board (the first
  // one in the page, the board stands before this view) or else to the board's card that is in the tab order.
  const close = () => {
    (document.querySelector<HTMLElement>(`[data-lesson-id="${CSS.escape(lesson.id)}"]`) ?? document.querySelector<HTMLElement>('[data-lesson-id][tabindex="0"]'))?.focus();
    onClose();
  };

  return (
    <aside ref={asideRef} aria-label={t("besideLabel")} className="scroll-mt-20 space-y-4">
      <div className="flex items-start justify-between gap-2">
        <h2 ref={headingRef} tabIndex={-1} className="rounded-sm text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
          {t(lesson.isParked ? "besideTitleParked" : "besideTitle", { lesson: title })}
        </h2>
        <Button type="button" variant="ghost" size="sm" onClick={close} aria-label={t("besideClose")}>
          <X aria-hidden="true" className="h-4 w-4" />
          {t("besideClose")}
        </Button>
      </div>
      {boards.map((board) => (
        <section key={board.key} aria-labelledby={`beside-${board.key}`} className="space-y-2">
          <h3 id={`beside-${board.key}`} className="text-sm font-semibold">
            {named(board.kind, board.label)}
            <span className="ml-2 font-normal text-muted-foreground">{t("lessonCount", { count: board.lessons.length })}</span>
          </h3>
          <TimetableGrid lessons={drawn(board.lessons)} editable={editable} board companion={lesson.dayOfWeek} selectedIds={marked} {...grid} />
        </section>
      ))}
    </aside>
  );
}
