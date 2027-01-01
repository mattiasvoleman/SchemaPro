import type { PrismaClient } from '@prisma/client';
import type { NotificationsService } from '../notifications/notifications.service';

/** One lesson of the week's timetable that a change reached, as its teachers are told of it. */
export interface TaughtChange {
  /** The lesson (the master row), whose published rows say from which day the change shows. */
  lessonId: string;
  /** Who held it before the change and who holds it after: the ordinary teacher and the second one. */
  teacherIds: ReadonlyArray<string | null>;
  subjectId: string;
  /** The place the notice names, as the families' notice does. */
  dayOfWeek: number;
  /** `HH:MM`. */
  startTime: string;
  endTime: string;
}

/** A changed lesson as tellTeachers reads it: as it is after the change (or as it was, for one that went), and who held it before. */
export function taughtChange(
  lessonId: string,
  lesson: Pick<TaughtChange, 'subjectId' | 'dayOfWeek' | 'startTime' | 'endTime'> & { teacherId: string | null; coTeacherId: string | null },
  before: ReadonlyArray<string | null> = [],
): TaughtChange {
  const { subjectId, dayOfWeek, startTime, endTime } = lesson;
  return { lessonId, teacherIds: [...before, lesson.teacherId, lesson.coTeacherId], subjectId, dayOfWeek, startTime, endTime };
}

/**
 * SCHEDULE_CHANGED to the teachers of the lessons a change of the week's timetable reached: those who held them before it and those who hold them after it, once each
 * whatever the number of lessons, never the one who made the change, and only accounts that are on. The notice names the lesson that shows first, and the day it does
 * (`meta.date`): the week the teacher's own schedule opens on. Where no row is left to show it, it names the earliest of the week and no day. Written in the change's
 * transaction, as the families' notices are.
 */
export async function tellTeachers(
  tx: PrismaClient,
  notifications: Pick<NotificationsService, 'notifyUsers'>,
  input: {
    schoolId: string;
    /** Users.id of whoever made the change. */
    actorId: string | undefined;
    changes: ReadonlyArray<TaughtChange>;
    /** The first day the change applies, `YYYY-MM-DD`, for a change that does not apply at once (a publication). */
    from?: string;
  },
): Promise<void> {
  const { schoolId, actorId, changes, from } = input;
  const named = [...new Set(changes.flatMap((change) => change.teacherIds))].filter((id): id is string => id !== null && id !== actorId);
  if (named.length === 0) return;
  const subjectIds = [...new Set(changes.map((change) => change.subjectId))];
  const lessonIds = [...new Set(changes.map((change) => change.lessonId))];
  // The three things the notices need, in ONE statement: a mass edit's transaction has a statement or two to spare (mass-edit.dto.ts), and the notices take one.
  const rows = await tx.$queryRaw<Array<{ kind: 'ACCOUNT' | 'SUBJECT' | 'DAY'; id: string; value: string | null }>>`
    SELECT 'ACCOUNT' AS "kind", u."id"::text AS "id", NULL AS "value" FROM "Users" u WHERE u."id" = ANY(${named}::uuid[]) AND u."isActive"
    UNION ALL
    SELECT 'SUBJECT', s."id"::text, s."name" FROM "Subjects" s WHERE s."id" = ANY(${subjectIds}::uuid[])
    UNION ALL
    SELECT 'DAY', c."masterLessonId"::text, min(c."date")::text FROM "CalendarLessons" c
     WHERE c."schoolId" = ${schoolId}::uuid AND c."masterLessonId" = ANY(${lessonIds}::uuid[]) AND c."status" = 'SCHEDULED' AND c."startsAt" > now() AND c."date" >= ${from ?? '-infinity'}::date
     GROUP BY c."masterLessonId"`;
  const active = new Set(rows.filter((row) => row.kind === 'ACCOUNT').map((row) => row.id));
  if (active.size === 0) return;
  const nameOf = new Map(rows.filter((row) => row.kind === 'SUBJECT').map((row) => [row.id, row.value]));
  const firstDay = new Map(rows.filter((row) => row.kind === 'DAY').map((row) => [row.id, row.value!]));
  const dayOf = (change: TaughtChange) => firstDay.get(change.lessonId) ?? '9999-99-99';
  const ordered = [...changes].sort(
    (a, b) =>
      dayOf(a).localeCompare(dayOf(b)) || a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime) || a.lessonId.localeCompare(b.lessonId),
  );
  // Each teacher's notice is of the first of the changes that names them. All of them are written in one go, however many lessons changed (mass-edit.dto.ts).
  const told = new Map<string, Record<string, unknown>>();
  for (const change of ordered) {
    const date = firstDay.get(change.lessonId);
    const meta = {
      subjectName: nameOf.get(change.subjectId) ?? '',
      dayOfWeek: change.dayOfWeek,
      startTime: change.startTime,
      endTime: change.endTime,
      ...(date === undefined ? {} : { date }),
    };
    for (const id of change.teacherIds) if (id !== null && active.has(id) && !told.has(id)) told.set(id, meta);
  }
  const [first] = told.values();
  if (first === undefined) return;
  await notifications.notifyUsers(tx, { schoolId, userIds: [...told.keys()], type: 'SCHEDULE_CHANGED', meta: first, metaFor: told });
}
