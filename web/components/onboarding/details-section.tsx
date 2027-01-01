"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { keepFocus, useAccess, useLeaveGuard } from "@/components/onboarding/access";
import { dayIsOutside, RemovedPlans, removedByClassChange, tomorrow, WhenChoice, type When } from "@/components/people/planned-change-notes";
import { ProtectedIdentity } from "@/components/people/protected-identity";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiErrorText } from "@/lib/api-error-text";
import { useSaved } from "@/lib/pupil-onboarding-queries";
import { SECTIONS, type PupilOnboarding } from "@/lib/pupil-onboarding";
import { usePupilChangeWrites, type PupilChange } from "@/lib/pupil-change-queries";
import { useAcademicYears, useCrudMutations, useGroups } from "@/lib/queries";
import { homeClassOptions, laterYearIds } from "@/lib/year-scope";

const NO_CLASS = "__none__";

interface Draft {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  classId: string;
}

const EMPTY: Draft = { firstName: "", lastName: "", email: "", phone: "", classId: NO_CLASS };

function draftOf(data: PupilOnboarding): Draft {
  return {
    firstName: data.pupil.firstName,
    lastName: data.pupil.lastName,
    email: data.pupil.email ?? "",
    phone: data.pupil.phone ?? "",
    classId: data.placement?.classId ?? NO_CLASS,
  };
}

/** A calendar day, written out: no zone to shift it. */
function useDay() {
  const locale = useLocale();
  return (day: string) =>
    new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day.slice(0, 10)}T00:00:00Z`));
}

/**
 * Uppgifter och klass. With no `data` it is the new pupil's form: saving makes the person, and `onCreated` is given the id
 * the page goes on with. With `data` it changes that person. Skyddad identitet stands under the fields, as on Personer.
 */
export function DetailsSection({ data, onCreated }: { data: PupilOnboarding | null; onCreated: (id: string) => void }) {
  const t = useTranslations("pupilOnboarding");
  const tPeople = useTranslations("people");
  const tChanges = useTranslations("pupilChanges");
  const tCommon = useTranslations("common");
  const { writes, writersOf, decides } = useAccess();
  const day = useDay();
  const years = useAcademicYears().data;
  const groups = useGroups().data;
  const saved = useSaved();
  const mutations = useCrudMutations<Record<string, unknown>>("/api/v1/users", [["people"]]);
  // Only what the reader has changed: every other field shows what the register holds, follows it when somebody else changes
  // it, and is not sent.
  const [draft, setDraft] = useState<Partial<Draft>>({});
  // A first day ahead, for a pupil who is in no class: now, or on a day.
  const [when, setWhen] = useState<When>("now");
  const [startDay, setStartDay] = useState("");
  const { plan } = usePupilChangeWrites();

  const stored = data ? draftOf(data) : EMPTY;
  const value = { ...stored, ...draft };
  const set = (part: Partial<Draft>) => setDraft({ ...draft, ...part });
  const activeYearId = years?.find((year) => year.isActive)?.id ?? null;
  const options = homeClassOptions(groups, years, activeYearId, data?.placement?.classId ?? null);
  const chosenYear = years?.find((year) => year.id === groups?.find((group) => group.id === value.classId)?.academicYearId);
  const chosenLater = chosenYear !== undefined && laterYearIds(years, activeYearId).has(chosenYear.id);
  // For the class the register holds, the gateway says whether it has started; for one only chosen here, its läsår does.
  const unchanged = data !== null && value.classId === (data.placement?.classId ?? NO_CLASS);
  const startsOn = unchanged ? (data.placement?.starts ?? null) : chosenLater ? chosenYear.startDate : null;
  const pending = mutations.create.isPending || mutations.update.isPending || plan.isPending;
  const activeYear = years?.find((year) => year.id === activeYearId);
  const inNoClass = data === null || (data.placement === null && data.pupil.isActive);
  const canWait = inNoClass && value.classId !== NO_CLASS && chosenYear !== undefined && chosenYear.id === activeYearId;
  const plansStart = canWait && when === "date" && startDay !== "";
  const dayMissing = canWait && when === "date" && startDay === "";
  // Said before anything is made: the gateway's refusal would come after a new pupil is saved.
  const dayOutside = plansStart && dayIsOutside(startDay, activeYear?.endDate.slice(0, 10));
  // The planned start as it stands, and whether this save takes it away (the database does the taking).
  const planned: PupilChange[] = data?.start
    ? [{ id: "start", kind: "START", date: data.start.date, studentGroup: { id: data.start.classId, name: data.start.className }, refusedCode: null }]
    : [];
  const removedPlans = plansStart
    ? planned
    : removedByClassChange(planned, {
        from: data?.placement?.classId ?? null,
        to: value.classId === NO_CLASS ? null : value.classId,
        groups: groups ?? [],
        activeYearId,
        today: new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" }),
      });
  const complete = value.firstName.trim() !== "" && value.lastName.trim() !== "";
  const invited = data !== null && data.pupil.invitedAt !== null;

  const email = value.email.trim();
  const body = {
    firstName: value.firstName.trim(),
    lastName: value.lastName.trim(),
    phone: value.phone.trim() || null,
    // With a first day ahead the pupil is in no class until it.
    studentGroupId: value.classId === NO_CLASS || plansStart ? null : value.classId,
  };
  // What a save of somebody already made sends: the fields the reader changed to something the register does not hold.
  const changes: Partial<typeof body> & { email?: string } = {};
  if (data !== null) {
    if (draft.firstName !== undefined && body.firstName !== stored.firstName) changes.firstName = body.firstName;
    if (draft.lastName !== undefined && body.lastName !== stored.lastName) changes.lastName = body.lastName;
    if (draft.phone !== undefined && body.phone !== (data.pupil.phone ?? null)) changes.phone = body.phone;
    if (draft.classId !== undefined && value.classId !== stored.classId && !plansStart) changes.studentGroupId = body.studentGroupId;
    if (draft.email !== undefined && email !== "" && email !== stored.email) changes.email = email;
  }
  // The gateway takes a new address and removes none: an emptied field is said at the field, and nothing is saved.
  const emptied = data !== null && !invited && data.pupil.email !== null && draft.email !== undefined && email === "";
  const dirty =
    data === null
      ? [value.firstName, value.lastName, value.email, value.phone].some((field) => field.trim() !== "") || value.classId !== NO_CLASS
      : Object.keys(changes).length > 0 || emptied || plansStart;
  useLeaveGuard(writes("PERSONAL") && dirty, t("leave"));

  const save = async () => {
    if (pending || !complete || emptied || dayMissing || dayOutside || (data !== null && !dirty)) return;
    const planStart = async (studentId: string) => {
      await plan.mutateAsync({ studentId, kind: "START", date: startDay, studentGroupId: value.classId });
      toast.success(tPeople("startPlanned", { date: day(startDay) }));
    };
    try {
      if (data === null) {
        // No invitation from here: that is the last section's, and only on a press.
        const created = (await mutations.create.mutateAsync({ ...body, role: "STUDENT", email: email || null, sendInvitation: false })) as { id: string };
        toast.success(tCommon("created"));
        if (plansStart) {
          // The pupil is saved whatever the plan answers, and the page goes on with them.
          await planStart(created.id).catch((error: unknown) => toast.error(tPeople("startNotPlanned", { reason: apiErrorText(error, tCommon) })));
        }
        onCreated(created.id);
      } else {
        // The plan first: a day or a class it refuses leaves everything unsaved.
        if (plansStart) await planStart(data.pupil.id);
        if (Object.keys(changes).length > 0) {
          await mutations.update.mutateAsync({ id: data.pupil.id, ...changes });
          toast.success(tCommon("updated"));
        }
      }
      setDraft({});
      setWhen("now");
      setStartDay("");
      await saved();
      keepFocus(SECTIONS.details);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const plannedText = data?.start ? t(data.start.overdue ? "startOverdue" : "startsPlanned", { className: data.start.className, date: day(data.start.date) }) : null;
  const startText =
    value.classId === NO_CLASS ? plannedText : canWait && when === "date" ? null : startsOn ? t("startsLater", { date: day(startsOn) }) : t("startsNow");

  return (
    <SectionCard id={SECTIONS.details} tabIndex={-1} className="scroll-mt-20" title={t("detailsTitle")}>
      {writes("PERSONAL") ? (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
            <FormField id="pupil-first" label={tPeople("firstName")}>
              <Input autoComplete="off" value={value.firstName} onChange={(e) => set({ firstName: e.target.value })} />
            </FormField>
            <FormField id="pupil-last" label={tPeople("lastName")}>
              <Input autoComplete="off" value={value.lastName} onChange={(e) => set({ lastName: e.target.value })} />
            </FormField>
            <FormField
              id="pupil-email"
              label={tPeople("email")}
              optional
              hint={invited ? t("emailFixed") : tPeople("emailOptionalHint")}
              error={emptied ? t("emailKept") : undefined}
            >
              <Input type="email" autoComplete="off" value={value.email} disabled={invited} onChange={(e) => set({ email: e.target.value })} />
            </FormField>
            <FormField id="pupil-phone" label={tPeople("phone")} optional>
              <Input autoComplete="off" value={value.phone} onChange={(e) => set({ phone: e.target.value })} />
            </FormField>
            <FormField id="pupil-class" label={tPeople("class")} hint={startText ?? undefined}>
              {(control) => (
                // Radix reports "" when the value has no item (a class this page has not read yet): that is no choice.
                <Select value={value.classId} onValueChange={(classId) => classId !== "" && set({ classId })}>
                  <SelectTrigger {...control}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_CLASS}>{tCommon("none")}</SelectItem>
                    {options.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
          </div>
          {canWait ? (
            <div className="space-y-2">
              <WhenChoice id="pupil-class" value={when} onChange={setWhen} />
              {when === "date" ? (
                <FormField id="pupil-start" label={tPeople("startDate")} hint={dayMissing ? tChanges("dayMissing") : tPeople("startDateHint")} error={dayOutside ? tChanges("dayOutside") : undefined}>
                  <DateField
                    id="pupil-start"
                    label={tPeople("startDate")}
                    min={tomorrow()}
                    max={activeYear?.endDate.slice(0, 10)}
                    value={startDay}
                    onChange={setStartDay}
                  />
                </FormField>
              ) : null}
            </div>
          ) : null}
          <RemovedPlans changes={removedPlans} />
          <Button
            type="submit"
            aria-disabled={pending || undefined}
            aria-busy={pending}
            disabled={!complete || emptied || dayMissing || dayOutside || (data !== null && !dirty)}
          >
            {data === null ? t(plansStart ? "createAndPlanStart" : "create") : t(plansStart ? "saveAndPlanStart" : "saveDetails")}
          </Button>
        </form>
      ) : data === null ? (
        <p className="text-sm">{t("onlyPersonalAdds", { writers: writersOf("PERSONAL") })}</p>
      ) : (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{t("name")}</dt>
            <dd>{`${data.pupil.firstName} ${data.pupil.lastName}`}</dd>
            <dt className="text-muted-foreground">{tPeople("email")}</dt>
            <dd className="[overflow-wrap:anywhere]">{data.pupil.email ?? t("noAddress")}</dd>
            <dt className="text-muted-foreground">{tPeople("phone")}</dt>
            <dd>{data.pupil.phone ?? tCommon("none")}</dd>
            <dt className="text-muted-foreground">{tPeople("class")}</dt>
            <dd>
              {data.placement ? data.placement.className : tCommon("none")}
              {startText && (data.placement || data.start) ? <span className="block text-muted-foreground">{startText}</span> : null}
            </dd>
          </dl>
          <p className="text-sm text-muted-foreground">{t("changedBy", { writers: writersOf("PERSONAL") })}</p>
        </>
      )}
      {data ? <ProtectedIdentity userId={data.pupil.id} writes={writes("PERSONAL")} decides={decides} /> : null}
    </SectionCard>
  );
}
