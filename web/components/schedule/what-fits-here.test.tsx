import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { ApiError } from "@/lib/api";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import type { FitAnswer, WhatFits } from "@/lib/what-fits";
import { WhatFitsHere } from "./what-fits-here";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * VAD KAN LIGGA HÄR in the board's dialog for a click on empty time (E19): nothing is asked until the door is opened; the bricks of Att lägga are asked
 * about once for each part; the ones that fit come in the order the gateway gave, each with its room or the words that it has none; one is laid in the room
 * the answer says, through the page's own guard; and what does not fit says why.
 */
const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post } }));
vi.mock("sonner", () => ({ toast }));

const brick = (over: Partial<TrayBrick> & { postId: string; partKey: string }): TrayBrick => ({
  nth: 1,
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
const MATH = brick({ postId: "p1", partKey: "k1" });
const MATH_AGAIN = brick({ postId: "p1", partKey: "k1", nth: 2 });
const SWEDISH = brick({ postId: "p2", partKey: "k2", subjectId: "s2", studentGroupId: "g2" });
const PARKED = brick({ postId: "p3", partKey: "k3", lessonId: "l9", subjectId: "s3", studentGroupId: "g3" });
const BLOCKED = brick({ postId: "p4", partKey: "k4", subjectId: "s4", cannotPlace: "BLOCK" });
const TRAY: BoardTray = {
  academicYearId: "y1",
  bricks: [MATH, MATH_AGAIN, SWEDISH, BLOCKED, PARKED],
  tally: { lessons: 9, laid: 4, placedByRow: 0, left: 5 },
  groups: [],
};

const fit = (over: Partial<FitAnswer> & { index: number }): FitAnswer => ({ lessonId: null, className: "7A", subjectName: "X", minutes: 60, answer: "FREE", rank: null, ...over });
// The candidates are the distinct parts: Matematik, Svenska, then the parked lesson (the stalled one has no brick of its own).
const ANSWER: WhatFits = {
  academicYearId: "y1",
  dayOfWeek: 2,
  startMinutes: 570,
  answers: [
    fit({ index: 0, answer: "FREE", rank: 2, lessons: [{ lessonId: "", roomId: null, startMinutes: 570, endMinutes: 630 }], roomless: true }),
    fit({ index: 1, answer: "FREE", rank: 1, lessons: [{ lessonId: "", roomId: "r2", startMinutes: 570, endMinutes: 630 }], roomless: false }),
    fit({ index: 2, answer: "IN_THE_WAY", blockerId: "b1" }),
  ],
  fits: [1, 0],
  blockers: { b1: { lessonId: "b1", className: "8C", subjectName: "Engelska", dayOfWeek: 2, startMinutes: 540, endMinutes: 600, isLocked: false } },
  stats: { candidates: 3, judged: 2, refused: 0, truncated: false, elapsedMs: 5 },
};

const NAMES = {
  subjectName: (id: string) => ({ s1: "Matematik", s2: "Svenska", s3: "Engelska" })[id] ?? id,
  groupName: (id: string) => ({ g1: "7A", g2: "7B", g3: "7C" })[id] ?? id,
  roomName: (id: string) => ({ r2: "Sal 102" })[id] ?? null,
};

function gateway(options: { answer?: WhatFits; lay?: () => unknown } = {}) {
  get.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/board-tray")) return TRAY;
    throw new Error(`no route ${path}`);
  });
  post.mockImplementation(async (path: string) => {
    if (path === "/api/v1/master-lessons/what-fits-here") return options.answer ?? ANSWER;
    if (path === "/api/v1/board-tray/lay") return (options.lay ?? (() => ({ lesson: { id: "n1", dayOfWeek: 2, startTime: "09:30", endTime: "10:30", roomId: "r2" }, noRoom: false })))();
    throw new Error(`no route ${path}`);
  });
}

function show(props: Partial<React.ComponentProps<typeof WhatFitsHere>> = {}, locale: "sv" | "en" = "sv") {
  const onLaid = vi.fn();
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale={locale} messages={(locale === "sv" ? sv : en) as never} timeZone="Europe/Stockholm">
        <WhatFitsHere yearId="y1" revision={1} dayOfWeek={2} startTime="09:30" onLaid={onLaid} {...NAMES} {...props} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { view, onLaid };
}
const ask = () => fireEvent.click(screen.getByRole("button", { name: "Fråga" }));
const asked = () => post.mock.calls.filter(([path]) => path === "/api/v1/master-lessons/what-fits-here");

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  gateway();
});
afterEach(cleanup);

describe("Vad kan ligga här?", () => {
  it("asks nothing until the door is opened, then asks about each part once with the day and the clock the fields say", async () => {
    show();
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    ask();
    await screen.findByText("Matematik 7A");
    expect(asked()).toHaveLength(1);
    const [, body] = asked()[0]!;
    expect(body).toMatchObject({ academicYearId: "y1", dayOfWeek: 2, startTime: "09:30" });
    // Matematik and its second brick are one part, a block's brick is not asked, and a lesson on the parking is asked as the lesson it is.
    expect(body.candidates).toHaveLength(3);
    expect(body.candidates[0]).toMatchObject({ brick: { subjectId: "s1", studentGroupId: "g1", minutes: 60 } });
    expect(body.candidates[1]).toMatchObject({ brick: { subjectId: "s2" } });
    expect(body.candidates[2]).toEqual({ lessonId: "l9" });
  });

  it("lists the bricks that fit in the gateway's order, with the room each would have, and says in words that one would have none", async () => {
    show();
    ask();
    const list = await screen.findByRole("list", { name: "2 brickor får plats" });
    const rows = within(list).getAllByRole("listitem");
    // Svenska 7B (index 1) has a free room and comes first; Matematik 7A would have none.
    expect(rows[0]).toHaveTextContent("Svenska 7B");
    expect(rows[0]).toHaveTextContent("sal Sal 102");
    expect(rows[1]).toHaveTextContent("Matematik 7A");
    expect(rows[1]).toHaveTextContent("ingen ledig sal: läggs utan sal");
    expect(rows[1].querySelector("[data-fit-room]")).toHaveAttribute("data-fit-room", "none");
    expect(rows[0].querySelector("[data-fit-room]")).toHaveAttribute("data-fit-room", "ok");
  });

  it("does not say that lessons would have to move for a time the check refused though the prune let it through (units 0)", async () => {
    const refused: WhatFits = { ...ANSWER, answers: [fit({ index: 0, answer: "CROWDED", units: 0, locked: false }), ANSWER.answers[1]!, fit({ index: 2, answer: "CROWDED", units: 2, locked: false })], fits: [1] };
    gateway({ answer: refused });
    show();
    ask();
    const summary = await screen.findByText("Går inte här (2)");
    fireEvent.click(summary);
    const details = summary.closest("details")!;
    expect(details).toHaveTextContent("Matematik 7A: kontrollen säger nej (en regel som bara kontrollen håller)");
    expect(details).toHaveTextContent("flera lektioner skulle behöva flytta");
    expect(details.textContent!.match(/flera lektioner skulle behöva flytta/g)).toHaveLength(1);
  });

  it("says that a shared room may be chosen afterwards where only such a room is free, says nothing of a room for a school that has none to say, and names an unnamed room (g765)", async () => {
    const shared: WhatFits = {
      ...ANSWER,
      answers: [
        fit({ index: 0, answer: "FREE", rank: 1, lessons: [{ lessonId: "", roomId: null, startMinutes: 570, endMinutes: 630 }], sharedRoom: true }),
        fit({ index: 1, answer: "FREE", rank: 2, lessons: [{ lessonId: "", roomId: null, startMinutes: 570, endMinutes: 630 }] }),
        fit({ index: 2, answer: "FREE", rank: 3, lessons: [{ lessonId: "", roomId: "r9", startMinutes: 570, endMinutes: 630 }] }),
      ],
      fits: [0, 1, 2],
    };
    gateway({ answer: shared });
    show();
    ask();
    const rows = within(await screen.findByRole("list", { name: "3 brickor får plats" })).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("ingen sal vald: en delad sal kan väljas efteråt");
    expect(rows[0]!.querySelector("[data-fit-room]")).toHaveAttribute("data-fit-room", "shared");
    expect(rows[1]!.querySelector("[data-fit-room]")).toBeNull();
    expect(rows[1]).not.toHaveTextContent("sal");
    expect(rows[2]).toHaveTextContent("en ledig sal");
  });

  it("says why a brick does not fit, in a list that is closed until it is opened", async () => {
    show();
    ask();
    const summary = await screen.findByText("Går inte här (1)");
    const details = summary.closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(details).toHaveTextContent("Engelska 7C: Engelska 8C i vägen");
  });

  it("lays the brick in the room the answer says, as the tray lays it, and closes", async () => {
    const { onLaid } = show();
    ask();
    const rows = within(await screen.findByRole("list", { name: "2 brickor får plats" })).getAllByRole("listitem");
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Lägg Svenska 7B Tisdag 09:30" }));
    await waitFor(() => expect(onLaid).toHaveBeenCalledTimes(1));
    const lay = post.mock.calls.find(([path]) => path === "/api/v1/board-tray/lay")!;
    expect(lay[1]).toMatchObject({ academicYearId: "y1", postId: "p2", teacherId: "t1", minutes: 60, partKey: "k2", dayOfWeek: 2, startTime: "09:30", roomId: "r2" });
    expect(toast.success).toHaveBeenCalledWith("Lagd och låst: Svenska 7B Tisdag 09:30–10:30");
  });

  it("links to the förläggning the laid lesson lands on, in the toast that says it is laid", async () => {
    gateway({ lay: () => ({ lesson: { id: "n1", dayOfWeek: 2, startTime: "09:30", endTime: "10:30", roomId: "r2", warnings: [{ code: "LESSON_ON_PLACEMENT", params: { resource: "ROOM", className: "7A", subjectName: "Idrott", day: 2, start: "09:00", end: "10:00", postId: "post-1", blockId: "", academicYearId: "y1" } }] }, noRoom: false }) });
    const { onLaid } = show();
    ask();
    const rows = within(await screen.findByRole("list", { name: "2 brickor får plats" })).getAllByRole("listitem");
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Lägg Svenska 7B Tisdag 09:30" }));
    await waitFor(() => expect(onLaid).toHaveBeenCalled());
    const { action } = toast.warning.mock.calls[0]![1];
    expect([action.props.href, action.props.children]).toEqual(["/admin/placements?year=y1&post=post-1&day=2&start=09%3A00", "Visa förläggningen"]);
  });

  it("says in the toast which class the laid lesson leaves without a lunch break (the board may have changed since the question)", async () => {
    gateway({ lay: () => ({ lesson: { id: "n1", dayOfWeek: 2, startTime: "09:30", endTime: "10:30", roomId: "r2", warnings: [{ code: "LUNCH_BREAK_TAKEN", params: { noBreak: 1, className: "7A", day: 2, minutes: 30, windowStart: "11:00", windowEnd: "13:00" } }] }, noRoom: false }) });
    const { onLaid } = show();
    ask();
    const rows = within(await screen.findByRole("list", { name: "2 brickor får plats" })).getAllByRole("listitem");
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Lägg Svenska 7B Tisdag 09:30" }));
    await waitFor(() => expect(onLaid).toHaveBeenCalled());
    expect(toast.warning).toHaveBeenCalledWith("Lagd och låst: Svenska 7B Tisdag 09:30–10:30", expect.objectContaining({ description: expect.stringContaining("7A får ingen lunchrast på tisdag") }));
  });

  it("says three of the classes and days in the toast, and counts the rest", async () => {
    const warnings = [1, 2, 3, 4, 5].flatMap((day) => ["7A", "7B"].map((className) => ({ code: "LUNCH_BREAK_TAKEN", params: { noBreak: 1, className, day, minutes: 30, windowStart: "11:00", windowEnd: "13:00" } })));
    gateway({ lay: () => ({ lesson: { id: "n1", dayOfWeek: 2, startTime: "09:30", endTime: "10:30", roomId: "r2", warnings }, noRoom: false }) });
    toast.warning.mockClear();
    const { onLaid } = show();
    ask();
    const rows = within(await screen.findByRole("list", { name: "2 brickor får plats" })).getAllByRole("listitem");
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Lägg Svenska 7B Tisdag 09:30" }));
    await waitFor(() => expect(onLaid).toHaveBeenCalled());
    const { description } = toast.warning.mock.calls[0]![1];
    expect(description.match(/får ingen lunchrast/g)).toHaveLength(3);
    expect(description).toMatch(/och 7 till$/);
  });

  it("lays a brick that would have no room with none, and the notice says so", async () => {
    gateway({ lay: () => ({ lesson: { id: "n1", dayOfWeek: 2, startTime: "09:30", endTime: "10:30", roomId: null }, noRoom: true }) });
    const { onLaid } = show();
    ask();
    const rows = within(await screen.findByRole("list", { name: "2 brickor får plats" })).getAllByRole("listitem");
    fireEvent.click(within(rows[1]!).getByRole("button", { name: /^Lägg Matematik 7A/ }));
    await waitFor(() => expect(onLaid).toHaveBeenCalled());
    expect(post.mock.calls.find(([path]) => path === "/api/v1/board-tray/lay")![1]).toMatchObject({ roomId: null });
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("utan sal"));
  });

  it("makes the lay through the page's guard, and lays nothing when the guard declines", async () => {
    const guard = vi.fn(async () => {
      throw new Error("declined");
    });
    const { onLaid } = show({ guard: guard as never });
    ask();
    const rows = within(await screen.findByRole("list", { name: "2 brickor får plats" })).getAllByRole("listitem");
    fireEvent.click(within(rows[0]!).getByRole("button", { name: /^Lägg/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(guard).toHaveBeenCalledTimes(1);
    expect(post.mock.calls.some(([path]) => path === "/api/v1/board-tray/lay")).toBe(false);
    expect(onLaid).not.toHaveBeenCalled();
  });

  it("reads the tray again and keeps the dialog open when another administrator changed the part (STALE)", async () => {
    gateway({
      lay: () => {
        throw new ApiError(409, "stale", "REQUIREMENT_PLACEMENTS_STALE");
      },
    });
    const { onLaid } = show();
    ask();
    const rows = within(await screen.findByRole("list", { name: "2 brickor får plats" })).getAllByRole("listitem");
    fireEvent.click(within(rows[0]!).getByRole("button", { name: /^Lägg/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Listan har lästs om")));
    expect(onLaid).not.toHaveBeenCalled();
  });

  it("asks again, after a moment, for the clock the fields say now, and not for each key", async () => {
    const view = show();
    ask();
    await screen.findByText("Matematik 7A");
    expect(asked()).toHaveLength(1);
    view.view.rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NextIntlClientProvider locale="sv" messages={sv as never} timeZone="Europe/Stockholm">
          <WhatFitsHere yearId="y1" revision={1} dayOfWeek={3} startTime="10:45" onLaid={vi.fn()} {...NAMES} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(asked()).toHaveLength(2));
    expect(asked()[1]![1]).toMatchObject({ dayOfWeek: 3, startTime: "10:45" });
  });

  it("asks nothing for a clock that is not one, and says to type it", async () => {
    show({ startTime: "9:3" });
    ask();
    expect(await screen.findByText("Skriv ett klockslag nedan för att fråga.")).toBeInTheDocument();
    expect(asked()).toHaveLength(0);
  });

  it("says that everything is laid when the tray is empty, and asks nothing", async () => {
    get.mockImplementation(async () => ({ ...TRAY, bricks: [], tally: { lessons: 4, laid: 4, placedByRow: 0, left: 0 } }));
    show();
    ask();
    expect(await screen.findByText("Allt är lagt: det finns inga brickor att lägga.")).toBeInTheDocument();
    expect(asked()).toHaveLength(0);
  });

  it("says that nothing waiting fits, and that the question could not be asked", async () => {
    gateway({ answer: { ...ANSWER, fits: [], answers: ANSWER.answers.map((entry) => ({ ...entry, answer: "IN_THE_WAY", blockerId: "b1" })) } });
    show();
    ask();
    expect(await screen.findByText("Ingenting av det som väntar går att lägga här.")).toBeInTheDocument();
    cleanup();
    post.mockRejectedValue(new Error("down"));
    show();
    ask();
    expect(await screen.findByText(/Det gick inte att fråga/)).toBeInTheDocument();
  });

  it("is in English too, with the same rows", async () => {
    show({}, "en");
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    const list = await screen.findByRole("list", { name: "2 bricks fit" });
    expect(within(list).getAllByRole("listitem")[1]).toHaveTextContent("no free room: laid with no room");
  });
});
