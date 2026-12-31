"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { useProfile } from "@/components/profile-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { LoadError } from "@/components/ui/load-error";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { profileDecides } from "@/lib/admin-areas";
import { apiErrorText } from "@/lib/api-error-text";
import { useGuardianAttendanceSettings, useSaveGuardianAttendance } from "@/lib/guardian-attendance-queries";

/**
 * Whether guardians see their children's attendance (20270424090000). Off until
 * an administrator who decides turns it on; while it is off a guardian's page
 * says the school does not show it.
 *
 * It stands on this page because what a guardian would see rests on the
 * registers being saved: before turning it on, the card says that unreported
 * lessons are seen too, that a pupil with no "Myndig från" counts as not of
 * age, and how many lessons of the last week have no register. The same three
 * are said again in the dialog that turns it on.
 */
export function GuardianAttendanceCard() {
  const t = useTranslations("guardianAttendance");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const settings = useGuardianAttendanceSettings();
  const save = useSaveGuardianAttendance();
  const me = useProfile().profile;
  const decides = profileDecides(me?.adminProfile === undefined ? "FULL" : me.adminProfile);
  // What the open dialog asks for; null while it is closed.
  const [asked, setAsked] = useState<boolean | null>(null);
  const current = settings.data;

  const facts = (count: number) => [t("wholeYear"), t("unreportedSeen"), t("ofAgeNote"), t("lastWeek", { count })];

  const submit = () => {
    if (asked === null || save.isPending) return;
    save.mutate(asked, {
      onSuccess: (saved) => {
        toast.success(saved.shares ? t("savedShown") : t("savedStopped"));
        setAsked(null);
      },
      onError: (error) => toast.error(apiErrorText(error, tCommon)),
    });
  };

  return (
    <SectionCard id="guardian-attendance" title={t("title")} description={t("body")} descriptionClassName="hyphens-auto break-words">
      {settings.isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-24 w-full" />
        </div>
      ) : settings.isError || !current ? (
        <LoadError variant="inline" title={t("loadFailed")} hint={t("loadFailedHint")} />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {/* "Läge: Visas inte", so the word is not read as the end of the sentence before it. */}
            <span className="sr-only">{t("state")}</span>
            <Badge variant={current.shares ? "success" : "outline"}>{current.shares ? t("shown") : t("notShown")}</Badge>
            {current.updatedAt ? (
              <p className="text-muted-foreground">
                {t("changed", { when: new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(current.updatedAt)) })}
              </p>
            ) : null}
          </div>
          <ul className="list-disc space-y-0.5 break-words pl-5 text-sm text-muted-foreground">
            {facts(current.lastWeek.unreportedLessons).map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
          {decides ? (
            <Button
              type="button"
              size="sm"
              variant={current.shares ? "outline" : "default"}
              disabled={save.isPending}
              onClick={() => setAsked(!current.shares)}
              data-writes="DECIDES"
            >
              {current.shares ? t("stop") : t("show")}
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">{t("decidedByRektor")}</p>
          )}
        </div>
      )}
      <ConfirmDialog
        open={asked !== null}
        onOpenChange={(open) => {
          if (!open) setAsked(null);
        }}
        title={asked === false ? t("confirmStopTitle") : t("confirmShowTitle")}
        description={
          asked === false ? (
            t("confirmStopBody")
          ) : (
            <div className="space-y-2 break-words">
              {facts(current?.lastWeek.unreportedLessons ?? 0).map((fact) => (
                <p key={fact}>{fact}</p>
              ))}
            </div>
          )
        }
        confirmLabel={asked === false ? t("stop") : t("show")}
        // Opening pupils' attendance to their guardians is the step to weigh; closing it is not.
        destructive={asked !== false}
        loading={save.isPending}
        onConfirm={submit}
      />
    </SectionCard>
  );
}
