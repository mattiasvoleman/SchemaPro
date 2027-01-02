import type { PrismaClient } from '@prisma/client';
import { byPersonAndWeek, NOTICE_META_LESSONS, type WeekOfLessons } from '../common/notice-weeks';
import type { NoticeSink } from '../notifications/notifications.service';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import type { PendingNotice } from './cover-decisions';

/**
 * WHAT A SUBSTITUTE IS TOLD, AND NOTHING ABOUT WHY.
 *
 * A booked substitute gets LESSON_SUBSTITUTE with `cover: true` and the
 * lesson's subject, start, group and room; a substitute no longer needed gets
 * LESSON_COVER_WITHDRAWN with the same four. Both mirrored to e-mail in
 * Swedish, on the school's clock, because a timvikarie without the app reads
 * e-mail. No absence, no absent teacher, no reason: the notice is about the
 * substitute's own day.
 *
 * One addition (Lektionslogg, 20261203090000): when the lesson's own teacher
 * has left a note to the substitute, the booking's e-mail says that there is
 * one and where it is read, and not what it says. The note may name pupils,
 * and an e-mail leaves the school's systems; the substitute reads it signed
 * in, on the lesson or under Mina vikariepass.
 */

export interface NoticeLesson {
  id: string;
  startsAt: Date;
  subjectName: string;
  groupName: string;
  roomName: string;
  /** The lesson has a note to the substitute (LessonSubstituteNotes). */
  noted: boolean;
}

/** "tis 14 okt 08:00" on the school's clock. */
export function swedishWhen(instant: Date, timezone: string): string {
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, weekday: 'short', day: 'numeric', month: 'short' })
    .format(instant)
    .replace(/\./g, '');
  const time = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    instant,
  );
  return `${day} ${time}`;
}

export function coverMeta(lesson: NoticeLesson): Record<string, unknown> {
  return {
    subjectName: lesson.subjectName,
    startsAt: lesson.startsAt.toISOString(),
    cover: true,
    groupName: lesson.groupName,
    roomName: lesson.roomName,
  };
}

export function withdrawnMeta(lesson: NoticeLesson): Record<string, unknown> {
  return {
    subjectName: lesson.subjectName,
    startsAt: lesson.startsAt.toISOString(),
    groupName: lesson.groupName,
    roomName: lesson.roomName,
  };
}

export function coverEmail(lesson: NoticeLesson, timezone: string): { subject: string; body: string } {
  const when = swedishWhen(lesson.startsAt, timezone);
  return {
    subject: `Vikariepass: ${lesson.subjectName} ${when}`,
    body:
      `Du är inbokad som vikarie: ${lesson.subjectName}, ${lesson.groupName}, ${lesson.roomName}, ${when}.` +
      (lesson.noted ? ' Lektionens lärare har lämnat en notis till dig. Du läser den på lektionen i Rastra.' : ''),
  };
}

/** A lesson as a notice told by week lists it. */
const listed = (lesson: NoticeLesson): Record<string, unknown> => ({
  subjectName: lesson.subjectName,
  startsAt: lesson.startsAt.toISOString(),
  groupName: lesson.groupName,
  roomName: lesson.roomName,
});

/** One notice for a week's bookings (G5c): the first lesson's fields, as one booking says them, and every lesson in `lessons`. */
export function coverWeekMeta(week: WeekOfLessons<NoticeLesson>): Record<string, unknown> {
  return {
    ...coverMeta(week.lessons[0]!),
    lessonCount: week.lessons.length,
    week: week.week,
    lessons: week.lessons.slice(0, NOTICE_META_LESSONS).map(listed),
  };
}

export function coverWeekEmail(week: WeekOfLessons<NoticeLesson>, timezone: string): { subject: string; body: string } {
  const count = week.lessons.length;
  const lines = week.lessons.map(
    (lesson) => `${swedishWhen(lesson.startsAt, timezone)} ${lesson.subjectName}, ${lesson.groupName}, ${lesson.roomName}` + (lesson.noted ? ' (notis till dig)' : ''),
  );
  return {
    subject: `Vikariepass vecka ${week.week}: ${count} lektioner`,
    body:
      `Du är inbokad som vikarie på ${count} lektioner vecka ${week.week}:\n\n${lines.join('\n')}` +
      (week.lessons.some((lesson) => lesson.noted) ? '\n\nDär det står notis till dig har lektionens lärare lämnat en. Du läser den på lektionen i Rastra.' : ''),
  };
}

/** One notice for a week's vikariepass that an Ångra took away (D9): the first lesson's fields, as one withdrawal says them, and every lesson in `lessons`. */
export function withdrawnWeekMeta(week: WeekOfLessons<NoticeLesson>): Record<string, unknown> {
  return {
    ...withdrawnMeta(week.lessons[0]!),
    lessonCount: week.lessons.length,
    week: week.week,
    lessons: week.lessons.slice(0, NOTICE_META_LESSONS).map(listed),
  };
}

export function withdrawnWeekEmail(week: WeekOfLessons<NoticeLesson>, timezone: string): { subject: string; body: string } {
  const count = week.lessons.length;
  const lines = week.lessons.map((lesson) => `${swedishWhen(lesson.startsAt, timezone)} ${lesson.subjectName}, ${lesson.groupName}, ${lesson.roomName}`);
  return {
    subject: `Vikariepass avbokade vecka ${week.week}: ${count} lektioner`,
    body: `${count} av dina vikariepass vecka ${week.week} är avbokade. Du behöver inte komma på dem:\n\n${lines.join('\n')}`,
  };
}

export function withdrawnEmail(lesson: NoticeLesson, timezone: string): { subject: string; body: string } {
  const when = swedishWhen(lesson.startsAt, timezone);
  return {
    subject: `Vikariepasset är avbokat: ${lesson.subjectName} ${when}`,
    body: `Vikariepasset är avbokat: ${lesson.subjectName}, ${lesson.groupName}, ${lesson.roomName}, ${when}. Du behöver inte komma.`,
  };
}

/** The lessons the notices name, read once: subject, start, group and room. */
export async function readNoticeLessons(tx: PrismaClient, lessonIds: readonly string[]): Promise<Map<string, NoticeLesson>> {
  const ids = [...new Set(lessonIds)];
  if (ids.length === 0) return new Map();
  const lessons =
    (await tx.calendarLesson.findMany({
      where: { id: { in: ids } },
      select: { id: true, startsAt: true, studentGroupId: true, roomId: true, subjectId: true },
    })) ?? [];
  const [subjects, groups, rooms, noted] = await Promise.all([
    tx.subject.findMany({ where: { id: { in: lessons.map((l) => l.subjectId) } }, select: { id: true, name: true } }),
    tx.studentGroup.findMany({ where: { id: { in: lessons.map((l) => l.studentGroupId) } }, select: { id: true, name: true } }),
    tx.room.findMany({
      where: { id: { in: lessons.flatMap((l) => (l.roomId ? [l.roomId] : [])) } },
      select: { id: true, name: true },
    }),
    substituteNotedLessons(tx, lessons.map((l) => l.id)),
  ]);
  const name = (rows: { id: string; name: string }[] | undefined) => new Map((rows ?? []).map((row) => [row.id, row.name]));
  const subjectName = name(subjects);
  const groupName = name(groups);
  const roomName = name(rooms);
  return new Map(
    lessons.map((lesson) => [
      lesson.id,
      {
        id: lesson.id,
        startsAt: lesson.startsAt,
        subjectName: subjectName.get(lesson.subjectId) ?? '',
        groupName: groupName.get(lesson.studentGroupId) ?? '',
        roomName: lesson.roomId ? (roomName.get(lesson.roomId) ?? '—') : '—',
        noted: noted.has(lesson.id),
      },
    ]),
  );
}

/** Which notices a person is told of by week: the bookings of a press that puts a vikarie on many lessons (G5c), or both kinds for an Ångra (D9). */
export type Gathered = ReadonlyArray<PendingNotice['kind']>;

/**
 * Hands over the notices, one per notice (each is one person's own e-mail),
 * to the service or to a list that writes them together (`notifyMany`). The
 * lessons are read once. Of the kinds in `gathered`, a person with two or more
 * lessons of a week is told of them in one notice per kind; the rest are told
 * one per lesson.
 */
export async function sendNotices(
  notifications: NoticeSink,
  tx: PrismaClient,
  schoolId: string,
  timezone: string,
  notices: readonly PendingNotice[],
  /** Told under this key, a notice that is told again writes nobody twice (NotificationsService.notifyUsers). */
  idempotencyKey?: string,
  gathered: Gathered = [],
): Promise<void> {
  if (notices.length === 0) return;
  const lessons = await readNoticeLessons(
    tx,
    notices.map((notice) => notice.lessonId),
  );
  // The weeks told as one, by each notice they hold.
  const weekOfNotice = new Map<string, WeekOfLessons<NoticeLesson>>();
  for (const kind of gathered) {
    const told = notices.flatMap((notice) => {
      const lesson = notice.kind === kind ? lessons.get(notice.lessonId) : undefined;
      return lesson ? [{ userId: notice.userId, lesson }] : [];
    });
    for (const week of byPersonAndWeek(told, timezone)) {
      if (week.lessons.length > 1) for (const lesson of week.lessons) weekOfNotice.set(`${kind}:${week.userId}:${lesson.id}`, week);
    }
  }
  const toldWeeks = new Set<WeekOfLessons<NoticeLesson>>();
  for (const notice of notices) {
    const lesson = lessons.get(notice.lessonId);
    if (!lesson) continue;
    const week = weekOfNotice.get(`${notice.kind}:${notice.userId}:${notice.lessonId}`);
    if (week) {
      // Once, where the first of its notices comes.
      if (toldWeeks.has(week)) continue;
      toldWeeks.add(week);
      await notifications.notifyUsers(tx, {
        schoolId,
        userIds: [notice.userId],
        type: notice.kind === 'COVER' ? 'LESSON_SUBSTITUTE' : 'LESSON_COVER_WITHDRAWN',
        meta: notice.kind === 'COVER' ? coverWeekMeta(week) : withdrawnWeekMeta(week),
        email: notice.kind === 'COVER' ? coverWeekEmail(week, timezone) : withdrawnWeekEmail(week, timezone),
        ...(idempotencyKey === undefined ? {} : { idempotencyKey: `${idempotencyKey}:WEEK:${week.monday}:${notice.kind}` }),
      });
      continue;
    }
    await notifications.notifyUsers(tx, {
      schoolId,
      userIds: [notice.userId],
      type: notice.kind === 'COVER' ? 'LESSON_SUBSTITUTE' : 'LESSON_COVER_WITHDRAWN',
      meta: notice.kind === 'COVER' ? coverMeta(lesson) : withdrawnMeta(lesson),
      email: notice.kind === 'COVER' ? coverEmail(lesson, timezone) : withdrawnEmail(lesson, timezone),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey: `${idempotencyKey}:${notice.lessonId}:${notice.userId}:${notice.kind}` }),
    });
  }
}

/**
 * A notice cancelled by a later one in the same batch: a substitute booked
 * and then withdrawn (or the other way round) for the same lesson is told
 * only the last word.
 */
export function settleNotices<T extends { kind: string; userId: string; lessonId: string }>(notices: readonly T[]): T[] {
  const last = new Map<string, T>();
  for (const notice of notices) last.set(`${notice.userId}:${notice.lessonId}`, notice);
  const firstKind = new Map<string, string>();
  for (const notice of notices) {
    const key = `${notice.userId}:${notice.lessonId}`;
    if (!firstKind.has(key)) firstKind.set(key, notice.kind);
  }
  // Booked and withdrawn within one write: nothing happened to them.
  return [...last.entries()]
    .filter(([key, notice]) => !(firstKind.get(key) !== notice.kind))
    .map(([, notice]) => notice);
}
