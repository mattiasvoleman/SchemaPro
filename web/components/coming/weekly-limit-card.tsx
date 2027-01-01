"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { profileDecides } from "@/lib/admin-areas";
import { apiErrorText } from "@/lib/api-error-text";
import { WEEKLY_LIMIT_MAX, WEEKLY_LIMIT_MIN } from "@/lib/coming";
import { useSaveComingSettings } from "@/lib/coming-queries";
import { useProfile, useReadOnly } from "@/components/profile-context";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";

/** The school's limit for the warning: how many tests and hand-ins a pupil may have in a week before the one writing the next is told. Empty: no warning. */
export function WeeklyLimitCard({ limit }: { limit: number | null }) {
  const t = useTranslations("coming");
  const tCommon = useTranslations("common");
  const readOnly = useReadOnly();
  const me = useProfile().profile;
  const decides = profileDecides(me?.adminProfile === undefined ? "FULL" : me.adminProfile) && !readOnly;
  // What the reader has typed and not yet saved; null: what is saved.
  const [typed, setTyped] = useState<string | null>(null);
  const save = useSaveComingSettings();

  const saved = limit === null ? "" : String(limit);
  const value = typed ?? saved;
  const number = Number(value);
  const invalid = value !== "" && (!Number.isInteger(number) || number < WEEKLY_LIMIT_MIN || number > WEEKLY_LIMIT_MAX);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!decides || invalid || value === saved || save.isPending) return;
    try {
      await save.mutateAsync({ weeklyLimit: value === "" ? null : number });
      setTyped(null);
      toast.success(t("limitSaved"));
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  return (
    <SectionCard id="coming-limit" title={t("limitTitle")} description={t("limitDescription")}>
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit} noValidate>
        <FormField
          id="coming-limit-value"
          label={t("limitField")}
          hint={t("limitHint")}
          error={invalid ? t("limitRange", { min: WEEKLY_LIMIT_MIN, max: WEEKLY_LIMIT_MAX }) : undefined}
          className="min-w-0 sm:w-64"
        >
          <Input type="number" inputMode="numeric" min={WEEKLY_LIMIT_MIN} max={WEEKLY_LIMIT_MAX} value={value} disabled={!decides} onChange={(event) => setTyped(event.target.value)} />
        </FormField>
        <Button type="submit" data-writes="DECIDES" disabled={!decides || invalid || value === saved || save.isPending}>
          {tCommon("save")}
        </Button>
      </form>
    </SectionCard>
  );
}
