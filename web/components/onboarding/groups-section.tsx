"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { keepFocus, useAccess } from "@/components/onboarding/access";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { SectionCard } from "@/components/ui/section-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { useSaved } from "@/lib/pupil-onboarding-queries";
import { SECTIONS, type PupilOnboarding } from "@/lib/pupil-onboarding";
import { useGroups } from "@/lib/queries";

const NO_HALF = "";

/**
 * Halva och grupper of one läsår, which the section always names: the halves of the pupil's class that year, one of them;
 * the teaching groups of the year, any of them. Each change is one row written (PUT or DELETE of that pupil in that group),
 * never the group's whole list. A pupil whose start is still to come is offered no group of the active läsår; one the
 * register has put them in is listed as any other.
 */
export function GroupsSection({ data, onYear }: { data: PupilOnboarding; onYear: (yearId: string) => void }) {
  const t = useTranslations("pupilOnboarding");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { writes, writersOf } = useAccess();
  const groups = useGroups().data;
  const saved = useSaved();
  // null: the choice follows what the register holds.
  const [half, setHalf] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [busy, setBusy] = useState(false);
  // What is chosen belongs to the läsår it was chosen in. The section stays when another is shown, and the focus with it on the year's button.
  const yearId = data.year?.id;
  const [chosenIn, setChosenIn] = useState(yearId);
  if (chosenIn !== yearId) {
    setChosenIn(yearId);
    setHalf(null);
    setAdding("");
  }

  const chosenHalf = half ?? data.halfId ?? NO_HALF;
  // A start whose day has passed unmade counts as none, here as at the gateway.
  const notStarted = !!data.start && !data.start.overdue && data.year?.isActive === true;
  const inGroups = new Set(data.groups.map((group) => group.id));
  const offered = (groups ?? []).filter(
    (group) => group.academicYearId === data.year?.id && group.kind === "TEACHING_GROUP" && group.halfOfId === null && !inGroups.has(group.id),
  );
  // Asked about: a box with the ways in. Too many outside for a question: the division is only said.
  const open = data.divisions.filter((division) => division.asked && !division.member);
  const divided = data.divisions.filter((division) => !division.asked);
  const className = data.yearClass?.name ?? "";
  const list = (names: string[]) => new Intl.ListFormat(locale, { type: "conjunction" }).format(names);

  const member = (groupId: string) => `/api/v1/student-groups/${groupId}/members/${data.pupil.id}`;
  const run = async (write: () => Promise<unknown>, done: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await write();
      toast.success(done);
      setHalf(null);
      setAdding("");
      await saved();
      keepFocus(SECTIONS.groups);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    } finally {
      setBusy(false);
    }
  };

  const addTo = (group: { id: string; name: string }) => run(() => api.put(member(group.id)), t("addedTo", { group: group.name }));

  const saveHalf = () => {
    const name = data.halves.find((entry) => entry.id === chosenHalf)?.name;
    // Into a half is a move out of the other one, which the gateway does; into none is out of the one the pupil is in.
    if (chosenHalf !== NO_HALF) return run(() => api.put(member(chosenHalf)), t("addedTo", { group: name! }));
    return run(() => api.delete(member(data.halfId!)), t("halfRemoved"));
  };

  const write = writes("PLANERING");

  return (
    <SectionCard
      id={SECTIONS.groups}
      tabIndex={-1}
      className="scroll-mt-20"
      title={data.year ? t("groupsTitleOfYear", { year: data.year.name }) : t("groupsTitle")}
    >
      {data.year && data.years.length > 1 ? (
        <div role="group" aria-label={t("yearChoice")} className="flex flex-wrap gap-2">
          {data.years.map((year) => (
            <Button key={year.id} size="sm" variant={year.id === data.year!.id ? "default" : "outline"} aria-pressed={year.id === data.year!.id} onClick={() => onYear(year.id)}>
              {year.name}
            </Button>
          ))}
        </div>
      ) : null}
      {data.year && !data.year.isActive && data.placement?.isActive && data.placement.academicYearId !== data.year.id ? (
        <p className="text-sm">
          {t("classNow", { className: data.placement.className })}{" "}
          {data.classListsRefused
            ? null
            : data.yearClass
              ? t("classOfYear", { year: data.year.name, className: data.yearClass.name })
              : t("noClassOfYear", { year: data.year.name })}
        </p>
      ) : data.year && !data.yearClass && !data.classListsRefused ? (
        <p className="text-sm">{t("noClassOfYear", { year: data.year.name })}</p>
      ) : null}
      {data.classListsRefused && data.year ? <p className="text-sm">{t("classListsRefused", { year: data.year.name })}</p> : null}
      {data.halves.length > 0 ? (
        write ? (
          <fieldset className="space-y-2 text-sm">
            <legend className="font-medium">{t("half", { className })}</legend>
            {[...data.halves, { id: NO_HALF, name: t("noHalf") }].map((entry) => (
              <label key={entry.id} className="flex min-h-6 items-center gap-2">
                <input type="radio" name="pupil-half" value={entry.id} checked={chosenHalf === entry.id} onChange={() => setHalf(entry.id)} />
                {entry.name}
              </label>
            ))}
            <Button size="sm" variant="outline" aria-disabled={busy || undefined} disabled={chosenHalf === (data.halfId ?? NO_HALF)} onClick={() => void saveHalf()}>
              {t("saveHalf")}
            </Button>
          </fieldset>
        ) : (
          <p className="text-sm">
            {t("half", { className })}: {data.halves.find((entry) => entry.id === data.halfId)?.name ?? t("noHalf")}
          </p>
        )
      ) : null}

      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t("teachingGroups")}</h3>
        {notStarted ? <p className="text-sm text-muted-foreground">{t("groupsFromStart")}</p> : null}
        {data.groups.length === 0 ? (
          notStarted ? null : <p className="text-sm text-muted-foreground">{t("noGroups")}</p>
        ) : (
          <ul className="divide-y text-sm">
            {data.groups.map((group) => (
              <li key={group.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{group.name}</span>
                {write ? (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-disabled={busy || undefined}
                    aria-label={t("removeFromName", { group: group.name })}
                    onClick={() => void run(() => api.delete(member(group.id)), t("removedFrom", { group: group.name }))}
                  >
                    {t("removeFrom")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      {open.map((division) => (
        <div key={division.key} className="space-y-2 rounded-md border p-3 text-sm">
          <p>{t("divided", { groups: list(division.groups.map((group) => group.name)) })}</p>
          {write ? (
            <div className="flex flex-wrap gap-2">
              {division.groups.map((group) => (
                <Button key={group.id} variant="outline" size="sm" aria-disabled={busy || undefined} onClick={() => void addTo(group)}>
                  {t("addToName", { group: group.name })}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ))}

      {divided.map((division) => (
        <p key={division.key} className="text-sm text-muted-foreground">
          {t("dividedInto", { groups: list(division.groups.map((group) => group.name)) })}
        </p>
      ))}

      {write && !notStarted && offered.length > 0 ? (
        <div className="flex flex-wrap items-end gap-2">
          <FormField id="pupil-add-group" label={t("addGroup")} className="min-w-0 grow sm:max-w-xs">
            {(control) => (
              <Select value={adding} onValueChange={setAdding}>
                <SelectTrigger {...control}>
                  <SelectValue placeholder={t("chooseGroup")} />
                </SelectTrigger>
                <SelectContent>
                  {offered.map((group) => (
                    <SelectItem key={group.id} value={group.id}>
                      {group.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </FormField>
          <Button variant="outline" aria-disabled={busy || undefined} disabled={adding === ""} onClick={() => void addTo(offered.find((group) => group.id === adding)!)}>
            {t("addTo")}
          </Button>
        </div>
      ) : null}

      {write ? null : <p className="text-sm text-muted-foreground">{t("changedBy", { writers: writersOf("PLANERING") })}</p>}
    </SectionCard>
  );
}
