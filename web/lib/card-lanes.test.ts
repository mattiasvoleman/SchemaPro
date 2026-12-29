import { describe, expect, it } from "vitest";
import { layoutDay } from "@/lib/day-lanes";
import { layBeside } from "./card-lanes";

/*
 * THE CARDS BESIDE THE LESSONS OF A DAY (L2e): a lesson is narrower only where a card of its time takes of its room, and nothing covers anything.
 */

const at = (id: string, from: number, to: number) => ({ id, startMinutes: from * 60, endMinutes: to * 60 });

/** Each lesson's and card's share of the column, as [left, width] in hundredths. */
function shares(lessons: Array<ReturnType<typeof at>>, cards: Array<ReturnType<typeof at>>) {
  const [laid, lanes] = layBeside(layoutDay(lessons), cards);
  const round = (value: number) => Math.round(value * 100);
  return {
    lessons: Object.fromEntries(laid.map((lesson) => [lesson.id, [round(lesson.lane / lesson.laneCount), round(1 / lesson.laneCount)]])),
    cards: Object.fromEntries([...lanes].map(([id, { left, width }]) => [id, [round(left), round(width)]])),
  };
}

/** Whether any two boxes of the same time stand over one another. */
function covering(lessons: Array<ReturnType<typeof at>>, cards: Array<ReturnType<typeof at>>): string[] {
  const got = shares(lessons, cards);
  const boxes = [...lessons.map((entry) => ({ ...entry, box: got.lessons[entry.id]! })), ...cards.map((entry) => ({ ...entry, box: got.cards[entry.id]! }))];
  return boxes.flatMap((a, index) =>
    boxes
      .slice(index + 1)
      .filter((b) => a.startMinutes < b.endMinutes && b.startMinutes < a.endMinutes && a.box[0]! + 1 < b.box[0]! + b.box[1]! && b.box[0]! + 1 < a.box[0]! + a.box[1]!)
      .map((b) => `${a.id} over ${b.id}`),
  );
}

describe("layBeside", () => {
  it("halves only the lesson of a card's time when the day has one lane, and leaves the others as wide as ever", () => {
    expect(shares([at("early", 8, 9), at("under", 9, 10), at("late", 13, 14)], [at("card", 9, 10)])).toEqual({
      lessons: { early: [0, 100], under: [0, 50], late: [0, 100] },
      cards: { card: [50, 50] },
    });
  });

  it("gives a card of an empty hour the whole column and narrows nothing", () => {
    expect(shares([at("early", 8, 9)], [at("card", 10, 11)])).toEqual({ lessons: { early: [0, 100] }, cards: { card: [0, 100] } });
  });

  it("stands a card in a free lane of its hour, and narrows no lesson for it", () => {
    // Three lanes at nine; at ten only one is taken, and the card has the other two.
    const lessons = [at("a", 9, 10), at("b", 9, 10), at("c", 9, 10), at("d", 10, 11)];
    expect(shares(lessons, [at("card", 10, 11)])).toEqual({
      lessons: { a: [0, 33], b: [33, 33], c: [67, 33], d: [0, 33] },
      cards: { card: [33, 67] },
    });
  });

  it("halves the last lane where every lane is taken, and only its lessons of that time", () => {
    const lessons = [at("a", 9, 10), at("b", 9, 10), at("a2", 11, 12), at("b2", 11, 12)];
    expect(shares(lessons, [at("card", 9, 10)])).toEqual({
      lessons: { a: [0, 50], b: [50, 25], a2: [0, 50], b2: [50, 50] },
      cards: { card: [75, 25] },
    });
  });

  it("lets cards of one time share their part, and covers nothing however they overlap", () => {
    const lessons = [at("long", 8, 12), at("mid", 9, 10), at("tail", 11, 13)];
    const cards = [at("one", 8, 10), at("two", 9, 11), at("three", 10, 12), at("alone", 14, 15)];
    expect(covering(lessons, cards)).toEqual([]);
    expect(shares(lessons, cards).cards["alone"]).toEqual([0, 100]);
    expect(covering([at("x", 9, 10)], [at("one", 9, 10), at("two", 9, 10)])).toEqual([]);
    expect(shares([], [at("one", 9, 10), at("two", 9, 10)]).cards).toEqual({ one: [0, 50], two: [50, 50] });
  });
});
