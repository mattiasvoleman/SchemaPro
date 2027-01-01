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
      return { subject: `Ny sal: ${what}`, body: `${what} har flyttat till en annan sal.\n\n${see}` };
    case 'LESSON_REINSTATED':
      return { subject: `Lektionen blir av: ${what}`, body: `${what} blir av som planerat.\n\n${see}` };
    case 'LESSON_SUPERVISED_STUDY':
      return { subject: `Självstudier: ${what}`, body: `${what} blir självstudier under tillsyn.\n\n${see}` };
  }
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
 * A guardian of several children is told which child each line is about, when the lessons are not all about the same ones. Those who are told the same, by the same lines, are one
 * notice and so one e-mail to many (BCC).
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

  /** The guardian's children each lesson is about, when not all are about the same; else undefined. */
  const namesByLine = (week: WeekOfLessons<L>): string[] | undefined => {
    const children = named.get(week.userId);
    if (!children) return undefined;
    const lines = week.lessons.map((lesson) => namesIn(children.filter((child) => recipientsOf.get(lesson.id)!.has(child.id))));
    return lines.every((line) => line === lines[0]) ? undefined : lines;
  };
  const alike = new Map<string, { week: WeekOfLessons<L>; names: string[] | undefined; userIds: string[]; children: Map<string, readonly NoticeChild[]> }>();
  for (const week of gathered) {
    const names = namesByLine(week);
    const key = `${week.monday}|${week.lessons.map((lesson) => lesson.id).join(',')}|${names?.join(';') ?? ''}`;
    let entry = alike.get(key);
    if (!entry) alike.set(key, (entry = { week, names, userIds: [], children: new Map() }));
    entry.userIds.push(week.userId);
    const own = (named.get(week.userId) ?? []).filter((child) => week.lessons.some((lesson) => recipientsOf.get(lesson.id)!.has(child.id)));
    if (own.length > 0) entry.children.set(week.userId, own);
  }

  const notices = [...alike.values()].map(({ week, names, userIds, children }): NoticeInput => {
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
          week.lessons.map((lesson, at) => `${names?.[at] ? `${names[at]}: ` : ''}${lesson.subject.name} ${swedishWhen(lesson.startsAt, timezone)}`).join('\n') +
          '\n\nSe schemat i Rastra Schema.',
      },
      idempotencyKey: `${options.idempotencyKey}:WEEK:${week.monday}:CLASS`,
    };
  });
  return { notices, taken: new Set(gathered.flatMap((week) => week.lessons.map((lesson) => `${week.userId}:${lesson.id}`))) };
}

/** "Ada", "Ada och Bo", "Ada, Bo och Cim". */
function namesIn(children: readonly NoticeChild[]): string {
  const names = children.map((child) => child.name);
  const last = names.pop();
  return last === undefined ? '' : names.length === 0 ? last : `${names.join(', ')} och ${last}`;
}
