import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { FillProposal } from "@/lib/board-fill";
import FillLayer from "./fill-layer";
import { fillBehind } from "./fill-behind";
import { fillPreview } from "@/lib/fill-store";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * The proposal of Lägg det som går on the board: dashed outlines, one for each brick laid on the day, inert and hidden from a screen reader (the
 * dialog says the same in words), with the words in the outline and not only in its colour.
 */

const brick = (key: string) => ({ key, postId: "p", studentGroupId: "g", subjectId: "s", teacherId: "t", minutes: 60, lessonId: null });
const proposal: FillProposal = {
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "a".repeat(32),
  asked: 3,
  placed: [
    { ...brick("a"), dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: "r1", noRoom: false },
    { ...brick("b"), dayOfWeek: 2, startMinutes: 720, endMinutes: 765, roomId: null, noRoom: true },
    { ...brick("c"), dayOfWeek: 4, startMinutes: 480, endMinutes: 540, roomId: "r1", noRoom: false },
  ],
  left: [],
  moved: [],
  truncated: false,
};
const shown = { proposal, labels: new Map([["a", "Matematik 7A"], ["b", "Svenska 7B"], ["c", "Idrott 7A"]]) };
const scale = { startMinutes: 480, pxPerMinute: 1 };

const view = (locale: "sv" | "en", day: number) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en}>
      <FillLayer day={day} scale={scale} shown={shown} />
    </NextIntlClientProvider>,
  );

afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("FillLayer", () => {
  it("draws the bricks laid on its day where they would stand, and none of the other days'", () => {
    const { container } = view("sv", 2);
    const boxes = [...container.querySelectorAll<HTMLElement>("[data-fill-box]")];
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.style.top).toBe("60px");
    expect(boxes[0]!.style.height).toBe("60px");
    expect(boxes[1]!.style.top).toBe("240px");
    expect(boxes[1]!.style.height).toBe("45px");
  });

  it("says in words what and when, and \"utan sal\" for a brick laid with no room, in both languages", () => {
    const sv_ = view("sv", 2);
    expect(sv_.container.textContent).toContain("Matematik 7A 09:00");
    expect(sv_.container.textContent).toContain("Svenska 7B 12:00, utan sal");
    cleanup();
    const en_ = view("en", 2);
    expect(en_.container.textContent).toContain("Svenska 7B 12:00, no room");
  });

  it("is inert and hidden from a screen reader: the dialog has the words", () => {
    const { container } = view("sv", 4);
    const layer = container.querySelector<HTMLElement>("[data-fill-layer]")!;
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(layer.className).toContain("pointer-events-none");
  });

  it("draws nothing on a day nothing is laid on", () => {
    expect(view("sv", 5).container.innerHTML).toBe("");
  });
});

describe("FillLayer, the lessons a proposal moves (\"får flytta\")", () => {
  const withMoves: FillProposal = {
    ...proposal,
    moved: [
      { lessonId: "m1", subjectId: "s", studentGroupId: "g", teacherId: "t", forBrick: "a", from: { dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: "r1" }, to: { dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: "r2" } },
      { lessonId: "m2", subjectId: "s", studentGroupId: "g2", teacherId: "t2", forBrick: "a", from: { dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: "r3" }, to: { dayOfWeek: 3, startMinutes: 720, endMinutes: 780, roomId: null } },
    ],
  };
  const shownWith = { proposal: withMoves, labels: new Map([...shown.labels, ["moved:m1", "Svenska 7A"], ["moved:m2", "Bild 7B"]]) };
  const viewWith = (locale: "sv" | "en", day: number, only?: React.ComponentProps<typeof FillLayer>["only"]) =>
    render(
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en}>
        <FillLayer day={day} scale={scale} shown={shownWith} only={only} />
      </NextIntlClientProvider>,
    );

  it("draws a lesson that moves where it goes, in an outline of its own, saying so in words and in both languages", () => {
    const sv_ = viewWith("sv", 3);
    const boxes = [...sv_.container.querySelectorAll<HTMLElement>("[data-fill-box]")];
    expect(boxes.map((box) => box.getAttribute("data-fill-box"))).toEqual(["moved", "moved"]);
    expect(boxes[0]!.style.top).toBe("120px");
    expect(sv_.container.textContent).toContain("Svenska 7A flyttas hit 10:00");
    expect(sv_.container.textContent).toContain("Bild 7B flyttas hit 12:00");
    cleanup();
    expect(viewWith("en", 3).container.textContent).toContain("Svenska 7A moves here 10:00");
  });

  it("draws the brick on its day and the lesson on its own: a day where only the brick is laid draws no moved outline, and the day it moved from draws none", () => {
    const brickDay = viewWith("sv", 2).container;
    expect(brickDay.querySelectorAll('[data-fill-box="moved"]')).toHaveLength(0);
    expect(brickDay.querySelectorAll("[data-fill-box]")).toHaveLength(2);
  });

  it("does not draw a lesson that moves as it draws a brick: another colour of outline and fill, so that the two are told apart by more than the words (g546)", () => {
    const { container } = viewWith("sv", 3);
    const moved = container.querySelector<HTMLElement>('[data-fill-box="moved"]')!;
    expect(moved.className).toContain("border-amber-600");
    expect(moved.className).not.toContain("border-primary");
    cleanup();
    const brick = viewWith("sv", 2).container.querySelector<HTMLElement>('[data-fill-box=""]')!;
    expect(brick.className).toContain("border-primary");
    expect(brick.className).not.toContain("border-amber-600");
  });

  it("keeps a moved lesson to the board of its class, its teacher and the room it goes to, as a brick is", () => {
    expect(viewWith("sv", 3, { by: "group", id: "g" }).container.querySelectorAll('[data-fill-box="moved"]')).toHaveLength(1);
    cleanup();
    expect(viewWith("sv", 3, { by: "teacher", id: "t2" }).container.textContent).toContain("Bild 7B flyttas hit");
    cleanup();
    const byRoom = viewWith("sv", 3, { by: "room", id: "r2" }).container;
    expect(byRoom.textContent).toContain("Svenska 7A flyttas hit");
    expect(byRoom.textContent).not.toContain("Bild 7B");
    cleanup();
    expect(viewWith("sv", 3, { by: "room", id: null }).container.textContent).toContain("Bild 7B flyttas hit");
  });

  it("draws a proposal from a gateway that sends no `moved` as it always did", () => {
    const old = { ...proposal } as Partial<FillProposal>;
    delete old.moved;
    const { container } = render(
      <NextIntlClientProvider locale="sv" messages={sv}>
        <FillLayer day={2} scale={scale} shown={{ proposal: old as FillProposal, labels: shown.labels }} />
      </NextIntlClientProvider>,
    );
    expect(container.querySelectorAll("[data-fill-box]")).toHaveLength(2);
  });
});

describe("fillBehind", () => {
  it("draws nothing while the store is empty, and the layer for the day once a proposal is shown", async () => {
    const { container, findByText } = render(<NextIntlClientProvider locale="sv" messages={sv}>{fillBehind(2, scale)}</NextIntlClientProvider>);
    expect(container.innerHTML).toBe("");
    fillPreview.set(shown);
    expect(await findByText("Matematik 7A 09:00")).toBeTruthy();
  });
});
