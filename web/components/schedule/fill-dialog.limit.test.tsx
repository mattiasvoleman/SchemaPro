import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { BoardTray } from "@/lib/board-tray";
import { FILL_MAX_BRICKS } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * The most a proposal holds (E7a, the protection of Ta in's time): Ta in writes every lesson in one transaction that has to end before its time, and each lesson is some forty round trips
 * to the database, so the limit is said before a proposal is asked for, with the number and the way on (a class or a year at a time), and the scope that is over it says so by name.
 */

const fetchTray = vi.hoisted(() => vi.fn());
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const TRAY: BoardTray = {
  academicYearId: "y1",
  bricks: [],
  tally: { lessons: 300, laid: 120, placedByRow: 0, left: 180 },
  groups: [
    { studentGroupId: "g1", left: 30 },
    { studentGroupId: "g2", left: 150 },
  ],
};
const groups = new Map([
  ["g1", { name: "7A", gradeLevel: 7 }],
  ["g2", { name: "8A", gradeLevel: 8 }],
]);
const subjects = new Map([["s1", { name: "Matematik" }]]);

function open(locale: "sv" | "en" = "sv") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale={locale} messages={(locale === "sv" ? sv : en) as never}>
        <FillDialog open onClose={vi.fn()} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fetchTray.mockReset().mockResolvedValue(TRAY);
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("the most a proposal holds", () => {
  it("is said under the scopes, with the number and why, in both languages", async () => {
    open();
    await screen.findByRole("option", { name: "7A (30 kvar)" });
    expect(screen.getByText(`Ett förslag rymmer högst ${FILL_MAX_BRICKS} brickor, eftersom Ta in skriver allt i ett steg som måste hinna före tidsgränsen. Är det fler, ta en klass eller en årskurs i taget.`)).toBeTruthy();
    cleanup();
    open("en");
    await screen.findByRole("option", { name: "7A (30 left)" });
    expect(screen.getByText(`A proposal holds at most ${FILL_MAX_BRICKS} bricks, because Ta in writes everything in one step that has to finish before its time limit. If there are more, take a class or a year at a time.`)).toBeTruthy();
  });

  it("says by name that a scope is over it, and only the scope that is: a class of 30 is not, the school of 180 and the class of 150 are", async () => {
    open();
    await screen.findByRole("option", { name: "7A (30 kvar)" });
    // The first class, 7A with 30 left: no notice.
    expect(screen.queryByText(/ett förslag rymmer högst/)).toBeNull();
    // The class of 150 left.
    fireEvent.change(screen.getByRole("combobox", { name: "Klass" }), { target: { value: screen.getByRole("option", { name: "8A (150 kvar)" }).getAttribute("value") } });
    expect(screen.getByRole("status").textContent).toBe(`Det är 150 brickor kvar, och ett förslag rymmer högst ${FILL_MAX_BRICKS}. Ta en klass eller en årskurs i taget.`);
    // The whole school.
    fireEvent.click(screen.getByRole("radio", { name: "Hela skolan (180 kvar)" }));
    expect(screen.getByRole("status").textContent).toBe(`Det är 180 brickor kvar, och ett förslag rymmer högst ${FILL_MAX_BRICKS}. Ta en klass eller en årskurs i taget.`);
    // A year with 30 left is under it again.
    fireEvent.click(screen.getByRole("radio", { name: "En årskurs" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Årskurs" }), { target: { value: "7" } });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
