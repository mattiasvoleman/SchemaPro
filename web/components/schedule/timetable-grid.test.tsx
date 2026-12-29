import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { layBeside } from "@/lib/card-lanes";
import {
  TimetableGrid,
  type TimetableBand,
  type TimetableGridHandle,
  type TimetableLesson,
} from "./timetable-grid";

vi.mock("next-intl", () => ({
  // DateField reads the active locale for its month and weekday names.
  useLocale: () => "sv",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(" ")}` : key,
}));

function makeLesson(overrides: Partial<TimetableLesson> = {}): TimetableLesson {
  return {
    id: "math-mon",
    dayOfWeek: 1,
    startMinutes: 540, // 09:00
    endMinutes: 600, // 10:00
    title: "Math",
    color: "#6366f1",
    ...overrides,
  };
}

/**
 * jsdom has no layout, so all getBoundingClientRect calls return zeros and the
 * pointer-to-grid conversion (`locate`) would bail out. For the pointer tests
 * we pin a deterministic geometry instead: 56px time axis + 5 day columns of
 * 100px each (right edge 556), and the default 08:00-16:00 window, which is
 * 480 minutes at 1.1 px/min = 528px tall.
 *
 * With this rect: day = floor((clientX - 56) / 100) + 1 and
 * minute = 480 + clientY / 1.1. The mock applies to every element, so the
 * lesson button's bottom edge is also y=528 - a pointerdown with
 * clientY >= 520 lands in the 8px resize handle, anything higher is a move.
 */
const GRID_RECT = {
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  right: 556,
  bottom: 528,
  width: 556,
  height: 528,
  toJSON: () => ({}),
} as DOMRect;

function mockGridGeometry() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(GRID_RECT);
}

const pointerDown = (element: Element, init: PointerEventInit) =>
  fireEvent.pointerDown(element, { pointerId: 1, button: 0, ...init });
const pointerMove = (init: PointerEventInit) =>
  fireEvent.pointerMove(window, { pointerId: 1, ...init });
const pointerUp = (init: PointerEventInit = {}) =>
  fireEvent.pointerUp(window, { pointerId: 1, ...init });
const pointerCancel = (init: PointerEventInit = {}) =>
  fireEvent.pointerCancel(window, { pointerId: 1, ...init });

// The drag ghost is a decorative, pointer-events-none overlay with no role or
// text handle beyond its time range, so we locate it by its distinctive
// dashed-border class.
const queryGhost = (container: HTMLElement) =>
  container.querySelector('[class*="border-dashed"]');

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TimetableGrid day columns", () => {
  it("renders Monday-Friday when no lesson falls on a weekend", () => {
    render(<TimetableGrid lessons={[makeLesson({ dayOfWeek: 5 })]} />);

    expect(screen.getByText("monday")).toBeInTheDocument();
    expect(screen.getByText("friday")).toBeInTheDocument();
    expect(screen.queryByText("saturday")).not.toBeInTheDocument();
    expect(screen.queryByText("sunday")).not.toBeInTheDocument();
  });

  it("extends to seven days when a lesson falls on a weekend", () => {
    render(<TimetableGrid lessons={[makeLesson({ dayOfWeek: 6 })]} />);

    expect(screen.getByText("saturday")).toBeInTheDocument();
    expect(screen.getByText("sunday")).toBeInTheDocument();
  });

  it("renders an empty 5-day grid with no lesson buttons when there are no lessons", () => {
    render(<TimetableGrid lessons={[]} />);

    expect(screen.getByText("monday")).toBeInTheDocument();
    expect(screen.queryByText("saturday")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("TimetableGrid behind: a layer the caller lays down in each column", () => {
  it("is called for each day with the day, the minute the column starts at and the height of a minute", () => {
    const behind = vi.fn((_day: number, _scale: { startMinutes: number; pxPerMinute: number }) => null);
    render(<TimetableGrid lessons={[makeLesson()]} behind={behind} />);
    expect(behind.mock.calls.map((call) => call[0])).toEqual([1, 2, 3, 4, 5]);
    // The default window: 08:00 and 1.1 px a minute, as the lesson test below measures it. No lanes: nothing was given to stand beside the lessons.
    expect(behind).toHaveBeenCalledWith(1, { startMinutes: 480, pxPerMinute: 1.1 }, undefined);
  });

  it("is drawn in the column it was given for, and takes no lane from the lessons beside it", () => {
    render(
      <TimetableGrid
        lessons={[makeLesson()]}
        behind={(day) => (day === 1 ? <div data-testid="layer" style={{ position: "absolute", top: 0, height: 66 }} /> : null)}
      />,
    );
    const layer = screen.getByTestId("layer");
    const lesson = screen.getByRole("button", { name: /Math/ });
    expect(layer.parentElement).toBe(lesson.parentElement);
    // The one lesson of the day keeps the whole column: a layer is not a lane.
    expect(lesson.style.width).toBe("calc(100% - 6px)");
    expect(screen.getAllByTestId("layer")).toHaveLength(1);
  });

  it("gives the layer the parts of the column that what stands beside the lessons has, and narrows only a lesson of its time", () => {
    const behind = vi.fn((_day: number, _scale: unknown, _lanes?: ReadonlyMap<string, { left: number; width: number }>) => null);
    const lessons = [makeLesson(), makeLesson({ id: "after", startMinutes: 660, endMinutes: 720, title: "Music" })];
    render(<TimetableGrid lessons={lessons} behind={behind} layOccupants={layBeside} occupants={[{ id: "beside-it", dayOfWeek: 1, startMinutes: 540, endMinutes: 600 }, { id: "alone", dayOfWeek: 3, startMinutes: 540, endMinutes: 600 }]} />);
    // Monday's lesson of the card's time keeps the left half; the later one is as wide as ever. The grid draws nothing for the card itself.
    expect(screen.getAllByRole("button")).toHaveLength(2);
    const lessonAt = (name: RegExp) => screen.getByRole("button", { name }).style;
    expect([lessonAt(/Math/).left, lessonAt(/Math/).width]).toEqual(["calc(0% + 3px)", "calc(50% - 6px)"]);
    expect(lessonAt(/Music/).width).toBe("calc(100% - 6px)");
    const lanesOf = (day: number) => behind.mock.calls.findLast((call) => call[0] === day)![2];
    expect(lanesOf(1)?.get("beside-it")).toEqual({ left: 0.5, width: 0.5 });
    expect(lanesOf(3)?.get("alone")).toEqual({ left: 0, width: 1 });
    expect(lanesOf(2)).toBeUndefined();
  });

  it("starts the part of what stands after a short lesson where the lesson's card ends, which is after the lesson does", () => {
    const behind = vi.fn((_day: number, _scale: { startMinutes: number; pxPerMinute: number }, _lanes?: ReadonlyMap<string, { clear?: number }>) => null);
    // The hours set the scale; the quarter is drawn at the least height of a card.
    const lessons = [makeLesson(), makeLesson({ id: "tue", dayOfWeek: 2, title: "Art" }), makeLesson({ id: "short", dayOfWeek: 3, startMinutes: 540, endMinutes: 555, title: "Music" })];
    render(<TimetableGrid lessons={lessons} behind={behind} layOccupants={layBeside} occupants={[{ id: "next", dayOfWeek: 3, startMinutes: 555, endMinutes: 615 }]} />);
    const [, scale, lanes] = behind.mock.calls.findLast((call) => call[0] === 3)!;
    const drawn = screen.getByRole("button", { name: /Music/ }).style;
    expect((lanes!.get("next")!.clear! - scale.startMinutes) * scale.pxPerMinute).toBeCloseTo(parseFloat(drawn.top) + parseFloat(drawn.height));
  });

  it("is laid exactly as before when there is nothing to stand beside", () => {
    const lessons = [makeLesson(), makeLesson({ id: "twin", title: "Music" }), makeLesson({ id: "tue", dayOfWeek: 2, title: "Art" })];
    const drawn = (ui: React.ReactElement) => {
      const { container, unmount } = render(ui);
      const html = container.innerHTML;
      unmount();
      return html;
    };
    const before = drawn(<TimetableGrid lessons={lessons} />);
    expect(drawn(<TimetableGrid lessons={lessons} layOccupants={layBeside} />)).toBe(before);
    expect(drawn(<TimetableGrid lessons={lessons} layOccupants={layBeside} occupants={[]} />)).toBe(before);
  });

  it("measures its hours and its days by them too", () => {
    render(<TimetableGrid lessons={[makeLesson()]} layOccupants={layBeside} occupants={[{ id: "late", dayOfWeek: 6, startMinutes: 18 * 60, endMinutes: 19 * 60 }]} />);
    // The last hour has no label of its own: a day that runs to 19 is labelled to 18.
    expect(screen.getByText("18:00")).toBeInTheDocument();
    expect(screen.getByText("saturday")).toBeInTheDocument();
  });

  it("is nothing when the caller gives none", () => {
    render(<TimetableGrid lessons={[makeLesson()]} />);
    expect(screen.queryByTestId("layer")).not.toBeInTheDocument();
  });
});

describe("TimetableGrid time axis and vertical placement", () => {
  it("labels interior hours of the default 08:00-16:00 window, omitting both edges", () => {
    render(<TimetableGrid lessons={[makeLesson()]} />);

    expect(screen.getByText("09:00")).toBeInTheDocument();
    expect(screen.getByText("15:00")).toBeInTheDocument();
    expect(screen.queryByText("08:00")).not.toBeInTheDocument();
    expect(screen.queryByText("16:00")).not.toBeInTheDocument();
  });

  it("positions a lesson from its start time and duration", () => {
    render(<TimetableGrid lessons={[makeLesson()]} />);

    // 09:00 with an 08:00 grid start: (540 - 480) * 1.1px = 66px down,
    // 60 minutes tall: 66px.
    const button = screen.getByRole("button", { name: /Math/ });
    expect(button.style.top).toBe("66px");
    expect(button.style.height).toBe("66px");
  });

  it("clamps a lesson far shorter than the school's own to a readable height", () => {
    // A school of hour-long lessons keeps the compact grid (1.1 px a minute),
    // and the odd quarter-hour pass in it would be 16.5px — under the floor.
    render(
      <TimetableGrid
        lessons={[
          makeLesson({ id: "a" }),
          makeLesson({ id: "b", dayOfWeek: 2 }),
          makeLesson({ id: "c", dayOfWeek: 3, startMinutes: 540, endMinutes: 555 }),
        ]}
      />,
    );

    const short = screen.getAllByRole("button", { name: /Math/ })[2]!;
    expect(short.style.height).toBe("28px");
  });

  describe("the grid is measured for the lessons it draws", () => {
    /*
     * A 40-minute lesson at the old fixed 1.1 px a minute was 44px, less 12px
     * of padding, leaving exactly two 16px rows — so the room began at pixel
     * 32 and was clipped through the middle of its letters. Half the week is
     * 40 minutes long at the school that reported it.
     */
    it("gives the school's usual lesson room for its three rows", () => {
      render(
        <TimetableGrid
          lessons={[
            makeLesson({ id: "a", startMinutes: 540, endMinutes: 580 }),
            makeLesson({ id: "b", dayOfWeek: 2, startMinutes: 540, endMinutes: 580 }),
          ]}
        />,
      );

      // 12px of padding plus three 16px rows is 60px, over 40 minutes: 1.5.
      expect(screen.getAllByRole("button", { name: /Math/ })[0]!.style.height).toBe("60px");
    });

    it("leaves a school of hour-long lessons the compact grid it had", () => {
      render(
        <TimetableGrid
          lessons={[
            makeLesson({ id: "a" }),
            makeLesson({ id: "b", dayOfWeek: 2 }),
          ]}
        />,
      );

      // 60 minutes wants 1.0 and the base is 1.1, so nothing is stretched.
      expect(screen.getAllByRole("button", { name: /Math/ })[0]!.style.height).toBe("66px");
    });

    it("does not stretch the day for one short pass among long ones", () => {
      render(
        <TimetableGrid
          lessons={[
            makeLesson({ id: "a" }),
            makeLesson({ id: "b", dayOfWeek: 2 }),
            makeLesson({ id: "c", dayOfWeek: 3, startMinutes: 540, endMinutes: 560 }),
          ]}
        />,
      );

      // Measured for the 60-minute plurality, not for the 20-minute outlier —
      // which would have asked for 3 px a minute and a day twice as tall.
      expect(screen.getAllByRole("button", { name: /Math/ })[0]!.style.height).toBe("66px");
    });

    it("measures for the shorter length when two are equally common", () => {
      // An even split of 40s and 60s: measuring for the 60s would cut every
      // 40-minute block, and measuring for the 40s costs the 60s nothing but
      // height they have no use for.
      // The hour-long ones FIRST, so the shorter length can only win on the
      // tie-break and not by being seen first.
      render(
        <TimetableGrid
          lessons={[
            makeLesson({ id: "a" }),
            makeLesson({ id: "b", dayOfWeek: 2 }),
            makeLesson({ id: "c", dayOfWeek: 3, startMinutes: 540, endMinutes: 580 }),
            makeLesson({ id: "d", dayOfWeek: 4, startMinutes: 540, endMinutes: 580 }),
          ]}
        />,
      );

      // 1.5 px a minute, so the 40-minute blocks are 60px and the hours 90px.
      const heights = screen
        .getAllByRole("button", { name: /Math/ })
        .map((button) => button.style.height);
      expect(heights).toEqual(["90px", "90px", "60px", "60px"]);
    });

    it("measures for the lessons and never for a duty beside them, which opens nothing (Rastvakt i vardagen)", async () => {
      const onLessonClick = vi.fn();
      render(
        <TimetableGrid
          onLessonClick={onLessonClick}
          lessons={[
            makeLesson({ id: "a" }),
            // Two fifteen-minute rastvaktspass would outnumber the one lesson.
            makeLesson({ id: "p1", title: "Rastvakt", dayOfWeek: 2, startMinutes: 600, endMinutes: 615, duty: true }),
            makeLesson({ id: "p2", title: "Rastvakt", dayOfWeek: 3, startMinutes: 600, endMinutes: 615, duty: true }),
          ]}
        />,
      );

      // The hour's 1.1 px a minute, not the pass's 2.2.
      expect(screen.getByRole("button", { name: /Math/ })!.style.height).toBe("66px");
      // A block, not a button: no role, no click, no pointer.
      expect(screen.queryByRole("button", { name: /Rastvakt/ })).toBeNull();
      const pass = document.querySelector<HTMLElement>('[data-lesson-id="p1"]')!;
      expect(pass.tagName).toBe("DIV");
      expect(pass.className).toContain("cursor-default");
      await userEvent.click(pass);
      expect(onLessonClick).not.toHaveBeenCalled();
    });

    it("draws a duty as one visible line of its own length, never into the lesson after it, and a relieved one dashed", () => {
      render(
        <TimetableGrid
          lessons={[
            makeLesson({ id: "a", startMinutes: 540, endMinutes: 600 }),
            makeLesson({ id: "b", startMinutes: 615, endMinutes: 675 }),
            makeLesson({
              id: "p",
              title: "Rastvakt",
              subtitle: "Vikarie tar passet · Skolgården",
              room: "Norra",
              startMinutes: 600,
              endMinutes: 610,
              duty: true,
              relieved: true,
            }),
          ]}
        />,
      );

      const pass = document.querySelector<HTMLElement>('[data-lesson-id="p"]')!;
      const next = document.querySelector<HTMLElement>('[data-lesson-id="b"]')!;
      // Ten minutes at 1.1 px, not a lesson's 28 px floor, and ending before 10:15 begins.
      expect(pass.style.height).toBe("11px");
      expect(parseFloat(pass.style.top) + parseFloat(pass.style.height)).toBeLessThanOrEqual(parseFloat(next.style.top));
      // What the eye reads, not textContent: the line outside every sr-only span holds
      // whose it is and where; "Rastvakt" is the edge's to say, and the screen reader's.
      const line = pass.querySelector<HTMLElement>(".truncate")!;
      const visible = [...line.childNodes].filter((node) => !(node instanceof HTMLElement && node.classList.contains("sr-only")));
      expect(visible.map((node) => node.textContent).join("")).toBe("Vikarie tar passet · Skolgården · Norra");
      expect(line.querySelector(".sr-only")!.textContent).toBe("Rastvakt · ");
      expect([...pass.querySelectorAll(".sr-only")].map((node) => node.textContent).join("")).not.toMatch(/Skolgården/);
      // Nothing to stand at: a dashed outline, which takes no height from ten minutes, and the
      // edge solid; untinted, but not struck through as a cancellation is.
      expect(pass.className).toContain("outline-dashed");
      expect(pass.className).not.toContain("border-dashed");
      expect(pass.className).not.toContain("line-through");
      // On the card, never see-through: a duty's time is a rast's, and the band's label is under it.
      expect(pass.style.backgroundColor).toBe("hsl(var(--card))");
      expect(pass.style.backgroundImage).toBe("");
    });

    it("caps the stretch so a short pass cannot run the day off the screen", () => {
      render(
        <TimetableGrid
          lessons={[makeLesson({ startMinutes: 540, endMinutes: 555 })]} />,
      );

      // 15 minutes wants 4 px a minute; the ceiling is 2.2.
      expect(screen.getByRole("button", { name: /Math/ })!.style.height).toBe("33px");
    });
  });

  describe("what a block says when the box is too small for it", () => {
    const detailed = (overrides: Partial<TimetableLesson> = {}) =>
      makeLesson({ subtitle: "7A", room: "A1", recurrenceNote: "PERIOD", ...overrides });

    it("folds the facts onto one line rather than letting the last be cut", () => {
      // Two 40-minute lessons: 60px, three rows of room, four rows wanted.
      render(
        <TimetableGrid
          lessons={[
            detailed({ id: "a", startMinutes: 540, endMinutes: 580 }),
            detailed({ id: "b", dayOfWeek: 2, startMinutes: 540, endMinutes: 580 }),
          ]}
        />,
      );

      expect(screen.getAllByText("7A · A1 · PERIOD")).toHaveLength(2);
      expect(screen.queryByText("A1")).not.toBeInTheDocument();
    });

    it("keeps a row of its own for each fact when they all fit", () => {
      render(
        <TimetableGrid
          lessons={[
            makeLesson({ id: "a", subtitle: "7A", room: "A1" }),
            makeLesson({ id: "b", dayOfWeek: 2, subtitle: "7A", room: "A1" }),
          ]}
        />,
      );

      // 66px holds three rows and three are wanted, so nothing is folded.
      expect(screen.getAllByText("A1")).toHaveLength(2);
      expect(screen.queryByText("7A · A1")).not.toBeInTheDocument();
    });

    it("says only the title when even one fact would not fit", () => {
      render(
        <TimetableGrid
          lessons={[
            makeLesson({ id: "a" }),
            makeLesson({ id: "b", dayOfWeek: 2 }),
            detailed({ id: "c", dayOfWeek: 3, startMinutes: 540, endMinutes: 555 }),
          ]}
        />,
      );

      // 28px is one row, and a half-drawn second row is not information. The
      // facts are still there for a reader who is listening, and on the
      // tooltip for one who is not.
      const short = screen.getAllByRole("button", { name: /Math/ })[2]!;
      // The last sr-only span; the first says the lesson's day and time.
      expect([...short.querySelectorAll(".sr-only")].at(-1)?.textContent).toBe("7A · A1 · PERIOD");
      expect(
        [...short.querySelectorAll("div")].some(
          (row) => row.textContent === "7A · A1 · PERIOD",
        ),
      ).toBe(false);
    });

    it("carries the whole lesson, and its clock, on the block itself", () => {
      /*
       * Whatever the box holds, the rest has to be readable without opening
       * the editor — and the time is here for a second reason: the axis is
       * hourly and a 40-minute lesson starts between its lines.
       */
      render(
        <TimetableGrid
          lessons={[detailed({ startMinutes: 545, endMinutes: 585 })]} />,
      );

      expect(screen.getByRole("button", { name: /Math/ }).title).toBe(
        "09:05-09:45 · Math · 7A · A1 · PERIOD",
      );
    });

    it("puts the pupils' extra time on the hover text and nowhere else", () => {
      /*
       * The rule that refuses the next slot, made readable.
       *
       * The pupils may be occupied well past the rectangle — ombyte before
       * idrotten, dusch after it — and the rectangle is sized by the clock, so
       * there is nowhere in it to say so. Folding the minutes into
       * startMinutes/endMinutes was the alternative and is wrong: a 60-minute
       * lesson would be drawn as 90 and every timetable would read longer than
       * the school teaches.
       *
       * So it belongs to the tooltip, LAST, and not to `facts` — which is also
       * what the block prints when it has room, and a fourth line there would
       * push a real subject or a period badge out of a block that fits three.
       */
      render(
        <TimetableGrid
          lessons={[
            detailed({
              startMinutes: 540,
              endMinutes: 600,
              pupilTimeNote: "Eleverna upptagna 08:50–10:20",
            }),
          ]}
        />,
      );

      const block = screen.getByRole("button", { name: /Math/ });
      expect(block.title).toBe(
        "09:00-10:00 · Math · 7A · A1 · PERIOD · Eleverna upptagna 08:50–10:20",
      );
      // Not in the block, and not in the line a screen reader is given when the
      // facts do not fit: both are built from `facts`.
      expect(block.textContent).not.toContain("Eleverna");
      // And the geometry is still the teaching hour. 09:00-10:00 in the default
      // 08:00-16:00 window at 1.1 px/min is 66px from the top, 66px tall.
      expect(block.style.top).toBe("66px");
      expect(block.style.height).toBe("66px");
    });

    it("leaves the hover text exactly as it was for a lesson with no extra time", () => {
      // Which is every lesson at nearly every school: an absent note must not
      // leave a trailing separator on the tooltip.
      render(<TimetableGrid lessons={[detailed({ startMinutes: 540, endMinutes: 600 })]} />);

      expect(screen.getByRole("button", { name: /Math/ }).title).toBe(
        "09:00-10:00 · Math · 7A · A1 · PERIOD",
      );
    });
  });

  it("widens the hour window to fit early and late lessons", () => {
    render(
      <TimetableGrid
        lessons={[makeLesson({ startMinutes: 435, endMinutes: 1050 })]} // 07:15-17:30
      />,
    );

    // Window becomes 07:00-18:00, so 08:00 and 17:00 gain labels while the
    // new edges stay unlabelled.
    expect(screen.getByText("08:00")).toBeInTheDocument();
    expect(screen.getByText("17:00")).toBeInTheDocument();
    expect(screen.queryByText("07:00")).not.toBeInTheDocument();
    expect(screen.queryByText("18:00")).not.toBeInTheDocument();

    // Placement is now relative to the 07:00 start: (435 - 420) * 1.1 = 16.5px.
    expect(screen.getByRole("button", { name: /Math/ }).style.top).toBe("16.5px");
  });
});

describe("TimetableGrid overlap lanes", () => {
  it("splits overlapping lessons into side-by-side lanes", () => {
    render(
      <TimetableGrid
        lessons={[
          makeLesson({ id: "a", title: "Algebra", startMinutes: 540, endMinutes: 600 }),
          makeLesson({ id: "b", title: "Biology", startMinutes: 570, endMinutes: 630 }),
        ]}
      />,
    );

    const algebra = screen.getByRole("button", { name: /Algebra/ });
    const biology = screen.getByRole("button", { name: /Biology/ });
    expect(algebra.style.left).toBe("calc(0% + 3px)");
    expect(algebra.style.width).toBe("calc(50% - 6px)");
    expect(biology.style.left).toBe("calc(50% + 3px)");
    expect(biology.style.width).toBe("calc(50% - 6px)");
  });

  it("prints the share badge without taking a lane for it", () => {
    render(
      <TimetableGrid
        lessons={[
          makeLesson({
            id: "a",
            title: "Algebra",
            share: "2/4",
            shareLabel: "2 av 4 elever i 4.1",
          }),
        ]}
      />,
    );

    const algebra = screen.getByRole("button", { name: /Algebra/ });
    expect(algebra.textContent).toContain("2/4");
    // Spelled out for a reader who cannot see it. "2/4" alone is a riddle.
    expect(algebra.textContent).toContain("2 av 4 elever i 4.1");
    // And still the whole column. layoutDay applies ONE laneCount to a whole
    // day, so a lane for these badges would narrow every card on the day —
    // which is the same reason the lunch bands are drawn behind the lessons
    // rather than beside them.
    expect(algebra.style.width).toBe("calc(100% - 6px)");
  });

  it("has a place for a mark in the card's corner, as words, and draws nothing where there is none", () => {
    render(
      <TimetableGrid
        lessons={[
          makeLesson({ id: "a", title: "Algebra" }),
          makeLesson({ id: "b", title: "Biologi", startMinutes: 660, endMinutes: 720, mark: "Undantag", markLabel: "ramtiden" }),
        ]}
      />,
    );
    const algebra = screen.getByRole("button", { name: /Algebra/ });
    const biologi = screen.getByRole("button", { name: /Biologi/ });
    expect(algebra.querySelector("[data-lesson-mark]")).toBeNull();
    const mark = biologi.querySelector("[data-lesson-mark]");
    expect(mark).toHaveTextContent("Undantag");
    // Not by colour alone, and a screen reader is told what for.
    expect(mark).toHaveAttribute("title", "ramtiden");
    expect(biologi.textContent).toContain("Undantag ramtiden");
    // The mark is among the badges: it takes no lane and no width.
    expect(biologi.style.width).toBe(algebra.style.width);
  });

  it("says the word of the mark once to a screen reader when its sentence starts with the word: 'Undantag Undantag: ...' was read twice (g487 L-3)", () => {
    const marked = makeLesson({ id: "b", title: "Biologi", mark: "Undantag", markLabel: "Undantag: lektionen står mot ramtiden med flit." });
    const { rerender } = render(<TimetableGrid lessons={[makeLesson({ id: "a", title: "Algebra" }), marked]} />);
    // Wide: the word is drawn, and hidden from the reader, whose sentence begins with it.
    let button = screen.getByRole("button", { name: /Biologi/ });
    expect(button.querySelector("[data-lesson-mark] > [aria-hidden='true']")).toHaveTextContent("Undantag");
    expect(button).toHaveAccessibleName(expect.stringMatching(/Undantag: lektionen står mot ramtiden med flit\./));
    expect(button).not.toHaveAccessibleName(expect.stringMatching(/Undantag\s+Undantag/));
    // Narrow: the sign's text is the sentence as it is.
    rerender(<TimetableGrid lessons={[makeLesson({ id: "a", title: "Algebra" }), marked, makeLesson({ id: "c", title: "Kemi" })]} />);
    button = screen.getByRole("button", { name: /Biologi/ });
    expect(button.querySelector("[data-lesson-mark] > .sr-only")?.textContent).toBe("Undantag: lektionen står mot ramtiden med flit.");
  });

  it("says the word once on a block's card too, whose sentence names the member before the word: 'Undantag Franska: Undantag: ...' (g487 L-3)", () => {
    const marked = makeLesson({ id: "b", title: "Biologi", mark: "Undantag", markLabel: "Franska: Undantag: ramtiden." });
    render(<TimetableGrid lessons={[makeLesson({ id: "a", title: "Algebra" }), marked]} />);
    const button = screen.getByRole("button", { name: /Biologi/ });
    expect(button).not.toHaveAccessibleName(expect.stringMatching(/Undantag\s*Franska/));
    expect(button).toHaveAccessibleName(expect.stringMatching(/Franska: Undantag: ramtiden\./));
  });

  it("draws the mark as the word on a day of up to two lanes, and as a sign on a day of three or more, where the card is too narrow for the word and it would take the lesson's name", () => {
    const marked = makeLesson({ id: "b", title: "Biologi", mark: "Undantag", markLabel: "ramtiden" });
    const { rerender } = render(<TimetableGrid lessons={[makeLesson({ id: "a", title: "Algebra" }), marked]} />);
    const word = screen.getByRole("button", { name: /Biologi/ }).querySelector("[data-lesson-mark]")!;
    expect(word.querySelector("svg")).toBeNull();
    expect(word.querySelector(":scope > .sr-only")?.textContent).not.toContain("Undantag");
    expect(word.textContent).toBe("Undantag ramtiden");

    rerender(<TimetableGrid lessons={[makeLesson({ id: "a", title: "Algebra" }), marked, makeLesson({ id: "c", title: "Kemi" })]} />);
    const sign = screen.getByRole("button", { name: /Biologi/ }).querySelector("[data-lesson-mark]")!;
    // A sign beside nothing drawn, and the same words for a screen reader and on the hover.
    expect(sign.querySelector("svg")).not.toBeNull();
    expect(sign.querySelector(":scope > .sr-only")?.textContent).toBe("Undantag ramtiden");
    expect(sign.textContent).toBe("Undantag ramtiden");
    expect(sign).toHaveAttribute("title", "ramtiden");
  });

  it("tells a clash in words: the card's name says what it clashes with after what the lesson is, and its hover says it too", () => {
    render(
      <TimetableGrid
        lessons={[
          makeLesson({ id: "a", title: "Algebra", conflicted: true, conflictNote: "Läraren har Kemi 8B onsdag 14:10–15:10." }),
          makeLesson({ id: "b", title: "Biologi", startMinutes: 660, endMinutes: 720, conflicted: true }),
          makeLesson({ id: "c", title: "Chemi", startMinutes: 780, endMinutes: 840 }),
        ]}
      />,
    );
    const algebra = screen.getByRole("button", { name: /Algebra/ });
    // A drawing tells a screen reader nothing: "clash" (the mock says the key) and the words, after the lesson.
    expect(algebra.textContent).toMatch(/Algebra.*clash: Läraren har Kemi 8B onsdag 14:10–15:10\./);
    expect(algebra).toHaveAttribute("title", expect.stringContaining("clash: Läraren har Kemi 8B"));
    // The words are on their way, or there are none: it still says that it clashes.
    expect(screen.getByRole("button", { name: /Biologi/ }).textContent).toMatch(/clash$/);
    expect(screen.getByRole("button", { name: /Chemi/ }).textContent).not.toContain("clash");
  });

  it("lets back-to-back lessons share a full-width lane", () => {
    render(
      <TimetableGrid
        lessons={[
          makeLesson({ id: "a", title: "Algebra", startMinutes: 540, endMinutes: 600 }),
          makeLesson({ id: "b", title: "Biology", startMinutes: 600, endMinutes: 660 }),
        ]}
      />,
    );

    expect(screen.getByRole("button", { name: /Algebra/ }).style.width).toBe(
      "calc(100% - 6px)",
    );
    expect(screen.getByRole("button", { name: /Biology/ }).style.left).toBe(
      "calc(0% + 3px)",
    );
  });

  it("applies the day's lane count even to lessons that overlap nothing (pins current behaviour)", () => {
    // layoutDay computes one laneCount for the whole day, so a lesson far away
    // from the overlapping pair is still narrowed to 50%. Pinned deliberately:
    // per-cluster widths would be a behaviour change, not a bugfix.
    render(
      <TimetableGrid
        lessons={[
          makeLesson({ id: "a", title: "Algebra", startMinutes: 540, endMinutes: 600 }),
          makeLesson({ id: "b", title: "Biology", startMinutes: 570, endMinutes: 630 }),
          makeLesson({ id: "c", title: "Chemistry", startMinutes: 700, endMinutes: 760 }),
        ]}
      />,
    );

    const chemistry = screen.getByRole("button", { name: /Chemistry/ });
    expect(chemistry.style.width).toBe("calc(50% - 6px)");
    expect(chemistry.style.left).toBe("calc(0% + 3px)");
  });
});

describe("TimetableGrid lesson appearance", () => {
  it("derives the tint and the accent border from the subject color, and writes the title in the foreground", () => {
    render(<TimetableGrid lessons={[makeLesson({ color: "#6366f1", room: "Room 214" })]} />);

    const button = screen.getByRole("button", { name: /Math/ });
    // #6366f1 + "1a" alpha suffix for the tint.
    expect(button).toHaveStyle({
      backgroundColor: "rgba(99, 102, 241, 0.1)",
      borderLeftColor: "#6366f1",
    });
    // Never the subject's colour as ink: a school picks any colour, and some
    // fail AA on their own tint (green 2.95:1).
    expect(screen.getByText("Math")).toHaveClass("text-foreground");
    expect(screen.getByText("Math").getAttribute("style") ?? "").not.toContain("color");
    expect(screen.getByText("Room 214")).toHaveClass("text-foreground/80");
  });

  it("renders subtitle and room lines when present", () => {
    render(
      <TimetableGrid lessons={[makeLesson({ subtitle: "Class 9B", room: "Room 214" })]} />,
    );

    expect(screen.getByText("Class 9B")).toBeInTheDocument();
    expect(screen.getByText("Room 214")).toBeInTheDocument();
  });

  it("strikes through cancelled lessons at full strength, untinted and dashed", () => {
    render(<TimetableGrid lessons={[makeLesson({ cancelled: true, room: "Room 214" })]} />);

    const button = screen.getByRole("button", { name: /Math/ });
    expect(button).toHaveClass("line-through", "border-dashed");
    // Said, not only struck through: the mock translator returns the key.
    expect(button).toHaveAccessibleName(/^1 09:00–10:00, CANCELLED, Math/);
    // Faded to 45 % the text measured 1.7:1; it has to be readable.
    expect(button.className).not.toMatch(/\bopacity-/);
    expect(button).toHaveStyle({ backgroundColor: "rgba(0, 0, 0, 0)" });
    expect(screen.getByText("Math")).toHaveClass("text-muted-foreground");
    expect(screen.getByText("Room 214")).toHaveClass("text-muted-foreground");
  });

  it("says the mark's sentence on the hover of the whole card, as it says a clash's, and adds nothing to a card without a mark", () => {
    render(
      <TimetableGrid
        lessons={[
          makeLesson({ id: "a", title: "Algebra" }),
          makeLesson({ id: "b", title: "Biologi", startMinutes: 660, endMinutes: 720, mark: "Undantag", markLabel: "Undantag: lektionen står mot ramtiden med flit." }),
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: /Biologi/ }).getAttribute("title")).toMatch(/Biologi.*Undantag: lektionen står mot ramtiden med flit\.$/);
    expect(screen.getByRole("button", { name: /Algebra/ }).getAttribute("title")).toBe("09:00-10:00 · Algebra");
  });

  it("marks conflicted lessons with a red ring and warning icon", () => {
    const { container } = render(
      <TimetableGrid lessons={[makeLesson({ conflicted: true })]} />,
    );

    expect(screen.getByRole("button", { name: /Math/ })).toHaveClass("ring-2");
    // The lucide icon is decorative (no accessible name), so we fall back to
    // its stable class name.
    expect(container.querySelector("svg.lucide-triangle-alert")).not.toBeNull();
  });

  it("shows a lock badge on pinned lessons", () => {
    const { container } = render(<TimetableGrid lessons={[makeLesson({ locked: true })]} />);

    // Decorative icon, no accessible handle - queried by lucide class.
    expect(container.querySelector("svg.lucide-lock")).not.toBeNull();
  });

  it("shows the remote editor's label as a soft-lock badge", () => {
    render(<TimetableGrid lessons={[makeLesson({ remoteEditor: "Anna B" })]} />);

    const badge = screen.getByTitle("Anna B");
    expect(badge).toHaveTextContent("Anna B");
  });

  it("outlines lessons that are in the current selection", () => {
    render(
      <TimetableGrid
        lessons={[makeLesson(), makeLesson({ id: "other", title: "Physics", dayOfWeek: 2 })]}
        selectedIds={new Set(["math-mon"])}
      />,
    );

    // The FOREGROUND colour: every block is its subject's colour at a tenth
    // of an opacity, so a mid-blue outline read on the green lessons and
    // vanished on the blue ones.
    expect(screen.getByRole("button", { name: /Math/ })).toHaveClass("outline-foreground");
    expect(screen.getByRole("button", { name: /Physics/ })).not.toHaveClass(
      "outline-foreground",
    );
  });

  it("marks a selected lesson with a badge that does not depend on colour", () => {
    // A rektor asked how to tell what shift-click had picked. The outline was
    // the only answer and it competed with the subject's own colour; an icon
    // settles one block on its own, and reaches a screen reader too.
    render(
      <TimetableGrid
        lessons={[makeLesson(), makeLesson({ id: "other", title: "Physics", dayOfWeek: 2 })]}
        selectedIds={new Set(["math-mon"])}
      />,
    );

    expect(screen.getByRole("button", { name: /Math/ }).textContent).toContain("selected");
    expect(screen.getByRole("button", { name: /Physics/ }).textContent).not.toContain(
      "selected",
    );
  });
});

describe("TimetableGrid clicks in read-only mode", () => {
  it("opens a lesson on click, passing the caller's own lesson object", async () => {
    const user = userEvent.setup();
    const onLessonClick = vi.fn();
    const lesson = makeLesson();
    render(<TimetableGrid lessons={[lesson]} onLessonClick={onLessonClick} />);

    await user.click(screen.getByRole("button", { name: /Math/ }));

    expect(onLessonClick).toHaveBeenCalledTimes(1);
    // Not the internally positioned copy: lane/laneCount are layout state and
    // stay inside the grid, matching what the editable pointer path passes.
    // toHaveBeenCalledWith compares structurally, so identity is asserted on
    // its own — a copy without the lane fields would still pass the first.
    expect(onLessonClick).toHaveBeenCalledWith(lesson);
    const received = onLessonClick.mock.calls[0]![0] as Record<string, unknown>;
    expect(received).toBe(lesson);
    expect(received).not.toHaveProperty("lane");
    expect(received).not.toHaveProperty("laneCount");
  });

  it("uses a pointer cursor only when a click would do something", () => {
    const { rerender } = render(
      <TimetableGrid lessons={[makeLesson()]} onLessonClick={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: /Math/ })).toHaveClass("cursor-pointer");

    rerender(<TimetableGrid lessons={[makeLesson()]} />);
    expect(screen.getByRole("button", { name: /Math/ })).toHaveClass("cursor-default");
  });
});

describe("TimetableGrid pointer editing", () => {
  it("treats press-and-release without movement as a click on the original lesson", () => {
    mockGridGeometry();
    const lesson = makeLesson();
    const onLessonClick = vi.fn();
    const onLessonChange = vi.fn();
    render(
      <TimetableGrid
        lessons={[lesson]}
        editable
        onLessonClick={onLessonClick}
        onLessonChange={onLessonChange}
      />,
    );

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerUp({ clientX: 100, clientY: 110 });

    // Exactly the lesson object that was passed in - not the positioned copy.
    expect(onLessonClick).toHaveBeenCalledWith(lesson);
    expect(onLessonChange).not.toHaveBeenCalled();
  });

  it("treats shift+release as a selection toggle instead of opening", () => {
    mockGridGeometry();
    const onLessonClick = vi.fn();
    const onToggleSelect = vi.fn();
    render(
      <TimetableGrid
        lessons={[makeLesson()]}
        editable
        onLessonClick={onLessonClick}
        onToggleSelect={onToggleSelect}
      />,
    );

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerUp({ clientX: 100, clientY: 110, shiftKey: true });

    expect(onToggleSelect).toHaveBeenCalledWith("math-mon");
    expect(onLessonClick).not.toHaveBeenCalled();
  });

  it("still counts as a click when the pointer wobbles below the drag threshold", () => {
    mockGridGeometry();
    const onLessonClick = vi.fn();
    const onLessonChange = vi.fn();
    render(
      <TimetableGrid
        lessons={[makeLesson()]}
        editable
        onLessonClick={onLessonClick}
        onLessonChange={onLessonChange}
      />,
    );

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerMove({ clientX: 102, clientY: 111 }); // dx+dy = 3 < 5px threshold
    pointerUp({ clientX: 102, clientY: 111 });

    expect(onLessonClick).toHaveBeenCalledTimes(1);
    expect(onLessonChange).not.toHaveBeenCalled();
  });

  it("shows a snapped ghost during a move drag and commits the new slot on drop", () => {
    mockGridGeometry();
    const onLessonClick = vi.fn();
    const onLessonChange = vi.fn();
    const validateChange = vi.fn().mockReturnValue(true);
    const { container } = render(
      <TimetableGrid
        lessons={[makeLesson()]}
        editable
        onLessonClick={onLessonClick}
        onLessonChange={onLessonChange}
        validateChange={validateChange}
      />,
    );

    // Grab the 09:00 lesson 40 minutes in (clientY 110 -> minute 580),
    // then drag to day 3 at minute 590: start snaps to 590-40 = 550.
    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerMove({ clientX: 300, clientY: 121 });

    const expectedChange = { dayOfWeek: 3, startMinutes: 550, endMinutes: 610 };
    expect(validateChange).toHaveBeenLastCalledWith("math-mon", expectedChange);

    const ghost = queryGhost(container);
    expect(ghost).not.toBeNull();
    expect(ghost).toHaveTextContent("09:10–10:10");
    // The success token, not a raw emerald: the design overhaul's colours are
    // tokens only, so the two themes are tuned in one place.
    expect(ghost).toHaveClass("border-success");
    expect(screen.getByRole("button", { name: /Math/ })).toHaveClass("opacity-40");

    pointerUp({ clientX: 300, clientY: 121 });

    expect(onLessonChange).toHaveBeenCalledTimes(1);
    expect(onLessonChange).toHaveBeenCalledWith("math-mon", expectedChange);
    expect(onLessonClick).not.toHaveBeenCalled();
    expect(queryGhost(container)).toBeNull();
  });

  it("clamps a move drag to the top of the visible day", () => {
    mockGridGeometry();
    const onLessonChange = vi.fn();
    render(
      <TimetableGrid lessons={[makeLesson()]} editable onLessonChange={onLessonChange} />,
    );

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerMove({ clientX: 100, clientY: 5 }); // would start at 07:25, clamps to 08:00
    pointerUp({ clientX: 100, clientY: 5 });

    expect(onLessonChange).toHaveBeenCalledWith("math-mon", {
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
    });
  });

  it("reports an invalid drop instead of committing it", () => {
    mockGridGeometry();
    const onLessonChange = vi.fn();
    const onInvalidDrop = vi.fn();
    const validateChange = vi.fn().mockReturnValue(false);
    const { container } = render(
      <TimetableGrid
        lessons={[makeLesson()]}
        editable
        onLessonChange={onLessonChange}
        onInvalidDrop={onInvalidDrop}
        validateChange={validateChange}
      />,
    );

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerMove({ clientX: 300, clientY: 121 });

    // The destructive token rather than a raw red (tokens only, as above).
    expect(queryGhost(container)).toHaveClass("border-destructive");

    pointerUp({ clientX: 300, clientY: 121 });

    expect(onInvalidDrop).toHaveBeenCalledWith("math-mon", {
      dayOfWeek: 3,
      startMinutes: 550,
      endMinutes: 610,
    });
    expect(onLessonChange).not.toHaveBeenCalled();
  });

  it("commits nothing when a moved lesson is dropped back on its original slot", () => {
    mockGridGeometry();
    const onLessonClick = vi.fn();
    const onLessonChange = vi.fn();
    render(
      <TimetableGrid
        lessons={[makeLesson()]}
        editable
        onLessonClick={onLessonClick}
        onLessonChange={onLessonChange}
      />,
    );

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    // Horizontal wiggle past the threshold within the same day and minute:
    // the ghost equals the origin slot.
    pointerMove({ clientX: 110, clientY: 110 });
    pointerUp({ clientX: 110, clientY: 110 });

    expect(onLessonChange).not.toHaveBeenCalled();
    expect(onLessonClick).not.toHaveBeenCalled(); // it moved, so it is not a click either
  });

  it("cancels an in-flight drag when the system takes the pointer (pointercancel), and a pointer of another finger leaves it alone (mr-7)", () => {
    mockGridGeometry();
    const onLessonChange = vi.fn();
    const { container } = render(<TimetableGrid lessons={[makeLesson()]} editable onLessonChange={onLessonChange} />);

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerMove({ clientX: 300, clientY: 121 });
    expect(queryGhost(container)).not.toBeNull();

    pointerCancel({ pointerId: 2 });
    expect(queryGhost(container)).not.toBeNull();
    pointerCancel();
    expect(queryGhost(container)).toBeNull();

    pointerUp({ clientX: 300, clientY: 121 });
    expect(onLessonChange).not.toHaveBeenCalled();
  });

  it("cancels an in-flight drag on Escape", () => {
    mockGridGeometry();
    const onLessonClick = vi.fn();
    const onLessonChange = vi.fn();
    const onInvalidDrop = vi.fn();
    const { container } = render(
      <TimetableGrid
        lessons={[makeLesson()]}
        editable
        onLessonClick={onLessonClick}
        onLessonChange={onLessonChange}
        onInvalidDrop={onInvalidDrop}
      />,
    );

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerMove({ clientX: 300, clientY: 121 });
    expect(queryGhost(container)).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(queryGhost(container)).toBeNull();

    pointerUp({ clientX: 300, clientY: 121 });

    expect(onLessonChange).not.toHaveBeenCalled();
    expect(onInvalidDrop).not.toHaveBeenCalled();
    expect(onLessonClick).not.toHaveBeenCalled();
  });

  it("resizes from the bottom handle, changing only the end time", () => {
    mockGridGeometry();
    const onLessonChange = vi.fn();
    render(
      <TimetableGrid lessons={[makeLesson()]} editable onLessonChange={onLessonChange} />,
    );

    // clientY 525 is within 8px of the mocked bottom edge (528) -> resize mode.
    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 525 });
    // Pointer wanders into day 3, but a resize keeps the origin day.
    pointerMove({ clientX: 300, clientY: 121 }); // minute 590
    pointerUp({ clientX: 300, clientY: 121 });

    expect(onLessonChange).toHaveBeenCalledWith("math-mon", {
      dayOfWeek: 1,
      startMinutes: 540,
      endMinutes: 590,
    });
  });

  it("clamps a resize between the minimum duration and the end of the day", () => {
    mockGridGeometry();
    const onLessonChange = vi.fn();
    render(
      <TimetableGrid lessons={[makeLesson()]} editable onLessonChange={onLessonChange} />,
    );

    const button = screen.getByRole("button", { name: /Math/ });

    // Drag the end far above the start: clamps to start + 15 minutes.
    pointerDown(button, { clientX: 100, clientY: 525 });
    pointerMove({ clientX: 100, clientY: 20 });
    pointerUp({ clientX: 100, clientY: 20 });
    expect(onLessonChange).toHaveBeenNthCalledWith(1, "math-mon", {
      dayOfWeek: 1,
      startMinutes: 540,
      endMinutes: 555,
    });

    // Drag the end far below the grid: clamps to 16:00 (960).
    pointerDown(button, { clientX: 100, clientY: 525 });
    pointerMove({ clientX: 100, clientY: 700 });
    pointerUp({ clientX: 100, clientY: 700 });
    expect(onLessonChange).toHaveBeenNthCalledWith(2, "math-mon", {
      dayOfWeek: 1,
      startMinutes: 540,
      endMinutes: 960,
    });
  });

  it("ignores pointer editing when not editable", () => {
    mockGridGeometry();
    const onLessonChange = vi.fn();
    render(<TimetableGrid lessons={[makeLesson()]} onLessonChange={onLessonChange} />);

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerMove({ clientX: 300, clientY: 121 });
    pointerUp({ clientX: 300, clientY: 121 });

    expect(onLessonChange).not.toHaveBeenCalled();
  });
});

describe("TimetableGrid keyboard editing", () => {
  it("moves the lesson 15 minutes with ArrowDown/ArrowUp", () => {
    const onLessonChange = vi.fn();
    render(
      <TimetableGrid lessons={[makeLesson()]} editable onLessonChange={onLessonChange} />,
    );
    const button = screen.getByRole("button", { name: /Math/ });

    fireEvent.keyDown(button, { key: "ArrowDown" });
    expect(onLessonChange).toHaveBeenNthCalledWith(1, "math-mon", {
      dayOfWeek: 1,
      startMinutes: 555,
      endMinutes: 615,
    });

    fireEvent.keyDown(button, { key: "ArrowUp" });
    expect(onLessonChange).toHaveBeenNthCalledWith(2, "math-mon", {
      dayOfWeek: 1,
      startMinutes: 525,
      endMinutes: 585,
    });
  });

  it("moves the lesson across days with ArrowRight, clamped at the grid edges", () => {
    const onLessonChange = vi.fn();
    render(
      <TimetableGrid lessons={[makeLesson()]} editable onLessonChange={onLessonChange} />,
    );
    const button = screen.getByRole("button", { name: /Math/ });

    fireEvent.keyDown(button, { key: "ArrowRight" });
    expect(onLessonChange).toHaveBeenCalledWith("math-mon", {
      dayOfWeek: 2,
      startMinutes: 540,
      endMinutes: 600,
    });

    // Monday is the first column: ArrowLeft clamps back to day 1, which is a
    // no-op and must not fire a change.
    onLessonChange.mockClear();
    fireEvent.keyDown(button, { key: "ArrowLeft" });
    expect(onLessonChange).not.toHaveBeenCalled();
  });

  it("names each lesson with its day and time, which the eye reads off the column and the axis", () => {
    render(
      <TimetableGrid
        lessons={[makeLesson(), makeLesson({ id: "math-wed", dayOfWeek: 3, startMinutes: 640, endMinutes: 700 })]}
      />,
    );
    // The mock translator returns the key: "1" is Måndag, "3" Onsdag.
    expect(screen.getByRole("button", { name: /^1 09:00–10:00, Math/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^3 10:40–11:40, Math/ })).toBeInTheDocument();
  });

  it("keeps focus on a lesson an arrow key moved to another day, once it is redrawn there", () => {
    const onLessonChange = vi.fn();
    const { rerender } = render(
      <TimetableGrid lessons={[makeLesson()]} editable onLessonChange={onLessonChange} />,
    );
    const before = screen.getByRole("button", { name: /Math/ });
    before.focus();
    fireEvent.keyDown(before, { key: "ArrowRight" });
    expect(onLessonChange).toHaveBeenCalled();

    // The page saves and refetches; the lesson comes back in Tuesday's
    // column, a new button, and focus would otherwise be left on <body>.
    rerender(
      <TimetableGrid lessons={[makeLesson({ dayOfWeek: 2 })]} editable onLessonChange={onLessonChange} />,
    );
    const after = screen.getByRole("button", { name: /^2 09:00–10:00, Math/ });
    expect(after).not.toBe(before);
    expect(after).toHaveFocus();
  });

  it("does not pull focus to a moved lesson the person has already left", () => {
    const onLessonChange = vi.fn();
    const { rerender } = render(
      <>
        <TimetableGrid lessons={[makeLesson()]} editable onLessonChange={onLessonChange} />
        <input aria-label="elsewhere" />
      </>,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: /Math/ }), { key: "ArrowRight" });
    screen.getByRole("textbox", { name: "elsewhere" }).focus();
    rerender(
      <>
        <TimetableGrid lessons={[makeLesson({ dayOfWeek: 2 })]} editable onLessonChange={onLessonChange} />
        <input aria-label="elsewhere" />
      </>,
    );
    expect(screen.getByRole("textbox", { name: "elsewhere" })).toHaveFocus();
  });

  it("suppresses no-op moves at the top and bottom of the day", () => {
    const onLessonChange = vi.fn();
    const validateChange = vi.fn().mockReturnValue(true);
    render(
      <TimetableGrid
        lessons={[
          makeLesson({ id: "first", title: "First", startMinutes: 480, endMinutes: 540 }),
          makeLesson({
            id: "last",
            title: "Last",
            dayOfWeek: 2,
            startMinutes: 900,
            endMinutes: 960,
          }),
        ]}
        editable
        onLessonChange={onLessonChange}
        validateChange={validateChange}
      />,
    );

    fireEvent.keyDown(screen.getByRole("button", { name: /First/ }), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByRole("button", { name: /Last/ }), { key: "ArrowDown" });

    expect(onLessonChange).not.toHaveBeenCalled();
    expect(validateChange).not.toHaveBeenCalled();
  });

  it("routes rejected keyboard moves to onInvalidDrop", () => {
    const onLessonChange = vi.fn();
    const onInvalidDrop = vi.fn();
    render(
      <TimetableGrid
        lessons={[makeLesson()]}
        editable
        onLessonChange={onLessonChange}
        validateChange={() => false}
        onInvalidDrop={onInvalidDrop}
      />,
    );

    fireEvent.keyDown(screen.getByRole("button", { name: /Math/ }), { key: "ArrowDown" });

    expect(onInvalidDrop).toHaveBeenCalledWith("math-mon", {
      dayOfWeek: 1,
      startMinutes: 555,
      endMinutes: 615,
    });
    expect(onLessonChange).not.toHaveBeenCalled();
  });

  it("opens the editor on Enter and toggles selection on Shift+Space", () => {
    const onLessonClick = vi.fn();
    const onToggleSelect = vi.fn();
    const lesson = makeLesson();
    render(
      <TimetableGrid
        lessons={[lesson]}
        editable
        onLessonClick={onLessonClick}
        onToggleSelect={onToggleSelect}
      />,
    );
    const button = screen.getByRole("button", { name: /Math/ });

    fireEvent.keyDown(button, { key: "Enter" });
    // Same object identity as the pointer path — no positioned copy.
    expect(onLessonClick.mock.calls[0]![0]).toBe(lesson);

    fireEvent.keyDown(button, { key: " ", shiftKey: true });
    expect(onToggleSelect).toHaveBeenCalledWith("math-mon");
    expect(onLessonClick).toHaveBeenCalledTimes(1);
  });
});

describe("TimetableGrid empty-slot clicks", () => {
  it("creates a slot at the clicked 15-minute boundary", () => {
    mockGridGeometry();
    const onSlotClick = vi.fn();
    render(<TimetableGrid lessons={[makeLesson()]} editable onSlotClick={onSlotClick} />);

    // The day-column background has no accessible role of its own (it is a
    // pure click target), so we reach it as the lesson button's parent.
    const column = screen.getByRole("button", { name: /Math/ }).parentElement as HTMLElement;

    fireEvent.click(column, { clientX: 100, clientY: 110 }); // minute 580 -> snaps down to 570
    expect(onSlotClick).toHaveBeenCalledWith(1, 570);

    // A click below the last full slot clamps to end-of-day minus the
    // minimum duration (960 - 15).
    fireEvent.click(column, { clientX: 100, clientY: 550 });
    expect(onSlotClick).toHaveBeenLastCalledWith(1, 945);
  });

  it("does not create a slot when the click lands on a lesson", () => {
    mockGridGeometry();
    const onSlotClick = vi.fn();
    render(<TimetableGrid lessons={[makeLesson()]} editable onSlotClick={onSlotClick} />);

    fireEvent.click(screen.getByRole("button", { name: /Math/ }), {
      clientX: 100,
      clientY: 110,
    });

    expect(onSlotClick).not.toHaveBeenCalled();
  });

  it("ignores background clicks when not editable", () => {
    mockGridGeometry();
    const onSlotClick = vi.fn();
    render(<TimetableGrid lessons={[makeLesson()]} onSlotClick={onSlotClick} />);

    const column = screen.getByRole("button", { name: /Math/ }).parentElement as HTMLElement;
    fireEvent.click(column, { clientX: 100, clientY: 110 });

    expect(onSlotClick).not.toHaveBeenCalled();
  });
});

describe("TimetableGrid date headers", () => {
  it("renders day/month under each weekday header and highlights today", () => {
    // Build the dates so that index 0 is today: the highlight must key off
    // calendar identity, not object identity.
    const today = new Date();
    const dates = Array.from(
      { length: 5 },
      (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + i),
    );
    const label = (d: Date) => `${d.getDate()}/${d.getMonth() + 1}`;

    render(<TimetableGrid lessons={[makeLesson()]} dates={dates} />);

    expect(screen.getByText(label(dates[0] as Date))).toHaveClass("text-accent-foreground");
    expect(screen.getByText(label(dates[1] as Date))).not.toHaveClass(
      "text-accent-foreground",
    );
  });

  it("omits the date line entirely when no dates are supplied", () => {
    render(<TimetableGrid lessons={[makeLesson()]} />);

    // No "d/m" text anywhere in the header.
    expect(screen.queryByText(/^\d{1,2}\/\d{1,2}$/)).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Bands — the lunch drawn behind the lessons
// ---------------------------------------------------------------------------

describe("bands", () => {
  const band = (overrides: Partial<TimetableBand> = {}): TimetableBand => ({
    id: "b1",
    dayOfWeek: 1,
    startMinutes: 11 * 60,
    endMinutes: 11 * 60 + 30,
    label: "Lunch",
    ...overrides,
  });

  it("draws a band on the day it names", () => {
    render(<TimetableGrid lessons={[]} bands={[band()]} />);
    expect(screen.getByText("Lunch")).toBeTruthy();
  });

  it("must never swallow a click meant for the column", () => {
    /*
     * handleSlotClick only fires when event.target === event.currentTarget, so
     * a band without pointer-events-none would kill empty-slot lesson creation
     * across its whole stripe — on exactly the hours a school clicks most.
     * Asserting the class rather than simulating a click, because jsdom
     * dispatches to the element under the cursor regardless of CSS: it cannot
     * see pointer-events at all, so a click test here would pass either way.
     */
    render(<TimetableGrid lessons={[]} bands={[band()]} />);
    const stripe = screen.getByText("Lunch");
    expect(stripe.className).toContain("pointer-events-none");
  });

  it("does not change how wide the lessons are", () => {
    // layoutDay applies ONE laneCount to a whole day, so a band folded into
    // `lessons` would halve every lesson beside it. The lesson's own button
    // carries the inline width, which is the value that would move.
    const lesson = makeLesson({ dayOfWeek: 1 });
    render(<TimetableGrid lessons={[lesson]} />);
    const withoutBand = screen.getByRole("button", { name: /Math/ }).style.width;

    cleanup();
    render(<TimetableGrid lessons={[lesson]} bands={[band()]} />);
    const withBand = screen.getByRole("button", { name: /Math/ }).style.width;

    expect(withBand).toBe(withoutBand);
  });

  it("widens the grid to hold a band outside the default hours", () => {
    // A band has no other affordance to notice its absence by, so a lunch at
    // 07:00 clipped off the top would simply not exist for the reader.
    render(
      <TimetableGrid
        lessons={[]}
        bands={[band({ startMinutes: 7 * 60, endMinutes: 7 * 60 + 30 })]}
      />,
    );

    // The axis leaves its FIRST label blank, so 07:00 itself is never drawn.
    // 08:00 appearing is the evidence the grid now starts an hour earlier —
    // with the default bounds it would be the blank one.
    expect(screen.getByText("08:00")).toBeTruthy();
  });

  it("draws nothing when no bands are given", () => {
    render(<TimetableGrid lessons={[makeLesson({ id: "L1" })]} />);
    expect(screen.queryByText("Lunch")).toBeNull();
  });
});

describe("leaving the grid, and arriving on it", () => {
  /*
   * The tray. A lesson dragged off the grid has to land SOMEWHERE the page can
   * name, and a lesson lifted off the tray has to become a drag the grid runs
   * as its own. Both halves are the grid's: it reports where a drag let go,
   * and it accepts a drag it did not start.
   */
  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(GRID_RECT);
  });

  it("reports a drop that lets go outside the grid, and commits nothing", () => {
    const onLessonChange = vi.fn();
    const onDropOutside = vi.fn();
    render(
      <TimetableGrid
        editable
        lessons={[makeLesson()]}
        onLessonChange={onLessonChange}
        onDropOutside={onDropOutside}
      />,
    );

    // The grid's body ends at x=556. `locate` would clamp 700 into Friday and
    // the ghost would look like a perfectly good Friday drop — which is
    // exactly why the point is checked before the ghost.
    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerMove({ clientX: 700, clientY: 110 });
    pointerUp({ clientX: 700, clientY: 110 });

    expect(onDropOutside).toHaveBeenCalledWith("math-mon", { clientX: 700, clientY: 110 });
    expect(onLessonChange).not.toHaveBeenCalled();
  });

  it("keeps a drop inside the grid to itself", () => {
    const onLessonChange = vi.fn();
    const onDropOutside = vi.fn();
    render(
      <TimetableGrid
        editable
        lessons={[makeLesson()]}
        onLessonChange={onLessonChange}
        onDropOutside={onDropOutside}
      />,
    );

    pointerDown(screen.getByRole("button", { name: /Math/ }), { clientX: 100, clientY: 110 });
    pointerMove({ clientX: 200, clientY: 110 });
    pointerUp({ clientX: 200, clientY: 110 });

    expect(onDropOutside).not.toHaveBeenCalled();
    expect(onLessonChange).toHaveBeenCalledTimes(1);
  });

  it("runs a drag it did not start, and treats arriving as a change", () => {
    // The lesson is NOT among `lessons` — it is on the tray. Dropped on the
    // very slot it remembers, it is still arriving, not staying: a plain
    // "did the slot change" would say no and leave it parked.
    const onLessonChange = vi.fn();
    const ref = createRef<TimetableGridHandle>();
    render(<TimetableGrid ref={ref} editable lessons={[]} onLessonChange={onLessonChange} />);

    act(() => {
      ref.current!.beginExternalDrag(makeLesson({ id: "parked" }), {
        pointerId: 1,
        clientX: 100,
        clientY: 66, // 540 minutes: the remembered 09:00 exactly
      });
    });
    pointerMove({ clientX: 100, clientY: 66 });
    pointerUp({ clientX: 100, clientY: 66 });

    expect(onLessonChange).toHaveBeenCalledWith(
      "parked",
      expect.objectContaining({ dayOfWeek: 1, startMinutes: 540 }),
    );
  });

  it("refuses an external drag when it is not editable", () => {
    const onLessonChange = vi.fn();
    const ref = createRef<TimetableGridHandle>();
    render(<TimetableGrid ref={ref} lessons={[]} onLessonChange={onLessonChange} />);

    act(() => {
      ref.current!.beginExternalDrag(makeLesson({ id: "parked" }), {
        pointerId: 1,
        clientX: 100,
        clientY: 66,
      });
    });
    pointerMove({ clientX: 100, clientY: 66 });
    pointerUp({ clientX: 100, clientY: 66 });

    expect(onLessonChange).not.toHaveBeenCalled();
  });
});


// ---------------------------------------------------------------------------
// A meal this screen may move — placed by hand in the Grundschema
// ---------------------------------------------------------------------------

describe("movable bands", () => {
  beforeEach(() => mockGridGeometry());
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  // 08:00-16:00 at 1.1 px/min with a 56px axis and 100px days (see GRID_RECT):
  // minute m sits at y = (m - 480) * 1.1, day d at x = 56 + (d - 1) * 100 + 50.
  const y = (minute: number) => (minute - 480) * 1.1;
  const x = (day: number) => 56 + (day - 1) * 100 + 50;

  const meal = (overrides: Partial<TimetableBand> = {}): TimetableBand => ({
    id: "meal-mon",
    dayOfWeek: 1,
    startMinutes: 11 * 60,
    endMinutes: 11 * 60 + 30,
    label: "Lunch",
    movable: true,
    moveLabel: "Flytta lunchen",
    ...overrides,
  });

  it("moves where it is dropped, on the day it is dropped on", () => {
    const onBandMove = vi.fn();
    render(
      <TimetableGrid lessons={[]} bands={[meal()]} editable onBandMove={onBandMove} />,
    );

    pointerDown(screen.getByRole("button", { name: "Flytta lunchen" }), {
      clientX: x(1),
      clientY: y(660),
    });
    pointerMove({ clientX: x(3), clientY: y(720) });
    pointerUp({ clientX: x(3), clientY: y(720) });

    expect(onBandMove).toHaveBeenCalledWith("meal-mon", 3, 720);
  });

  it("does nothing on a press that never travels", () => {
    // A click on the grip is not a move. Committing one would write the meal
    // back to where it already was — a round trip, an undo entry, and a
    // "touched" meal the solver no longer owns.
    const onBandMove = vi.fn();
    render(
      <TimetableGrid lessons={[]} bands={[meal()]} editable onBandMove={onBandMove} />,
    );

    const grip = screen.getByRole("button", { name: "Flytta lunchen" });
    pointerDown(grip, { clientX: x(1), clientY: y(660) });
    pointerUp({ clientX: x(1), clientY: y(660) });

    expect(onBandMove).not.toHaveBeenCalled();
  });

  it("lets the system's pointercancel put it back, as Escape does (mr-7)", () => {
    const onBandMove = vi.fn();
    render(<TimetableGrid lessons={[]} bands={[meal()]} editable onBandMove={onBandMove} />);

    pointerDown(screen.getByRole("button", { name: "Flytta lunchen" }), { clientX: x(1), clientY: y(660) });
    pointerMove({ clientX: x(2), clientY: y(720) });
    pointerCancel();
    pointerUp({ clientX: x(2), clientY: y(720) });

    expect(onBandMove).not.toHaveBeenCalled();
  });

  it("leaves the meal where it is dragged when another finger's pointer is taken by the system (pointercancel of another pointerId)", () => {
    const onBandMove = vi.fn();
    render(<TimetableGrid lessons={[]} bands={[meal()]} editable onBandMove={onBandMove} />);

    pointerDown(screen.getByRole("button", { name: "Flytta lunchen" }), { clientX: x(1), clientY: y(660) });
    pointerMove({ clientX: x(2), clientY: y(720) });
    pointerCancel({ pointerId: 2 });
    pointerUp({ clientX: x(2), clientY: y(720) });

    expect(onBandMove).toHaveBeenCalledTimes(1);
  });

  it("lets Escape put it back", () => {
    const onBandMove = vi.fn();
    render(
      <TimetableGrid lessons={[]} bands={[meal()]} editable onBandMove={onBandMove} />,
    );

    pointerDown(screen.getByRole("button", { name: "Flytta lunchen" }), {
      clientX: x(1),
      clientY: y(660),
    });
    pointerMove({ clientX: x(2), clientY: y(720) });
    fireEvent.keyDown(window, { key: "Escape" });
    pointerUp({ clientX: x(2), clientY: y(720) });

    expect(onBandMove).not.toHaveBeenCalled();
  });

  it("draws a ghost while it travels", () => {
    render(<TimetableGrid lessons={[]} bands={[meal()]} editable onBandMove={vi.fn()} />);

    pointerDown(screen.getByRole("button", { name: "Flytta lunchen" }), {
      clientX: x(1),
      clientY: y(660),
    });
    pointerMove({ clientX: x(2), clientY: y(720) });

    expect(screen.getByTestId("band-ghost")).toBeInTheDocument();
  });

  it("moves with the arrow keys, the way a lesson does", () => {
    const onBandMove = vi.fn();
    render(
      <TimetableGrid lessons={[]} bands={[meal()]} editable onBandMove={onBandMove} />,
    );
    const grip = screen.getByRole("button", { name: "Flytta lunchen" });

    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(onBandMove).toHaveBeenLastCalledWith("meal-mon", 1, 11 * 60 + 15);

    fireEvent.keyDown(grip, { key: "ArrowRight" });
    expect(onBandMove).toHaveBeenLastCalledWith("meal-mon", 2, 11 * 60);
  });

  it("offers removal only for a meal that can be removed", () => {
    // The solver's own meal is replaced by the next run; removing it here
    // would leave the day blank for a reason the screen cannot show.
    const onBandRemove = vi.fn();
    const { rerender } = render(
      <TimetableGrid
        lessons={[]}
        bands={[meal()]}
        editable
        onBandMove={vi.fn()}
        onBandRemove={onBandRemove}
      />,
    );
    expect(screen.queryByRole("button", { name: "Ta bort" })).not.toBeInTheDocument();

    rerender(
      <TimetableGrid
        lessons={[]}
        bands={[meal({ removeLabel: "Ta bort", handPlaced: true })]}
        editable
        onBandMove={vi.fn()}
        onBandRemove={onBandRemove}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ta bort" }));
    expect(onBandRemove).toHaveBeenCalledWith("meal-mon");

    fireEvent.keyDown(screen.getByRole("button", { name: "Flytta lunchen" }), { key: "Delete" });
    expect(onBandRemove).toHaveBeenCalledTimes(2);
  });

  it("keeps the stripe itself inert, and gives only the grip the pointer", () => {
    /*
     * The stripe spans the whole column, and handleSlotClick fires only on the
     * column itself. A movable stripe that took the pointer would kill lesson
     * creation across it; a handle the size of its label does not. Asserted on
     * the classes for the reason the band tests above give: jsdom cannot see
     * pointer-events at all.
     */
    render(<TimetableGrid lessons={[]} bands={[meal()]} editable onBandMove={vi.fn()} />);

    const grip = screen.getByRole("button", { name: "Flytta lunchen" });
    const stripe = grip.closest("div");
    expect(stripe?.className).toContain("pointer-events-none");
    expect(grip.parentElement?.className).toContain("pointer-events-auto");
  });

  it("is only a label when the grid is not editable, or nothing may move it", () => {
    const { rerender } = render(<TimetableGrid lessons={[]} bands={[meal()]} />);
    expect(screen.queryByRole("button", { name: "Flytta lunchen" })).not.toBeInTheDocument();

    rerender(<TimetableGrid lessons={[]} bands={[meal()]} editable />);
    expect(screen.queryByRole("button", { name: "Flytta lunchen" })).not.toBeInTheDocument();
    expect(screen.getByText("Lunch")).toBeInTheDocument();
  });

  it("marks the grip inert and the × hidden for a profile that does not write the sittings (Läsbehörighet)", () => {
    // The grip carries the meal's name: it stays to be read, without the pointer.
    render(
      <TimetableGrid
        lessons={[]}
        bands={[meal({ removeLabel: "Ta bort", handPlaced: true })]}
        editable
        onBandMove={vi.fn()}
        onBandRemove={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Flytta lunchen" })).toHaveAttribute("data-writes-inert", "SCHEMALAGGNING");
    expect(screen.getByRole("button", { name: "Ta bort" })).toHaveAttribute("data-writes", "SCHEMALAGGNING");
  });
});

describe("TimetableGrid for a profile that does not write the grundschema (Läsbehörighet)", () => {
  it("takes the pointer from an editable grid's columns, lessons and all, and marks a read-only grid not at all", () => {
    /*
     * A drag, a click that opens the editor and a click on empty time that
     * adds a lesson are all the master lessons' writes. The (app) layout's
     * style rule takes the pointer from a column marked data-writes-inert;
     * what the column shows stays.
     */
    const { container, rerender } = render(
      <TimetableGrid lessons={[makeLesson()]} editable onLessonChange={vi.fn()} onSlotClick={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: /Math/ }).closest("[data-writes-inert]")).toHaveAttribute(
      "data-writes-inert",
      "SCHEMALAGGNING DRIFT",
    );
    rerender(<TimetableGrid lessons={[makeLesson()]} onLessonClick={vi.fn()} />);
    expect(container.querySelector("[data-writes-inert], [data-writes]")).toBeNull();
  });
});

describe("TimetableGrid dayEndMinutes (Förlägg i veckan: a day that is 08:00 to 18:00)", () => {
  it("draws the day to its end whatever the lessons hold, the empty grid too", () => {
    const { rerender } = render(<TimetableGrid lessons={[]} dayEndMinutes={18 * 60} />);
    // The default window is 08–16 and labels up to 15:00; drawn to 18:00 it labels up to 17:00.
    expect(screen.getByText("17:00")).toBeInTheDocument();
    expect(screen.queryByText("18:00")).not.toBeInTheDocument();
    rerender(<TimetableGrid lessons={[makeLesson({ startMinutes: 12 * 60, endMinutes: 13 * 60 })]} dayEndMinutes={18 * 60} />);
    expect(screen.getByText("17:00")).toBeInTheDocument();
  });

  it("never draws a day shorter than the lessons it holds, and is the grid it always was without the property", () => {
    const { rerender } = render(<TimetableGrid lessons={[makeLesson({ startMinutes: 17 * 60, endMinutes: 19 * 60 })]} dayEndMinutes={18 * 60} />);
    expect(screen.getByText("18:00")).toBeInTheDocument();
    rerender(<TimetableGrid lessons={[]} />);
    expect(screen.queryByText("17:00")).not.toBeInTheDocument();
    expect(screen.getByText("15:00")).toBeInTheDocument();
  });

  it("makes a scrolling box that holds no lesson focusable (axe: scrollable-region-focusable), and leaves other grids' boxes alone", () => {
    const { container, rerender } = render(<TimetableGrid lessons={[]} dayEndMinutes={18 * 60} />);
    expect(container.querySelector(".overflow-x-auto")).toHaveAttribute("tabindex", "0");
    // With a lesson the lesson's own button is what a keyboard reaches.
    rerender(<TimetableGrid lessons={[makeLesson()]} dayEndMinutes={18 * 60} />);
    expect(container.querySelector(".overflow-x-auto")).not.toHaveAttribute("tabindex");
    // The grundschema's grid, which never passes the property, gets no new tab stop.
    rerender(<TimetableGrid lessons={[]} />);
    expect(container.querySelector(".overflow-x-auto")).not.toHaveAttribute("tabindex");
  });

  it("moves a lesson to the last hour of the drawn day: the arrow keys clamp at 18:00, and at the lesson's own hour without the property", () => {
    const late = makeLesson({ startMinutes: 16 * 60, endMinutes: 17 * 60 });
    const onLessonChange = vi.fn();
    const { rerender } = render(<TimetableGrid lessons={[late]} dayEndMinutes={18 * 60} editable onLessonChange={onLessonChange} />);
    fireEvent.keyDown(screen.getByRole("button", { name: /Math/ }), { key: "ArrowDown" });
    expect(onLessonChange).toHaveBeenCalledWith("math-mon", { dayOfWeek: 1, startMinutes: 16 * 60 + 15, endMinutes: 17 * 60 + 15 });
    onLessonChange.mockClear();
    // The grundschema's grid ends at the hour of the last lesson: nowhere further to go.
    rerender(<TimetableGrid lessons={[late]} editable onLessonChange={onLessonChange} />);
    fireEvent.keyDown(screen.getByRole("button", { name: /Math/ }), { key: "ArrowDown" });
    expect(onLessonChange).not.toHaveBeenCalled();
  });
});

/*
 * A MEAL ON A PHONE (g464 M-6): nothing drags there, and the grip did nothing. A tap picks the meal up, a tap on a time puts it there, on any day the day buttons show.
 */
describe("a meal on a phone is moved by two taps", () => {
  // The same geometry as the movable bands above, with one day drawn: minute m sits at y = (m - 480) * 1.1.
  const y = (minute: number) => (minute - 480) * 1.1;
  const meal: TimetableBand = { id: "meal-mon", dayOfWeek: 1, startMinutes: 11 * 60, endMinutes: 11 * 60 + 30, label: "Lunch", movable: true, moveLabel: "Flytta lunchen", pickLabel: "Välj lunchen", pickHint: "Lunchen är vald" };
  const lessons = [makeLesson(), makeLesson({ id: "math-tue", dayOfWeek: 2, title: "Math tisdag" })];
  /** The day's column: the lesson's parent, as in the empty-slot tests. */
  const column = (name: RegExp = /, Math$/) => screen.getByRole("button", { name }).parentElement as HTMLElement;
  const grip = () => screen.getByRole("button", { name: "Välj lunchen" });
  const moved = vi.fn();
  const slot = vi.fn();
  const view = () => render(<TimetableGrid lessons={lessons} bands={[meal]} editable board onBandMove={moved} onSlotClick={slot} />);

  beforeEach(() => {
    mockGridGeometry();
    moved.mockReset();
    slot.mockReset();
    // A Monday: the narrow board opens on today's weekday.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T10:00:00"));
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("picks the meal up at a tap, says what the next tap does, and puts it where that tap is, making no lesson there", () => {
    view();
    expect(grip()).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("status")).toHaveTextContent("");
    fireEvent.click(grip());
    expect(grip()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Lunchen är vald");
    fireEvent.click(column(), { clientX: 300, clientY: y(13 * 60) });
    expect(moved).toHaveBeenCalledWith("meal-mon", 1, 13 * 60);
    expect(slot).not.toHaveBeenCalled();
    expect(grip()).toHaveAttribute("aria-pressed", "false");
    // Let go, a tap on a time is a new lesson's again.
    fireEvent.click(column(), { clientX: 300, clientY: y(14 * 60) });
    expect(slot).toHaveBeenCalledWith(1, 14 * 60);
  });

  it("moves it to another day: the day is chosen while the meal is up", async () => {
    view();
    fireEvent.click(grip());
    fireEvent.click(await screen.findByRole("button", { name: /^dayTab 2 / }));
    fireEvent.click(column(/Math tisdag/), { clientX: 300, clientY: y(12 * 60) });
    expect(moved).toHaveBeenCalledWith("meal-mon", 2, 12 * 60);
  });

  it("lets the pick go when the meal is no longer there, and does not bring it back with the meal (a wider screen or another class)", () => {
    const { rerender } = view();
    fireEvent.click(grip());
    expect(grip()).toHaveAttribute("aria-pressed", "true");
    rerender(<TimetableGrid lessons={lessons} bands={[]} editable board onBandMove={moved} onSlotClick={slot} />);
    rerender(<TimetableGrid lessons={lessons} bands={[meal]} editable board onBandMove={moved} onSlotClick={slot} />);
    expect(grip()).toHaveAttribute("aria-pressed", "false");
    // A tap on a time is a new lesson's, not the old pick's.
    fireEvent.click(column(), { clientX: 300, clientY: y(14 * 60) });
    expect(moved).not.toHaveBeenCalled();
    expect(slot).toHaveBeenCalledWith(1, 14 * 60);
  });

  it("lets the pick go at a tap outside the board and at a tap on a lesson, which a phone has instead of Escape (g760 F2)", () => {
    view();
    fireEvent.click(grip());
    fireEvent.click(document.body);
    expect(grip()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(grip());
    fireEvent.click(screen.getByRole("button", { name: /, Math$/ }));
    expect(grip()).toHaveAttribute("aria-pressed", "false");
    expect(moved).not.toHaveBeenCalled();
  });

  it("lets it stand at a second tap on the meal and at Escape, and writes nothing for a tap on its own time", () => {
    view();
    fireEvent.click(grip());
    fireEvent.click(grip());
    expect(grip()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(grip());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(grip()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(grip());
    fireEvent.click(column(), { clientX: 300, clientY: y(11 * 60) });
    expect(moved).not.toHaveBeenCalled();
    expect(slot).not.toHaveBeenCalled();
    expect(grip()).toHaveAttribute("aria-pressed", "false");
  });
});
