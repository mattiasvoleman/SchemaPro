"use client";

import { useMemo, type ComponentProps } from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { MasterLesson } from "@/lib/types";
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
  /** The lessons on the board (not the parked): the weeks are made of them, whatever the board's filters are. */
  lessons: readonly MasterLesson[];
  /** The grid's own cards for lessons, as the board draws them (a parallel block is one card). */
  drawn: (lessons: MasterLesson[]) => TimetableLesson[];
  names: BesideNames;
  /** The followed lesson as the page names it ("Matematik · 7A · A. Ek · A12"). */
  title: string;
  editable: boolean;
  /** The lessons ticked on the board: drawn with the outline in every week, with the followed one. */
  selectedIds: ReadonlySet<string>;
  /** What the board does with the same events. They are the page's, so that nothing is written by a path of this module's own. */
  grid: Pick<GridProps, "onLessonCommand" | "onLessonClick" | "onLessonChange" | "validateChange" | "onInvalidDrop" | "onDropOutside" | "onToggleSelect">;
  onClose: () => void;
}

export function BesideView({ lesson, lessons, drawn, names, title, editable, selectedIds, grid, onClose }: BesideViewProps) {
  const t = useTranslations("timetable");
  const boards = useMemo(() => besideBoards({ lesson, lessons, names }), [lesson, lessons, names]);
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
