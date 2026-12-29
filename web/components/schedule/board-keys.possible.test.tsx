import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { TIMES } from "@/lib/possible-times.fixture";
import { boardCommands, possibleStore } from "@/lib/possible-store";
import { HOLD_BEFORE_ASKING_MS } from "./possible-layer";
import { TimetableGrid, type TimetableLesson } from "./timetable-grid";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * E3, "Se" and "Lägg" on the board: a lesson taken up is asked about, the gateway's answer is painted behind the lessons and said by the
 * line below the week when the marker moves, and 1 to 9 take the marker to the best times. With the real catalogue, and the gateway
 * mocked where the page's api client is (so that what is asked is what the board really asks).
 */

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api: { post } }));

const lesson = (overrides: Partial<TimetableLesson> & { id: string }): TimetableLesson => ({
  dayOfWeek: 1,
  startMinutes: 540,
  endMinutes: 600,
  title: "Matematik",
  subtitle: "7A",
  color: "#6366f1",
  ...overrides,
});
const WEEK = [lesson({ id: "a" }), lesson({ id: "b", dayOfWeek: 1, startMinutes: 570, endMinutes: 630, title: "Svenska", subtitle: "7B" })];

const card = (id: string) => document.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`)!;
const key = (id: string, init: KeyboardEventInit) => fireEvent.keyDown(card(id), init);
const said = () => document.querySelector("[data-board-status]")!.textContent!;

async function board(locale: "sv" | "en" = "sv", extra: Partial<React.ComponentProps<typeof TimetableGrid>> = {}) {
  const view = render(
    <NextIntlClientProvider locale={locale} messages={(locale === "sv" ? sv : en) as never}>
      <TimetableGrid lessons={WEEK} editable board validateChange={vi.fn().mockReturnValue(true)} onLessonChange={vi.fn()} onLessonCommand={vi.fn()} {...extra} />
    </NextIntlClientProvider>,
  );
  await waitFor(() => expect(document.querySelector("[data-board-status]")).not.toBeNull());
  await act(async () => {});
  return view;
}

/** Takes the lesson up and waits for the gateway's answer to be painted. */
async function takeUp(id = "a") {
  key(id, { key: " " });
  await waitFor(() => expect(document.querySelector("[data-possible-day]")).not.toBeNull(), { timeout: HOLD_BEFORE_ASKING_MS * 20 });
}

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue(TIMES);
  possibleStore.set(null);
});
afterEach(() => vi.restoreAllMocks());

describe("a lesson taken up is asked about, and the answer is painted", () => {
  it("asks the gateway where the lesson can stand once it is in hand, and paints it behind the lessons", async () => {
    await board();
    expect(document.querySelector("[data-possible-day]")).toBeNull();
    await takeUp();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toBe("/api/v1/master-lessons/possible-times");
    expect(post.mock.calls[0]![1]).toMatchObject({ lessonId: "a" });
    expect([...document.querySelectorAll("[data-possible-run]")].map((run) => run.getAttribute("data-possible-run"))).toContain("FREE");
    expect(document.querySelector('[data-possible-rank="1"]')).not.toBeNull();
  });

  it("takes the painting away when the lesson is let go, and asks nothing before a lesson is taken", async () => {
    await board();
    expect(post).not.toHaveBeenCalled();
    await takeUp();
    key("a", { key: "Escape" });
    await waitFor(() => expect(document.querySelector("[data-possible-day]")).toBeNull());
    expect(possibleStore.get()).toBeNull();
  });

  it("does not paint on a grid that is not the board, nor on a read-only one", async () => {
    for (const props of [{ board: false, editable: true }, { board: true, editable: false }]) {
      const view = render(
        <NextIntlClientProvider locale="sv" messages={sv as never}>
          <TimetableGrid lessons={WEEK} onLessonChange={vi.fn()} validateChange={vi.fn().mockReturnValue(true)} {...props} />
        </NextIntlClientProvider>,
      );
      key("a", { key: " " });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, HOLD_BEFORE_ASKING_MS * 2));
      });
      expect(post).not.toHaveBeenCalled();
      expect(document.querySelector("[data-possible-day]")).toBeNull();
      view.unmount();
    }
  });
});

describe("the line says what the gateway says of the marker's square", () => {
  it("says the rule that shuts a square, in words", async () => {
    await board();
    await takeUp();
    // 09:00 down to 11:15 is nine quarters: the class's lunch, which the gateway says shuts every start from there to noon.
    for (let i = 0; i < 9; i++) key("a", { key: "ArrowDown" });
    expect(said()).toBe("Måndag 11:15–12:15: stängt av klassens lunch. Enter visar de närmaste lediga tiderna.");
  });

  it("says a lunch that is the class's last break as that, and the class's meal as the meal (g557 L-6)", async () => {
    const noBreak = (code: "noBreak" | "meal") => ({
      ...TIMES,
      days: TIMES.days.map((day) => ({
        ...day,
        runs: day.runs.map((run) => (run.kind === "CLOSED" && run.code === "LUNCH" ? { ...run, params: code === "noBreak" ? { noBreak: 1, className: "7A" } : {} } : run)),
      })),
    });
    for (const [locale, expected] of [
      ["sv", "Måndag 11:15–12:15: stängt, eftersom 7A annars inte får någon lunchrast. Enter visar de närmaste lediga tiderna."],
      ["en", "Monday 11:15–12:15: closed, because 7A would be left with no lunch break. Enter shows the nearest free times."],
    ] as const) {
      post.mockResolvedValue(noBreak("noBreak"));
      const view = await board(locale);
      await takeUp();
      for (let i = 0; i < 9; i++) key("a", { key: "ArrowDown" });
      expect(said(), locale).toBe(expected);
      view.unmount();
      possibleStore.set(null);
    }
    post.mockResolvedValue(noBreak("meal"));
    await board();
    await takeUp();
    for (let i = 0; i < 9; i++) key("a", { key: "ArrowDown" });
    expect(said()).toBe("Måndag 11:15–12:15: stängt av klassens lunch. Enter visar de närmaste lediga tiderna.");
  });

  it("says what took part beside the lessons when the class's own hours did, in both languages, and with the period (g662 L-2)", async () => {
    const withAlso = (also: string, period: Record<string, string | number> = {}) => ({
      ...TIMES,
      days: TIMES.days.map((day) => ({
        ...day,
        runs: day.runs.map((run) => (run.kind === "CLOSED" && run.code === "LUNCH" ? { ...run, params: { noBreak: 1, className: "7A", also, ...period } } : run)),
      })),
    });
    for (const [locale, also, period, expected] of [
      ["sv", "closed", {}, "Måndag 11:15–12:15: stängt, eftersom 7A annars inte får någon lunchrast (med klassens stängda timmar). Enter visar de närmaste lediga tiderna."],
      ["en", "closed", {}, "Monday 11:15–12:15: closed, because 7A would be left with no lunch break (with the class's closed hours). Enter shows the nearest free times."],
      ["sv", "declared_served", { dated: 1, periodFrom: "2026-08-17", periodTo: "2026-11-06" }, "Måndag 11:15–12:15: stängt, eftersom 7A annars inte får någon lunchrast (med ramtiden och sittningarna) under 2026-08-17–2026-11-06. Enter visar de närmaste lediga tiderna."],
    ] as const) {
      post.mockResolvedValue(withAlso(also, period));
      const view = await board(locale);
      await takeUp();
      for (let i = 0; i < 9; i++) key("a", { key: "ArrowDown" });
      expect(said(), `${locale} ${also}`).toBe(expected);
      view.unmount();
      possibleStore.set(null);
    }
  });

  it("says a start that only the whole board refuses is not suggested and that Enter lays the lesson anyway, in both languages (L1b, g784 LÅG 8)", async () => {
    const boardOnly = {
      ...TIMES,
      days: TIMES.days.map((day) => ({
        ...day,
        runs: day.runs.map((run) => (run.kind === "CLOSED" && run.code === "LUNCH" ? { ...run, params: { noBreak: 1, board: 1, className: "7A" } } : run)),
      })),
    };
    for (const [locale, expected] of [
      ["sv", "Måndag 11:15–12:15: inget förslag här, eftersom 7A då inte får någon lunchrast när alla lektioner på brädet räknas. Enter lägger lektionen ändå, med en varning."],
      ["en", "Monday 11:15–12:15: not suggested, because 7A would be left with no lunch break when every lesson on the board is counted. Enter lays the lesson anyway, with a warning."],
    ] as const) {
      post.mockResolvedValue(boardOnly);
      const view = await board(locale);
      await takeUp();
      for (let i = 0; i < 9; i++) key("a", { key: "ArrowDown" });
      expect(said(), locale).toBe(expected);
      view.unmount();
      possibleStore.set(null);
    }
  });

  it("says that the odd and the even weeks are counted together, in both sentences and both languages (L1b, g784 LÅG 3)", async () => {
    const together = (board: number) => ({
      ...TIMES,
      days: TIMES.days.map((day) => ({
        ...day,
        runs: day.runs.map((run) => (run.kind === "CLOSED" && run.code === "LUNCH" ? { ...run, params: { noBreak: 1, className: "7A", bothWeeks: 1, ...(board ? { board } : {}) } } : run)),
      })),
    });
    for (const [locale, only, expected] of [
      ["sv", 0, "Måndag 11:15–12:15: stängt, eftersom 7A annars inte får någon lunchrast (udda och jämna veckor räknas ihop, för rasten ligger på samma tid varje vecka). Enter visar de närmaste lediga tiderna."],
      ["en", 1, "Monday 11:15–12:15: not suggested, because 7A would be left with no lunch break when every lesson on the board is counted (odd and even weeks are counted together, since the break is at the same time every week). Enter lays the lesson anyway, with a warning."],
    ] as const) {
      post.mockResolvedValue(together(only));
      const view = await board(locale);
      await takeUp();
      for (let i = 0; i < 9; i++) key("a", { key: "ArrowDown" });
      expect(said(), locale).toBe(expected);
      view.unmount();
      possibleStore.set(null);
    }
  });

  it("says the part of the läsår a lunch closes a start in, when the school has parts (E7a, lunchdomaren och datum)", async () => {
    const dated = {
      ...TIMES,
      days: TIMES.days.map((day) => ({
        ...day,
        runs: day.runs.map((run) => (run.kind === "CLOSED" && run.code === "LUNCH" ? { ...run, params: { noBreak: 1, className: "7A", dated: 1, periodFrom: "2026-08-17", periodTo: "2026-11-06" } } : run)),
      })),
    };
    for (const [locale, expected] of [
      ["sv", "Måndag 11:15–12:15: stängt, eftersom 7A annars inte får någon lunchrast under 2026-08-17–2026-11-06. Enter visar de närmaste lediga tiderna."],
      ["en", "Monday 11:15–12:15: closed, because 7A would be left with no lunch break during 2026-08-17–2026-11-06. Enter shows the nearest free times."],
    ] as const) {
      post.mockResolvedValue(dated);
      const view = await board(locale);
      await takeUp();
      for (let i = 0; i < 9; i++) key("a", { key: "ArrowDown" });
      expect(said(), locale).toBe(expected);
      view.unmount();
      possibleStore.set(null);
    }
  });

  it("names the lesson in the way", async () => {
    await board();
    await takeUp();
    key("a", { key: "ArrowDown" }); // 09:15: the run of starts 09:15 to 10:00 is held by Svenska 7B
    expect(said()).toBe("Måndag 09:15–10:15: Svenska 7B ligger i vägen. Enter visar de närmaste lediga tiderna.");
  });

  it("says a square in another room as that, not as taken, when it is not one of the numbered times: the page's own check knows only the lesson's own room", async () => {
    // The lesson's own room is taken on Wednesday (the page's check says no there); the gateway says the stretch from 10:00 is free in another room.
    await board("sv", { validateChange: vi.fn().mockImplementation((_id: string, change: { dayOfWeek: number }) => change.dayOfWeek !== 3) });
    await takeUp();
    key("a", { key: "ArrowRight" });
    key("a", { key: "ArrowRight" });
    for (let i = 0; i < 5; i++) key("a", { key: "ArrowDown" }); // Wednesday 10:15: CHANGE, and not one of the three numbered times (10:00 is the third)
    expect(said()).toBe("Onsdag 10:15–11:15: ledigt i en annan sal än lektionens egen. Enter lägger den där.");
  });

  it("falls back on the old sentence when the gateway names no room for the stretch (an older gateway)", async () => {
    post.mockResolvedValue({ ...TIMES, days: TIMES.days.map((day) => ({ ...day, runs: day.runs.map(({ rooms: _rooms, ...run }) => run) })) });
    await board("sv", { validateChange: vi.fn().mockImplementation((_id: string, change: { dayOfWeek: number }) => change.dayOfWeek !== 3) });
    await takeUp();
    key("a", { key: "ArrowRight" });
    key("a", { key: "ArrowRight" });
    for (let i = 0; i < 5; i++) key("a", { key: "ArrowDown" });
    expect(said()).toBe("Onsdag 10:15–11:15: ledigt, men i en annan sal än lektionens egen. Lägg den med ett av de bästa förslagen eller i Justera lektion, där salen väljs.");
  });

  it("lays a square that is free only in another room with that room: Enter, the button and a typed time (E3, Ledigt, annan sal läggs)", async () => {
    const onLessonChange = vi.fn();
    // The page's own check knows only the lesson's own room, which is taken all of Wednesday: it would refuse every square of the stretch.
    const validateChange = vi.fn().mockImplementation((_id: string, change: { dayOfWeek: number }) => change.dayOfWeek !== 3);
    await board("sv", { onLessonChange, validateChange });
    await takeUp();
    key("a", { key: "ArrowRight" });
    key("a", { key: "ArrowRight" });
    for (let i = 0; i < 5; i++) key("a", { key: "ArrowDown" }); // Wednesday 10:15: a stretch of another room, and not one of the numbered times
    validateChange.mockClear();
    key("a", { key: "Enter" });
    expect(validateChange).not.toHaveBeenCalled();
    expect(onLessonChange).toHaveBeenLastCalledWith("a", { dayOfWeek: 3, startMinutes: 615, endMinutes: 675, roomId: "r2" });

    // A typed time in the stretch takes the room too, and the button lays it as Enter does.
    await takeUp();
    for (let i = 0; i < 2; i++) key("a", { key: "ArrowRight" });
    await waitFor(() => expect(screen.getByLabelText("Skriv en tid")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Skriv en tid"), { target: { value: "10:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Flytta markören" }));
    expect(said()).toBe("Onsdag 10:30–11:30: ledigt i en annan sal än lektionens egen. Enter lägger den där.");
    fireEvent.click(screen.getByRole("button", { name: "Lägg där markören står" }));
    expect(onLessonChange).toHaveBeenLastCalledWith("a", { dayOfWeek: 3, startMinutes: 630, endMinutes: 690, roomId: "r2" });
  });

  it("lays a square the gateway answers for only after the marker is on it, in the room it names: the room is read when the lesson is put down (granskaren g503)", async () => {
    // The answer is asked a moment after the lesson is taken up and takes its time: a marker that has already been moved onto the square when it
    // comes was given no room then, and Enter asked the page's own check, which knows only the lesson's own (taken) room and refused a square the
    // board now paints as free in another.
    let answer!: (times: typeof TIMES) => void;
    post.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const onLessonChange = vi.fn();
    const onInvalidDrop = vi.fn();
    const validateChange = vi.fn().mockImplementation((_id: string, change: { dayOfWeek: number }) => change.dayOfWeek !== 3);
    await board("sv", { onLessonChange, onInvalidDrop, validateChange });
    key("a", { key: " " });
    await waitFor(() => expect(post).toHaveBeenCalled(), { timeout: HOLD_BEFORE_ASKING_MS * 20 });
    key("a", { key: "ArrowRight" });
    key("a", { key: "ArrowRight" });
    for (let i = 0; i < 5; i++) key("a", { key: "ArrowDown" }); // Wednesday 10:15, which the gateway has not yet said anything of
    expect(said()).toContain("går inte att lägga här");
    await act(async () => answer(TIMES));
    await waitFor(() => expect(document.querySelector("[data-possible-day]")).not.toBeNull());
    key("a", { key: "Enter" });
    expect(onInvalidDrop).not.toHaveBeenCalled();
    expect(onLessonChange).toHaveBeenLastCalledWith("a", { dayOfWeek: 3, startMinutes: 615, endMinutes: 675, roomId: "r2" });
  });

  it("says how many are in the way when several are", async () => {
    await board();
    await takeUp();
    for (let i = 0; i < 5; i++) key("a", { key: "ArrowDown" }); // 10:15, in the crowded stretch
    expect(said()).toBe("Måndag 10:15–11:15: 2 lektioner ligger i vägen. Enter visar de närmaste lediga tiderna.");
  });

  it("says a numbered time as a suggestion, and any other free square as the page does", async () => {
    await board();
    await takeUp();
    for (let i = 0; i < 4; i++) key("a", { key: "ArrowUp" }); // 08:00: free, but a rank only on Tuesday
    expect(said()).toBe("Måndag 08:00–09:00: går att lägga. Enter lägger.");
  });

  it("says what the page says until the gateway has answered", async () => {
    post.mockReturnValue(new Promise(() => undefined));
    await board();
    key("a", { key: " " });
    key("a", { key: "ArrowDown" });
    expect(said()).toBe("Måndag 09:15–10:15: går att lägga. Enter lägger.");
  });
});

describe("1 to 9: the marker goes to the best times", () => {
  it("goes to the time of that number, says it, and Enter lays the lesson there", async () => {
    const onLessonChange = vi.fn();
    await board("sv", { onLessonChange });
    await takeUp();
    key("a", { key: "2" });
    expect(said()).toBe("Tisdag 08:30–09:30: förslag 2. Enter lägger.");
    key("a", { key: "1" });
    expect(said()).toBe("Tisdag 08:00–09:00: förslag 1. Enter lägger.");
    key("a", { key: "Enter" });
    expect(onLessonChange).toHaveBeenCalledWith("a", { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 });
  });

  it("says there is no such time for a number whose time lies outside the hours the board draws: the marker is never put on a square that is not there (g489 L-2)", async () => {
    // The gateway is asked from 07:00 to 18:00; the board draws 08:00 to 16:00 here, so an offer at 07:00 has no square.
    const early = { ...TIMES.options[0]!, rank: 4, startMinutes: 420, endMinutes: 480, lessons: [{ lessonId: "a", roomId: "r1", startMinutes: 420, endMinutes: 480 }] };
    post.mockResolvedValue({ ...TIMES, options: [...TIMES.options, early] });
    await board();
    await takeUp();
    key("a", { key: "4" });
    expect(said()).toBe("Brädet har inget förslag 4 att visa.");
    key("a", { key: "1" });
    expect(said()).toBe("Tisdag 08:00–09:00: förslag 1. Enter lägger.");
  });

  it("takes a number whose time ends exactly where the board's last hour ends, and says there is none for one that ends after it (g489 L-2, the late side)", async () => {
    const at = (rank: number, startMinutes: number) => ({ ...TIMES.options[0]!, rank, startMinutes, endMinutes: startMinutes + 60, lessons: [{ lessonId: "a", roomId: "r1", startMinutes, endMinutes: startMinutes + 60 }] });
    post.mockResolvedValue({ ...TIMES, options: [...TIMES.options, at(4, 900), at(5, 930)] });
    await board();
    await takeUp();
    key("a", { key: "4" });
    expect(said()).toBe("Tisdag 15:00–16:00: förslag 4. Enter lägger.");
    key("a", { key: "5" });
    expect(said()).toBe("Brädet har inget förslag 5 att visa.");
  });

  it("keeps the lesson's own length, and goes to a time in another room as well", async () => {
    await board();
    await takeUp();
    key("a", { key: "3" });
    expect(said()).toBe("Onsdag 10:00–11:00: förslag 3. Enter lägger.");
  });

  it("takes the room with a time the gateway offered in another room, and does not ask the page's own check about it", async () => {
    const onLessonChange = vi.fn();
    // The page's check knows only the lesson's own room, and would refuse every square: the numbered time is the gateway's judgement.
    const validateChange = vi.fn().mockReturnValue(false);
    await board("sv", { onLessonChange, validateChange });
    await takeUp();
    key("a", { key: "3" });
    expect(said()).toBe("Onsdag 10:00–11:00: förslag 3. Enter lägger.");
    validateChange.mockClear();
    key("a", { key: "Enter" });
    expect(validateChange).not.toHaveBeenCalled();
    expect(onLessonChange).toHaveBeenCalledWith("a", { dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: "r2" });
  });

  it("keeps the lesson's own room for a time in its own, and for a square that was reached by the arrows", async () => {
    const onLessonChange = vi.fn();
    await board("sv", { onLessonChange });
    await takeUp();
    key("a", { key: "1" });
    key("a", { key: "Enter" });
    expect(onLessonChange).toHaveBeenLastCalledWith("a", { dayOfWeek: 2, startMinutes: 480, endMinutes: 540, roomId: undefined });
    // 3 (another room), then an arrow inside the same stretch: the stretch's room, which the gateway judged. Out of it, the lesson's own.
    await takeUp();
    key("a", { key: "3" });
    key("a", { key: "ArrowDown" });
    key("a", { key: "Enter" });
    expect(onLessonChange).toHaveBeenLastCalledWith("a", { dayOfWeek: 3, startMinutes: 615, endMinutes: 675, roomId: "r2" });
    await takeUp();
    key("a", { key: "3" });
    for (let i = 0; i < 5; i++) key("a", { key: "ArrowDown" }); // 11:15: past the stretch, which ends at 11:00
    key("a", { key: "Enter" });
    expect(onLessonChange).toHaveBeenLastCalledWith("a", { dayOfWeek: 3, startMinutes: 675, endMinutes: 735 });
  });

  it("says there is no such suggestion, and leaves the marker where it is", async () => {
    const onLessonChange = vi.fn();
    await board("sv", { onLessonChange });
    await takeUp();
    key("a", { key: "9" });
    expect(said()).toBe("Brädet har inget förslag 9 att visa.");
    key("a", { key: "Enter" });
    // The lesson is put down where it stands, which is no move.
    expect(onLessonChange).not.toHaveBeenCalled();
  });

  it("means nothing with no lesson in hand, and says the suggestions are not there yet while the gateway has not answered (g489 L-1)", async () => {
    post.mockReturnValue(new Promise(() => undefined));
    await board();
    key("a", { key: "1" });
    expect(said()).toBe("");
    key("a", { key: " " });
    // The layer that asks sets the store as it goes (possible-layer.tsx); here it is set by hand.
    act(() => possibleStore.set({ lessonId: "a", status: "loading" }));
    key("a", { key: "1" });
    // Early, and not "there is no suggestion 1": the answer comes in a few hundred milliseconds, and there may well be one.
    expect(said()).toBe("Förslagen är inte framme än. Tryck siffran igen om ett ögonblick.");
  });

  it("still says there is no suggestion when the gateway answered and there is none, or could not be asked", async () => {
    await board();
    key("a", { key: " " });
    act(() => possibleStore.set({ lessonId: "a", status: "failed" }));
    key("a", { key: "1" });
    expect(said()).toBe("Brädet har inget förslag 1 att visa.");
  });

  it("is said in English too", async () => {
    await board("en");
    await takeUp();
    for (let i = 0; i < 9; i++) key("a", { key: "ArrowDown" });
    expect(said()).toBe("Monday 11:15–12:15: closed by the class's lunch. Enter shows the nearest free times.");
    key("a", { key: "1" });
    expect(said()).toBe("Tuesday 08:00–09:00: suggestion 1. Enter places it.");
  });
});

describe("the list of possible times, below the week, does what the keys do", () => {
  const lay = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("is drawn while a lesson is in hand, and gone when it is let go", async () => {
    await board();
    expect(document.querySelector("[data-possible-list]")).toBeNull();
    key("a", { key: " " });
    await waitFor(() => expect(document.querySelector("[data-possible-list]")).not.toBeNull());
    expect(boardCommands.current).not.toBeNull();
    await waitFor(() => expect(within(document.querySelector("[data-possible-list]") as HTMLElement).getAllByRole("listitem")).toHaveLength(3));
    key("a", { key: "Escape" });
    await waitFor(() => expect(document.querySelector("[data-possible-list]")).toBeNull());
  });

  it("lays the lesson at the numbered time when its button is pressed, as Enter on that number does", async () => {
    const onLessonChange = vi.fn();
    await board("sv", { onLessonChange });
    await takeUp();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Lägg Matematik 7A/ })).toHaveLength(3));
    lay("Lägg Matematik 7A Tisdag 08:30–09:30");
    expect(onLessonChange).toHaveBeenCalledWith("a", { dayOfWeek: 2, startMinutes: 510, endMinutes: 570 });
    expect(said()).toBe("Flyttar Matematik 7A till Tisdag 08:30–09:30.");
  });

  it("lays a time offered in another room with that room, the button's way as the key's", async () => {
    const onLessonChange = vi.fn();
    await board("sv", { onLessonChange, validateChange: vi.fn().mockReturnValue(false) });
    await takeUp();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Lägg Matematik 7A/ })).toHaveLength(3));
    lay("Lägg Matematik 7A Onsdag 10:00–11:00");
    expect(onLessonChange).toHaveBeenCalledWith("a", { dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: "r2" });
  });

  it("moves the marker to a typed clock on the marker's own day, and says what the gateway says of it", async () => {
    await board();
    await takeUp();
    await waitFor(() => expect(screen.getByLabelText("Skriv en tid")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Skriv en tid"), { target: { value: "11:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Flytta markören" }));
    // 11:30 on Monday is inside the class's lunch (the stretch from 11:15).
    expect(said()).toBe("Måndag 11:30–12:30: stängt av klassens lunch. Enter visar de närmaste lediga tiderna.");
    fireEvent.change(screen.getByLabelText("Skriv en tid"), { target: { value: "08:15" } });
    fireEvent.click(screen.getByRole("button", { name: "Flytta markören" }));
    expect(said()).toBe("Måndag 08:15–09:15: går att lägga. Enter lägger.");
  });

  it("says a clock outside the day is none, and leaves the marker", async () => {
    const onLessonChange = vi.fn();
    await board("sv", { onLessonChange });
    await takeUp();
    await waitFor(() => expect(screen.getByLabelText("Skriv en tid")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Skriv en tid"), { target: { value: "03:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Flytta markören" }));
    expect(said()).toMatch(/^Tiden ligger utanför veckans dag: skriv en tid mellan 08:00 och /);
    fireEvent.click(screen.getByRole("button", { name: "Lägg där markören står" }));
    // The marker never left the lesson's own square: putting it down there is no move.
    expect(onLessonChange).not.toHaveBeenCalled();
  });

  it("lays where the marker stands after it has been moved to a typed clock", async () => {
    const onLessonChange = vi.fn();
    await board("sv", { onLessonChange });
    await takeUp();
    await waitFor(() => expect(screen.getByLabelText("Skriv en tid")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Skriv en tid"), { target: { value: "08:15" } });
    fireEvent.click(screen.getByRole("button", { name: "Flytta markören" }));
    fireEvent.click(screen.getByRole("button", { name: "Lägg där markören står" }));
    expect(onLessonChange).toHaveBeenCalledWith("a", { dayOfWeek: 1, startMinutes: 495, endMinutes: 555 });
  });

  it("takes its commands away with the keyboard layer", async () => {
    const view = await board();
    key("a", { key: " " });
    await waitFor(() => expect(boardCommands.current).not.toBeNull());
    view.unmount();
    expect(boardCommands.current).toBeNull();
  });
});

describe("more than one board on the page (the view beside the board draws three more): the list of possible times asks the board that holds the lesson", () => {
  const OTHER = [lesson({ id: "x", title: "Slöjd", subtitle: "7C" })];
  const lay = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const pair = (first: { onLessonChange: () => void }, withSecond = true) => (
    <NextIntlClientProvider locale="sv" messages={sv as never}>
      <TimetableGrid lessons={WEEK} editable board validateChange={vi.fn().mockReturnValue(true)} onLessonChange={first.onLessonChange} onLessonCommand={vi.fn()} />
      {withSecond ? <TimetableGrid lessons={OTHER} editable board validateChange={vi.fn().mockReturnValue(true)} onLessonChange={vi.fn()} onLessonCommand={vi.fn()} /> : null}
    </NextIntlClientProvider>
  );
  const bothUp = async () => {
    await waitFor(() => expect(document.querySelectorAll("[data-board-status]")).toHaveLength(2));
    await act(async () => {});
  };

  it("lays by a button of the list when a board that was drawn after the one that holds the lesson has the commands to begin with", async () => {
    const onLessonChange = vi.fn();
    render(pair({ onLessonChange }));
    await bothUp();
    await takeUp();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Lägg Matematik 7A/ })).toHaveLength(3));
    lay("Lägg Matematik 7A Tisdag 08:30–09:30");
    expect(onLessonChange).toHaveBeenCalledWith("a", { dayOfWeek: 2, startMinutes: 510, endMinutes: 570 });
  });

  it("keeps the commands of the board that holds the lesson when the other board goes away (the view beside the board is closed)", async () => {
    const onLessonChange = vi.fn();
    const view = render(pair({ onLessonChange }));
    await bothUp();
    await takeUp();
    view.rerender(pair({ onLessonChange }, false));
    await waitFor(() => expect(document.querySelectorAll("[data-board-status]")).toHaveLength(1));
    expect(boardCommands.current).not.toBeNull();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Lägg Matematik 7A/ })).toHaveLength(3));
    lay("Lägg Matematik 7A Tisdag 08:30–09:30");
    expect(onLessonChange).toHaveBeenCalledWith("a", { dayOfWeek: 2, startMinutes: 510, endMinutes: 570 });
  });

  it("has the commands again when a board is drawn after the other one went away, and the lesson is taken up on it", async () => {
    const onLessonChange = vi.fn();
    const view = render(pair({ onLessonChange }));
    await bothUp();
    view.rerender(pair({ onLessonChange }, false));
    await waitFor(() => expect(document.querySelectorAll("[data-board-status]")).toHaveLength(1));
    await takeUp();
    expect(boardCommands.current).not.toBeNull();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Lägg Matematik 7A/ })).toHaveLength(3));
    lay("Lägg Matematik 7A Tisdag 08:30–09:30");
    expect(onLessonChange).toHaveBeenCalledTimes(1);
  });
});
