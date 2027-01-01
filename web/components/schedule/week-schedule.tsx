"use client";

import { useId } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, CalendarDays } from "lucide-react";
import { addDays, isoWeek, startOfIsoWeek, toDateString } from "@/lib/utils";
import {
  TimetableGrid,
  type TimetableBand,
  type TimetableLesson,
} from "@/components/schedule/timetable-grid";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { PrintWeekButton } from "@/components/timetable-sheet/print-week-button";
import { changesOf, type SheetDocument } from "@/lib/print-sheet";

interface WeekScheduleProps {
  weekStart: Date;
  onWeekChange: (newStart: Date) => void;
  lessons: TimetableLesson[];
  isLoading: boolean;
  /**
   * The week's lessons could not be fetched: said as that, under the week's
   * own arrows, instead of "Inga lektioner denna vecka" — a free week that is
   * not one. Optional, so a page that draws its own error keeps doing so.
   */
  isError?: boolean;
  onLessonClick?: (lesson: TimetableLesson) => void;
  /** Stripes drawn behind the lessons — the meal, in a pupil's own week. */
  bands?: TimetableBand[];
  /**
   * "Skriv ut veckan": the shown week as a sheet, built from what the page
   * draws (lib/print-sheet.ts sheetFromGrid). Absent: no print button.
   */
  printSheet?: () => SheetDocument;
  /**
   * The Mondays of the first and last week that may be stepped to (latest
   * null: no end). Null: not known yet, so neither arrow steps. Absent: any
   * week.
   */
  bounds?: { earliest: string; latest: string | null } | null;
}

const clockOf = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/**
 * What has changed in the shown week, in words under the grid. A card has room for "Flyttad" and not for where the lesson
 * stood, which is otherwise on the hover alone and a phone has none; and a card with room for its heading alone draws no
 * line, so "Självstudier" and "Bytt lektion" are said here too. The printed sheet says them for itself: this is not on paper.
 */
function ChangedLessons({ lessons, weekStart }: { lessons: TimetableLesson[]; weekStart: Date }) {
  const tMark = useTranslations("schedule.mark");
  const locale = useLocale();
  const heading = useId();
  const day = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const inOrder = [...lessons].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes);
  return (
    <section aria-labelledby={heading} className="space-y-1 text-sm print:hidden">
      <h2 id={heading} className="font-semibold">
        {tMark("changedThisWeek")}
      </h2>
      <ul className="space-y-1">
        {inOrder.map((lesson) => (
          <li key={lesson.id}>
            {`${lesson.title}, ${day.format(addDays(weekStart, lesson.dayOfWeek - 1))} ${clockOf(lesson.startMinutes)}–${clockOf(lesson.endMinutes)}. ${changesOf(lesson).join(". ")}`}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WeekSchedule({
  weekStart,
  onWeekChange,
  lessons,
  isLoading,
  isError = false,
  onLessonClick,
  bands,
  printSheet,
  bounds,
}: WeekScheduleProps) {
  const t = useTranslations("schedule");

  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const thisWeek = startOfIsoWeek(new Date());
  const onThisWeek = startOfIsoWeek(weekStart).getTime() === thisWeek.getTime();
  const changed = lessons.filter((lesson) => changesOf(lesson).length > 0);
  // Never `disabled`: a disabled button that has focus drops it to <body>, so
  // at a bound the button says so (aria-disabled) and a press does nothing.
  const blocked = (direction: -1 | 1) => {
    if (bounds === undefined) return false;
    if (bounds === null) return true;
    const next = toDateString(addDays(weekStart, 7 * direction));
    return next < bounds.earliest || (bounds.latest !== null && next > bounds.latest);
  };
  const step = (direction: -1 | 1) => {
    if (!blocked(direction)) onWeekChange(addDays(weekStart, 7 * direction));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          size="icon"
          onClick={() => step(-1)}
          aria-disabled={blocked(-1) || undefined}
          className={blocked(-1) ? "cursor-not-allowed opacity-50" : undefined}
          aria-label={t("previousWeek")}
        >
          <ChevronLeft />
        </Button>
        {/* Live, so a screen reader hears which week the arrows landed on. */}
        <span className="min-w-24 text-center text-sm font-medium tabular-nums" aria-live="polite">
          {t("week", { week: isoWeek(weekStart) })}
        </span>
        <Button
          variant="outline"
          size="icon"
          onClick={() => step(1)}
          aria-disabled={blocked(1) || undefined}
          className={blocked(1) ? "cursor-not-allowed opacity-50" : undefined}
          aria-label={t("nextWeek")}
        >
          <ChevronRight />
        </Button>
        {/* The way back after paging through the term. Disabled rather than
            hidden on the current week, so the row does not change shape. */}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onWeekChange(thisWeek)}
          disabled={onThisWeek}
        >
          {t("thisWeek")}
        </Button>
        {printSheet ? (
          <div className="ml-auto">
            {/* Not while the week loads or failed: a printout of a week not read is no week. */}
            <PrintWeekButton build={printSheet} disabled={isLoading || isError} />
          </div>
        ) : null}
      </div>

      {isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-96 w-full" />
        </div>
      ) : isError ? (
        <LoadError title={t("loadFailed")} hint={t("loadFailedHint")} headingLevel={2} />
      ) : lessons.length === 0 && (bands?.length ?? 0) === 0 ? (
        // Bands count. A week with no lessons but a meal every day is a week
        // with something in it, and replacing the grid with "inga lektioner"
        // threw the meal away before it was ever drawn — the one case a pupil
        // most needs the answer to is a day whose only entry is lunch.
        <EmptyState icon={CalendarDays} title={t("noLessons")} headingLevel={2} />
      ) : (
        <>
          <TimetableGrid
            lessons={lessons}
            dates={dates}
            onLessonClick={onLessonClick}
            bands={bands}
          />
          {changed.length > 0 ? <ChangedLessons lessons={changed} weekStart={weekStart} /> : null}
        </>
      )}
    </div>
  );
}
