"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { periodDay } from "@/lib/period-note";
import type { HandoverPost } from "@/lib/week-check";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { upcomingHandovers } from "./upcoming-handovers";

/** The posts a question names before it says how many more there are. */
const SHOWN = 8;

/** The posts that change teacher ahead, and what a proposal does with their weeks before the date. */
export function HandoverPosts({ posts }: { posts: readonly HandoverPost[] }) {
  const t = useTranslations("scheduleCandidates");
  const tWeek = useTranslations("weekCheck");
  const locale = useLocale();
  const shown = posts.slice(0, SHOWN);
  return (
    <div className="space-y-1 text-sm text-foreground [overflow-wrap:anywhere]">
      <ul className="list-disc space-y-0.5 pl-5">
        {shown.map((post, index) => (
          <li key={index}>{tWeek("handover.entry", { subject: post.subjectName, group: post.groupName, from: periodDay(post.from, locale) })}</li>
        ))}
      </ul>
      {posts.length > shown.length ? <p>{t("handover.more", { count: posts.length - shown.length })}</p> : null}
      <p>{t("handover.body")}</p>
    </div>
  );
}

/**
 * The question a start of proposals asks when the year has posts that change teacher ahead: `ask(go)` reads the list and runs `go` at once if there are none,
 * or if the list cannot be read; otherwise `question` asks, and `go` runs only on the answer yes. `checking` holds the button while the list is read.
 */
export function useHandoverQuestion(academicYearId: string | null) {
  const t = useTranslations("scheduleCandidates");
  const [checking, setChecking] = useState(false);
  /** Kept while the dialog closes, so its sentences do not empty. */
  const [asked, setAsked] = useState<{ posts: HandoverPost[]; go: () => Promise<void> } | null>(null);
  const [open, setOpen] = useState(false);

  const ask = async (go: () => Promise<void>) => {
    if (!academicYearId) return;
    setChecking(true);
    let posts: HandoverPost[] = [];
    try {
      posts = await upcomingHandovers(academicYearId);
    } catch {
      // Nothing to ask with.
    } finally {
      setChecking(false);
    }
    if (posts.length === 0) return go();
    setAsked({ posts, go });
    setOpen(true);
  };

  const question = (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      title={t("handover.title", { count: asked?.posts.length ?? 0 })}
      confirmLabel={t("handover.confirm")}
      destructive={false}
      onConfirm={() => {
        setOpen(false);
        void asked?.go();
      }}
    >
      {asked ? <HandoverPosts posts={asked.posts} /> : null}
    </ConfirmDialog>
  );

  return { ask, checking, question };
}
