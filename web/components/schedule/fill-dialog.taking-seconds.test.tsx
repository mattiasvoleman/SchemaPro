import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { ApiError } from "@/lib/api";
import type { BoardTray } from "@/lib/board-tray";
import type { FillProposal } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * The button of Ta in says how long it has gone on, from the fifth second (g577 L-6): the hook has its own tests (fill-dialog.taking.test.tsx), and what is tested here is the button, which nothing else
 * shows: the name stays "Tar in…" for four seconds, becomes "Tar in… 5 s" at the fifth, counts on, and is "Ta in i schemat" again when the answer is in. Only the interval and the clock are faked: the
 * testing library waits with real timers.
 */

const propose = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), proposeFill: propose, applyFill: apply }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast }));

const TRAY: BoardTray = { academicYearId: "y1", bricks: [], tally: { lessons: 40, laid: 37, placedByRow: 0, left: 3 }, groups: [{ studentGroupId: "g1", left: 3 }] };
const groups = new Map([["g1", { name: "7A", gradeLevel: 7 }]]);
const subjects = new Map([["s1", { name: "Matematik" }]]);
const PROPOSAL: FillProposal = {
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: 3,
  placed: [{ key: "k1", postId: "p1", studentGroupId: "g1", subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: null, dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: "r1", noRoom: false }],
  left: [],
  moved: [],
  truncated: false,
};

/** The dialog with a proposal on it, up to the press on Ta in: the intervals made after this are the fake ones. */
async function proposed(locale: "sv" | "en", guard?: <T,>(run: () => Promise<T>) => Promise<T>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en}>
        <FillDialog open onClose={() => undefined} yearId="y1" revision={1} groupById={groups} subjectById={subjects} guard={guard} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  const name = locale === "sv" ? { option: "7A (3 kvar)", propose: /^Föreslå$/, then: /Lade 1 av 3/ } : { option: "7A (3 left)", propose: /^Propose$/, then: /Laid 1 of 3/ };
  await screen.findByRole("option", { name: name.option });
  fireEvent.click(screen.getByRole("button", { name: name.propose }));
  await screen.findByText(name.then);
}

beforeEach(() => {
  propose.mockReset().mockResolvedValue(PROPOSAL);
  apply.mockReset();
  fetchTray.mockReset().mockResolvedValue(TRAY);
  toast.success.mockReset();
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  fillPreview.set(null);
});

const tick = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

describe("the button of Ta in, while the write is on its way", () => {
  it("is called Tar in… for the first four seconds, says Tar in… 5 s at the fifth and counts on, and is Ta in i schemat when the answer is in", async () => {
    let answer!: (value: unknown) => void;
    apply.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await proposed("sv");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    fireEvent.click(screen.getByRole("button", { name: "Ta in i schemat" }));
    expect(screen.getByRole("button", { name: "Tar in…" })).toBeTruthy();
    tick(4_000);
    expect(screen.getByRole("button", { name: "Tar in…" })).toBeTruthy();
    tick(1_000);
    expect(screen.getByRole("button", { name: "Tar in… 5 s" })).toBeTruthy();
    tick(7_000);
    expect(screen.getByRole("button", { name: "Tar in… 12 s" })).toBeTruthy();
    vi.useRealTimers();
    answer({ academicYearId: "y1", versionId: "v1", laid: [{ key: "k1", lessonId: "l1", created: true, noRoom: false }] });
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: /^Tar in/ })).toBeNull();
  });

  it("says it in English too", async () => {
    apply.mockImplementation(() => new Promise(() => undefined));
    await proposed("en");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    fireEvent.click(screen.getByRole("button", { name: "Take into the schedule" }));
    tick(5_000);
    expect(screen.getByRole("button", { name: "Taking in… 5 s" })).toBeTruthy();
  });

  it("starts from nothing the next time Ta in is pressed, after a write that failed", async () => {
    let fail!: (error: unknown) => void;
    apply.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    apply.mockImplementation(() => new Promise(() => undefined));
    await proposed("sv");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    fireEvent.click(screen.getByRole("button", { name: "Ta in i schemat" }));
    tick(7_000);
    expect(screen.getByRole("button", { name: "Tar in… 7 s" })).toBeTruthy();
    vi.useRealTimers();
    fail(new ApiError(409, "Grundschemat skrivs om av en annan körning just nu.", "SCHEDULE_BUSY"));
    await screen.findByRole("alert");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    fireEvent.click(screen.getByRole("button", { name: "Ta in i schemat" }));
    tick(3_000);
    expect(screen.getByRole("button", { name: "Tar in…" })).toBeTruthy();
  });

  it("does not count the time the question to the school takes, which the reader answers at their own pace: the seconds are the write's", async () => {
    let answerTheQuestion!: () => void;
    const guard = <T,>(run: () => Promise<T>) => new Promise<T>((resolve) => (answerTheQuestion = () => resolve(run())));
    apply.mockImplementation(() => new Promise(() => undefined));
    await proposed("sv", guard);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    fireEvent.click(screen.getByRole("button", { name: "Ta in i schemat" }));
    tick(40_000);
    expect(screen.getByRole("button", { name: "Tar in…" })).toBeTruthy();
    expect(apply).not.toHaveBeenCalled();
    act(() => answerTheQuestion());
    tick(4_000);
    expect(screen.getByRole("button", { name: "Tar in…" })).toBeTruthy();
    tick(1_000);
    expect(screen.getByRole("button", { name: "Tar in… 5 s" })).toBeTruthy();
  });
});
