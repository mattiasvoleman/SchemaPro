import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import { FILL_MAX_BRICKS } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * The most a proposal holds (E7a, the protection of Ta in's time): Ta in writes every lesson in one transaction that has to end before its time, and each lesson is some forty round trips
 * to the database, so the limit is said before a proposal is asked for, with the number and the way on, and the scope that is over it says so by name. A year or the school over it goes in
 * rounds (E7c, fill-dialog.rounds.test.tsx); a class or the marked bricks over it are told to take less.
 */

const fetchTray = vi.hoisted(() => vi.fn());
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/** A brick of a class: one the gateway can lay (`cannotPlace` null), or one that is on the tray and in "kvar" but is never in a proposal (a parallel block's, a post's with no teacher). */
const brick = (group: string, nth: number, cannotPlace: TrayBrick["cannotPlace"] = null): TrayBrick => ({
  postId: `post-${group}`,
  nth,
  partKey: `part-${group}`,
  lessonId: null,
  studentGroupId: group,
  subjectId: "s1",
  teacherId: "t1",
  coTeacherId: null,
  minutes: 60,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  blockId: cannotPlace === "BLOCK" ? "b1" : null,
  cannotPlace,
  possibleTimes: null,
});
/** A tray whose groups have `layable` bricks to lay and `blocked` bricks the gateway never lays, in the order the gateway counts a group's `left`. */
const trayOf = (counts: Array<[group: string, layable: number, blocked?: number]>): BoardTray => {
  const bricks = counts.flatMap(([group, layable, blocked = 0]) => [
    ...Array.from({ length: layable }, (_, index) => brick(group, index + 1)),
    ...Array.from({ length: blocked }, (_, index) => brick(group, layable + index + 1, "BLOCK")),
  ]);
  const left = bricks.length;
  return { academicYearId: "y1", bricks, tally: { lessons: left, laid: 0, placedByRow: 0, left }, groups: counts.map(([group, layable, blocked = 0]) => ({ studentGroupId: group, left: layable + blocked })) };
};
const TRAY: BoardTray = trayOf([
  ["g1", 30],
  ["g2", FILL_MAX_BRICKS + 70],
]);
const groups = new Map([
  ["g1", { name: "7A", gradeLevel: 7 }],
  ["g2", { name: "8A", gradeLevel: 8 }],
  ["g3", { name: "7B", gradeLevel: 7 }],
]);
const subjects = new Map([["s1", { name: "Matematik" }]]);

function open(locale: "sv" | "en" = "sv", tray: BoardTray = TRAY) {
  fetchTray.mockResolvedValue(tray);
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
    expect(screen.getByText(`Ett förslag rymmer högst ${FILL_MAX_BRICKS} brickor, eftersom Ta in skriver allt i ett steg som måste hinna före tidsgränsen. En årskurs och hela skolan går i omgångar när brickorna är fler.`)).toBeTruthy();
    cleanup();
    open("en");
    await screen.findByRole("option", { name: "7A (30 left)" });
    expect(screen.getByText(`A proposal holds at most ${FILL_MAX_BRICKS} bricks, because Take into the schedule writes everything in one step that has to finish before its time limit. A year and the whole school are filled in rounds when there are more.`)).toBeTruthy();
  });

  it("says by name that a scope is over it, and only the scope that is: a class of 30 is not, the school of 260 and the class of 230 are", async () => {
    open();
    await screen.findByRole("option", { name: "7A (30 kvar)" });
    // The first class, 7A with 30 left: no notice.
    expect(screen.queryByText(/ett förslag rymmer högst/)).toBeNull();
    // The class of 230 left.
    fireEvent.change(screen.getByRole("combobox", { name: "Klass" }), { target: { value: screen.getByRole("option", { name: "8A (230 kvar)" }).getAttribute("value") } });
    expect(screen.getByRole("status").textContent).toBe(`Det är 230 brickor kvar, och ett förslag rymmer högst ${FILL_MAX_BRICKS}. Ta en klass eller en årskurs i taget.`);
    // The whole school goes in rounds: year 8's 230 in two, then year 7's 30.
    fireEvent.click(screen.getByRole("radio", { name: "Hela skolan (260 kvar)" }));
    expect(screen.getByRole("status").textContent).toBe("260 brickor går i 3 omgångar, en årskurs i taget med den högsta först. Varje omgång tas in för sig och kan ångras för sig.");
    // A year with 30 left is under it again.
    fireEvent.click(screen.getByRole("radio", { name: "En årskurs" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Årskurs" }), { target: { value: "7" } });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("describes the scope choices by the note of what Ta in takes, and by the warning when the scope is over it: a reader of the choices is told both (g577 L-7)", async () => {
    open();
    await screen.findByRole("option", { name: "7A (30 kvar)" });
    expect(screen.getByRole("radio", { name: "En klass" })).toHaveAccessibleDescription(/Ett förslag rymmer högst/);
    // The class of 230 is over the limit: the warning joins the note.
    fireEvent.change(screen.getByRole("combobox", { name: "Klass" }), { target: { value: screen.getByRole("option", { name: "8A (230 kvar)" }).getAttribute("value") } });
    expect(screen.getByRole("radio", { name: "En klass" })).toHaveAccessibleDescription(/Det är 230 brickor kvar, och ett förslag rymmer högst/);
    expect(screen.getByRole("radio", { name: "En klass" })).toHaveAccessibleDescription(/Ett förslag rymmer högst/);
    // Every scope choice is described, not only the class's.
    const radios = screen.getAllByRole("radio");
    expect(radios.length).toBeGreaterThan(1);
    for (const radio of radios) expect(radio).toHaveAccessibleDescription(/Ett förslag rymmer högst/);
  });

  it("counts what the gateway counts: a year with more left than the limit, of which a block's bricks are never laid, has fewer to lay than the limit and is not told it is over", async () => {
    // 7A and 7B are year 7. The gateway counts the bricks it can lay (cannotPlace null): FILL_MAX_BRICKS - 6 of them, with 15 more that are a block's.
    const layable = FILL_MAX_BRICKS - 6;
    const a = Math.floor(layable / 2);
    open("sv", trayOf([["g1", a, 8], ["g3", layable - a, 7]]));
    await screen.findByRole("option", { name: `7A (${a + 8} kvar)` });
    fireEvent.click(screen.getByRole("radio", { name: "En årskurs" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Årskurs" }), { target: { value: "7" } });
    expect(screen.getByRole("option", { name: `Årskurs 7 (${layable + 15} kvar)` })).toBeTruthy();
    expect(layable + 15).toBeGreaterThan(FILL_MAX_BRICKS);
    expect(screen.queryByRole("status")).toBeNull();
    // The whole school, over the limit as the tray counts and under it as the gateway counts: the same.
    fireEvent.click(screen.getByRole("radio", { name: `Hela skolan (${layable + 15} kvar)` }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says it from the first brick over: the limit itself is not over, one more is, and the number said is the one the gateway would say", async () => {
    open("sv", trayOf([["g1", FILL_MAX_BRICKS, 12]]));
    await screen.findByRole("option", { name: `7A (${FILL_MAX_BRICKS + 12} kvar)` });
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();
    open("sv", trayOf([["g1", FILL_MAX_BRICKS + 1, 12]]));
    await screen.findByRole("option", { name: `7A (${FILL_MAX_BRICKS + 13} kvar)` });
    expect(screen.getByRole("status").textContent).toBe(`Det är ${FILL_MAX_BRICKS + 1} brickor kvar, och ett förslag rymmer högst ${FILL_MAX_BRICKS}. Ta en klass eller en årskurs i taget.`);
  });

  it("says that a year is over it, and says it in English", async () => {
    const half = FILL_MAX_BRICKS - 20;
    open("en", trayOf([["g1", half], ["g3", half]]));
    await screen.findByRole("option", { name: `7A (${half} left)` });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "One year" }));
    expect(screen.getByRole("status").textContent).toBe(`${2 * half} bricks go in 2 rounds, one year at a time with the highest first. Each round is taken in on its own and can be undone on its own.`);
  });
});
