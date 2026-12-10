import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BoardWeek, weekChoiceOf } from "./board-week";

/*
 * Veckor på brädet (E6-3): what a choice of a week or a period holds, and the picker that makes it.
 */

vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});

// A year of eight weeks, from the Monday 2026-08-17 (week 34) to the Friday of week 41.
const YEAR = { id: "y-1", startDate: "2026-08-17", endDate: "2026-10-09" };
const lesson = (over: Record<string, unknown> = {}) => ({ dayOfWeek: 1, recurrence: "ALL_WEEKS" as const, startDate: null as string | null, endDate: null as string | null, ...over });

describe("a week alone", () => {
  const week = weekChoiceOf(YEAR, "2026-08-24", null);

  it("is a way of looking: no period, and the week's dates over the days", () => {
    expect(week).toMatchObject({ yearId: "y-1", from: "2026-08-24", to: null, until: null });
    expect(week.dates?.map((date) => date.getDate())).toEqual([24, 25, 26, 27, 28]);
  });

  it("holds what runs that week: the parity of its number, the window of its days", () => {
    // Week 35 is odd.
    expect(week.runs(lesson())).toBe(true);
    expect(week.runs(lesson({ recurrence: "ODD_WEEKS" }))).toBe(true);
    expect(week.runs(lesson({ recurrence: "EVEN_WEEKS" }))).toBe(false);
    expect(week.runs(lesson({ startDate: "2026-08-31" }))).toBe(false);
    expect(week.runs(lesson({ endDate: "2026-08-23" }))).toBe(false);
    // A window that ends on the Tuesday holds a Monday lesson and not a Wednesday one.
    expect(week.runs(lesson({ endDate: "2026-08-25" }))).toBe(true);
    expect(week.runs(lesson({ endDate: "2026-08-25", dayOfWeek: 3 }))).toBe(false);
    // A meal has no recurrence and, here, no window of its own.
    expect(week.runs({ dayOfWeek: 2 })).toBe(true);
  });
});

describe("a period", () => {
  const period = weekChoiceOf(YEAR, "2026-08-24", "2026-09-07");

  it("ends on the Sunday of its last week and has no one date over a Monday", () => {
    expect(period).toMatchObject({ from: "2026-08-24", to: "2026-09-07", until: "2026-09-13", dates: undefined });
  });

  it("holds what runs in any of its weeks", () => {
    expect(period.runs(lesson({ recurrence: "EVEN_WEEKS" }))).toBe(true);
    expect(period.runs(lesson({ startDate: "2026-09-07" }))).toBe(true);
    expect(period.runs(lesson({ startDate: "2026-09-14" }))).toBe(false);
    expect(period.runs(lesson({ endDate: "2026-08-23" }))).toBe(false);
  });
});

describe("the picker", () => {
  const draw = (value: ReturnType<typeof weekChoiceOf> | null) => {
    const onChange = vi.fn();
    render(<BoardWeek year={YEAR} value={value} onChange={onChange} />);
    return onChange;
  };

  it("offers the year's weeks, and no period before a week is chosen", () => {
    const onChange = draw(null);
    expect(screen.queryByRole("combobox", { name: "Till och med" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Vecka" }), { target: { value: "2026-08-31" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ from: "2026-08-31", to: null }));
  });

  it("offers the weeks from the chosen one as the period's last, and says what a week alone changes", () => {
    const onChange = draw(weekChoiceOf(YEAR, "2026-09-21", null));
    const to = screen.getByRole("combobox", { name: "Till och med" });
    expect([...to.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Visa bara veckan", "v. 39 · till 25 sep.", "v. 40 · till 2 okt.", "v. 41 · till 9 okt."]);
    expect(screen.getByText(/Det du ändrar gäller lektionen alla veckor den går/)).toBeInTheDocument();
    fireEvent.change(to, { target: { value: "2026-09-28" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ from: "2026-09-21", to: "2026-09-28", until: "2026-10-04" }));
  });

  it("says the period's weeks and what a drag does in it, and goes back to the week alone", () => {
    const onChange = draw(weekChoiceOf(YEAR, "2026-08-24", "2026-09-07"));
    expect(screen.getByRole("status").textContent).toContain("Visar vecka 35–37, 24 aug.–11 sep.");
    expect(screen.getByText(/Dra en lektion eller ett blockkort för att flytta det bara under perioden/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Till och med" }), { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ from: "2026-08-24", to: null }));
  });

  it("puts the choice away when all weeks are chosen", () => {
    const onChange = draw(weekChoiceOf(YEAR, "2026-08-24", "2026-09-07"));
    fireEvent.change(screen.getByRole("combobox", { name: "Vecka" }), { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
