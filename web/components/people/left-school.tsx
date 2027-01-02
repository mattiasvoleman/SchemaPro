"use client";

// De som går ut: ending the pupils who left school at a läsår's end.
//
// An activation leaves its graduates active, in no class, with their accounts. Somebody with Personal ends them here,
// with the last school day: right after the activation (the dialog on Läsår) or later from Personer. Which pupils those
// are is the gateway's (GET /users/students/left-school, recorded in the läslogg as a read of them); the names come
// from the register the page already holds. The day is dry-run over every batch first, so that a pupil it cannot be
// set for is named before anything is ended.
//
// A läsår whose last day has not come (the next one activated early) has nobody to end yet: its pupils still go to
// school. The step after the activation says the day and nothing else, and Personer shows no button for it.

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { useProfile } from "@/components/profile-context";
import { api } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { profileWrites } from "@/lib/admin-areas";
import type { BulkRefusal, BulkResult } from "@/lib/bulk-api";
import { usePeople } from "@/lib/queries";
import { formatDay } from "@/lib/staffing-day";

/** As src/common/bulk.ts holds one call (BULK_MAX). */
const BATCH = 500;
const UPDATE = "/api/v1/users/students/bulk-update";
const LIST = "/api/v1/users/students/left-school";

export interface LeftSchoolYear {
  academicYearId: string;
  name: string;
  /** The läsår's last day, YYYY-MM-DD. */
  endDate: string;
  studentIds: string[];
  /** Those the elevregister knows. */
  registerIds: string[];
}

interface LeftSchoolCount {
  academicYearId: string;
  name: string;
  endDate: string;
  count: number;
}

const batches = (ids: string[]): string[][] =>
  Array.from({ length: Math.ceil(ids.length / BATCH) }, (_, index) => ids.slice(index * BATCH, (index + 1) * BATCH));

interface Check {
  refused: BulkRefusal[];
  plannedChanges: number;
}

const endBody = (ids: string[], leftOn: string, dryRun: boolean) => ({ ids, changes: { isActive: false, leftOn }, dryRun });

/** The dry run of the whole selection: every batch asked before any pupil is ended. */
async function checkDay(ids: string[], leftOn: string): Promise<Check> {
  const check: Check = { refused: [], plannedChanges: 0 };
  for (const batch of batches(ids)) {
    const result = await api.post<BulkResult<{ plannedChanges?: number }>>(UPDATE, endBody(batch, leftOn, true));
    check.refused.push(...result.refused);
    check.plannedChanges += result.consequences?.plannedChanges ?? 0;
  }
  return check;
}

const todayInSweden = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });

/** One läsår's pupils, the day and the button. */
export function EndLeftPupils({
  year,
  nameOf,
  onEnded,
}: {
  year: LeftSchoolYear;
  nameOf: (id: string) => string;
  /** Every chosen pupil was ended. */
  onEnded: () => void;
}) {
  const t = useTranslations("leftSchool");
  const tBulk = useTranslations("bulk");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const queryClient = useQueryClient();
  const today = todayInSweden();
  const [day, setDay] = useState(year.endDate);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  /** How far the last press came, where it stopped short. */
  const [stopped, setStopped] = useState<string | null>(null);

  const check = useQuery({
    queryKey: ["leftSchoolCheck", year.academicYearId, day, year.studentIds],
    enabled: day !== "",
    retry: false,
    gcTime: 0,
    queryFn: () => checkDay(year.studentIds, day),
  });
  const refused = useMemo(() => new Map((check.data?.refused ?? []).map((row) => [row.id, row])), [check.data]);
  const sorted = useMemo(
    () => [...year.studentIds].sort((a, b) => nameOf(a).localeCompare(nameOf(b), "sv")),
    [year.studentIds, nameOf],
  );
  const chosen = sorted.filter((id) => !refused.has(id) && !unticked.has(id));

  const reason = (row: BulkRefusal) => {
    const date = (value: unknown) => formatDay(String(value ?? ""), locale);
    if (row.code === "USER_LEFT_ON_BEFORE_START") return t("addedAfter", { date: date(row.params?.added) });
    if (row.code === "USER_LEFT_ON_BEFORE_RETURN") return t("returnedAfter", { date: date(row.params?.returned) });
    return row.message;
  };

  const toggle = (id: string) =>
    setUnticked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const end = async () => {
    setSaving(true);
    setStopped(null);
    const total = chosen.length;
    let ended = 0;
    let why: string | null = null;
    try {
      for (const batch of batches(chosen)) {
        const result = await api.post<BulkResult>(UPDATE, endBody(batch, day, false));
        if (!result.applied) {
          const first = result.refused[0];
          why = first ? `${nameOf(first.id)}: ${reason(first)}` : "";
          break;
        }
        ended += result.done.length;
      }
    } catch (error) {
      why = apiErrorText(error, tCommon);
    }
    // What was written is read again, ended pupils and all.
    for (const key of ["leftSchool", "leftSchoolCounts", "leftSchoolCheck", "people", "groupMembers", "lessonRoster", "pupilChanges"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
    setSaving(false);
    if (why === null) {
      toast.success(t("ended", { count: ended }));
      onEnded();
    } else {
      setStopped(t("stopped", { done: ended, count: total, reason: why }));
    }
  };

  const listId = `left-school-${year.academicYearId}`;
  return (
    <div className="space-y-3 text-sm">
      <FormField id={`${listId}-day`} label={t("lastDay")} hint={t("lastDayHint", { name: year.name })}>
        <DateField id={`${listId}-day`} label={t("lastDay")} max={today} value={day} onChange={setDay} disabled={saving} />
      </FormField>

      <p role="status" className="text-muted-foreground">
        {day === ""
          ? t("dayMissing")
          : check.isFetching
            ? t("checking")
            : check.data
              ? refused.size > 0
                ? t("cannot", { count: refused.size })
                : t("chosen", { chosen: chosen.length, count: sorted.length })
              : null}
      </p>
      {check.isError ? <Notice tone="destructive">{apiErrorText(check.error, tCommon)}</Notice> : null}

      <fieldset disabled={saving}>
        <legend className="sr-only">{t("pupils", { name: year.name })}</legend>
        <ul className="max-h-64 space-y-1 overflow-y-auto">
          {sorted.map((id) => {
            const why = refused.get(id);
            const noteId = `${listId}-${id}-why`;
            return (
              <li key={id}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={!why && !unticked.has(id)}
                    disabled={why !== undefined}
                    aria-describedby={why ? noteId : undefined}
                    onChange={() => toggle(id)}
                  />
                  <span>{nameOf(id)}</span>
                </label>
                {why ? (
                  <p id={noteId} className="pl-6 text-muted-foreground">
                    {reason(why)}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </fieldset>

      <p className="text-muted-foreground">{t("guardians")}</p>
      {year.registerIds.length > 0 ? <p className="text-muted-foreground">{t("register")}</p> : null}
      {check.data && check.data.plannedChanges > 0 ? (
        <Notice tone="warning" role={null}>
          {tBulk("plannedRemoved", { count: check.data.plannedChanges })}
        </Notice>
      ) : null}
      {stopped ? <Notice tone="destructive">{stopped}</Notice> : null}

      <Button
        onClick={() => void end()}
        disabled={saving || day === "" || check.isFetching || !check.data || chosen.length === 0}
        data-writes="PERSONAL"
      >
        {saving ? tCommon("saving") : t("end", { count: chosen.length })}
      </Button>
    </div>
  );
}

const useNames = () => {
  const { data: people } = usePeople();
  return useMemo(() => {
    const byId = new Map((people ?? []).map((person) => [person.id, `${person.firstName} ${person.lastName}`]));
    return (id: string) => byId.get(id) ?? "…";
  }, [people]);
};

const useLeftSchool = () =>
  useQuery({ queryKey: ["leftSchool"], retry: false, queryFn: () => api.get<{ years: LeftSchoolYear[] }>(LIST) });

function YearSections({
  data,
  onEnded,
}: {
  data: LeftSchoolYear[];
  onEnded: (yearId: string) => void;
}) {
  const t = useTranslations("leftSchool");
  const locale = useLocale();
  const nameOf = useNames();
  const today = todayInSweden();
  return (
    <>
      {data.map((year) => (
        <section key={year.academicYearId} aria-label={t("heading", { name: year.name })} className="space-y-2">
          {data.length > 1 ? <h3 className="text-sm font-semibold">{t("heading", { name: year.name })}</h3> : null}
          {year.endDate > today ? (
            <p className="text-sm">{t("notYet", { name: year.name, date: formatDay(year.endDate, locale) })}</p>
          ) : (
            <EndLeftPupils year={year} nameOf={nameOf} onEnded={() => onEnded(year.academicYearId)} />
          )}
        </section>
      ))}
    </>
  );
}

/**
 * The step after an activation: the graduates of this one, for somebody who may end them, and a sentence for anybody
 * else. `onDone` closes the dialog once every pupil chosen is ended.
 */
export function LeftAfterActivation({ studentIds, onDone }: { studentIds: string[]; onDone: () => void }) {
  const t = useTranslations("leftSchool");
  const { profile } = useProfile();
  if (!profileWrites(profile.adminProfile ?? "FULL", "PERSONAL")) {
    return <p className="text-sm">{t("othersEnd", { count: studentIds.length })}</p>;
  }
  return <EndGraduates studentIds={studentIds} onDone={onDone} />;
}

function EndGraduates({ studentIds, onDone }: { studentIds: string[]; onDone: () => void }) {
  const t = useTranslations("leftSchool");
  const tCommon = useTranslations("common");
  const read = useLeftSchool();
  if (read.isLoading) return <Skeleton className="h-32 w-full" />;
  if (read.isError) return <Notice tone="destructive">{apiErrorText(read.error, tCommon)}</Notice>;
  const theirs = new Set(studentIds);
  const years = (read.data?.years ?? [])
    .map((year) => ({
      ...year,
      studentIds: year.studentIds.filter((id) => theirs.has(id)),
      registerIds: year.registerIds.filter((id) => theirs.has(id)),
    }))
    .filter((year) => year.studentIds.length > 0);
  if (years.length === 0) return <p className="text-sm">{t("none")}</p>;
  // The dialog closes with the last of them; another läsår's section stays.
  return <YearSections data={years} onEnded={() => (years.length === 1 ? onDone() : undefined)} />;
}

/** On Personer: a button for each ended läsår with pupils who left and are not ended. Reads counts only until one is pressed. */
export function LeftSchoolSelection() {
  const t = useTranslations("leftSchool");
  const tCommon = useTranslations("common");
  const [open, setOpen] = useState<string | null>(null);
  const counts = useQuery({
    queryKey: ["leftSchoolCounts"],
    retry: false,
    queryFn: () => api.get<{ years: LeftSchoolCount[] }>(`${LIST}/counts`),
  });
  const today = todayInSweden();
  const years = (counts.data?.years ?? []).filter((year) => year.endDate <= today);
  const shown = years.find((year) => year.academicYearId === open);
  if (years.length === 0 && open === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-writes="PERSONAL">
      <span className="text-muted-foreground">{t("notEnded")}</span>
      {years.map((year) => (
        <Button key={year.academicYearId} variant="outline" size="sm" onClick={() => setOpen(year.academicYearId)}>
          {t("select", { name: year.name, count: year.count })}
        </Button>
      ))}
      <Dialog open={open !== null} onOpenChange={(next) => (next ? undefined : setOpen(null))}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("heading", { name: shown?.name ?? "" })}</DialogTitle>
            <DialogDescription>{t("intro")}</DialogDescription>
          </DialogHeader>
          {open !== null ? <SelectedYear yearId={open} onDone={() => setOpen(null)} /> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(null)}>
              {tCommon("close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SelectedYear({ yearId, onDone }: { yearId: string; onDone: () => void }) {
  const t = useTranslations("leftSchool");
  const tCommon = useTranslations("common");
  const read = useLeftSchool();
  if (read.isLoading) return <Skeleton className="h-32 w-full" />;
  if (read.isError) return <Notice tone="destructive">{apiErrorText(read.error, tCommon)}</Notice>;
  const years = (read.data?.years ?? []).filter((year) => year.academicYearId === yearId);
  if (years.length === 0) return <p className="text-sm">{t("none")}</p>;
  return <YearSections data={years} onEnded={onDone} />;
}
