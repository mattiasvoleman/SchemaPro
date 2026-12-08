import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";
import { paletteColour } from "@/lib/card-palette";
import { ColourKey } from "./colour-key";

/*
 * THE COLOUR KEY (E8 PR 3): which colour is whose, in words, for the lessons that are on screen. A colour alone says nothing to a reader who does not see it.
 */
const names = { teacher: (id: string) => ({ a: "A. Ek", b: "B. Lind", c: "C. Dahl" })[id], room: (id: string) => ({ r1: "A12", r2: "B3" })[id] };
const drawn = (props: Partial<React.ComponentProps<typeof ColourKey>>) =>
  render(
    <NextIntlClientProvider locale="sv" messages={sv}>
      <ColourKey by="teacher" lessons={[]} names={names} {...props} />
    </NextIntlClientProvider>,
  );

describe("ColourKey", () => {
  it("names each teacher that is on screen once, in order, beside the colour the cards have, and the lessons with no teacher last", () => {
    drawn({ lessons: [{ teacherId: "b", roomId: null }, { teacherId: "a", roomId: null }, { teacherId: null, roomId: null }, { teacherId: "b", roomId: null }] });
    const key = screen.getByRole("region", { name: "Färgförklaring: lärare" });
    const items = within(key).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["A. Ek", "B. Lind", "Ingen lärare"]);
    expect(items[0]!.querySelector("[data-colour-swatch]")!.getAttribute("data-colour-swatch")).toBe(paletteColour("a"));
    expect(items[2]!.querySelector("[data-colour-swatch]")!.getAttribute("data-colour-swatch")).toBe(paletteColour(null));
    // The swatch is no text for a screen reader: the name is.
    expect(items[0]!.querySelector("[data-colour-swatch]")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("is the rooms' key in the room's mode, and names no teacher who is not on screen", () => {
    drawn({ by: "room", lessons: [{ teacherId: "c", roomId: "r2" }, { teacherId: "a", roomId: "r1" }, { teacherId: "a", roomId: null }] });
    const key = screen.getByRole("region", { name: "Färgförklaring: salar" });
    expect(within(key).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["A12", "B3", "Ingen sal"]);
  });

  it("says nothing when no lesson is on screen, and leaves out a name it has not been given", () => {
    const { container } = drawn({ lessons: [] });
    expect(container).toBeEmptyDOMElement();
    drawn({ lessons: [{ teacherId: "unknown", roomId: null }, { teacherId: "a", roomId: null }] });
    expect(within(screen.getByRole("region")).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["A. Ek"]);
  });

  it("cuts a long list and says how many more there are", () => {
    const many = Array.from({ length: 50 }, (_, index) => ({ teacherId: `t${String(index).padStart(2, "0")}`, roomId: null }));
    drawn({ lessons: many, names: { ...names, teacher: (id: string) => `Lärare ${id}` } });
    const items = within(screen.getByRole("region")).getAllByRole("listitem");
    expect(items).toHaveLength(41);
    expect(items.at(-1)!.textContent).toBe("… och 10 till");
  });
});
