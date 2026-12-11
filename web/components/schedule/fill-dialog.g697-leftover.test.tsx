import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { BoardTray } from "@/lib/board-tray";
import { ASK_MAX_BRICKS, FILL_MAX_BRICKS, type AskAnswer, type FillProposal } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import sv from "@/messages/sv.json";

/*
 * g697: a class of more bricks than a question holds (ASK_MAX_BRICKS) but not more than a proposal holds (FILL_MAX_BRICKS), which since E7c is a proposal at all (before it, over 80 was
 * rounds, and rounds were never over what a question holds). The proposal leaves something over, and the page offers "Fråga om bara det som blev över": the gateway answers a question
 * about that selection 400 BOARD_FILL_ASK_TOO_MANY, as it does the main question's button, which is off for the same selection.
 */

const propose = vi.hoisted(() => vi.fn());
const ask = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), dismiss: vi.fn(), loading: vi.fn() }));
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), proposeFill: propose, askEngine: ask }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast }));

const trayOf = (layable: number): BoardTray => {
  const bricks = Array.from({ length: layable }, (_, index) => ({ studentGroupId: "g1", lessonId: null, postId: `p${index}`, cannotPlace: null })) as unknown as BoardTray["bricks"];
  return { academicYearId: "y1", bricks, tally: { lessons: 300, laid: 300 - layable, placedByRow: 0, left: layable }, groups: [{ studentGroupId: "g1", left: layable }] };
};
const groups = new Map([["g1", { name: "7A", gradeLevel: 7 }]]);
const subjects = new Map([["s1", { name: "Matematik" }]]);
const brick = (key: string) => ({ key, postId: "p1", studentGroupId: "g1", subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: null });
const FILL: FillProposal = {
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: ASK_MAX_BRICKS + 20,
  placed: [{ ...brick("k1"), dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: true }],
  left: [{ ...brick("k2"), reason: "JUDGE" }],
  moved: [],
  truncated: false,
};

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  propose.mockReset().mockResolvedValue(FILL);
  ask.mockReset().mockResolvedValue({} as AskAnswer);
  fetchTray.mockReset().mockResolvedValue(trayOf(ASK_MAX_BRICKS + 20));
  for (const fn of Object.values(toast)) fn.mockReset();
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("g697: the question about what a proposal left over, for a class over what a question holds", () => {
  it("is not offered as an enabled button when the selection is over what a question holds (the gateway would refuse it)", async () => {
    expect(ASK_MAX_BRICKS + 20).toBeLessThanOrEqual(FILL_MAX_BRICKS);
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="sv" messages={sv}>
          <FillDialog open onClose={() => undefined} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("option", { name: `7A (${ASK_MAX_BRICKS + 20} kvar)` });
    // The main question's button is off for it, with the sentence.
    expect((screen.getByRole("button", { name: /^Fråga motorn$/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findByText(/Lade 1 av/);
    const left = screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ }) as HTMLButtonElement;
    expect(left.disabled).toBe(true);
  });
});
