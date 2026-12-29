"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { besideWhere } from "@/lib/beside-layout";
import { cn } from "@/lib/utils";
import { boardCommands, possibleLoading, possibleOf, type BoardCommands } from "@/lib/possible-store";
import { optionAt, optionNumbered, roomAt, runAt } from "@/lib/possible-times";
import {
  focusAfter,
  lengthened,
  LENGTH_STEP_MINUTES,
  markerAfter,
  sameSquare,
  type Arrow,
  type Bounds,
  type KeyLesson,
  type Marker,
} from "./board-keys-logic";

/**
 * The keyboard of the board: a layer the grid fetches when a writer opens the page, so that the route has no bytes for it
 * in its first load (and a reader, who writes nothing, fetches nothing).
 *
 * It draws nothing but one line of text and a list of keys. It listens for keys on the cards of the grid it is given, and
 * does what they mean:
 *
 *   arrows, Home, End    focus moves to another lesson (nothing is moved)
 *   Space or M           takes the lesson up, or puts it down where the marker stands
 *   arrows, taken up     the marker moves a quarter of an hour, or with Shift five minutes, or a day
 *   Enter, taken up      puts it down; a square that is not free opens the page's list of the nearest that are
 *   Esc, taken up        lets go and changes nothing
 *   1 to 9, taken up     the marker goes to the best time of that number (E3: the gateway's ranked possible times)
 *   Alt+Up, Alt+Down     the length, five minutes at a time
 *   L, P, Delete         lock or unlock, park, remove: the page's own writes, each one step of undo
 *   B                    show the lesson beside the board (E8): its class, its teacher and its room, as three weeks the page draws and keeps in step with it
 *   Ctrl+A, Cmd+A        marks every lesson the view shows (E5b)
 *   ?                    the list of keys
 *
 * What the page already did with Enter (open the lesson) and Shift+Enter (select it) is left to the grid.
 * Every key that does something is said in the line below the week, a live region (data-board-status), since a screen reader says nothing of
 * a marker or a lock that is only drawn.
 */

export type LessonCommand = "lock" | "park" | "remove" | "beside";

export interface BoardLesson extends KeyLesson {
  title: string;
  subtitle?: string;
  locked?: boolean;
  duty?: boolean;
  /** The card of a whole block (Block i schemat): not a lesson, so its keys are its dialog's. */
  blockCard?: boolean;
}

interface Cell {
  set: (next: { dayOfWeek: number; startMinutes: number; endMinutes: number; valid: boolean } | null) => void;
}

export interface BoardKeysProps extends Bounds {
  lessons: readonly BoardLesson[];
  /** On a phone, the one day that is drawn, and how to draw another; null where all of them are. */
  shownDay: number | null;
  showDay: (day: number) => void;
  /** The grid's body, which the cards are in: the layer listens on it. */
  bodyRef: React.RefObject<HTMLElement | null>;
  /** Where the marker is drawn: the same ghost a drag draws. */
  ghost: Cell;
  validateChange?: (id: string, change: Marker) => boolean;
  onLessonChange?: (id: string, change: Marker & { roomId?: string | null }) => void;
  onInvalidDrop?: (id: string, change: Marker) => void;
  onLessonCommand?: (id: string, command: LessonCommand) => void;
  /** Marks the lessons given, or all that the view shows when none are (the page's own selection). */
  onSelectMany?: (ids?: readonly string[], toggle?: boolean) => void;
  /** The card in the tab order, and a way to move it: one card is, and the arrows move it. */
  setRoving: (id: string) => void;
  /** The lesson in hand, for the card to be drawn as one that is. */
  setPicked: (id: string | null) => void;
  /** After a move the card is drawn again, in another column maybe: focus is to follow it. */
  followFocus: (id: string) => void;
}

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

const ARROWS: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
/** The keys that do something other than move (lower-cased): what a held key must not do again and again. */
const OWNED_BY_THE_BOARD: ReadonlySet<string> = new Set([" ", "m", "l", "p", "b", "delete", "backspace", "enter", "escape"]);

const DAY_KEYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

/** The keys that write to a lesson (lower and upper case, and the two that remove), and B, which writes nothing: what a block's card answers by opening its own dialog. */
const COMMAND_OF_KEY: Readonly<Record<string, LessonCommand>> = { l: "lock", L: "lock", p: "park", P: "park", Delete: "remove", Backspace: "remove", b: "beside", B: "beside" };

/**
 * The header of the board on a phone: a button for each day, the one that is drawn pressed, and how many lessons each has (in its
 * name too: a screen reader is told "Måndag: 2 lektioner", not "Mån 2"). A day with something against it (`notes`, the day heading's line) has a mark, and the line is in its
 * name: the line under the buttons is said only for the day drawn. In this module because it is drawn only on a phone.
 */
export function DayTabs({
  lessons,
  dayCount,
  shown,
  onChoose,
  notes,
}: {
  lessons: readonly KeyLesson[];
  dayCount: number;
  shown: number | null;
  onChoose: (day: number) => void;
  notes?: ReadonlyMap<number, string> | undefined;
}) {
  const t = useTranslations("boardKeys");
  const tCommon = useTranslations("common");
  const tDays = useTranslations("days");
  return (
    <div role="group" aria-label={t("dayPicker")} className="flex border-b">
      {Array.from({ length: dayCount }, (_, i) => {
        const day = i + 1;
        const count = lessons.filter((lesson) => lesson.dayOfWeek === day).length;
        const note = notes?.get(day);
        const name = t("dayTab", { day: tDays(String(day)), count });
        return (
          <button
            key={day}
            type="button"
            aria-pressed={shown === day}
            aria-label={note ? `${name}. ${note}` : name}
            onClick={() => onChoose(day)}
            className={cn(
              "min-h-11 flex-1 px-1 text-center text-xs font-semibold uppercase tracking-wide focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              shown === day ? "bg-accent text-accent-foreground" : "text-muted-foreground",
            )}
          >
            {tCommon(DAY_KEYS[i] as string)}
            <span aria-hidden className="block text-[10px] font-medium tabular-nums">
              {count}
              {note ? <span className="ml-1 font-bold text-warning-foreground dark:text-warning">!</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * A day's name in the board's header, as a button that marks the day's lessons (E5b): pressed when every one of them is marked, and a press then unmarks them.
 * A day with no lesson is its name alone. In this module for the reason DayTabs is: nothing of it is in the route's first load.
 */
export function DayName({
  day,
  name,
  lessons,
  selectedIds,
  onSelectMany,
}: {
  day: number;
  name: string;
  lessons: readonly BoardLesson[];
  selectedIds?: ReadonlySet<string>;
  onSelectMany: NonNullable<BoardKeysProps["onSelectMany"]>;
}) {
  const t = useTranslations("boardKeys");
  const tDays = useTranslations("days");
  const ids = lessons.filter((lesson) => lesson.dayOfWeek === day && !lesson.duty).map((lesson) => lesson.id);
  if (ids.length === 0) return name;
  return (
    <button
      type="button"
      className="-my-1 block w-full cursor-pointer rounded-sm py-1 uppercase underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring aria-pressed:underline"
      aria-label={t("dayAll", { day: tDays(String(day)) })}
      aria-pressed={ids.every((id) => selectedIds?.has(id))}
      title={t("dayAllHint")}
      onClick={() => onSelectMany(ids, true)}
    >
      {name}
    </button>
  );
}

export function BoardKeys(props: BoardKeysProps) {
  const t = useTranslations("boardKeys");
  const tDays = useTranslations("days");
  const [said, setSaid] = useState("");
  const [help, setHelp] = useState(false);
  /** What is in hand: the lesson, and the square it would go down on. Read in an event, so a ref. */
  const held = useRef<{ id: string; at: Marker; /** The room of a numbered time that the gateway offered in another room. */ room?: string | null } | null>(null);
  /** The latest of everything an event reads, so that the listeners below are put up once. */
  const live = useRef({ props, t, tDays });
  useEffect(() => {
    live.current = { props, t, tDays };
  });

  // A lesson in hand that is no longer in the week (somebody removed it, a read brought another week) is let go quietly.
  const heldId = held.current?.id;
  useEffect(() => {
    if (heldId && !props.lessons.some((lesson) => lesson.id === heldId)) {
      held.current = null;
      props.ghost.set(null);
      props.setPicked(null);
    }
  });

  useEffect(() => {
    const body = props.bodyRef.current;
    if (!body) return undefined;

    const cardOf = (event: Event): { id: string; lesson: BoardLesson } | null => {
      const id = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-lesson-id]")?.dataset.lessonId;
      const lesson = id ? live.current.props.lessons.find((candidate) => candidate.id === id) : undefined;
      return id && lesson && !lesson.duty ? { id, lesson } : null;
    };

    const say = (key: string, values: Record<string, string | number> = {}) => {
      const { t: translate } = live.current;
      setSaid(translate(key, values));
    };
    // "Matematik 7A": the subject and the class, which is what a person calls a lesson. The card's own text goes on to the teacher and
    // "Förlagd" ("7A · B. Ek · Förlagd"), and a line that is read aloud after every key does not need them.
    // A block's card is called by the block: its subtitle goes on from the first member's class to every member's teacher, and its first
    // class alone would name one of the classes the block is for.
    const nameOf = (lesson: BoardLesson) =>
      [lesson.title, lesson.blockCard ? undefined : lesson.subtitle?.split(" · ")[0]].filter(Boolean).join(" ");
    const squareOf = (square: Marker) => ({
      day: live.current.tDays(String(square.dayOfWeek)),
      from: clock(square.startMinutes),
      to: clock(square.endMinutes),
    });

    const letGo = (quietly = false) => {
      const { props: p } = live.current;
      const lesson = held.current && p.lessons.find((candidate) => candidate.id === held.current!.id);
      held.current = null;
      p.ghost.set(null);
      p.setPicked(null);
      if (!quietly && lesson) say("letGo", { lesson: nameOf(lesson) });
    };

    /**
     * What the gateway's possible times (lib/possible-times.ts) say of a square for the lesson in hand: a sentence of the line's own,
     * or null when it has not answered (it is asked a moment after the lesson is taken up, and may not come), when it has no answer
     * for the square, or when the square is the one the page's own check already says (a free square with no number to give).
     */
    const knownAbout = (id: string, square: Marker): { key: string; values: Record<string, string | number> } | null => {
      const times = possibleOf(id);
      if (!times) return null;
      const run = runAt(times, square.dayOfWeek, square.startMinutes);
      if (!run) return null;
      const where = squareOf(square);
      switch (run.kind) {
        case "FREE":
        case "CHANGE": {
          const option = optionAt(times, square.dayOfWeek, square.startMinutes);
          if (option) return { key: "markerRank", values: { ...where, rank: option.rank } };
          // A free square in the lesson's own room is the page's own check to say. One in another room is not: the page knows only the
          // lesson's own room and would call it taken, against a board that paints it "Ledigt, annan sal". Only a numbered time carries the room.
          // The gateway names the room (run.rooms) and Enter lays the lesson there; a gateway that does not leaves it to Justera lektion.
          return run.kind === "CHANGE" ? { key: roomAt(times, id, square.dayOfWeek, square.startMinutes) !== undefined ? "markerChangeHere" : "markerChange", values: where } : null;
        }
        case "CLOSED":
          // LUNCH says which: the class would be left with no break (the class named), or the time is on the class's lunch (g557 L-6).
          return { key: "markerClosed", values: { ...where, code: run.code ?? "AVAILABILITY", noBreak: run.params?.["noBreak"] ?? 0, board: run.params?.["board"] ?? 0, bothWeeks: run.params?.["bothWeeks"] ?? 0, className: run.params?.["className"] ?? "", also: run.params?.["also"] ?? "", dated: run.params?.["dated"] ?? 0, periodFrom: run.params?.["periodFrom"] ?? "", periodTo: run.params?.["periodTo"] ?? "", periodMany: run.params?.["periodMany"] ?? 0 } };
        case "IN_THE_WAY": {
          const blocker = run.blockerId ? times.blockers[run.blockerId] : undefined;
          return blocker ? { key: "markerInTheWay", values: { ...where, subject: blocker.subjectName, className: blocker.className } } : null;
        }
        case "CROWDED":
          return { key: "markerCrowded", values: { ...where, units: run.units ?? 0 } };
        default:
          return null;
      }
    };

    /**
     * The room the gateway judged the lesson in at a square, when it is another than its own (a numbered time, or a stretch it paints
     * "Ledigt, annan sal"): it goes with the move, so that Enter lays the lesson there and the page's own check, which knows only the
     * lesson's own room, is not asked about a square it would call taken. Undefined for every other square.
     */
    const roomOf = (id: string, square: Marker): string | null | undefined => {
      const times = possibleOf(id);
      return times ? roomAt(times, id, square.dayOfWeek, square.startMinutes) : undefined;
    };

    /** Asks the page whether the lesson may stand on the square, and draws the marker green or red. */
    const verdict = (id: string, square: Marker): boolean => {
      const ok = live.current.props.validateChange ? live.current.props.validateChange(id, square) : true;
      live.current.props.ghost.set({ ...square, valid: ok });
      return ok;
    };

    const put = (lesson: BoardLesson, square: Marker, given?: string | null) => {
      const { props: p } = live.current;
      // The room is read again here and not only when the marker moved onto the square: the gateway is asked a moment after the lesson is
      // taken up, and an answer that came after the marker was on the square found it with no room (granskaren g503).
      const room = given !== undefined ? given : roomOf(lesson.id, square);
      // A numbered time is one the gateway's judge let through, in the room it named: the page's own check knows nothing of another room,
      // and would refuse the lesson's own taken one. Every other square is asked as before.
      const ok = room !== undefined ? true : p.validateChange ? p.validateChange(lesson.id, square) : true;
      letGo(true);
      if (!ok) {
        say("refused", { lesson: nameOf(lesson), ...squareOf(square) });
        p.onInvalidDrop?.(lesson.id, square);
        return;
      }
      p.followFocus(lesson.id);
      say("placed", { lesson: nameOf(lesson), ...squareOf(square) });
      p.onLessonChange?.(lesson.id, room !== undefined ? { ...square, roomId: room } : square);
    };

    /**
     * A lesson that is parked or removed leaves the week, and the focus it has leaves the page with it (to <body>, where the next
     * key goes to nothing and Tab starts from the top of the page). So the focus is handed on first: to the next lesson of its day,
     * else the one before, else the nearest of another day. Where the write is refused the lesson stays and keeps its focus.
     */
    const focusPassesOn = (id: string) => {
      const { props: p } = live.current;
      const others = p.lessons.filter((candidate) => !candidate.duty);
      const heir =
        focusAfter(others, id, "ArrowDown") ?? focusAfter(others, id, "ArrowUp") ?? focusAfter(others, id, "ArrowRight") ?? focusAfter(others, id, "ArrowLeft");
      if (!heir) return;
      const target = others.find((candidate) => candidate.id === heir);
      if (p.shownDay !== null && target && target.dayOfWeek !== p.shownDay) p.showDay(target.dayOfWeek);
      p.setRoving(heir);
      p.followFocus(heir);
    };

    // Set below, once the commands exist; called when this board takes a lesson up, so that the list of possible times asks the board that holds the lesson.
    let claim = () => {};

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey) {
        // Ctrl+A (Cmd+A) marks what the view shows, in place of the browser's select-all of the page's text (E5b). Every other chord is the browser's and the page's.
        const mark = live.current.props.onSelectMany;
        if (!mark || event.altKey || event.shiftKey || event.key.toLowerCase() !== "a") return;
        event.preventDefault();
        if (!event.repeat) {
          // A narrow board draws one day (`shownDay`), and "every lesson shown" is that day's: the other days' lessons are not on the screen to be marked, or told apart from the ones that are.
          const { props: p } = live.current;
          if (p.shownDay === null) mark();
          else mark(p.lessons.filter((card) => !card.duty && card.dayOfWeek === p.shownDay).map((card) => card.id));
          say("allMarked");
        }
        return;
      }
      const card = cardOf(event);
      if (!card) return;
      const { props: p } = live.current;
      const { lesson, id } = card;
      const key = event.key;
      const bounds: Bounds = { dayCount: p.dayCount, dayStartMinutes: p.dayStartMinutes, dayEndMinutes: p.dayEndMinutes };
      const taken = held.current?.id === id ? held.current : null;
      const consume = () => {
        event.preventDefault();
        event.stopPropagation();
      };

      // A key held down repeats, and only an arrow (or Home and End) is meant to: a held Space would put down what it took up
      // and take it up again, a held L would lock and unlock, and Alt+Down would write a length thirty times a second.
      if (event.repeat && (event.altKey || !(ARROWS.has(key) || key === "Home" || key === "End"))) {
        if (OWNED_BY_THE_BOARD.has(key.toLowerCase()) || (event.altKey && ARROWS.has(key))) consume();
        return;
      }

      if (key === "?") {
        consume();
        setHelp((open) => !open);
        return;
      }

      // Something in hand: the arrows move its marker, and Enter, Space and Esc end it.
      if (taken) {
        if (ARROWS.has(key) && !event.altKey) {
          consume();
          const next = markerAfter(taken.at, key as Arrow, bounds, event.shiftKey);
          if (sameSquare(next, taken.at)) return;
          // On a phone only the day the lesson is in is drawn, and the card that has focus is in it: another day would take the
          // card, and focus with it, out of the page. The marker stays in the day; the lesson's dialog changes the day.
          if (p.shownDay !== null && next.dayOfWeek !== taken.at.dayOfWeek) return;
          taken.at = next;
          taken.room = roomOf(id, next);
          const ok = verdict(id, next);
          // The gateway's word for the square when it has one (a rank, the rule that shuts it, the lesson in the way): it is the judge's.
          // Else the page's own check, which is what there is until the gateway has answered.
          const known = knownAbout(id, next);
          if (known) say(known.key, known.values);
          else say(ok ? "markerFree" : "markerTaken", squareOf(next));
          return;
        }
        // 1 to 9: the marker goes to the best time of that number, where the gateway has said the lesson can stand.
        if (/^[1-9]$/.test(key) && !event.altKey && !event.shiftKey) {
          consume();
          const times = possibleOf(id);
          // The answer is on its way (150 to 400 ms): a digit pressed before it has come is early, and "there is no proposal 1" would say that there is none.
          if (!times && possibleLoading(id)) {
            say("numberWaiting");
            return;
          }
          const option = times ? optionNumbered(times, Number(key)) : null;
          const length = lesson.endMinutes - lesson.startMinutes;
          // On a phone only the day the lesson is in is drawn, and the marker stays in it (as for the arrows).
          // A time the gateway offers outside the hours the board draws (it is asked from 07:00 to 18:00, the board shows 08:00 to 16:00 unless a lesson stands outside them) is no square to put the marker on (g489 L-2).
          if (!option || (p.shownDay !== null && option.dayOfWeek !== p.shownDay) || option.startMinutes < bounds.dayStartMinutes || option.startMinutes + length > bounds.dayEndMinutes) {
            say("numberNone", { rank: Number(key) });
            return;
          }
          taken.at = { dayOfWeek: option.dayOfWeek, startMinutes: option.startMinutes, endMinutes: option.startMinutes + length };
          // The room the gateway put it in, when that is another than its own: it goes with the move.
          taken.room = roomOf(id, taken.at);
          verdict(id, taken.at);
          say("markerRank", { ...squareOf(taken.at), rank: option.rank });
          return;
        }
        if (key === "Enter" || (key === " " && !event.shiftKey)) {
          consume();
          if (sameSquare(taken.at, lesson)) letGo();
          else put(lesson, taken.at, taken.room);
          return;
        }
        if (key === "Escape") {
          consume();
          letGo();
          return;
        }
        // Anything else waits for the lesson to be put down or let go: a lock or a removal of a lesson in hand would be a
        // surprise, and Tab is the browser's.
        return;
      }

      // Nothing in hand: the arrows move focus.
      if ((ARROWS.has(key) || key === "Home" || key === "End") && !event.altKey && !event.shiftKey) {
        consume();
        const to = focusAfter(p.lessons.filter((candidate) => !candidate.duty), id, key as Arrow | "Home" | "End");
        if (to) {
          const target = p.lessons.find((candidate) => candidate.id === to);
          if (p.shownDay !== null && target && target.dayOfWeek !== p.shownDay) {
            // On a phone the day it is in is not drawn: draw it, and focus follows once the card is there.
            p.showDay(target.dayOfWeek);
            p.followFocus(to);
          } else {
            body.querySelector<HTMLElement>(`[data-lesson-id="${CSS.escape(to)}"]`)?.focus();
          }
          p.setRoving(to);
        }
        return;
      }

      // A profile that does not write the schedule has the board inert for the pointer (data-writes-inert, area-refusal.tsx), and the keys that write are inert with it: they would only
      // be refused by the gateway, with a 403 after the card had been picked up, moved and put down (g464 L-5). The arrows above, which only move focus, are the reading's, and so is B,
      // which writes nothing (it draws the lesson's three weeks beside the board).
      const column = event.target instanceof Element ? event.target.closest("[data-writes-inert]") : null;
      if (column && getComputedStyle(column).pointerEvents === "none" && key !== "b" && key !== "B") return;

      if ((key === " " && !event.shiftKey) || (key === "m" || key === "M")) {
        consume();
        held.current = { id, at: { dayOfWeek: lesson.dayOfWeek, startMinutes: lesson.startMinutes, endMinutes: lesson.endMinutes } };
        p.ghost.set({ ...held.current.at, valid: true });
        p.setPicked(id);
        claim();
        say("pickedUp", { lesson: nameOf(lesson), ...squareOf(held.current.at) });
        return;
      }

      if (event.altKey && (key === "ArrowUp" || key === "ArrowDown")) {
        consume();
        const next = lengthened(lesson, key === "ArrowUp" ? -LENGTH_STEP_MINUTES : LENGTH_STEP_MINUTES, bounds);
        if (!next) {
          say("lengthLimit", { lesson: nameOf(lesson) });
          return;
        }
        const minutes = next.endMinutes - next.startMinutes;
        if (p.validateChange && !p.validateChange(id, next)) {
          say("lengthRefused", { lesson: nameOf(lesson), minutes });
          p.onInvalidDrop?.(id, next);
          return;
        }
        p.followFocus(id);
        say("length", { lesson: nameOf(lesson), minutes, to: clock(next.endMinutes) });
        p.onLessonChange?.(id, next);
        return;
      }

      // A block's card is the block and not a lesson: its lock, parking and removal are its dialog's, for every lesson of it, and the
      // page opens that dialog. The line says that, and not what the key would have done to a lesson (nothing is locked, parked or
      // removed by it, and a line that said so would be a promise nothing keeps).
      if (lesson.blockCard && !event.altKey && !event.shiftKey && p.onLessonCommand) {
        const command = COMMAND_OF_KEY[key];
        if (command) {
          consume();
          say("blockDialog", { lesson: nameOf(lesson) });
          p.onLessonCommand(id, command);
          return;
        }
      }

      if (!event.altKey && !event.shiftKey && p.onLessonCommand) {
        if (key === "l" || key === "L") {
          consume();
          say(lesson.locked ? "unlocked" : "locked", { lesson: nameOf(lesson) });
          p.onLessonCommand(id, "lock");
        } else if (key === "p" || key === "P") {
          consume();
          say("parked", { lesson: nameOf(lesson) });
          focusPassesOn(id);
          p.onLessonCommand(id, "park");
        } else if (key === "Delete" || key === "Backspace") {
          consume();
          say("removed", { lesson: nameOf(lesson) });
          focusPassesOn(id);
          p.onLessonCommand(id, "remove");
        } else if (key === "b" || key === "B") {
          // Nothing is written: the page draws the lesson's three weeks beside the board (from 1536 px) or under it, and says which; where they are under it the view takes the focus to its heading.
          consume();
          say("beside", { lesson: nameOf(lesson), where: besideWhere() });
          p.onLessonCommand(id, "beside");
        }
      }
    };

    // What the list of possible times asks of the lesson in hand (possible-layer.tsx): the same moves as the keys, for a pointer or a
    // screen reader that does not use them. Each is the key's own path, so that what is said and what is written are what a key says and writes.
    // One value for the whole page, and more than one board can stand on it (the view beside the board draws three more): so the board that takes a lesson up claims it
    // (see `claim`), and a board that goes away takes it down only if it is still its own.
    const commands: BoardCommands = {
      lay: (rank) => {
        const { props: p } = live.current;
        const taking = held.current;
        const lesson = taking && p.lessons.find((candidate) => candidate.id === taking.id);
        const times = taking ? possibleOf(taking.id) : null;
        const option = times ? optionNumbered(times, rank) : null;
        if (!taking || !lesson || !option) return;
        const length = lesson.endMinutes - lesson.startMinutes;
        const at = { dayOfWeek: option.dayOfWeek, startMinutes: option.startMinutes, endMinutes: option.startMinutes + length };
        const room = option.roomChanged ? (option.lessons.find((entry) => entry.lessonId === taking.id)?.roomId ?? null) : undefined;
        put(lesson, at, room);
      },
      goTo: (minutes) => {
        const { props: p } = live.current;
        const taking = held.current;
        const lesson = taking && p.lessons.find((candidate) => candidate.id === taking.id);
        if (!taking || !lesson) return;
        const length = lesson.endMinutes - lesson.startMinutes;
        // A clock the day does not hold is no square: the marker stays, and the line says so.
        if (minutes < p.dayStartMinutes || minutes + length > p.dayEndMinutes) {
          say("typedOutside", { from: clock(p.dayStartMinutes), to: clock(p.dayEndMinutes - length) });
          return;
        }
        taking.at = { dayOfWeek: taking.at.dayOfWeek, startMinutes: minutes, endMinutes: minutes + length };
        taking.room = roomOf(taking.id, taking.at);
        const ok = verdict(taking.id, taking.at);
        const known = knownAbout(taking.id, taking.at);
        if (known) say(known.key, known.values);
        else say(ok ? "markerFree" : "markerTaken", squareOf(taking.at));
      },
      layAtMarker: () => {
        const taking = held.current;
        const lesson = taking && live.current.props.lessons.find((candidate) => candidate.id === taking.id);
        if (!taking || !lesson) return;
        if (sameSquare(taking.at, lesson)) letGo();
        else put(lesson, taking.at, taking.room);
      },
    };
    claim = () => {
      boardCommands.current = commands;
    };
    claim();

    // Focus, however it got there (a key, a click, Tab), is where the arrows start from.
    const onFocusIn = (event: FocusEvent) => {
      const card = cardOf(event);
      if (card) live.current.props.setRoving(card.id);
    };
    // A pointer that takes hold of anything ends what the keyboard had in hand: both would draw the same ghost.
    const onPointerDown = () => {
      if (held.current) letGo(true);
    };

    body.addEventListener("keydown", onKeyDown);
    body.addEventListener("focusin", onFocusIn);
    body.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      body.removeEventListener("keydown", onKeyDown);
      body.removeEventListener("focusin", onFocusIn);
      body.removeEventListener("pointerdown", onPointerDown, true);
      if (boardCommands.current === commands) boardCommands.current = null;
    };
  }, [props.bodyRef]);

  return (
    <div className="mt-2 space-y-2 text-sm">
      {/*
        Present before it says anything, which is what makes a screen reader read what is put in it. A live region and not
        role="status": a page has the one of its own notices (the lunch notice is a status, and a test and a reader both look for
        it), and a board says its keys in a line for each grid it draws.
      */}
      <p data-board-status aria-live="polite" aria-atomic="true" className="min-h-5 text-foreground">
        {said}
      </p>
      {help ? (
        <dl aria-label={t("keysTitle")} className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border bg-card p-3 text-xs">
          {(["arrows", "take", "marker", "numbers", "put", "letGoKey", "length", "lock", "park", "remove", "beside", "open", "select", "selectAll", "undo"] as const).map((row) => (
            <div key={row} className="contents">
              <dt className="font-mono font-semibold">{t(`keys.${row}.keys`)}</dt>
              <dd className="text-muted-foreground">{t(`keys.${row}.does`)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
