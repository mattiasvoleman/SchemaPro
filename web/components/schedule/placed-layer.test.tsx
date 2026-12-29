import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { PlacedCard } from "@/lib/placed-store";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import PlacedLayer from "./placed-layer";

/*
 * THE CARDS OF THE FÖRLÄGGNINGAR NO LESSON STANDS FOR (L2e): what a card says, to the eye and to a screen reader, that it is drawn in the lane the grid laid it in (a card with none is another board's),
 * and that nothing but its link takes the pointer (an empty slot under a card still makes a lesson).
 */

const card = (over: Partial<PlacedCard> = {}): PlacedCard => ({
  id: "row:1",
  dayOfWeek: 1,
  startMinutes: 480,
  endMinutes: 540,
  studentGroupId: "g1",
  teacherIds: ["t1"],
  roomId: "r1",
  label: "Matematik 7A",
  teachers: "Anna Ek",
  room: "A101",
  recurrence: "ALL_WEEKS",
  dated: false,
  moved: false,
  href: "/admin/placements?year=y1&post=p1&day=1&start=08%3A00",
  ...over,
});

const lanesOf = (cards: PlacedCard[]) => new Map(cards.map((entry) => [entry.id, { left: 0, width: 1 }]));

const draw = (cards: PlacedCard[], { day = 1, lanes = lanesOf(cards), locale = "sv" }: { day?: number; lanes?: Map<string, { left: number; width: number }>; locale?: "sv" | "en" } = {}) =>
  render(
    <NextIntlClientProvider locale={locale} messages={(locale === "sv" ? sv : en) as never}>
      <PlacedLayer day={day} scale={{ startMinutes: 480, pxPerMinute: 1 }} cards={cards} lanes={lanes} />
    </NextIntlClientProvider>,
  );

afterEach(cleanup);

describe("PlacedLayer", () => {
  it("says what the row is, that it is placed and cannot be dragged, and links to it", () => {
    draw([card()]);
    const group = screen.getByRole("group", { name: "Förläggning av timplansposten Matematik 7A, Måndag 08:00–09:00" });
    expect(group).toHaveTextContent("Förlagd Matematik 7A");
    expect(group).toHaveTextContent("Anna Ek · A101");
    expect(group).toHaveTextContent("Går inte att dra här. Ändra den i Förlägg i veckan.");
    const link = screen.getByRole("link", { name: "Förlagd, visa förläggningen: Matematik 7A Måndag 08:00" });
    expect(link).toHaveAttribute("href", expect.stringContaining("/admin/placements?year=y1&post=p1&day=1&start=08%3A00"));
    expect(group.getAttribute("draggable")).toBeNull();
  });

  it("lets the pointer through but for the link", () => {
    const { container } = draw([card()]);
    expect(container.querySelector("[data-placed-layer]")).toHaveClass("pointer-events-none");
    expect(screen.getByRole("link")).toHaveClass("pointer-events-auto");
  });

  it("says where Generera chooses the room, the weeks of the row and that the lesson left behind moves here, in both languages", () => {
    draw([card({ roomId: null, room: null, teachers: null, teacherIds: [], recurrence: "ODD_WEEKS", dated: true, moved: true })]);
    expect(screen.getByRole("group")).toHaveTextContent("sal vid Generera · udda veckor · del av året");
    expect(screen.getByText("Flyttas hit vid Generera")).toBeInTheDocument();
    expect(screen.getByRole("group")).toHaveTextContent("Lektionen som står kvar flyttas hit vid nästa Generera.");
    cleanup();
    draw([card({ room: null, roomId: null, recurrence: "EVEN_WEEKS", moved: true })], { locale: "en" });
    expect(screen.getByRole("group", { name: "Placement of the curriculum entry Matematik 7A, Monday 08:00–09:00" })).toHaveTextContent("Anna Ek · room chosen by Generera · even weeks");
    expect(screen.getByText("Moves here on Generera")).toBeInTheDocument();
  });

  it("says that the lesson left behind moves here on its second line, which a card as short as a lesson of 40 minutes still shows", () => {
    draw([card({ moved: true })]);
    const lines = [...screen.getByRole("group").querySelectorAll("p")].map((line) => line.textContent);
    expect(lines).toEqual(["Förlagd Matematik 7A", "Flyttas hit vid Generera", "Anna Ek · A101"]);
  });

  it("starts where the grid says the drawing of a lesson above it ends, and still ends where its row does", () => {
    draw([card()], { lanes: new Map([["row:1", { left: 0, width: 1, clear: 490 }]]) });
    const group = screen.getByRole("group", { name: "Förläggning av timplansposten Matematik 7A, Måndag 08:00–09:00" });
    expect([group.style.top, group.style.height]).toEqual(["10px", "50px"]);
  });

  it("draws the day's cards where the grid laid them, and no card it laid nowhere", () => {
    const cards = [card(), card({ id: "row:2", dayOfWeek: 2, label: "Svenska 7B" }), card({ id: "row:3", label: "Bild 7C" })];
    draw(cards, { lanes: new Map([["row:1", { left: 0.5, width: 0.5 }], ["row:2", { left: 0, width: 1 }]]) });
    // Monday: the other day's card is not drawn, nor the one the grid laid nowhere (another board's).
    const [only, ...more] = screen.getAllByRole("group");
    expect(more).toEqual([]);
    expect(only).toHaveTextContent("Matematik 7A");
    expect(only!.style.left).toBe("calc(50% + 1px)");
    expect(only!.style.width).toBe("calc(50% - 3px)");
    cleanup();
    draw(cards, { day: 3 });
    expect(screen.queryByRole("group")).toBeNull();
  });
});
