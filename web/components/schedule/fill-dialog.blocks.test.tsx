import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import type { FillProposal, FillRequest } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import sv from "@/messages/sv.json";

/*
 * PARALLEL BLOCKS IN THE DIALOG (E7c): a block's cards count among what can be laid when every brick of the block is in the scope, and the proposal that holds them offers no
 * question to the engine about what was left over, which could not hold a card in its place.
 */

const propose = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), proposeFill: propose }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const brick = (group: string, nth: number, over: Partial<TrayBrick> = {}): TrayBrick => ({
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
  blockId: null,
  cannotPlace: null,
  possibleTimes: null,
  ...over,
});
/** One card of block x: a brick of each of the language groups. */
const card = (): TrayBrick[] => [brick("sp", 1, { blockId: "x", cannotPlace: "BLOCK", card: 0 }), brick("ty", 1, { blockId: "x", cannotPlace: "BLOCK", card: 0 })];
const groups = new Map([
  ["7a", { name: "7A", gradeLevel: 7 }],
  ["sp", { name: "Spanska 7", gradeLevel: 7 }],
  ["ty", { name: "Tyska 7", gradeLevel: 7 }],
]);
let tray: TrayBrick[];
const trayOf = (bricks: TrayBrick[]): BoardTray => {
  const left = new Map<string, number>();
  for (const entry of bricks) left.set(entry.studentGroupId, (left.get(entry.studentGroupId) ?? 0) + 1);
  return { academicYearId: "y1", bricks, tally: { lessons: bricks.length, laid: 0, placedByRow: 0, left: bricks.length }, groups: [...left].map(([studentGroupId, count]) => ({ studentGroupId, left: count })) };
};

const proposalOf = (request: FillRequest): FillProposal => ({
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: 3,
  placed: ["sp", "ty"].map((group) => ({ key: `post-${group}.1`, postId: `post-${group}`, studentGroupId: group, subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: null, dayOfWeek: 1, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: false, blockId: "x" })),
  left: [{ key: "post-7a.1", postId: "post-7a", studentGroupId: "7a", subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: null, reason: "NO_FREE_START" }],
  moved: [],
  truncated: false,
});

function view() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <FillDialog open onClose={vi.fn()} onApplied={vi.fn()} yearId="y1" revision={1} groupById={groups} subjectById={new Map([["s1", { name: "Språk" }]])} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  tray = [brick("7a", 1), ...card()];
  fetchTray.mockReset().mockImplementation(async () => trayOf(tray));
  propose.mockReset().mockImplementation(async (request: FillRequest) => proposalOf(request));
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

const CARDS = "Parallella block läggs som kort: en lektion för varje del i samma tid, och hela blocket eller inget av det.";

describe("parallel blocks in the dialog (E7c)", () => {
  it("says a year and the school lay the block's cards, and one class does not", async () => {
    view();
    fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
    expect(screen.getByText(CARDS)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "En klass" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Klass" }), { target: { value: "sp" } });
    // Spanish alone is half a block: nothing of it is laid for one group.
    expect(screen.queryByText(CARDS)).toBeNull();
  });

  it("offers no question about what was left over when the proposal holds a block's cards", async () => {
    view();
    fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
    fireEvent.click(screen.getByRole("button", { name: "Föreslå" }));
    await screen.findByRole("button", { name: "Ta in i schemat" });
    expect(screen.queryByRole("button", { name: "Fråga om bara det som blev över" })).toBeNull();
  });

  it("offers it when no card is among what was laid", async () => {
    propose.mockReset().mockImplementation(async (request: FillRequest) => ({ ...proposalOf(request), placed: proposalOf(request).placed.map(({ blockId: _block, ...entry }) => entry) }));
    view();
    fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
    fireEvent.click(screen.getByRole("button", { name: "Föreslå" }));
    await screen.findByRole("button", { name: "Ta in i schemat" });
    expect(screen.getByRole("button", { name: "Fråga om bara det som blev över" })).toBeTruthy();
  });

  it("counts what the engine is asked about and not the cards: 60 single bricks and 40 card bricks are 60 against its 80, and the question is open", async () => {
    tray = [
      ...Array.from({ length: 60 }, (_, at) => brick("7a", at + 1)),
      ...Array.from({ length: 20 }, (_, at) => [brick("sp", at + 1, { blockId: "x", cannotPlace: "BLOCK", card: at }), brick("ty", at + 1, { blockId: "x", cannotPlace: "BLOCK", card: at })]).flat(),
    ];
    view();
    fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
    expect((screen.getByRole("button", { name: /^Fråga motorn/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/en fråga till motorn rymmer högst 80/)).toBeNull();
  });

  it("still closes the question when the bricks the engine is asked about are over its 80, cards or not", async () => {
    tray = [...Array.from({ length: 81 }, (_, at) => brick("7a", at + 1)), ...card()];
    view();
    fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
    expect((screen.getByRole("button", { name: /^Fråga motorn/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
