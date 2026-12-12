"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { recurrenceBadge } from "@/components/schedule/recurrence-badge";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { teacherIdsOf, toPlacement } from "@/lib/conflicts";
import type { MasterLesson } from "@/lib/types";

/*
 * LEKTIONSLISTAN (E5b, resten): the view's lessons as a table, one row each, to find and mark many at once, and for a reader who does not use the board. It is the page's
 * fourth view; what the page is filtered to (classes, teachers, rooms) it is filtered to, and its own filters narrow that by day, subject, weeks and state. What is marked
 * here is the page's own selection, so the bar acts on it as on a selection on the board.
 *
 * A table, so that a screen reader moves in it with its table commands. One row's boxes are in the tab order and the arrows go the rest of the way, as on the board:
 * a week of 800 lessons is not 1 600 tab stops. Shift with an arrow marks as it goes, and Ctrl+A in the table marks every row the filters show.
 */

type Weeks = "" | "every" | "odd" | "even" | "period";
type State = "" | "locked" | "free" | "noRoom" | "clash";

export interface LessonListProps {
  /** The view's lessons: what the page's filters leave, none set aside. */
  lessons: readonly MasterLesson[];
  groupLabel: (lesson: MasterLesson) => string;
  subjects: ReadonlyMap<string, { name: string }>;
  names: { teacher: (id: string) => string | undefined; room: (id: string) => string | undefined };
  /** The lessons in a clash, those that stand against a rule on purpose, and whether a lesson is one of a parallel block's card. */
  conflicts: { has: (id: string) => boolean };
  exempt: { has: (id: string) => boolean };
  inBlock: (id: string) => boolean;
  selectedIds: ReadonlySet<string>;
  /** The page's marking: `ids`, or their unmarking when `toggle` and every one is marked. */
  onSelectMany: (ids: readonly string[], toggle?: boolean) => void;
  onClear: () => void;
  /** Opens the lesson's dialog. Absent: the reader writes nothing, and the list has no boxes. */
  onOpen?: (id: string) => void;
}

const clock = (time: string): string => time.slice(0, 5);

export function LessonList({ lessons, groupLabel, subjects, names, conflicts, exempt, inBlock, selectedIds, onSelectMany, onClear, onOpen }: LessonListProps) {
  const t = useTranslations("lessonList");
  const tDays = useTranslations("days");
  const tBadge = useTranslations("timetable");
  const [dayChoice, setDay] = useState("");
  const [subjectChoice, setSubject] = useState("");
  const [weeks, setWeeks] = useState<Weeks>("");
  const [state, setState] = useState<State>("");
  const [active, setActive] = useState<string | null>(null);
  const body = useRef<HTMLTableSectionElement>(null);

  // What is on screen changes, so the marks go, as the page's own filters let them go: what is marked is what is seen.
  const filter = (set: (value: never) => void) => (event: { target: { value: string } }) => {
    // The value is one of the select's own options, which are the state's own values.
    set(event.target.value as never);
    if (selectedIds.size > 0) onClear();
  };

  const nameOf = (lesson: MasterLesson) => subjects.get(lesson.subjectId)?.name ?? "";
  const days = [...new Set(lessons.map((lesson) => lesson.dayOfWeek))].sort((a, b) => a - b);
  const subjectChoices = [...new Set(lessons.map((lesson) => lesson.subjectId))].map((id) => ({ id, name: subjects.get(id)?.name ?? "" })).sort((a, b) => a.name.localeCompare(b.name, "sv"));
  // A choice the page's own filters have since taken away (a class with no such day or subject) is no choice: the select could not show it, and the list would stand empty under "Alla ...".
  const day = days.includes(Number(dayChoice)) ? dayChoice : "";
  const subject = subjectChoices.some((choice) => choice.id === subjectChoice) ? subjectChoice : "";
  const rows = lessons
    .filter(
      (lesson) =>
        (day === "" || lesson.dayOfWeek === Number(day)) &&
        (subject === "" || lesson.subjectId === subject) &&
        (weeks === "" ||
          (weeks === "period" ? Boolean(lesson.startDate || lesson.endDate) : weeks === "every" ? lesson.recurrence === "ALL_WEEKS" : lesson.recurrence === (weeks === "odd" ? "ODD_WEEKS" : "EVEN_WEEKS"))) &&
        (state === "" || (state === "locked" ? lesson.isLocked : state === "free" ? !lesson.isLocked : state === "noRoom" ? lesson.roomId === null : conflicts.has(lesson.id))),
    )
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime) || groupLabel(a).localeCompare(groupLabel(b), "sv") || nameOf(a).localeCompare(nameOf(b), "sv"));

  const ids = rows.map((lesson) => lesson.id);
  const markedCount = ids.filter((id) => selectedIds.has(id)).length;
  const current = active !== null && ids.includes(active) ? active : (ids[0] ?? null);
  const writable = onOpen !== undefined;

  const onKeyDown = (event: React.KeyboardEvent<HTMLTableSectionElement>) => {
    if (event.ctrlKey || event.metaKey) {
      if (!writable || event.altKey || event.shiftKey || event.key.toLowerCase() !== "a") return;
      event.preventDefault();
      onSelectMany(ids);
      return;
    }
    const target = event.target as HTMLElement;
    const { row, col } = target.dataset;
    const at = row === undefined ? -1 : ids.indexOf(row);
    if (at < 0 || event.altKey) return;
    const to = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : null;
    if (to === null || to < 0 || to >= ids.length) return;
    event.preventDefault();
    // Shift marks what is passed: the row left, the row come to and every row between (an arrow passes none, Home and End all the way, g683 F10).
    if (event.shiftKey && writable) onSelectMany(ids.slice(Math.min(at, to), Math.max(at, to) + 1));
    setActive(ids[to]!);
    body.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(ids[to]!)}"][data-col="${col}"]`)?.focus();
  };

  const select = "h-9 w-auto";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect className={select} aria-label={t("filterDay")} value={day} onChange={filter(setDay)}>
          <option value="">{t("allDays")}</option>
          {days.map((value) => (
            <option key={value} value={value}>
              {tDays(String(value))}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect className={select} aria-label={t("filterSubject")} value={subject} onChange={filter(setSubject)}>
          <option value="">{t("allSubjects")}</option>
          {subjectChoices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect className={select} aria-label={t("filterWeeks")} value={weeks} onChange={filter(setWeeks)}>
          <option value="">{t("allWeeks")}</option>
          <option value="every">{t("weeksEvery")}</option>
          <option value="odd">{t("weeksOdd")}</option>
          <option value="even">{t("weeksEven")}</option>
          <option value="period">{t("weeksPeriod")}</option>
        </NativeSelect>
        <NativeSelect className={select} aria-label={t("filterState")} value={state} onChange={filter(setState)}>
          <option value="">{t("allStates")}</option>
          <option value="locked">{t("stateLocked")}</option>
          <option value="free">{t("stateFree")}</option>
          <option value="noRoom">{t("stateNoRoom")}</option>
          <option value="clash">{t("stateClash")}</option>
        </NativeSelect>
        <span className="text-sm tabular-nums text-muted-foreground">{t("count", { count: rows.length, total: lessons.length })}</span>
      </div>
      {writable && rows.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-writes="SCHEMALAGGNING DRIFT">
          <label className="inline-flex min-h-9 items-center gap-2">
            <input
              type="checkbox"
              checked={markedCount === ids.length}
              ref={(box) => {
                if (box) box.indeterminate = markedCount > 0 && markedCount < ids.length;
              }}
              onChange={(event) => onSelectMany(ids, !event.target.checked)}
            />
            {t("markAll", { count: ids.length })}
          </label>
          <span className="text-xs text-muted-foreground">{t("keys")}</span>
          <span role="status" className="sr-only">
            {t("marked", { count: markedCount })}
          </span>
        </div>
      ) : null}
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <Table aria-label={t("caption")}>
          <TableHeader>
            <TableRow>
              {writable ? (
                <TableHead className="w-10">
                  <span className="sr-only">{t("colMark")}</span>
                </TableHead>
              ) : null}
              {(["colDay", "colTime", "colSubject", "colGroup", "colTeacher", "colRoom", "colWeeks", "colState"] as const).map((column) => (
                <TableHead key={column}>{t(column)}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody ref={body} onKeyDown={onKeyDown}>
            {rows.map((lesson) => {
              const said = { subject: nameOf(lesson), group: groupLabel(lesson), day: tDays(String(lesson.dayOfWeek)), time: clock(lesson.startTime) };
              const tab = lesson.id === current ? 0 : -1;
              const states = [
                lesson.isLocked ? t("stateLocked") : null,
                lesson.roomId === null ? t("stateNoRoom") : null,
                conflicts.has(lesson.id) ? t("stateClash") : null,
                exempt.has(lesson.id) ? t("stateExempt") : null,
                inBlock(lesson.id) ? t("stateBlock") : null,
              ].filter(Boolean);
              return (
                <TableRow key={lesson.id} data-state={selectedIds.has(lesson.id) ? "selected" : undefined} onFocus={() => setActive(lesson.id)}>
                  {writable ? (
                    <TableCell className="w-10">
                      <input
                        type="checkbox"
                        data-row={lesson.id}
                        data-col="mark"
                        tabIndex={tab}
                        checked={selectedIds.has(lesson.id)}
                        aria-label={t("markRow", said)}
                        onChange={() => onSelectMany([lesson.id], true)}
                        data-writes="SCHEMALAGGNING DRIFT"
                      />
                    </TableCell>
                  ) : null}
                  <TableCell>{said.day}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">
                    {said.time}–{clock(lesson.endTime)}
                  </TableCell>
                  <TableCell className="font-medium">
                    {onOpen ? (
                      <button
                        type="button"
                        data-row={lesson.id}
                        data-col="open"
                        tabIndex={tab}
                        className="rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                        aria-label={t("open", said)}
                        onClick={() => onOpen(lesson.id)}
                      >
                        {said.subject}
                      </button>
                    ) : (
                      said.subject
                    )}
                  </TableCell>
                  <TableCell>{said.group}</TableCell>
                  <TableCell>{teacherIdsOf(toPlacement(lesson)).map(names.teacher).filter(Boolean).join(", ")}</TableCell>
                  <TableCell>{lesson.roomId === null ? "" : names.room(lesson.roomId)}</TableCell>
                  <TableCell>{recurrenceBadge(lesson, tBadge) ?? t("weeksEvery")}</TableCell>
                  <TableCell>{states.join(", ")}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
