"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { profileDecides } from "@/lib/admin-areas";
import { apiErrorText } from "@/lib/api-error-text";
import { useComingSettings, useSaveComingSettings } from "@/lib/coming-queries";
import { useProfile, useReadOnly } from "@/components/profile-context";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";

/** The school's daily summary: whether pupils and guardians are told, at 17:00, that something in Kommande has changed. Off until rektor turns it on. */
export function DailyDigestCard() {
  const t = useTranslations("coming");
  const tCommon = useTranslations("common");
  const readOnly = useReadOnly();
  const me = useProfile().profile;
  const decides = profileDecides(me?.adminProfile === undefined ? "FULL" : me.adminProfile) && !readOnly;
  const settings = useComingSettings();
  const save = useSaveComingSettings();
  // What the reader has ticked and not yet saved; null: what is saved.
  const [ticked, setTicked] = useState<boolean | null>(null);

  // Nothing until the school's answer is here: a box that shows "off" for a school that has it on would be saved as off. Nor from a gateway that does not
  // answer the setting yet (the web may be deployed first).
  if (typeof settings.data?.dailyDigest !== "boolean") return null;
  const { dailyDigest } = settings.data;
  const value = ticked ?? dailyDigest;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!decides || value === dailyDigest || save.isPending) return;
    try {
      // Its own field alone: a weekly limit another has just changed is left as it is.
      await save.mutateAsync({ dailyDigest: value });
      setTicked(null);
      toast.success(t("digestSaved"));
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  return (
    <SectionCard id="coming-digest" title={t("digestTitle")} description={t("digestDescription")}>
      <form className="flex flex-wrap items-center gap-3" onSubmit={submit}>
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <input type="checkbox" className="size-4" checked={value} disabled={!decides} onChange={(event) => setTicked(event.target.checked)} />
          {t("digestField")}
        </label>
        <Button type="submit" data-writes="DECIDES" disabled={!decides || value === dailyDigest || save.isPending}>
          {tCommon("save")}
        </Button>
      </form>
    </SectionCard>
  );
}
