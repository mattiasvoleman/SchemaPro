/**
 * propagateTemplateChange AS IT WAS before the writes became set statements (E9, satserna per rad): a copy of the function WITH g551's patches 01 (onlyDrift leaves a klasslärare's OCCASION_MOVE) and 03 (dayMoved), kept to be held against the new one.
 * probe-propagera.ts runs both on the same random worlds and compares the whole tables, row by row. Not used by the product. When the rules of the function change on
 * purpose, change this copy the same way, so that the probe still says what it is meant to: that the set statements write what the single ones did.
 *
 * Changed since, the same way (the co-teacher follows, lesson-teacher-rows.ts): a row's assignments are written one statement at a time, by the rules as they stand there, but
 * from this copy's own reading of them.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { zonedTimeToUtc } from '../../src/common/utils/time';
import { substituteNotedLessons } from '../../src/lesson-log/substitute-noted';
import { dayOperationsOf } from '../../src/calendar/lost-day-operations';
import { PUBLISH_NOTE_ROOM_UNAVAILABLE, PUBLISH_NOTE_TEACHER_UNAVAILABLE } from '../../src/calendar/calendar.service';
import { coversTime, isoWeekday, publishSkips, type PublishClosure } from '../../src/calendar/publish-days';
import { reapplyActiveBatches } from '../../src/publication/cancellation-batches.service';
import {
  carriesDayOperation,
  reconcilableLessons,
  standsAt,
  type LostDayOperation,
  type PropagateOptions,
  type PropagateResult,
  type TemplateAfter,
  type TemplateBefore,
} from '../../src/calendar/propagate-template';

const toHHMM = (time: Date): string => `${time.getUTCHours().toString().padStart(2, '0')}:${time.getUTCMinutes().toString().padStart(2, '0')}`;

export async function propagateTemplateChangeLegacy(
  tx: PrismaClient,
  before: TemplateBefore,
  after: TemplateAfter,
  options: PropagateOptions,
): Promise<PropagateResult> {
  const { timezone, schoolId } = options;
  const publishing = options.mode === 'publish';
  const futureLessons = publishing
    ? await tx.calendarLesson.findMany({
        where: {
          ...reconcilableLessons(before.id),
          ...(options.range
            ? {
                date: {
                  gte: new Date(`${options.range.from}T00:00:00.000Z`),
                  lte: new Date(`${options.range.to}T00:00:00.000Z`),
                },
              }
            : {}),
        },
        select: {
          id: true,
          date: true,
          roomId: true,
          note: true,
          teachers: { select: { teacherId: true, role: true } },
          _count: { select: { lessonLogs: true } },
        },
      })
    : await tx.calendarLesson.findMany({
        where: reconcilableLessons(before.id),
        select: options.onlyDrift ? { id: true, date: true, startsAt: true, endsAt: true } : { id: true, date: true },
      });

  const dayShift = after.dayOfWeek - before.dayOfWeek;
  const startHHMM = toHHMM(after.startTime);
  const endHHMM = toHHMM(after.endTime);
  const stale: string[] = [];
  /** 'update' with onlyDrift: the rows a klasslärare moved for their day, asked once and only if a row looks like drift. */
  let handMoved: Set<string> | null = null;
  const movedIds: string[] = [];
  const landedOn: string[] = [];
  const lostDayOperations: LostDayOperation[] = [];
  let moved = 0;
  let cancelled = 0;
  // Every row here has yet to begin (reconcilableLessons asks by instant),
  // so the only past a row can reach is the one this edit carries it into.
  const now = options.now ?? new Date();

  type PublishRow = {
    id: string;
    date: Date;
    roomId: string | null;
    note: string | null;
    teachers: { teacherId: string; role: string }[];
    _count: { lessonLogs: number };
  };
  // Every stale row's operation, kept or dropped once its notes are known (below).
  const staleOperations: LostDayOperation[] = [];
  const markStale = (row: { id: string; date: Date }) => {
    stale.push(row.id);
    if (!publishing) return;
    const full = row as PublishRow;
    staleOperations.push({
      calendarLessonId: full.id,
      date: full.date.toISOString().slice(0, 10),
      substitute: full.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'),
      roomChanged: (before.roomId ?? null) !== full.roomId,
      note: full.note !== null && full.note !== '',
      lessonLog: full._count.lessonLogs > 0,
      pupilMove: false,
      absenceCover: false,
      coverRequest: false,
      dayMoved: false,
    });
  };

  // One person named for both stands on the row as lead only: nobody beside them.
  const coOf = (lesson: { teacherId: string | null; coTeacherId?: string | null }) => (lesson.coTeacherId !== null && lesson.coTeacherId === lesson.teacherId ? null : lesson.coTeacherId);
  const [coWas, coIs] = [coOf(before), coOf(after)];
  const coChanged = coWas !== undefined && coIs !== undefined && coWas !== coIs;
  /** 'update': the rows written by the loop, whose teachers were written with them. */
  const written = new Set<string>();
  /** 'update': the lesson's teachers on one row no vikarie holds; whether its co-teacher assignment changed. */
  const teach = async (calendarLessonId: string): Promise<boolean> => {
    if ((await tx.calendarLessonTeacher.count({ where: { calendarLessonId, role: 'SUBSTITUTE' } })) > 0) return false;
    let changed = 0;
    if (coChanged) {
      const others = coIs ? { teacherId: { not: coIs } } : {};
      // Dropped with nobody in their place, the co-teacher stays on a day whose lead a decision took off.
      const holds = coIs === null && after.teacherId !== null && after.teacherId === before.teacherId && (await tx.calendarLessonTeacher.count({ where: { calendarLessonId, role: 'LEAD' } })) === 0;
      if (!holds) changed += (await tx.calendarLessonTeacher.deleteMany({ where: { calendarLessonId, role: 'ASSISTANT', ...others } })).count;
    }
    if (after.teacherId !== before.teacherId) {
      // The new lead's own co-teacher assignment goes with the old lead's.
      await tx.calendarLessonTeacher.deleteMany({
        where: { calendarLessonId, OR: [{ role: 'LEAD' }, ...(after.teacherId ? [{ role: 'ASSISTANT' as const, teacherId: after.teacherId }] : [])] },
      });
      if (after.teacherId) {
        await tx.$executeRaw`
          INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
          SELECT ${schoolId}::uuid, ${calendarLessonId}::uuid, ${after.teacherId}::uuid, 'LEAD'::"TeacherAssignmentRole"
           WHERE NOT EXISTS (
                   SELECT 1 FROM "CalendarLessonTeachers" x
                    WHERE x."calendarLessonId" = ${calendarLessonId}::uuid
                      AND (x."role" = 'SUBSTITUTE' OR x."teacherId" = ${after.teacherId}::uuid))
        `;
      }
    }
    if (coChanged && coIs!) {
      changed += await tx.$executeRaw`
        INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
        SELECT ${schoolId}::uuid, ${calendarLessonId}::uuid, ${coIs!}::uuid, 'ASSISTANT'::"TeacherAssignmentRole"
         WHERE NOT EXISTS (
                 SELECT 1 FROM "CalendarLessonTeachers" x
                  WHERE x."calendarLessonId" = ${calendarLessonId}::uuid AND x."teacherId" = ${coIs!}::uuid)
      `;
    }
    return changed > 0;
  };

  for (const calendarLesson of futureLessons) {
    const newDate = new Date(calendarLesson.date);
    const shift = publishing
      ? after.dayOfWeek - isoWeekday(calendarLesson.date.toISOString().slice(0, 10))
      : dayShift;
    newDate.setUTCDate(newDate.getUTCDate() + shift);
    const dateString = newDate.toISOString().slice(0, 10);

    // 'publish': never out of the segment being published (see the header).
    if (publishing && options.range && (dateString < options.range.from || dateString > options.range.to)) {
      markStale(calendarLesson);
      continue;
    }
    const startsAt = zonedTimeToUtc(dateString, startHHMM, timezone);
    const endsAt = zonedTimeToUtc(dateString, endHHMM, timezone);

    // A row a klasslärare has moved for its day (a published OCCASION_MOVE: another clock, or another day of the week) is that person's decision for that date, and
    // is not drift: a lock or a note must not carry it back to the lesson's clock, or take it for a row that no longer stands (g551). Asked only of a row that would
    // be written or taken, and once, so that an edit whose rows all agree sends nothing more.
    if (options.onlyDrift && !publishing) {
      const row = calendarLesson as { startsAt?: Date; endsAt?: Date };
      const agrees = row.startsAt?.getTime() === startsAt.getTime() && row.endsAt?.getTime() === endsAt.getTime();
      if (!agrees || !standsAt(startsAt, newDate, after, now)) {
        handMoved ??= new Set(
          (
            await tx.classTeacherChange.findMany({
              where: { calendarLessonId: { in: futureLessons.map((candidate) => candidate.id) }, kind: 'OCCASION_MOVE', status: 'PUBLISHED' },
              select: { calendarLessonId: true },
            })
          ).flatMap((change) => (change.calendarLessonId === null ? [] : [change.calendarLessonId])),
        );
        if (handMoved.has(calendarLesson.id)) continue;
      }
    }

    // Where the row would land is asked of standsAt, which says why a row
    // that cannot stand there is removed instead of moved (never into the
    // past; the template's own rule on that date).
    if (!standsAt(startsAt, newDate, after, now)) {
      markStale(calendarLesson);
      continue;
    }

    if (!publishing) {
      if (options.onlyDrift) {
        // The row agrees with the lesson: nothing to write, nothing to count.
        const row = calendarLesson as { startsAt?: Date; endsAt?: Date };
        if (row.startsAt?.getTime() === startsAt.getTime() && row.endsAt?.getTime() === endsAt.getTime()) continue;
      }
      await tx.calendarLesson.update({
        where: { id: calendarLesson.id },
        data: {
          date: newDate,
          startsAt,
          endsAt,
          ...(options.onlyDrift ? {} : { roomId: after.roomId }),
        },
      });
      moved++;
      // Only a row that changes day can land on one an avbokning holds.
      if (dateString !== calendarLesson.date.toISOString().slice(0, 10)) landedOn.push(dateString);

      // Keep the teacher assignments in sync with the template — except on a lesson a vikarie has been assigned to (`teach`).
      written.add(calendarLesson.id);
      if (after.teacherId !== before.teacherId || coChanged) await teach(calendarLesson.id);
      continue;
    }

    // ---- 'publish': field-wise, and the landing date asked like a publish.
    const row = calendarLesson as PublishRow;
    const landing = options.landing;
    let closure: 'teacher' | 'room' | null = null;
    if (landing && after.studentGroupId) {
      const template = { studentGroupId: after.studentGroupId, startTime: after.startTime, endTime: after.endTime };
      if (publishSkips(template, dateString, landing) !== null) {
        markStale(row);
        continue;
      }
      for (const entry of (landing.closuresByDate.get(dateString) ?? []) as PublishClosure[]) {
        if (!coversTime(entry, dateString, startsAt, endsAt, timezone)) continue;
        if (
          entry.resourceType === 'TEACHER' &&
          entry.userId !== null &&
          (entry.userId === after.teacherId || entry.userId === (after.coTeacherId ?? null))
        ) {
          closure = closure ?? 'teacher';
        }
        const landedRoom = row.roomId === (before.roomId ?? null) ? after.roomId : row.roomId;
        if (entry.resourceType === 'ROOM' && entry.roomId !== null && entry.roomId === landedRoom) {
          closure = closure ?? 'room';
        }
      }
    }

    const followsRoom = row.roomId === (before.roomId ?? null);
    await tx.calendarLesson.update({
      where: { id: row.id },
      data: {
        date: newDate,
        startsAt,
        endsAt,
        ...(followsRoom ? { roomId: after.roomId } : {}),
        ...(closure === null
          ? {}
          : {
              status: 'CANCELLED' as const,
              note: closure === 'teacher' ? PUBLISH_NOTE_TEACHER_UNAVAILABLE : PUBLISH_NOTE_ROOM_UNAVAILABLE,
              cancelCause: closure === 'teacher' ? ('TEACHER_UNAVAILABLE' as const) : ('ROOM_UNAVAILABLE' as const),
            }),
      },
    });
    moved++;
    movedIds.push(row.id);
    if (closure !== null) cancelled++;

    const lead = row.teachers.find((teacher) => teacher.role === 'LEAD');
    const substituted = row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE');
    const assistants = row.teachers.filter((teacher) => teacher.role === 'ASSISTANT').map((teacher) => teacher.teacherId);
    const leadGoes = !substituted && after.teacherId !== before.teacherId && (lead === undefined || lead.teacherId === before.teacherId);
    const holdsTheDay = lead === undefined && !leadGoes && after.teacherId !== null && coIs === null;
    const heldOver = lead === undefined && !coWas && !!coIs;
    const coFollows = !substituted && coChanged && !holdsTheDay && (assistants.length === 0 || heldOver || (coWas != null && assistants.includes(coWas)));
    if (coFollows && coWas) {
      await tx.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'ASSISTANT', teacherId: coWas } });
    }
    if (coFollows && heldOver) {
      await tx.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'ASSISTANT' } });
    }
    if (leadGoes) {
      await tx.calendarLessonTeacher.deleteMany({
        where: { calendarLessonId: row.id, OR: [{ role: 'LEAD' }, ...(after.teacherId ? [{ role: 'ASSISTANT' as const, teacherId: after.teacherId }] : [])] },
      });
      if (after.teacherId) {
        await tx.calendarLessonTeacher.create({
          data: { schoolId, calendarLessonId: row.id, teacherId: after.teacherId, role: 'LEAD' },
        });
      }
    }
    if (coFollows && coIs) {
      await tx.$executeRaw`
        INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
        SELECT ${schoolId}::uuid, ${row.id}::uuid, ${coIs!}::uuid, 'ASSISTANT'::"TeacherAssignmentRole"
         WHERE NOT EXISTS (
                 SELECT 1 FROM "CalendarLessonTeachers" x WHERE x."calendarLessonId" = ${row.id}::uuid AND x."teacherId" = ${coIs!}::uuid)
      `;
    }
  }

  // 'update': a new co-teacher is written on the rows the loop left as they were (onlyDrift), and each it changes is counted.
  if (!publishing && coChanged) {
    const taken = new Set(stale);
    for (const calendarLesson of futureLessons) {
      if (!written.has(calendarLesson.id) && !taken.has(calendarLesson.id) && (await teach(calendarLesson.id))) moved++;
    }
  }

  // A note to the substitute counts as the lesson's log. The publisher never
  // reads one (no administrator does); app.substitute_noted_lessons says
  // which lessons have one, asked once, and only when rows are about to go.
  if (staleOperations.length > 0) {
    const ids = staleOperations.map((operation) => operation.calendarLessonId);
    const noted = await substituteNotedLessons(tx, ids);
    const also = await dayOperationsOf(tx, ids);
    for (const operation of staleOperations) {
      if (noted.has(operation.calendarLessonId)) operation.lessonLog = true;
      Object.assign(operation, also.get(operation.calendarLessonId) ?? {});
      if (carriesDayOperation(operation)) lostDayOperations.push(operation);
    }
  }

  // Deleting by id alone is safe: these ids come from the guarded query
  // above, so they are already future, SCHEDULED and attendance-free.
  if (stale.length > 0) {
    await tx.calendarLesson.deleteMany({ where: { id: { in: stale } } });
  }

  if (landedOn.length > 0 && options.academicYearId) {
    landedOn.sort();
    await reapplyActiveBatches(tx, schoolId, options.academicYearId, landedOn[0], landedOn[landedOn.length - 1], timezone);
  }

  // probe-propagera's worlds hold no day decision (it asserts so), so nobody is kept off a row and nothing is left open for one.
  return { moved, removed: stale.length, cancelled, movedIds, lostDayOperations, leftOpen: 0 };
}
