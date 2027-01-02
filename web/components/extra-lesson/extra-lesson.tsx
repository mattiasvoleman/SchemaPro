"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarPlus, Loader2 } from "lucide-react";
import { apiErrorText } from "@/lib/api-error-text";
import { endAfter, isClock } from "@/lib/day-move";
import { useAddExtraLesson, useExtraLessonPreview, useRemoveExtraLesson, type ExtraLessonWanted } from "@/lib/extra-lesson";
import { useAcademicYears, useGroups, usePeople, useRooms, useSubjects } from "@/lib/queries";
import { teachesLike } from "@/lib/teaching-staff";
import { stopText } from "@/components/day-move/stop-text";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

// Sentinel for "none": Radix Select forbids an empty item value.
const NONE = "__none__";

/** What Dagsplanering asks for: a new lesson, or a row's extra lesson taken away. */
export type ExtraLessonTarget = "add" | { id: string; name: string; cancelled: boolean };

/**
 * Lägg till lektion and Ta bort (G6): a lesson the grundschema does not have, on one date. The page fetches this on the first click; it reads the school's lists itself,
 * which the page has already asked for.
 */
export function ExtraLesson({ target, date, onClose, onAdded }: { target: ExtraLessonTarget; date: string; onClose: () => void; onAdded: (date: string) => void }) {
  return target === "add" ? <AddDialog date={date} onClose={onClose} onAdded={onAdded} /> : <RemoveDialog lesson={target} onClose={onClose} />;
}

function RemoveDialog({ lesson, onClose }: { lesson: { id: string; name: string; cancelled: boolean }; onClose: () => void }) {
  const t = useTranslations("extraLesson");
  const tCommon = useTranslations("common");
  const remove = useRemoveExtraLesson();
  const confirm = async () => {
    try {
      await remove.mutateAsync(lesson.id);
      toast.success(t("removed"));
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
    onClose();
  };
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("removeTitle")}
      description={t(lesson.cancelled ? "removeBodyCancelled" : "removeBody", { lesson: lesson.name })}
      confirmLabel={t("remove")}
      loading={remove.isPending}
      onConfirm={() => void confirm()}
    />
  );
}

function AddDialog({ date, onClose, onAdded }: { date: string; onClose: () => void; onAdded: (date: string) => void }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-lg">
        <AddForm initialDate={date} onClose={onClose} onAdded={onAdded} />
      </DialogContent>
    </Dialog>
  );
}

function AddForm({ initialDate, onClose, onAdded }: { initialDate: string; onClose: () => void; onAdded: (date: string) => void }) {
  const t = useTranslations("extraLesson");
  const tDay = useTranslations("dayMove");
  const tCommon = useTranslations("common");
  const client = useQueryClient();
  const years = useAcademicYears();
  const subjects = useSubjects();
  const groups = useGroups();
  const rooms = useRooms();
  const people = usePeople();

  const [date, setDate] = useState(initialDate);
  const [subjectId, setSubject] = useState("");
  const [groupId, setGroup] = useState("");
  const [teacherId, setTeacher] = useState("");
  const [coTeacherId, setCoTeacher] = useState(NONE);
  const [room, setRoom] = useState(NONE);
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [reason, setReason] = useState("");

  // The groups are a läsår's: the one the date lies in. A group chosen for another year is not sent.
  const year = years.data?.find((one) => one.startDate <= date && date <= one.endDate);
  const ofYear = (groups.data ?? []).filter((group) => group.academicYearId === year?.id);
  const group = ofYear.some((one) => one.id === groupId) ? groupId : "";
  const teachers = (people.data ?? []).filter((person) => teachesLike(person) && person.isActive);

  const filled = isClock(startTime) && isClock(endTime);
  const backwards = filled && endTime <= startTime;
  const wanted: ExtraLessonWanted | null =
    subjectId && group && teacherId && date && filled && !backwards
      ? {
          subjectId,
          studentGroupId: group,
          teacherId,
          ...(coTeacherId === NONE || coTeacherId === teacherId ? {} : { coTeacherId }),
          roomId: room === NONE ? null : room,
          date,
          startTime,
          endTime,
        }
      : null;

  const preview = useExtraLessonPreview(wanted);
  const add = useAddExtraLesson();
  const verdict = wanted ? preview.data : undefined;
  const rules = verdict?.rules ?? [];
  const ready = verdict !== undefined && !preview.isFetching && verdict.stops.length === 0;

  const submit = async () => {
    if (!wanted || !ready || add.isPending) return;
    try {
      await add.mutateAsync({ ...wanted, ...(reason.trim() ? { reason: reason.trim() } : {}), ...(rules.length > 0 ? { accept: rules } : {}) });
      toast.success(t("added"));
      onAdded(wanted.date);
      onClose();
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
      // Whatever refused it, the answer on the screen is no longer the answer.
      await client.invalidateQueries({ queryKey: ["extraLesson"] });
    }
  };

  const select = (id: string, label: string, value: string, set: (value: string) => void, options: ReadonlyArray<{ id: string; name: string }>, none?: string, optional = false) => (
    <FormField id={id} label={label} optional={optional}>
      {(control) => (
        <Select value={value} onValueChange={set}>
          <SelectTrigger {...control}>
            <SelectValue placeholder={t("choose")} />
          </SelectTrigger>
          <SelectContent>
            {none ? <SelectItem value={NONE}>{none}</SelectItem> : null}
            {options.map((one) => (
              <SelectItem key={one.id} value={one.id}>
                {one.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </FormField>
  );
  const named = (person: { id: string; firstName: string; lastName: string }) => ({ id: person.id, name: `${person.firstName} ${person.lastName}` });

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>

      <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
        {select("extra-lesson-subject", tCommon("subject"), subjectId, setSubject, subjects.data ?? [])}
        {select("extra-lesson-group", tCommon("group"), group, setGroup, ofYear)}
        {select("extra-lesson-teacher", tCommon("teacher"), teacherId, setTeacher, teachers.map(named))}
        {select("extra-lesson-co-teacher", t("coTeacher"), coTeacherId, setCoTeacher, teachers.filter((one) => one.id !== teacherId).map(named), t("noCoTeacher"), true)}
        <FormField id="extra-lesson-date" label={tCommon("date")}>
          {(control) => <DateField {...control} label={tCommon("date")} value={date} onChange={(value) => value && setDate(value)} />}
        </FormField>
        {select("extra-lesson-room", tCommon("room"), room, setRoom, rooms.data ?? [], t("noRoom"))}
        <FormField id="extra-lesson-start" label={t("start")}>
          {(control) => (
            <Input
              {...control}
              type="time"
              value={startTime}
              onChange={(event) => {
                const next = event.target.value;
                setStartTime(next);
                // The length that was chosen follows the start; an hour before one is.
                if (isClock(next)) setEndTime(endAfter(next, filled && !backwards ? { startTime, endTime } : { startTime: "00:00", endTime: "01:00" }));
              }}
            />
          )}
        </FormField>
        <FormField id="extra-lesson-end" label={t("end")} error={backwards ? tDay("endBeforeStart") : undefined}>
          {(control) => <Input {...control} type="time" value={endTime} onChange={(event) => setEndTime(event.target.value)} />}
        </FormField>
        <FormField id="extra-lesson-reason" label={t("reason")} hint={t("reasonHint")} optional className="sm:col-span-2">
          <Input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
        </FormField>
      </div>

      {years.isSuccess && !year ? <p className="text-sm text-muted-foreground">{t("noYear")}</p> : null}

      {/* Live and always there, so that what comes in it is read out; the notices inside have no role of their own. */}
      <div aria-live="polite" aria-busy={wanted !== null && preview.isFetching} className="space-y-3">
        {wanted === null ? null : preview.isError ? (
          <Notice tone="destructive" role={null}>
            {apiErrorText(preview.error, tCommon)}
          </Notice>
        ) : !verdict ? (
          <p className="text-sm text-muted-foreground">{t("checking")}</p>
        ) : (
          <>
            {verdict.stops.length > 0 ? (
              <Notice tone="destructive" role={null} title={t("stopsTitle")}>
                <ul className="list-disc pl-4">
                  {verdict.stops.map((stop, index) => (
                    <li key={index}>{stopText(tDay, stop)}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            {rules.length > 0 ? (
              <Notice tone="warning" role={null} title={t("rulesTitle")}>
                <ul className="list-disc pl-4">
                  {rules.map((rule) => (
                    <li key={rule}>{tDay(`rule.${rule}`)}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            {verdict.notices.length > 0 ? (
              <Notice role={null} title={tDay("noticesTitle")}>
                <ul className="list-disc pl-4">
                  {verdict.notices.map((notice) => (
                    <li key={notice}>{tDay(`notice.${notice}`)}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            {verdict.stops.length === 0 && rules.length === 0 ? <p className="text-sm text-muted-foreground">{tDay("free")}</p> : null}
          </>
        )}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {tCommon("cancel")}
        </Button>
        <Button onClick={() => void submit()} disabled={!ready || add.isPending} data-writes="DRIFT">
          {add.isPending ? <Loader2 className="animate-spin" /> : <CalendarPlus />}
          {t(rules.length > 0 ? "addAnyway" : "add")}
        </Button>
      </DialogFooter>
    </>
  );
}
