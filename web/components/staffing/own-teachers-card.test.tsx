import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OwnTeachersCard } from "@/components/staffing/own-teachers-card";
import { askWeekCheck, type WeekCheckOutcome, type WeekCheckResult } from "@/lib/week-check";

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}(${Object.values(values).join("|")})` : `${namespace}.${key}`,
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("@/lib/week-check", () => ({ askWeekCheck: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.mocked(askWeekCheck).mockReset();
});

const base: WeekCheckResult = { verdict: "TIGHT", years: [], conflicts: null, skipped: [], elapsedMs: 5, checkedBy: "ENGINE" };
const answer = (over: Partial<WeekCheckResult>): WeekCheckOutcome => ({ kind: "result", result: { ...base, ...over }, academicYearId: "y1" });
const year = { year: 9, demandMinutes: 2120, capacityMinutes: 2275, percent: 93, over: false };

async function press() {
  await userEvent.click(screen.getByRole("button", { name: "ownTeachers.button" }));
}

describe("OwnTeachersCard", () => {
  it("asks the week check only on its button, and is marked whole with the areas the check takes", async () => {
    vi.mocked(askWeekCheck).mockResolvedValue(answer({}));
    render(<OwnTeachersCard academicYearId="y1" />);
    expect(askWeekCheck).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "ownTeachers.button" }).closest("[data-writes]")).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
    expect(screen.getByText("ownTeachers.title").closest("[data-writes]")).not.toBeNull();
    await press();
    expect(askWeekCheck).toHaveBeenCalledWith("y1");
    expect(await screen.findByText("ownTeachers.noTightYear")).toBeInTheDocument();
  });

  it.each([
    [{ verdict: "IMPOSSIBLE", checkedBy: "GATEWAY" } as Partial<WeekCheckResult>, "ownTeachers.refused"],
    [{ verdict: "OK", skipped: ["WEEK_LOAD_DEADLINE"] } as Partial<WeekCheckResult>, "weekCheck.okCutBody"],
  ])("never says that no year is tight for a week refused, or not counted to the end: %o", async (over, sentence) => {
    vi.mocked(askWeekCheck).mockResolvedValue(answer(over));
    render(<OwnTeachersCard academicYearId="y1" />);
    await press();
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByText("ownTeachers.noTightYear")).toBeNull();
  });

  it("shows each tight year and where a teacher of their own is needed, or that none is shared", async () => {
    vi.mocked(askWeekCheck).mockResolvedValue(
      answer({
        years: [
          { ...year, ownTeacher: { needed: 1, teachers: [{ posts: [{ id: "a1", name: "Spanska för SpA", needsOwn: false, otherYear: false }, { id: "b2", name: "Spanska för SpB", needsOwn: true, otherYear: false }] }] } },
          { ...year, year: 8, ownTeacher: { needed: 0, teachers: [] } },
        ],
      }),
    );
    render(<OwnTeachersCard academicYearId="y1" />);
    await press();
    expect(await screen.findByText("ownTeachers.year(9|93)")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Spanska för SpB", hidden: true })).toHaveAttribute("href", "/admin/requirements?post=b2&year=y1");
    expect(screen.getByText("ownTeachers.year(8|93)")).toBeInTheDocument();
    expect(screen.getByText("ownTeachers.noneShared")).toBeInTheDocument();
  });

  it("announces the year lines and never a list: no status region holds a link or a fold-out", async () => {
    vi.mocked(askWeekCheck).mockResolvedValue(
      answer({ years: [{ ...year, ownTeacher: { needed: 1, teachers: [{ posts: [{ id: "a1", name: "Spanska för SpA", needsOwn: true, otherYear: true }] }] } }, { ...year, year: 8, ownTeacher: { needed: 0, teachers: [] } }] }),
    );
    render(<OwnTeachersCard academicYearId="y1" />);
    await press();
    await screen.findByText("ownTeachers.year(9|93)");
    const regions = screen.getAllByRole("status");
    expect(regions.map((region) => region.textContent)).toEqual(["ownTeachers.year(9|93)", "ownTeachers.year(8|93)", "ownTeachers.noneShared"]);
    for (const region of regions) expect(region.querySelector("a, details")).toBeNull();
  });

  it("keeps the focus on its button while the check is on its way, and does not ask twice", async () => {
    let done: (outcome: WeekCheckOutcome) => void = () => {};
    vi.mocked(askWeekCheck).mockReturnValue(new Promise((resolve) => (done = resolve)));
    render(<OwnTeachersCard academicYearId="y1" />);
    await press();
    const button = screen.getByRole("button", { name: "ownTeachers.button" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();
    expect(button).toHaveFocus();
    await press();
    expect(askWeekCheck).toHaveBeenCalledTimes(1);
    done(answer({}));
    await screen.findByText("ownTeachers.noTightYear");
    expect(button).not.toHaveAttribute("aria-disabled");
    expect(button).toHaveFocus();
  });

  it("says nothing about sharing for a year an older API or engine answered without the list", async () => {
    vi.mocked(askWeekCheck).mockResolvedValue(answer({ years: [year] }));
    render(<OwnTeachersCard academicYearId="y1" />);
    await press();
    expect(await screen.findByText("ownTeachers.notYet")).toBeInTheDocument();
    expect(screen.queryByText("ownTeachers.noneShared")).toBeNull();
  });

  it.each([
    [{ kind: "refused", code: "X", message: "m", params: null } as WeekCheckOutcome, "ownTeachers.refused"],
    [{ kind: "unavailable", reason: "ENGINE_OLDER", message: "m" } as WeekCheckOutcome, "weekCheck.unavailableOlder"],
    [{ kind: "unavailable", reason: "ERROR", message: "m" } as WeekCheckOutcome, "weekCheck.unavailable"],
  ])("says what went wrong when the check cannot answer: %o", async (outcome, sentence) => {
    vi.mocked(askWeekCheck).mockResolvedValue(outcome);
    render(<OwnTeachersCard academicYearId="y1" />);
    await press();
    expect(await screen.findByText(sentence)).toBeInTheDocument();
  });
});
