import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { BoardTray } from "@/lib/board-tray";
import type { FillProposal } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * More classes than the dialog names (g557): the four first are named and the rest are counted, as the constant that limits them says.
 *
 * A class that has no lunch break already (the lunch seam, class-lunch.ts). The engine refuses Generera for a class the locked lessons leave no break, whatever a fill lays,
 * and a fill that said nothing would be silent about a week that cannot be generated. The proposal carries the classes and weekdays, and the dialog says them, with that the
 * proposal does not keep the bricks away from there (a landing is refused only for a break it takes).
 */

const propose = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), proposeFill: propose }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const TRAY: BoardTray = { academicYearId: "y1", bricks: [], tally: { lessons: 40, laid: 37, placedByRow: 0, left: 3 }, groups: [{ studentGroupId: "g1", left: 3 }] };
const groups = new Map([["g1", { name: "7A", gradeLevel: 7 }]]);
const subjects = new Map([["s1", { name: "Matematik" }]]);
const brick = (key: string) => ({ key, postId: "p1", studentGroupId: "g1", subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: null });
const proposal = (over: Partial<FillProposal> = {}): FillProposal => ({
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: 1,
  placed: [{ ...brick("k1"), dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: "r1", noRoom: false }],
  left: [],
  moved: [],
  truncated: false,
  ...over,
});

async function proposed(answer: FillProposal, locale: "sv" | "en" = "sv") {
  propose.mockResolvedValue(answer);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en}>
        <FillDialog open onClose={() => undefined} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("option", { name: locale === "sv" ? "7A (3 kvar)" : "7A (3 left)" });
  fireEvent.click(screen.getByRole("button", { name: locale === "sv" ? /^Föreslå$/ : /^Propose$/ }));
}

beforeEach(() => {
  propose.mockReset();
  fetchTray.mockReset().mockResolvedValue(TRAY);
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("a proposal for a school where more than four classes have no lunch break already", () => {
  const classes = ["7A", "7B", "7C", "8A", "8B", "9A"].map((className) => ({ className, dayOfWeek: 1 }));

  it("names four and counts the rest", async () => {
    await proposed(proposal({ classesWithoutBreak: classes }));
    expect(await screen.findByText(/åt 7A \(Måndag\), 7B \(Måndag\), 7C \(Måndag\), 8A \(Måndag\) och 2 till\. Generera lägger inte om/)).toBeTruthy();
  });

  it("says it in English", async () => {
    await proposed(proposal({ classesWithoutBreak: classes }), "en");
    expect(await screen.findByText(/for 7A \(Monday\), 7B \(Monday\), 7C \(Monday\), 8A \(Monday\) and 2 more\. Generera does not lay/)).toBeTruthy();
  });

  it("counts nothing when four or fewer are named", async () => {
    await proposed(proposal({ classesWithoutBreak: classes.slice(0, 4) }));
    expect(await screen.findByText(/åt 7A \(Måndag\), 7B \(Måndag\), 7C \(Måndag\), 8A \(Måndag\)\. Generera lägger inte om/)).toBeTruthy();
  });
});
