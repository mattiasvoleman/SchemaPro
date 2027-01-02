"use client";

import { useLocale, useTranslations } from "next-intl";
import type { RemovedLesson } from "@/lib/queries";

/**
 * The extra and moved-in lessons a lov takes, named: they were put on the day one by one, and whoever saves the lov is the one who has to know which. `preview` is said
 * before the save (the calendar dialog's dry run), the rest after it.
 */
export function RemovedLessons({ lessons, preview = false }: { lessons: readonly RemovedLesson[]; preview?: boolean }) {
  const t = useTranslations("breaks.removedOneOffs");
  const locale = useLocale();
  if (lessons.length === 0) return null;
  const day = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <div className="mt-2">
      <p>{t(preview ? "previewTitle" : "title", { count: lessons.length })}</p>
      <ul className="list-disc pl-5">
        {lessons.map((lesson, index) => (
          <li key={`${lesson.date} ${lesson.startTime} ${lesson.groupName} ${index}`}>
            {t(lesson.kind === "EXTRA" ? "extra" : "moved", {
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
