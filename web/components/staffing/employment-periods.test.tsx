import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LOAD_POLICY } from "@/lib/teacher-load";
import type { TeacherEmployment } from "@/lib/types";
import { EmploymentPeriods, type EmploymentPeriodsProps } from "./employment-periods";
import { boundsOf } from "@/lib/__fixtures__/date-bounds";

const createPeriod = vi.hoisted(() => vi.fn());
const updatePeriod = vi.hoisted(() => vi.fn());
const removePeriod = vi.hoisted(() => vi.fn());

vi.mock("@/lib/staffing-queries", () => ({
  useTeacherEmploymentActions: () => ({
    createPeriod: { mutateAsync: createPeriod, isPending: false },
    updatePeriod: { mutateAsync: updatePeriod, isPending: false },
    removePeriod: { mutateAsync: removePeriod, isPending: false },
  }),
}));
vi.mock("@/components/ui/date-field", async (importOriginal) => (await import("@/lib/__fixtures__/date-bounds")).dateFieldWithBounds(importOriginal));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    `${key}${values ? `(${Object.values(values).join("|")})` : ""}`,
}));

const YEAR = { startDate: "2026-08-17", endDate: "2027-06-11" };
const policy = { ...DEFAULT_LOAD_POLICY, fullTimeTeachingMinutesPerWeek: 1080 };
const post = (periods: TeacherEmployment["periods"] = []): EmploymentPeriodsProps["employment"] => ({
  id: "e1",
  userId: "t-anna",
  academicYearId: "y1",
  employmentPercent: 100,
  reductionPercent: 0,
  contractKind: "FERIE",
  teachingTargetMinutesPerWeek: null,
  signature: null,
  note: null,
  periods,
});
const november = {
  id: "p-nov",
  employmentId: "e1",
  validFrom: "2026-11-01",
  validTo: null,
  employmentPercent: 80,
  reductionPercent: 0,
  teachingTargetMinutesPerWeek: null,
};

const renderPeriods = (employment: EmploymentPeriodsProps["employment"], year: typeof YEAR | null = YEAR) =>
  render(
    <EmploymentPeriods teacher={{ id: "t-anna" }} academicYearId="y1" year={year} employment={employment} policy={policy} decides />,
  );

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("EmploymentPeriods", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createPeriod.mockResolvedValue(undefined);
    updatePeriod.mockResolvedValue(undefined);
    removePeriod.mockResolvedValue(undefined);
  });

  it("says a post without periods is the same all year", () => {
    renderPeriods(post());
    expect(screen.getByText("noPeriods")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "periodsTimeline" })).toBeNull();
  });

  it("draws the year as the report cuts it: the post until the period, the period to the year's end, each with its target", () => {
    renderPeriods(post([november]));
    const items = within(screen.getByRole("list", { name: "periodsTimeline" })).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("periodDates(2026-08-17|2026-10-31) · periodBase");
    expect(items[0]).toHaveTextContent("periodFigures(100) · derivedTarget(1080)");
    expect(items[1]).toHaveTextContent("periodDates(2026-11-01|2027-06-11) · periodKindLabel");
    // 1080 × 80 / 100 = 864 → 865 on the five-minute grid.
    expect(items[1]).toHaveTextContent("periodFigures(80) · derivedTarget(865)");
    // Only a period is the period's to edit; the post's own stretch is edited above.
    expect(within(items[0]!).queryByRole("button")).toBeNull();
    expect(within(items[1]!).getByRole("button", { name: "editPeriod(2026-11-01)" })).toBeInTheDocument();
  });

  it("shows an HR-läs reader who does not decide the periods without add, edit or remove (Roller i skolan)", () => {
    render(
      <EmploymentPeriods
        teacher={{ id: "t-anna" }}
        academicYearId="y1"
        year={YEAR}
        employment={post([november])}
        policy={policy}
        decides={false}
      />,
    );
    expect(screen.getAllByRole("listitem").length).toBeGreaterThan(1);
    expect(screen.queryByRole("button", { name: "addPeriod" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^editPeriod/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^removePeriod/ })).toBeNull();
  });

  it("says a period that holds no whole week changes no target", () => {
    renderPeriods(post([{ ...november, validFrom: "2026-11-10", validTo: "2026-11-13" }]));
    const items = within(screen.getByRole("list", { name: "periodsTimeline" })).getAllByRole("listitem");
    expect(items.map((item) => item.textContent?.includes("periodNoWeek"))).toEqual([false, true, false]);
  });

  it("lists the periods alone while the year's bounds have not loaded", () => {
    renderPeriods(post([november]), null);
    expect(screen.getByText(/periodDates\(2026-11-01\|…\)/)).toBeInTheDocument();
  });

  it.each([
    ["periodFrom", "31/9 2026"],
    ["periodTo", "31/4 2027"],
  ])("saves no period while %s holds text that is no day, and saves the day once it is one", async (label, text) => {
    const user = userEvent.setup();
    renderPeriods(post([{ ...november, validTo: "2027-03-31" }]));
    await user.click(screen.getByRole("button", { name: "editPeriod(2026-11-01)" }));
    const box = screen.getByLabelText(new RegExp(label), { selector: "input" });
    const save = screen.getByRole("button", { name: "save" });
    await user.tripleClick(box);
    await user.keyboard(text);
    await user.click(save);
    expect(updatePeriod).not.toHaveBeenCalled();
    expect(save).toBeDisabled();
    expect(box).toHaveValue(text);
    await user.tripleClick(box);
    await user.keyboard(label === "periodFrom" ? "2026-09-30" : "2027-04-30");
    await user.click(save);
    expect(updatePeriod).toHaveBeenCalledWith(
      expect.objectContaining(label === "periodFrom" ? { validFrom: "2026-09-30", validTo: "2027-03-31" } : { validFrom: "2026-11-01", validTo: "2027-04-30" }),
    );
  });

  it("adds a period from the post's own figures, and sends Från, Till and the three figures", async () => {
    const user = userEvent.setup();
    renderPeriods(post());
    await user.click(screen.getByRole("button", { name: "addPeriod" }));
    expect((screen.getByLabelText("employmentPercent") as HTMLInputElement).value).toBe("100");
    expect([boundsOf(screen.getByLabelText("periodFrom")), boundsOf(screen.getByLabelText(/periodTo/, { selector: "input" }))]).toEqual([
      ["2026-08-17", "2027-06-11"],
      ["2026-08-17", "2027-06-11"],
    ]);
    expect(screen.getByLabelText(/periodTo/, { selector: "input" })).toHaveAccessibleDescription("periodToHint");
    type("periodFrom", "2026-11-01");
    type("employmentPercent", "80");
    expect(screen.getByRole("status")).toHaveTextContent("derivedTarget(865)");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(createPeriod).toHaveBeenCalledWith({
      userId: "t-anna",
      academicYearId: "y1",
      validFrom: "2026-11-01",
      validTo: null,
      employmentPercent: 80,
      reductionPercent: 0,
      teachingTargetMinutesPerWeek: null,
    });
  });

  it("says an overlap beside the fields once they are touched, and keeps Spara off", async () => {
    const user = userEvent.setup();
    renderPeriods(post([november]));
    await user.click(screen.getByRole("button", { name: "addPeriod" }));
    // Untouched: no sentence yet, though nothing can be saved.
    expect(screen.queryByText(/problem_/)).toBeNull();
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    type("periodFrom", "2027-01-07");
    expect(screen.getByText("problem_periodOverlaps(2026-11-01|2027-06-11)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    expect(createPeriod).not.toHaveBeenCalled();
  });

  it("rewrites a period by its id, and removes one after asking", async () => {
    const user = userEvent.setup();
    renderPeriods(post([november]));
    await user.click(screen.getByRole("button", { name: "editPeriod(2026-11-01)" }));
    type("employmentPercent", "75");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(updatePeriod).toHaveBeenCalledWith(
      expect.objectContaining({ id: "p-nov", validFrom: "2026-11-01", employmentPercent: 75 }),
    );

    await user.click(screen.getByRole("button", { name: "removePeriod(2026-11-01)" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("removePeriodBody")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "removePeriodConfirm" }));
    expect(removePeriod).toHaveBeenCalledWith("p-nov");
  });

  it("offers no removal while a period's form is open, so no form is left saving to a deleted period", async () => {
    const user = userEvent.setup();
    renderPeriods(post([november]));
    await user.click(screen.getByRole("button", { name: "editPeriod(2026-11-01)" }));
    expect(screen.getByRole("button", { name: "removePeriod(2026-11-01)" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "cancel" }));
    expect(screen.getByRole("button", { name: "removePeriod(2026-11-01)" })).toBeEnabled();
  });
});
