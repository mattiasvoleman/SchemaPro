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
 * Halva och grupper: the halves of the class, one of them; the teaching groups of the class's läsår, any of them. Each
 * change is one row written (PUT or DELETE of that pupil in that group), never the group's whole list.
 */
export function GroupsSection({ data }: { data: PupilOnboarding }) {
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

  const chosenHalf = half ?? data.halfId ?? NO_HALF;
  const inGroups = new Set(data.groups.map((group) => group.id));
  const offered = (groups ?? []).filter(
    (group) => group.academicYearId === data.groupYearId && group.kind === "TEACHING_GROUP" && group.halfOfId === null && !inGroups.has(group.id),
  );
  const open = data.divisions.filter((division) => !division.member);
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
    <SectionCard id={SECTIONS.groups} tabIndex={-1} className="scroll-mt-20" title={t("groupsTitle")}>
      {data.halves.length > 0 ? (
        write ? (
          <fieldset className="space-y-2 text-sm">
            <legend className="font-medium">{t("half", { className: data.placement?.className ?? "" })}</legend>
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
            {t("half", { className: data.placement?.className ?? "" })}: {data.halves.find((entry) => entry.id === data.halfId)?.name ?? t("noHalf")}
          </p>
        )
      ) : null}

      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t("teachingGroups")}</h3>
        {data.groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noGroups")}</p>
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

      {write && offered.length > 0 ? (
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
