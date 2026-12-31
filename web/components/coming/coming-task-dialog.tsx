"use client";

import { useId, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { ApiError } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import {
  COMING_DETAILS_MAX,
  COMING_TITLE_MAX,
  todayAt,
  weekNumberOfDay,
  type ComingDraft,
  type ComingKind,
  type ComingWarning,
} from "@/lib/coming";
import { useComingAdvice, useRemoveComingTask, useSaveComingTask } from "@/lib/coming-queries";
import { cleanText, isDay, textLength } from "@/lib/lesson-log";
import { useActiveYear, useGroups, useSubjects } from "@/lib/queries";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Notice } from "@/components/ui/notice";
import { Textarea } from "@/components/ui/textarea";
import { useProfile } from "@/components/profile-context";

/**
 * One test or hand-in, added or changed. Opened from the Kommande page, the lesson page and the klassbok; the two latter load it on the first click.
 *
 * Who may write it is the gateway's answer (403 with a sentence): the opener offers the dialog, it does not decide. The week's warning, an exam already laid that day, the note
 * that the group has no lesson then and that the group and subject are not the writer's are asked while the form is filled in, and stop nothing. A task is removed only the day it
 * was made; after that it is marked as called off. The earliest day that may be chosen is the school's today.
 */
export function ComingTaskDialog({
  draft,
  open,
  onOpenChange,
  lessonGroups,
}: {
  draft: ComingDraft;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The names of a lesson's groups, when the opener is a lesson of several: the task is for one of them. */
  lessonGroups?: string[];
}) {
  const t = useTranslations("coming");
  const tCommon = useTranslations("common");
  const ids = useId();
  const [form, setForm] = useState<ComingDraft>(draft);
  const [attempted, setAttempted] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [stale, setStale] = useState(false);
  const save = useSaveComingTask();
  const remove = useRemoveComingTask();
  const existing = draft.id !== null;

  const { activeYear, data: years } = useActiveYear();
  const groups = useGroups();
  const subjects = useSubjects();
  const choices = useMemo(() => {
    const ofYear = (groups.data ?? []).filter((group) => !activeYear || group.academicYearId === activeYear.id);
    return {
      classes: ofYear.filter((group) => group.kind !== "TEACHING_GROUP"),
      teaching: ofYear.filter((group) => group.kind === "TEACHING_GROUP"),
    };
  }, [groups.data, activeYear]);
  // The chosen group's own läsår bounds the date. A task, or a lesson, of another year than the active one keeps its group in the list.
  const chosen = (groups.data ?? []).find((group) => group.id === form.groupId);
  const year = years?.find((one) => one.id === chosen?.academicYearId) ?? activeYear;
  const outside = chosen && activeYear && chosen.academicYearId !== activeYear.id ? chosen : null;
  const today = todayAt(useProfile().school?.timezone ?? "Europe/Stockholm");
  // The gateway asks about the date only when it is new or moved: a past task keeps its own.
  const earliest = year && year.startDate > today ? year.startDate : today;
  const past = isDay(form.date) && form.date < today && form.date !== draft.date;

  const set = (change: Partial<ComingDraft>) => setForm((current) => ({ ...current, ...change }));
  const title = cleanText(form.title.replace(/[\r\n]+/g, " "));
  const titleTooLong = textLength(form.title) > COMING_TITLE_MAX;
  const detailsTooLong = textLength(form.details) > COMING_DETAILS_MAX;
  const missing = {
    group: form.groupId === "",
    subject: form.subjectId === "",
    date: !isDay(form.date),
    title: title === null,
  };
  const invalid = missing.group || missing.subject || missing.date || past || missing.title || titleTooLong || detailsTooLong;
  // What the reader has changed and not saved: the button that calls a task off saves it too, and says so.
  const edited = form.kind !== draft.kind || form.title !== draft.title || form.details !== draft.details || form.date !== draft.date;

  const advice = useComingAdvice(
    open && form.groupId !== "" && form.subjectId !== "" && isDay(form.date)
      ? { groupId: form.groupId, subjectId: form.subjectId, date: form.date, taskId: draft.id }
      : null,
  );

  const fail = (error: unknown) => {
    if (error instanceof ApiError && error.code === "COMING_TASK_STALE") {
      setStale(true);
      return;
    }
    toast.error(apiErrorText(error, tCommon));
  };

  const write = async (next: ComingDraft, done: string) => {
    if (save.isPending) return;
    try {
      await save.mutateAsync({ ...next, title: title ?? next.title, details: cleanText(next.details) ?? "" });
      toast.success(done);
      onOpenChange(false);
    } catch (error) {
      fail(error);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (invalid) return;
    void write(form, existing ? t("saved") : t("added"));
  };

  const confirmRemove = async () => {
    if (draft.id === null) return;
    try {
      await remove.mutateAsync(draft.id);
      toast.success(t("removed"));
      setRemoving(false);
      onOpenChange(false);
    } catch (error) {
      setRemoving(false);
      fail(error);
    }
  };

  const busy = save.isPending || remove.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{existing ? t("editTitle") : t("addTitle")}</DialogTitle>
          <DialogDescription>{t("readByFamilies")}</DialogDescription>
        </DialogHeader>
        {lessonGroups ? <Notice role={null}>{t("severalGroups", { groups: lessonGroups.join(", ") })}</Notice> : null}
        <form id={`${ids}-form`} className="space-y-4" onSubmit={submit} noValidate>
          <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
            <FormField id={`${ids}-group`} label={t("group")} error={attempted && missing.group ? t("chooseGroup") : undefined}>
              <NativeSelect value={form.groupId} disabled={existing} onChange={(event) => set({ groupId: event.target.value })}>
                <option value="">{t("chooseGroup")}</option>
                {outside ? <option value={outside.id}>{outside.name}</option> : null}
                {choices.classes.length > 0 ? (
                  <optgroup label={t("classes")}>
                    {choices.classes.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {choices.teaching.length > 0 ? (
                  <optgroup label={t("teachingGroups")}>
                    {choices.teaching.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </NativeSelect>
            </FormField>
            <FormField id={`${ids}-subject`} label={t("subject")} error={attempted && missing.subject ? t("chooseSubject") : undefined}>
              <NativeSelect value={form.subjectId} disabled={existing} onChange={(event) => set({ subjectId: event.target.value })}>
                <option value="">{t("chooseSubject")}</option>
                {(subjects.data ?? []).map((subject) => (
                  <option key={subject.id} value={subject.id}>
                    {subject.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField id={`${ids}-kind`} label={t("kind")}>
              <NativeSelect value={form.kind} onChange={(event) => set({ kind: event.target.value as ComingKind })}>
                <option value="EXAM">{t("type.EXAM")}</option>
                <option value="HAND_IN">{t("type.HAND_IN")}</option>
              </NativeSelect>
            </FormField>
            <FormField id={`${ids}-date`} label={t("date")} error={past ? t("pastDate") : attempted && missing.date ? t("chooseDate") : undefined}>
              <DateField id={`${ids}-date`} label={t("date")} value={form.date} min={earliest} max={year?.endDate} onChange={(date) => set({ date })} />
            </FormField>
          </div>
          <FormField
            id={`${ids}-title`}
            label={t("titleField")}
            hint={t("titleHint", { max: COMING_TITLE_MAX })}
            error={titleTooLong ? t("tooLong", { max: COMING_TITLE_MAX }) : attempted && missing.title ? t("writeTitle") : undefined}
          >
            <Input value={form.title} autoComplete="off" onChange={(event) => set({ title: event.target.value })} />
          </FormField>
          <FormField
            id={`${ids}-details`}
            label={t("details")}
            optional
            hint={t("detailsHint", { max: COMING_DETAILS_MAX })}
            error={detailsTooLong ? t("tooLong", { max: COMING_DETAILS_MAX }) : undefined}
          >
            <Textarea rows={4} value={form.details} onChange={(event) => set({ details: event.target.value })} />
          </FormField>
          {/* Mounted before it has anything to say, so that what arrives is announced. */}
          <div role="status" className="space-y-2">
            {stale ? (
              <Notice tone="warning" role={null} title={t("stale")}>
                {t("staleHint")}
              </Notice>
            ) : null}
            {advice.data?.mayWrite === false ? (
              <Notice tone="warning" role={null}>
                {t("notYours")}
              </Notice>
            ) : null}
            {advice.data?.plannedExams?.length ? (
              <Notice tone="warning" role={null}>
                {t("alreadyLaid", { exams: advice.data.plannedExams.map((exam) => `${exam.name} ${exam.start}–${exam.end}`).join(", ") })}
              </Notice>
            ) : null}
            {advice.data?.warning ? <WarningNotice warning={advice.data.warning} /> : null}
            {advice.data?.noLesson ? <Notice role={null}>{t("noLesson")}</Notice> : null}
          </div>
        </form>
        {/* The buttons may break their line: at 320 px with twice the text size the long ones are wider than the dialog. */}
        <DialogFooter className="flex-wrap gap-2 [&>button]:h-auto [&>button]:min-h-9 [&>button]:whitespace-normal">
          {existing && form.mayRemove ? (
            <Button type="button" variant="ghost" className="sm:mr-auto" disabled={busy} onClick={() => setRemoving(true)}>
              {t("remove")}
            </Button>
          ) : null}
          {existing ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy || invalid}
              onClick={() => void write({ ...form, cancelled: !draft.cancelled }, draft.cancelled ? t("restored") : t("calledOff"))}
            >
              {draft.cancelled ? t("restore") : edited ? t("saveAndCallOff") : t("callOff")}
            </Button>
          ) : null}
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" form={`${ids}-form`} disabled={busy}>
            {save.isPending ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
            {existing ? t("save") : t("add")}
          </Button>
        </DialogFooter>
      </DialogContent>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t("removeTitle")}
        description={t("removeHint")}
        confirmLabel={t("remove")}
        loading={remove.isPending}
        onConfirm={() => void confirmRemove()}
      />
    </Dialog>
  );
}

/** How many of the group's pupils would be over the school's limit that week, and what the week already holds for them. No names. */
function WarningNotice({ warning }: { warning: ComingWarning }) {
  const t = useTranslations("coming");
  const locale = useLocale();
  const day = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <Notice
      tone="warning"
      role={null}
      title={t("warningTitle", { pupils: warning.pupils, most: warning.most, week: weekNumberOfDay(warning.week.from) })}
    >
      <p>{t("warningLimit", { limit: warning.limit })}</p>
      {warning.items.length > 0 ? (
        <ul className="mt-1 list-disc pl-4">
          {warning.items.map((item, index) => (
            <li key={index}>
              {day.format(new Date(`${item.date}T12:00:00Z`))} · {item.subject} {item.group}: {item.title}
            </li>
          ))}
        </ul>
      ) : null}
    </Notice>
  );
}
