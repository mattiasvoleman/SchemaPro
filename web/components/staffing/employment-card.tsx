"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Briefcase } from "lucide-react";
import { ApiError } from "@/lib/api";
import { useAcademicYears } from "@/lib/queries";
import { useTeacherEmploymentActions } from "@/lib/staffing-queries";
import {
  CONSECUTIVE_BOUNDS,
  CONSECUTIVE_STEP,
  EMPLOYMENT_FORMS,
  EMPTY_EMPLOYMENT_DRAFT,
  NOTE_MAX,
  PAYROLL_NUMBER_MAX,
  SIGNATURE_MAX,
  TARGET_MINUTES_MAX,
  TEACHING_DAYS_MAX,
  TEACHING_DAYS_MIN,
  consecutiveFigure,
  employmentDraftToBody,
  employmentToDraft,
  parseDecimal,
  validateEmploymentDraft,
  type EmploymentDraft,
  type EmploymentProblem,
} from "@/lib/staffing-forms";
import {
  DEFAULT_LOAD_POLICY,
  regulatedHoursPerYear,
  targetMinutesPerWeek,
  type LoadPolicy,
} from "@/lib/teacher-load";
import { useFormatPercent } from "@/lib/staffing-view";
import { profileDecides } from "@/lib/admin-areas";
import { useProfile } from "@/components/profile-context";
import type {
  StaffingPolicy,
  TeacherContractKind,
  TeacherEmployment,
  TeacherEmploymentForm,
} from "@/lib/types";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SectionCard } from "@/components/ui/section-card";
import { Textarea } from "@/components/ui/textarea";
import { EmploymentPeriods } from "@/components/staffing/employment-periods";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiErrorText } from "@/lib/api-error-text";

const CONTRACT_KINDS: TeacherContractKind[] = ["FERIE", "SEMESTER"];
/** The Select's value for an anställningsform not said: Radix takes no "". */
const FORM_NOT_SAID = "__none__";
/** The limit on teaching in a row: its two figures, the draft key of each and the label. */
const CONSECUTIVE_FIELDS = [
  { figure: "max", key: "maxConsecutiveTeachingMinutes", label: "consecutiveMax" },
  { figure: "break", key: "consecutiveBreakMinutes", label: "consecutiveBreak" },
] as const;

export interface EmploymentCardProps {
  teacher: { id: string; firstName: string; lastName: string };
  academicYearId: string;
  academicYearName: string;
  /** The stored row, or null/undefined for a teacher without one — the normal case. */
  employment: TeacherEmployment | null | undefined;
  /** The school's policy, or null for a school that has saved none. */
  policy: StaffingPolicy | null | undefined;
}

/** The policy as the arithmetic reads it — the table's defaults when absent. */
function loadPolicyOf(policy: StaffingPolicy | null | undefined): LoadPolicy {
  if (!policy) return DEFAULT_LOAD_POLICY;
  return {
    fullTimeTeachingMinutesPerWeek: policy.fullTimeTeachingMinutesPerWeek,
    overAllocationTolerancePercent: policy.overAllocationTolerancePercent,
    fullTimeRegulatedHoursPerYear: policy.fullTimeRegulatedHoursPerYear,
    workDaysPerYear: policy.workDaysPerYear,
    qualificationMode: policy.qualificationMode,
  };
}

/**
 * What the draft WOULD derive to, computed with the same arithmetic the
 * report uses (lib/teacher-load.ts) so the figure promised while typing is
 * the figure the matrix shows after saving. Null while the percentages do not
 * parse — a half-typed field is not a post yet.
 */
function derived(
  draft: EmploymentDraft,
  policy: LoadPolicy,
): { target: number | null; override: boolean; regulated: number } | null {
  const percent = parseDecimal(draft.employmentPercent, 3);
  const reduction =
    draft.reductionPercent.trim() === "" ? 0 : parseDecimal(draft.reductionPercent, 3);
  if (percent === null || reduction === null) return null;
  const override = draft.teachingTargetMinutesPerWeek.trim() !== "";
  const own = override ? Number(draft.teachingTargetMinutesPerWeek) : null;
  return {
    target: targetMinutesPerWeek(
      {
        userId: "",
        employmentPercent: percent,
        reductionPercent: reduction,
        contractKind: draft.contractKind,
        teachingTargetMinutesPerWeek: Number.isInteger(own) ? own : null,
        signature: null,
      },
      policy,
    ),
    override,
    regulated: regulatedHoursPerYear(policy.fullTimeRegulatedHoursPerYear, percent, reduction),
  };
}

/**
 * A teacher's post for one läsår: tjänst, nedsättning, avtal, signatur, an
 * optional own riktmärke, and what the policy makes of them — and what SCB's
 * Pedagogisk personal asks besides (migration 20261111090000): the
 * anställningsform and the share of the post a förstelärare or lektor
 * karriärtjänst takes, which the SCB file states as they are saved here.
 *
 * SUMMARY FIRST, FORM ON REQUEST. The card sits in a drawer and on every
 * teacher's row under Personer, where most visits are to read, and six empty
 * inputs for a teacher who has no post would say "0 %" to every reader. The
 * summary says what the row says — including that there is none — and the
 * form opens on Ändra.
 *
 * THE WHOLE ROW IS SENT, every field, because PUT replaces it: a body that
 * carried only the fields the admin touched would clear the note on every
 * save. employmentDraftToBody keeps every key present.
 *
 * THE POST FROM A DATE (migration 20261022120000) is a timeline under the
 * summary — EmploymentPeriods — once there is a post to change: the base
 * row's figures above are the post where no period says otherwise.
 *
 * UNDERVISNINGSDAGAR PER VECKA (Lärarens dag, migration 20261123090000) is
 * deltid in days, on the post and not on its periods, and HR like the
 * percentages: the gateway nulls it for a reader without HR-läs, and the
 * card says it only in the visible branch. Not in the hidden one, not even
 * as "dolt" — a line drawn only for the posts that have a limit would say
 * which teachers have one.
 *
 * SAMMANHÄNGANDE UNDERVISNING (migration 20261218090000) is the same kind of
 * figure and sits beside the days: the most minutes a teacher teaches in a
 * row and the free minutes that end a stretch, a PAIR (both or neither). It
 * was a field of the Arbetstid dialog while it was thought to be the
 * working-time rule's, which every colleague reads; it is HR like the days,
 * so the gateway nulls both for a reader without HR-läs and this card says
 * them only in the visible branch, by the same rule.
 */
export function EmploymentCard({
  teacher,
  academicYearId,
  academicYearName,
  employment,
  policy,
}: EmploymentCardProps) {
  const t = useTranslations("staffing");
  const tCommon = useTranslations("common");
  const tAreas = useTranslations("adminAreas");
  const formatPercent = useFormatPercent();
  // A post is rektor's or a full administrator's to write (Roller i skolan);
  // a fixture's profile without the field reads as full.
  const me = useProfile().profile;
  const decides = profileDecides(me?.adminProfile === undefined ? "FULL" : me.adminProfile);
  const actions = useTeacherEmploymentActions();
  const [editing, setEditing] = useState(false);
  /** Ta bort tjänsten asks first: the post's figures are gone once it is deleted. */
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [draft, setDraft] = useState<EmploymentDraft>(EMPTY_EMPLOYMENT_DRAFT);
  const loadPolicy = loadPolicyOf(policy);
  // The year's bounds, for the periods' dates; the gateway measures the same.
  const { data: years } = useAcademicYears();
  const year = years?.find((candidate) => candidate.id === academicYearId) ?? null;

  const open = () => {
    setDraft(employmentToDraft(employment));
    setEditing(true);
  };
  const patch = (change: Partial<EmploymentDraft>) =>
    setDraft((previous) => ({ ...previous, ...change }));

  const problem: EmploymentProblem | null = validateEmploymentDraft(draft);
  const preview = derived(draft, loadPolicy);
  const problemText = (p: EmploymentProblem) => {
    const { reason, ...values } = p;
    return t(`problem_${reason}`, values as Record<string, number>);
  };

  const save = async () => {
    if (problem) return;
    try {
      await actions.save.mutateAsync({
        userId: teacher.id,
        academicYearId,
        ...employmentDraftToBody(draft),
      });
      toast.success(t("employmentSaved"));
      setEditing(false);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const remove = async () => {
    try {
      await actions.remove.mutateAsync({ userId: teacher.id, academicYearId });
      toast.success(t("employmentRemoved"));
      setConfirmRemove(false);
      setEditing(false);
    } catch (error) {
      // The confirmation closes and the form stays as it was.
      setConfirmRemove(false);
      // The last post of an administrator who teaches (Users.teaches) stays until the mark is taken off: said
      // in the reader's language, with what to do first, not as the gateway's one Swedish sentence.
      if (error instanceof ApiError && error.code === "A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS") {
        toast.error(tAreas("teaches.errors.A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS"));
        return;
      }
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const stored = employment ?? null;
  // Tjänst % and nedsättning left out for this reader: no target or hours
  // can be read off them here, and none is shown rather than a wrong one.
  const hidden = stored !== null && (stored.employmentPercent === null || stored.reductionPercent === null);
  const visible =
    stored !== null && stored.employmentPercent !== null && stored.reductionPercent !== null
      ? { ...stored, employmentPercent: stored.employmentPercent, reductionPercent: stored.reductionPercent }
      : null;
  const storedTarget = stored
    ? targetMinutesPerWeek(
        {
          userId: stored.userId,
          employmentPercent: stored.employmentPercent,
          reductionPercent: stored.reductionPercent,
          contractKind: stored.contractKind,
          teachingTargetMinutesPerWeek: stored.teachingTargetMinutesPerWeek,
          signature: stored.signature,
        },
        loadPolicy,
      )
    : null;

  return (
    <SectionCard
      id={`employment-${teacher.id}`}
      headingLevel={3}
      icon={Briefcase}
      title={t("employmentTitle")}
      description={t("employmentHint", { year: academicYearName })}
      action={
        !editing && decides ? (
          <Button variant="outline" size="sm" onClick={open}>
            {stored ? t("editEmployment") : tCommon("add")}
          </Button>
        ) : null
      }
    >
      {!editing ? (
        stored && hidden ? (
          <ul className="space-y-0.5 text-sm">
            <li>{t(`contract${stored.contractKind}`)}</li>
            {stored.signature ? (
              <li>{t("employmentSummarySignature", { signature: stored.signature })}</li>
            ) : null}
            <li className="text-muted-foreground">{tAreas("hrHiddenNotice")}</li>
          </ul>
        ) : visible ? (
          <div className="space-y-3">
          <ul className="space-y-0.5 text-sm">
            <li>
              {visible.reductionPercent > 0
                ? t("employmentSummaryReduction", {
                    percent: formatPercent(visible.employmentPercent),
                    reduction: formatPercent(visible.reductionPercent),
                    kind: t(`contract${visible.contractKind}`),
                  })
                : t("employmentSummary", {
                    percent: formatPercent(visible.employmentPercent),
                    kind: t(`contract${visible.contractKind}`),
                  })}
            </li>
            {visible.signature ? (
              <li>{t("employmentSummarySignature", { signature: visible.signature })}</li>
            ) : null}
            {visible.payrollNumber ? (
              <li>{t("employmentSummaryPayrollNumber", { number: visible.payrollNumber })}</li>
            ) : null}
            {visible.employmentForm ? <li>{t(`employmentSummaryForm${visible.employmentForm}`)}</li> : null}
            {visible.firstTeacherPercent ? (
              <li>{t("employmentSummaryFirstTeacher", { percent: visible.firstTeacherPercent })}</li>
            ) : null}
            {visible.lecturerPercent ? (
              <li>{t("employmentSummaryLecturer", { percent: visible.lecturerPercent })}</li>
            ) : null}
            {visible.maxTeachingDaysPerWeek != null ? (
              <li>{t("employmentSummaryTeachingDays", { days: visible.maxTeachingDaysPerWeek })}</li>
            ) : null}
            {visible.maxConsecutiveTeachingMinutes != null && visible.consecutiveBreakMinutes != null ? (
              <li>
                {t("employmentSummaryConsecutive", {
                  max: visible.maxConsecutiveTeachingMinutes,
                  breakMinutes: visible.consecutiveBreakMinutes,
                })}
              </li>
            ) : null}
            <li>
              {storedTarget === null
                ? t("derivedNoTarget")
                : visible.teachingTargetMinutesPerWeek !== null
                  ? t("derivedTargetOverride", { minutes: storedTarget })
                  : t("derivedTarget", { minutes: storedTarget })}
            </li>
            <li>
              {t("derivedRegulated", {
                hours: formatPercent(
                  regulatedHoursPerYear(
                    loadPolicy.fullTimeRegulatedHoursPerYear,
                    visible.employmentPercent,
                    visible.reductionPercent,
                  ),
                ),
                days: loadPolicy.workDaysPerYear,
              })}
            </li>
            {visible.note ? <li className="text-muted-foreground">{visible.note}</li> : null}
          </ul>
          <EmploymentPeriods
            teacher={teacher}
            academicYearId={academicYearId}
            year={year}
            employment={visible}
            policy={loadPolicy}
            decides={decides}
          />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("noEmployment")}
            {decides ? null : ` ${tAreas("postIsDecision")}`}
          </p>
        )
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`emp-percent-${teacher.id}`}>{t("employmentPercent")}</Label>
              <Input
                id={`emp-percent-${teacher.id}`}
                inputMode="decimal"
                value={draft.employmentPercent}
                onChange={(event) => patch({ employmentPercent: event.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`emp-reduction-${teacher.id}`}>{t("reductionPercent")}</Label>
              <Input
                id={`emp-reduction-${teacher.id}`}
                inputMode="decimal"
                value={draft.reductionPercent}
                onChange={(event) => patch({ reductionPercent: event.target.value })}
              />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`emp-contract-${teacher.id}`}>{t("contractKind")}</Label>
              <Select
                value={draft.contractKind}
                onValueChange={(value) => patch({ contractKind: value as TeacherContractKind })}
              >
                <SelectTrigger id={`emp-contract-${teacher.id}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CONTRACT_KINDS.map((kind) => (
                    <SelectItem key={kind} value={kind}>
                      {t(`contract${kind}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`emp-signature-${teacher.id}`}>{t("signature")}</Label>
              <Input
                id={`emp-signature-${teacher.id}`}
                maxLength={SIGNATURE_MAX}
                value={draft.signature}
                onChange={(event) => patch({ signature: event.target.value })}
              />
              <p className="text-xs text-muted-foreground">{t("signatureHint")}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`emp-payroll-${teacher.id}`}>{t("payrollNumber")}</Label>
              <Input
                id={`emp-payroll-${teacher.id}`}
                maxLength={PAYROLL_NUMBER_MAX}
                autoComplete="off"
                value={draft.payrollNumber}
                onChange={(event) => patch({ payrollNumber: event.target.value })}
              />
              <p className="text-xs text-muted-foreground">{t("payrollNumberHint")}</p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor={`emp-form-${teacher.id}`}>{t("employmentForm")}</Label>
              <Select
                value={draft.employmentForm === "" ? FORM_NOT_SAID : draft.employmentForm}
                onValueChange={(value) =>
                  patch({ employmentForm: value === FORM_NOT_SAID ? "" : (value as TeacherEmploymentForm) })
                }
              >
                <SelectTrigger id={`emp-form-${teacher.id}`} aria-describedby={`emp-scb-${teacher.id}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={FORM_NOT_SAID}>{t("employmentFormNone")}</SelectItem>
                  {EMPLOYMENT_FORMS.map((form) => (
                    <SelectItem key={form} value={form}>
                      {t(`employmentForm${form}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`emp-first-${teacher.id}`}>{t("firstTeacherPercent")}</Label>
              <Input
                id={`emp-first-${teacher.id}`}
                inputMode="numeric"
                aria-describedby={`emp-scb-${teacher.id}`}
                value={draft.firstTeacherPercent}
                onChange={(event) => patch({ firstTeacherPercent: event.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`emp-lecturer-${teacher.id}`}>{t("lecturerPercent")}</Label>
              <Input
                id={`emp-lecturer-${teacher.id}`}
                inputMode="numeric"
                aria-describedby={`emp-scb-${teacher.id}`}
                value={draft.lecturerPercent}
                onChange={(event) => patch({ lecturerPercent: event.target.value })}
              />
            </div>
          </div>
          <p id={`emp-scb-${teacher.id}`} className="text-xs text-muted-foreground">
            {t("scbFieldsHint")}
          </p>
          <div className="space-y-1.5">
            <Label htmlFor={`emp-target-${teacher.id}`}>{t("targetOverride")}</Label>
            <Input
              id={`emp-target-${teacher.id}`}
              type="number"
              min={0}
              max={TARGET_MINUTES_MAX}
              step={5}
              value={draft.teachingTargetMinutesPerWeek}
              onChange={(event) => patch({ teachingTargetMinutesPerWeek: event.target.value })}
            />
            <p className="text-xs text-muted-foreground">{t("targetOverrideHint")}</p>
          </div>
          {/*
            Empty is "no limit", said in the field itself rather than as a
            number: there is no count of days a post has by default, and a
            stored 5 on a five-day school would be a hard rule that changes
            nothing until the school starts teaching on a Saturday.
          */}
          <div className="space-y-1.5">
            <Label htmlFor={`emp-days-${teacher.id}`}>{t("teachingDaysPerWeek")}</Label>
            <Input
              id={`emp-days-${teacher.id}`}
              type="number"
              inputMode="numeric"
              min={TEACHING_DAYS_MIN}
              max={TEACHING_DAYS_MAX}
              step={1}
              placeholder={t("teachingDaysNone")}
              value={draft.maxTeachingDaysPerWeek}
              onChange={(event) => patch({ maxTeachingDaysPerWeek: event.target.value })}
            />
            <p className="text-xs text-muted-foreground">{t("teachingDaysHint")}</p>
          </div>
          {/*
            Sammanhängande undervisning: at most X minutes in a row, then Y
            free. Two fields that belong together (both or neither, said by
            validateEmploymentDraft), one under the other with the time read
            back beside each — the labels are long, and side by side they wrap
            to different heights. Empty is "no limit", in the field itself, as
            the days': no figure a school can accept without choosing it.
          */}
          <div className="space-y-3">
            {CONSECUTIVE_FIELDS.map(({ figure, key, label }) => {
              const said = consecutiveFigure(draft[key], figure);
              return (
                <div key={key} className="space-y-1.5">
                  <Label htmlFor={`emp-${figure}-stretch-${teacher.id}`}>{t(label)}</Label>
                  <div className="flex items-center gap-3">
                    <Input
                      id={`emp-${figure}-stretch-${teacher.id}`}
                      type="number"
                      inputMode="numeric"
                      min={CONSECUTIVE_BOUNDS[figure].min}
                      max={CONSECUTIVE_BOUNDS[figure].max}
                      step={CONSECUTIVE_STEP}
                      placeholder={t("teachingDaysNone")}
                      aria-describedby={`emp-stretch-hint-${teacher.id}`}
                      value={draft[key]}
                      onChange={(event) => patch({ [key]: event.target.value })}
                    />
                    {said === null ? null : (
                      <span className="shrink-0 text-sm text-muted-foreground">
                        {t("consecutiveSaid", { hours: Math.floor(said / 60), minutes: said % 60 })}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
            <div id={`emp-stretch-hint-${teacher.id}`} className="space-y-1 text-xs text-muted-foreground">
              <p>{t("consecutiveHint")}</p>
              <p>{t("consecutiveRule")}</p>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`emp-note-${teacher.id}`}>
              {t("note")} <span className="text-muted-foreground">({tCommon("optional")})</span>
            </Label>
            <Textarea
              id={`emp-note-${teacher.id}`}
              maxLength={NOTE_MAX}
              value={draft.note}
              onChange={(event) => patch({ note: event.target.value })}
            />
          </div>

          {/*
            The derived figures, live. These are the two numbers an admin
            opens this card to learn, and they move as the fields do, so a
            60 % post with 10 % nedsättning reads "Mål: 540 min/v" before
            Spara is pressed rather than after a refetch.
          */}
          {preview ? (
            <p role="status" className="text-sm text-foreground">
              {preview.target === null
                ? t("derivedNoTarget")
                : preview.override
                  ? t("derivedTargetOverride", { minutes: preview.target })
                  : t("derivedTarget", { minutes: preview.target })}
              {" · "}
              {t("derivedRegulated", {
                hours: formatPercent(preview.regulated),
                days: loadPolicy.workDaysPerYear,
              })}
            </p>
          ) : null}
          {problem ? <Notice tone="destructive">{problemText(problem)}</Notice> : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {stored ? (
              // A neutral trigger: the confirmation it opens carries the red.
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmRemove(true)}
                disabled={actions.remove.isPending}
              >
                {t("removeEmployment")}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setEditing(false)}>
                {tCommon("cancel")}
              </Button>
              <Button
                size="sm"
                onClick={() => void save()}
                disabled={problem !== null || actions.save.isPending}
              >
                {actions.save.isPending ? tCommon("saving") : tCommon("save")}
              </Button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("removeEmploymentTitle", {
          name: `${teacher.firstName} ${teacher.lastName}`,
          year: academicYearName,
        })}
        description={t("removeEmploymentBody")}
        confirmLabel={t("removeEmployment")}
        loading={actions.remove.isPending}
        onConfirm={() => void remove()}
      />
    </SectionCard>
  );
}
