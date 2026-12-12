"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { BookOpen, Pencil, Plus, Trash2, Upload } from "lucide-react";
import {
  useCrudMutations,
  useNationalTimplans,
  useSubjects,
  useRoomTypes,
  useRoomTypeActions,
} from "@/lib/queries";
import type { NationalSubject, RoomType, Subject } from "@/lib/types";
import { sectionNationalSubjects } from "@/lib/national-subjects";
import { formatLoadFactor, parseLoadFactor } from "@/lib/load-factor";
import { qualificationSourceChoices, qualificationUsers } from "@/lib/qualification-source";
import { STAFFING_KEYS } from "@/lib/staffing-keys";
import { LazyCsvImportDialog } from "@/components/import/lazy-csv-import-dialog";
import { subjectsToCsv } from "@/lib/csv-export";
import { CsvExportButton } from "@/components/import/csv-export-button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, FormProblems } from "@/components/ui/form-field";
import { LoadError } from "@/components/ui/load-error";
import { RowActions } from "@/components/ui/row-actions";
import { Skeleton } from "@/components/ui/skeleton";
import { TableCard } from "@/components/ui/table-card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  DistributionFields,
  SubjectDistributionBreaches,
  perDayInRange,
  perDayValue,
} from "@/components/timplan/distribution-fields";
import { apiErrorText } from "@/lib/api-error-text";

interface SubjectForm {
  name: string;
  code: string;
  color: string;
  requiredRoomTypeId: string;
  /** A NationalSubject.code, or OUTSIDE_TIMPLAN for null. */
  nationalCode: string;
  countsTowardTimplan: boolean;
  /** Tjänstefördelningens faktor as typed, "1" by default; see lib/load-factor.ts. */
  loadFactor: string;
  /** Ämnesfördelning: "" for no limit, else the count as typed. */
  maxLessonsPerDay: string;
  /** Null for no rule; 2 is "inte dagar i följd". */
  minDaysBetween: number | null;
  /** Placeringsregler, Inte först eller sist på dagen: two markings, off by default. */
  notFirstInDay: boolean;
  notLastInDay: boolean;
  /** Behörighet som i ett annat ämne: a subject id, or OWN_QUALIFICATION for none. */
  qualificationSubjectId: string;
}

const ANY_ROOM = "__any__";
/** The null option of the "Behörighet som i ämnet" picker; turned back into null at the API boundary. */
const OWN_QUALIFICATION = "__own__";
const ADD_NEW = "__add__";
/**
 * The null option of the national-code picker. A Radix Select cannot hold an
 * empty string as a value, so "outside the timplan" needs a sentinel the same
 * way "any room" does; it is turned back into null at the API boundary.
 */
const OUTSIDE_TIMPLAN = "__outside__";

const EMPTY_FORM: SubjectForm = {
  name: "",
  code: "",
  color: "#6366f1",
  requiredRoomTypeId: ANY_ROOM,
  nationalCode: OUTSIDE_TIMPLAN,
  // On by default: the flag exists for the few subjects that are NOT teaching
  // time (Mentorstid, Resurs), and a new subject is a taught one until said
  // otherwise — which is also the column's own default.
  countsTowardTimplan: true,
  loadFactor: "1",
  // No ämnesfördelning: school rules are off until a school sets them.
  maxLessonsPerDay: "",
  minDaysBetween: null,
  notFirstInDay: false,
  notLastInDay: false,
  qualificationSubjectId: OWN_QUALIFICATION,
};

/** "Matematik (MA)" — the statute's name with the code the CSV column takes. */
const nationalLabel = (subject: NationalSubject) => `${subject.name} (${subject.code})`;

export default function SubjectsPage() {
  const t = useTranslations("subjects");
  const locale = useLocale();
  const tCommon = useTranslations("common");
  const tCsvImport = useTranslations("csvImport");
  const tDistribution = useTranslations("distribution");
  const tPlacement = useTranslations("placementRules");
  const { data: subjects, isLoading, isError } = useSubjects();
  const mutations = useCrudMutations<{
    name: string;
    code?: string | null;
    color?: string | null;
    requiredRoomTypeId?: string | null;
    nationalCode?: string | null;
    countsTowardTimplan?: boolean;
    loadFactor?: number;
    maxLessonsPerDay?: number | null;
    minDaysBetween?: number | null;
    notFirstInDay?: boolean;
    notLastInDay?: boolean;
    qualificationSubjectId?: string | null;
    // A factor moves every teacher's load under FACTOR, and a behörighet taken
    // from another subject moves who is qualified, so the report, the derived
    // behörigheter and the ranked suggestions are refetched with the list.
  }>("/api/v1/subjects", [
    ["subjects"],
    [...STAFFING_KEYS.load],
    [...STAFFING_KEYS.qualifications],
    [...STAFFING_KEYS.suggestions],
  ]);

  const { data: roomTypes, isError: roomTypesFailed } = useRoomTypes();
  const roomTypeActions = useRoomTypeActions();
  const nationalTimplans = useNationalTimplans();
  const nationalSections = sectionNationalSubjects(nationalTimplans.data?.subjects ?? []);
  const nationalByCode = new Map(
    (nationalTimplans.data?.subjects ?? []).map((subject) => [subject.code, subject]),
  );
  /**
   * Exports what is on screen, in the importer's own format, so the file can
   * be edited and uploaded straight back.
   */
  const exportCsv = () => {
    const named = (id: string | null) =>
      id ? (roomTypes?.find((type) => type.id === id)?.name ?? "") : "";
    return subjectsToCsv(subjects ?? [], named);
  };

  const [creatingType, setCreatingType] = useState(false);
  const [newTypeName, setNewTypeName] = useState("");

  const [importOpen, setImportOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Subject | null>(null);
  const [deleting, setDeleting] = useState<Subject | null>(null);
  const [form, setForm] = useState<SubjectForm>(EMPTY_FORM);
  // What the last save was refused for: the fields it names draw their own sentence (FormProblems), beside the toast.
  const [saveFailure, setSaveFailure] = useState<unknown>(null);
  /** A change of a field takes back the sentence at that field, and no other: one left at a field the reader has corrected is no longer true, and the others still are (g427 L-2). */
  const [corrected, setCorrected] = useState<ReadonlySet<string>>(new Set());
  /** What a save was refused for (or null): the fields the reader has changed since are then none. */
  const failWith = (failure: unknown) => {
    setSaveFailure(failure);
    setCorrected(new Set());
  };
  const edit = (patch: Partial<SubjectForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setCorrected((now) => new Set([...now, ...Object.keys(patch)]));
  };
  // Svenska and SvA are ONE national subject, SV_SVA; a school writes SV or SVA.
  const suggested = nationalByCode.get(form.code.trim().toUpperCase().replace(/^SVA?$/, "SV_SVA"));

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    failWith(null);
    setDialogOpen(true);
  };

  const openEdit = (subject: Subject) => {
    setEditing(subject);
    setForm({
      name: subject.name,
      code: subject.code ?? "",
      color: subject.color ?? "#6366f1",
      requiredRoomTypeId: subject.requiredRoomTypeId ?? ANY_ROOM,
      nationalCode: subject.nationalCode ?? OUTSIDE_TIMPLAN,
      countsTowardTimplan: subject.countsTowardTimplan,
      loadFactor: formatLoadFactor(subject.loadFactor, locale),
      maxLessonsPerDay: subject.maxLessonsPerDay ? String(subject.maxLessonsPerDay) : "",
      minDaysBetween: subject.minDaysBetween ?? null,
      notFirstInDay: subject.notFirstInDay ?? false,
      notLastInDay: subject.notLastInDay ?? false,
      qualificationSubjectId: subject.qualificationSubjectId ?? OWN_QUALIFICATION,
    });
    failWith(null);
    setDialogOpen(true);
  };

  const subjectNameOf = new Map((subjects ?? []).map((subject) => [subject.id, subject.name]));
  // The subjects that take their behörighet from this one: while there are any,
  // this one takes none (one level), and the picker says whose choice stands in the way.
  const qualificationHeirs = editing ? qualificationUsers(subjects ?? [], editing.id) : [];
  const loadFactor = parseLoadFactor(form.loadFactor);
  const perDayValid = perDayInRange(form.maxLessonsPerDay);
  const rule = {
    maxLessonsPerDay: perDayValid ? perDayValue(form.maxLessonsPerDay) : null,
    minDaysBetween: form.minDaysBetween,
  };

  const submit = async () => {
    if (loadFactor === null || !perDayValid) return;
    const body = {
      name: form.name.trim(),
      code: form.code.trim() || null,
      color: form.color,
      requiredRoomTypeId:
        form.requiredRoomTypeId === ANY_ROOM ? null : form.requiredRoomTypeId,
      // Sent on every save, null included: an absent key keeps the old
      // mapping, and "Utanför timplanen" is a decision, not an omission.
      nationalCode: form.nationalCode === OUTSIDE_TIMPLAN ? null : form.nationalCode,
      countsTowardTimplan: form.countsTowardTimplan,
      loadFactor,
      // Both sent on every save, null included, for the national code's
      // reason: an absent key keeps the old rule, and "no rule" is a decision.
      maxLessonsPerDay: rule.maxLessonsPerDay,
      minDaysBetween: rule.minDaysBetween,
      // Placeringsregler: sent only when it differs from what is stored (a new
      // subject stores false), so a save that touches neither box reaches an
      // API from before the rule without a key it refuses.
      ...(form.notFirstInDay !== (editing?.notFirstInDay ?? false)
        ? { notFirstInDay: form.notFirstInDay }
        : {}),
      ...(form.notLastInDay !== (editing?.notLastInDay ?? false)
        ? { notLastInDay: form.notLastInDay }
        : {}),
      // Behörighet som i ett annat ämne: sent only when it differs from what is
      // stored, null ("Egen behörighet") included, for the same reason.
      ...(form.qualificationSubjectId !== (editing?.qualificationSubjectId ?? OWN_QUALIFICATION)
        ? { qualificationSubjectId: form.qualificationSubjectId === OWN_QUALIFICATION ? null : form.qualificationSubjectId }
        : {}),
    };
    failWith(null);
    try {
      if (editing) {
        await mutations.update.mutateAsync({ id: editing.id, ...body });
        toast.success(tCommon("updated"));
      } else {
        await mutations.create.mutateAsync(body);
        toast.success(tCommon("created"));
      }
      setDialogOpen(false);
    } catch (error) {
      failWith(error);
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await mutations.remove.mutateAsync(deleting.id);
      toast.success(tCommon("deleted"));
      setDeleting(null);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  return (
    <Page>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <>
            <CsvExportButton
              exports={[
                {
                  kind: "subjects",
                  build: exportCsv,
                  empty: !subjects || subjects.length === 0,
                },
              ]}
            />
            <Button data-writes="PLANERING" variant="outline" onClick={() => setImportOpen(true)}>
              <Upload />
              {tCsvImport("button")}
            </Button>
            <Button data-writes="PLANERING" onClick={openCreate}>
              <Plus />
              {t("addSubject")}
            </Button>
          </>
        }
      />

      {isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-64 w-full" />
        </div>
      ) : isError ? (
        <LoadError title={t("loadFailed")} hint={t("loadFailedHint")} headingLevel={2} />
      ) : !subjects || subjects.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title={t("emptyTitle")}
          description={t("empty")}
          headingLevel={2}
          action={
            <Button data-writes="PLANERING" onClick={openCreate}>
              <Plus />
              {t("addSubject")}
            </Button>
          }
        />
      ) : (
        <TableCard caption={t("tableCaption")}>
          <TableHeader>
            <TableRow>
              <TableHead>{tCommon("name")}</TableHead>
              <TableHead>{tCommon("code")}</TableHead>
              <TableHead>{t("nationalCode")}</TableHead>
              <TableHead>{tCommon("color")}</TableHead>
              <TableHead className="w-24 text-right">{tCommon("actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {subjects.map((subject) => (
              <TableRow key={subject.id}>
                <TableCell className="font-medium">
                  {subject.name}
                  {subject.qualificationSubjectId ? (
                    <span className="block text-xs font-normal text-muted-foreground">
                      {t("qualificationLike", { name: subjectNameOf.get(subject.qualificationSubjectId) ?? "—" })}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>
                  {subject.code ? (
                    <Badge variant="secondary">{subject.code}</Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell>
                  {/*
                    The badge is the mitigation the design names for the
                    one mapping mistake that looks like a deficit: a school
                    that mapped Svenska and forgot SvA sees the gap here,
                    on the row, before any coverage page says "under mål".
                  */}
                  <span className="inline-flex flex-wrap items-center gap-1">
                    {subject.nationalCode ? (
                      <Badge
                        variant="outline"
                        className="font-mono"
                        title={
                          nationalByCode.get(subject.nationalCode)?.name ?? undefined
                        }
                      >
                        {subject.nationalCode}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                    {subject.countsTowardTimplan ? null : (
                      <Badge variant="warning">{t("notTeachingTime")}</Badge>
                    )}
                  </span>
                </TableCell>
                <TableCell>
                  <span
                    className="inline-block size-4 rounded-full border align-middle"
                    style={{ backgroundColor: subject.color ?? "#6366f1" }}
                  />
                </TableCell>
                <TableCell className="text-right">
                  {/* Both actions write: RowActions takes no attribute, so the wrapper carries it. */}
                  <div data-writes="PLANERING" className="contents">
                    <RowActions
                      name={subject.name}
                      actions={[
                        {
                          label: tCommon("edit"),
                          icon: Pencil,
                          ariaLabel: tCommon("editNamed", { name: subject.name }),
                          onSelect: () => openEdit(subject),
                        },
                        {
                          label: tCommon("delete"),
                          icon: Trash2,
                          ariaLabel: tCommon("deleteNamed", { name: subject.name }),
                          onSelect: () => setDeleting(subject),
                        },
                      ]}
                    />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableCard>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? t("editSubject") : t("addSubject")}</DialogTitle>
            <DialogDescription>{t("dialogHint")}</DialogDescription>
          </DialogHeader>
          <FormProblems error={saveFailure} corrected={corrected} className="space-y-4">
            <FormField id="subject-name" label={tCommon("name")} field="name">
              <Input
                value={form.name}
                placeholder={t("namePlaceholder")}
                onChange={(e) => edit({ name: e.target.value })}
              />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
              <FormField id="subject-code" label={tCommon("code")} field="code" optional>
                <Input
                  value={form.code}
                  placeholder={t("codePlaceholder")}
                  onChange={(e) => edit({ code: e.target.value })}
                />
              </FormField>
              <FormField id="subject-color" label={tCommon("color")} field="color">
                <Input
                  type="color"
                  className="h-9 w-full p-1"
                  value={form.color}
                  onChange={(e) => edit({ color: e.target.value })}
                />
              </FormField>
            </div>
            <FormField
              id="subject-room-type"
              label={t("requiredRoomType")}
              field="requiredRoomTypeId"
              optional
              // A failed list leaves the picker empty; the stored type is still
              // what Spara sends, and the hint says so instead of the rule.
              hint={roomTypesFailed ? t("roomTypesUnavailable") : t("requiredRoomTypeHint")}
            >
              {(control) => (
                <Select
                  value={form.requiredRoomTypeId}
                  onValueChange={(value) => {
                    // The picker doubles as the place to coin a missing type,
                    // which is where an administrator actually notices one is
                    // missing: while saying "Slöjd needs a slöjdsal".
                    if (value === ADD_NEW) {
                      setCreatingType(true);
                      return;
                    }
                    edit({ requiredRoomTypeId: value });
                  }}
                >
                  <SelectTrigger {...control}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ANY_ROOM}>{t("anyRoomType")}</SelectItem>
                    {(roomTypes ?? []).map((roomType: RoomType) => (
                      <SelectItem key={roomType.id} value={roomType.id}>
                        {roomType.name}
                      </SelectItem>
                    ))}
                    <SelectItem value={ADD_NEW}>{t("addRoomType")}</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <div className="space-y-2">
              <FormField
                id="subject-national-code"
                label={t("nationalCode")}
                field="nationalCode"
                hint={nationalTimplans.isError ? t("nationalCodeUnavailable") : t("nationalCodeHint")}
              >
                {(control) => (
                  <Select
                    value={form.nationalCode}
                    onValueChange={(value) => edit({ nationalCode: value })}
                  >
                    <SelectTrigger {...control}>
                      {/*
                        The shown value is computed here rather than left to the
                        selected item's text: while the statute document is still
                        loading (or failed to), no item matches a stored code, and
                        Radix would then show an EMPTY trigger — which for a mapped
                        subject reads as "Utanför timplanen". The bare code is the
                        honest fallback until the names arrive.
                      */}
                      <SelectValue>
                        {form.nationalCode === OUTSIDE_TIMPLAN
                          ? t("nationalCodeNone")
                          : (() => {
                              const known = nationalByCode.get(form.nationalCode);
                              return known ? nationalLabel(known) : form.nationalCode;
                            })()}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={OUTSIDE_TIMPLAN}>{t("nationalCodeNone")}</SelectItem>
                      {nationalSections.map((section) =>
                        section.group === null ? (
                          section.options.map((option) => (
                            <SelectItem key={option.code} value={option.code}>
                              {nationalLabel(option)}
                            </SelectItem>
                          ))
                        ) : (
                          // One section per ämnesgrupp, the group itself first:
                          // lågstadiet teaches NO as one subject and maps to the
                          // group, högstadiet teaches Kemi and maps to the child.
                          <SelectGroup key={section.group.code}>
                            <SelectLabel>{section.group.name}</SelectLabel>
                            {section.options.map((option) => (
                              <SelectItem key={option.code} value={option.code}>
                                {nationalLabel(option)}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
              {/*
                Schools often already use the statute's codes as their own (MA,
                EN, IDH, SV) and leave the mapping empty. Offered, never applied:
                a school's "NO" may be a local subject that only shares the
                letters, and Spara is the decision. One button that names the
                code is both the offer and the click, right under the picker
                and the school's own code; a sentence beside it cost the route
                bytes it does not have (/admin/subjects, review 2026-10-08).
              */}
              {suggested && form.nationalCode === OUTSIDE_TIMPLAN ? (
                <Button variant="outline" onClick={() => edit({ nationalCode: suggested.code })}>
                  {t("nationalCodeSuggestion", { code: suggested.code, name: suggested.name })}
                </Button>
              ) : null}
            </div>
            <FormField
              id="subject-qualification-source"
              label={t("qualificationSource")}
              field="qualificationSubjectId"
              optional
              hint={
                qualificationHeirs.length > 0
                  ? t("qualificationSourceLocked", { names: qualificationHeirs.map((heir) => heir.name).join(", ") })
                  : t("qualificationSourceHint")
              }
            >
              {(control) => (
                <Select
                  value={form.qualificationSubjectId}
                  disabled={qualificationHeirs.length > 0}
                  onValueChange={(value) => edit({ qualificationSubjectId: value })}
                >
                  <SelectTrigger {...control}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={OWN_QUALIFICATION}>{t("qualificationOwn")}</SelectItem>
                    {qualificationSourceChoices(subjects ?? [], editing).map((choice) => (
                      <SelectItem key={choice.id} value={choice.id}>
                        {choice.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <div className="flex items-start justify-between gap-4 rounded-md border p-3">
              <div className="space-y-1">
                <Label htmlFor="subject-counts-toward-timplan">{t("countsTowardTimplan")}</Label>
                <p className="text-xs text-muted-foreground">{t("countsTowardTimplanHint")}</p>
              </div>
              <Switch
                id="subject-counts-toward-timplan"
                checked={form.countsTowardTimplan}
                onCheckedChange={(checked) => edit({ countsTowardTimplan: checked })}
              />
            </div>
            <FormField
              id="subject-load-factor"
              label={t("loadFactor")}
              field="loadFactor"
              // The rule replaces the hint while the value breaks it: both say the
              // range, and one sentence under the field is enough.
              hint={loadFactor === null ? undefined : t("loadFactorHint")}
              error={loadFactor === null ? t("loadFactorInvalid") : undefined}
            >
              <Input
                inputMode="decimal"
                className="max-w-28"
                value={form.loadFactor}
                onChange={(e) => edit({ loadFactor: e.target.value })}
              />
            </FormField>
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">{tDistribution("title")}</legend>
              <p className="text-xs text-muted-foreground">{tDistribution("intro")}</p>
              <DistributionFields
                id="subject-distribution"
                perDay={form.maxLessonsPerDay}
                apart={form.minDaysBetween}
                onPerDay={(value) => edit({ maxLessonsPerDay: value })}
                onApart={(value) => edit({ minDaysBetween: value })}
              />
              {/*
                What the grundschema already breaks under the rule as typed,
                before it is saved. Mounted only for a saved subject with a
                rule, so the page reads no timetable until somebody asks.
              */}
              {editing && (rule.maxLessonsPerDay !== null || rule.minDaysBetween !== null) ? (
                <SubjectDistributionBreaches subjectId={editing.id} subjectName={form.name.trim() || editing.name} rule={rule} />
              ) : null}
            </fieldset>
            {/* Placeringsregler, Inte först eller sist på dagen: the markings
                live on the subject; the rule itself is switched on under
                Skolregler. */}
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{tPlacement("subject.legend")}</legend>
              <p id="subject-placement-hint" className="text-xs text-muted-foreground">
                {tPlacement("subject.hint")}
              </p>
              {(["notFirstInDay", "notLastInDay"] as const).map((key) => (
                <label key={key} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={form[key]}
                    aria-describedby="subject-placement-hint"
                    onChange={(e) => edit({ [key]: e.target.checked })}
                  />
                  {tPlacement(key === "notFirstInDay" ? "subject.notFirst" : "subject.notLast")}
                </label>
              ))}
            </fieldset>
          </FormProblems>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              {tCommon("cancel")}
            </Button>
            <Button
              onClick={submit}
              disabled={
                form.name.trim().length === 0 ||
                loadFactor === null ||
                !perDayValid ||
                mutations.create.isPending ||
                mutations.update.isPending
              }
            >
              {tCommon("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Coining a room type without leaving the subject form. */}
      <Dialog open={creatingType} onOpenChange={setCreatingType}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("addRoomType")}</DialogTitle>
            <DialogDescription>{t("roomTypeDialogHint")}</DialogDescription>
          </DialogHeader>
          <FormField id="new-room-type" label={t("roomTypeName")}>
            <Input
              value={newTypeName}
              onChange={(event) => setNewTypeName(event.target.value)}
              placeholder={t("roomTypePlaceholder")}
            />
          </FormField>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreatingType(false)}>
              {tCommon("cancel")}
            </Button>
            <Button
              disabled={!newTypeName.trim() || roomTypeActions.create.isPending}
              onClick={async () => {
                try {
                  const created = (await roomTypeActions.create.mutateAsync({
                    name: newTypeName.trim(),
                  })) as RoomType;
                  // Select what was just created, so the administrator is back
                  // exactly where they were interrupted.
                  edit({ requiredRoomTypeId: created.id });
                  setNewTypeName("");
                  setCreatingType(false);
                } catch (error) {
                  toast.error(
                    apiErrorText(error, tCommon),
                  );
                }
              }}
            >
              {tCommon("create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <LazyCsvImportDialog
        kinds={["subjects"]}
        open={importOpen}
        onOpenChange={setImportOpen}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={tCommon("deleteConfirmTitle", { name: deleting?.name ?? "" })}
        description={tCommon("deleteConfirmBody")}
        confirmLabel={tCommon("delete")}
        loading={mutations.remove.isPending}
        onConfirm={confirmDelete}
      />
    </Page>
  );
}
