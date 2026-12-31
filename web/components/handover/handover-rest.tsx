"use client";

import { useId, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { periodDay } from "@/lib/period-note";
import { dayBefore, weekdayInSentence } from "@/lib/teacher-handover";
import type {
  HandoverClassItem,
  HandoverConflictView,
  HandoverDutyItem,
  HandoverExamItem,
  HandoverPreviewView,
  HandoverShiftItem,
} from "@/lib/teacher-handover-types";

/*
 * What goes beside the posts and lessons: uppdrag, rastvaktspass, klasslärarskap and tentamensvakt. Each row can be unticked (and a class ticked) and says what the run does
 * with it, or why it stays. A thing that cannot go stays with the leaving teacher and is named after the run.
 */

export interface HandoverRestProps {
  preview: HandoverPreviewView;
  checking: boolean;
  /** "has another lesson NO, 8B, måndag 09:00–10:00" */
  conflictText: (conflict: HandoverConflictView) => string;
  onDuties: ((dutyIds: string[]) => void) | null;
  onShifts: ((shiftIds: string[]) => void) | null;
  onClasses: ((groupIds: string[]) => void) | null;
  onExams: ((examIds: string[]) => void) | null;
}

interface Row {
  id: string;
  name: string;
  /** Null: nothing of it can be chosen, so it has no box. */
  checked: boolean | null;
  /** It cannot be chosen, and the text says why. */
  locked?: boolean;
  what: string;
  more: string[];
}

/** A thing an older API lists but does not move: it stays, and there is nothing to choose. */
const stays = (id: string, name: string, what: string): Row => ({ id, name, checked: null, what, more: [] });

export function HandoverRest({ preview, checking, conflictText, onDuties, onShifts, onClasses, onExams }: HandoverRestProps) {
  const t = useTranslations("teacherHandover");
  const tDays = useTranslations("days");
  const locale = useLocale();
  const uid = useId();
  const rightsId = `${uid}-rights`;
  const from = `${preview.fromTeacher.firstName} ${preview.fromTeacher.lastName}`;
  const to = `${preview.toTeacher.firstName} ${preview.toTeacher.lastName}`;
  const day = (value: string) => periodDay(value, locale);
  const weekday = (value: number) => weekdayInSentence(tDays(String(value)), locale);
  const warnings = (conflicts: HandoverConflictView[]) => (conflicts.length > 0 ? [t("preview.warns", { name: to, list: conflicts.map(conflictText).join("; ") })] : []);

  const duty = (entry: HandoverDutyItem): Row => {
    if (entry.times === undefined) return stays(entry.dutyId, entry.label, t("preview.kept"));
    const ended = entry.action === "ENDED";
    const times = entry.times.map((at) => t("when", { day: weekday(at.dayOfWeek), start: at.startTime, end: at.endTime })).join(", ");
    return {
      id: entry.dutyId,
      name: entry.label,
      checked: ended ? null : entry.selected,
      what: ended
        ? t("preview.duty.ENDED")
        : !entry.selected
          ? t("preview.stays")
          : entry.action === "SPLIT"
            ? t("preview.duty.SPLIT", { from, to, last: day(dayBefore(preview.fromDate)), first: day(preview.fromDate) })
            : t("preview.duty.MOVE"),
      more: ended || !entry.selected ? [] : [...(times ? [t("preview.duty.times", { times })] : []), ...warnings(entry.conflicts)],
    };
  };
  const shift = (entry: HandoverShiftItem): Row => {
    const name = `${entry.areaName} ${weekday(entry.dayOfWeek)} ${entry.startTime}–${entry.endTime}`;
    if (entry.blocked === undefined) return stays(entry.shiftId, name, t("preview.kept"));
    const ended = entry.action === "ENDED";
    return {
      id: entry.shiftId,
      name,
      checked: ended ? null : entry.selected,
      what: ended
        ? t("preview.shift.ENDED")
        : !entry.selected
          ? t("preview.stays")
          : entry.blocked
            ? t(`preview.shift.${entry.blocked}`, { name: to })
            : t("preview.shift.goes", { date: day(entry.changesFrom ?? preview.fromDate) }),
      more: ended || !entry.selected ? [] : warnings(entry.conflicts),
    };
  };
  const klass = (entry: HandoverClassItem): Row => {
    if (entry.adds === undefined) return stays(entry.groupId, entry.groupName, t("preview.kept"));
    const said: string[] = [];
    if (entry.blocked) said.push(t(`preview.class.${entry.blocked}`));
    // Not "unticked": for a date ahead it was never ticked.
    else if (!entry.selected) said.push(t("preview.class.notChosen"));
    else {
      said.push(t(entry.successorAlready ? "preview.class.already" : "preview.class.appoint", { name: to }));
      said.push(t(entry.removes ? "preview.class.remove" : "preview.class.keep", { name: from, date: day(preview.fromDate) }));
    }
    return {
      id: entry.groupId,
      name: entry.groupName,
      checked: entry.blocked ? false : entry.selected,
      locked: entry.blocked !== null,
      what: said.join(" "),
      more: [
        ...(entry.successorAlready && entry.successorLapsed ? [t("preview.class.lapsed", { name: to })] : []),
        ...(entry.drafts > 0 ? [t("preview.class.drafts", { name: from, count: entry.drafts })] : []),
      ],
    };
  };
  const exam = (entry: HandoverExamItem): Row => {
    const ended = entry.status === "ENDED";
    const when = entry.date ? day(entry.date) : `${day(entry.windowFrom)}–${day(entry.windowTo)}`;
    if (entry.status === undefined) return stays(entry.examId, `${entry.name}, ${when}`, t("preview.kept"));
    // What keeps the successor from watching is said as that, not as something to think of.
    const inTheWay = entry.blocked === "SUCCESSOR_BUSY" && entry.conflicts.length > 0 ? [t("preview.inTheWay", { name: to, list: entry.conflicts.map(conflictText).join("; ") })] : null;
    return {
      id: entry.examId,
      name: `${entry.name}, ${when}`,
      checked: ended ? null : entry.selected,
      what: ended
        ? t("preview.exam.ENDED")
        : !entry.selected
          ? t("preview.stays")
          : entry.blocked
            ? t(`preview.exam.${entry.blocked}`, { name: to })
            : t("preview.exam.GOES", { name: to }),
      more: ended || !entry.selected ? [] : (inTheWay ?? warnings(entry.conflicts)),
    };
  };

  const section = (title: string, href: string, link: string, rows: Row[], on: ((ids: string[]) => void) | null, hint: ReactNode = null, hintId: string | null = null) =>
    rows.length === 0 ? null : (
      <div className="space-y-2" role="group" aria-label={title}>
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint}
        <ul className="space-y-2 text-sm">
          {rows.map((row) => (
            <li key={row.id}>
              <label className="flex items-start gap-2">
                {on && row.checked !== null ? (
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0"
                    checked={row.checked}
                    disabled={row.locked}
                    aria-disabled={checking || row.locked}
                    aria-label={t("preview.takeThing", { name: row.name })}
                    // What the box does, or why it cannot be ticked, is the row's own text.
                    aria-describedby={[`${uid}-${row.id}`, row.locked ? null : hintId].filter(Boolean).join(" ")}
                    onChange={(event) => {
                      // Not `disabled` while the choice is checked: a disabled box drops the keyboard's focus to the page.
                      if (checking) return;
                      const chosen = rows.filter((other) => other.checked === true).map((other) => other.id);
                      on(event.target.checked ? [...chosen, row.id] : chosen.filter((id) => id !== row.id));
                    }}
                  />
                ) : null}
                <span className="break-words">
                  <span className="font-medium">{row.name}</span>:{" "}
                  <span id={`${uid}-${row.id}`}>
                    {row.what}
                    {row.more.map((line) => (
                      <span key={line} className="block text-muted-foreground">
                        {line}
                      </span>
                    ))}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <p className="text-sm">
          <Link href={href} className="underline underline-offset-2">
            {link}
          </Link>
        </p>
      </div>
    );

  return (
    <>
      {section(t("preview.dutiesTitle"), "/admin/staffing", t("preview.goDuties"), preview.duties.map(duty), onDuties)}
      {section(t("preview.shiftsTitle"), "/admin/supervision", t("preview.goShifts"), preview.shifts.map(shift), onShifts)}
      {section(
        t("preview.classesTitle"),
        "/admin/class-teachers",
        t("preview.goClasses"),
        preview.classes.map(klass),
        onClasses,
        // A klasslärare is not dated: said wherever the date is ahead, ticked or not.
        preview.fromDate > preview.today ? (
          <p id={rightsId} className="max-w-prose text-sm text-muted-foreground">
            {t("preview.class.rights")}
          </p>
        ) : null,
        preview.fromDate > preview.today ? rightsId : null,
      )}
      {section(t("preview.examsTitle"), "/admin/activities/exams", t("preview.goExams"), preview.exams.map(exam), onExams)}
    </>
  );
}
