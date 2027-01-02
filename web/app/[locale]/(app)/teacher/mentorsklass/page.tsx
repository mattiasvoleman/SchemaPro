"use client";

import { Suspense, lazy, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Phone, Users } from "lucide-react";
import type { CalledPupil } from "@/components/call-home/call-home-dialog";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import type { Mentee } from "@/lib/call-home";

const CallHomeDialog = lazy(() => import("@/components/call-home/call-home-dialog"));

/**
 * /teacher/mentorsklass — the pupils the teacher is mentor of today, each with
 * Ring hem. The list holds names and class and no number: those are asked pupil
 * by pupil, on a press. A teacher who mentors nobody is told so, and the page
 * is in the menu always for that reason, as Frånvarobevakning is.
 */
export default function MentorClassPage() {
  const t = useTranslations("callHome");
  const [calling, setCalling] = useState<CalledPupil | null>(null);
  const { data, isError } = useQuery({
    queryKey: ["call-home", "mentees"],
    queryFn: () => api.get<{ pupils: Mentee[] }>("/api/v1/call-home/mentees"),
  });

  return (
    <Page width="narrow">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      {isError ? (
        <LoadError title={t("listFailed")} headingLevel={2} />
      ) : data === undefined ? (
        <div aria-busy="true">
          <Skeleton className="h-64 w-full" />
        </div>
      ) : data.pupils.length === 0 ? (
        <EmptyState icon={Users} title={t("empty")} headingLevel={2} />
      ) : (
        <SectionCard id="mentor-class" title={t("listTitle")} description={t("count", { count: data.pupils.length })}>
          <ul className="divide-y">
            {data.pupils.map((pupil) => {
              const name = `${pupil.firstName} ${pupil.lastName}`;
              return (
                <li key={pupil.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <span className="font-medium">{name}</span>
                    {pupil.className ? <span className="block text-sm text-muted-foreground">{pupil.className}</span> : null}
                  </span>
                  <Button variant="outline" className="min-h-11" aria-label={t("actionFor", { name })} onClick={() => setCalling(pupil)}>
                    <Phone aria-hidden="true" />
                    {t("action")}
                  </Button>
                </li>
              );
            })}
          </ul>
        </SectionCard>
      )}
      {calling ? (
        <Suspense fallback={null}>
          <CallHomeDialog pupil={calling} onClose={() => setCalling(null)} />
        </Suspense>
      ) : null}
    </Page>
  );
}
