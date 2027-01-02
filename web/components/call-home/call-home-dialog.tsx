"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { callable, type CallHomeView } from "@/lib/call-home";

export interface CalledPupil {
  id: string;
  firstName: string;
  lastName: string;
}

/* The link is named by whose number it is, as in the app: a list of links read aloud is otherwise digits alone. */
function NumberRow({ name, phone }: { name: string; phone: string }) {
  const dials = callable(phone);
  return (
    <li className="py-2 first:pt-0 last:pb-0">
      <span className="block [overflow-wrap:anywhere]">{name}</span>
      {dials === null ? (
        <span className="block text-lg [overflow-wrap:anywhere]">{phone}</span>
      ) : (
        <a className="inline-flex min-h-11 items-center text-lg underline underline-offset-4" href={`tel:${dials}`} aria-label={`${name} ${phone}`}>
          {phone}
        </a>
      )}
    </li>
  );
}

/*
 * One pupil's numbers, fetched as the dialog opens and not kept once it closes (gcTime 0): each look is a read of its
 * own, and the log says whose family was looked up.
 */
export default function CallHomeDialog({ pupil, onClose }: { pupil: CalledPupil; onClose: () => void }) {
  const t = useTranslations("callHome");
  const tCommon = useTranslations("common");
  const name = `${pupil.firstName} ${pupil.lastName}`;
  const { data, error, isError, fetchStatus } = useQuery({
    queryKey: ["call-home", pupil.id],
    queryFn: () => api.get<CallHomeView>(`/api/v1/call-home/students/${encodeURIComponent(pupil.id)}`),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });

  const nothing = data !== undefined && !data.ofAge && data.guardians.length === 0;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("actionFor", { name })}</DialogTitle>
          <DialogDescription>{t("note")}</DialogDescription>
        </DialogHeader>
        {isError ? (
          <LoadError variant="inline" title={t("failed")} hint={apiErrorText(error, tCommon)} />
        ) : data === undefined && fetchStatus === "paused" ? (
          <p role="status" className="text-sm">{t("offline")}</p>
        ) : data === undefined ? (
          <div aria-busy="true">
            <Skeleton className="h-16 w-full" />
          </div>
        ) : data.ofAge ? (
          <div className="space-y-2 text-sm">
            <p>{t("ofAge")}</p>
            {data.pupilPhone ? (
              <ul>
                <NumberRow name={t("pupil", { name })} phone={data.pupilPhone} />
              </ul>
            ) : (
              <p>{t("pupilMissing")}</p>
            )}
          </div>
        ) : nothing ? (
          <p className="text-sm">{t("none")}</p>
        ) : (
          <ul className="divide-y text-sm">
            {data.guardians.map((guardian) => (
              <NumberRow key={guardian.id} name={`${guardian.firstName} ${guardian.lastName}`} phone={guardian.phone} />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
