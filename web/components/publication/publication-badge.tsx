"use client";

/*
 * The timetable's word on what it is showing. In utkastläge: "Utkast: 3
 * ändringar ej publicerade", or that the draft is the published timetable. In
 * direct mode: "Inte i kalendern: 12 lektioner", where a lesson of the grid
 * has not reached the calendar yet (a new one does so at a publication), and
 * nothing at all where none has (G2). Pressed, either opens the review dialog.
 *
 * Fetched lazily with the lesson dialogs (lesson-dialogs.ts): the page
 * starts that fetch as it mounts anyway, and the badge's hooks and strings
 * stay off the route's first load.
 *
 * The counts follow the grid's edits through `revision` — when the page last
 * read its lessons — rather than a timer or a refetch per render; the one of
 * direct mode at most every 30 seconds (usePendingLessons).
 *
 * The badge is the page's reading and stays for a profile that does not
 * publish; only the press, which opens a publish, is taken from it. A reader
 * (Läsbehörighet) gets the badge alone: the review asks the gateway for a
 * preview, which is a publishing request it is refused.
 */

import { useId } from "react";
import { useTranslations } from "next-intl";
import { useDraftState, usePendingLessons, usePublicationSettings } from "@/lib/publication-queries";
import { pendingCount } from "@/lib/publication-view";
import { Badge } from "@/components/ui/badge";
import { useReadOnly } from "@/components/profile-context";

export function PublicationBadge({
  yearId,
  revision,
  onReview,
}: {
  yearId: string;
  revision: number;
  onReview: () => void;
}) {
  const t = useTranslations("publishing");
  const readOnly = useReadOnly();
  const settings = usePublicationSettings();
  const draft = settings.data?.publishMode === "DRAFT";
  const state = useDraftState(yearId, draft, revision);
  const pending = usePendingLessons(yearId, settings.data?.publishMode === "DIRECT", revision);
  const aboutId = useId();

  let badge;
  // What the words of the direct-mode badge cover, said to a screen reader; the review says it on screen (validFromHintDirect).
  let about: string | null = null;
  if (draft) {
    const count = state.data ? pendingCount(state.data) : null;
    badge = (
      <Badge variant={count === null || count > 0 ? "warning" : "success"}>
        {count === null ? t("badgeDraft") : count > 0 ? t("badgePending", { count }) : t("badgeClean")}
      </Badge>
    );
  } else {
    const count = settings.data?.publishMode === "DIRECT" ? (pending.data?.created ?? 0) : 0;
    if (count === 0) return null;
    badge = <Badge variant="warning">{t("pendingLessons", { count })}</Badge>;
    about = t("pendingLessonsAbout");
  }
  if (readOnly) {
    return (
      <>
        {badge}
        {about ? <span className="sr-only">{about}</span> : null}
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={onReview}
        className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-writes-inert="PUBLICERING DRIFT"
        aria-describedby={about ? aboutId : undefined}
      >
        {badge}
      </button>
      {about ? (
        <span id={aboutId} hidden>
          {about}
        </span>
      ) : null}
    </>
  );
}
