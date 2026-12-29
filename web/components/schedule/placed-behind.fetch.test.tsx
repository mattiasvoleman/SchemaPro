import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { placedCards, type PlacedCard } from "@/lib/placed-store";
import { placedBehind } from "./placed-behind";

/** The layer's code is for the first card there is to draw: a school without förläggningar fetches nothing (the route's first load carries only the wrapper). */
const fetched = vi.hoisted(() => ({ count: 0 }));
vi.mock("./placed-layer", async () => {
  fetched.count += 1;
  const { createElement } = await import("react");
  return { default: ({ day, lanes }: { day: number; lanes: ReadonlyMap<string, unknown> }) => createElement("p", null, `the cards of day ${day} in ${lanes.size} lane`) };
});

const CARD = { id: "row:1", dayOfWeek: 3 } as PlacedCard;

afterEach(() => placedCards.set(null));

describe("placedBehind fetches its layer", () => {
  it("when there is a card to draw, and not before, and only where the grid gave lanes", async () => {
    const lanes = new Map([["row:1", { left: 0, width: 1 }]]);
    render(
      <>
        {placedBehind(3, { startMinutes: 480, pxPerMinute: 1 }, lanes)}
        {placedBehind(4, { startMinutes: 480, pxPerMinute: 1 })}
      </>,
    );
    act(() => placedCards.set([]));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fetched.count).toBe(0);
    act(() => placedCards.set([CARD]));
    expect(await screen.findByText("the cards of day 3 in 1 lane")).toBeInTheDocument();
    expect(screen.queryByText(/the cards of day 4/)).toBeNull();
    act(() => placedCards.set(null));
    expect(screen.queryByText("the cards of day 3 in 1 lane")).toBeNull();
  });
});
