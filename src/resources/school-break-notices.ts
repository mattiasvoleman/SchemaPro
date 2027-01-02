import { randomUUID } from 'node:crypto';
import type { PrismaClient, SchoolBreak } from '@prisma/client';
import { asDay, dayDate } from '../cover/cover-context';
import type { RosterScope } from '../calendar/lesson-roster';
import type { NoticeInput, NotificationsService } from '../notifications/notifications.service';
import { closes, type ClosedDays, type TakenLesson } from './school-break-closing';
import type { LaidLesson } from './school-break-opening';

/*
 * WHO IS TOLD OF A SAVE, AND ONCE.
 *
 * One notice a person for the whole save (SCHEDULE_CHANGED): the pupils, their
 * guardians and the teachers of the lessons the save took or laid, with the
 * first and last day of each and the names of the lov concerned. Only what was
 * on the calendar was there to take, so a day nothing was published for tells
 * nobody. A vikarie whose pass is off, and a colleague whose question is left
 * with no lesson, are told of that by the closing itself.
 *
 * `change: 'LOV'` is what this build's text reads; an app from before it reads
 * `subjectName` into "Veckoschemat för {subject} har ändrats", so the lov's
 * name stands there.
 */

interface Reached {
  closed: string[];
  opened: string[];
  names: Set<string>;
}

export interface FamilyArgs {
  schoolId: string;
  /** Who saved: not told of their own save. */
  actorId: string | null;
  /** The lessons taken, and the rows written that closed them. */
  taken: readonly TakenLesson[];
  written: ReadonlyArray<ClosedDays & Pick<SchoolBreak, 'name'>>;
  /** The lessons laid, and the old rows whose days they were. */
  laid: readonly LaidLesson[];
  removed: ReadonlyArray<ClosedDays & Pick<SchoolBreak, 'name'>>;
}

interface Concerned {
  day: string;
  side: 'closed' | 'opened';
  names: string[];
  scope: RosterScope;
  teacherIds: string[];
}

/** The names of the rows that close the day for a group of this årskurs. */
const namesOn = (rows: FamilyArgs['written'], date: Date, grade: number | null): string[] =>
  rows.filter((row) => closes(row, date, grade)).map((row) => row.name);

function concernedOf(args: FamilyArgs): Concerned[] {
  const closed = args.taken.map((lesson): Concerned => ({
    day: asDay(lesson.date),
    side: 'closed',
    names: namesOn(args.written, lesson.date, lesson.studentGroup?.gradeLevel ?? null),
    scope: {
      subjectId: lesson.subjectId,
      groupIds: [lesson.studentGroupId, ...(lesson.extraGroups ?? []).map((extra) => extra.studentGroupId)],
      participantIds: (lesson.participants ?? []).map((participant) => participant.studentId),
    },
    teacherIds: (lesson.teachers ?? []).filter((teacher) => teacher.role !== 'SUBSTITUTE').map((teacher) => teacher.teacherId),
  }));
  const opened = args.laid
    // A lesson laid as inställd (the teacher or the room is taken) is not back.
    .filter((lesson) => lesson.status === 'SCHEDULED')
    .map((lesson): Concerned => ({
      day: lesson.date,
      side: 'opened',
      names: namesOn(args.removed, dayDate(lesson.date), lesson.gradeLevel),
      scope: {
        subjectId: lesson.subjectId,
        groupIds: [lesson.studentGroupId, ...lesson.extraGroups.map((extra) => extra.studentGroupId)],
        participantIds: lesson.participants.map((participant) => participant.studentId),
      },
      teacherIds: lesson.teachers.map((teacher) => teacher.teacherId),
    }));
  return [...closed, ...opened];
}

const span = (days: readonly string[]): [string, string] | null => {
  if (days.length === 0) return null;
  const sorted = [...days].sort();
  return [sorted[0]!, sorted[sorted.length - 1]!];
};

/** The one notice for each person the save reaches; undefined when it reaches nobody. */
export async function familyNotice(tx: PrismaClient, notifications: NotificationsService, args: FamilyArgs): Promise<NoticeInput | undefined> {
  const concerned = concernedOf(args);
  if (concerned.length === 0) return undefined;

  // The rosters are read once for each set of people, not once for each lesson.
  const scopes = new Map<string, RosterScope>();
  const keyOf = (scope: RosterScope) => `${scope.subjectId}|${[...scope.groupIds].sort().join()}|${[...scope.participantIds].sort().join()}`;
  for (const item of concerned) scopes.set(keyOf(item.scope), item.scope);
  const keys = [...scopes.keys()];
  const people = await notifications.recipientsPerLesson(tx, keys.map((key) => scopes.get(key)!));
  const peopleOf = new Map(keys.map((key, at) => [key, people[at] ?? []]));

  const reached = new Map<string, Reached>();
  const reach = (userId: string, item: Concerned) => {
    if (userId === args.actorId) return;
    let entry = reached.get(userId);
    if (!entry) reached.set(userId, (entry = { closed: [], opened: [], names: new Set() }));
    entry[item.side].push(item.day);
    for (const name of item.names) entry.names.add(name);
  };
  for (const item of concerned) {
    for (const userId of peopleOf.get(keyOf(item.scope))!) reach(userId, item);
    for (const userId of item.teacherIds) reach(userId, item);
  }
  if (reached.size === 0) return undefined;

  const userIds = [...reached.keys()];
  const metaFor = new Map(
    userIds.map((userId) => {
      const entry = reached.get(userId)!;
      const closed = span(entry.closed);
      const opened = span(entry.opened);
      return [
        userId,
        {
          change: 'LOV',
          subjectName: [...entry.names].sort((a, b) => a.localeCompare(b, 'sv')).join(', '),
          // The week a teacher is led to (the web's weekHref).
          date: [closed?.[0], opened?.[0]].filter(Boolean).sort()[0]!,
          ...(closed ? { closedFrom: closed[0], closedTo: closed[1] } : {}),
          ...(opened ? { openedFrom: opened[0], openedTo: opened[1] } : {}),
        },
      ] as const;
    }),
  );
  return {
    schoolId: args.schoolId,
    userIds,
    type: 'SCHEDULE_CHANGED',
    meta: { change: 'LOV' },
    metaFor,
    children: await notifications.childrenToName(tx, userIds),
  };
}

/** How long a notice waits for a person's row inside the save, which holds the publication lock (as cover.service.ts does). */
const NOTICE_LOCK_WAIT = '5s';

/**
 * The save's notices, written in a savepoint with a wait of their own: a row
 * somebody else holds takes the notices back and not the save. Answers whether
 * they were written; the caller writes them again once the save has committed.
 */
export async function tellWithin(tx: PrismaClient, notifications: NotificationsService, notices: readonly NoticeInput[]): Promise<boolean> {
  if (notices.length === 0) return true;
  const savepoint = `lov_notices_${randomUUID().replace(/-/g, '')}`;
  const mark = notifications.outboxMark(tx);
  await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
  try {
    const [setting] = (await tx.$queryRaw<Array<{ previous: string }>>`SELECT current_setting('lock_timeout') AS "previous"`) ?? [];
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${NOTICE_LOCK_WAIT}, true)`;
    await notifications.notifyMany(tx, notices);
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${setting?.previous ?? '0'}, true)`;
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
    return true;
  } catch {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
    notifications.outboxTruncate(tx, mark);
    return false;
  }
}
