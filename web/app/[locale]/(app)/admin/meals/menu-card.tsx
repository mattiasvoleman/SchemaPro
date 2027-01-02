"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, ClipboardPaste } from "lucide-react";
import { toast } from "sonner";
import { useProfile, useReadOnly } from "@/components/profile-context";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { profileWrites } from "@/lib/admin-areas";
import { apiErrorText } from "@/lib/api-error-text";
import { mondayOf, shiftDate, weekdayOf } from "@/lib/family-schedule";
import { guardLeaving } from "@/lib/leave-guard";
import { useActiveYear, useSchoolBreaks } from "@/lib/queries";
import { MENU_KEPT_DAYS, MENU_LINES_MAX, MENU_SAVE_DAYS_MAX, MENU_TEXT_MAX, menuByDate, menuTextOf, menuTextProblem, type SchoolMenuSave } from "@/lib/school-menu";
import { parsePastedMenu } from "@/lib/school-menu-paste";
import { fetchSchoolMenuSpan, useSaveSchoolMenu, useSchoolMenu } from "@/lib/school-menu-queries";
import type { SchoolBreak } from "@/lib/types";
import { isoWeek, toDateString } from "@/lib/utils";

/** What is typed for a day, and what the day held when the typing began: null where it held nothing. */
interface Draft {
  text: string;
  previous: string | null;
}

interface PastedDraft extends Draft {
  date: string;
  include: boolean;
  noSchool: boolean;
  /** Before the oldest day the school keeps: it cannot be saved. */
  tooOld: boolean;
  writtenWeekday?: number;
}

/** A button that cannot act says so and keeps focus: a `disabled` one that had it would drop it to the top of the page. */
const BLOCKED = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

/** A lov or studiedag of the whole school: one for some årskurser only is a day the kitchen cooks. */
const closedOn = (date: string, breaks: readonly SchoolBreak[]): boolean =>
  weekdayOf(date) > 5 ||
  breaks.some((one) => one.minGradeLevel === null && one.maxGradeLevel === null && one.startDate.slice(0, 10) <= date && date <= one.endDate.slice(0, 10));

/** The first week after this one with a school day in it. */
function nextSchoolMonday(today: string, breaks: readonly SchoolBreak[]): string {
  const next = shiftDate(mondayOf(today), 7);
  for (let monday = next, weeks = 0; weeks < 26; monday = shiftDate(monday, 7), weeks += 1) {
    if ([0, 1, 2, 3, 4].some((day) => !closedOn(shiftDate(monday, day), breaks))) return monday;
  }
  return next;
}

const weekNumberOf = (date: string): number => {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return isoWeek(new Date(year, month - 1, day));
};

/**
 * Matsedel: what is served, a text per day. The administration writes a week in its fields, or pastes one or several and sees
 * them split by day before anything is saved. Everybody signed in at the school reads it.
 */
export function MenuCard() {
  const t = useTranslations("schoolMenu");
  const years = useActiveYear();
  const breaks = useSchoolBreaks(years.activeYear?.id ?? null);
  // The week shown opens on the next with school, which the lov decide: the fields wait for them.
  const waiting = years.isLoading || breaks.isLoading;
  return (
    <SectionCard id="school-menu" title={t("title")} description={t("description")} className="print:hidden">
      {waiting ? (
        <div aria-busy="true">
          <Skeleton className="h-40 w-full" />
        </div>
      ) : (
        <MenuEditor breaks={breaks.data ?? []} />
      )}
    </SectionCard>
  );
}

function MenuEditor({ breaks }: { breaks: readonly SchoolBreak[] }) {
  const t = useTranslations("schoolMenu");
  const tCommon = useTranslations("common");
  const tDays = useTranslations("days");
  const locale = useLocale();
  const me = useProfile().profile;
  const readOnly = useReadOnly();
  const writes = profileWrites(me?.adminProfile === undefined ? "FULL" : me.adminProfile, "DRIFT") && !readOnly;
  const [picked, setPicked] = useState<string | null>(null);
  const monday = picked ?? nextSchoolMonday(toDateString(new Date()), breaks);
  const sunday = shiftDate(monday, 6);
  // A day older than this is removed at the next save, and the gateway takes none: the card turns no further back.
  const oldest = shiftDate(toDateString(new Date()), -MENU_KEPT_DAYS);
  const atOldest = shiftDate(monday, -7) < oldest;
  const menu = useSchoolMenu(monday, sunday);
  const save = useSaveSchoolMenu();
  const [edits, setEdits] = useState<Record<string, Draft>>({});
  const [paste, setPaste] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ days: PastedDraft[]; unplaced: string[] } | null>(null);
  const [splitting, setSplitting] = useState(false);
  const [splitFailed, setSplitFailed] = useState<"nothing" | "load" | null>(null);
  const [changed, setChanged] = useState<string[]>([]);
  // Where focus goes when the button that was pressed goes away with the press: to the thing it opened, once that is drawn.
  const focusNext = useRef<"box" | "found" | "opener" | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const found = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusNext.current === null) return;
    const target = { box, found, opener }[focusNext.current].current;
    if (!target) return;
    focusNext.current = null;
    target.focus();
  });
  // Counts the splits: one that is answered after *Avbryt* opens nothing.
  const splitRun = useRef(0);

  const stored = menuByDate(menu.data?.days ?? []);
  const dayMonth = (date: string) =>
    new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
  const dayName = (date: string) => `${tDays(String(weekdayOf(date)))} ${dayMonth(date)}`;
  // A weekday as a sentence writes it ("måndag", "Monday"): 4 January 2027 is a Monday.
  const weekdayWord = (weekday: number) =>
    new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2027, 0, 3 + weekday)));
  const dayInSentence = (date: string) => `${weekdayWord(weekdayOf(date))} ${dayMonth(date)}`;
  const problemText = (text: string): string | undefined => {
    const problem = menuTextProblem(text);
    if (problem === null) return undefined;
    if (problem === "control") return t("textControl");
    return problem === "long" ? t("textTooLong", { max: MENU_TEXT_MAX }) : t("textTooManyLines", { max: MENU_LINES_MAX });
  };

  // Monday to Friday, and a weekend day that holds something or has been typed in.
  const shown = [0, 1, 2, 3, 4, 5, 6].map((day) => shiftDate(monday, day)).filter((date, day) => day < 5 || stored.has(date) || edits[date] !== undefined);
  const edited = Object.entries(edits).filter(([, draft]) => menuTextOf(draft.text) !== draft.previous);
  const chosen = preview?.days.filter((day) => day.include) ?? [];
  const sending: SchoolMenuSave["days"] = (preview ? chosen.map((day) => [day.date, day] as const) : edited).map(([date, draft]) => ({
    date,
    text: menuTextOf(draft.text),
    previous: draft.previous,
  }));
  const broken = (preview ? chosen : edited.map(([, draft]) => draft)).some((draft) => menuTextProblem(draft.text) !== null);
  const unsendable = save.isPending || sending.length === 0 || sending.length > MENU_SAVE_DAYS_MAX || broken;
  const step = (days: number) => {
    // While a pasted text is on screen its days were read against this week.
    if (preview === null && !(days < 0 && atOldest)) setPicked(shiftDate(monday, days));
  };
  // Typed, pasted and unsaved: a link or a closed tab asks before it is lost. A preview stands on a pasted text still in hand.
  const unsaved = edited.length > 0 || (paste ?? "").trim() !== "";
  const leaveText = t("leave");
  useEffect(() => (unsaved ? guardLeaving(leaveText) : undefined), [unsaved, leaveText]);

  const submit = () => {
    if (unsendable) return;
    const sent = sending;
    const pasted = preview !== null;
    setChanged([]);
    save.mutate(
      { days: sent },
      {
        onSuccess: (answer) => {
          // What was typed while the answer was on its way stays; a pasted day that was saved replaces what was typed for it before.
          // A day that was typed on has read what was just sent: the next save must not call that somebody else's change.
          setEdits((now) =>
            Object.fromEntries(
              Object.entries(now).flatMap(([date, draft]): Array<[string, Draft]> => {
                const day = sent.find((one) => one.date === date);
                if (!day) return [[date, draft]];
                return pasted || menuTextOf(draft.text) === day.text ? [] : [[date, { ...draft, previous: day.text }]];
              }),
            ),
          );
          if (pasted) {
            setPreview(null);
            setPaste(null);
          }
          setChanged(answer.changed);
          toast.success(t("saved"));
        },
        onError: (error) => toast.error(apiErrorText(error, tCommon)),
      },
    );
  };

  const split = async () => {
    if (paste === null || paste.trim() === "" || splitting) return;
    const run = ++splitRun.current;
    const parsed = parsePastedMenu(paste, monday);
    if (parsed.days.length === 0) {
      setSplitFailed("nothing");
      return;
    }
    setSplitting(true);
    setSplitFailed(null);
    try {
      const existing = menuByDate(await fetchSchoolMenuSpan(parsed.days[0]!.date, parsed.days[parsed.days.length - 1]!.date));
      if (run !== splitRun.current) return;
      focusNext.current = "found";
      setPreview({
        unplaced: parsed.unplaced,
        days: parsed.days.map((day) => {
          const noSchool = closedOn(day.date, breaks);
          const tooOld = day.date < oldest;
          return {
            date: day.date,
            text: day.lines.join("\n"),
            previous: existing.get(day.date) ?? null,
            noSchool,
            tooOld,
            writtenWeekday: day.writtenWeekday,
            // A day without school, or whose date and weekday disagree, is saved only if somebody says so.
            include: !noSchool && !tooOld && day.writtenWeekday === undefined && day.lines.length > 0,
          };
        }),
      });
    } catch {
      if (run === splitRun.current) setSplitFailed("load");
    } finally {
      if (run === splitRun.current) setSplitting(false);
    }
  };

  const setPasted = (date: string, over: Partial<PastedDraft>) =>
    setPreview((now) => (now ? { ...now, days: now.days.map((day) => (day.date === date ? { ...day, ...over } : day)) } : now));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        {/* The arrows stand one on each side of the week, also on a narrow phone: the label wraps, not the row. */}
        <div className="flex min-w-0 items-center gap-3">
        <Button variant="outline" size="icon" aria-label={t("previousWeek")} onClick={() => step(-7)} aria-disabled={preview !== null || atOldest || undefined} className={`shrink-0 ${BLOCKED}`}>
          <ChevronLeft aria-hidden="true" />
        </Button>
        <span className="min-w-0 text-sm font-medium tabular-nums" aria-live="polite">
          {t("week", { week: weekNumberOf(monday), from: dayMonth(monday), to: dayMonth(shiftDate(monday, 4)) })}
        </span>
        <Button variant="outline" size="icon" aria-label={t("nextWeek")} onClick={() => step(7)} aria-disabled={preview !== null || undefined} className={`shrink-0 ${BLOCKED}`}>
          <ChevronRight aria-hidden="true" />
        </Button>
        </div>
        {writes && paste === null ? (
          <Button
            ref={opener}
            variant="outline"
            size="sm"
            className="ml-auto"
            onClick={() => {
              focusNext.current = "box";
              setPaste("");
            }}
            data-writes="DRIFT"
          >
            <ClipboardPaste aria-hidden="true" />
            {t("paste")}
          </Button>
        ) : null}
      </div>

      {changed.length > 0 ? (
        <Notice tone="warning" role="alert" title={t("changedTitle")}>
          {t("changedBody", { days: changed.map(dayInSentence).join(", ") })}
        </Notice>
      ) : null}

      {paste !== null && preview === null ? (
        <div className="space-y-2">
          <FormField id="school-menu-paste" label={t("pasteLabel")} hint={t("pasteHint", { week: weekNumberOf(monday) })}>
            <Textarea
              ref={box}
              rows={10}
              value={paste}
              onChange={(event) => {
                setPaste(event.target.value);
                setSplitFailed(null);
              }}
            />
          </FormField>
          {splitFailed ? (
            <Notice tone="warning" role="alert">
              {t(splitFailed === "nothing" ? "nothingFound" : "loadFailed")}
            </Notice>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className={BLOCKED} onClick={() => void split()} aria-disabled={paste.trim() === "" || splitting || undefined} data-writes="DRIFT">
              {t("split")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                splitRun.current += 1;
                setSplitting(false);
                focusNext.current = "opener";
                setSplitFailed(null);
                setPaste(null);
              }}
            >
              {t("cancel")}
            </Button>
          </div>
        </div>
      ) : null}

      {preview !== null ? (
        <>
          <h3 ref={found} tabIndex={-1} className="rounded-sm text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {t("found", { count: preview.days.length })}
          </h3>
          {preview.unplaced.length > 0 ? (
            <Notice tone="warning" title={t("unplacedTitle")}>
              <ul className="list-disc pl-5">
                {preview.unplaced.map((line, index) => (
                  <li key={index} className="[overflow-wrap:anywhere]">
                    {line}
                  </li>
                ))}
              </ul>
            </Notice>
          ) : null}
          <ul className="space-y-4">
            {preview.days.map((day) => {
              const text = menuTextOf(day.text);
              // What is to be known before the day is ticked, read out with its field and its box.
              const remarks = [
                day.tooOld ? t("tooOld", { max: MENU_KEPT_DAYS }) : null,
                day.previous === null || text === day.previous ? null : text !== null ? t("replaces") : day.include ? t("removes") : null,
                day.noSchool ? t("noSchool") : null,
                day.writtenWeekday === undefined
                  ? null
                  : t("conflict", { written: weekdayWord(day.writtenWeekday), actual: weekdayWord(weekdayOf(day.date)), date: dayMonth(day.date) }),
              ].flatMap((remark, index) => (remark === null ? [] : [{ id: `school-menu-${day.date}-remark-${index}`, remark }]));
              const describedBy = remarks.map((one) => one.id).join(" ") || undefined;
              return (
                <li key={day.date} className="space-y-1.5">
                  <FormField id={`school-menu-${day.date}`} label={dayName(day.date)} error={day.include ? problemText(day.text) : undefined}>
                    <Textarea rows={3} value={day.text} aria-describedby={describedBy} onChange={(event) => setPasted(day.date, { text: event.target.value })} />
                  </FormField>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-4"
                        checked={day.include}
                        disabled={day.tooOld}
                        aria-describedby={describedBy}
                        onChange={(event) => setPasted(day.date, { include: event.target.checked })}
                      />
                      {t("include", { day: dayInSentence(day.date) })}
                    </label>
                    {remarks.map((one) => (
                      <span key={one.id} id={one.id}>
                        {one.remark}
                      </span>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ) : menu.isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-40 w-full" />
        </div>
      ) : !menu.data ? (
        <LoadError variant="inline" title={t("loadFailed")} hint={t("loadFailedHint")} />
      ) : (
        <ul className="space-y-3">
          {shown.map((date) => (
            <li key={date}>
              <FormField
                id={`school-menu-${date}`}
                label={dayName(date)}
                hint={closedOn(date, breaks) && weekdayOf(date) <= 5 ? t("noSchool") : undefined}
                error={edits[date] ? problemText(edits[date].text) : undefined}
              >
                <Textarea
                  rows={3}
                  readOnly={!writes}
                  value={edits[date]?.text ?? stored.get(date) ?? ""}
                  onChange={(event) =>
                    setEdits((now) => ({ ...now, [date]: { text: event.target.value, previous: now[date] ? now[date].previous : (stored.get(date) ?? null) } }))
                  }
                />
              </FormField>
            </li>
          ))}
        </ul>
      )}

      {writes ? (
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm text-muted-foreground">{t("note")}</p>
          {sending.length > MENU_SAVE_DAYS_MAX ? <Notice tone="warning">{t("tooMany", { max: MENU_SAVE_DAYS_MAX })}</Notice> : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" className={BLOCKED} onClick={submit} aria-disabled={unsendable || undefined} data-writes="DRIFT">
              {t("save")}
            </Button>
            {preview !== null ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  focusNext.current = "box";
                  setPreview(null);
                }}
              >
                {t("back")}
              </Button>
            ) : null}
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {sending.length > 0 ? t(preview ? "selected" : "pending", { count: sending.length }) : ""}
            </span>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("readOnly")}</p>
      )}
    </div>
  );
}
