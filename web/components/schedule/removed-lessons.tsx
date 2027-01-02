"use client";

import { useLocale, useTranslations } from "next-intl";
import type { RemovedLesson } from "@/lib/queries";

/**
 * The lessons a lov takes that taking it back will not give again, named: extra and moved-in ones, or (`logged`) those with a lektionslogg, which goes with its
 * lesson. Whoever saves the lov is the one who has to know which. `preview` is said before the save, the rest after it.
 */
export function RemovedLessons({ lessons, preview = false, logged = false }: { lessons: readonly RemovedLesson[]; preview?: boolean; logged?: boolean }) {
  const t = useTranslations("breaks.removedOneOffs");
  const locale = useLocale();
  if (lessons.length === 0) return null;
  const day = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <div className="mt-2">
      <p>{t(logged ? (preview ? "loggedPreviewTitle" : "loggedTitle") : preview ? "previewTitle" : "title", { count: lessons.length })}</p>
      <ul className="list-disc pl-5">
        {lessons.map((lesson, index) => (
          <li key={`${lesson.date} ${lesson.startTime} ${lesson.groupName} ${index}`}>
            {t(lesson.kind === "EXTRA" ? "extra" : lesson.kind === "LOG" ? "logged" : "moved", {
              when: `${day.format(new Date(`${lesson.date}T00:00:00Z`))} ${lesson.startTime}`,
              subject: lesson.subjectName,
              group: lesson.groupName,
            })}
          </li>
        ))}
      </ul>
    </div>
  );
}
