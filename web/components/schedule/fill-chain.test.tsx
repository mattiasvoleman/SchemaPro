import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { TrayBrick } from "@/lib/board-tray";
import type { SwapProposal, SwapSuggestion } from "@/lib/swaps";
import { FillChain } from "./fill-chain";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * I VÄGEN, THE WHOLE CHAIN (E19): closed until pressed; then Gör plats is asked for the brick at that time (three levels), and its first proposal is said as the chain it is,
 * each lesson on its level in the order of the levels, with where the brick is laid; or, with no proposal, why not, in Gör plats's own sentences. Nothing is written.
 */
const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { post } }));

const BRICK: TrayBrick = {
  postId: "p1", nth: 2, partKey: "k1", lessonId: null, studentGroupId: "g1", subjectId: "s1", teacherId: "t1", coTeacherId: null, minutes: 60,
  recurrence: "ALL_WEEKS", startDate: null, endDate: null, blockId: null, cannotPlace: null, possibleTimes: null,
};
const TIME = { dayOfWeek: 1, startMinutes: 540 };
const slot = (dayOfWeek: number, startMinutes: number) => ({ dayOfWeek, startMinutes, endMinutes: startMinutes + 60 });
const PROPOSAL: SwapProposal = {
  id: "x",
  kind: "MAKE_ROOM",
  moves: [
    { lessonId: "b", from: slot(2, 600), to: slot(4, 480) },
    { lessonId: "a", from: slot(1, 540), to: slot(2, 600) },
  ],
  parallels: [],
  external: [],
  hard: [],
  soft: [],
  lessons: [
    { id: "a", subjectName: "Engelska", groupName: "8C", teacherId: null, coTeacherId: null, roomId: null, isLocked: false },
    { id: "b", subjectName: "Historia", groupName: "9A", teacherId: null, coTeacherId: null, roomId: null, isLocked: false },
  ],
  removedCalendarLessons: 0,
  levels: { a: 1, b: 2 },
  depth: 2,
  lay: { lessonId: null, subjectName: "Matematik", groupName: "7A", teacherId: "t1", coTeacherId: null, roomId: null, slot: slot(1, 540) },
};
const suggestion = (over: Partial<SwapSuggestion> = {}): SwapSuggestion => ({
  lessonId: "",
  academicYearId: "y1",
  unit: { lessonIds: [], links: [] },
  selectedLocked: false,
  proposals: [PROPOSAL],
  makeRoom: { target: slot(1, 540), blockers: [], depth: 2, landingsCut: false },
  stats: { partners: 0, candidates: 0, judged: 0, refused: 0, truncated: false, chainsCut: false, elapsedMs: 3, phasesMs: { read: 0, index: 0, warm: 0, search: 0 } },
  ...over,
});

function show(locale: "sv" | "en" = "sv") {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale={locale} messages={(locale === "sv" ? sv : en) as never}>
        <FillChain yearId="y1" revision={1} brick={BRICK} time={TIME} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue(suggestion());
});
afterEach(cleanup);

describe("hela kedjan under I vägen", () => {
  it("asks nothing until it is pressed, then asks Gör plats for the brick at that time, three levels deep", async () => {
    show();
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Visa kedjan för Måndag 09:00" }));
    await screen.findByRole("list", { name: "Kedjan som gör plats Måndag 09:00" });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toBe("/api/v1/swaps/suggest");
    expect(post.mock.calls[0]![1]).toMatchObject({
      brick: { academicYearId: "y1", studentGroupId: "g1", subjectId: "s1", minutes: 60, teacherId: "t1" },
      limit: 1,
      makeRoom: { dayOfWeek: 1, startTime: "09:00", depth: 3, otherRooms: true },
    });
  });

  it("says each lesson that moves on its level, the first level first, and where the brick is laid", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Visa kedjan/ }));
    const list = await screen.findByRole("list", { name: /Kedjan som gör plats/ });
    const items = list.querySelectorAll("li");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Nivå 1: Engelska 8C Måndag 09:00–10:00 → Tisdag 10:00–11:00");
    expect(items[1]).toHaveTextContent("Nivå 2: Historia 9A Tisdag 10:00–11:00 → Torsdag 08:00–09:00");
    expect(items[2]).toHaveTextContent("Matematik 7A läggs Måndag 09:00–10:00");
    expect(screen.getByText("2 lektioner flyttas för att göra plats, på upp till 2 nivåer:")).toBeInTheDocument();
    expect(screen.getByText(/Det här ändrar inget/)).toBeInTheDocument();
  });

  it("says one level in the singular when one lesson moves out of the way (the case Gör plats answers most often)", async () => {
    const one = { ...PROPOSAL, moves: [PROPOSAL.moves[1]!], levels: { a: 1 }, depth: 1 };
    post.mockResolvedValue(suggestion({ proposals: [one] }));
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Visa kedjan/ }));
    expect(await screen.findByText("En lektion flyttas för att göra plats, på en nivå:")).toBeInTheDocument();
    cleanup();
    show("en");
    fireEvent.click(screen.getByRole("button", { name: /^Show the chain/ }));
    expect(await screen.findByText("One lesson moves to make room, on one level:")).toBeInTheDocument();
  });

  it("says why when there is no chain: the sentence Gör plats has for a locked lesson in the way", async () => {
    post.mockResolvedValue(suggestion({ proposals: [], makeRoom: { target: slot(1, 540), blockers: [], stuck: "LOCKED_IN_THE_WAY", depth: 3, landingsCut: false } }));
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Visa kedjan/ }));
    expect(await screen.findByText(/En låst lektion står i vägen/)).toBeInTheDocument();
  });

  it("says that no chain was found when Gör plats names no reason", async () => {
    post.mockResolvedValue(suggestion({ proposals: [], makeRoom: { target: slot(1, 540), blockers: [], depth: 3, landingsCut: false } }));
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Visa kedjan/ }));
    expect(await screen.findByText("Ingen kedja på upp till 3 nivåer gör tiden ledig utan att något dubbelbokas eller bryter en regel.")).toBeInTheDocument();
  });

  it("says that the question could not be asked, and closes again", async () => {
    post.mockRejectedValue(new Error("down"));
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Visa kedjan/ }));
    expect(await screen.findByText("Det gick inte att fråga vad som behöver flytta.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dölj kedjan för Måndag 09:00" }));
    await waitFor(() => expect(screen.queryByText("Det gick inte att fråga vad som behöver flytta.")).toBeNull());
  });

  it("is in English too", async () => {
    show("en");
    fireEvent.click(screen.getByRole("button", { name: /^Show the chain for/ }));
    expect(await screen.findByText("2 lessons move to make room, on up to 2 levels:")).toBeInTheDocument();
  });
});
