import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { ApiError } from "@/lib/api";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import type { PossibleTimes, RoomChoice } from "@/lib/possible-times";
import { TrayPanel } from "./tray";
import sv from "@/messages/sv.json";

/*
 * Gör plats for a brick, when its code does not arrive: the list of proposals is fetched at the first press (a tab left open over a deploy has lost
 * the chunk), and the failure is said, the form stays as it was, and the next press fetches again (useLazyModule, as the board's own dialogs do).
 */

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post } }));
vi.mock("sonner", () => ({ toast }));

const chunk = vi.hoisted(() => ({ fail: true }));
vi.mock("./swap-dialog", async () => {
  if (chunk.fail) throw new Error("Failed to load chunk swap-dialog");
  const { createElement } = await import("react");
  return { SwapProposals: () => createElement("div", { "data-testid": "proposals" }) };
});

const brick: TrayBrick = {
  postId: "p1",
  nth: 1,
  partKey: "0123456789abcdef",
  lessonId: null,
  studentGroupId: "g1",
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
};
const TRAY: BoardTray = { academicYearId: "y1", bricks: [brick], tally: { lessons: 1, laid: 0, placedByRow: 0, left: 1 }, groups: [{ studentGroupId: "g1", left: 1 }] };
const room = (over: Partial<RoomChoice> & { roomId: string; name: string }): RoomChoice => ({
  capacity: 30, needed: 25, state: "FREE", tooSmall: false, typeOk: true, sameTypeAsOwn: true, allowed: true, lockedOut: false, lockLeavesNone: false, current: false, shared: false, rank: null, occupant: null, occupants: 0, closedBy: null, closedParams: {}, ...over,
});
const ROOMS = { academicYearId: "y1", lessonId: null, className: "7A", subjectName: "Matematik", dayOfWeek: 2, startMinutes: 540, endMinutes: 600, rooms: [room({ roomId: "r1", name: "Sal 101", rank: 1 })] };
const TIMES = { academicYearId: "y1", subject: { lessonId: null, className: "7A", subjectName: "Matematik", minutes: 60, lessonIds: [], isLocked: false, unplaced: true, current: null }, stepMinutes: 5, options: [], days: [], blockers: {} } as unknown as PossibleTimes;

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  toast.error.mockReset();
  chunk.fail = true;
  get.mockResolvedValue(TRAY);
  post.mockImplementation(async (path: string) => {
    if (path === "/api/v1/master-lessons/possible-times") return TIMES;
    if (path === "/api/v1/master-lessons/room-choices") return ROOMS;
    if (path === "/api/v1/board-tray/lay") throw new ApiError(409, "Läraren har en annan lektion.", "MASTER_LESSON_REFUSED", { reason: "TEACHER", reasons: "TEACHER" });
    throw new Error(`no route ${path}`);
  });
});
afterEach(cleanup);

describe("Gör plats for a brick when its code does not arrive", () => {
  it("says so, leaves the form as it was, and fetches again at the next press", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NextIntlClientProvider locale="sv" messages={sv as never}>
          <TrayPanel yearId="y1" revision={1} groupById={new Map([["g1", { name: "7A" }]])} subjectById={new Map([["s1", { name: "Matematik" }]])} teacherById={new Map()} writable onSwapped={vi.fn()} onClose={vi.fn()} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("list");
    fireEvent.click(screen.getByRole("button", { name: /^Lägg Matematik 7A/ }));
    fireEvent.change(screen.getByRole("combobox", { name: "Dag" }), { target: { value: "2" } });
    fireEvent.change(screen.getByRole("textbox", { name: /Start/ }), { target: { value: "09:00" } });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Sal" })).toHaveValue("r1"));
    fireEvent.click(screen.getByRole("button", { name: "Lägg" }));
    fireEvent.click(await screen.findByRole("button", { name: "Gör plats för den här tiden" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Förslagen kunde inte hämtas."));
    expect(screen.queryByTestId("proposals")).not.toBeInTheDocument();
    // The form and the refusal are as they were, and the button to ask again is there.
    expect(screen.getByRole("form", { name: "Lägg Matematik 7A, ingen lärare, 60 min" })).toBeInTheDocument();
    chunk.fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för den här tiden" }));
    expect(await screen.findByTestId("proposals")).toBeInTheDocument();
  });
});
