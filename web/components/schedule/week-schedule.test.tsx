import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WeekSchedule } from "./week-schedule";
import type { TimetableLesson } from "./timetable-grid";

vi.mock("next-intl", () => ({
  // DateField reads the active locale for its month and weekday names.
  useLocale: () => "sv",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(" ")}` : key,
}));

function makeLesson(overrides: Partial<TimetableLesson> = {}): TimetableLesson {
  return {
    id: "math-mon",
    dayOfWeek: 1,
    startMinutes: 540,
    endMinutes: 600,
    title: "Math",
    color: "#6366f1",
    ...overrides,
  };
}

// Monday 2026-08-03 (ISO week 32). The harness pins TZ=UTC, so local
// construction is deterministic.
const WEEK_START = new Date(2026, 7, 3);

describe("WeekSchedule", () => {
  it("lists the moved lessons in the order of the week, and keeps the list off the paper", () => {
    const moved = (id: string, dayOfWeek: number, startMinutes: number) =>
      makeLesson({ id, title: id, dayOfWeek, startMinutes, endMinutes: startMinutes + 60, mark: "Flyttad", markLabel: "Flyttad från tis 10:15" });
    render(<WeekSchedule weekStart={WEEK_START} onWeekChange={vi.fn()} lessons={[moved("c", 3, 540), moved("b", 1, 720), moved("a", 1, 480)]} isLoading={false} />);
    const list = screen.getByRole("region", { name: "changedThisWeek" });
    expect([...list.querySelectorAll("li")].map((item) => item.textContent!.split(",")[0])).toEqual(["a", "b", "c"]);
    expect(list).toHaveClass("print:hidden");
  });

  it("lists what a card says on its line only, after the move where there is one", () => {
    const lessons = [
      makeLesson({ id: "a", title: "Bild", dayOfWeek: 1, startMinutes: 480, endMinutes: 510, lineMarks: ["Självstudier"] }),
      makeLesson({ id: "b", title: "Slöjd", dayOfWeek: 2, startMinutes: 480, endMinutes: 510, mark: "Flyttad", markLabel: "Flyttad från tis 10:15", lineMarks: ["Bytt lektion"] }),
      makeLesson({ id: "c", title: "Idrott", dayOfWeek: 3 }),
    ];
    render(<WeekSchedule weekStart={WEEK_START} onWeekChange={vi.fn()} lessons={lessons} isLoading={false} />);
    const items = [...screen.getByRole("region", { name: "changedThisWeek" }).querySelectorAll("li")].map((item) => item.textContent);
    expect(items).toEqual(["Bild, mån 08:00–08:30. Självstudier", "Slöjd, tis 08:00–08:30. Flyttad från tis 10:15. Bytt lektion"]);
  });


  it("shows only a skeleton while loading, even with no lessons", () => {
    const { container } = render(
      <WeekSchedule
        weekStart={WEEK_START}
        onWeekChange={vi.fn()}
        lessons={[]}
        isLoading
      />,
    );

    // The skeleton is a decorative pulsing block with no role or text, so we
    // fall back to its class.
    expect(container.querySelector(".animate-pulse")).not.toBeNull();
    expect(screen.queryByText("noLessons")).not.toBeInTheDocument();
    expect(screen.queryByText("monday")).not.toBeInTheDocument();
    // Week navigation stays available while loading.
    expect(screen.getByRole("button", { name: "previousWeek" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "nextWeek" })).toBeInTheDocument();
  });

  it("shows the empty state when the week has no lessons", () => {
    const { container } = render(
      <WeekSchedule
        weekStart={WEEK_START}
        onWeekChange={vi.fn()}
        lessons={[]}
        isLoading={false}
      />,
    );

    expect(screen.getByText("noLessons")).toBeInTheDocument();
    expect(container.querySelector(".animate-pulse")).toBeNull();
    expect(screen.queryByText("monday")).not.toBeInTheDocument();
  });

  it("renders the grid with the week's dates and forwards lesson clicks", async () => {
    const user = userEvent.setup();
    const onLessonClick = vi.fn();
    render(
      <WeekSchedule
        weekStart={WEEK_START}
        onWeekChange={vi.fn()}
        lessons={[makeLesson()]}
        isLoading={false}
        onLessonClick={onLessonClick}
      />,
    );

    expect(screen.getByText("monday")).toBeInTheDocument();
    // dates[0] is the week start itself: 3 August.
    expect(screen.getByText("3/8")).toBeInTheDocument();
    expect(screen.getByText("week 32")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Math/ }));
    expect(onLessonClick).toHaveBeenCalledTimes(1);
    expect(onLessonClick).toHaveBeenCalledWith(
      expect.objectContaining({ id: "math-mon" }),
    );
  });

  it("navigates exactly one week back and forward", async () => {
    const user = userEvent.setup();
    const onWeekChange = vi.fn();
    render(
      <WeekSchedule
        weekStart={WEEK_START}
        onWeekChange={onWeekChange}
        lessons={[]}
        isLoading={false}
      />,
    );

    await user.click(screen.getByRole("button", { name: "previousWeek" }));
    await user.click(screen.getByRole("button", { name: "nextWeek" }));

    expect(onWeekChange).toHaveBeenCalledTimes(2);
    expect(onWeekChange.mock.calls[0]?.[0]).toEqual(new Date(2026, 6, 27));
    expect(onWeekChange.mock.calls[1]?.[0]).toEqual(new Date(2026, 7, 10));
  });

  it("says a week that could not be fetched as that, not as a free week", () => {
    render(
      <WeekSchedule
        weekStart={WEEK_START}
        onWeekChange={vi.fn()}
        lessons={[]}
        isLoading={false}
        isError
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("loadFailed");
    expect(screen.queryByText("noLessons")).not.toBeInTheDocument();
    // The arrows stay: another week may well load.
    expect(screen.getByRole("button", { name: "nextWeek" })).toBeEnabled();
  });

  it("announces the week the arrows landed on", () => {
    render(
      <WeekSchedule weekStart={WEEK_START} onWeekChange={vi.fn()} lessons={[]} isLoading={false} />,
    );

    expect(screen.getByText("week 32")).toHaveAttribute("aria-live", "polite");
  });

  it("goes back to this week, and is spent while this week is shown", async () => {
    // Only Date is faked, so userEvent's own timers still run.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 14, 10)); // Wednesday of ISO week 42
    try {
      const user = userEvent.setup();
      const onWeekChange = vi.fn();
      const { rerender } = render(
        <WeekSchedule
          weekStart={WEEK_START}
          onWeekChange={onWeekChange}
          lessons={[]}
          isLoading={false}
        />,
      );

      await user.click(screen.getByRole("button", { name: "thisWeek" }));
      expect(onWeekChange).toHaveBeenCalledWith(new Date(2026, 9, 12));

      rerender(
        <WeekSchedule
          weekStart={new Date(2026, 9, 12)}
          onWeekChange={onWeekChange}
          lessons={[]}
          isLoading={false}
        />,
      );
      expect(screen.getByRole("button", { name: "thisWeek" })).toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("labels a year-boundary week with its ISO week number", () => {
    // Monday 2025-12-29 belongs to ISO week 1 of 2026.
    render(
      <WeekSchedule
        weekStart={new Date(2025, 11, 29)}
        onWeekChange={vi.fn()}
        lessons={[]}
        isLoading={false}
      />,
    );

    expect(screen.getByText("week 1")).toBeInTheDocument();
  });

  describe("Skriv ut veckan", () => {
    const sheet = () => ({
      kind: "PUPIL" as const,
      title: "Ada Lind",
      school: "Skolan",
      week: { from: "2026-08-03", to: "2026-08-09", isoWeek: "2026-W32" },
      days: [],
    });

    it("is offered only by a page that gives the week as a sheet", () => {
      const { rerender } = render(<WeekSchedule weekStart={WEEK_START} onWeekChange={vi.fn()} lessons={[makeLesson()]} isLoading={false} />);
      expect(screen.queryByRole("button", { name: "print" })).not.toBeInTheDocument();
      rerender(
        <WeekSchedule weekStart={WEEK_START} onWeekChange={vi.fn()} lessons={[makeLesson()]} isLoading={false} printSheet={sheet} />,
      );
      expect(screen.getByRole("button", { name: "print" })).toHaveAttribute("aria-disabled", "false");
    });

    it("is not offered for a week that is loading or could not be read", () => {
      const { rerender } = render(
        <WeekSchedule weekStart={WEEK_START} onWeekChange={vi.fn()} lessons={[]} isLoading printSheet={sheet} />,
      );
      expect(screen.getByRole("button", { name: "print" })).toHaveAttribute("aria-disabled", "true");
      rerender(<WeekSchedule weekStart={WEEK_START} onWeekChange={vi.fn()} lessons={[]} isLoading={false} isError printSheet={sheet} />);
      expect(screen.getByRole("button", { name: "print" })).toHaveAttribute("aria-disabled", "true");
    });
  });
});
