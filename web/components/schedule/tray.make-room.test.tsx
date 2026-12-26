import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { ApiError } from "@/lib/api";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import type { PossibleTimes, RoomChoice } from "@/lib/possible-times";
import { TrayHead, TrayPanel } from "./tray";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * GÖR PLATS FÖR EN BRICKA (E5a) in Att lägga: a lay the judge refuses offers Gör plats for the time in the fields, the list of proposals asks for the
 * brick in the room the form held, and an apply lays the brick in the same request. The gateway searches, judges and writes; these tests hold what
 * the page asks and sends.
 */

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post } }));
vi.mock("sonner", () => ({ toast }));

const brick = (over: Partial<TrayBrick> = {}): TrayBrick => ({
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
  ...over,
});
const TRAY: BoardTray = {
  academicYearId: "y1",
  bricks: [
    brick(),
    brick({ nth: 2 }),
    brick({ postId: "p2", studentGroupId: "g2", subjectId: "s2", teacherId: "t2", minutes: 45, recurrence: "ODD_WEEKS", lessonId: "l9", partKey: "aaaaaaaaaaaaaaaa" }),
    brick({ postId: "p3", studentGroupId: "g2", subjectId: "s2", teacherId: null, cannotPlace: "NO_TEACHER", partKey: "bbbbbbbbbbbbbbbb" }),
    brick({ postId: "p4", studentGroupId: "g1", subjectId: "s2", blockId: "b1", cannotPlace: "BLOCK", partKey: "cccccccccccccccc" }),
  ],
  tally: { lessons: 40, laid: 35, placedByRow: 0, left: 5 },
  groups: [{ studentGroupId: "g2", left: 2 }, { studentGroupId: "g1", left: 3 }, { studentGroupId: "g3", left: 0 }],
};

const groups = new Map([["g1", { name: "7A" }], ["g2", { name: "7B" }], ["g3", { name: "8A" }]]);
const subjects = new Map([["s1", { name: "Matematik" }], ["s2", { name: "Svenska" }]]);
const teachers = new Map([["t1", { firstName: "Anna", lastName: "Ek" }], ["t2", { firstName: "Bo", lastName: "Lind" }]]);

const room = (over: Partial<RoomChoice> & { roomId: string; name: string }): RoomChoice => ({
  capacity: 30,
  needed: 25,
  state: "FREE",
  tooSmall: false,
  typeOk: true,
  sameTypeAsOwn: true,
  allowed: true,
  lockedOut: false,
  lockLeavesNone: false,
  current: false,
  shared: false,
  rank: null,
  occupant: null,
  occupants: 0,
  closedBy: null,
  closedParams: {},
  ...over,
});
const ROOMS = {
  academicYearId: "y1",
  lessonId: null,
  className: "7A",
  subjectName: "Matematik",
  dayOfWeek: 2,
  startMinutes: 540,
  endMinutes: 600,
  rooms: [room({ roomId: "r1", name: "Sal 101", rank: 1 }), room({ roomId: "r2", name: "Sal 102", rank: 2 }), room({ roomId: "r3", name: "Liten sal", tooSmall: true, allowed: false })],
};
const option = (rank: number, dayOfWeek: number, startMinutes: number) => ({
  rank,
  dayOfWeek,
  startMinutes,
  endMinutes: startMinutes + 60,
  lessons: [],
  roomChanged: false,
  costs: [],
  wishes: { met: 0, avoided: 0 },
  score: 0,
});
const TIMES = {
  academicYearId: "y1",
  subject: { lessonId: null, className: "7A", subjectName: "Matematik", minutes: 60, lessonIds: [], isLocked: false, unplaced: true, current: null },
  stepMinutes: 5,
  options: [option(1, 2, 540), option(2, 4, 600)],
  days: [],
  blockers: {},
} as unknown as PossibleTimes;


const SLOT = { dayOfWeek: 2, startMinutes: 540, endMinutes: 600 };
const PROPOSAL = {
  id: "p-brick",
  kind: "MAKE_ROOM",
  moves: [{ lessonId: "l-b", from: SLOT, to: { dayOfWeek: 4, startMinutes: 540, endMinutes: 600 } }],
  parallels: [],
  external: [],
  hard: ["CLASH"],
  soft: [{ code: "MOVED_LESSONS", unit: "LESSONS", before: 0, after: 1, delta: 1 }],
  lessons: [{ id: "l-b", subjectName: "Kemi", groupName: "7B", teacherId: null, coTeacherId: null, roomId: "r1", isLocked: false }],
  removedCalendarLessons: 0,
  levels: { "l-b": 1 },
  depth: 1,
  lay: { lessonId: null, subjectName: "Matematik", groupName: "7A", teacherId: "t1", coTeacherId: null, roomId: "r2", slot: SLOT },
};
const SUGGESTION = {
  lessonId: "",
  academicYearId: "y1",
  unit: { lessonIds: [], links: [] },
  selectedLocked: false,
  proposals: [PROPOSAL],
  makeRoom: { target: SLOT, blockers: [{ lessonIds: ["l-b"], subjectName: "Kemi", groupName: "7B", isLocked: false }], depth: 3, landingsCut: false },
  stats: { partners: 1, candidates: 1, judged: 1, refused: 0, truncated: false, chainsCut: false, elapsedMs: 5, phasesMs: { read: 1, index: 1, warm: 1, search: 1 } },
};

/** The gateway's routes: the tray, the times, the rooms, the lay (refused as the judge refuses a time that is taken), Gör plats and its apply. */
function gateway(over: { lay?: (body: Record<string, unknown>) => unknown } = {}) {
  get.mockImplementation(async () => TRAY);
  post.mockImplementation(async (path: string, body: Record<string, unknown>) => {
    if (path === "/api/v1/master-lessons/possible-times") return TIMES;
    if (path === "/api/v1/master-lessons/room-choices") return ROOMS;
    if (path === "/api/v1/board-tray/lay") {
      if (over.lay) return over.lay(body);
      throw new ApiError(409, "Läraren har en annan lektion.", "MASTER_LESSON_REFUSED", { reason: "TEACHER", reasons: "TEACHER" });
    }
    if (path === "/api/v1/swaps/suggest") return SUGGESTION;
    if (path === "/api/v1/swaps/apply") {
      return { propagatedLessons: 0, removedCalendarLessons: 0, versionId: "v1", undo: [], laid: { lesson: { id: "n1", dayOfWeek: 2, startTime: "09:00", endTime: "10:00", roomId: "r2" }, noRoom: false } };
    }
    throw new Error(`no route ${path}`);
  });
}

function show(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const view = render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        {ui}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { view, invalidate };
}
const panel = (over: Partial<React.ComponentProps<typeof TrayPanel>> = {}) =>
  show(<TrayPanel yearId="y1" revision={1} groupById={groups} subjectById={subjects} teacherById={teachers} writable onSwapped={vi.fn()} onClose={vi.fn()} {...over} />);

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(cleanup);

/** Opens the form of the first brick (Matematik 7A), puts it on Tisdag 09:00 and presses Lägg: the gateway refuses it. */
async function refusedAt(setup: () => void = () => gateway(), over: Partial<React.ComponentProps<typeof TrayPanel>> = {}) {
  setup();
  const shown = panel(over);
  await screen.findByRole("list");
  fireEvent.click(screen.getAllByRole("button", { name: /^Lägg Matematik 7A/ })[0]!);
  fireEvent.change(screen.getByRole("combobox", { name: "Dag" }), { target: { value: "2" } });
  fireEvent.change(screen.getByRole("textbox", { name: /Start/ }), { target: { value: "09:00" } });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Sal" })).toHaveValue("r1"));
  fireEvent.click(screen.getByRole("button", { name: "Lägg" }));
  await screen.findByRole("alert");
  return shown;
}

describe("Gör plats for a brick, from a lay the judge refused", () => {
  it("is offered for a time the judge refuses, and not for a room that does not suit or a brick that cannot be laid alone", async () => {
    await refusedAt();
    expect(screen.getByRole("button", { name: "Gör plats för den här tiden" })).toBeInTheDocument();
    cleanup();
    await refusedAt(() =>
      gateway({
        lay: () => {
          throw new ApiError(409, "x", "BOARD_ROOM_NOT_ALLOWED", { roomId: "r1", reason: "SEATS" });
        },
      }),
    );
    expect(screen.queryByRole("button", { name: "Gör plats för den här tiden" })).toBeNull();
  });

  it("asks the gateway what has to move for the brick, in the time and the room the form held, and lets another room be given", async () => {
    await refusedAt();
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för den här tiden" }));
    await screen.findByText("1 förslag, de bästa först");
    const asked = post.mock.calls.find((call) => call[0] === "/api/v1/swaps/suggest")![1] as Record<string, unknown>;
    expect(asked["makeRoom"]).toEqual({ dayOfWeek: 2, startTime: "09:00", otherRooms: true });
    expect(asked["brick"]).toMatchObject({ studentGroupId: "g1", subjectId: "s1", teacherId: "t1", minutes: 60, roomId: "r1" });
    expect(asked).not.toHaveProperty("lessonId");
    // Where the brick is laid and in which room, by the room's name, and what has to go.
    expect(screen.getByText("läggs Tisdag 09:00–10:00, i Sal 102")).toBeInTheDocument();
    const [card] = screen.getAllByRole("listitem").filter((li) => li.getAttribute("data-swap-proposal") === "MAKE_ROOM");
    expect(card!.textContent).toContain("Kemi 7B");
  });

  it("says so when the schemaläggare chose Utan sal, so that the gateway gives the brick no room (E19), and says nothing of it when no room was chosen", async () => {
    await refusedAt();
    // Chosen *Utan sal*, and refused again: the question carries it, and the brick is asked with no room.
    fireEvent.change(screen.getByRole("combobox", { name: "Sal" }), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Lägg" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för den här tiden" }));
    await screen.findByText("1 förslag, de bästa först");
    const asked = post.mock.calls.filter((call) => call[0] === "/api/v1/swaps/suggest").at(-1)![1] as Record<string, unknown>;
    expect(asked["makeRoom"]).toEqual({ dayOfWeek: 2, startTime: "09:00", otherRooms: true, keepRoomless: true });
    expect(asked["brick"]).not.toHaveProperty("roomId");
  });

  it("applies the moves and the lay in one request, then reads the tray again and closes the form", async () => {
    const { invalidate } = await refusedAt();
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för den här tiden" }));
    await screen.findByText("1 förslag, de bästa först");
    fireEvent.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(post.mock.calls.some((call) => call[0] === "/api/v1/swaps/apply")).toBe(true));
    const sent = post.mock.calls.find((call) => call[0] === "/api/v1/swaps/apply")![1] as Record<string, unknown>;
    expect(sent["forBrick"]).toBe(true);
    expect(sent).not.toHaveProperty("lessonId");
    expect(sent["lay"]).toMatchObject({ academicYearId: "y1", postId: "p1", partKey: "0123456789abcdef", dayOfWeek: 2, startTime: "09:00", roomId: "r2" });
    expect(sent["moves"]).toEqual([{ lessonId: "l-b", from: { dayOfWeek: 2, startTime: "09:00", endTime: "10:00" }, to: { dayOfWeek: 4, startTime: "09:00", endTime: "10:00" } }]);
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["boardTray"] });
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it("tells the page that lessons moved under it once the apply has gone through, and not before or when it is refused, so that its stack of earlier steps goes (g526 L-3)", async () => {
    const onSwapped = vi.fn();
    await refusedAt(() => gateway(), { onSwapped });
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för den här tiden" }));
    await screen.findByText("1 förslag, de bästa först");
    expect(onSwapped).not.toHaveBeenCalled();
    // Refused as stale: nothing moved, and the page's stack stays.
    const before = post.getMockImplementation()!;
    post.mockImplementation(async (path: string, body: Record<string, unknown>) => {
      if (path === "/api/v1/swaps/apply") throw new ApiError(409, "stale", "SWAP_STALE");
      return before(path, body);
    });
    fireEvent.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(onSwapped).not.toHaveBeenCalled();
    // Gone through: the lessons moved, once.
    post.mockImplementation(before);
    fireEvent.click(await screen.findByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(onSwapped).toHaveBeenCalledTimes(1));
  });

  it("takes the list away when the reader changes the time, the day or the room it was asked for, and closes it from its own button", async () => {
    await refusedAt();
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för den här tiden" }));
    await screen.findByText("1 förslag, de bästa först");
    fireEvent.change(screen.getByRole("textbox", { name: /Start/ }), { target: { value: "10:00" } });
    expect(screen.queryByText("1 förslag, de bästa först")).toBeNull();
    // Asked again, it is the list of the new time.
    await waitFor(() => expect(screen.getByRole("button", { name: "Lägg" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Lägg" }));
    fireEvent.click(await screen.findByRole("button", { name: "Gör plats för den här tiden" }));
    await screen.findByText("1 förslag, de bästa först");
    fireEvent.click(screen.getByRole("button", { name: "Stäng förslagen" }));
    expect(screen.queryByText("1 förslag, de bästa först")).toBeNull();
    expect(screen.getByRole("form", { name: "Lägg Matematik 7A, Anna Ek, 60 min" })).toBeInTheDocument();
  });
  // The list was asked for the day, the clock and the room the fields held; each of the three that changes takes it away (the clock is held by the test above).
  it.each([
    ["the day", () => fireEvent.change(screen.getByRole("combobox", { name: "Dag" }), { target: { value: "3" } })],
    ["the room", () => fireEvent.change(screen.getByRole("combobox", { name: "Sal" }), { target: { value: "r2" } })],
  ])("takes the list away when the reader changes %s it was asked for (g526)", async (_what, change) => {
    await refusedAt();
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för den här tiden" }));
    await screen.findByText("1 förslag, de bästa först");
    change();
    expect(screen.queryByText("1 förslag, de bästa först")).toBeNull();
    expect(screen.getByRole("form", { name: "Lägg Matematik 7A, Anna Ek, 60 min" })).toBeInTheDocument();
  });
  it("a part that has changed since the form opened is refused as the tray's own lay is: the tray is read again and the form closes, and the list is not asked again; nothing moved, so the page's stack of earlier steps stays (g526, g532)", async () => {
    const onSwapped = vi.fn();
    const { invalidate } = await refusedAt(
      () => {
        gateway();
        const was = post.getMockImplementation()!;
        post.mockImplementation(async (path: string, body: Record<string, unknown>) => {
          if (path === "/api/v1/swaps/apply") throw new ApiError(409, "Delen har ändrats sedan du öppnade den.", "REQUIREMENT_PLACEMENTS_STALE", {});
          return was(path, body);
        });
      },
      { onSwapped },
    );
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för den här tiden" }));
    await screen.findByText("1 förslag, de bästa först");
    fireEvent.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["boardTray"] });
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Någon annan har lagt eller ändrat lektioner"));
    expect(post.mock.calls.filter((call) => call[0] === "/api/v1/swaps/suggest")).toHaveLength(1);
    // The apply was rolled back whole: no lesson moved under the page, and its stack of earlier steps is not emptied for it.
    expect(onSwapped).not.toHaveBeenCalled();
  });
});

describe("Gör plats for a brick, then Ångra on its toast", () => {
  it("asks the panel's question before published lessons somebody has worked on are taken, and restores with the count when it is accepted", async () => {
    // The restore is asked first without a count, refused with the hand work it would take, and then sent with it.
    let restores = 0;
    await refusedAt(() => {
      gateway();
      const before = post.getMockImplementation()!;
      post.mockImplementation(async (path: string, body: Record<string, unknown>) => {
        if (path === "/api/v1/swaps/apply") return { ...((await before(path, body)) as object), after: "f".repeat(32) };
        if (path === "/api/v1/schedule-versions/v1/restore") {
          restores += 1;
          if (restores === 1) throw new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 1, moved: 0, handChanged: 4 });
          return { restoredLessons: 3, safetyVersionId: "v2" };
        }
        return before(path, body);
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för den här tiden" }));
    await screen.findByText("1 förslag, de bästa först");
    fireEvent.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    const options = toast.success.mock.calls[0]![1] as { action: { onClick: () => void } };
    options.action.onClick();
    fireEvent.click(await screen.findByRole("button", { name: sv.timetable.versionRestoreHandWorkConfirm }));
    await waitFor(() => expect(restores).toBe(2));
    expect(post).toHaveBeenLastCalledWith("/api/v1/schedule-versions/v1/restore", { confirmHandChanged: 4, expectedState: "f".repeat(32) });
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect(toast.error).not.toHaveBeenCalled();
  });
});
