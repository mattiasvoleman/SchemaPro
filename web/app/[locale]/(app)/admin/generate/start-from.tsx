"use client";

import { useEffect, useId, useRef } from "react";
import { useLocale, useTranslations } from "next-intl";
import { GitBranch } from "lucide-react";
import { useScheduleVersions } from "@/lib/queries";
import { NativeSelect } from "@/components/ui/native-select";
import { SectionCard } from "@/components/ui/section-card";
import { cn } from "@/lib/utils";
import type { StartDropReason, StartedFrom, StartFrom, StartSource } from "@/lib/start-from";

/*
 * UTGÅ FRÅN ETT SCHEMA (omgång 15, M9): where a run starts, and what it did with it.
 *
 * Two pieces behind one lazy import (generate/page.tsx): the card with the choice, and the sentence under a finished run. Neither is
 * drawn until it is needed, so a route near its bundle budget carries a state and a request field and not these.
 *
 * The choice is a school's, and it says what each answer means before it is made: from nothing lays the whole week and uses the
 * schedule that exists only as a hint; from a schedule holds each lesson where it was, lets go of what clashes with the week as it is
 * now and lays the rest. It is no lock, and the card says so, since a school that reads "hålls" as "låst" will not look for the lesson
 * that moved.
 */

/** Said in the order they are worth reading in. */
const DROP_ORDER: readonly StartDropReason[] = [
  "NO_SUCCESSOR",
  "NO_POST",
  "NOT_IN_WEEK",
  "OTHER_WEEKS",
  "AMBIGUOUS",
  "NOT_STARTABLE",
  "MORE_THAN_ASKED",
  "OTHER_LENGTH",
  "TEACHER_CHANGED",
  "BLOCK_OPEN",
];

export interface StartFromCardProps {
  /** The year the run is for: its last year's schedule is on offer only when it was created from one. */
  year: { id: string; predecessorId: string | null };
  value: StartFrom | null;
  onChange: (value: StartFrom | null) => void;
  /** A run is going, or the reader cannot run: the choice is shown and not changed. */
  disabled: boolean;
}

export function StartFromCard({ year, value, onChange, disabled }: StartFromCardProps) {
  const t = useTranslations("generate");
  const locale = useLocale();
  const name = useId();
  const versionsQuery = useScheduleVersions(year.id);
  // Newest first, as the gateway lists them.
  const versions = versionsQuery.data ?? [];
  const source: StartSource | "NONE" = value?.source ?? "NONE";

  // The rollover's offer of last year's schedule links here with ?year=<the new year>&start=PREVIOUS_YEAR: taken once per page load, for the
  // year the link names (the card may be drawn for another first, while the years are read, or for good when the page cannot plan the year
  // the link names) and only when that year was rolled from another, so that choosing another year later does not choose it again.
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("start") !== "PREVIOUS_YEAR") {
      linked.current = true;
      return;
    }
    const named = params.get("year");
    if (named !== null && named !== year.id) return;
    linked.current = true;
    if (year.predecessorId !== null) onChange({ source: "PREVIOUS_YEAR" });
    // When the year on the card changes, not when the page rerenders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year.id, year.predecessorId]);

  const choose = (next: StartSource | "NONE") => {
    if (next === "NONE") onChange(null);
    else if (next === "VERSION") onChange({ source: next, versionId: value?.versionId ?? versions[0]?.id });
    else onChange({ source: next });
  };
  const date = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { dateStyle: "medium", timeStyle: "short" });

  // A saved version is chosen from the list, and the select shows the one the choice holds. A choice made before the list arrived holds none,
  // and one that has gone from the list (deleted elsewhere) holds a version the select no longer has: the select then shows its first, so the
  // choice takes it, and the run is not sent with another than the one on the screen.
  useEffect(() => {
    if (value?.source !== "VERSION" || versions.length === 0) return;
    if (!versions.some((version) => version.id === value.versionId)) onChange({ source: "VERSION", versionId: versions[0]!.id });
  }, [value, versions, onChange]);

  const options: {
    key: StartSource | "NONE";
    label: string;
    body: string;
    unavailable?: string;
    extra?: React.ReactNode;
  }[] = [
    { key: "NONE", label: t("startNone"), body: t("startNoneBody") },
    { key: "CURRENT", label: t("startCurrent"), body: t("startCurrentBody") },
    { key: "HOLD_REST", label: t("startHold"), body: t("startHoldBody") },
    {
      key: "PREVIOUS_YEAR",
      label: t("startPrevious"),
      body: t("startPreviousBody"),
      unavailable: year.predecessorId === null ? t("startPreviousNone") : undefined,
    },
    {
      key: "VERSION",
      label: t("startVersion"),
      body: t("startVersionBody"),
      // The versions are read before the choice is offered: a year with none has nothing to pick.
      unavailable: versionsQuery.isSuccess && versions.length === 0 ? t("startVersionNone") : undefined,
      extra:
        source === "VERSION" && versions.length > 0 ? (
          <label className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{t("startVersionPick")}</span>
            <NativeSelect
              className="w-auto max-w-full"
              value={value?.versionId ?? ""}
              disabled={disabled}
              onChange={(event) => onChange({ source: "VERSION", versionId: event.target.value })}
            >
              {versions.map((version) => (
                <option key={version.id} value={version.id}>
                  {t("startVersionOption", {
                    name: version.name,
                    date: date.format(new Date(version.createdAt)),
                    count: version.lessonCount,
                  })}
                </option>
              ))}
            </NativeSelect>
          </label>
        ) : null,
    },
  ];

  return (
    <SectionCard id="start-from" title={t("startTitle")} icon={GitBranch} description={t("startHint")}>
      <fieldset className="min-w-0 space-y-2" disabled={disabled}>
        <legend className="sr-only">{t("startTitle")}</legend>
        {options.map((option) => {
          const off = option.unavailable !== undefined;
          return (
            <div
              key={option.key}
              className={cn("rounded-md border text-sm", source === option.key && "border-primary bg-primary/5", (off || disabled) && "opacity-70")}
            >
              {/* The padding is the label's, so the whole card is still what a press chooses; a row with a chooser leaves the bottom padding to the chooser's own (g477 L-5). */}
              <label className={cn("flex cursor-pointer items-start gap-3 px-3 pt-2", !option.extra && "pb-2", (off || disabled) && "cursor-not-allowed")}>
                <input
                  type="radio"
                  name={name}
                  value={option.key}
                  checked={source === option.key}
                  disabled={off || disabled}
                  onChange={() => choose(option.key)}
                  className="mt-1 accent-primary"
                />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{option.label}</span>
                  <span className="block text-muted-foreground">{option.body}</span>
                  {off ? <span className="mt-1 block text-foreground">{option.unavailable}</span> : null}
                </span>
              </label>
              {/* Outside the radio's label: a version chooser inside it would be part of the radio's name, and a label inside a label (g477 L-5). */}
              {/* Under the text, not the radio: the radio's 13 px and the label's gap of 12 px (measured in the browser) are 25 px past the padding. */}
              {option.extra ? <div className="pr-3 pb-2 pl-[37px]">{option.extra}</div> : null}
            </div>
          );
        })}
      </fieldset>
    </SectionCard>
  );
}

/**
 * What a finished run did with the schedule it was asked to start from, in the one sentence a school needs: how many lessons stayed
 * where they were, how many moved and how many were laid new, and what could not be used of the schedule and why. An engine that was
 * too old says that the week was laid from nothing, since the school asked for a start it did not get.
 */
export function StartedFromNote({ startedFrom }: { startedFrom: StartedFrom }) {
  const t = useTranslations("generate");
  const what =
    startedFrom.source === "VERSION" && startedFrom.versionName !== null
      ? t("startNoteSourceNamed", { name: startedFrom.versionName })
      : t(`startNoteSource.${startedFrom.source}`);
  // What could not be used of the schedule: said only when the engine was given it, and counted from the reasons themselves, which add up
  // to every lesson that was left out (an older engine was given none, and a sentence about lessons it never saw would be about nothing).
  const reasons =
    startedFrom.engine === "OLDER"
      ? []
      : DROP_ORDER.flatMap((reason) => {
          const count = startedFrom.dropped[reason] ?? 0;
          return count > 0 ? [t(`startDrop.${reason}`, { count })] : [];
        });
  const droppedTotal = DROP_ORDER.reduce((sum, reason) => sum + (startedFrom.dropped[reason] ?? 0), 0);
  const total = (startedFrom.held ?? 0) + (startedFrom.moved ?? 0) + (startedFrom.laid ?? 0);
  // Håll resten with nothing to hold is a run from the start, and the line says so: the school that stands with an empty grundschema is told what happened, not refused.
  // Not when the grundschema had lessons and every one was let go (offered): then there was something to hold, and the line says what was held and what was let go.
  if (startedFrom.source === "HOLD_REST" && startedFrom.held === 0 && startedFrom.offered === 0) {
    return (
      <div className="max-w-prose space-y-1 text-sm" data-testid="generate-started-from">
        <p className="font-medium">{t("startNoteHoldNone", { laid: startedFrom.laid ?? 0 })}</p>
      </div>
    );
  }
  // The same for a run that wrote nothing (a TIMEOUT, a refusal of the engine): with nothing to hold the engine was given the whole week, and the line says that and not that "0 lessons were
  // given to the engine as a start", which is what a school with an empty grundschema would otherwise read after the very run this choice was built for.
  if (startedFrom.source === "HOLD_REST" && startedFrom.held === null && startedFrom.offered === 0) {
    return (
      <div className="max-w-prose space-y-1 text-sm" data-testid="generate-started-from">
        <p className="font-medium">{t("startNoteHoldNoneNoTimetable")}</p>
      </div>
    );
  }
  return (
    <div className="max-w-prose space-y-1 text-sm" data-testid="generate-started-from">
      {/* An engine that could not start from the schedule did not: the line says what was asked for, not that the week started from it. */}
      <p className="font-medium">{t(startedFrom.engine === "OLDER" ? "startNoteAsked" : "startNoteTitle", { what })}</p>
      {startedFrom.engine === "OLDER" ? (
        <p className="text-foreground">{t("startNoteOlder")}</p>
      ) : startedFrom.held === null || startedFrom.moved === null || startedFrom.laid === null ? (
        <p className="text-muted-foreground">{t("startNoteNoTimetable", { used: startedFrom.used })}</p>
      ) : startedFrom.source === "HOLD_REST" ? (
        // A held lesson is a fixed one: none moved, so the sentence says what was held and what was laid beside it.
        <p>{t("startNoteHoldCounts", { held: startedFrom.held, laid: startedFrom.laid })}</p>
      ) : (
        <p>{t("startNoteCounts", { total, held: startedFrom.held, moved: startedFrom.moved, laid: startedFrom.laid })}</p>
      )}
      {reasons.length > 0 ? (
        <p className="text-muted-foreground">
          {/* A lesson Håll resten did not hold is not one that "could not be used as a start": it was let go, and the engine laid the post's lesson in its place. */}
          {/* A run that wrote nothing (held is null: a TIMEOUT, a refusal of the engine) let nothing go: the lessons it would have let go all stand. */}
          {t(startedFrom.source !== "HOLD_REST" ? "startNoteDropped" : startedFrom.held === null ? "startNoteHoldReleasedUnwritten" : "startNoteHoldReleased", { count: droppedTotal, reasons: reasons.join("; ") })}
        </p>
      ) : null}
    </div>
  );
}
