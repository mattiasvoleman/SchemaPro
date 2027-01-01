"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { keepFocus, useAccess } from "@/components/onboarding/access";
import { ProtectedIdentity } from "@/components/people/protected-identity";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiErrorText } from "@/lib/api-error-text";
import { useSaved } from "@/lib/pupil-onboarding-queries";
import { SECTIONS, type PupilOnboarding } from "@/lib/pupil-onboarding";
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
  const tCommon = useTranslations("common");
  const { writes, writersOf, decides } = useAccess();
  const day = useDay();
  const years = useAcademicYears().data;
  const groups = useGroups().data;
  const saved = useSaved();
  const mutations = useCrudMutations<Record<string, unknown>>("/api/v1/users", [["people"]]);
  // null: the form shows what the register holds, and follows it when somebody else changes it.
  const [draft, setDraft] = useState<Draft | null>(null);

  const value = draft ?? (data ? draftOf(data) : EMPTY);
  const set = (part: Partial<Draft>) => setDraft({ ...value, ...part });
  const activeYearId = years?.find((year) => year.isActive)?.id ?? null;
  const options = homeClassOptions(groups, years, activeYearId, data?.placement?.classId ?? null);
  const chosenYear = years?.find((year) => year.id === groups?.find((group) => group.id === value.classId)?.academicYearId);
  const chosenLater = chosenYear !== undefined && laterYearIds(years, activeYearId).has(chosenYear.id);
  // For the class the register holds, the gateway says whether it has started; for one only chosen here, its läsår does.
  const unchanged = data !== null && value.classId === (data.placement?.classId ?? NO_CLASS);
  const startsOn = unchanged ? (data.placement?.starts ?? null) : chosenLater ? chosenYear.startDate : null;
  const pending = mutations.create.isPending || mutations.update.isPending;
  const complete = value.firstName.trim() !== "" && value.lastName.trim() !== "";
  const invited = data !== null && data.pupil.invitedAt !== null;

  const save = async () => {
    if (pending || !complete) return;
    const email = value.email.trim();
    const body = {
      firstName: value.firstName.trim(),
      lastName: value.lastName.trim(),
      phone: value.phone.trim() || null,
      studentGroupId: value.classId === NO_CLASS ? null : value.classId,
    };
    try {
      if (data === null) {
        // No invitation from here: that is the last section's, and only on a press.
        const created = (await mutations.create.mutateAsync({ ...body, role: "STUDENT", email: email || null, sendInvitation: false })) as { id: string };
        toast.success(tCommon("created"));
        onCreated(created.id);
      } else {
        const addressChanged = email !== "" && email !== (data.pupil.email ?? "");
        await mutations.update.mutateAsync({ id: data.pupil.id, ...body, ...(addressChanged ? { email } : {}) });
        toast.success(tCommon("updated"));
      }
      setDraft(null);
      await saved();
      keepFocus(SECTIONS.details);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const startText = value.classId === NO_CLASS ? null : startsOn ? t("startsLater", { date: day(startsOn) }) : t("startsNow");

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
            <FormField id="pupil-email" label={tPeople("email")} optional hint={invited ? t("emailFixed") : tPeople("emailOptionalHint")}>
              <Input type="email" autoComplete="off" value={value.email} disabled={invited} onChange={(e) => set({ email: e.target.value })} />
            </FormField>
            <FormField id="pupil-phone" label={tPeople("phone")} optional>
              <Input autoComplete="off" value={value.phone} onChange={(e) => set({ phone: e.target.value })} />
            </FormField>
            <FormField id="pupil-class" label={tPeople("class")} hint={startText ?? undefined}>
              {(control) => (
                <Select value={value.classId} onValueChange={(classId) => set({ classId })}>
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
          <Button type="submit" aria-disabled={pending || undefined} aria-busy={pending} disabled={!complete}>
            {data === null ? t("create") : t("saveDetails")}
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
              {startText && data.placement ? <span className="block text-muted-foreground">{startText}</span> : null}
            </dd>
          </dl>
          <p className="text-sm text-muted-foreground">{t("changedBy", { writers: writersOf("PERSONAL") })}</p>
        </>
      )}
      {data ? <ProtectedIdentity userId={data.pupil.id} writes={writes("PERSONAL")} decides={decides} /> : null}
    </SectionCard>
  );
}
