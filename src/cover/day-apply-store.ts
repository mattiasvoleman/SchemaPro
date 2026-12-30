import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { LESSON_FOR_ACTION_SELECT, type LessonForAction } from '../calendar/calendar-lessons.service';
import { readSiteMap, type SiteMap } from '../common/site-travel';
import { batchedQualificationSource } from '../staffing/staffing-enforcement';
import { asDay, readPersonDays, type DayRead } from './cover-context';
import { decisionsOn, markOwn, mergeRemoved, teachersToMarkBy, type DecisionRow, type writeDecision } from './cover-decisions';
import { holdsTime, type PersonDay, type PersonLesson } from './cover-rules';
import type { CoverStore, OpenQuestion, PairAbsence } from './cover-store';
import { rememberLessonTeachers } from '../publication/held-passes';
import { LESSON_NOT_FOUND } from '../common/problems';

/**
 * THE STORE OF A DAY'S APPLY ("Fördela dagen: skriv"): everything the assignments of the proposal read, read once for all of
 * them; what they write, kept here so that each sees the ones before it exactly as it did when each was written on its own;
 * and written at the end as sets (`flush`). The rules are CalendarLessonsService.assignInTransaction's and
 * CoverService.decideInTransaction's, unchanged: only where they read and write is different (calendar/assign-store.ts).
 *
 * What an earlier decision does, and what of it a later one reads, mirrored here:
 *  - the lesson's teachers, the decisions on it, whether a substitute teaches another lesson then, and the substitute's day
 *    (their lessons, and the week's teaching dates where their post limits days);
 *  - the questions a decision ends: the trigger on TeacherAbsenceCovers closes every request with an open line on the pair,
 *    and a closed request has no open lines, so a later pair of the same request finds none.
 *
 * The per-teacher lock is the apply's, taken for every substitute of the proposal before anything is read; a second take
 * inside each assignment would be the same lock again and is not sent.
 */
export interface DayStore {
  store: CoverStore;
  /** Whether the pair had a decision when the day was read (the apply's own are not counted): the board lets such a pair be decided again outside its absence's time. */
  hadDecision(absenceId: string, lessonId: string): boolean;
  /** Writes what the decisions made, as sets. Called once, after the last decision. */
  flush(): Promise<void>;
}

export interface DayStoreInput {
  schoolId: string;
  date: string;
  timezone: string;
  user: AuthenticatedUser;
  items: ReadonlyArray<{ lessonId: string; absenceId: string; userId: string }>;
  /** The apply's own read of the substitutes' day, of the läsår `yearId`. */
  days: DayRead;
  yearId: string | null;
}

type AbsenceRow = { id: string; userId: string; startsAt: Date; endsAt: Date };
type LessonState = LessonForAction;

interface DecisionState extends DecisionRow {
  decidedByUserId?: string | null;
  schoolId: string;
  /** 'NEW': inserted by the flush; 'WRITTEN': every column set again; 'RETARGETED': the vikarie alone. */
  write?: 'NEW' | 'WRITTEN' | 'RETARGETED';
  /** Whose entries among those taken off this apply added: marked in the flush (markOwn), for all passes at once. */
  unmarked?: Set<string>;
}

const HOLDING = ['SCHEDULED', 'COMPLETED'] as const;

export async function loadDayStore(tx: PrismaClient, input: DayStoreInput): Promise<DayStore> {
  const { schoolId, date, timezone, user, items } = input;
  const lessonIds = [...new Set(items.map((item) => item.lessonId))];
  const substituteIds = [...new Set(items.map((item) => item.userId))];

  const lessons = new Map<string, LessonState>(
    ((await tx.calendarLesson.findMany({ where: { id: { in: lessonIds } }, select: LESSON_FOR_ACTION_SELECT })) ?? []).map((row) => [row.id, row]),
  );
  // The teachers as read, to tell the flush what changed.
  const originalTeachers = new Map([...lessons.values()].map((lesson) => [lesson.id, lesson.teachers.map((t) => ({ ...t }))]));
  const absencesById = new Map<string, PairAbsence>(
    (
      (await tx.teacherAbsence.findMany({
        where: { id: { in: [...new Set(items.map((item) => item.absenceId))] } },
        // The period only; never the reason.
        select: { id: true, userId: true, startsAt: true, endsAt: true, status: true },
      })) ?? []
    ).map((row) => [row.id, row]),
  );
  const substitutes = new Map(
    ((await tx.user.findMany({ where: { id: { in: substituteIds } }, select: { id: true, role: true, isActive: true } })) ?? []).map(
      (row) => [row.id, row],
    ),
  );
  const decisions: DecisionState[] = (await decisionsOn(tx, lessonIds)).map((row) => ({ ...row, schoolId }));
  const decidedBefore = new Set(decisions.map((row) => `${row.absenceId}:${row.calendarLessonId}`));

  const spans = [...lessons.values()];
  const from = new Date(Math.min(...spans.map((lesson) => lesson.startsAt.getTime())));
  const to = new Date(Math.max(...spans.map((lesson) => lesson.endsAt.getTime())));
  const everyone = new Set<string>([
    ...substituteIds,
    ...spans.flatMap((lesson) => lesson.teachers.map((t) => t.teacherId)),
    ...decisions.flatMap((row) => (row.substituteId ? [row.substituteId] : [])),
    ...[...absencesById.values()].map((absence) => absence.userId),
  ]);
  const active: AbsenceRow[] =
    spans.length === 0
      ? []
      : ((await tx.teacherAbsence.findMany({
          where: { status: 'ACTIVE', userId: { in: [...everyone] }, startsAt: { lt: to }, endsAt: { gt: from } },
          select: { id: true, userId: true, startsAt: true, endsAt: true },
          orderBy: { startsAt: 'asc' },
        })) ?? []);
  // The substitutes' other lessons over the day's lessons, for the clash.
  const elsewhere = new Map<string, { startsAt: Date; endsAt: Date; teachers: Set<string> }>(
    (spans.length === 0
      ? []
      : ((await tx.calendarLesson.findMany({
          where: {
            schoolId: input.schoolId,
            id: { notIn: lessonIds },
            status: { in: [...HOLDING] },
            startsAt: { lt: to },
            endsAt: { gt: from },
            teachers: { some: { teacherId: { in: substituteIds } } },
          },
          select: { id: true, startsAt: true, endsAt: true, teachers: { select: { teacherId: true } } },
        })) ?? [])
    ).map((row) => [row.id, { startsAt: row.startsAt, endsAt: row.endsAt, teachers: new Set(row.teachers.map((t) => t.teacherId)) }]),
  );

  const groupIds = [...new Set(spans.map((lesson) => lesson.studentGroupId))];
  const years =
    groupIds.length === 0
      ? []
      : ((await tx.academicYear.findMany({
          where: { studentGroups: { some: { id: { in: groupIds } } } },
          select: { id: true, isActive: true, predecessorId: true, gradeNumbering: true, studentGroups: { where: { id: { in: groupIds } }, select: { id: true } } },
        })) ?? []);
  const yearOfGroup = new Map(
    years.flatMap(({ studentGroups, ...year }) => studentGroups.map((group) => [group.id, year] as const)),
  );

  const qualification = batchedQualificationSource(
    tx,
    schoolId,
    spans.map((lesson) => ({
      subjectId: lesson.subjectId,
      groupIds: [lesson.studentGroupId, ...lesson.extraGroups.map((row) => row.studentGroupId)],
      studentIds: lesson.participants.map((row) => row.studentId),
    })),
  );

  // The open questions on every pair of these lessons, as the trigger leaves them while this apply decides: an assignment writes the decision of
  // each absent teacher who leaves the lesson (a replaced vikarie's own pair among them), not only the item's pair, and the trigger closes the
  // questions of each of them.
  const lines =
    (await tx.coverRequestLesson.findMany({
      where: { open: true, calendarLessonId: { in: lessonIds } },
      select: {
        absenceId: true,
        calendarLessonId: true,
        request: {
          select: {
            id: true,
            lessons: { select: { calendarLessonId: true } },
            recipients: { where: { answer: 'PENDING' }, select: { userId: true } },
          },
        },
      },
    })) ?? [];
  const closedRequests = new Set<string>();
  const closeOn = (absenceId: string, calendarLessonId: string) => {
    for (const line of lines) {
      if (line.absenceId === absenceId && line.calendarLessonId === calendarLessonId) closedRequests.add(line.request.id);
    }
  };

  // What the day's reads of the substitutes become as lessons are given and taken.
  const given = new Map<string, Map<string, PersonLesson>>();
  const taken = new Map<string, Set<string>>();
  const otherDays = new Map<string, Promise<DayRead>>();
  let sites: Promise<SiteMap> | undefined;
  const read: string[] = [];
  // Each decision's time later than the one before it ON THE SAME LESSON, as one write after another gave them: Ångra takes a lesson's newest first, and only a lesson's own
  // decisions are compared. One counter for the whole day put the 200th decision of an apply 199 ms ahead of the clock; one per lesson keeps it a millisecond or two (g614 L-5).
  const lastOn = new Map<string, number>();
  const stamp = (lessonId: string): Date => {
    const at = Math.max(Date.now(), (lastOn.get(lessonId) ?? 0) + 1);
    lastOn.set(lessonId, at);
    return new Date(at);
  };

  const lessonOf = (id: string): LessonState => {
    const lesson = lessons.get(id);
    if (!lesson) throw new NotFoundException({ message: 'Lesson not found.', code: LESSON_NOT_FOUND });
    return lesson;
  };
  const overlapping = (userIds: readonly string[], span: { startsAt: Date; endsAt: Date }): AbsenceRow[] => {
    const wanted = new Set(userIds);
    for (const id of wanted) if (!everyone.has(id)) throw new Error('A day apply asked for an absence it had not read.');
    return active.filter((row) => wanted.has(row.userId) && row.startsAt < span.endsAt && row.endsAt > span.startsAt);
  };

  const personDay = async (args: {
    date: string;
    timezone: string;
    academicYearId: string | null;
    substitute: { id: string; role: string; isActive: boolean };
  }): Promise<PersonDay | undefined> => {
    if (args.date !== date) throw new Error('A day apply reads the days of its own date.');
    let base: DayRead = input.days;
    if (args.academicYearId !== input.yearId) {
      // A lesson of another läsår than the day's first one: the rules read that year's posts and passes. Once per year.
      const key = args.academicYearId ?? '';
      let other = otherDays.get(key);
      if (!other) {
        other = readPersonDays(tx, {
          schoolId: input.schoolId,
          date,
          timezone,
          academicYearId: args.academicYearId,
          userIds: substituteIds,
          known: [...substitutes.values()],
          skipAbsences: true,
        });
        otherDays.set(key, other);
      }
      base = await other;
    }
    const day = base.days.get(args.substitute.id);
    if (!day) return undefined;
    const removed = taken.get(day.userId) ?? new Set<string>();
    const added = [...(given.get(day.userId)?.values() ?? [])];
    const lessonsNow = [...day.lessons.filter((lesson) => !removed.has(lesson.id)), ...added];
    // The week's teaching dates, read only of a post that limits days: of the week, only today can have changed.
    let weekDates = day.weekTeachingDates ?? [];
    const limited = day.maxTeachingDaysPerWeek !== null && day.maxTeachingDaysPerWeek !== undefined;
    if (limited && (removed.size > 0 || added.length > 0)) {
      const others = weekDates.filter((on) => on !== date);
      weekDates = lessonsNow.some((lesson) => lesson.date === date && holdsTime(lesson)) ? [...others, date].sort() : others;
    }
    return { ...day, lessons: lessonsNow, absences: [], weekTeachingDates: weekDates };
  };

  const copy = (row: DecisionState): DecisionRow => ({ ...row, removedTeachers: [...row.removedTeachers] });

  const store: CoverStore = {
    absence: async (absenceId) => absencesById.get(absenceId) ?? null,
    lesson: async (id) => {
      const lesson = lessonOf(id);
      return { ...lesson, teachers: lesson.teachers.map((t) => ({ ...t })) };
    },
    decisionsOn: async (ids) => {
      const wanted = new Set(ids);
      return decisions
        .filter((row) => wanted.has(row.calendarLessonId))
        .sort((a, b) => a.decidedAt.getTime() - b.decidedAt.getTime() || (a.id < b.id ? -1 : 1))
        .map(copy);
    },
    absentAmong: async (userIds, span) => new Set(userIds.length === 0 ? [] : overlapping(userIds, span).map((row) => row.userId)),
    openQuestions: async (absenceId, lessonId, substituteId) =>
      lines
        .filter((line) => line.absenceId === absenceId && line.calendarLessonId === lessonId && !closedRequests.has(line.request.id))
        .map(
          (line): OpenQuestion => ({
            request: {
              id: line.request.id,
              lessons: line.request.lessons,
              recipients: line.request.recipients.filter((recipient) => recipient.userId !== substituteId),
            },
          }),
        ),
    substitute: async (userId) => substitutes.get(userId) ?? null,
    lockSubstitute: async () => undefined,
    hasClash: async (userId, lesson) => {
      const clashes = (other: { startsAt: Date; endsAt: Date }) => other.startsAt < lesson.endsAt && other.endsAt > lesson.startsAt;
      for (const other of elsewhere.values()) if (other.teachers.has(userId) && clashes(other)) return true;
      for (const other of lessons.values()) {
        if (other.id !== lesson.id && (HOLDING as readonly string[]).includes(other.status) && clashes(other) && other.teachers.some((t) => t.teacherId === userId)) {
          return true;
        }
      }
      return false;
    },
    absences: async (userIds, lesson) => overlapping(userIds, lesson).map((row) => ({ ...row })),
    year: async (studentGroupId) => yearOfGroup.get(studentGroupId) ?? null,
    qualification,
    timezone: async () => timezone,
    personDay,
    recordEmploymentRead: async (userIds) => {
      read.push(...userIds);
    },
    siteMap: (id) => (sites ??= readSiteMap(tx, id)),
    // Kept for all of them at once, in the flush.
    rememberTeachers: async () => undefined,
    removeTeachers: async (which, teacherIds) => {
      const lesson = lessonOf(which.id);
      const leaving = new Set(teacherIds ?? lesson.teachers.map((t) => t.teacherId));
      for (const teacher of lesson.teachers) {
        if (!leaving.has(teacher.teacherId)) continue;
        given.get(teacher.teacherId)?.delete(lesson.id);
        let gone = taken.get(teacher.teacherId);
        if (!gone) taken.set(teacher.teacherId, (gone = new Set()));
        gone.add(lesson.id);
      }
      lesson.teachers = lesson.teachers.filter((t) => !leaving.has(t.teacherId));
    },
    addSubstitute: async (which, teacherId) => {
      const lesson = lessonOf(which.id);
      lesson.teachers = [...lesson.teachers, { teacherId, role: 'SUBSTITUTE' }];
      let mine = given.get(teacherId);
      if (!mine) given.set(teacherId, (mine = new Map()));
      mine.set(lesson.id, {
        id: lesson.id,
        date: asDay(lesson.date),
        start: lesson.startsAt.getTime(),
        end: lesson.endsAt.getTime(),
        status: lesson.status,
        cancelCause: lesson.cancelCause ?? null,
        studentGroupId: lesson.studentGroupId,
        subjectId: lesson.subjectId,
        roomId: lesson.roomId ?? null,
      });
    },
    updateLesson: async (id, note) => {
      // The board's decisions leave the lesson's row as it is (Prisma sends no UPDATE for an empty one either).
      if (note !== undefined) throw new Error('A day apply writes no note.');
      const lesson = lessonOf(id);
      return { id: lesson.id, status: lesson.status, note: lesson.note };
    },
    writeDecision: async (args: Parameters<typeof writeDecision>[1]) => {
      const removedTeachers = mergeRemoved(args.existing?.removedTeachers ?? [], args.removed);
      const previousNote = args.decision === 'SUPERVISED_STUDY' ? (args.previousNote ?? null) : null;
      let row = args.existing ? decisions.find((candidate) => candidate.id === args.existing!.id) : undefined;
      if (args.existing) {
        if (!row) throw new Error('A day apply writes the decisions it has read.');
        Object.assign(row, { decision: args.decision, removedTeachers, substituteId: args.substituteId, previousNote, decidedByUserId: args.decidedByUserId, decidedAt: stamp(args.lessonId) });
        if (row.write !== 'NEW') row.write = 'WRITTEN';
      } else {
        row = {
          id: randomUUID(),
          schoolId: args.schoolId,
          absenceId: args.absenceId,
          calendarLessonId: args.lessonId,
          absentTeacherId: args.absentTeacherId,
          removedTeachers,
          decision: args.decision,
          substituteId: args.substituteId,
          previousNote,
          decidedByUserId: args.decidedByUserId,
          decidedAt: stamp(args.lessonId),
          write: 'NEW',
        };
        decisions.push(row);
      }
      const added = args.removed.filter((entry) => !args.existing?.removedTeachers.some((before) => before.teacherId === entry.teacherId));
      if (added.length > 0) row.unmarked = new Set([...(row.unmarked ?? []), ...added.map((entry) => entry.teacherId)]);
      closeOn(row.absenceId, row.calendarLessonId);
    },
    retargetDecision: async (decisionId, substituteId) => {
      const row = decisions.find((candidate) => candidate.id === decisionId);
      if (!row) throw new Error('A day apply writes the decisions it has read.');
      row.substituteId = substituteId;
      row.write ??= 'RETARGETED';
      closeOn(row.absenceId, row.calendarLessonId);
    },
  };

  return {
    store,
    hadDecision: (absenceId, lessonId) => decidedBefore.has(`${absenceId}:${lessonId}`),
    flush: async () => {
      // Rows in the order of their lesson and then their person, so that the key locks of the inserts are taken in the same order each time.
      const off: Array<{ lessonId: string; teacherId: string }> = [];
      const on: Array<{ lessonId: string; teacherId: string; role: 'SUBSTITUTE' | 'LEAD' | 'ASSISTANT'; schoolId: string }> = [];
      for (const lesson of [...lessons.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        const before = new Map(originalTeachers.get(lesson.id)!.map((t) => [t.teacherId, t.role]));
        const after = new Map(lesson.teachers.map((t) => [t.teacherId, t.role]));
        for (const [teacherId, role] of [...before].sort(([a], [b]) => (a < b ? -1 : 1))) {
          if (after.get(teacherId) !== role) off.push({ lessonId: lesson.id, teacherId });
        }
        for (const [teacherId, role] of [...after].sort(([a], [b]) => (a < b ? -1 : 1))) {
          if (before.get(teacherId) !== role) on.push({ lessonId: lesson.id, teacherId, role, schoolId: lesson.schoolId });
        }
      }
      // The passes that get a vikarie, before any teacher is written (held-passes.ts keeps what each lesson's teachers are; one that had a vikarie already is left as it is).
      await rememberLessonTeachers(tx, on.filter((row) => row.role === 'SUBSTITUTE').map((row) => row.lessonId));
      if (off.length > 0) {
        await tx.$executeRaw`
          DELETE FROM "CalendarLessonTeachers" AS t
           USING unnest(${off.map((row) => row.lessonId)}::uuid[], ${off.map((row) => row.teacherId)}::uuid[]) AS v("lessonId", "teacherId")
           WHERE t."calendarLessonId" = v."lessonId" AND t."teacherId" = v."teacherId"`;
      }
      if (on.length > 0) {
        await tx.calendarLessonTeacher.createMany({
          data: on.map((row) => ({ schoolId: row.schoolId, calendarLessonId: row.lessonId, teacherId: row.teacherId, role: row.role })),
        });
      }
      // The marks, now that the passes have kept their lesson's teachers.
      const unmarked = decisions.filter((row) => row.unmarked);
      const lessonsBy = await teachersToMarkBy(tx, [...new Set(unmarked.map((row) => row.calendarLessonId))]);
      for (const row of unmarked) {
        row.removedTeachers = row.removedTeachers.map((entry) => (row.unmarked!.has(entry.teacherId) ? markOwn([entry], lessonsBy.get(row.calendarLessonId) ?? null)[0]! : entry));
      }
      const ordered = [...decisions].sort((a, b) => (a.calendarLessonId + a.absenceId < b.calendarLessonId + b.absenceId ? -1 : 1));
      const made = ordered.filter((row) => row.write === 'NEW');
      if (made.length > 0) {
        await tx.teacherAbsenceCover.createMany({
          data: made.map((row) => ({
            id: row.id,
            schoolId: row.schoolId,
            absenceId: row.absenceId,
            calendarLessonId: row.calendarLessonId,
            absentTeacherId: row.absentTeacherId,
            decision: row.decision,
            removedTeachers: row.removedTeachers as unknown as Prisma.InputJsonValue,
            substituteId: row.substituteId,
            previousNote: row.previousNote,
            decidedByUserId: row.decidedByUserId ?? null,
            decidedAt: row.decidedAt,
          })),
        });
      }
      const written = ordered.filter((row) => row.write === 'WRITTEN');
      if (written.length > 0) {
        const count = await tx.$executeRaw`
          UPDATE "TeacherAbsenceCovers" AS c
             SET "decision" = v."decision"::"CoverDecisionKind", "removedTeachers" = v."removed"::jsonb, "substituteId" = v."substituteId",
                 "previousNote" = v."previousNote", "decidedByUserId" = v."decidedByUserId", "decidedAt" = v."decidedAt"
            FROM unnest(
                   ${written.map((row) => row.id)}::uuid[], ${written.map((row) => row.decision)}::text[],
                   ${written.map((row) => JSON.stringify(row.removedTeachers))}::text[], ${written.map((row) => row.substituteId)}::uuid[],
                   ${written.map((row) => row.previousNote)}::text[], ${written.map((row) => row.decidedByUserId ?? null)}::uuid[],
                   ${written.map((row) => row.decidedAt.toISOString())}::timestamptz[]
                 ) AS v("id", "decision", "removed", "substituteId", "previousNote", "decidedByUserId", "decidedAt")
           WHERE c."id" = v."id"`;
        if (count !== written.length) throw gone();
      }
      const retargeted = ordered.filter((row) => row.write === 'RETARGETED');
      if (retargeted.length > 0) {
        const count = await tx.$executeRaw`
          UPDATE "TeacherAbsenceCovers" AS c SET "substituteId" = v."substituteId"
            FROM unnest(${retargeted.map((row) => row.id)}::uuid[], ${retargeted.map((row) => row.substituteId)}::uuid[]) AS v("id", "substituteId")
           WHERE c."id" = v."id"`;
        if (count !== retargeted.length) throw gone();
      }
      if (read.length > 0) await recordRead(tx, 'EMPLOYMENT', read, user.channel);
    },
  };
}

/** What Prisma's `update` says of a row that is not there any more (a decision removed under this apply, by its absence). */
const gone = () =>
  new Prisma.PrismaClientKnownRequestError('An operation failed because it depends on one or more records that were required but not found.', {
    code: 'P2025',
    clientVersion: Prisma.prismaVersion.client,
  });
