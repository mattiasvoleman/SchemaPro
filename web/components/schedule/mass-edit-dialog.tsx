"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { ApiError } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { DirectReachDeclined } from "@/lib/direct-reach";
import {
  asksAtOnce,
  isAsked,
  isShift,
  lockedByMoveOf,
  lockPlan,
  MASS_EDIT_ANSWER_CHANGED,
  MASS_EDIT_CAPS,
  MASS_EDIT_FROM_CAP,
  MASS_EDIT_HAS_CLASHES,
  MASS_EDIT_MAX_LOCK_UNITS,
  MASS_EDIT_RING_SENTENCE,
  outcomeUnknown,
  parkableIdsOf,
  parkableOf,
  parkPlan,
  refusedOf,
  roomPlan,
  shiftPlan,
  teacherPlan,
  useMassEdit,
  type ChangePlan,
  type MassEditAnswer,
  type MassEditItem,
  type MassEditLesson,
  type MassKind,
  type Shift,
} from "@/lib/mass-edit";
import { useAcademicYears, usePeople, useRooms } from "@/lib/queries";
import { shortDay } from "@/lib/placement-week-note";
import { weeksOfYear } from "@/lib/placement-weeks";
import { warningSentences } from "@/lib/staffing-warnings";
import { teachesLike } from "@/lib/teaching-staff";
import type { MasterLesson } from "@/lib/types";
import { useProblemCodes } from "@/lib/use-problem-codes";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Notice } from "@/components/ui/notice";

/**
 * CHANGE MANY LESSONS AT ONCE (E5b): the dialog of the selection bar's Flytta, Byt sal, Byt lärare, Parkera, Lås and Lås upp.
 *
 * What is changed is the same for every marked lesson, and one request does it (`POST /api/v1/master-lessons/bulk`). Flytta, Byt sal, Byt lärare and Parkera are asked about first ("Pröva" is a
 * dry run: the gateway's own code, rolled back, so the answer is what the request does when it is sent; Parkera has nothing to choose and asks as the dialog opens) and say "18 går, 2 krockar" and what
 * else happens before anything changes. What is sent after is the very same items, held to that answer (`expectedClashing`: a lesson that clashes now and did not then writes nothing, and the dialog
 * asks again). What clashes is the caller's choice and the gateway's own: it stays where it is (`KEEP`, the only choice of Byt sal and Byt lärare: taking a lesson off the timetable for the sake of a room
 * is not what was asked), or Flytta sets it aside on the tray (`PARK`), or nothing is written (Avbryt). Lås and Lås upp take nothing that another lesson holds and are not asked about: the dialog says which
 * lessons change, how many the card's whole block makes them and which have an exemption on purpose that the unlock takes off.
 *
 * Ångra is the answer's `undo`, sent back as the items of a new request, from the toast: 15 s, as after a swap. It is asked in Direkt as the write was (a school that took its answer back meanwhile is
 * asked again, and the undo is sent anew), and a refused one says why and has Ångra igen. The toast says what the write locked (Flytta locks what it moves, so that Generera does not lay it again) and
 * offers Lås upp for those lessons only. The page's own undo list is cleared by a shift (the lessons moved under it), as after a swap.
 */

/** How long the toast, and with it Ångra, stays up (as after a swap's apply). */
const UNDO_TOAST_MS = 15_000;

/** The most lessons told by name; the rest are counted. */
const SHOWN = 5;

/** The value of the room pick that says "no room"; "" is no pick. */
const NO_ROOM = "none";

export interface MassEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is changed. */
  kind: MassKind;
  /** The marked lessons, as the page holds them (the bar does not open the dialog for more than the gateway takes); for Lås and Lås upp a card's whole block. */
  lessons: readonly MasterLesson[];
  /** How many lessons are marked: for Lås and Lås upp, which take the card's whole block, fewer than `lessons`, and the dialog says how many it makes them. */
  markedCount: number;
  /** How a lesson is named in the lists: the page's own, "Matematik 7A". */
  lessonName: (lesson: MasterLesson) => string;
  /** The last day of the school's week (5, or 7 when the school has lessons at the weekend). */
  lastDay: number;
  /** The question before a change in Direkt that reaches families, asked around the write and the undo and never around a question. */
  guard?: <T>(run: () => Promise<T>) => Promise<T>;
  /** Lessons were changed under the page (a write, or its undo): the page decides what to do with its undo list. */
  onApplied: () => void;
}

/** The warnings a lesson of the answer says, as the dialog says them: a lesson that leaves its block by being set aside has its own sentence (`blockLeft`), and not the engine's. */
const warningsOf = (kind: MassKind, lesson: MassEditLesson) => (lesson.warnings ?? []).filter((warning) => !(kind === "park" && warning.code === "BLOCK_SPLIT"));

/**
 * What a write reaches beyond the marked lessons, which the question already knows (g553): the lessons a card's move locks that are not marked, and the lessons of the block on the
 * same times that follow it. "20 går" is the marked lessons, and the dialog says what else is moved or locked before anything is written. Here and not in lib/mass-edit.ts, which the
 * selection bar imports at once: the dialog is the lazy chunk, and the route has 2 KB left under its budget.
 */
function reachOf(answer: MassEditAnswer, marked: ReadonlyArray<{ id: string }>, kind: MassKind): { locked: number; followed: number; warned: MassEditLesson[] } {
  const own = new Set(marked.map((lesson) => lesson.id));
  const beyond = (ids: Array<string[] | undefined>) => new Set(ids.flatMap((list) => list ?? []).filter((id) => !own.has(id))).size;
  return {
    locked: beyond(answer.lessons.map((lesson) => lesson.lockedLessonIds)),
    followed: beyond(answer.lessons.map((lesson) => lesson.followedLessonIds)),
    warned: answer.lessons.filter((lesson) => lesson.status === "APPLIED" && warningsOf(kind, lesson).length > 0),
  };
}

/** The blocks the lessons of an answer leave by being set aside, by name once each, and how many of the lessons are in them. */
function blocksLeft(answer: MassEditAnswer): { blocks: string[]; lessons: number } {
  const named = answer.lessons
    .filter((lesson) => lesson.status === "APPLIED")
    .flatMap((lesson) => (lesson.warnings ?? []).filter((warning) => warning.code === "BLOCK_SPLIT").map((warning) => String((warning.params as { block?: unknown } | undefined)?.block ?? "")));
  return { blocks: [...new Set(named.filter((name) => name !== ""))], lessons: named.length };
}

/** The sentence a ring is told in, taken off the end of a lesson's message (it is said once, in the dialog's own words, and not once for each lesson). */
function withoutRing(message: string | undefined): string {
  if (!message) return "";
  return message.endsWith(MASS_EDIT_RING_SENTENCE) ? message.slice(0, -MASS_EDIT_RING_SENTENCE.length).trim() : message;
}

/**
 * "3" or "-2" or "" as the whole number it says; anything else is none. A number that is too big is not made smaller (it said 99 days and was asked as 6: g553): the shift it says takes
 * every lesson out of the week or the day, and the dialog says so.
 */
const wholeNumber = (text: string): number => {
  const parsed = Number(text.trim());
  return Number.isInteger(parsed) ? parsed : 0;
};

/** The room to pick: the school's rooms by name, and "Ingen sal". */
function RoomField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslations("massEdit");
  const rooms = useRooms();
  return (
    <div className="space-y-1">
      <Label htmlFor="mass-room">{t("roomLabel")}</Label>
      <NativeSelect id="mass-room" value={value} onChange={(event) => onChange(event.target.value)} disabled={rooms.data === undefined}>
        <option value="">{t("roomChoose")}</option>
        <option value={NO_ROOM}>{t("roomNone")}</option>
        {(rooms.data ?? []).map((room) => (
          <option key={room.id} value={room.id}>
            {room.name}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

/** The teacher to pick: whoever teaches (a teacher, or an administrator who does), by name. */
function TeacherField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslations("massEdit");
  const people = usePeople().data?.filter(teachesLike);
  return (
    <div className="space-y-1">
      <Label htmlFor="mass-teacher">{t("teacherLabel")}</Label>
      <NativeSelect id="mass-teacher" value={value} onChange={(event) => onChange(event.target.value)} disabled={people === undefined}>
        <option value="">{t("teacherChoose")}</option>
        {(people ?? []).map((person) => (
          <option key={person.id} value={person.id}>
            {person.firstName} {person.lastName}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

/** Gäller: the whole year, or from a week of it (E6-4); the weeks from the second on, since a change from the first is a change of the year. */
function FromField({ yearId, value, onChange }: { yearId: string | undefined; value: string; onChange: (value: string) => void }) {
  const t = useTranslations("massEdit");
  const locale = useLocale();
  const year = useAcademicYears().data?.find((candidate) => candidate.id === yearId);
  const weeks = year ? weeksOfYear(year.startDate, year.endDate).slice(1) : [];
  return (
    <div className="space-y-1">
      <Label htmlFor="mass-from">{t("fromLabel")}</Label>
      <NativeSelect id="mass-from" value={value} onChange={(event) => onChange(event.target.value)} disabled={year === undefined} aria-describedby={value ? "mass-from-hint" : undefined}>
        <option value="">{t("fromAll")}</option>
        {weeks.map((week) => (
          <option key={week.monday} value={week.monday}>
            {t("fromWeek", { week: week.week, date: shortDay(week.monday, locale) })}
          </option>
        ))}
      </NativeSelect>
      {value ? (
        <p id="mass-from-hint" className="text-xs text-muted-foreground">
          {t("fromHint")}
        </p>
      ) : null}
    </div>
  );
}

export function MassEditDialog({ open, onOpenChange, kind, lessons, markedCount, lessonName, lastDay, guard, onApplied }: MassEditDialogProps) {
  // The refused rows are said from the table of codes, which may come after the question's answer (lib/use-problem-codes.ts).
  useProblemCodes();
  const t = useTranslations("massEdit");
  const tCommon = useTranslations("common");
  const tEngine = useTranslations("engineMessages");
  const andMore = (count: number) => tCommon("andMore", { count });
  const massEdit = useMassEdit();
  const [days, setDays] = useState("0");
  const [minutes, setMinutes] = useState("0");
  const [room, setRoom] = useState("");
  const [teacher, setTeacher] = useState("");
  // Byt lärare from a week (E6-4): "" for the whole year.
  const [from, setFrom] = useState("");
  // What the last question was asked of, and what it answered: shown only while the items are still those (a field or a lesson that has changed since is a new question).
  const [answered, setAnswered] = useState<{ key: string; answer: MassEditAnswer } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState<"asking" | "writing" | null>(null);
  const asked = useRef(0);

  const shift: Shift = { days: wholeNumber(days), minutes: wholeNumber(minutes) };
  const shifted = kind === "shift" ? shiftPlan(lessons, shift, lastDay) : null;
  const outside = shifted?.outside ?? [];
  // What each lesson is changed to, and which stand as asked already. A kind that has not been given what to change to (no shift, no room, no teacher) changes nothing.
  const chosen = kind === "shift" ? isShift(shift) : kind === "room" ? room !== "" : kind === "teacher" ? teacher !== "" : true;
  const plan: ChangePlan = !chosen
    ? { items: [], same: [] }
    : kind === "shift"
      ? { items: shifted!.items, same: [] }
      : kind === "room"
        ? roomPlan(lessons, room === NO_ROOM ? null : room)
        : kind === "teacher"
          ? teacherPlan(lessons, teacher)
          : kind === "park"
            ? parkPlan(lessons)
            : lockPlan(lessons, kind === "lock");
  const fromWeek = kind === "teacher" && from !== "" ? from : undefined;
  const tooMany = fromWeek !== undefined && plan.items.length > MASS_EDIT_FROM_CAP;
  const key = JSON.stringify([plan.items, fromWeek]);
  const answer = answered && answered.key === key ? answered.answer : null;
  const question = isAsked(kind);

  const sentence = (error: unknown): string => (error instanceof Error ? apiErrorText(error, tCommon) : t("failed"));
  // A refused lesson in the reader's language where the row has a code the catalogue words, else as the gateway wrote it (api-error-text.ts). A ring's sentence is the dialog's own, said once.
  const saidOf = (lesson: MassEditLesson): string => {
    const message = withoutRing(lesson.message);
    return lesson.code ? withoutRing(apiErrorText(new ApiError(409, message, lesson.code, lesson.params), tCommon)) : message;
  };
  const canAsk = open && question && outside.length === 0 && !tooMany && plan.items.length > 0 && working === null;

  const ask = async () => {
    const mine = ++asked.current;
    setProblem(null);
    setWorking("asking");
    try {
      const result = await massEdit.mutateAsync({ items: plan.items, dryRun: true, ...(fromWeek ? { from: fromWeek } : {}) });
      if (mine === asked.current) setAnswered({ key, answer: result });
    } catch (error) {
      if (mine === asked.current) setProblem(sentence(error));
    } finally {
      if (mine === asked.current) setWorking(null);
    }
  };

  // The dialog opens on nothing chosen and no answer, every time; a kind with nothing to choose first (Parkera) asks at once.
  useEffect(() => {
    if (!open) return;
    setDays("0");
    setMinutes("0");
    setRoom("");
    setTeacher("");
    setFrom("");
    setAnswered(null);
    setProblem(null);
    setWorking(null);
    asked.current += 1;
    if (asksAtOnce(kind) && plan.items.length > 0) void ask();
    // The question is asked of the items of this render, once, as the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, kind]);

  /** Ångra: the answer's `undo`, as the items of a new request. A failure says why in the gateway's own sentence, which names the first lesson that cannot be put back. */
  const undoing = useRef(new Set<MassEditItem[]>());
  /** Once at a time for one toast: a second press before the first is answered would send the same request again, which writes a second version of nothing (g553). */
  const undo = (items: MassEditItem[]): Promise<void> => {
    if (undoing.current.has(items)) return Promise.resolve();
    undoing.current.add(items);
    return undoOnce(items).finally(() => undoing.current.delete(items));
  };
  const undoOnce = async (items: MassEditItem[]) => {
    try {
      // Asked in Direkt as the write was (g553 L-11): a school that has taken its answer back since the write is refused the undo whole, and the page asks and sends it again.
      const send = () => massEdit.mutateAsync({ items, versionName: "Före ångra" });
      const back = await (guard ? guard(send) : send());
      onApplied();
      // The way back is a change like any other: a class whose lunch break it takes is told (LUNCH_BREAK_TAKEN), as the write's own toast tells it.
      const texts = warningSentences(tEngine, andMore, back.lessons.flatMap((lesson) => warningsOf(kind, lesson)));
      const description = [back.told > 0 ? t("told", { count: back.told }) : null, ...texts].filter((part) => part !== null).join(" ");
      if (texts.length > 0) toast.warning(t("undone"), { description, duration: UNDO_TOAST_MS });
      else toast.success(t("undone"), description ? { description } : undefined);
    } catch (error) {
      // The toast that carried Ångra went when it was pressed, and with it the only way back. The sentence of a refusal says what to do and to undo again ("Lägg tillbaka lektionen från
      // Parkering och ångra igen"), and the network or the gateway's being busy is not the next time's: so the sentence stays as long as Ångra did and carries Ångra igen (g553).
      toast.error(error instanceof DirectReachDeclined ? t("undoDeclined") : sentence(error), { duration: UNDO_TOAST_MS, action: { label: t("undoAgain"), onClick: () => void undo(items) } });
    }
  };

  /**
   * Lås upp of the toast of a move: the lessons the write locked because it moved them, and no other (a lock that was there, or that a colleague has set since, is not this one's to take
   * off, and each lesson is waited for as locked: one a colleague has unlocked meanwhile is the gateway's refusal, not a write over).
   */
  const unlockMoved = async (ids: string[]) => {
    const items = ids.map((lessonId) => ({ lessonId, patch: { isLocked: false, propagate: false, expected: { isLocked: true } } }));
    try {
      await massEdit.mutateAsync({ items, versionName: "Före upplåsning" });
      toast.success(t("unlockedMoved", { count: ids.length }));
    } catch (error) {
      toast.error(isRefusedLock(error) ? await refusedLock(error, items, "unlock") : sentence(error));
    }
  };

  // A refused Lås or Lås upp is written without a question, and the gateway's 409 carries the first lesson's sentence in Swedish alone. So the same lessons are asked about (dryRun writes nothing),
  // and the lesson that cannot is said with its own code in the reader's language; if the question cannot be had, the gateway's sentence stands.
  const isRefusedLock = (error: unknown): error is ApiError => error instanceof ApiError && error.status === 409 && error.code === MASS_EDIT_HAS_CLASHES;
  const refusedLock = async (error: ApiError, items: MassEditItem[], locking: "lock" | "unlock"): Promise<string> => {
    try {
      const asked = await massEdit.mutateAsync({ items, dryRun: true });
      const first = refusedOf(asked)[0];
      if (!first) return refusalText(error);
      return t("lockRefused", { kind: locking, clashing: asked.clashing, lesson: names.get(first.lessonId) ?? "?", reason: saidOf(first) });
    } catch {
      return refusalText(error);
    }
  };

  /** What a refusal says: the gateway's explanation, and for a request that was told to cancel the choices it adds in a field of its own (the toast of a refused undo has the explanation only). */
  const refusalText = (error: unknown): string => {
    const text = sentence(error);
    // The choices are what the dialog offers after a question (leave them, set them aside, cancel). Lås and Lås upp are written without a question and offer none of them: a refused lock (the
    // class's break, since #557) says the explanation only, and does not tell the reader to choose between things that are not there (g564).
    const choices = question && error instanceof ApiError && error.code === MASS_EDIT_HAS_CLASHES ? error.params?.["choices"] : undefined;
    return typeof choices === "string" ? `${text} ${choices}` : text;
  };

  const write = async (current: MassEditAnswer | null, choice: "keep" | "park" = "keep") => {
    setProblem(null);
    setWorking("writing");
    // What clashes is left where it is (Byt sal, Byt lärare, and Flytta's first choice) or set aside (Flytta's second), as the question said it would be, and the write is held to the question: it
    // names the lessons the question said clash, and a lesson that clashes now and is not among them writes nothing (the gateway's 409 MASS_EDIT_ANSWER_CHANGED). A request with none that clash is sent
    // to cancel, so that a lesson that has begun to clash since the question is a 409 and not left or set aside.
    const items = plan.items;
    const onClash = !current || current.clashing === 0 ? "CANCEL" : choice === "park" ? "PARK" : "KEEP";
    // A PARK is also held to the lessons the question said it sets aside (`expectedParked`): a ring and a card are among those it refused and not set aside, and what a colleague's change makes of them is not for the write to decide (g563).
    const send = () =>
      massEdit.mutateAsync({
        items,
        onClash,
        ...(fromWeek ? { from: fromWeek } : {}),
        ...(current && onClash !== "CANCEL" ? { expectedClashing: refusedOf(current).map((lesson) => lesson.lessonId) } : {}),
        ...(current && onClash === "PARK" ? { expectedParked: parkableIdsOf(current.lessons) } : {}),
      });
    try {
      const result = await (guard ? guard(send) : send());
      // A write that changed nothing is a 200 with no version (every lesson that went when the question was asked was refused now, for a reason the choice does not cover): it is no
      // success and has nothing to undo, and the lessons did not move under the page. The dialog says so and stays, the answer is the old one's no more (g553).
      if (result.going === 0 && result.parked === 0) {
        setAnswered(null);
        setProblem(t("nothingWritten", { count: result.clashing }));
        return;
      }
      // Every lesson stood as asked already (a colleague locked them too, a double click, two tabs): a 200 with no version and no undo. Nothing was written, so there is nothing to undo, and
      // an Ångra that sent no lessons would be a 400 (g564).
      if (result.versionId === null && result.undo.length === 0 && result.going > 0 && result.parked === 0) {
        onOpenChange(false);
        toast.info(t("standsAsAsked", { count: result.going }));
        return;
      }
      onApplied();
      onOpenChange(false);
      const warned = result.lessons.filter((lesson) => warningsOf(kind, lesson).length > 0);
      const texts = warningSentences(tEngine, andMore, warned.flatMap((lesson) => warningsOf(kind, lesson)));
      const moved = lockedByMoveOf(result);
      // The question is about the timetable as it stood when it was asked. A lesson that clashed then and goes now is written (the gateway does, and says which), and the toast says that it was
      // more than the question said: what was told before is not what was written, and the toast must not pass it for it (g553).
      const more = result.noLongerClashing?.length ?? 0;
      const description = [
        more > 0 && current ? t("changedSince", { count: more, askedGoing: current.going, going: result.going }) : null,
        result.parked > 0 ? t("parked", { count: result.parked }) : null,
        moved.length > 0 ? t("lockedByMove", { count: moved.length }) : null,
        plan.same.length > 0 ? t("same", { kind, count: plan.same.length }) : null,
        result.told > 0 ? t("told", { count: result.told }) : null,
        warned.length > 0 ? `${t("warned", { count: warned.length })} ${texts.join(" ")}` : null,
      ]
        .filter((part) => part !== null)
        .join(" ");
      const title = t("done", { kind, count: result.going });
      const options = {
        ...(description ? { description } : {}),
        duration: UNDO_TOAST_MS,
        action: { label: t("undo"), onClick: () => void undo(result.undo) },
        ...(moved.length > 0 ? { cancel: { label: t("unlockMoved"), onClick: () => void unlockMoved(moved) } } : {}),
      };
      if (warned.length > 0 || more > 0) toast.warning(title, options);
      else toast.success(title, options);
    } catch (error) {
      // Avbryt on the question before a change in Direkt is an answer and not a failure: the dialog stays as it was.
      if (error instanceof DirectReachDeclined) return;
      if (!question && isRefusedLock(error)) {
        setProblem(await refusedLock(error, items, kind === "unlock" ? "unlock" : "lock"));
        return;
      }
      // Something clashes now that did not when the question was asked: the sentence says how many and which, and the answer is no longer the answer.
      if (error instanceof ApiError && error.status === 409 && (error.code === MASS_EDIT_HAS_CLASHES || error.code === MASS_EDIT_ANSWER_CHANGED)) setAnswered(null);
      // No answer at all: the gateway may have written everything, and "the server could not be reached" would be taken for "nothing happened" (g553).
      if (outcomeUnknown(error)) setAnswered(null);
      setProblem(outcomeUnknown(error) ? t("outcomeUnknown") : refusalText(error));
    } finally {
      setWorking(null);
    }
  };

  const refused = answer ? refusedOf(answer) : [];
  const parkable = answer ? parkableOf(answer.lessons) : 0;
  const names = new Map(lessons.map((lesson) => [lesson.id, lessonName(lesson)]));
  const anyRing = refused.some((lesson) => lesson.ring);
  const reach = answer ? reachOf(answer, lessons, kind) : null;
  const reachWarnings = reach ? warningSentences(tEngine, andMore, reach.warned.flatMap((lesson) => warningsOf(kind, lesson))) : [];
  const rest = answer ? answer.clashing - parkable : 0;
  const left = answer && kind === "park" ? blocksLeft(answer) : null;
  // What Lås and Lås upp change, by name, before it is written (there is no question to say it), and what an unlock takes off with the lock.
  const changing = !question ? plan.items.map((item) => names.get(item.lessonId) ?? "?") : [];
  const withExemption = kind === "unlock" ? lessons.filter((lesson) => lesson.isLocked && (lesson.exemptFrom?.length ?? 0) > 0).length : 0;

  return (
    // Shut against Esc, the X and a click outside only while a write is on its way (a question writes nothing, and Avbryt closes it too), and the X says so as the other dialogs' do (g553).
    <Dialog open={open} onOpenChange={(next) => (working === "writing" ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" closeDisabled={working === "writing"}>
        <DialogHeader>
          <DialogTitle>{t("title", { kind, count: lessons.length })}</DialogTitle>
          <DialogDescription>{t("body", { kind })}</DialogDescription>
          <p className="text-xs text-muted-foreground">{kind === "lock" || kind === "unlock" ? t("capLock", { kind, max: MASS_EDIT_MAX_LOCK_UNITS }) : fromWeek ? t("fromCap", { max: MASS_EDIT_FROM_CAP }) : t("cap", { kind, max: MASS_EDIT_CAPS[kind] })}</p>
        </DialogHeader>

        {kind === "shift" ? (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="mass-days">{t("days")}</Label>
              <Input id="mass-days" type="number" inputMode="numeric" min={-6} max={6} step={1} value={days} onChange={(event) => setDays(event.target.value)} aria-describedby="mass-hint" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mass-minutes">{t("minutes")}</Label>
              <Input id="mass-minutes" type="number" inputMode="numeric" min={-720} max={720} step={5} value={minutes} onChange={(event) => setMinutes(event.target.value)} aria-describedby="mass-hint" />
            </div>
            <p id="mass-hint" className="col-span-2 text-xs text-muted-foreground">
              {t("hint")}
            </p>
          </div>
        ) : null}
        {kind === "room" ? <RoomField value={room} onChange={setRoom} /> : null}
        {kind === "teacher" ? <TeacherField value={teacher} onChange={setTeacher} /> : null}
        {kind === "teacher" ? <FromField yearId={lessons[0]?.academicYearId} value={from} onChange={setFrom} /> : null}

        {tooMany ? (
          <Notice tone="warning" role="status">
            <p>{t("fromTooMany", { count: plan.items.length, max: MASS_EDIT_FROM_CAP })}</p>
          </Notice>
        ) : null}
        {outside.length > 0 ? (
          <Notice tone="warning" role="status">
            <p>{t("outside", { count: outside.length })}</p>
          </Notice>
        ) : null}

        {/* What the question answered, or why it was not asked: one live region that is always in the tree, so that the answer is announced as it arrives. */}
        <div role="status" aria-live="polite" className="min-h-5 space-y-2 text-sm" data-mass-edit-answer={answer ? "shown" : undefined}>
          {working === "asking" ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {t("checking")}
            </p>
          ) : null}
          {question && !asksAtOnce(kind) && !answer && working === null && !problem && !chosen ? <p className="text-muted-foreground">{t("nothing", { kind })}</p> : null}
          {answer ? (
            <>
              <p className="text-base font-semibold">{t("answer", { going: answer.going, clashing: answer.clashing })}</p>
              {answer.going === 0 && answer.clashing > 0 ? <p>{t("noneGo", { kind })}</p> : null}
              {refused.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium">{t("clashesTitle")}</p>
                  <ul className="list-disc space-y-1 pl-5">
                    {refused.slice(0, SHOWN).map((lesson) => (
                      <li key={lesson.lessonId}>
                        <span className="font-medium">{names.get(lesson.lessonId) ?? "?"}</span>
                        {saidOf(lesson) ? `: ${saidOf(lesson)}` : ""}
                      </li>
                    ))}
                  </ul>
                  {refused.length > SHOWN ? <p className="text-muted-foreground">{t("moreClashes", { count: refused.length - SHOWN })}</p> : null}
                  {anyRing ? <p>{t("ring")}</p> : null}
                </div>
              ) : null}
              {reach && reach.locked > 0 ? <p>{t("reachLocked", { count: reach.locked })}</p> : null}
              {reach && reach.followed > 0 ? <p>{t("reachFollowed", { count: reach.followed })}</p> : null}
              {reach && reach.warned.length > 0 ? <p>{`${t("reachWarned", { kind, count: reach.warned.length })} ${reachWarnings.join(" ")}`}</p> : null}
              {left && left.lessons > 0 ? <p>{t("blockLeft", { count: left.lessons, blocks: left.blocks.join(", ") })}</p> : null}
              {answer.clashing > 0 && answer.going > 0 ? (
                <>
                  <p>{t("keepLine", { count: answer.clashing })}</p>
                  {kind === "shift" && parkable > 0 ? <p>{parkable === answer.clashing ? t("parkAll", { count: answer.clashing }) : t("parkSome", { parkable, rest })}</p> : null}
                </>
              ) : null}
            </>
          ) : null}
          {changing.length > 0 ? (
            <div className="space-y-1">
              <p className="font-medium">{t("changingTitle", { kind })}</p>
              <ul className="list-disc space-y-1 pl-5">
                {changing.slice(0, SHOWN).map((name, index) => (
                  <li key={index}>{name}</li>
                ))}
              </ul>
              {changing.length > SHOWN ? <p className="text-muted-foreground">{t("moreClashes", { count: changing.length - SHOWN })}</p> : null}
            </div>
          ) : null}
          {!question && lessons.length > markedCount ? <p>{t("lockReach", { marked: markedCount, total: lessons.length })}</p> : null}
          {!question && withExemption > 0 ? <p>{t("exemptionEnds", { count: withExemption })}</p> : null}
          {chosen && plan.same.length > 0 ? <p className="text-muted-foreground">{t("same", { kind, count: plan.same.length })}</p> : null}
          {(!question || asksAtOnce(kind)) && plan.items.length === 0 ? <p>{t("nothingToChange", { kind })}</p> : null}
        </div>

        {problem ? (
          <Notice tone="destructive">
            <p>{problem}</p>
          </Notice>
        ) : null}

        <DialogFooter className="gap-2 sm:flex-wrap">
          <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => onOpenChange(false)} disabled={working === "writing"}>
            {t("cancel")}
          </Button>
          {question && answer && answer.going > 0 ? (
            answer.clashing === 0 ? (
              <Button className="min-h-11 sm:min-h-9" onClick={() => void write(answer)} disabled={working !== null} data-writes="SCHEMALAGGNING DRIFT">
                {working === "writing" ? <Loader2 className="animate-spin" /> : null}
                {t("applyAll", { kind, count: answer.going })}
              </Button>
            ) : (
              <>
                <Button className="h-auto min-h-11 whitespace-normal py-2 sm:min-h-9" onClick={() => void write(answer, "keep")} disabled={working !== null} data-writes="SCHEMALAGGNING DRIFT">
                  {working === "writing" ? <Loader2 className="animate-spin" /> : null}
                  {t("applyGoing", { kind, count: answer.going })}
                </Button>
                {kind === "shift" && parkable > 0 ? (
                  <Button variant="outline" className="h-auto min-h-11 whitespace-normal py-2 sm:min-h-9" onClick={() => void write(answer, "park")} disabled={working !== null} data-writes="SCHEMALAGGNING DRIFT">
                    {t("applyPark", { count: answer.going })}
                  </Button>
                ) : null}
              </>
            )
          ) : question && (!asksAtOnce(kind) || (answer === null && working === null)) ? (
            <Button className="min-h-11 sm:min-h-9" onClick={() => void ask()} disabled={!canAsk} data-writes="SCHEMALAGGNING DRIFT">
              {working === "asking" ? <Loader2 className="animate-spin" /> : null}
              {t("check")}
            </Button>
          ) : !question ? (
            <Button className="min-h-11 sm:min-h-9" onClick={() => void write(null)} disabled={plan.items.length === 0 || working !== null} data-writes="SCHEMALAGGNING DRIFT">
              {working === "writing" ? <Loader2 className="animate-spin" /> : null}
              {t("applyAll", { kind, count: plan.items.length })}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
