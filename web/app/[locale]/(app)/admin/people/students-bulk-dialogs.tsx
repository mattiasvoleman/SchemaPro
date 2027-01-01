"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { BulkDeleteDialog, BulkEditDialog, BulkSelectField, type DeleteLines } from "@/components/bulk/bulk-dialogs";
import { RemovedPlans, tomorrow, WhenChoice, type When } from "@/components/people/planned-change-notes";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Notice } from "@/components/ui/notice";
import { NativeSelect } from "@/components/ui/native-select";
import { apiErrorText } from "@/lib/api-error-text";
import { useBulkActions, type BulkResult, type BulkUpdateBody, type StudentRemovalConsequences } from "@/lib/bulk-api";
import { usePupilChanges, usePupilChangeWrites } from "@/lib/pupil-change-queries";
import { formatDay } from "@/lib/staffing-day";
import type { AcademicYear, Person, StudentGroup } from "@/lib/types";
import { homeClassOptions, nextYearOf } from "@/lib/year-scope";

/*
 * Massåtgärder on Personer, for pupils: the shared dialogs
 * (components/bulk/bulk-dialogs.tsx) with the pupils' calls, fields and
 * consequences. Fetched on the first click of Redigera or Ta bort. One pupil's
 * row comes here too (PupilDialog): Ta bort counts as for several, and Avsluta
 * and Börja igen are for a pupil who leaves or returns.
 *
 * THE FIELDS. The class, for a group of pupils moving at once (a new
 * pupil intake, a class split across two), from the active läsår's classes as
 * the person form offers them; and the status, for the pupils who have left:
 * an inactive pupil keeps their history where a deleted one takes it along.
 * A pupil's årskurs is their class's, so it is no field of the pupil. Names,
 * e-mail and phone are each pupil's own.
 */

export type BulkMode = "edit" | "delete";

/** Body of POST /users/students/bulk-update: each field only when chosen. */
export interface StudentChanges {
  studentGroupId?: string | null;
  isActive?: boolean;
}

/** The dialog's change: with `from` the class is planned from that day (POST /pupil-changes/bulk) instead of set now. */
type Edit = StudentChanges & { from?: string };

/** What a planned move of several answers besides (pupil-changes.service planMoves). */
interface MoveConsequences {
  plannedChanges?: number;
  alreadyThere?: number;
  keptChanges?: number;
}

/** What a bulk pupil write makes stale: as a pupil's edit or delete one at a time, and the guardian links a delete takes. */
export const STUDENT_BULK_KEYS = [
  ["people"],
  ["groupMemberships"],
  ["groupMembers"],
  ["lessonRoster"],
  ["studentGuardians"],
  // A class or a status changed by hand removes what was waiting (the database does it).
  ["pupilChanges"],
] as const;

const NONE = "__none__";
const ACTIVE = "active";
const INACTIVE = "inactive";

function sharedOf<T>(rows: T[], valueOf: (row: T) => string): string | null {
  const values = new Set(rows.map(valueOf));
  return values.size === 1 ? [...values][0]! : null;
}

export function StudentsBulkDialogs({
  mode,
  ids,
  people,
  groups,
  years,
  activeYearId,
  onClose,
  onDeleted,
}: {
  mode: BulkMode;
  /** The ticked pupils. */
  ids: string[];
  people: Person[];
  groups: StudentGroup[];
  years: AcademicYear[];
  activeYearId: string | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const t = useTranslations("bulk");
  const { remove, update } = useBulkActions<StudentChanges, StudentRemovalConsequences>(
    "/api/v1/users/students",
    STUDENT_BULK_KEYS,
  );
  const byId = useMemo(() => new Map(people.map((person) => [person.id, person])), [people]);
  const nameOf = (id: string) => {
    const person = byId.get(id);
    return person ? `${person.firstName} ${person.lastName}` : "…";
  };

  if (mode === "delete") {
    return (
      <BulkDeleteDialog
        entity="students"
        ids={ids}
        nameOf={nameOf}
        remove={remove.mutateAsync}
        describe={(consequences) => describeStudentRemoval(t, consequences)}
        onClose={onClose}
        onDeleted={(count) => {
          toast.success(t("deleted", { count }));
          onDeleted();
        }}
      />
    );
  }
  return (
    <StudentsEditDialog
      ids={ids}
      rows={ids.map((id) => byId.get(id)).filter((person): person is Person => person !== undefined)}
      groups={groups}
      years={years}
      activeYearId={activeYearId}
      nameOf={nameOf}
      update={update.mutateAsync}
      onClose={onClose}
    />
  );
}

/**
 * The lines the delete dialog shows for the pupils' consequences; a count of
 * 0 says nothing. What an administrator reads is counted, by name or in
 * otherRows and otherLinks (STUDENT_KEYS in src/common/removal-inventory.ts).
 * The pupils' own accounts (notices, settings, devices, calendar feeds) are
 * read by no administrator, so they are named without a number, always, and
 * the list is never said to be all there is.
 *
 * `one` is the row's own dialog: the note that points to Redigera is about
 * the ticked rows (the row's Redigera has no status), and this dialog offers
 * Avsluta i stället itself.
 */
export function describeStudentRemoval(
  t: (key: string, values?: Record<string, number>) => string,
  consequences: StudentRemovalConsequences,
  { one = false }: { one?: boolean } = {},
): DeleteLines {
  const lines = (keys: (keyof StudentRemovalConsequences)[]) =>
    keys.filter((key) => consequences[key] > 0).map((key) => t(`studentConsequences.${key}`, { count: consequences[key] }));
  return {
    goes: [
      ...lines([
        "memberships",
        "enrolments",
        "lessonParticipations",
        "guardianLinks",
        "absenceReports",
        "leaveRequests",
        "attendanceMarks",
        "teachingTimeStatements",
        "logins",
        "otherRows",
      ]),
      t("studentConsequences.accounts"),
    ],
    loses: lines(["otherLinks"]),
    notes: [
      ...(consequences.fromSource > 0 ? [t("fromSource", { count: consequences.fromSource })] : []),
      ...(one ? [] : [t("studentConsequences.deactivateInstead")]),
    ],
    exhaustive: false,
  };
}

function StudentsEditDialog({
  ids,
  rows,
  groups,
  years,
  activeYearId,
  nameOf,
  update,
  onClose,
}: {
  ids: string[];
  rows: Person[];
  groups: StudentGroup[];
  years: AcademicYear[];
  activeYearId: string | null;
  nameOf: (id: string) => string;
  update: (body: BulkUpdateBody<StudentChanges>) => Promise<BulkResult<never>>;
  onClose: () => void;
}) {
  const t = useTranslations("bulk");
  const tPeople = useTranslations("people");
  const tChanges = useTranslations("pupilChanges");
  const locale = useLocale();
  const { planMoves } = usePupilChangeWrites();
  const [when, setWhen] = useState<When>("now");
  const [from, setFrom] = useState("");
  const [studentGroup, setStudentGroup] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // For how many of the ticked a planned change goes: asked of a dry run, which the database's own rule answers.
  const [lose, setLose] = useState<number | "counting" | "unknown">(0);

  const sharedClass = sharedOf(rows, (person) => person.studentGroupId ?? NONE);
  // The active year's classes, as the person form offers them, and the class
  // every ticked pupil is in now when it is another year's: shown as it is.
  const classes = homeClassOptions(groups, years, activeYearId, sharedClass === NONE ? null : sharedClass);
  const followingYear = nextYearOf(years, activeYearId);
  const chosenNextYear = groups.find((group) => group.id === studentGroup)?.academicYearId === followingYear?.id ? followingYear : undefined;
  // A class from a day: a move into a class of the active läsår, with nothing else changed. A day and a status are not
  // chosen together, and a day once chosen is never dropped: where it can no longer apply, nothing is saved until Direkt is.
  const datable = studentGroup !== null && activeYearId !== null && groups.find((group) => group.id === studentGroup)?.academicYearId === activeYearId;
  const planned = when === "date" && datable && status === null;
  const dayStranded = when === "date" && !planned;
  // With Ett datum chosen nothing is saved without a day: an empty field never stands for now.
  const dayMissing = planned && from === "";
  const changes: Edit | null =
    (studentGroup === null && status === null) || dayStranded
      ? null
      : {
          ...(studentGroup !== null ? { studentGroupId: studentGroup === NONE ? null : studentGroup } : {}),
          ...(status !== null ? { isActive: status === ACTIVE } : {}),
          ...(planned && from !== "" ? { from } : {}),
        };
  // The pupils a planned change was written for: one already in the class is left as they are, and with none written the
  // save says so.
  const written = useRef(0);
  const write = async (body: BulkUpdateBody<Edit>) => {
    if (body.changes.from === undefined) return update(body);
    const result = await planMoves.mutateAsync({ ids: body.ids, studentGroupId: body.changes.studentGroupId!, date: body.changes.from, dryRun: body.dryRun });
    if (!body.dryRun) written.current = result.done.length - ((result.consequences as MoveConsequences | undefined)?.alreadyThere ?? 0);
    return result;
  };
  const asks = studentGroup !== null || status === INACTIVE;
  const [kept, setKept] = useState(0);
  const asked = JSON.stringify([changes, planned]);
  useEffect(() => {
    setKept(0);
    if (!asks || changes === null || dayMissing) {
      setLose(0);
      return;
    }
    let stale = false;
    setLose("counting");
    write({ ids, changes, dryRun: true }).then(
      (result) => {
        const consequences = result.consequences as MoveConsequences | undefined;
        if (stale) return;
        setLose(consequences?.plannedChanges ?? 0);
        setKept(consequences?.keptChanges ?? 0);
      },
      () => {
        if (!stale) setLose("unknown");
      },
    );
    return () => {
      stale = true;
    };
    // Asked once for each change chosen: `changes` is built anew at every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  return (
    <BulkEditDialog
      entity="students"
      ids={ids}
      nameOf={nameOf}
      update={write}
      // Not saved before the count is said.
      changes={lose === "counting" || dayMissing ? null : changes}
      saveLabel={planned ? (count, others) => t(others ? "planOthers" : "planCount", { count }) : undefined}
      onClose={onClose}
      onSaved={(count) => {
        if (!planned) toast.success(t("saved", { count }));
        else if (written.current > 0) toast.success(tPeople("classPlanned", { date: formatDay(from, locale) }));
        else toast.info(tPeople("nothingPlanned"));
        onClose();
      }}
    >
      <BulkSelectField
        id="bulk-student-class"
        label={t("studentFields.class")}
        hint={chosenNextYear ? t("studentFields.classHintNextYear", { year: chosenNextYear.name }) : t("studentFields.classHint")}
        options={[
          { value: NONE, label: t("studentFields.classNone") },
          ...classes.map((option) => ({ value: option.id, label: option.label })),
        ]}
        shared={sharedClass}
        value={studentGroup}
        onChange={setStudentGroup}
        count={ids.length}
      />
      {datable || when === "date" ? (
        <div className="space-y-2">
          <WhenChoice id="bulk-student-class" value={when} onChange={setWhen} dateRefused={status !== null ? t("studentFields.dateWithStatus") : undefined} />
          {dayStranded && status === null ? <Notice tone="warning">{t("studentFields.dateWithoutClass")}</Notice> : null}
          {when === "date" ? (
            <FormField id="bulk-class-from" label={tPeople("classFrom")} hint={dayMissing ? tChanges("dayMissing") : tPeople("classFromHint")}>
              <DateField
                id="bulk-class-from"
                label={tPeople("classFrom")}
                min={tomorrow()}
                max={years.find((year) => year.id === activeYearId)?.endDate.slice(0, 10)}
                value={from}
                onChange={setFrom}
              />
            </FormField>
          ) : null}
        </div>
      ) : null}
      <BulkSelectField
        id="bulk-student-status"
        label={t("studentFields.status")}
        hint={t("studentFields.statusHint")}
        options={[
          { value: ACTIVE, label: t("studentFields.active") },
          { value: INACTIVE, label: t("studentFields.inactive") },
        ]}
        shared={sharedOf(rows, (person) => (person.isActive ? ACTIVE : INACTIVE))}
        value={status}
        onChange={setStatus}
        count={ids.length}
        refused={when === "date" && status === null ? t("studentFields.statusWithDate") : undefined}
      />
      {typeof lose === "number" && lose > 0 ? <Notice tone="warning">{t("plannedRemoved", { count: lose })}</Notice> : null}
      {kept > 0 ? <Notice>{t("plannedKept", { count: kept })}</Notice> : null}
      {lose === "unknown" ? <Notice tone="warning">{t("plannedUnknown")}</Notice> : null}
    </BulkEditDialog>
  );
}

export type PupilMode = "delete" | "end" | "return";

/**
 * One pupil's row. A delete asks the same dry run as several pupils'; where the
 * pupil has marks, absence reports or leave requests, ending the pupil's time at
 * the school is offered first. Avsluta takes a last day at school, or none and
 * is made at once; Börja igen is always at once.
 */
export function PupilDialog({
  mode,
  person,
  groups,
  years,
  activeYearId,
  update,
  onMode,
  onClose,
}: {
  mode: PupilMode;
  person: Person;
  groups: StudentGroup[];
  years: AcademicYear[];
  activeYearId: string | null;
  /** The page's one-person write (PATCH /users/:id). */
  update: (body: { id: string; isActive: boolean; studentGroupId?: string | null }) => Promise<unknown>;
  /** Avsluta i stället: the delete's dialog turns into Avsluta's. */
  onMode: (mode: PupilMode) => void;
  onClose: () => void;
}) {
  const t = useTranslations("bulk");
  const tCommon = useTranslations("common");
  const tPeople = useTranslations("people");
  const { remove } = useBulkActions<StudentChanges, StudentRemovalConsequences>("/api/v1/users/students", STUDENT_BULK_KEYS);
  const name = `${person.firstName} ${person.lastName}`;
  const classes = homeClassOptions(groups, years, activeYearId, null);
  // The class the pupil left, where it is still one of this läsår's; otherwise the reader chooses.
  const [chosen, setChosen] = useState(() => classes.find((option) => option.id === person.studentGroupId)?.id ?? "");
  const [saving, setSaving] = useState(false);
  // Avsluta is made now (Direkt) or planned after a last day at school (Ett datum): an empty day never stands for now.
  const [when, setWhen] = useState<When>("now");
  const [lastDay, setLastDay] = useState("");
  const locale = useLocale();
  const { plan } = usePupilChangeWrites();
  const tChanges = useTranslations("pupilChanges");
  // What is waiting for the pupil, which ending them takes away; a new last day takes the place of a waiting one.
  const changes = usePupilChanges(person.id, mode === "end");
  const waiting = changes.data ?? [];
  const removed = when === "date" ? waiting.filter((change) => change.kind === "END") : waiting;
  const dayMissing = mode === "end" && when === "date" && lastDay === "";
  // The row's button that opened this, kept across Avsluta i stället: the second dialog opens as the first one's
  // focused button goes, so DialogContent finds no opener of its own and focus would fall to the page.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  // A saved Avsluta or Börja igen changes the row's buttons once the list is read again, so the one that opened
  // this may be gone then: the row's first button, Redigera, is the one that stays.
  const saved = useRef(false);

  if (mode === "delete") {
    return (
      <BulkDeleteDialog
        entity="students"
        ids={[person.id]}
        nameOf={() => name}
        remove={remove.mutateAsync}
        describe={(consequences) => describeStudentRemoval(t, consequences, { one: true })}
        instead={(consequences) =>
          person.isActive && consequences.attendanceMarks + consequences.absenceReports + consequences.leaveRequests > 0
            ? { label: t("pupil.endInstead"), anyway: t("pupil.deleteAnyway"), onSelect: () => onMode("end") }
            : null
        }
        onClose={onClose}
        onDeleted={(count) => {
          toast.success(t("deleted", { count }));
          onClose();
        }}
      />
    );
  }

  const returning = mode === "return";
  // What follows from the class chosen, under the field.
  const picked = chosen !== "" && chosen !== NONE;
  // A class of next läsår is not in the class lists yet (homeClassOptions offers them, as the person's form does).
  const followingYear = nextYearOf(years, activeYearId);
  const chosenNextYear = groups.find((group) => group.id === chosen)?.academicYearId === followingYear?.id ? followingYear : undefined;
  const chosenSays = [
    classes.length === 0 ? t("pupil.returnNoClasses") : null,
    picked ? (chosenNextYear ? tPeople("nextYearClass", { year: chosenNextYear.name }) : t("pupil.returnListed", { name })) : null,
    chosen !== "" && person.studentGroupId !== null && chosen !== person.studentGroupId ? t("pupil.returnHalves") : null,
  ]
    .filter(Boolean)
    .join(" ");
  const save = async () => {
    setSaving(true);
    try {
      if (returning) {
        await update({ id: person.id, isActive: true, studentGroupId: chosen === NONE ? null : chosen });
        toast.success(t("pupil.returned", { name }));
      } else if (when === "date") {
        await plan.mutateAsync({ studentId: person.id, kind: "END", date: lastDay });
        toast.success(t("pupil.endPlanned", { name, date: formatDay(lastDay, locale) }));
      } else {
        await update({ id: person.id, isActive: false });
        toast.success(t("pupil.ended", { name }));
      }
      saved.current = true;
      onClose();
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        className="max-w-md"
        closeDisabled={saving}
        onCloseAutoFocus={(event) => {
          const target = saved.current ? document.querySelector<HTMLElement>(`[data-person-actions="${person.id}"] button`) : opener;
          if (!target?.isConnected || target === document.body) return;
          event.preventDefault();
          target.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (saving) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (saving) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{returning ? t("pupil.returnTitle", { name }) : t("pupil.endTitle", { name })}</DialogTitle>
          <DialogDescription>{returning ? t("pupil.returnBody", { name }) : t("pupil.endBody", { name })}</DialogDescription>
        </DialogHeader>
        {returning ? (
          <FormField id="pupil-return-class" label={t("studentFields.class")} hint={chosenSays || undefined}>
            <NativeSelect value={chosen} onChange={(e) => setChosen(e.target.value)}>
              <option value="" disabled>
                {t("pupil.chooseClass")}
              </option>
              {classes.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
              <option value={NONE}>{t("studentFields.classNone")}</option>
            </NativeSelect>
          </FormField>
        ) : (
          <div className="space-y-3">
            <WhenChoice id="pupil-end" value={when} onChange={setWhen} />
            {when === "date" ? (
              <FormField id="pupil-last-day" label={t("pupil.lastDay")} hint={dayMissing ? tChanges("dayMissing") : t("pupil.lastDayHint")}>
                <DateField
                  id="pupil-last-day"
                  label={t("pupil.lastDay")}
                  min={new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" })}
                  value={lastDay}
                  onChange={setLastDay}
                />
              </FormField>
            ) : null}
            <RemovedPlans changes={removed} unknown={changes.isError && !changes.data} />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {tCommon("cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={saving || (returning && chosen === "") || dayMissing}>
            {returning ? t("pupil.returnConfirm") : when === "date" ? t("pupil.endPlan") : t("pupil.endConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
