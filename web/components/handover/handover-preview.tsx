"use client";

import { useLocale, useTranslations } from "next-intl";
import { HandoverRest } from "@/components/handover/handover-rest";
import { Notice } from "@/components/ui/notice";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { engineMessage } from "@/lib/engine-message";
import { periodDay } from "@/lib/period-note";
import { problemSentence } from "@/lib/problem-sentences";
import { NOTE_CODES, restList, weekdayInSentence } from "@/lib/teacher-handover";
import { useProblemCodes } from "@/lib/use-problem-codes";
import type { HandoverConflictView, HandoverLessonRow, HandoverPreviewView } from "@/lib/teacher-handover-types";

/*
 * What Pröva answered: what goes, what stays and why, before anything is written. The posts and the lessons that belong to none of them can be unticked; a tick changes the
 * choice and the gateway checks it again. A lesson of a post goes with the post.
 */

export interface HandoverPreviewProps {
  preview: HandoverPreviewView;
  /** The choice is being checked again: the ticks wait. */
  checking: boolean;
  /** Null when the person may not start a handover: the ticks are then shown and not changed. */
  onPosts: ((requirementIds: string[]) => void) | null;
  onLessons: ((lessonIds: string[]) => void) | null;
  onDuties: ((dutyIds: string[]) => void) | null;
  onShifts: ((shiftIds: string[]) => void) | null;
  onClasses: ((groupIds: string[]) => void) | null;
  onExams: ((examIds: string[]) => void) | null;
}

export function HandoverPreview({ preview, checking, onPosts, onLessons, onDuties, onShifts, onClasses, onExams }: HandoverPreviewProps) {
  useProblemCodes();
  const t = useTranslations("teacherHandover");
  const tCommon = useTranslations("common");
  const tEngine = useTranslations("engineMessages");
  const tDays = useTranslations("days");
  const locale = useLocale();
  const to = `${preview.toTeacher.firstName} ${preview.toTeacher.lastName}`;
  const from = `${preview.fromTeacher.firstName} ${preview.fromTeacher.lastName}`;
  const day = (value: string) => periodDay(value, locale);

  const when = (lesson: Pick<HandoverLessonRow, "dayOfWeek" | "startTime" | "endTime" | "recurrence">) => {
    const at = t("when", { day: weekdayInSentence(tDays(String(lesson.dayOfWeek)), locale), start: lesson.startTime, end: lesson.endTime });
    return lesson.recurrence === "ALL_WEEKS" ? at : `${at}, ${t(`weeks.${lesson.recurrence}`)}`;
  };
  /** "has another lesson NO med 8B måndag 09:00–10:00" */
  const conflictText = (conflict: HandoverConflictView) => {
    const at =
      conflict.dayOfWeek && conflict.startTime && conflict.endTime ? t("when", { day: weekdayInSentence(tDays(String(conflict.dayOfWeek)), locale), start: conflict.startTime, end: conflict.endTime }) : null;
    const what = [conflict.subjectName, conflict.groupName, conflict.areaName, conflict.label].filter(Boolean).join(", ");
    // A whole day, or an absence of a week, has no clock and may have no detail at all.
    return t(`conflict.${conflict.kind}`, { detail: [what, at].filter(Boolean).join(", ") }).trim();
  };
  // The tjänst's and the behörighet's findings are in the engine's catalogue, as on every staffing page (lib/staffing-warnings.ts), not in common.codes.
  const finding = (found: { code: string; params: Record<string, string | number> }) =>
    found.code.startsWith("STAFF_")
      ? engineMessage(tEngine, { code: found.code, message: found.code, params: found.params })
      : (problemSentence(found.code, found.params, tCommon) ?? found.code);

  const posts = preview.posts;
  const chosenPosts = posts.filter((post) => post.selected).map((post) => post.requirementId);
  const outside = preview.lessons.filter((lesson) => lesson.postless);
  const chosenOutside = outside.filter((lesson) => lesson.selected).map((lesson) => lesson.lessonId);
  const clashes = preview.lessons.filter((lesson) => lesson.selected && lesson.status === "CLASH");
  const tick = (ids: string[], id: string, on: boolean) => (on ? [...ids, id] : ids.filter((other) => other !== id));
  const calendar = preview.calendar;
  const calendarLines = (
    [
      ["takenOver", calendar.takenOver],
      ["becomesOrdinary", calendar.becomesOrdinary],
      ["otherSubstitute", calendar.otherSubstitute],
      ["passed", calendar.passed],
      ["cancelled", calendar.cancelled],
      ["busy", calendar.busy],
    ] as const
  ).filter(([, count]) => count > 0);
  const notes = preview.notes.filter((note) => (NOTE_CODES as readonly string[]).includes(note.code));
  const loads = [
    { name: from, set: preview.load.leaving },
    { name: to, set: preview.load.successor },
  ];
  const findings = preview.load.fromDateFindings;
  const also = restList(preview, locale, (kind, count) => t(`run.staying.${kind}`, { count }));

  return (
    <div className="space-y-6" aria-busy={checking}>
      <div className="space-y-2">
        <p className="text-sm font-medium" data-testid="handover-summary">
          {t("preview.summary", { posts: preview.summary.posts, lessons: preview.summary.lessonsGoing, date: day(preview.fromDate) })}
          {also ? ` ${t("preview.also", { list: also })}` : ""}
        </p>
        {preview.summary.lessonsClashing > 0 ? (
          <Notice tone="warning" role={null}>
            <p>{t("preview.clashing", { count: preview.summary.lessonsClashing, name: to })}</p>
          </Notice>
        ) : null}
        {!preview.canRun ? (
          <Notice tone="destructive">
            <p>{t("preview.cannotRun")}</p>
          </Notice>
        ) : preview.summary.posts === 0 && preview.summary.lessonsGoing === 0 && preview.calendar.manual === 0 && !also ? (
          <Notice>
            <p>{t("preview.nothing")}</p>
          </Notice>
        ) : null}
        {notes.length > 0 ? (
          <ul className="max-w-prose list-disc space-y-1 pl-5 text-sm">
            {notes.map((note, index) => (
              // Two rows of one post can give the same words twice: the place in the list is part of the key.
              <li key={`${index}:${note.code}`}>
                {t(`note.${note.code}`, {
                  ...note.params,
                  // A date is written out; LESSON_ON_PLACEMENT's `start` is a clock ("10:00") and is said as it is.
                  ...(typeof note.params.start === "string" && /^\d{4}-/.test(note.params.start) ? { start: day(note.params.start) } : {}),
                  ...(typeof note.params.first === "string" ? { first: day(note.params.first) } : {}),
                })}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {posts.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{t("preview.posts")}</h3>
          {onPosts ? <p className="text-sm text-muted-foreground">{t("preview.postsHint")}</p> : null}
          <Table aria-label={t("preview.posts")}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("preview.colPost")}</TableHead>
                <TableHead className="hidden sm:table-cell">{t("preview.colWeek")}</TableHead>
                <TableHead>{t("preview.colWhat")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {posts.map((post) => (
                <TableRow key={post.requirementId}>
                  <TableCell>
                    <label className="flex items-center gap-2">
                      {onPosts ? (
                        <input
                          type="checkbox"
                          className="size-4 shrink-0"
                          checked={post.selected}
                          aria-disabled={checking}
                          aria-label={t("preview.take", { subject: post.subjectName, group: post.groupName })}
                          onChange={(event) => {
                            // Not `disabled` while the choice is checked: a disabled box drops the keyboard's focus to the page.
                            if (!checking) onPosts(tick(chosenPosts, post.requirementId, event.target.checked));
                          }}
                        />
                      ) : null}
                      <span className="break-words">
                        {post.groupName} {post.subjectName}
                        {/* The column of its own is left out on a phone, so that what happens to the post fits. */}
                        <span className="block text-xs text-muted-foreground sm:hidden">{t("preview.perWeek", { lessons: post.lessonsPerWeek, minutes: post.minutesPerWeek })}</span>
                      </span>
                    </label>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">{t("preview.perWeek", { lessons: post.lessonsPerWeek, minutes: post.minutesPerWeek })}</TableCell>
                  <TableCell>
                    {!post.selected ? t("preview.stays") : post.status === "GOES" ? t("preview.goes") : post.status === "ENDED" ? t("preview.ended") : t("preview.onPost", { name: to })}
                    {post.findings.length > 0 ? (
                      <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                        {post.findings.map((found, index) => (
                          <li key={index}>{finding(found)}</li>
                        ))}
                      </ul>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}

      {outside.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{t("preview.outside")}</h3>
          <p className="text-sm text-muted-foreground">{t("preview.outsideHint", { name: from })}</p>
          <ul className="space-y-1 text-sm">
            {outside.map((lesson) => (
              <li key={lesson.lessonId}>
                <label className="flex min-h-6 items-center gap-2">
                  {onLessons ? (
                    <input
                      type="checkbox"
                      className="size-4 shrink-0"
                      checked={lesson.selected}
                      aria-disabled={checking}
                      aria-label={t("preview.takeLesson", { subject: lesson.subjectName, group: lesson.groupName, when: when(lesson) })}
                      onChange={(event) => {
                        if (!checking) onLessons(tick(chosenOutside, lesson.lessonId, event.target.checked));
                      }}
                    />
                  ) : null}
                  <span>
                    {lesson.groupName} {lesson.subjectName}, {when(lesson)}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {clashes.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{t("preview.clashes")}</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {clashes.map((lesson) => (
              <li key={lesson.lessonId}>
                {lesson.groupName} {lesson.subjectName}, {when(lesson)}: {to} {lesson.conflicts.map(conflictText).join("; ")}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <HandoverRest preview={preview} checking={checking} conflictText={conflictText} onDuties={onDuties} onShifts={onShifts} onClasses={onClasses} onExams={onExams} />

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t("preview.calendar")}</h3>
        {calendarLines.length === 0 && calendar.manual === 0 ? (
          <p className="text-sm text-muted-foreground">{t("preview.calendarNone")}</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {calendarLines.map(([key, count]) => (
              <li key={key}>{t(`preview.${key}`, { count, name: to })}</li>
            ))}
          </ul>
        )}
        {calendar.busyRows.length > 0 ? (
          <ul className="list-disc space-y-1 pl-10 text-sm text-muted-foreground">
            {calendar.busyRows.map((row, index) => (
              <li key={index}>{t("preview.busyRow", { date: day(row.date), start: row.startTime, end: row.endTime, subject: row.subjectName, group: row.groupName })}</li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t("preview.load")}</h3>
        <ul className="space-y-1 text-sm">
          {loads.map(({ name, set }) => (
            <li key={name}>
              {t("preview.loadLine", { name, before: set.before.minutes, after: set.fromDate.minutes })}
              {set.fromDate.target !== null ? ` ${t("preview.loadTarget", { target: set.fromDate.target })}` : ""}
            </li>
          ))}
        </ul>
        {preview.load.periodsHidden ? <p className="text-sm text-muted-foreground">{t("preview.loadHidden")}</p> : null}
        {findings.length > 0 ? (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {findings.map((found, index) => (
              <li key={index}>{finding(found)}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
