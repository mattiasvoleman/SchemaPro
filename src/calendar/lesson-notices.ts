import { swedishWhen } from '../cover/cover-notices';
import { byPersonAndWeek, NOTICE_META_LESSONS, type WeekOfLessons } from '../common/notice-weeks';
import type { NoticeChild, NoticeChildren, NoticeInput } from '../notifications/notifications.service';

/** The notices a lesson's class, its guardians and its teachers get about the lesson itself. */
export type LessonNoticeType =
  | 'LESSON_CANCELLED'
  | 'LESSON_SUBSTITUTE'
  | 'LESSON_ROOM_CHANGED'
  | 'LESSON_REINSTATED'
  | 'LESSON_SUPERVISED_STUDY';

/**
 * WHAT A LESSON NOTICE SAYS BY E-MAIL.
 *
 * Swedish, on the school's clock ("tis 14 okt 08:00"), as the substitute's
 * own notices are (cover-notices.ts). These used to be English with a UTC
 * instant ("Matematik on 2026-10-14T06:00:00.000Z has been cancelled."), so a
 * guardian read the wrong hour for half the year and a language the school
 * does not write in. The in-app row keeps its meta (subject and start), and
 * each reader's app words it in their own language and clock.
 *
 * The subject and the time only: never the group, the room or a teacher. A
 * cancellation carries the reason the admin gave, which is the note pupils
 * already read on the lesson.
 */
export function lessonEmail(
  type: LessonNoticeType,
  lesson: { subjectName: string; startsAt: Date },
  timezone: string,
  reason?: string | null,
): { subject: string; body: string } {
  const what = `${lesson.subjectName} ${swedishWhen(lesson.startsAt, timezone)}`;
  const see = 'Se schemat i Rastra Schema.';
  switch (type) {
    case 'LESSON_CANCELLED':
      return {
        subject: `Inställd lektion: ${what}`,
        body: `${what} är inställd.${reason ? ` Anledning: ${reason}` : ''}\n\n${see}`,
      };
    case 'LESSON_SUBSTITUTE':
      return { subject: `Vikarie: ${what}`, body: `${what} har en vikarie.\n\n${see}` };
    case 'LESSON_ROOM_CHANGED':
      return { subject: `Ändrad sal: ${what}`, body: `Salen för ${what} har ändrats.\n\n${see}` };
    case 'LESSON_REINSTATED':
      return { subject: `Lektionen blir av: ${what}`, body: `${what} blir av som planerat.\n\n${see}` };
    case 'LESSON_SUPERVISED_STUDY':
      return { subject: `Självstudier: ${what}`, body: `${what} blir självstudier under tillsyn.\n\n${see}` };
  }
}

/**
 * The e-mail of a lesson added for one date, and of one that was added and is taken away again (G6): the subject and the time, and for an added one the reason the admin gave.
 * Never the group, the room or a teacher, as above.
 */
export function extraLessonEmail(change: 'ADDED' | 'REMOVED', lesson: { subjectName: string; startsAt: Date }, timezone: string, reason?: string | null): { subject: string; body: string } {
  const what = `${lesson.subjectName} ${swedishWhen(lesson.startsAt, timezone)}`;
  const see = 'Se schemat i Rastra Schema.';
  if (change === 'REMOVED') return { subject: `Extra lektion blir inte av: ${what}`, body: `Den extra lektionen i ${what} blir inte av.\n\n${see}` };
  return { subject: `Extra lektion: ${what}`, body: `Extra lektion i ${what}.${reason ? ` Anledning: ${reason}` : ''}\n\n${see}` };
}

/** What `substituteWeeks` reads of a lesson. */
export interface WeekLessonNamed {
  id: string;
  schoolId: string;
  startsAt: Date;
  subject: { name: string };
}

/**
 * ONE NOTICE FOR A WEEK'S LESSONS WITH A VIKARIE (G5c), to those a press would have told of two or more of them: how many, and in the e-mail one line for each, in day and time
 * order. Who is told of a lesson is decided as before (`told`: the lesson's class, their guardians and the teachers who left it); this only gathers it by person and week. Whoever
 * is told of one lesson of a week is not among these, and gets that lesson's own notice.
 *
 * The e-mail names no child, as no push or e-mail of a lesson does: the names stand before the notice in Rastra (`meta.children`). A guardian whose lessons are not all about
 * the same of their children is told in one sentence that the schedule shows which. Those who are told the same are one notice and so one e-mail to many (BCC).
 */
export function substituteWeeks<L extends WeekLessonNamed>(options: {
  told: ReadonlyArray<{ lesson: L; recipients: readonly string[] }>;
  /** Each guardian's children that a lesson's notice concerns (NotificationsService.childrenToName). */
  named: NoticeChildren;
  timezone: string;
  idempotencyKey: string;
}): { notices: NoticeInput[]; taken: ReadonlySet<string> } {
  const { timezone, named } = options;
  const recipientsOf = new Map(options.told.map((entry) => [entry.lesson.id, new Set(entry.recipients)]));
  const gathered = byPersonAndWeek(
    options.told.flatMap((entry) => entry.recipients.map((userId) => ({ userId, lesson: entry.lesson }))),
    timezone,
  ).filter((week) => week.lessons.length > 1);

  /** Whether the week's lessons are about different ones of a guardian's children. */
  const differs = (week: WeekOfLessons<L>): boolean => {
    const children = named.get(week.userId);
    if (!children) return false;
    const about = week.lessons.map((lesson) => children.filter((child) => recipientsOf.get(lesson.id)!.has(child.id)).map((child) => child.id).join());
    return about.some((ids) => ids !== about[0]);
  };
  const alike = new Map<string, { week: WeekOfLessons<L>; byChild: boolean; userIds: string[]; children: Map<string, readonly NoticeChild[]> }>();
  for (const week of gathered) {
    const byChild = differs(week);
    const key = `${week.monday}|${week.lessons.map((lesson) => lesson.id).join(',')}|${byChild}`;
    let entry = alike.get(key);
    if (!entry) alike.set(key, (entry = { week, byChild, userIds: [], children: new Map() }));
    entry.userIds.push(week.userId);
    const own = (named.get(week.userId) ?? []).filter((child) => week.lessons.some((lesson) => recipientsOf.get(lesson.id)!.has(child.id)));
    if (own.length > 0) entry.children.set(week.userId, own);
  }

  const notices = [...alike.values()].map(({ week, byChild, userIds, children }): NoticeInput => {
    const first = week.lessons[0]!;
    const count = week.lessons.length;
    return {
      schoolId: first.schoolId,
      userIds,
      type: 'LESSON_SUBSTITUTE',
      children,
      meta: {
        subjectName: first.subject.name,
        startsAt: first.startsAt.toISOString(),
        lessonCount: count,
        week: week.week,
        lessons: week.lessons.slice(0, NOTICE_META_LESSONS).map((lesson) => ({ subjectName: lesson.subject.name, startsAt: lesson.startsAt.toISOString() })),
      },
      email: {
        subject: `Vikarie vecka ${week.week}: ${count} lektioner`,
        body:
          `${count} lektioner har vikarie vecka ${week.week}:\n\n` +
          week.lessons.map((lesson) => `${lesson.subject.name} ${swedishWhen(lesson.startsAt, timezone)}`).join('\n') +
          (byChild ? '\n\nSchemat i Rastra Schema visar vilket barn varje lektion gäller.' : '\n\nSe schemat i Rastra Schema.'),
      },
      idempotencyKey: `${options.idempotencyKey}:WEEK:${week.monday}:CLASS`,
    };
  });
  return { notices, taken: new Set(gathered.flatMap((week) => week.lessons.map((lesson) => `${week.userId}:${lesson.id}`))) };
}
