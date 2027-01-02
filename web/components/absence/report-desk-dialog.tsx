"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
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
  timesHold,
  type DeskFamily,
  type DeskPupil,
  type Draft,
  type Part,
  type ReportBody,
  type Sibling,
} from "@/lib/absence-desk";
import { api } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { GUARDIAN_KEYS } from "@/lib/guardian-keys";
import { MIN_SEARCH, type SearchedPerson, type SearchView } from "@/lib/school-search";
import type { AbsenceReport, AbsenceReportType } from "@/lib/types";

const TYPES: AbsenceReportType[] = ["SICK", "APPOINTMENT", "OTHER"];
const PARTS: Part[] = ["DAY", "LATE", "LEAVES", "BETWEEN"];

interface Written {
  registeredAbsent?: number;
  dates?: string[];
  alreadyReported?: string[];
}

const nowClock = () => new Date().toTimeString().slice(0, 5);

/** Whether the pupil is of age, and their siblings at the school. Without an answer the box says neither. */
const familyOf = (studentId: string) => ({
  queryKey: ["desk-family", studentId],
  queryFn: () => api.get<DeskFamily>(`/api/v1/guardian-links/siblings?studentId=${studentId}`),
  staleTime: 60_000,
});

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
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The school's own date today. */
  today: string;
  changing: AbsenceReport | null;
  /** The pupil the box opens on, from their own page. The same object for as long as the box is open. */
  preset?: DeskPupil | null;
}) {
  const t = useTranslations("absenceDesk");
  const tGuardian = useTranslations("guardian");
  const tCommon = useTranslations("common");
  const { profile } = useProfile();
  const queryClient = useQueryClient();
  const searchRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);

  const [text, setText] = useState("");
  const [hits, setHits] = useState<SearchedPerson[] | null>(null);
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
  const family = useQuery({ ...familyOf(chosen?.id ?? ""), enabled: open && chosen !== null });

  // Each opening starts over: a new call, or the report that is changed.
  useEffect(() => {
    if (!open) return;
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
    setChosen({ id: person.id, name: `${person.firstName} ${person.lastName}`, className: person.className, protectedIdentity: person.protectedIdentity === true });
    setHits(null);
  };

  const takeSibling = (sibling: Sibling) => {
    if (!also) return;
    turn.current += 1;
    // The gateway never names a pupil with a protected identity among them.
    setChosen({ id: sibling.id, name: `${sibling.firstName} ${sibling.lastName}`, className: sibling.className, protectedIdentity: false });
    setDraft(also.draft);
    setHits(null);
  };

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    const asked = text.trim();
    if (asked.length < MIN_SEARCH || searching) return;
    turn.current += 1;
    setAlso(null);
    setSearching(true);
    try {
      const view = await api.post<SearchView>("/api/v1/search", { text: asked });
      const pupils = view.people.filter((person) => person.role === "STUDENT" && person.isActive);
      if (pupils.length === 1 && !view.more) choose(pupils[0]!);
      else {
        setHits(pupils);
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
    setAsking(false);
    setSaving(true);
    try {
      const written = await write(reportBody(chosen.id, draft));
      if (!written) return;
      const lines = [t("saved", { name: chosen.name })];
      if (written.dates) lines.push(tGuardian("reportedDays", { count: written.dates.length }));
      if (written.alreadyReported?.length) lines.push(tGuardian("alreadyReported", { count: written.alreadyReported.length }));
      if (written.registeredAbsent) lines.push(t("registeredAbsent", { count: written.registeredAbsent }));
      if (changing) {
        try {
          await api.delete(`/api/v1/absence-reports/${changing.id}`);
        } catch {
          lines.push(t("oldRemains"));
        }
        toast.success(lines.join(" "));
        onOpenChange(false);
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
    void queryClient.ensureQueryData(familyOf(studentId)).then(
      (answer) => {
        if (turn.current === mine) show(answer.siblings);
      },
      () => undefined,
    );
  };

  // Asked before it is sent: a day that has passed cannot be taken back, and a guardian is not told that theirs is changed.
  const warnings = [
    draft.date < today ? t("pastDay") : null,
    changing?.reporter?.kind === "GUARDIAN" ? t("guardianNotTold") : null,
  ].filter((line): line is string => line !== null);

  const blocked = !chosen || saving || !timesHold(draft);
  const set = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const several = draft.until > draft.date;
  const siblings = chosen === null ? (also?.siblings ?? []) : [];
  const nameOf = (sibling: Sibling) => `${sibling.firstName} ${sibling.lastName}`;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{changing ? t("changeTitle") : t("report")}</DialogTitle>
            <DialogDescription>{changing ? t("changeBody") : t("reportBody")}</DialogDescription>
          </DialogHeader>

          <div role="status" className="space-y-1 text-sm">
            {said.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {siblings.length > 0 ? (
              <p>{t("sameGuardian", { names: siblings.map((sibling) => `${nameOf(sibling)}, ${sibling.className ?? t("noClass")}`).join("; ") })}</p>
            ) : null}
          </div>
          {siblings.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {siblings.map((sibling) => (
                <Button key={sibling.id} type="button" variant="outline" size="sm" onClick={() => takeSibling(sibling)}>
                  {t("reportAlso", { name: nameOf(sibling) })}
                </Button>
              ))}
            </div>
          ) : null}

          {changing ? null : (
            <form role="search" onSubmit={search} className="flex items-end gap-2">
              <div ref={searchRef} className="min-w-0 flex-1">
                <SearchField id="desk-pupil" label={t("pupil")} value={text} onValueChange={setText} autoFocus maxLength={100} autoComplete="off" />
              </div>
              <Button type="submit" variant="outline" aria-disabled={searching || text.trim().length < MIN_SEARCH || undefined} className="aria-disabled:opacity-50">
                {t("find")}
              </Button>
            </form>
          )}

          {hits ? (
            hits.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noPupil")}</p>
            ) : (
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
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{chosen.name}</span>
                <Badge variant="secondary">{chosen.className ?? t("noClass")}</Badge>
                {chosen.protectedIdentity ? <Badge variant="warning">{t("protected")}</Badge> : null}
                {family.data?.ofAge ? <Badge variant="secondary">{t("ofAge")}</Badge> : null}
              </p>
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
                    <NativeSelect value={draft.part} onChange={(e) => set({ part: e.target.value as Part })}>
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
              {several ? <p className="text-sm text-muted-foreground">{tGuardian("severalDays")}</p> : null}
              <FormField id="desk-note" label={tGuardian("note")} optional>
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
