import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { swapPreview } from "@/lib/swap-store";
import type { SwapProposal } from "@/lib/swaps";
import { swapBehind } from "./swap-behind";
import SwapLayer from "./swap-layer";

/**
 * E5a: what the board draws of the proposal in view. The picture is the list's own words laid on the day's column: where a lesson goes, where
 * it leaves (with where to), the picked lesson heavier, and nothing on a day the proposal does not touch.
 */

vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});

const slot = (dayOfWeek: number, start: number, length = 60) => ({ dayOfWeek, startMinutes: start, endMinutes: start + length });
const lesson = (id: string, subjectName: string, groupName: string) => ({ id, subjectName, groupName, teacherId: null, coTeacherId: null, roomId: null, isLocked: false });

const PROPOSAL: SwapProposal = {
  id: "p-1",
  kind: "MAKE_ROOM",
  moves: [
    { lessonId: "l-a", from: slot(1, 480), to: slot(2, 600) },
    { lessonId: "l-b", from: slot(2, 600), to: slot(4, 540, 45) },
  ],
  parallels: [],
  external: [],
  hard: ["CLASH"],
  soft: [],
  lessons: [lesson("l-a", "Matematik", "7A"), lesson("l-b", "Kemi", "7B")],
  removedCalendarLessons: 0,
  levels: { "l-a": 0, "l-b": 1 },
  depth: 1,
};
const scale = { startMinutes: 480, pxPerMinute: 1 };

afterEach(() => swapPreview.set(null));

describe("SwapLayer: one proposal on one day", () => {
  it("draws where each lesson goes and where it leaves, with the lesson's name and where it is going", () => {
    const { container } = render(<SwapLayer day={2} scale={scale} proposal={PROPOSAL} />);
    // Tuesday: Matematik comes here (10:00), Kemi leaves (from 10:00) to Thursday 09:00.
    const arrives = container.querySelector('[data-swap-box="arrives"]') as HTMLElement;
    const leaves = container.querySelector('[data-swap-box="leaves"]') as HTMLElement;
    expect(arrives).toHaveTextContent("Matematik 7A kommer hit");
    expect(arrives.style.top).toBe("120px");
    expect(arrives.style.height).toBe("60px");
    expect(leaves).toHaveTextContent("Kemi 7B lämnar, till Torsdag 09:00");
    expect(leaves.style.top).toBe("120px");
  });

  it("makes the picked lesson's outline heavier, and says nothing in colour alone: the words are in the box", () => {
    const { container } = render(<SwapLayer day={2} scale={scale} proposal={PROPOSAL} />);
    const arrives = container.querySelector('[data-swap-box="arrives"]') as HTMLElement;
    expect(arrives).toHaveAttribute("data-swap-picked");
    expect(arrives.className).toContain("border-[3px]");
    const other = render(<SwapLayer day={4} scale={scale} proposal={PROPOSAL} />).container.querySelector('[data-swap-box="arrives"]') as HTMLElement;
    expect(other).not.toHaveAttribute("data-swap-picked");
    expect(other).toHaveTextContent("Kemi 7B kommer hit");
    expect(other.style.height).toBe("45px");
  });

  it("draws nothing on a day the proposal does not touch, and is inert and hidden from a screen reader (the list says the same in words)", () => {
    const empty = render(<SwapLayer day={3} scale={scale} proposal={PROPOSAL} />);
    expect(empty.container).toBeEmptyDOMElement();
    const drawn = render(<SwapLayer day={1} scale={scale} proposal={PROPOSAL} />).container.firstElementChild as HTMLElement;
    expect(drawn).toHaveAttribute("aria-hidden", "true");
    expect(drawn.className).toContain("pointer-events-none");
  });

  it("draws the lesson that is laid where a brick or a lesson on the tray was asked to stand, which is not among the moves", () => {
    const laid: SwapProposal = { ...PROPOSAL, moves: [PROPOSAL.moves[1]!], lay: { lessonId: null, subjectName: "Historia", groupName: "7C", teacherId: null, coTeacherId: null, roomId: null, slot: slot(2, 600) } };
    const { container } = render(<SwapLayer day={2} scale={scale} proposal={laid} />);
    expect(container.querySelector('[data-swap-box="arrives"]')).toHaveTextContent("Historia 7C kommer hit");
  });
});

describe("swapBehind: the board's slot for it, which is all the route carries", () => {
  it("is empty while no proposal is in view and draws the layer when one is, fetching it then and not before", async () => {
    const { container } = render(<>{swapBehind(2, scale)}</>);
    expect(container).toBeEmptyDOMElement();
    act(() => swapPreview.set(PROPOSAL));
    expect(await screen.findByText("Matematik 7A kommer hit")).toBeInTheDocument();
    act(() => swapPreview.set(null));
    expect(container).toBeEmptyDOMElement();
  });
});

describe("SwapLayer: where one lesson arrives and another leaves, the words of both can be read", () => {
  /** Byt plats: A and B trade places, so each place has one lesson arriving and one leaving, at the same top and the same height. */
  const TRADE: SwapProposal = {
    ...PROPOSAL,
    kind: "SWAP",
    levels: undefined,
    depth: undefined,
    moves: [
      { lessonId: "l-a", from: slot(1, 480), to: slot(1, 600) },
      { lessonId: "l-b", from: slot(1, 600), to: slot(1, 480) },
    ],
  };

  it("keeps the label of a lesson that arrives at the top of its outline and the label of one that leaves at the bottom, so the two do not lie over one another", () => {
    const { container } = render(<SwapLayer day={1} scale={scale} proposal={TRADE} />);
    const at = (top: string) => [...container.querySelectorAll<HTMLElement>("[data-swap-box]")].filter((box) => box.style.top === top);
    // Each place holds an outline of each kind, one lying over the other, with the same top.
    expect(at("0px").map((box) => box.getAttribute("data-swap-box")).sort()).toEqual(["arrives", "leaves"]);
    expect(at("120px").map((box) => box.getAttribute("data-swap-box")).sort()).toEqual(["arrives", "leaves"]);
    for (const box of container.querySelectorAll<HTMLElement>("[data-swap-box]")) {
      const label = box.querySelector("[data-swap-label]") as HTMLElement;
      expect(label.getAttribute("data-swap-label")).toBe(box.getAttribute("data-swap-box") === "arrives" ? "top" : "bottom");
    }
  });

  it("wraps a label over as many lines as its outline has room for, half of them each where the two kinds share a place, so that the time it names is not cut after one line (g703 F1)", () => {
    const linesOf = (box: Element) => (box.querySelector("[data-swap-label]") as HTMLElement).style.getPropertyValue("-webkit-line-clamp");
    // One lesson alone at its place: 60 minutes at 1 px a minute is room for four lines of 12 px inside the borders, 45 minutes for three.
    const alone = render(<SwapLayer day={4} scale={scale} proposal={PROPOSAL} />).container;
    expect(linesOf(alone.querySelector('[data-swap-box="arrives"]')!)).toBe("3");
    // Byt plats: every place holds one of each kind, and each has half.
    const { container } = render(<SwapLayer day={1} scale={scale} proposal={TRADE} />);
    for (const box of container.querySelectorAll<HTMLElement>("[data-swap-box]")) {
      expect(linesOf(box)).toBe("2");
      expect((box.querySelector("[data-swap-label]") as HTMLElement).className).not.toContain("truncate");
    }
    // An outline too short for two lines says its one.
    const short = render(<SwapLayer day={1} scale={{ startMinutes: 480, pxPerMinute: 0.2 }} proposal={TRADE} />).container;
    for (const box of short.querySelectorAll("[data-swap-box]")) expect(linesOf(box)).toBe("1");
  });

  it("sets the labels in 11 px, not 10 (g516 L-7); it gives them no title, since the layer takes no pointer and is hidden from a reader", () => {
    const { container } = render(<SwapLayer day={1} scale={scale} proposal={TRADE} />);
    for (const label of container.querySelectorAll<HTMLElement>("[data-swap-label]")) {
      expect(label.className).toContain("text-[11px]");
      expect(label).not.toHaveAttribute("title");
    }
  });

  it("draws the lessons that move as one (a parallel block) in one outline with all their names, not one lying over the next", () => {
    const BLOCK: SwapProposal = {
      ...TRADE,
      moves: [
        { lessonId: "l-a", from: slot(1, 480), to: slot(1, 600) },
        { lessonId: "l-c", from: slot(1, 480), to: slot(1, 600) },
        { lessonId: "l-b", from: slot(1, 600), to: slot(1, 480) },
      ],
      lessons: [...TRADE.lessons, lesson("l-c", "Svenska", "7C")],
    };
    const { container } = render(<SwapLayer day={1} scale={scale} proposal={BLOCK} />);
    const leaves = container.querySelectorAll<HTMLElement>('[data-swap-box="leaves"]');
    expect(leaves).toHaveLength(2);
    const text = [...leaves].map((box) => box.textContent);
    expect(text.some((entry) => entry?.includes("Matematik 7A") && entry.includes("Svenska 7C"))).toBe(true);
  });

  it("names what leaves at the bottom of its outline and what arrives at the top", () => {
    const { container } = render(<SwapLayer day={1} scale={scale} proposal={TRADE} />);
    for (const box of container.querySelectorAll<HTMLElement>('[data-swap-box="leaves"]')) expect(box.querySelector("[data-swap-label]")!.className).toContain("mt-auto");
    for (const box of container.querySelectorAll<HTMLElement>('[data-swap-box="arrives"]')) expect(box.querySelector("[data-swap-label]")!.className).not.toContain("mt-auto");
  });

  it("an outline that holds the picked lesson and one that follows it is the picked one, whichever is named last", () => {
    const WITH_FOLLOWER: SwapProposal = {
      ...PROPOSAL,
      moves: [
        { lessonId: "l-a", from: slot(1, 480), to: slot(2, 600) },
        { lessonId: "l-b", from: slot(1, 600), to: slot(2, 600) },
      ],
      levels: { "l-a": 0, "l-b": 1 },
    };
    for (const moves of [WITH_FOLLOWER.moves, [...WITH_FOLLOWER.moves].reverse()]) {
      const { container, unmount } = render(<SwapLayer day={2} scale={scale} proposal={{ ...WITH_FOLLOWER, moves }} />);
      const arrives = container.querySelectorAll<HTMLElement>('[data-swap-box="arrives"]');
      expect(arrives).toHaveLength(1);
      expect(arrives[0]).toHaveAttribute("data-swap-picked");
      unmount();
    }
  });
});

describe("SwapLayer: a lesson that is given another room says which, in the page's names (Annan ledig sal)", () => {
  const ROOMED: SwapProposal = {
    ...PROPOSAL,
    moves: [
      { lessonId: "l-a", from: slot(1, 480), to: slot(2, 600) },
      { lessonId: "l-b", from: slot(2, 600), to: slot(2, 600), room: { from: "r-2", to: "r-3" } },
    ],
  };

  it("tells what arrives with the room it is given, and a lesson that keeps its room says nothing of one", () => {
    const { container } = render(<SwapLayer day={2} scale={scale} proposal={{ ...ROOMED, roomNames: { "r-3": "C303" } }} />);
    const arrives = container.querySelector('[data-swap-box="arrives"]') as HTMLElement;
    expect(arrives).toHaveTextContent("Matematik 7A kommer hit");
    expect(arrives).toHaveTextContent("Kemi 7B kommer hit, i C303");
    expect(arrives.textContent).not.toContain("Matematik 7A kommer hit, i");
  });

  it("says nothing of a room the page cannot name, and draws the moves as it did", () => {
    const { container } = render(<SwapLayer day={2} scale={scale} proposal={ROOMED} />);
    expect(container.querySelector('[data-swap-box="arrives"]')).toHaveTextContent("Kemi 7B kommer hit");
    expect(container.textContent).not.toContain(", i ");
  });

  it("tells the room a brick is laid in", () => {
    const laid: SwapProposal & { roomNames: Record<string, string> } = {
      ...PROPOSAL,
      roomNames: { "r-3": "C303" },
      moves: [PROPOSAL.moves[1]!],
      lay: { lessonId: null, subjectName: "Historia", groupName: "7C", teacherId: null, coTeacherId: null, roomId: "r-3", slot: slot(2, 600) },
    };
    const { container } = render(<SwapLayer day={2} scale={scale} proposal={laid} />);
    expect(container.querySelector('[data-swap-box="arrives"]')).toHaveTextContent("Historia 7C kommer hit, i C303");
  });
});
