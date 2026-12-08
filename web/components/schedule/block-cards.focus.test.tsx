import { afterEach, describe, expect, it } from "vitest";
import { focusedOn, onGrid } from "./block-cards";

/*
 * Which card has the focus, when the view beside the board is open (g652 F13): a lesson is in more than one grid then (the board's and each week's), each with its own button for it carrying the
 * same data-lesson-id, and the first in the page is the board's. A card focused in a week is the card all the same, and the focus is given back to it in its own grid after a move.
 */
function grids() {
  document.body.innerHTML = `
    <div data-lesson-grid id="board"><button data-lesson-id="block:a">board</button></div>
    <section><div data-lesson-grid id="week-1"><button data-lesson-id="block:a">week 1</button></div></section>
    <section><div data-lesson-grid id="week-2"><button data-lesson-id="block:a">week 2</button></div></section>`;
  return [...document.querySelectorAll<HTMLElement>("[data-lesson-grid]")];
}
afterEach(() => {
  document.body.innerHTML = "";
});

describe("the card that has the focus", () => {
  it("is the card in whichever grid it is focused in, and says which grid", () => {
    const [board, week1, week2] = grids();
    week2!.querySelector("button")!.focus();
    expect(focusedOn("block:a")?.within).toBe(week2);
    board!.querySelector("button")!.focus();
    expect(focusedOn("block:a")?.within).toBe(board);
    week1!.querySelector("button")!.focus();
    expect(focusedOn("block:a")?.within).toBe(week1);
  });

  it("is none when another card, or nothing, has the focus", () => {
    const [board] = grids();
    expect(focusedOn("block:a")).toBeNull();
    board!.insertAdjacentHTML("beforeend", '<button data-lesson-id="other">other</button>');
    board!.querySelector<HTMLElement>('[data-lesson-id="other"]')!.focus();
    expect(focusedOn("block:a")).toBeNull();
  });

  it("is found again in the grid it was in: the first in the page unless the grid is named", () => {
    const [board, week1] = grids();
    expect(onGrid("block:a")).toBe(board!.querySelector("button"));
    expect(onGrid("block:a", week1)).toBe(week1!.querySelector("button"));
    expect(onGrid("block:nothing", week1)).toBeNull();
  });
});
