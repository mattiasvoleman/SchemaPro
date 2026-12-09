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

describe("a proposal for a school where a class has no lunch break already", () => {
  it("says which classes and which days, and that Generera does not lay the week again whatever the proposal lays", async () => {
    await proposed(proposal({ classesWithoutBreak: [{ className: "7A", dayOfWeek: 1 }, { className: "7B", dayOfWeek: 3 }] }));
    expect(await screen.findByText("Redan före förslaget lämnar de låsta lektionerna inte någon lunchrast åt 7A (Måndag), 7B (Onsdag). Generera lägger inte om veckan så länge det är så, vad förslaget än lägger, och förslaget håller inte brickorna borta därifrån.")).toBeTruthy();
  });

  it("says the part of the läsår a class has no break in, when the school has parts (E7a, lunchdomaren och datum)", async () => {
    await proposed(proposal({ classesWithoutBreak: [{ className: "7A", dayOfWeek: 1, periodFrom: "2026-08-17", periodTo: "2026-11-06" }, { className: "7B", dayOfWeek: 3 }] }));
    expect(await screen.findByText(/lunchrast åt 7A \(Måndag 2026-08-17–2026-11-06\), 7B \(Onsdag\)\./)).toBeTruthy();
  });

  it("says what took part beside the lessons when the class's own hours did, and says nothing more for a class whose lessons took it alone (g662 L-2)", async () => {
    await proposed(
      proposal({ classesWithoutBreak: [{ className: "7A", dayOfWeek: 1, also: "closed" }, { className: "7B", dayOfWeek: 3, also: "closed_declared_served" }, { className: "7C", dayOfWeek: 2 }] }),
    );
    expect(await screen.findByText(/lunchrast åt 7A \(Måndag, med klassens stängda timmar\), 7B \(Onsdag, med klassens stängda timmar, ramtiden och sittningarna\), 7C \(Tisdag\)\./)).toBeTruthy();
    cleanup();
    await proposed(proposal({ classesWithoutBreak: [{ className: "7A", dayOfWeek: 1, also: "declared_served" }] }), "en");
    expect(await screen.findByText(/lunch break for 7A \(Monday, with the frame time and the sittings\)\./)).toBeTruthy();
  });

  it("says it in English", async () => {
    await proposed(proposal({ classesWithoutBreak: [{ className: "7A", dayOfWeek: 1 }] }), "en");
    expect(await screen.findByText("Already before the proposal, the locked lessons leave no lunch break for 7A (Monday). Generera does not lay the week again as long as that is so, whatever the proposal lays, and the proposal does not keep the bricks away from there.")).toBeTruthy();
  });

  it("says nothing when no class lacks a break, and nothing for a gateway that does not say", async () => {
    await proposed(proposal({ classesWithoutBreak: [] }));
    await screen.findByText(/Lade 1 av 1|fick en tid/);
    expect(screen.queryByText(/lunchrast åt/)).toBeNull();
    cleanup();
    await proposed(proposal());
    await screen.findByText(/Lade 1 av 1|fick en tid/);
    expect(screen.queryByText(/lunchrast åt/)).toBeNull();
  });
});
