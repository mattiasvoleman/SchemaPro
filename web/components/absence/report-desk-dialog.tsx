"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { useProfile } from "@/components/profile-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SearchField } from "@/components/ui/search-field";
import { Textarea } from "@/components/ui/textarea";
import {
  draftOf,
  isUnanswered,
  lostReport,
  newDraft,
  reportBody,
  stillToReport,
  timesFor,
  timesProblem,
  type DeskFamily,
  type DeskPupil,
  type Draft,
  type Part,
  type ReportBody,
  type Sibling,
} from "@/lib/absence-desk";
import { absenceSpan } from "@/lib/absence-span";
import { api, ApiError } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { GUARDIAN_KEYS } from "@/lib/guardian-keys";
import { MIN_SEARCH, type SearchedPerson, type SearchView } from "@/lib/school-search";
import type { AbsenceReport, AbsenceReportType } from "@/lib/types";

const TYPES: AbsenceReportType[] = ["SICK", "APPOINTMENT", "OTHER"];
const PARTS: Part[] = ["DAY", "LATE", "LEAVES", "BETWEEN"];
/** The reports the box names of the chosen pupil before it counts the rest. */
const ALREADY_NAMED = 5;

interface Written {
  registeredAbsent?: number;
  dates?: string[];
  alreadyReported?: string[];
}

const nowClock = () => new Date().toTimeString().slice(0, 5);

/** The pupil's siblings at the school, asked once a report is saved. Without an answer the box suggests nobody. */
const familyOf = (studentId: string) => ({
  queryKey: ["desk-family", studentId],
  queryFn: () => api.get<DeskFamily>(`/api/v1/guardian-links/siblings?studentId=${studentId}`),
  staleTime: 60_000,
});

/** What is wrong with the report that was changed, said by the API where somebody else was first. */
const GONE = "ABSENCE_REPORT_NOT_FOUND";

/**
 * *Anmäl frånvaro* for the school: search the pupil, save. The box stays open for the next call. With `changing` it changes
 * that report: the new one is written first and the old one removed after, so that a pupil is never left without either.
 */
export function ReportDeskDialog({
  open,
  onOpenChange,
  today,
  changing,
  preset = null,
  onReplaced,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The school's own date today. */
  today: string;
  changing: AbsenceReport | null;
  /** The pupil the box opens on, from their own page. The same object for as long as the box is open. */
  preset?: DeskPupil | null;
  /** The report that was changed is gone from the list, and with it the button that opened the box. */
  onReplaced?: () => void;
  /** Where focus goes once the box has closed, as a dialog's own. */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const t = useTranslations("absenceDesk");
  const tGuardian = useTranslations("guardian");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { profile } = useProfile();
  const queryClient = useQueryClient();
  const searchRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  // Who had the focus when the box was asked for. Read before the search field takes it (autoFocus), which the dialog's own
  // bookkeeping does not see past: on close the focus would fall to the page's start.
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  }, [open]);

  const [text, setText] = useState("");
  const [hits, setHits] = useState<SearchedPerson[] | null>(null);
  // Sök answers at most twenty of everything it holds, adults among them: a pupil may be among those left out.
  const [more, setMore] = useState(false);
  const [searching, setSearching] = useState(false);
  const [chosen, setChosen] = useState<DeskPupil | null>(null);
  const [draft, setDraft] = useState<Draft>(() => newDraft(today, nowClock()));
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  // What the last save said, which stays in the box beside the next call.
  const [said, setSaid] = useState<string[]>([]);
  // Who shares a guardian with a pupil just reported, and the draft to report them by.
  const [also, setAlso] = useState<{ siblings: Sibling[]; draft: Draft } | null>(null);
  const reported = useRef(new Set<string>());
  // Rises with each new call, so that a late answer about the last one is not shown in this.
  const turn = useRef(0);
  // Which opening this is, and whether the box is open: an answer that comes after it was closed is said in a toast and touches nothing in it.
  const opening = useRef(0);
  const isOpen = useRef(open);
  useEffect(() => {
    isOpen.current = open;
  }, [open]);

  // What is reported already about the chosen pupil those days, so that a second caller is not written twice unawares. A read that fails says nothing.
  const oneDay = draft.until > draft.date ? null : draft.date;
  const earlier = useQuery({
    queryKey: [...GUARDIAN_KEYS.absenceReports, "desk", chosen?.id ?? null, oneDay],
    queryFn: () => api.get<AbsenceReport[]>(`/api/v1/absence-reports?${oneDay ? `date=${oneDay}&` : ""}studentId=${chosen!.id}`),
    enabled: open && chosen !== null,
    retry: false,
  });

  // Each opening starts over: a new call, or the report that is changed.
  useEffect(() => {
    if (!open) return;
    opening.current += 1;
    setText("");
    setHits(null);
    setSaid([]);
    setAsking(false);
    setAlso(null);
    reported.current = new Set();
    turn.current += 1;
    if (changing) {
      setChosen({
        id: changing.studentId,
        name: changing.pupil ? `${changing.pupil.firstName} ${changing.pupil.lastName}` : "—",
        className: changing.pupil?.className ?? null,
        protectedIdentity: changing.pupil?.protectedIdentity === true,
        ofAge: false,
      });
      setDraft(draftOf(changing, nowClock()));
    } else {
      setChosen(preset);
      setDraft(newDraft(today, nowClock()));
    }
  }, [open, changing, today, preset]);

  // A chosen pupil leaves one thing to do: Enter saves.
  useEffect(() => {
    if (chosen && !changing) saveRef.current?.focus();
  }, [chosen, changing]);

  const choose = (person: SearchedPerson) => {
    turn.current += 1;
    setChosen({
      id: person.id,
      name: `${person.firstName} ${person.lastName}`,
      className: person.className,
      protectedIdentity: person.protectedIdentity === true,
      ofAge: person.ofAge === true,
    });
    setHits(null);
  };

  const takeSibling = (sibling: Sibling) => {
    // The pupil of a report on its way is not changed under it. The call is the same, so an answer still on its way counts.
    if (!also || saving) return;
    // The gateway never names a pupil with a protected identity, or one of age, among them.
    setChosen({ id: sibling.id, name: `${sibling.firstName} ${sibling.lastName}`, className: sibling.className, protectedIdentity: false, ofAge: false });
    setDraft(also.draft);
    setHits(null);
  };

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    const asked = text.trim();
    // The pupil of a report on its way is not changed under it.
    if (asked.length < MIN_SEARCH || searching || saving) return;
    turn.current += 1;
    setAlso(null);
    setSearching(true);
    try {
      const view = await api.post<SearchView>("/api/v1/search", { text: asked, only: "PUPILS" });
      const pupils = view.people.filter((person) => person.role === "STUDENT" && person.isActive);
      if (pupils.length === 1 && !view.more) choose(pupils[0]!);
      else {
        setHits(pupils);
        setMore(view.more);
        setChosen(null);
      }
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    } finally {
      setSearching(false);
    }
  };

  /** Writes the report, or says what became of one that got no answer. Null: nothing is known to be written. */
  const write = async (body: ReportBody): Promise<Written | null> => {
    try {
      return await api.post<Written>("/api/v1/absence-reports", body);
    } catch (error) {
      if (!isUnanswered(error)) {
        toast.error(apiErrorText(error, tCommon));
        return null;
      }
      const listed = await api
        .get<AbsenceReport[]>(`/api/v1/absence-reports?date=${body.date}&studentId=${body.studentId}`)
        .catch(() => null);
      // The report that is being changed is not the new one, however alike: taking it for arrived would remove the only one.
      const became = lostReport(error, body, profile.id, listed?.filter((report) => report.id !== changing?.id) ?? null);
      if (became === "arrived") return {};
      toast.error(t(became === "notListed" ? "lostNotListed" : "lostUnknown"));
      return null;
    }
  };

  const save = async () => {
    if (!chosen) return;
    const mine = opening.current;
    const closed = () => !isOpen.current || opening.current !== mine;
    setAsking(false);
    setSaving(true);
    try {
      const written = await write(reportBody(chosen.id, draft));
      if (!written) return;
      const lines = [t("saved", { name: chosen.protectedIdentity ? t("protectedName", { name: chosen.name }) : chosen.name })];
      if (written.dates) lines.push(tGuardian("reportedDays", { count: written.dates.length }));
      if (written.alreadyReported?.length) lines.push(tGuardian("alreadyReported", { count: written.alreadyReported.length }));
      if (written.registeredAbsent) lines.push(t("registeredAbsent", { count: written.registeredAbsent }));
      if (changing) {
        let remains = false;
        try {
          await api.delete(`/api/v1/absence-reports/${changing.id}`);
        } catch (error) {
          // Gone already is gone: somebody else was first, and may have written one of their own.
          if (error instanceof ApiError && error.code === GONE) lines.push(t("oldGone"));
          else {
            remains = true;
            lines.push(t("oldRemains"));
          }
        }
        if (remains) toast.error(lines.join(" "));
        else {
          toast.success(lines.join(" "));
          onReplaced?.();
        }
        if (!closed()) onOpenChange(false);
        return;
      }
      if (closed()) {
        toast.success(lines.join(" "));
        return;
      }
      setSaid(lines);
      suggest(chosen.id);
      setChosen(null);
      setText("");
      setDraft(newDraft(today, nowClock()));
      searchRef.current?.querySelector("input")?.focus();
    } finally {
      setSaving(false);
      void queryClient.invalidateQueries({ queryKey: GUARDIAN_KEYS.absenceReports });
      void queryClient.invalidateQueries({ queryKey: ["dashboard", "today"] });
      // Elevens dag says which lessons a report covers.
      void queryClient.invalidateQueries({ queryKey: ["pupilDay"] });
    }
  };

  /** After a save: the pupil's siblings join those still offered, with the same day, times and type. The note is the one pupil's. */
  const suggest = (studentId: string) => {
    reported.current.add(studentId);
    const offered = also?.siblings ?? [];
    const next = { ...draft, note: "" };
    const show = (found: readonly Sibling[]) => setAlso({ siblings: stillToReport(offered, found, reported.current), draft: next });
    show([]);
    const mine = (turn.current += 1);
    void queryClient.fetchQuery(familyOf(studentId)).then(
      (answer) => {
        if (turn.current === mine) show(answer.siblings);
      },
      () => undefined,
    );
  };

  // Asked before it is sent: a day that has passed cannot be taken back, and nobody else is told that theirs is changed.
  const warnings = [
    draft.date < today ? t("pastDay") : null,
    changing?.reporter?.kind === "GUARDIAN" ? t("guardianNotTold") : null,
    changing?.reporter?.kind === "PUPIL" ? t("pupilNotTold") : null,
  ].filter((line): line is string => line !== null);

  const wrongTimes = timesProblem(draft);
  const blocked = !chosen || saving || searching || wrongTimes !== null;
  const set = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const several = draft.until > draft.date;
  const siblings = also?.siblings ?? [];
  // The one taken is on the form; the others stay a press away.
  const others = siblings.filter((sibling) => sibling.id !== chosen?.id);
  const nameOf = (sibling: Sibling) => `${sibling.firstName} ${sibling.lastName}`;
  const lineOf = (sibling: Sibling) =>
    t("sibling", { name: nameOf(sibling), className: sibling.className ?? t("noClass"), guardians: sibling.guardians.join(", ") });

  const last = several ? draft.until : draft.date;
  const already = (earlier.data ?? [])
    .filter((report) => report.id !== changing?.id && report.date.slice(0, 10) >= draft.date && report.date.slice(0, 10) <= last)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime ?? "").localeCompare(b.startTime ?? ""));
  const dayText = (date: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(
      new Date(`${date.slice(0, 10)}T12:00:00Z`),
    );
  const whatOf = (report: AbsenceReport) =>
    [
      several ? dayText(report.date) : null,
      absenceSpan(report, { fullDay: () => t("alreadyWholeDay"), until: (time) => t("until", { time }), onwards: (time) => t("from", { time }) }),
      tGuardian(`type${report.type}`).toLocaleLowerCase(locale),
      t(`alreadyBy${report.reporter?.kind ?? "UNKNOWN"}`, { name: report.reporter?.name ?? "" }),
    ]
      .filter((part): part is string => part !== null)
      .join(", ");

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="max-h-[90dvh] max-w-lg overflow-y-auto"
          onCloseAutoFocus={(event) => {
            onCloseAutoFocus?.(event);
            if (event.defaultPrevented || !opener.current?.isConnected) return;
            event.preventDefault();
            opener.current.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{changing ? t("changeTitle") : t("report")}</DialogTitle>
            <DialogDescription>{changing ? t("changeBody") : t("reportBody")}</DialogDescription>
          </DialogHeader>

          <div role="status" className="space-y-1 text-sm">
            {said.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {siblings.length > 0 ? <p>{t("sameGuardian", { names: siblings.map(lineOf).join("; ") })}</p> : null}
          </div>
          {others.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {others.map((sibling) => (
                <Button
                  key={sibling.id}
                  type="button"
                  variant="outline"
                  size="sm"
                  // A long name breaks the line in a narrow box instead of being cut at its edge.
                  className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-left aria-disabled:opacity-50"
                  aria-disabled={saving || undefined}
                  onClick={() => takeSibling(sibling)}
                >
                  {t("reportAlso", { name: nameOf(sibling) })}
                </Button>
              ))}
            </div>
          ) : null}

          {changing ? null : (
            <form role="search" onSubmit={search} className="flex items-end gap-2">
              <div ref={searchRef} className="min-w-0 flex-1">
                <SearchField id="desk-pupil" label={t("pupil")} value={text} onValueChange={setText} readOnly={saving} autoFocus maxLength={100} autoComplete="off" />
              </div>
              <Button type="submit" variant="outline" aria-disabled={searching || saving || text.trim().length < MIN_SEARCH || undefined} className="aria-disabled:opacity-50">
                {t("find")}
              </Button>
            </form>
          )}

          {/* Always there, so that what a search found is said aloud. */}
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {hits === null ? null : more ? t("moreHits") : hits.length === 0 ? t("noPupil") : t("hitCount", { count: hits.length })}
          </p>

          {hits ? (
            hits.length === 0 ? null : (
              <ul aria-label={t("hits")} className="divide-y rounded-md border">
                {hits.map((person) => (
                  <li key={person.id}>
                    <button
                      type="button"
                      onClick={() => choose(person)}
                      className="flex min-h-10 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex flex-wrap items-center gap-2 font-medium">
                        {person.firstName} {person.lastName}
                        {person.protectedIdentity ? <Badge variant="warning">{t("protected")}</Badge> : null}
                      </span>
                      <span className="text-muted-foreground">{person.className ?? t("noClass")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}

          {chosen ? (
            <div className="space-y-4">
              <p id="desk-chosen" className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{chosen.name}</span>
                <Badge variant="secondary">{chosen.className ?? t("noClass")}</Badge>
                {chosen.protectedIdentity ? <Badge variant="warning">{t("protected")}</Badge> : null}
                {chosen.ofAge ? <Badge variant="secondary">{t("ofAge")}</Badge> : null}
              </p>
              <div aria-live="polite" className="space-y-1 text-sm">
                {already.slice(0, ALREADY_NAMED).map((report) => (
                  <p key={report.id}>{t("already", { what: whatOf(report) })}</p>
                ))}
                {already.length > ALREADY_NAMED ? <p>{t("alreadyMore", { count: already.length - ALREADY_NAMED })}</p> : null}
              </div>
              <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
                <FormField id="desk-date" label={tGuardian("date")}>
                  <DateField
                    id="desk-date"
                    label={tGuardian("date")}
                    value={draft.date}
                    onChange={(value) => set({ date: value, until: value > draft.until ? value : draft.until === draft.date ? value : draft.until })}
                  />
                </FormField>
                {changing ? null : (
                  <FormField id="desk-until" label={tGuardian("until")}>
                    <DateField id="desk-until" label={tGuardian("until")} min={draft.date} value={draft.until} onChange={(value) => set({ until: value })} />
                  </FormField>
                )}
                <FormField id="desk-type" label={tGuardian("absenceType")}>
                  <NativeSelect value={draft.type} onChange={(e) => set({ type: e.target.value as AbsenceReportType })}>
                    {TYPES.map((value) => (
                      <option key={value} value={value}>
                        {tGuardian(`type${value}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                {several ? null : (
                  <FormField id="desk-part" label={t("part")}>
                    <NativeSelect
                      value={draft.part}
                      onChange={(e) => {
                        const part = e.target.value as Part;
                        set({ part, ...timesFor(part, nowClock()) });
                      }}
                    >
                      {PARTS.map((value) => (
                        <option key={value} value={value}>
                          {t(`part${value}`)}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                )}
                {!several && (draft.part === "LEAVES" || draft.part === "BETWEEN") ? (
                  <FormField id="desk-from" label={tGuardian("from")}>
                    <Input type="time" className="tabular-nums" value={draft.from} onChange={(e) => set({ from: e.target.value })} />
                  </FormField>
                ) : null}
                {!several && (draft.part === "LATE" || draft.part === "BETWEEN") ? (
                  <FormField id="desk-to" label={tGuardian("to")}>
                    <Input type="time" className="tabular-nums" value={draft.to} onChange={(e) => set({ to: e.target.value })} />
                  </FormField>
                ) : null}
              </div>
              {wrongTimes ? (
                <p id="desk-times" className="text-sm text-destructive">
                  {t(wrongTimes)}
                </p>
              ) : null}
              {several ? <p className="text-sm text-muted-foreground">{tGuardian("severalDays")}</p> : null}
              <FormField id="desk-note" label={tGuardian("note")} optional hint={t("noteSeen")}>
                <Textarea rows={2} maxLength={500} value={draft.note} onChange={(e) => set({ note: e.target.value })} />
              </FormField>
            </div>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {tCommon("close")}
            </Button>
            {/* aria-disabled, not disabled: the button is pressed with the focus on it, and stays where it is while the report is sent and if that fails. */}
            <Button
              ref={saveRef}
              aria-disabled={blocked || undefined}
              aria-describedby={chosen ? (wrongTimes ? "desk-chosen desk-times" : "desk-chosen") : undefined}
              className="aria-disabled:opacity-50"
              onClick={() => {
                if (blocked) return;
                if (warnings.length > 0) setAsking(true);
                else void save();
              }}
            >
              {saving ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
              {tCommon("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("sureTitle")}
        description={warnings.join(" ")}
        confirmLabel={tCommon("save")}
        onConfirm={() => void save()}
      />
    </>
  );
}
