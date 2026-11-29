"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { ApiError } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { DirectReachDeclined } from "@/lib/direct-reach";
import {
  isShift,
  outcomeUnknown,
  MASS_EDIT_HAS_CLASHES,
  MASS_EDIT_RING_SENTENCE,
  parkableOf,
  refusedOf,
  shiftPlan,
  useMassEdit,
  type MassEditAnswer,
  type MassEditItem,
  type MassEditLesson,
  type Shift,
} from "@/lib/mass-edit";
import { warningText } from "@/lib/staffing-warnings";
import type { MasterLesson } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";

/**
 * FLYTTA FLERA LEKTIONER PÅ EN GÅNG (E5b): the dialog of the selection bar's Flytta.
 *
 * The same shift for every marked lesson, asked about first and written second. "Pröva" is a dry run (the gateway's own code, rolled back, so the answer is what
 * the request does when it is sent) and says "18 går, 2 krockar" before anything changes; what is sent after is the very same items, and the choice is the
 * gateway's own: change the ones that go and set the clashing ones aside (`PARK`), or leave it (the dialog closes and nothing was written). The answer is for the items it
 * was asked about: a field changed, or a lesson a colleague has moved in the meantime, and it is no longer shown (Flytta waits for a new Pröva).
 *
 * Ångra is the answer's `undo`, sent back as the items of a new request, from the toast: 15 s, as after a swap. The page's own undo list is cleared when anything is
 * written (the lessons moved under it), as after a swap.
 */

/** How long the toast, and with it Ångra, stays up (as after a swap's apply). */
const UNDO_TOAST_MS = 15_000;

/** The most clashing lessons told by name; the rest are counted. */
const SHOWN = 5;

export interface MassEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The marked lessons, as the page holds them (at most MASS_EDIT_MAX: the bar does not open the dialog for more). */
  lessons: readonly MasterLesson[];
  /** How a lesson is named in the list of what cannot go: the page's own, "Matematik 7A". */
  lessonName: (lesson: MasterLesson) => string;
  /** The last day of the school's week (5, or 7 when it has lessons at the weekend). */
  lastDay: number;
  /** The question before a change in Direkt that reaches families, asked around the write and never around a question or an undo. */
  guard?: <T>(run: () => Promise<T>) => Promise<T>;
  /** Lessons were moved under the page (a write, or its undo): the page's undo list goes. */
  onApplied: () => void;
}

/**
 * What a write reaches beyond the marked lessons, which the question already knows (g553): the lessons a card's move locks that are not marked, and the lessons of the block on the
 * same times that follow it. "20 går" is the marked lessons, and the dialog says what else is moved or locked before anything is written. Here and not in lib/mass-edit.ts, which the
 * selection bar imports at once: the dialog is the lazy chunk, and the route has 2 KB left under its budget.
 */
function reachOf(answer: MassEditAnswer, marked: ReadonlyArray<{ id: string }>): { locked: number; followed: number; warned: MassEditLesson[] } {
  const own = new Set(marked.map((lesson) => lesson.id));
  const beyond = (ids: Array<string[] | undefined>) => new Set(ids.flatMap((list) => list ?? []).filter((id) => !own.has(id))).size;
  return {
    locked: beyond(answer.lessons.map((lesson) => lesson.lockedLessonIds)),
    followed: beyond(answer.lessons.map((lesson) => lesson.followedLessonIds)),
    warned: answer.lessons.filter((lesson) => lesson.status === "APPLIED" && lesson.warnings && lesson.warnings.length > 0),
  };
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

export function MassEditDialog({ open, onOpenChange, lessons, lessonName, lastDay, guard, onApplied }: MassEditDialogProps) {
  const t = useTranslations("massEdit");
  const tCommon = useTranslations("common");
  const tEngine = useTranslations("engineMessages");
  const massEdit = useMassEdit();
  const [days, setDays] = useState("0");
  const [minutes, setMinutes] = useState("0");
  // What the last question was asked of, and what it answered: shown only while the items are still those (a field or a lesson that has changed since is a new question).
  const [answered, setAnswered] = useState<{ key: string; answer: MassEditAnswer } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState<"asking" | "writing" | null>(null);
  const asked = useRef(0);

  const shift: Shift = { days: wholeNumber(days), minutes: wholeNumber(minutes) };
  const plan = shiftPlan(lessons, shift, lastDay);
  const key = JSON.stringify(plan.items);
  const answer = answered && answered.key === key ? answered.answer : null;

  // The dialog opens on no shift and no answer, every time.
  useEffect(() => {
    if (!open) return;
    setDays("0");
    setMinutes("0");
    setAnswered(null);
    setProblem(null);
    setWorking(null);
    asked.current += 1;
  }, [open]);

  const sentence = (error: unknown): string => (error instanceof Error ? apiErrorText(error, tCommon) : t("failed"));
  const canAsk = open && isShift(shift) && plan.outside.length === 0 && plan.items.length > 0 && working === null;

  const ask = async () => {
    const mine = ++asked.current;
    setProblem(null);
    setWorking("asking");
    try {
      const result = await massEdit.mutateAsync({ items: plan.items, dryRun: true });
      if (mine === asked.current) setAnswered({ key, answer: result });
    } catch (error) {
      if (mine === asked.current) setProblem(sentence(error));
    } finally {
      if (mine === asked.current) setWorking(null);
    }
  };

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
      const back = await massEdit.mutateAsync({ items, versionName: "Före ångra" });
      onApplied();
      toast.success(t("undone"), back.told > 0 ? { description: t("told", { count: back.told }) } : undefined);
    } catch (error) {
      // The toast that carried Ångra went when it was pressed, and with it the only way back. The sentence of a refusal says what to do and to undo again ("Lägg tillbaka lektionen från
      // Parkering och ångra igen"), and the network or the gateway's being busy is not the next time's: so the sentence stays as long as Ångra did and carries Ångra igen (g553).
      toast.error(sentence(error), { duration: UNDO_TOAST_MS, action: { label: t("undoAgain"), onClick: () => void undo(items) } });
    }
  };

  const write = async (current: MassEditAnswer) => {
    setProblem(null);
    setWorking("writing");
    // A request with clashing lessons is sent to set aside what PARK sets aside; one without is sent to cancel, so that a lesson that has begun to clash since the question is a 409 and not set aside.
    const items = plan.items;
    const send = () => massEdit.mutateAsync({ items, onClash: current.clashing > 0 ? "PARK" : "CANCEL" });
    try {
      const result = await (guard ? guard(send) : send());
      // A write that changed nothing is a 200 with no version (every lesson that went when the question was asked was refused now, for a reason PARK does not set aside): it is no
      // success and has nothing to undo, and the lessons did not move under the page. The dialog says so and stays, the answer is the old one's no more (g553).
      if (result.going === 0 && result.parked === 0) {
        setAnswered(null);
        setProblem(t("nothingWritten", { count: result.clashing }));
        return;
      }
      onApplied();
      onOpenChange(false);
      const warned = result.lessons.filter((lesson) => lesson.warnings && lesson.warnings.length > 0);
      const texts = [...new Set(warned.flatMap((lesson) => (lesson.warnings ?? []).map((warning) => warningText(tEngine, warning))))].slice(0, 3);
      // The question is about the timetable as it stood when it was asked. A lesson a colleague has put in the way since (it is not one of the marked, so `expected` does not see it)
      // is set aside by PARK all the same, and the write says so here: what was told before is not what was written, and the toast must not pass it for it (g553).
      const askedParked = parkableOf(current.lessons);
      const differs = result.going !== current.going || result.parked !== askedParked;
      const description = [
        differs ? t("changedSince", { askedGoing: current.going, askedParked, going: result.going, parked: result.parked }) : null,
        result.parked > 0 ? t("parked", { count: result.parked }) : null,
        result.told > 0 ? t("told", { count: result.told }) : null,
        warned.length > 0 ? `${t("warned", { count: warned.length })} ${texts.join(" ")}` : null,
      ]
        .filter((part) => part !== null)
        .join(" ");
      const title = t("done", { count: result.going });
      const options = {
        ...(description ? { description } : {}),
        duration: UNDO_TOAST_MS,
        action: { label: t("undo"), onClick: () => void undo(result.undo) },
      };
      if (warned.length > 0 || differs) toast.warning(title, options);
      else toast.success(title, options);
    } catch (error) {
      // Avbryt on the question before a change in Direkt is an answer and not a failure: the dialog stays as it was.
      if (error instanceof DirectReachDeclined) return;
      // Something clashes now that did not when the question was asked: the sentence says how many, and the answer is no longer the answer.
      if (error instanceof ApiError && error.status === 409 && error.code === MASS_EDIT_HAS_CLASHES) setAnswered(null);
      // No answer at all: the gateway may have written everything, and "the server could not be reached" would be taken for "nothing happened" (g553).
      if (outcomeUnknown(error)) setAnswered(null);
      setProblem(outcomeUnknown(error) ? t("outcomeUnknown") : sentence(error));
    } finally {
      setWorking(null);
    }
  };

  const refused = answer ? refusedOf(answer) : [];
  const parkable = answer ? parkableOf(answer.lessons) : 0;
  const names = new Map(lessons.map((lesson) => [lesson.id, lessonName(lesson)]));
  const anyRing = refused.some((lesson) => lesson.ring);
  const reach = answer ? reachOf(answer, lessons) : null;
  const reachWarnings = reach ? [...new Set(reach.warned.flatMap((lesson) => (lesson.warnings ?? []).map((warning) => warningText(tEngine, warning))))].slice(0, 3) : [];
  const rest = answer ? answer.clashing - parkable : 0;

  return (
    // Shut against Esc, the X and a click outside only while a write is on its way (a question writes nothing, and Avbryt closes it too), and the X says so as the other dialogs' do (g553).
    <Dialog open={open} onOpenChange={(next) => (working === "writing" ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" closeDisabled={working === "writing"}>
        <DialogHeader>
          <DialogTitle>{t("title", { count: lessons.length })}</DialogTitle>
          <DialogDescription>{t("body")}</DialogDescription>
        </DialogHeader>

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

        {plan.outside.length > 0 ? (
          <Notice tone="warning" role="status">
            <p>{t("outside", { count: plan.outside.length })}</p>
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
          {!answer && working === null && !problem && !isShift(shift) ? <p className="text-muted-foreground">{t("nothing")}</p> : null}
          {answer ? (
            <>
              <p className="text-base font-semibold">{t("answer", { going: answer.going, clashing: answer.clashing })}</p>
              {answer.going === 0 && answer.clashing > 0 ? <p>{t("noneGo")}</p> : null}
              {refused.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium">{t("clashesTitle")}</p>
                  <ul className="list-disc space-y-1 pl-5">
                    {refused.slice(0, SHOWN).map((lesson) => (
                      <li key={lesson.lessonId}>
                        <span className="font-medium">{names.get(lesson.lessonId) ?? "?"}</span>
                        {withoutRing(lesson.message) ? `: ${withoutRing(lesson.message)}` : ""}
                      </li>
                    ))}
                  </ul>
                  {refused.length > SHOWN ? <p className="text-muted-foreground">{t("moreClashes", { count: refused.length - SHOWN })}</p> : null}
                  {anyRing ? <p>{t("ring")}</p> : null}
                </div>
              ) : null}
              {reach && reach.locked > 0 ? <p>{t("reachLocked", { count: reach.locked })}</p> : null}
              {reach && reach.followed > 0 ? <p>{t("reachFollowed", { count: reach.followed })}</p> : null}
              {reach && reach.warned.length > 0 ? <p>{`${t("reachWarned", { count: reach.warned.length })} ${reachWarnings.join(" ")}`}</p> : null}
              {answer.clashing > 0 && answer.going > 0 ? (
                <p>{parkable === answer.clashing ? t("parkAll", { count: answer.clashing }) : parkable > 0 ? t("parkSome", { parkable, rest }) : t("parkNone", { count: answer.clashing })}</p>
              ) : null}
            </>
          ) : null}
        </div>

        {problem ? (
          <Notice tone="destructive">
            <p>{problem}</p>
          </Notice>
        ) : null}

        <DialogFooter className="gap-2">
          <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => onOpenChange(false)} disabled={working === "writing"}>
            {t("cancel")}
          </Button>
          {answer && answer.going > 0 ? (
            <Button className="min-h-11 sm:min-h-9" onClick={() => void write(answer)} disabled={working !== null} data-writes="SCHEMALAGGNING DRIFT">
              {working === "writing" ? <Loader2 className="animate-spin" /> : null}
              {answer.clashing > 0 ? t("applyGoing", { count: answer.going }) : t("applyAll", { count: answer.going })}
            </Button>
          ) : (
            <Button className="min-h-11 sm:min-h-9" onClick={() => void ask()} disabled={!canAsk} data-writes="SCHEMALAGGNING DRIFT">
              {working === "asking" ? <Loader2 className="animate-spin" /> : null}
              {t("check")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
