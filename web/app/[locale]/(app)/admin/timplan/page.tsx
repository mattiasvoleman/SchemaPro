"use client";

// Timplan: skolans lokala timplan, the target the timplansposter lay out.
//
// The huvudman decides the fördelning mellan årskurserna (skollagen 9 kap.
// 4 §) on rektor's proposal, in minutes per week; the statute speaks in hours
// per stadium. This page holds the first and shows the second beside the
// national figure: one row per school subject, one column per årskurs, and
// after each stadium's årskurser its sum, coloured by the verdict of the
// national cell the subject feeds. Nothing here writes a timplanspost — that
// is P2's "Skapa timplansposter" — and nothing here is sent to the solver.
//
// TWO CHECKS, ONE ARITHMETIC. While the admin types, the grid and the rail are
// painted from lib/timplan-coverage.ts, the gateway's module mirrored and held
// to the same fixture; the moment the edits are saved (or thrown away) the
// page shows the gateway's own document again — the one the PUT answered
// with, so the verdicts on screen after a save are the server's, not a guess
// that happened to agree. The rail says which of the two it is showing.
//
// EVERY VERDICT IS A WARNING. Nothing blocks Spara or Besluta: the law lets a
// school deviate (anpassad studiegång, prioriterad timplan, a rektor's
// decision in anpassade grundskolan), and a product that refuses the plan of
// the school with the most vulnerable pupils is wrong. Colours and copy say
// "under mål", never "fel".
//
// A DECIDED PLAN IS A RECORD. The grid turns read-only, and the way forward is
// Öppna igen, which copies it into a new draft; the database refuses every
// change to the decided one anyway (migration 20261006120000's triggers). It
// can still be deleted, as an explicit act whose confirmation names it a
// decided plan.
//
// A PLAN'S ÅRSKURS SPAN (gradeFrom..gradeTo) says which årskurser the plan is
// for, and the check counts only those: a 4–9 plan is not held to a lågstadium.
// An årskurs outside it is a grey column like förskoleklassen, whose minutes are
// stored and counted nowhere. The span is prefilled from the school's
// skolenheter, which only a SCHOOL_ADMIN can read; the VERDICT never depends on
// them (a teacher must get exactly the verdict an admin gets), so what they
// give the page is a prefill for the dialogs and one notice, both the
// admin's, drawn here from the browser's own comparison and not computed in the
// gateway.
//
// The six dialogs of this page are fetched on the click that opens them,
// through React.lazy — not next/dynamic, whose loader costs 1.4KB of its own
// on the route (see admin/people). None is reachable during SSR: `dialog`
// starts null.
//
// The delete confirmation is imported STATICALLY, and that is what keeps the
// other four lazy for free. Measured 2026-10-06 (own JS, gzip): with all five
// lazy, no page statically held the Radix Dialog internals the async chunks
// need, and Turbopack re-sliced the (app) layout's chunks — which hold the
// same internals for the user menu — into four instead of three: +0.5KB on
// EVERY app route, guardian 170.1 → 170.6 against its 170 budget, for 183.0KB
// here. All five static: 187.3KB here, the layout untouched. ConfirmDialog
// static (it is Dialog plus two buttons) and the four page dialogs lazy:
// 185.6KB here and the layout untouched again — the cheapest of the three.
// P2 added two more on the same terms (Skapa timplansposter, Timplan per
// årskurs). Measured 2026-10-07: 187.2 → 187.7KB here with both dialogs, the
// three buttons and the Täckning link, the layout's chunks untouched.
//
// P2 ALSO MADE THIS THE PAGE THE LÄSÅR IS TIED TO THE PLAN FROM: "Timplan per
// årskurs" (which plan each årskurs follows, per läsår), "Skapa
// timplansposter" (the plan's minutes as the posts a year's classes miss, on
// the plan shown) and a link to Täckning, where the posts are held against
// the plan per class and pupil.
//
// P4 ADDS "TIMPLANER PER ÅRSKULL" below the plan: per cohort of the active
// year's classes (and its rolled successor's), and for the first cohort of
// the tioårig grundskola (HT 2028), which lydelse each stadium is judged
// against — read-only, the reference data's sources named. Computed in the
// browser from lib/timplan-cohorts.ts, the gateway's module mirrored and held
// to its fixture, in components/timplan/school-cohort-notice.tsx, which this
// page loads with lazy(): imported statically it cost the route 1,5 KB, and
// the review gave it 1,0. The Stadium tab on Täckning shows the same rows
// from the gateway; that file says where the two may differ.

import { lazy, Suspense, useMemo, useState, type ComponentType } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { CalendarRange, Download, FileUp, ListPlus, Plus, Target } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { useAcademicYears, useGroups, useNationalTimplans, usePeople, useSubjects } from "@/lib/queries";
import {
  useLocalTimplan,
  useLocalTimplanActions,
  useLocalTimplanCheck,
  useLocalTimplans,
  useSchoolUnitsForSpan,
  type LocalTimplanDetail,
  type UpdatePlanBody,
} from "@/lib/timplan-queries";
import { checkLocalTimplan, gradeSpanOf, heldStageGrades, planningWeeksInTenths } from "@/lib/timplan-coverage";
import {
  spanGradeOptions,
  spanNotice,
  spanText,
  suggestedSpan,
  versionKeepsNumbering,
} from "@/lib/timplan-span";
import { lydelseIsTioarig } from "@/lib/grade-numbering";
import {
  draftFromEntries,
  entriesFromDraft,
  gridColumns,
  cellKey,
  parseWeeksTenths,
  sameDraft,
  SUGGESTED_WEEKS,
  toCoverageVersion,
  verdictHighlight,
  type DraftCells,
} from "@/lib/timplan-view";
import { downloadCsv } from "@/lib/csv-export";
import { TIMPLAN_CSV_TEMPLATE, timplanToCsv } from "@/lib/timplan-csv";
import { PLAN_STATUS_VARIANT } from "@/lib/status-variants";
import { NextStep } from "@/components/layout/next-step";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { useProfile, useReadOnly } from "@/components/profile-context";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TimplanGrid } from "@/components/timplan/timplan-grid";
import { WarningsRail } from "@/components/timplan/warnings-rail";
import type { SchoolCohortNoticeProps } from "@/components/timplan/school-cohort-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiErrorText } from "@/lib/api-error-text";

const CreateDialog = lazy(() =>
  import("@/components/timplan/create-dialog").then((module) => ({ default: module.CreateDialog })),
);
const DecideDialog = lazy(() =>
  import("@/components/timplan/decide-dialog").then((module) => ({ default: module.DecideDialog })),
);
const CopyDialog = lazy(() =>
  import("@/components/timplan/copy-dialog").then((module) => ({ default: module.CopyDialog })),
);
const GenerateDialog = lazy(() =>
  import("@/components/timplan/generate-dialog").then((module) => ({ default: module.GenerateDialog })),
);
const YearTimplansDialog = lazy(() =>
  import("@/components/timplan/year-timplans-dialog").then((module) => ({
    default: module.YearTimplansDialog,
  })),
);
// A chunk that does not arrive draws no notice rather than the root's error screen.
const SchoolCohortNotice = lazy<ComponentType<SchoolCohortNoticeProps>>(() =>
  import("@/components/timplan/school-cohort-notice").then(
    (module) => ({ default: module.SchoolCohortNotice }),
    () => ({ default: () => null }),
  ),
);
const SpanDialog = lazy(() =>
  import("@/components/timplan/span-dialog").then((module) => ({ default: module.SpanDialog })),
);
const TimplanImportDialog = lazy(() =>
  import("@/components/timplan/timplan-import-dialog").then((module) => ({
    default: module.TimplanImportDialog,
  })),
);

type DialogName =
  | "create"
  | "decide"
  | "reopen"
  | "copy"
  | "delete"
  | "import"
  | "generate"
  | "yearTimplans"
  | "span";

/** What the admin has changed on one plan and not saved. */
interface Draft {
  planId: string;
  cells: DraftCells;
  name: string;
  weeks: string;
  versionId: string;
}

/** 35.6 → "35,6" in Swedish, "35.6" in another language: the field shows the decimal mark its reader types (parseWeeksTenths reads either). */
const weeksText = (weeks: number, locale: string) => (locale === "sv" ? weeks.toFixed(1).replace(".", ",") : weeks.toFixed(1));

function draftOf(plan: LocalTimplanDetail, locale: string): Draft {
  return {
    planId: plan.id,
    cells: draftFromEntries(plan.entries),
    name: plan.name,
    weeks: weeksText(plan.planningWeeks, locale),
    versionId: plan.nationalTimplanVersionId,
  };
}

export default function TimplanPage() {
  const t = useTranslations("timplan");
  const tCommon = useTranslations("common");
  const tNav = useTranslations("nav");
  const locale = useLocale();

  const { data: plans, isLoading: plansLoading, isError: plansFailed } = useLocalTimplans();
  const { data: national, isLoading: nationalLoading, isError: nationalFailed } = useNationalTimplans();
  const { data: subjects, isLoading: subjectsLoading, isError: subjectsFailed } = useSubjects();
  const { data: people } = usePeople();
  const { data: years } = useAcademicYears();
  const { data: groups } = useGroups();
  // The skolenheter are a SCHOOL_ADMIN's to read (no RLS arm for anyone else,
  // and the gateway's route is theirs), so nobody else sends the request. The
  // /admin layout lets only an admin in; this keeps the page from asking for
  // what a role it were ever shown to could not read. They are not in the
  // gateway's check either: the verdict is the plan's and the statute's.
  const admin = useProfile().profile.role === "SCHOOL_ADMIN";
  const { data: units } = useSchoolUnitsForSpan(admin);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const activeId =
    selectedId !== null && plans?.some((entry) => entry.id === selectedId)
      ? selectedId
      : (plans?.[0]?.id ?? null);
  const { data: plan, isLoading: planLoading, isError: planFailed } = useLocalTimplan(activeId);
  const { data: savedCheck } = useLocalTimplanCheck(activeId);
  const actions = useLocalTimplanActions();

  const [edit, setEdit] = useState<Draft | null>(null);
  const [dialog, setDialog] = useState<DialogName | null>(null);
  const [selectedVerdict, setSelectedVerdict] = useState<number | null>(null);

  const shown = plan && plan.id === activeId ? plan : null;
  const base = useMemo(() => (shown ? draftOf(shown, locale) : null), [shown, locale]);
  // The edit survives a refetch of the same plan — a PATCH that lands before
  // the PUT must not wipe the cells still waiting to be sent — and is dropped
  // the moment another plan is shown.
  const current = edit && base && edit.planId === base.planId ? edit : base;
  const decided = shown?.status === "DECIDED";
  // The fields are the plan's reading: read-only once it is decided, and for
  // a reader (Läsbehörighet) always, so a cell's note stays on its hover and
  // a typed figure never looks like an edit waiting to be saved.
  const reader = useReadOnly();
  const fixed = decided || reader;

  const known = useMemo(() => new Set((subjects ?? []).map((subject) => subject.id)), [subjects]);
  const notes = useMemo(
    () =>
      new Map((shown?.entries ?? []).map((entry) => [cellKey(entry.subjectId, entry.gradeLevel), entry.note])),
    [shown],
  );
  const savedWeeksTenths = shown ? planningWeeksInTenths(shown.planningWeeks) : null;
  const typedWeeksTenths = current ? parseWeeksTenths(current.weeks) : null;
  const weeksTenths = typedWeeksTenths ?? savedWeeksTenths ?? Math.round(SUGGESTED_WEEKS * 10);

  const cellsChanged = !!(current && base && !sameDraft(current.cells, base.cells));
  const planChanged = !!(
    current &&
    shown &&
    (current.name.trim() !== shown.name ||
      typedWeeksTenths !== savedWeeksTenths ||
      current.versionId !== shown.nationalTimplanVersionId)
  );
  const dirty = cellsChanged || planChanged;
  const invalidCells = current ? entriesFromDraft(current.cells, notes, known).invalid : [];
  const nameProblem =
    current && current.name.trim() === ""
      ? t("nameRequired")
      : current && current.name.trim().length > 100
        ? t("nameTooLong")
        : null;

  const versions = national?.versions ?? [];
  const version = versions.find((entry) => entry.id === current?.versionId);
  // The lydelse the plan is SAVED against: its span is stated in that one's
  // numbering, whatever the version field shows while it is being changed.
  const savedVersion = versions.find((entry) => entry.id === shown?.nationalTimplanVersionId);
  const spanFrom = shown?.gradeFrom ?? null;
  const spanTo = shown?.gradeTo ?? null;
  const planSpan = useMemo(() => gradeSpanOf({ gradeFrom: spanFrom, gradeTo: spanTo }), [spanFrom, spanTo]);
  const spanEditable = !reader && (!decided || planSpan === null);
  const unitSpan = admin && savedVersion ? suggestedSpan(units, savedVersion) : null;
  // The notice is the ADMIN's, drawn here from the browser's own comparison and
  // not computed by the gateway: SchoolUnits are readable only by SCHOOL_ADMIN
  // under RLS, and the notice is a configuration hint for the person who can
  // fix it, not a finding about the plan. The verdict depends on the plan and
  // the statute only, so a teacher gets exactly the verdict an admin gets.
  const unitsDiffer = admin && savedVersion ? spanNotice(planSpan, units, savedVersion) : null;
  // A lydelse that numbers the årskurser the other way cannot be chosen under a
  // span: the gateway refuses it without a new span, and a span carried over
  // would change which årskurser the plan is for without a word.
  const versionLocked = (entry: { appliesFromCohortTerm: string }) =>
    planSpan !== null &&
    savedVersion !== undefined &&
    !versionKeepsNumbering(savedVersion.appliesFromCohortTerm, entry.appliesFromCohortTerm);
  const parentOf = useMemo(
    () => new Map((national?.subjects ?? []).map((subject) => [subject.code, subject.parentCode])),
    [national],
  );
  const nationalNames = useMemo(
    () => new Map((national?.subjects ?? []).map((subject) => [subject.code, subject.name])),
    [national],
  );

  const liveCheck = useMemo(() => {
    if (!current || !version || !national || !subjects) return null;
    return checkLocalTimplan({
      planningWeeksTenths: weeksTenths,
      version: toCoverageVersion(version),
      nationalSubjects: national.subjects.map(({ code, parentCode }) => ({ code, parentCode })),
      subjects: subjects.map(({ id, name, nationalCode, countsTowardTimplan }) => ({
        id,
        name,
        nationalCode,
        countsTowardTimplan,
      })),
      entries: entriesFromDraft(current.cells, notes, known).entries,
      gradeSpan: planSpan,
    });
  }, [current, version, national, subjects, weeksTenths, notes, known, planSpan]);

  const serverCheck = savedCheck && savedCheck.localTimplanId === activeId ? savedCheck : null;
  const live = dirty || serverCheck === null;
  const check = live ? liveCheck : serverCheck;

  const highlight =
    check && selectedVerdict !== null && check.verdicts[selectedVerdict]
      ? verdictHighlight(
          check.verdicts[selectedVerdict],
          subjects ?? [],
          // Only the årskurser the span holds are lit: the grey ones are in no stadium.
          heldStageGrades(check.stageGrades, check.gradeSpan),
          parentOf,
        )
      : null;

  const extraGrades = useMemo(() => {
    const grades: number[] = [];
    for (const [key, text] of current?.cells ?? []) {
      if (text.trim() !== "") grades.push(Number(key.slice(key.lastIndexOf(":") + 1)));
    }
    return grades;
  }, [current]);
  const columns = check ? gridColumns(check.stageGrades, extraGrades, check.gradeSpan ?? null) : [];

  // Counted subjects without a national code: their minutes feed no national
  // cell, so a school whose subjects are all uncoded sees every stage under
  // mål and — before this — nothing saying why. Unplanned ones included: the
  // check's TIMPLAN_SUBJECT_UNMAPPED names only those with minutes.
  const uncoded = (subjects ?? []).filter((subject) => subject.countsTowardTimplan && !subject.nationalCode).length;

  const loading =
    plansLoading || nationalLoading || subjectsLoading || (activeId !== null && planLoading);
  const failed = plansFailed || nationalFailed || subjectsFailed || planFailed;

  const change = (patch: Partial<Draft>) => {
    if (!current) return;
    setEdit({ ...current, ...patch });
  };

  const onCellChange = (key: string, text: string) => {
    if (!current || decided) return;
    const cells = new Map(current.cells);
    cells.set(key, text);
    change({ cells });
    setSelectedVerdict(null);
  };

  const save = async () => {
    if (!shown || !current || !base || decided) return;
    const { entries, invalid } = entriesFromDraft(current.cells, notes, known);
    if (invalid.length > 0 || typedWeeksTenths === null || nameProblem) return;
    const patch: UpdatePlanBody = {};
    if (current.name.trim() !== shown.name) patch.name = current.name.trim();
    if (typedWeeksTenths !== savedWeeksTenths) patch.planningWeeks = typedWeeksTenths / 10;
    if (current.versionId !== shown.nationalTimplanVersionId) {
      patch.nationalTimplanVersionId = current.versionId;
    }
    try {
      if (Object.keys(patch).length > 0) await actions.update.mutateAsync({ id: shown.id, ...patch });
      if (cellsChanged) await actions.replaceEntries.mutateAsync({ id: shown.id, entries });
      setEdit(null);
      toast.success(t("saved"));
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const run = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const exportCsv = () => {
    if (!shown || !subjects) return;
    // The SAVED plan: an export is a copy of the document, and the document is
    // what Spara last stored. Unsaved cells are on screen with a notice.
    downloadCsv(TIMPLAN_CSV_TEMPLATE.filename, timplanToCsv(shown.entries, subjects));
  };

  const decidedBy = shown?.decidedByUserId
    ? people?.find((person) => person.id === shown.decidedByUserId)
    : undefined;
  const decidedDate = shown?.decidedAt
    ? new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(shown.decidedAt))
    : "";
  // A span set after the decision carries who and when; the name is read from
  // the people the page already holds, else the date stands alone.
  const spanSetBy = shown?.gradeSpanSetByUserId
    ? people?.find((person) => person.id === shown.gradeSpanSetByUserId)
    : undefined;
  const spanSetDate = shown?.gradeSpanSetAt
    ? new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(shown.gradeSpanSetAt))
    : "";
  const spanLine = !decided
    ? t("spanHint")
    : planSpan === null
      ? t("spanSetOnceHint")
      : shown?.gradeSpanSetAt
        ? spanSetBy
          ? t("spanSetBy", { name: `${spanSetBy.firstName} ${spanSetBy.lastName}`, date: spanSetDate })
          : t("spanSetOn", { date: spanSetDate })
        : t("spanLockedHint");

  const pending =
    actions.update.isPending ||
    actions.setSpan.isPending ||
    actions.replaceEntries.isPending ||
    actions.decide.isPending ||
    actions.reopen.isPending ||
    actions.copy.isPending ||
    actions.remove.isPending ||
    actions.create.isPending;

  // The page's state ladder decides whether a plan is on screen at all: its
  // status goes in the header's meta row only then.
  const planShown = !loading && !failed && !!shown && !!current;

  return (
    <Page>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        meta={
          planShown && shown ? (
            <>
              <Badge variant={PLAN_STATUS_VARIANT[shown.status]}>
                {decided ? t("statusDecided") : t("statusDraft")}
              </Badge>
              <Badge variant="outline">{t(`schoolForms.${shown.schoolForm}`)}</Badge>
              {planSpan ? <Badge variant="outline">{spanText(t, planSpan)}</Badge> : null}
            </>
          ) : undefined
        }
        actions={
          // One row from xl (1280) up: the four controls are about 750px,
          // and the header's two halves otherwise share the width by their
          // natural sizes, which wrapped the row even at 1440. The subtitle
          // wraps beside it instead. Below xl the row wraps as every header's.
          <div className="flex flex-wrap items-center gap-2 xl:flex-nowrap">
            {plans && plans.length > 0 ? (
              <Select
                value={activeId ?? undefined}
                onValueChange={(value) => {
                  setSelectedId(value);
                  setSelectedVerdict(null);
                }}
                disabled={dirty}
              >
                <SelectTrigger className="w-72" aria-label={t("planLabel")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {plans.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {t("planOption", {
                        name: entry.name,
                        schoolForm: t(`schoolForms.${entry.schoolForm}`),
                      })}
                      {" · "}
                      {entry.status === "DECIDED" ? t("statusDecided") : t("statusDraft")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <Button data-writes="PLANERING" variant="outline" onClick={() => setDialog("create")} disabled={dirty}>
              <Plus />
              {t("newPlan")}
            </Button>
            <Button variant="outline" onClick={() => setDialog("yearTimplans")} disabled={dirty}>
              <CalendarRange />
              {t("yearTimplansButton")}
            </Button>
            <Button asChild variant="outline">
              <Link href="/admin/timplan/tackning">
                <Target />
                {t("coverageLink")}
              </Link>
            </Button>
          </div>
        }
      />

      {loading ? (
        <Skeleton className="h-96 w-full" aria-busy="true" />
      ) : failed ? (
        <LoadError title={t("loadFailed")} hint={t("loadFailedHint")} headingLevel={2} />
      ) : !plans || plans.length === 0 ? (
        <EmptyState
          icon={Target}
          title={t("noPlansTitle")}
          description={t("noPlansBody")}
          headingLevel={2}
          action={
            <Button data-writes="PLANERING" onClick={() => setDialog("create")}>
              <Plus />
              {t("newPlan")}
            </Button>
          }
        />
      ) : !shown || !current ? (
        <Skeleton className="h-96 w-full" aria-busy="true" />
      ) : (
        <>
          {decided ? (
            <Notice
              title={
                <>
                  {t("decidedTitle", { date: decidedDate })}
                  {decidedBy ? ` ${t("decidedBy", { name: `${decidedBy.firstName} ${decidedBy.lastName}` })}` : ""}
                </>
              }
            >
              <div className="space-y-1">
                {shown.decisionNote ? <p>{t("decidedNote", { note: shown.decisionNote })}</p> : null}
                <p>{t("decidedReadOnly")}</p>
              </div>
            </Notice>
          ) : null}

          {/* The plan's own name is the section's heading: the h2 the page
              had above its badges, now that the badges are the header's meta. */}
          <SectionCard id="timplan-plan" title={shown.name}>
            <div className="grid gap-4 md:grid-cols-3 [&>*]:min-w-0">
              <FormField id="timplan-name" label={t("nameLabel")} error={nameProblem}>
                <Input
                  value={current.name}
                  readOnly={fixed}
                  onChange={(event) => change({ name: event.target.value })}
                />
              </FormField>
              <FormField
                id="timplan-version"
                label={t("versionLabel")}
                hint={!fixed && versions.some((entry) => versionLocked(entry)) ? t("spanVersionLocked") : undefined}
              >
                {(control) => (
                  <Select
                    value={current.versionId}
                    onValueChange={(value) => change({ versionId: value })}
                    disabled={fixed}
                  >
                    <SelectTrigger {...control}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {versions
                        .filter((entry) => entry.schoolForm === shown.schoolForm)
                        .map((entry) => (
                          <SelectItem key={entry.id} value={entry.id} disabled={versionLocked(entry)}>
                            {t("versionOption", {
                              sfs: entry.sfs,
                              total: entry.totalHours,
                              term: entry.appliesFromCohortTerm,
                            })}
                            {entry.entries.length === 0 ? ` · ${t("versionUnpublished")}` : ""}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
              {/* Wired by hand: the control is the field AND the suggestion
                  button, and the line under it is the hint or the error. */}
              <div className="space-y-1.5">
                <Label htmlFor="timplan-weeks">{t("weeksLabel")}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="timplan-weeks"
                    inputMode="decimal"
                    className="w-24"
                    value={current.weeks}
                    readOnly={fixed}
                    aria-invalid={typedWeeksTenths === null || undefined}
                    aria-describedby="timplan-weeks-hint"
                    onChange={(event) => change({ weeks: event.target.value })}
                  />
                  {!fixed && typedWeeksTenths !== Math.round(SUGGESTED_WEEKS * 10) ? (
                    <Button
                      data-writes="PLANERING"
                      variant="ghost"
                      size="sm"
                      onClick={() => change({ weeks: weeksText(SUGGESTED_WEEKS, locale) })}
                    >
                      {t("weeksUseSuggestion")}
                    </Button>
                  ) : null}
                </div>
                <p
                  id="timplan-weeks-hint"
                  className={typedWeeksTenths === null ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
                >
                  {typedWeeksTenths === null ? t("weeksInvalid") : t("weeksHint")}
                </p>
              </div>
            </div>
            {/* The årskurser the plan is for: the check counts only these. */}
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="font-medium">{t("spanLabel")}</span>
                <span>{planSpan ? spanText(t, planSpan) : t("spanWholeForm")}</span>
                {spanEditable ? (
                  <Button
                    data-writes="PLANERING"
                    variant="outline"
                    size="sm"
                    onClick={() => setDialog("span")}
                    disabled={dirty || pending}
                  >
                    {planSpan ? t("spanChange") : t("spanSet")}
                  </Button>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                {spanLine}
                {check?.gradeSpan?.partial ? ` ${t("spanEstimate")}` : ""}
              </p>
            </div>
          </SectionCard>

          {/* Spara sits next to the form it saves (the brief's exception for
              a form page), with the plan's other acts after it. Each but the
              export writes the plan (local-timplans.controller.ts @Area). */}
          <div className="flex flex-wrap items-center gap-2">
            {!decided ? (
              <>
                <Button
                  data-writes="PLANERING"
                  onClick={() => void save()}
                  disabled={!dirty || pending || invalidCells.length > 0 || typedWeeksTenths === null || nameProblem !== null}
                >
                  {actions.update.isPending || actions.replaceEntries.isPending ? t("saving") : t("save")}
                </Button>
                {dirty ? (
                  <Button variant="ghost" onClick={() => setEdit(null)} disabled={pending}>
                    {t("discard")}
                  </Button>
                ) : null}
                <Button data-writes="PLANERING" variant="outline" onClick={() => setDialog("decide")} disabled={dirty || pending}>
                  {t("decide")}
                </Button>
              </>
            ) : (
              <Button data-writes="PLANERING" onClick={() => setDialog("reopen")} disabled={pending}>
                {t("reopen")}
              </Button>
            )}
            <Button data-writes="PLANERING" variant="outline" onClick={() => setDialog("copy")} disabled={dirty || pending}>
              {t("copy")}
            </Button>
            <Button
              data-writes="PLANERING"
              variant="outline"
              onClick={() => setDialog("generate")}
              disabled={dirty || pending || shown.entries.length === 0}
            >
              <ListPlus />
              {t("generateButton")}
            </Button>
            <Button variant="outline" onClick={exportCsv} disabled={shown.entries.length === 0}>
              <Download />
              {t("exportCsv")}
            </Button>
            {!decided ? (
              <Button data-writes="PLANERING" variant="outline" onClick={() => setDialog("import")} disabled={dirty || pending}>
                <FileUp />
                {t("importCsv")}
              </Button>
            ) : null}
            {/* A neutral trigger: the confirmation it opens carries the red. */}
            <Button data-writes="PLANERING" variant="outline" onClick={() => setDialog("delete")} disabled={dirty || pending}>
              {t("delete")}
            </Button>
          </div>

          {dirty ? (
            <p role="status" className="text-sm text-foreground">
              {t("unsaved")}
            </p>
          ) : null}
          {invalidCells.length > 0 ? (
            <Notice tone="destructive">{t("invalidCells", { count: invalidCells.length })}</Notice>
          ) : null}

          {unitsDiffer ? (
            <Notice
              action={
                spanEditable ? (
                  <Button
                    data-writes="PLANERING"
                    variant="outline"
                    size="sm"
                    onClick={() => setDialog("span")}
                    disabled={dirty || pending}
                  >
                    {planSpan ? t("spanChange") : t("spanSet")}
                  </Button>
                ) : undefined
              }
            >
              <p>
                {unitsDiffer.plan
                  ? t("spanNoticeDiffers", {
                      plan: spanText(t, unitsDiffer.plan),
                      units: spanText(t, unitsDiffer.units),
                    })
                  : t("spanNoticeWhole", { units: spanText(t, unitsDiffer.units) })}
              </p>
              <p className="text-xs text-muted-foreground">{t("spanNoticeVerdict")}</p>
            </Notice>
          ) : null}

          {version && version.entries.length === 0 ? (
            <Notice tone="warning" title={t("unpublishedTitle")}>
              {t("unpublishedBody", { version: version.code, total: version.totalHours })}
            </Notice>
          ) : null}

          {uncoded > 0 ? (
            // Above the grid AND the rail, at every width: below xl the rail
            // falls under twenty-odd rows, and its "under mål" rows are what
            // this sentence explains when no subject is coded yet.
            <Notice tone="warning">
              {t("uncodedNotice", { count: uncoded })}{" "}
              <Link href="/admin/subjects" className="underline">
                {t("uncodedNoticeLink")}
              </Link>
            </Notice>
          ) : null}

          {(subjects ?? []).length === 0 ? (
            <EmptyState
              icon={Target}
              title={t("noSubjectsTitle")}
              description={t("noSubjects")}
              action={
                <Button asChild variant="outline">
                  <Link href="/admin/subjects">{t("uncodedNoticeLink")}</Link>
                </Button>
              }
            />
          ) : check ? (
            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
              <div className="min-w-0 space-y-2">
                <TimplanGrid
                  subjects={subjects ?? []}
                  parentOf={parentOf}
                  columns={columns}
                  stageGrades={check.stageGrades}
                  draft={current.cells}
                  notes={notes}
                  check={check}
                  weeksTenths={weeksTenths}
                  readOnly={fixed}
                  highlight={highlight}
                  onCellChange={onCellChange}
                />
                <p className="text-xs text-muted-foreground">{t("legend")}</p>
                {check.gradesOutsideStages.length > 0 || columns.some((c) => c.kind === "grade" && c.stage === null) ? (
                  <p className="text-xs text-muted-foreground">{t("outsideStagesHint")}</p>
                ) : null}
              </div>
              <WarningsRail
                verdicts={check.verdicts}
                nationalNames={nationalNames}
                live={live && dirty}
                selected={selectedVerdict}
                onSelect={setSelectedVerdict}
              />
            </div>
          ) : (
            <Skeleton className="h-96 w-full" aria-busy="true" />
          )}
        </>
      )}

      {/* Its own boundary: a dialog's chunk loading must not hide the notice already shown. */}
      <Suspense fallback={null}>
        {!loading && !failed && years && groups && national ? (
          <SchoolCohortNotice
            years={years}
            groups={groups}
            versions={national.versions}
            planForms={(plans ?? []).map((entry) => entry.schoolForm)}
          />
        ) : null}
      </Suspense>
      {/* The manual's chain forward: the plan's minutes become the year's posts. */}
      <div className="flex justify-end">
        <NextStep href="/admin/requirements" name={tNav("requirements")} />
      </div>
      <Suspense fallback={null}>
        {dialog === "create" ? (
          <CreateDialog
            open
            onOpenChange={(open) => !open && setDialog(null)}
            versions={versions}
            units={admin ? units : undefined}
            pending={actions.create.isPending}
            onConfirm={(body) =>
              run(async () => {
                const created = await actions.create.mutateAsync(body);
                setSelectedId(created.id);
                setEdit(null);
                setDialog(null);
                toast.success(t("created"));
              })
            }
          />
        ) : null}
        {dialog === "decide" && shown ? (
          <DecideDialog
            open
            onOpenChange={(open) => !open && setDialog(null)}
            planName={shown.name}
            pending={actions.decide.isPending}
            onConfirm={(decisionNote) =>
              run(async () => {
                await actions.decide.mutateAsync({ id: shown.id, decisionNote });
                setDialog(null);
                toast.success(t("decided"));
              })
            }
          />
        ) : null}
        {(dialog === "reopen" || dialog === "copy") && shown ? (
          <CopyDialog
            mode={dialog}
            open
            onOpenChange={(open) => !open && setDialog(null)}
            planName={shown.name}
            takenNames={(plans ?? []).map((entry) => entry.name)}
            spanGrades={savedVersion ? spanGradeOptions(savedVersion) : []}
            sourceSpan={planSpan}
            suggestedSpan={unitSpan}
            pending={actions.reopen.isPending || actions.copy.isPending}
            onConfirm={(name, span) =>
              run(async () => {
                const mutation = dialog === "reopen" ? actions.reopen : actions.copy;
                // No keys copies the plan's own span; two numbers or two nulls state one.
                const created = await mutation.mutateAsync({
                  id: shown.id,
                  name,
                  ...(span === undefined
                    ? {}
                    : { gradeFrom: span?.gradeFrom ?? null, gradeTo: span?.gradeTo ?? null }),
                });
                setSelectedId(created.id);
                setEdit(null);
                setDialog(null);
                toast.success(t(dialog === "reopen" ? "reopened" : "copied"));
              })
            }
          />
        ) : null}
        {dialog === "generate" && shown ? (
          <GenerateDialog
            open
            onOpenChange={(open) => !open && setDialog(null)}
            plan={{
              id: shown.id,
              name: shown.name,
              status: shown.status,
              tioarig: version ? lydelseIsTioarig(version.appliesFromCohortTerm) : false,
            }}
            years={years ?? []}
            initialYearId={null}
            entries={shown.entries}
            subjects={subjects ?? []}
          />
        ) : null}
        {dialog === "yearTimplans" ? (
          <YearTimplansDialog
            open
            onOpenChange={(open) => !open && setDialog(null)}
            years={years ?? []}
            initialYearId={null}
          />
        ) : null}
        {dialog === "span" && shown && savedVersion ? (
          <SpanDialog
            open
            onOpenChange={(open) => !open && setDialog(null)}
            plan={{ name: shown.name, status: shown.status, span: planSpan }}
            grades={spanGradeOptions(savedVersion)}
            suggestedSpan={unitSpan}
            pending={actions.setSpan.isPending}
            onConfirm={(span) =>
              run(async () => {
                await actions.setSpan.mutateAsync({ id: shown.id, span });
                setDialog(null);
                toast.success(t("spanSaved"));
              })
            }
          />
        ) : null}
        {dialog === "import" && shown ? (
          <TimplanImportDialog
            open
            onOpenChange={(open) => !open && setDialog(null)}
            plan={{ id: shown.id, name: shown.name, status: shown.status, span: planSpan }}
          />
        ) : null}
        {dialog === "delete" && shown ? (
          <ConfirmDialog
            open
            onOpenChange={(open) => !open && setDialog(null)}
            title={t(decided ? "deleteTitleDecided" : "deleteTitleDraft", { name: shown.name })}
            description={t(decided ? "deleteBodyDecided" : "deleteBodyDraft")}
            confirmLabel={decided ? t("deleteConfirmDecided") : t("delete")}
            loading={actions.remove.isPending}
            onConfirm={() =>
              void run(async () => {
                await actions.remove.mutateAsync(shown.id);
                setSelectedId(null);
                setEdit(null);
                setDialog(null);
                toast.success(t("deleted"));
              })
            }
          />
        ) : null}
      </Suspense>
    </Page>
  );
}
