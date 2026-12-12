"use client";

import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";
import type { BlockKit } from "@/components/schedule/block-cards";
import { besideWhere } from "@/lib/beside-layout";
import { buildOverview, moveFocus, type OverviewKey, type OverviewNames, type OverviewPer, type OverviewRow } from "./overview-model";

/*
 * ÖVERSIKTEN (E8, PR 1): the whole school's week at once, a row for each class, teacher or room (overview-model.ts says what a row holds). Fetched when it is chosen or is
 * the default (the combined view cannot show a big school's lessons, widestLaneCount), and ALL of it is in this one module so that nothing it draws is carried by the page
 * or copied into another lazy piece (the source walk in overview.modules.test.ts holds the page to that).
 *
 * HOW 800 LESSONS ARE DRAWN WITHOUT DRAWING EACH AGAIN
 *   - The rows are made once from the lessons (buildOverview), and a row is drawn again only when what it says has changed (`sameRow`: its blocks' sentences, which of its
 *     blocks are ticked, and whether the focus is in it). A tick or a move of the focus draws one or two rows; a colleague's change to one lesson draws the rows that lesson
 *     stands in (a class's, a teacher's, the room's), and no other.
 *   - ONE handler for the whole grid reads the block it is on from the page (`data-lesson-id`): no block has a handler or a state of its own.
 *   - A block's place is a percentage, worked out once, and nothing is measured while drawing. Each row has `content-visibility: auto`, so the browser skips what is outside the
 *     window, and the rows are mounted a batch at a time, the first before the first paint of the rest.
 *
 * REACHING WHAT IS NOT YET MOUNTED. The keys work on the model, not on the page: a key that goes to a row that is not mounted mounts it (and the batch around it) and then
 * moves the focus there, so Down from the last row that was mounted does not stop. The grid says how many rows it has (`aria-rowcount`) and that it is still being drawn
 * (`aria-busy`), and every row is mounted within a second of the first paint, so find-in-page and a screen reader's list of rows meet them all (the rows are in the page's
 * tree, and the browser draws a row that find-in-page or the focus asks for).
 */

const BAR_HEIGHT = 22;
const ROW_PADDING = 6;
/** Rows mounted at once, the first time and with each step after it. */
export const FIRST_BATCH = 24;
export const NEXT_BATCH = 24;
const KEYS: Record<string, OverviewKey | undefined> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "home",
  End: "end",
  PageUp: "pageUp",
  PageDown: "pageDown",
};

/** Under 640 px: a list, one resource after another and the days in it, in place of the grid (a day segment of the grid is then under 80 px). */
const LIST = "(max-width: 639px)";
/** One function for every render: a new one would be unsubscribed and subscribed again by React at each of them (g648 F15). */
function subscribeToList(notify: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(LIST);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}
function useList(): boolean {
  return useSyncExternalStore(
    subscribeToList,
    () => typeof window.matchMedia === "function" && window.matchMedia(LIST).matches,
    () => false,
  );
}

export interface OverviewViewProps {
  lessons: readonly MasterLesson[];
  /** The board's own card for a lesson (use-timetable-view.ts): the subject, the colour, the lock, the clash and the marks, said as the board says them. */
  toGrid: (lesson: MasterLesson) => TimetableLesson;
  per: OverviewPer;
  names: OverviewNames;
  selectedIds: ReadonlySet<string>;
  /** A click or Enter on a block: the board's own (the editor). Absent where the board is read-only. */
  onOpen?: (id: string) => void;
  /** Space or a click with Ctrl, Cmd or Shift: the board's own selection. */
  onToggleSelect: (id: string) => void;
  /** B on a block: show the lesson beside the board (the page draws it; nothing is written). */
  onBeside?: (id: string) => void;
  /**
   * The board's blocks (block-cards.tsx). A parallel block is one block here as on the board: the overview draws each of its lessons in its own class's row, and a click, a Space or an
   * Enter on one of them acts on the block, as the same press on the board's card does (what is ticked is the card, and the card ticks every lesson of it that is drawn). Absent while they
   * have not been read: a lesson is then a lesson.
   */
  blocks?: Pick<BlockKit, "cardIdOf" | "lessonIdsOf">;
}

interface RowProps {
  row: OverviewRow;
  rowIndex: number;
  start: number;
  end: number;
  dayNames: readonly string[];
  /** The days that have a column. */
  days: readonly number[];
  countText: string;
  clashLabel: string;
  selectedLabel: string;
  /** The ids of this row's blocks that are ticked, joined: a row is drawn again when this changes and not when another row's tick does. */
  ticked: string;
  /** The index of the block that is in the tab order, when it is in this row. */
  active: number | null;
}

function sameRow(before: RowProps, after: RowProps): boolean {
  if (before.rowIndex !== after.rowIndex || before.start !== after.start || before.end !== after.end || before.ticked !== after.ticked || before.active !== after.active) return false;
  if (before.countText !== after.countText || before.dayNames !== after.dayNames || before.days !== after.days || before.clashLabel !== after.clashLabel || before.selectedLabel !== after.selectedLabel) return false;
  if (before.row === after.row) return true;
  if (before.row.key !== after.row.key || before.row.label !== after.row.label || before.row.bars.length !== after.row.bars.length || before.row.clash !== after.row.clash) return false;
  return before.row.bars.every((bar, index) => bar.sig === after.row.bars[index]!.sig);
}

const OverviewRowView = memo(function OverviewRowView({ row, rowIndex, start, end, dayNames, days, countText, clashLabel, selectedLabel, ticked, active }: RowProps) {
  const height = row.lanes * BAR_HEIGHT + ROW_PADDING;
  const span = end - start;
  const tickedIds = ticked === "" ? null : new Set(ticked.split("\u0001"));
  return (
    <div role="row" aria-rowindex={rowIndex + 2} className="flex border-b [content-visibility:auto]" style={{ containIntrinsicSize: `auto ${height}px` }}>
      <div role="rowheader" className="w-36 shrink-0 px-2 py-1 text-xs">
        <div className="truncate font-medium text-foreground">{row.label}</div>
        <div className="truncate text-muted-foreground">
          {countText}
          {row.clash ? <span className="font-medium text-destructive"> · {clashLabel}</span> : null}
        </div>
      </div>
      {days.map((day) => (
        <div key={day} role="gridcell" aria-label={dayNames[day - 1]} className="relative min-w-0 flex-1 border-l" style={{ height }}>
          {row.bars.map((bar, index) =>
            bar.day !== day ? null : (
              <button
                key={bar.id}
                type="button"
                data-lesson-id={bar.id}
                data-r={rowIndex}
                data-i={index}
                tabIndex={active === index ? 0 : -1}
                title={bar.label}
                aria-label={tickedIds?.has(bar.id) ? `${bar.label}, ${selectedLabel}` : bar.label}
                className={cn(
                  "absolute overflow-hidden rounded-sm border-l-4 px-0.5 text-left text-[10px] font-medium leading-[18px] text-foreground hover:brightness-95 focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                  bar.locked && "border-b-2 border-b-foreground/70",
                  bar.conflicted && "ring-2 ring-destructive",
                  tickedIds?.has(bar.id) && "outline outline-2 outline-offset-1 outline-foreground",
                )}
                style={{
                  left: `${((bar.start - start) / span) * 100}%`,
                  width: `${((bar.end - bar.start) / span) * 100}%`,
                  top: ROW_PADDING / 2 + bar.lane * BAR_HEIGHT,
                  height: BAR_HEIGHT - 2,
                  backgroundColor: `${bar.color}1a`,
                  borderLeftColor: bar.color,
                }}
              >
                <span aria-hidden="true" className="block truncate">
                  {bar.abbr}
                </span>
              </button>
            ),
          )}
        </div>
      ))}
    </div>
  );
}, sameRow);

/** The same rows as a list, for a phone: the resource, then its days, then the lessons of the day (the buttons are the blocks' words). */
const OverviewListSection = memo(function OverviewListSection({ row, dayNames, days, countText, clashLabel, selectedLabel, ticked }: Pick<RowProps, "row" | "dayNames" | "days" | "countText" | "clashLabel" | "selectedLabel" | "ticked">) {
  const tickedIds = ticked === "" ? null : new Set(ticked.split("\u0001"));
  return (
    <section aria-labelledby={`overview-list-${row.key}`} className="border-b py-2 [content-visibility:auto]" style={{ containIntrinsicSize: "auto 120px" }}>
      <h3 id={`overview-list-${row.key}`} className="text-sm font-semibold text-foreground">
        {row.label}
        <span className="ml-2 text-xs font-normal text-muted-foreground">{countText}</span>
        {row.clash ? <span className="ml-2 text-xs font-medium text-destructive">{clashLabel}</span> : null}
      </h3>
      {days.map((day) => {
        const bars = row.bars.filter((bar) => bar.day === day);
        return bars.length === 0 ? null : (
          <div key={day}>
            <h4 className="mt-1 text-xs font-medium text-muted-foreground">{dayNames[day - 1]}</h4>
            <ul className="space-y-1">
              {bars.map((bar) => (
                <li key={bar.id}>
                  <button
                    type="button"
                    data-lesson-id={bar.id}
                    aria-label={tickedIds?.has(bar.id) ? `${bar.label}, ${selectedLabel}` : bar.label}
                    className={cn(
                      "flex w-full items-baseline gap-2 rounded-sm border-l-4 px-2 py-1 text-left text-xs text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                      bar.locked && "border-b-2 border-b-foreground/70",
                      bar.conflicted && "ring-2 ring-destructive",
                      tickedIds?.has(bar.id) && "outline outline-2 outline-offset-1 outline-foreground",
                    )}
                    style={{ backgroundColor: `${bar.color}1a`, borderLeftColor: bar.color }}
                  >
                    <span className="tabular-nums text-muted-foreground">
                      {String(Math.floor(bar.start / 60)).padStart(2, "0")}:{String(bar.start % 60).padStart(2, "0")}
                    </span>
                    <span className="font-medium">{bar.title}</span>
                    <span className="min-w-0 truncate text-muted-foreground">{bar.detail}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
});

export function OverviewView({ lessons, toGrid, per, names, selectedIds: ticks, onOpen: openCard, onToggleSelect: toggleCard, onBeside, blocks }: OverviewViewProps) {
  const t = useTranslations("timetable");
  const tDays = useTranslations("days");
  const list = useList();
  const gridRef = useRef<HTMLDivElement>(null);

  const dayNames = useMemo(() => [1, 2, 3, 4, 5, 6, 7].map((day) => tDays(String(day))), [tDays]);
  const words = useMemo(
    () => ({ day: (day: number) => dayNames[day - 1] ?? "", locked: t("overviewLocked"), clash: t("overviewClash"), noTeacher: t("noTeacher"), noRoom: t("noRoom") }),
    [dayNames, t],
  );
  const model = useMemo(() => buildOverview({ lessons, toGrid, per, names, words }), [lessons, toGrid, per, names, words]);
  // A block is a block (see `blocks`): the press goes to the card of the lesson, and what the card holds ticked is every lesson of it. As on the board, only while two of its lessons are in view
  // (or its only one: block-cards.tsx, `grid`): a filter that leaves one of two shows that lesson as a lesson, and a press on it is a press on it alone, not on a lesson the reader cannot see.
  const inView = useMemo(() => new Set(lessons.map((lesson) => lesson.id)), [lessons]);
  const cardOf = (id: string): string | undefined => {
    const card = blocks?.cardIdOf(id);
    if (card === undefined) return undefined;
    const members = blocks!.lessonIdsOf(card) ?? [];
    return members.filter((member) => inView.has(member)).length >= Math.min(2, members.length) ? card : undefined;
  };
  const selectedIds = useMemo(() => (blocks ? new Set([...ticks].flatMap((id) => blocks.lessonIdsOf(id) ?? [id])) : ticks), [ticks, blocks]);
  const onOpen = openCard && ((id: string) => openCard(cardOf(id) ?? id));
  const onToggleSelect = (id: string) => toggleCard(cardOf(id) ?? id);
  const { rows, days } = model;

  // ----- the rows are mounted a batch at a time --------------------------------------------------------------------------------------------------------------------------
  const [mountedRows, setMountedRows] = useState(FIRST_BATCH);
  const mounted = Math.min(rows.length, mountedRows);
  useEffect(() => {
    if (mounted >= rows.length) return;
    // After the frame that drew the batch, so that the page is painted and answers between batches.
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => startTransition(() => setMountedRows(mounted + NEXT_BATCH)), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [mounted, rows.length]);

  // ----- the focus: one block in the tab order, and the keys work on the model ----------------------------------------------------------------------------------------------
  // The block in the tab order is kept by what it is (its row and its lesson) and not by the place it has: when the lessons are made again with a block more or less before it, the
  // tab stop is still on the block the reader was on, and when its row is another (the choice of class, teacher or room) it is on the first block.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const [active, setActive] = useState<{ key: string; id: string } | null>(null);
  const at = useMemo(() => {
    const row = active ? rows.findIndex((candidate) => candidate.key === active.key) : -1;
    const index = row < 0 ? -1 : rows[row]!.bars.findIndex((bar) => bar.id === active!.id);
    return index < 0 ? { row: 0, index: 0 } : { row, index };
  }, [rows, active]);
  const mark = useCallback((target: { row: number; index: number }) => {
    const row = rowsRef.current[target.row];
    const bar = row?.bars[target.index];
    setActive(row && bar ? { key: row.key, id: bar.id } : null);
  }, []);
  const pending = useRef<{ row: number; index: number } | null>(null);
  const focusAt = useCallback((target: { row: number; index: number }) => {
    mark(target);
    pending.current = target;
    // A row that is not there yet is mounted with the batch after it, and the focus follows once it is (below).
    setMountedRows((count) => Math.max(count, target.row + 1 + NEXT_BATCH));
  }, [mark]);
  useLayoutEffect(() => {
    const target = pending.current;
    if (!target) return;
    const element = gridRef.current?.querySelector<HTMLElement>(`[data-r="${target.row}"][data-i="${target.index}"]`);
    if (!element) {
      // A target that is not coming (its row is mounted and the block is not in it, or the data has no such row any more) is let go: left waiting, it would take the focus from the
      // reader when a block turned up at that place on some later draw.
      if (target.row >= rows.length || target.row < mounted) pending.current = null;
      return;
    }
    pending.current = null;
    element.focus();
  });

  // B on a block shows the lesson beside the board, or under it (below 1536 px, where the view takes the focus to its own heading). The overview has no status line, so what B did is said by a
  // live region of its own, in the words the board's status line has: a screen reader that pressed B on a block would otherwise be told nothing, with the focus still on the block.
  const [besideSaid, setBesideSaid] = useState("");
  const sayBeside = (bar: HTMLElement) => {
    const row = rows[Number(bar.dataset.r)];
    const shown = row?.bars[Number(bar.dataset.i)];
    setBesideSaid(t("overviewBeside", { lesson: [shown?.title, row?.label].filter(Boolean).join(" "), where: besideWhere() }));
  };
  const refs = useRef({ rows, at, focusAt, onOpen, onToggleSelect, onBeside, sayBeside });
  refs.current = { rows, at, focusAt, onOpen, onToggleSelect, onBeside, sayBeside };
  const barOf = (event: { target: EventTarget }): HTMLElement | null => (event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-lesson-id]") : null);
  const onClick = useCallback((event: React.MouseEvent) => {
    const bar = barOf(event);
    if (!bar) return;
    const id = bar.dataset.lessonId!;
    if (bar.dataset.r !== undefined) refs.current.focusAt({ row: Number(bar.dataset.r), index: Number(bar.dataset.i) });
    if (event.ctrlKey || event.metaKey || event.shiftKey) refs.current.onToggleSelect(id);
    else refs.current.onOpen?.(id);
  }, []);
  const onFocus = useCallback((event: React.FocusEvent) => {
    const bar = barOf(event);
    if (bar?.dataset.r !== undefined) mark({ row: Number(bar.dataset.r), index: Number(bar.dataset.i) });
  }, [mark]);
  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    const bar = barOf(event);
    if (!bar) return;
    if (event.key === " " && !event.ctrlKey && !event.metaKey) {
      // Space ticks, as the board's does; the button's own press is Enter's.
      event.preventDefault();
      refs.current.onToggleSelect(bar.dataset.lessonId!);
      return;
    }
    if ((event.key === "b" || event.key === "B") && !event.ctrlKey && !event.altKey && !event.metaKey && refs.current.onBeside) {
      event.preventDefault();
      refs.current.sayBeside(bar);
      refs.current.onBeside(bar.dataset.lessonId!);
      return;
    }
    if (bar.dataset.r === undefined) return;
    const key = event.ctrlKey && event.key === "Home" ? "top" : event.ctrlKey && event.key === "End" ? "bottom" : KEYS[event.key];
    if (!key || event.altKey || event.metaKey) return;
    const target = moveFocus(refs.current.rows, { row: Number(bar.dataset.r), index: Number(bar.dataset.i) }, key);
    // The page keys at the first or last row move nothing, and are then the browser's: swallowed, they would stop the page from scrolling (g648 F13). The arrows stay the grid's.
    if (target || (key !== "pageUp" && key !== "pageDown")) event.preventDefault();
    if (target) refs.current.focusAt(target);
  }, []);
  /** A Space that opened a button on key-up is not wanted: the key-down ticked. */
  const onKeyUp = useCallback((event: React.KeyboardEvent) => {
    if (event.key === " " && barOf(event)) event.preventDefault();
  }, []);

  // ----- what a row is told ----------------------------------------------------------------------------------------------------------------------------------------------
  const tickedOf = (row: OverviewRow): string => (selectedIds.size === 0 ? "" : row.bars.filter((bar) => selectedIds.has(bar.id)).map((bar) => bar.id).join("\u0001"));
  const clashLabel = t("overviewClash");
  const selectedLabel = t("overviewSelected");
  const perLabel = per === "group" ? t("viewByGroup") : per === "teacher" ? t("viewByTeacher") : t("viewByRoom");
  const hours = useMemo(() => {
    const ticks: number[] = [];
    for (let minute = model.start; minute < model.end; minute += 120) ticks.push(minute);
    return ticks;
  }, [model.start, model.end]);

  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t("overviewEmpty")}</p>;

  if (list) {
    return (
      <div aria-label={t("overviewLabel", { per: perLabel })} role="region" onClick={onClick} className="space-y-0">
        {rows.slice(0, mounted).map((row) => (
          <OverviewListSection key={row.key} row={row} dayNames={dayNames} days={days} countText={t("lessonCount", { count: row.bars.length })} clashLabel={clashLabel} selectedLabel={selectedLabel} ticked={tickedOf(row)} />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <p id="overview-keys" className="sr-only">
        {t("overviewKeys")}
      </p>
      <p role="status" aria-live="polite" aria-atomic="true" data-overview-status className="sr-only">
        {besideSaid}
      </p>
      <div className="overflow-x-auto">
        <div
          ref={gridRef}
          role="grid"
          aria-label={t("overviewLabel", { per: perLabel })}
          aria-describedby="overview-keys"
          aria-rowcount={rows.length + 1}
          aria-colcount={days.length + 1}
          aria-busy={mounted < rows.length}
          className="min-w-[640px] text-xs"
          onClick={onClick}
          onFocus={onFocus}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
        >
          <div role="row" aria-rowindex={1} className="flex border-b bg-background">
            <div role="columnheader" className="w-36 shrink-0 px-2 py-1 font-medium text-muted-foreground">
              {perLabel}
            </div>
            {days.map((day) => (
              <div key={day} role="columnheader" className="relative min-w-0 flex-1 border-l px-1 py-1 font-medium text-foreground">
                {dayNames[day - 1]}
                <span aria-hidden="true" className="pointer-events-none relative mt-0.5 block h-3 text-[9px] font-normal text-muted-foreground">
                  {hours.map((minute) => (
                    <span key={minute} className="absolute" style={{ left: `${((minute - model.start) / (model.end - model.start)) * 100}%` }}>
                      {String(Math.floor(minute / 60)).padStart(2, "0")}
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </div>
          {rows.slice(0, mounted).map((row, rowIndex) => (
            <OverviewRowView
              key={row.key}
              row={row}
              rowIndex={rowIndex}
              start={model.start}
              end={model.end}
              dayNames={dayNames}
              days={days}
              countText={t("lessonCount", { count: row.bars.length })}
              clashLabel={clashLabel}
              selectedLabel={selectedLabel}
              ticked={tickedOf(row)}
              active={at.row === rowIndex ? at.index : null}
            />
          ))}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t("overviewLegend")}</p>
    </div>
  );
}
