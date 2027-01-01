"use client";

import { useLocale, useTranslations } from "next-intl";
import type { FamilyLesson } from "@/lib/family-schedule";
import { LoadError } from "@/components/ui/load-error";
import { SectionCard } from "@/components/ui/section-card";

/**
 * Ämne and läxa for the pupil's week, under the week itself: each lesson its
 * teacher wrote something for, in the week's order, with the topic and the
 * homework. It reads nothing of its own: the lessons are those of the week the
 * page asked for (GET family/schedule), which carries what is written and
 * never a note to the substitute. `lessons` is undefined while they load.
 *
 * Loaded with lazy() from /student, a core-tier route: this list rides in its
 * own chunk, and a chunk that fails renders nothing rather than take the week
 * away.
 */
export function StudentLessonLog({ lessons, isError }: { lessons: readonly FamilyLesson[] | undefined; isError: boolean }) {
  const t = useTranslations("lessonLog");
  const locale = useLocale();
  const rows = (lessons ?? []).filter((lesson) => lesson.topic || lesson.homework);

  const tag = locale === "en" ? "en-GB" : "sv-SE";
  const day = new Intl.DateTimeFormat(tag, { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });

  return (
    <SectionCard id="lesson-logs" title={t("weekTitle")} description={t("weekDescription")}>
      {isError ? (
        <LoadError variant="inline" title={t("weekLoadFailed")} hint={t("loadFailedHint")} />
      ) : !lessons ? null : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("weekEmpty")}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {rows.map((lesson) => (
            <li key={lesson.id} className="space-y-1 break-words px-3 py-2 text-sm">
              <p>
                <span className="font-medium">{lesson.subject}</span>{" "}
                <span className="text-muted-foreground">
                  <span className="capitalize">{day.format(new Date(`${lesson.date}T12:00:00Z`))}</span> {lesson.start}
                </span>
              </p>
              {lesson.topic ? (
                <p>
                  <span className="font-medium">{t("topic")}:</span> {lesson.topic}
                </p>
              ) : null}
              {lesson.homework ? (
                <p className="whitespace-pre-line">
                  <span className="font-medium">{t("homework")}:</span> {lesson.homework}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
