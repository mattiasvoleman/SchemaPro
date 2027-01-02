/**
 * propagateTemplateChange AS IT WAS before the writes became set statements (E9, satserna per rad): a copy of the function WITH g551's patches 01 (onlyDrift leaves a klasslärare's OCCASION_MOVE) and 03 (dayMoved), kept to be held against the new one.
 * probe-propagera.ts runs both on the same random worlds and compares the whole tables, row by row. Not used by the product. When the rules of the function change on
 * purpose, change this copy the same way, so that the probe still says what it is meant to: that the set statements write what the single ones did.
 *
 * Changed since, the same way (the co-teacher follows, lesson-teacher-rows.ts): a row's assignments are written one statement at a time, by the rules as they stand there, but
 * from this copy's own reading of them.
 *
 * And the rule for a row moved for its date (V1a, movedRowUnder): the rule itself is the product's, asked row by row, and each row it keeps or brings back is written by a statement of its own.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { timeOfDayInZone, zonedTimeToUtc } from '../../src/common/utils/time';
import { movedRowUnder, NOT_MOVED, schoolDayOf, type MarkedRow } from '../../src/calendar/moved-from';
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

/** The mark of a new room (A4b) once a row stands in `room`: off in the lesson's room and back in the one it was changed from, else kept. */
const markAfter = (room: string | null, lesson: string | null, from: string | null): string | null => (room === lesson || room === from ? null : from);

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
          startsAt: true,
          endsAt: true,
          movedFromDate: true,
          movedFromStartsAt: true,
          movedFromEndsAt: true,
          movedFromRoomId: true,
          roomId: true,
          roomChangedFromId: true,
          note: true,
          teachers: { select: { teacherId: true, role: true } },
          _count: { select: { lessonLogs: true } },
        },
      })
    : await tx.calendarLesson.findMany({
        where: reconcilableLessons(before.id),
        select: {
          id: true,
          date: true,
          roomId: true,
          roomChangedFromId: true,
          movedFromDate: true,
          movedFromStartsAt: true,
          movedFromEndsAt: true,
          movedFromRoomId: true,
          ...(options.onlyDrift ? { startsAt: true, endsAt: true } : {}),
        },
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
    startsAt: Date;
    endsAt: Date;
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

  /** 'publish': the teacher rows of one row, by the rules of the publication. */
  const followTeachers = async (row: PublishRow): Promise<void> => {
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
  };

  const skipsDay = (date: string, startTime: Date, endTime: Date): boolean =>
    !!options.landing && !!after.studentGroupId && publishSkips({ studentGroupId: after.studentGroupId, startTime, endTime }, date, options.landing) !== null;
  const closureOver = (date: string, startsAt: Date, endsAt: Date, roomId: string | null): 'teacher' | 'room' | null => {
    let closure: 'teacher' | 'room' | null = null;
    for (const entry of (options.landing?.closuresByDate.get(date) ?? []) as PublishClosure[]) {
      if (!coversTime(entry, date, startsAt, endsAt, timezone)) continue;
      if (entry.resourceType === 'TEACHER' && entry.userId !== null && (entry.userId === after.teacherId || entry.userId === (after.coTeacherId ?? null))) {
        closure = closure ?? 'teacher';
      }
      if (entry.resourceType === 'ROOM' && entry.roomId !== null && entry.roomId === roomId) {
        closure = closure ?? 'room';
      }
    }
    return closure;
  };
  const closed = (closure: 'teacher' | 'room' | null) =>
    closure === null
      ? {}
      : {
          status: 'CANCELLED' as const,
          note: closure === 'teacher' ? PUBLISH_NOTE_TEACHER_UNAVAILABLE : PUBLISH_NOTE_ROOM_UNAVAILABLE,
          cancelCause: closure === 'teacher' ? ('TEACHER_UNAVAILABLE' as const) : ('ROOM_UNAVAILABLE' as const),
        };

  // Passed is the school's day, as the function asks it, and not the day of `options.now`: the probe's worlds give a clock of their own, and their rows lie ahead of the school's.
  const today = await schoolDayOf(tx);
  for (const calendarLesson of futureLessons) {
    const marked = calendarLesson as MarkedRow;
    const verdict =
      options.onlyDrift && !publishing
        ? null
        : movedRowUnder(
            marked,
            { dayOfWeek: after.dayOfWeek, startTime: startHHMM, endTime: endHHMM, roomId: after.roomId, recurrence: after.recurrence, startDate: after.startDate, endDate: after.endDate },
            {
              timezone,
              now,
              today,
              roomLeft: before.roomId ?? null,
              ...(publishing
                ? {
                    noDay: (date: string) => skipsDay(date, after.startTime, after.endTime),
                    outside: (date: string) => !!options.range && (date < options.range.from || date > options.range.to),
                  }
                : {}),
            },
          );
    if (verdict?.kind === 'GONE') {
      markStale(calendarLesson);
      continue;
    }
    if (verdict?.kind === 'STAYS') {
      const roomChanges = verdict.roomId !== (marked.roomId ?? null) || verdict.movedFromRoomId !== (marked.movedFromRoomId ?? null);
      const room = { roomId: verdict.roomId, movedFromRoomId: verdict.movedFromRoomId, roomChangedFromId: markAfter(verdict.roomId, after.roomId, (marked as { roomChangedFromId?: string | null }).roomChangedFromId ?? null) };
      if (!publishing) {
        if (roomChanges || after.teacherId !== before.teacherId) {
          await tx.calendarLesson.update({ where: { id: calendarLesson.id }, data: room });
          moved++;
          written.add(calendarLesson.id);
          if (after.teacherId !== before.teacherId || coChanged) await teach(calendarLesson.id);
        } else if (verdict.roomId === after.roomId && after.roomId !== before.roomId) {
          await tx.calendarLesson.updateMany({ where: { id: calendarLesson.id, roomChangedFromId: { not: null } }, data: { roomChangedFromId: null } });
        }
        continue;
      }
      const row = calendarLesson as unknown as PublishRow;
      const day = row.date.toISOString().slice(0, 10);
      if (skipsDay(day, timeOfDayInZone(row.startsAt, timezone), timeOfDayInZone(row.endsAt, timezone))) {
        markStale(row);
        continue;
      }
      const closure = closureOver(day, row.startsAt, row.endsAt, verdict.roomId);
      const rows = () => tx.calendarLessonTeacher.findMany({ where: { calendarLessonId: row.id }, select: { teacherId: true, role: true }, orderBy: [{ teacherId: 'asc' }, { role: 'asc' }] });
      const taughtBefore = JSON.stringify(await rows());
      await followTeachers(row);
      if (roomChanges || closure !== null || JSON.stringify(await rows()) !== taughtBefore) {
        await tx.calendarLesson.update({ where: { id: row.id }, data: { ...room, ...closed(closure) } });
        moved++;
        movedIds.push(row.id);
        if (closure !== null) cancelled++;
      } else if (verdict.roomId === after.roomId && after.roomId !== before.roomId) {
        await tx.calendarLesson.updateMany({ where: { id: row.id, roomChangedFromId: { not: null } }, data: { roomChangedFromId: null } });
      }
      continue;
    }
    const newDate = new Date(calendarLesson.date);
    const shift = publishing
      ? after.dayOfWeek - isoWeekday(calendarLesson.date.toISOString().slice(0, 10))
      : dayShift;
    newDate.setUTCDate(newDate.getUTCDate() + shift);
    if (verdict) newDate.setTime(Date.parse(`${verdict.date}T00:00:00.000Z`));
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
          ...NOT_MOVED,
          ...(options.onlyDrift ? {} : { roomId: after.roomId, roomChangedFromId: null }),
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
    const row = calendarLesson as unknown as PublishRow;
    const room = verdict ? verdict.roomBefore : row.roomId;
    const followsRoom = room === (before.roomId ?? null);
    let closure: 'teacher' | 'room' | null = null;
    if (options.landing && after.studentGroupId) {
      if (skipsDay(dateString, after.startTime, after.endTime)) {
        markStale(row);
        continue;
      }
      closure = closureOver(dateString, startsAt, endsAt, followsRoom ? after.roomId : room);
    }

    await tx.calendarLesson.update({
      where: { id: row.id },
      data: {
        date: newDate,
        startsAt,
        endsAt,
        ...NOT_MOVED,
        ...(followsRoom ? { roomId: after.roomId } : verdict ? { roomId: room } : {}),
        roomChangedFromId: markAfter(followsRoom ? after.roomId : verdict ? room : row.roomId, after.roomId, (calendarLesson as { roomChangedFromId?: string | null }).roomChangedFromId ?? null),
        ...closed(closure),
      },
    });
    moved++;
    movedIds.push(row.id);
    if (closure !== null) cancelled++;

    await followTeachers(row);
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
