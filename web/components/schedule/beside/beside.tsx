"use client";

import { useEffect, useMemo, useRef, type ComponentProps } from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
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
  /** The lessons ticked on the board: drawn with the outline in every week, with the followed one. */
  selectedIds: ReadonlySet<string>;
  /** What the board does with the same events. They are the page's, so that nothing is written by a path of this module's own. */
  grid: Pick<GridProps, "onLessonCommand" | "onLessonClick" | "onLessonChange" | "validateChange" | "onInvalidDrop" | "onDropOutside" | "onToggleSelect">;
  /** The lesson that is opened in the editor: the view follows it. */
  editingId?: string;
  /** The view follows a lesson (the one that is opened, or the one that is ticked alone). */
  onFollow: (id: string) => void;
  onClose: () => void;
}

export function BesideView({ lesson, lessons, toGrid, blocks, names, title, editable, selectedIds, grid, editingId, onFollow, onClose }: BesideViewProps) {
  const t = useTranslations("timetable");
  const placed = useMemo(() => lessons.filter((candidate) => !candidate.isParked), [lessons]);
  const boards = useMemo(() => besideBoards({ lesson, lessons: placed, names }), [lesson, placed, names]);
  const drawn = (these: MasterLesson[]) => (blocks ? blocks.grid(these, toGrid) : these.map(toGrid));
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
  const marked = useMemo(() => new Set([...selectedIds, lesson.id]), [selectedIds, lesson.id]);
  const kindWord = { group: "besideGroup", teacher: "besideTeacher", room: "besideRoom" } as const;

  return (
    <aside aria-label={t("besideLabel")} className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-base font-semibold">{t("besideTitle", { lesson: title })}</h2>
        <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label={t("besideClose")}>
          <X aria-hidden="true" className="h-4 w-4" />
          {t("besideClose")}
        </Button>
      </div>
      {boards.map((board) => (
        <section key={board.key} aria-labelledby={`beside-${board.key}`} className="space-y-2">
          <h3 id={`beside-${board.key}`} className="text-sm font-semibold">
            {t(kindWord[board.kind], { name: board.label })}
            <span className="ml-2 font-normal text-muted-foreground">{t("lessonCount", { count: board.lessons.length })}</span>
          </h3>
          <TimetableGrid lessons={drawn(board.lessons)} editable={editable} board companion selectedIds={marked} {...grid} />
        </section>
      ))}
    </aside>
  );
}
