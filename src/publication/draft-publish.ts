import type { PrismaClient } from '@prisma/client';
import { zonedTimeToUtc } from '../common/utils/time';
import { runsOn } from '../calendar/lesson-recurrence';
import { audienceChanged, rewriteAudience, type Audience, type PreviousAudience } from '../calendar/lesson-audience';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import { dayOperationsOf } from '../calendar/lost-day-operations';
import {
  carriesDayOperation,
  propagateTemplateChange,
  type LostDayOperation,
} from '../calendar/propagate-template';
import { isoWeekday, parseUtcDate, timeToString } from '../calendar/publish-days';
import type { GateEntry } from './publication-gates';
import { effectiveSegments, type ValiditySegment } from './publication-validity';
import { slotChanged, snapshotRanges, type PublishedMaster } from './published-grundschema';
import { landingContextOf } from './landing-context';

// Moved to landing-context.ts; kept here for the callers that read it from the draft publish.
export { landingContextOf };

/**
 * A DRAFT school's publish: carrying the draft into the calendar.
 *
 * The calendar holds what was published; the snapshot of each publication
 * says which grundschema produced which dates (publication-validity.ts). A
 * publish over [validFrom, validTo] therefore asks, for every published
 * segment inside that range, which masters differ from the segment's
 * snapshot, and moves their rows with the ONE move rule
 * (propagateTemplateChange, mode 'publish'). Rows of masters the draft
 * deleted were recorded by the database (PublicationPendingRemovals) and are
 * adopted or removed here. Materialisation (CalendarService.materialise, with
 * notBefore = now) then creates what the new grundschema has and the calendar
 * lacks. The caller holds the exclusive publication lock throughout.
 */

export interface DraftWindow {
  schoolId: string;
  academicYearId: string;
  timezone: string;
  validFrom: string;
  validTo: string;
  /** The year's last day: a validTo there splits no week, nothing follows it. */
  yearEnd?: string;
  /** The year's masters, the draft, as published-grundschema.ts reads them. */
  masters: readonly PublishedMaster[];
  now: Date;
}

/** A row kept with the participants it has, on the time of a lesson made again (see DraftCarry.keptRows). */
export interface KeptRow {
  calendarLessonId: string;
  date: string;
  masterLessonId: string;
}

export interface DraftCarry {
  moved: number;
  removed: number;
  /** Rows moved onto a teacher's or a room's closure, written CANCELLED. */
  cancelled: number;
  adopted: number;
  /** Rows the publish removes that carried a vikarie, a room change or a note. */
  lostDayOperations: LostDayOperation[];
  /**
   * Masters changing weekday across a validFrom that is not a Monday, or a
   * validTo that is not a Sunday: that week's lesson is dropped or doubled.
   */
  weekSplit: GateEntry[];
  /**
   * Rows that stay as they are because they may not be taken (cancelled, with attendance or begun) and stand on the very time of the lesson the draft made
   * again with another audience: the publication lays no second row on the time (g549 L-2), and says it.
   */
  keptRows: KeptRow[];
  /** The masters whose published rows moved or went, or whose audience changed: their classes are told. */
  changedMasterIds: string[];
  /**
   * Rows whose copy of who else attends them was rewritten, because the draft changed the lesson's extra classes or named pupils (lesson-audience.ts).
   * Not stored on the publication: the rows say it.
   */
  audience: number;
  /** What a lesson whose audience changed had before, so that those who leave it are told as well as those who come to it (the roster of the old audience). */
  previousAudience: Map<string, PreviousAudience>;
  /** The rows the publish moved, for the batches it re-applies. */
  movedIds: string[];
}

const WEEKDAY = ['', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör', 'sön'];

/**
 * Whether a master moving from weekday `a` to weekday `b` crosses an edge of
 * the range that falls inside a week: validFrom after a Monday, or validTo
 * before a Sunday (and before the year's last day, after which nothing is).
 */
export function crossesWeekEdge(
  window: Pick<DraftWindow, 'validFrom' | 'validTo' | 'yearEnd'>,
  a: number,
  b: number,
): boolean {
  const fromDay = isoWeekday(window.validFrom);
  const toDay = window.validTo === window.yearEnd ? 7 : isoWeekday(window.validTo);
  return (fromDay !== 1 && a < fromDay !== b < fromDay) || (toDay !== 7 && a > toDay !== b > toDay);
}

/** Steps 3–5 of the publish: move what changed, then settle what the draft deleted. */
export async function carryDraft(tx: PrismaClient, window: DraftWindow): Promise<DraftCarry> {
  const carry: DraftCarry = {
    moved: 0,
    removed: 0,
    cancelled: 0,
    adopted: 0,
    lostDayOperations: [],
    weekSplit: [],
    keptRows: [],
    changedMasterIds: [],
    audience: 0,
    previousAudience: new Map(),
    movedIds: [],
  };
  const landing = await landingContextOf(tx, window.academicYearId, window.validFrom, window.validTo, window.timezone);
  const byId = new Map(window.masters.map((master) => [master.id, master]));
  const segments = effectiveSegments(await snapshotRanges(tx, window.academicYearId)).filter(
    (segment) => segment.to >= window.validFrom && segment.from <= window.validTo,
  );
  // A week is split where the range begins or ends inside it. A changed
  // master crosses such an edge when its old and its new weekday fall on
  // opposite sides of it: the rows on the far side belong to another
  // segment and are never written (propagate-template.ts, 'publish'), so the
  // week keeps the old day's lesson as well as the new one, or neither.
  const crossesEdge = (a: number, b: number): boolean => crossesWeekEdge(window, a, b);
  const split = new Set<string>();
  const changed = new Set<string>();

  for (const segment of segments) {
    const from = segment.from < window.validFrom ? window.validFrom : segment.from;
    const to = segment.to > window.validTo ? window.validTo : segment.to;
    const published = await tx.publishedLesson.findMany({
      where: { publicationId: segment.publicationId },
      orderBy: { masterLessonId: 'asc' },
    });
    for (const before of published) {
      const after = byId.get(before.masterLessonId);
      if (!after || !slotChanged(before, after)) continue;
      const result = await propagateTemplateChange(
        tx,
        { id: before.masterLessonId, dayOfWeek: before.dayOfWeek, teacherId: before.teacherId, roomId: before.roomId },
        {
          dayOfWeek: after.dayOfWeek,
          startTime: after.startTime,
          endTime: after.endTime,
          roomId: after.roomId,
          teacherId: after.teacherId,
          coTeacherId: after.coTeacherId,
          studentGroupId: after.studentGroupId,
          recurrence: after.recurrence,
          startDate: after.startDate,
          endDate: after.endDate,
        },
        {
          timezone: window.timezone,
          schoolId: window.schoolId,
          mode: 'publish',
          range: { from, to },
          landing,
          now: window.now,
        },
      );
      carry.moved += result.moved;
      carry.removed += result.removed;
      carry.cancelled += result.cancelled;
      carry.movedIds.push(...result.movedIds);
      carry.lostDayOperations.push(...result.lostDayOperations);
      if (result.moved + result.removed > 0) changed.add(after.id);
      if (crossesEdge(before.dayOfWeek, after.dayOfWeek) && !split.has(after.id)) {
        split.add(after.id);
        carry.weekSplit.push({
          label: `${after.subject.name} · ${after.studentGroup.name}: ${WEEKDAY[before.dayOfWeek]} → ${WEEKDAY[after.dayOfWeek]}`,
          masterLessonId: after.id,
        });
      }
    }

    // WHO ELSE ATTENDS (E9, beslutet ~16:45): a lesson whose extra classes or named pupils the draft changed, under the same id, has its published rows' copy of them
    // rewritten as a hand edit in Direkt does it (lesson-audience.ts), after the rows have moved. A second pass, so that the first is what it was.
    for (const before of published) {
      const after = byId.get(before.masterLessonId);
      if (!after) continue;
      const now: Audience = {
        groupIds: after.extraGroups.map((entry) => entry.studentGroupId),
        studentIds: after.participants.map((entry) => entry.studentId),
      };
      if (!audienceChanged({ groupIds: before.extraGroupIds, studentIds: before.studentIds }, now)) continue;
      // The snapshot's arrays remember a class or a pupil that has since gone, and the rows lost them with the person (ON DELETE CASCADE): what is compared is
      // what exists, else every row of such a lesson would look as if somebody had changed its copy by hand and none would be rewritten.
      const alive = await survivors(tx, before.extraGroupIds, before.studentIds);
      const was: Audience = {
        groupIds: before.extraGroupIds.filter((id) => alive.groups.has(id)),
        studentIds: before.studentIds.filter((id) => alive.students.has(id)),
      };
      if (!audienceChanged(was, now)) continue;
      const written = await rewriteAudience(tx, {
        schoolId: window.schoolId,
        masterLessonId: after.id,
        before: was,
        after: now,
        now: window.now,
        range: { from, to },
      });
      if (written.rows === 0) continue;
      carry.audience += written.rows;
      const earlier = carry.previousAudience.get(after.id);
      carry.previousAudience.set(after.id, {
        groupIds: [...new Set([...(earlier?.groupIds ?? []), ...was.groupIds])],
        studentIds: [...new Set([...(earlier?.studentIds ?? []), ...was.studentIds])],
      });
      changed.add(after.id);
    }
  }

  const pending = await settlePendingRemovals(tx, window, segments);
  await releasePublishedPast(tx, window);
  carry.adopted = pending.adopted;
  carry.removed += pending.removed;
  carry.keptRows.push(...pending.keptRows);
  carry.lostDayOperations.push(...pending.lostDayOperations);
  for (const id of pending.changedMasterIds) changed.add(id);
  carry.changedMasterIds = [...changed].sort();
  return carry;
}

/** Which of these classes and pupils still exist: the snapshot's arrays are not cleaned when one is deleted, the rows' copies are (a cascade). */
async function survivors(
  tx: PrismaClient,
  groupIds: readonly string[],
  studentIds: readonly string[],
): Promise<{ groups: Set<string>; students: Set<string> }> {
  const groups = groupIds.length === 0 ? [] : await tx.studentGroup.findMany({ where: { id: { in: [...groupIds] } }, select: { id: true } });
  const students = studentIds.length === 0 ? [] : await tx.user.findMany({ where: { id: { in: [...studentIds] } }, select: { id: true } });
  return { groups: new Set(groups.map((row) => row.id)), students: new Set(students.map((row) => row.id)) };
}

/**
 * Step 5, "adopt, then remove". A recorded row whose (date, start, end,
 * subject, group) is exactly one instance the current masters would
 * materialise — and that instance is claimed by no other recorded row — is
 * relinked to that master and keeps its status, teachers, room and note:
 * a regeneration gives masters new ids (a restore in DRAFT keeps the ids of
 * the lessons it holds, E9 g534, and makes new ones only for the rest), and
 * without this their vikarier and avbokningar would be deleted and re-created
 * bare.
 * Materialisation then skips it as already there. A row nobody adopts is
 * deleted when it is still SCHEDULED, ahead and attendance-free, and left an
 * orphan otherwise — DIRECT's history rule.
 */
async function settlePendingRemovals(
  tx: PrismaClient,
  window: DraftWindow,
  segments: readonly ValiditySegment[],
): Promise<{ adopted: number; removed: number; keptRows: KeptRow[]; lostDayOperations: LostDayOperation[]; changedMasterIds: string[] }> {
  const rows = await tx.publicationPendingRemoval.findMany({
    where: {
      academicYearId: window.academicYearId,
      calendarLesson: {
        is: { date: { gte: parseUtcDate(window.validFrom), lte: parseUtcDate(window.validTo) } },
      },
    },
    select: {
      calendarLessonId: true,
      masterLessonId: true,
      calendarLesson: {
        select: {
          id: true,
          date: true,
          startsAt: true,
          endsAt: true,
          subjectId: true,
          studentGroupId: true,
          status: true,
          roomId: true,
          note: true,
          teachers: { select: { role: true } },
          // The row's own copy of who else attends it (materialise writes it from the template): see instanceOf. A pupil moved onto the row for the day (D7)
          // is a row of this table too, owned by the move (moveId) and not the lesson's: it is no part of who the lesson is for, and a row that has one is
          // the same lesson all the same, or the vikarie and the move would go with it.
          extraGroups: { select: { studentGroupId: true } },
          participants: { where: { moveId: null }, select: { studentId: true } },
          _count: { select: { attendanceRecords: true, lessonLogs: true } },
        },
      },
    },
  });
  if (rows.length === 0) return { adopted: 0, removed: 0, keptRows: [], lostDayOperations: [], changedMasterIds: [] };

  const placed = window.masters.filter((master) => !master.isParked);
  // Adoption is for the SAME lesson made again, and a lesson whose other classes or named pupils changed is another one (E9, g543 L-6): the calendar row
  // carries its own copy of them (CalendarLessonGroups, CalendarLessonStudents), which nothing rewrites, so a row adopted by a master that has another set
  // kept the old audience: the class the lesson was given never saw it, and the class it was taken from still did. It is not adopted, and is taken like any
  // row nobody adopts (PUB_DAY_OPS_LOST says what went with it), and materialise lays the lesson out with the copy it should have. Direkt's restore draws
  // the same line (restore-calendar.ts, lessonKey).
  const sameSet = (a: readonly string[], b: readonly string[]) => new Set(a).size === new Set(b).size && a.every((id) => b.includes(id));
  const instanceOf = (row: (typeof rows)[number], withAudience: boolean) => {
    const lesson = row.calendarLesson;
    const date = lesson.date.toISOString().slice(0, 10);
    return placed.filter(
      (master) =>
        master.subjectId === lesson.subjectId &&
        master.studentGroupId === lesson.studentGroupId &&
        (!withAudience ||
          (sameSet(master.extraGroups.map((entry) => entry.studentGroupId), lesson.extraGroups.map((entry) => entry.studentGroupId)) &&
            sameSet(master.participants.map((entry) => entry.studentId), lesson.participants.map((entry) => entry.studentId)))) &&
        master.dayOfWeek === isoWeekday(date) &&
        zonedTimeToUtc(date, timeToString(master.startTime), window.timezone).getTime() === lesson.startsAt.getTime() &&
        zonedTimeToUtc(date, timeToString(master.endTime), window.timezone).getTime() === lesson.endsAt.getTime() &&
        runsOn(master, lesson.date),
    );
  };
  // A row the publication may not take: cancelled, begun, or with attendance (the one rule, propagate-template.ts reconcilableRowsSql).
  const mayBeTaken = (row: (typeof rows)[number]) =>
    row.calendarLesson.status === 'SCHEDULED' && row.calendarLesson.startsAt > window.now && row.calendarLesson._count.attendanceRecords === 0;
  // NO TWIN (E9, g549 L-2): a row that may not be taken and stands on the very time of the lesson made again, with another audience, stays with the participants
  // it has: it is the lesson's row for that day (a cancellation is the day's decision, an attendance is who was there). Left alone as an orphan it was laid a second
  // row beside it, on the same time for the same class, and the pupils saw both a cancelled and an ordinary lesson. It is adopted by the master that is the lesson
  // now, not rewritten (a row with attendance shows who was there), and the publication says so (PUB_ROWS_KEPT).
  const keptIds = new Set<string>();
  const candidates = new Map<string, PublishedMaster[]>();
  for (const row of rows) {
    const exact = instanceOf(row, true);
    if (exact.length === 0 && !mayBeTaken(row)) {
      const loose = instanceOf(row, false);
      if (loose.length > 0) keptIds.add(row.calendarLessonId);
      candidates.set(row.calendarLessonId, loose);
    } else {
      candidates.set(row.calendarLessonId, exact);
    }
  }
  const masterIds = [...new Set([...candidates.values()].flat().map((master) => master.id))];
  const taken = new Set(
    (
      await tx.calendarLesson.findMany({
        where: {
          masterLessonId: { in: masterIds },
          date: { gte: parseUtcDate(window.validFrom), lte: parseUtcDate(window.validTo) },
        },
        select: { masterLessonId: true, date: true },
      })
    ).map((row) => `${row.masterLessonId}:${row.date.toISOString().slice(0, 10)}`),
  );
  const claims = new Map<string, number>();
  for (const row of rows) {
    const found = candidates.get(row.calendarLessonId)!;
    if (found.length !== 1) continue;
    const key = `${found[0]!.id}:${row.calendarLesson.date.toISOString().slice(0, 10)}`;
    claims.set(key, (claims.get(key) ?? 0) + 1);
  }

  let adopted = 0;
  const remove: string[] = [];
  const release: string[] = [];
  const removedOperations: Array<LostDayOperation & { masterLessonId: string; roomId: string | null }> = [];
  const keptRows: KeptRow[] = [];
  const changedMasterIds = new Set<string>();
  for (const row of rows) {
    const lesson = row.calendarLesson;
    const date = lesson.date.toISOString().slice(0, 10);
    const found = candidates.get(row.calendarLessonId)!;
    const key = found.length === 1 ? `${found[0]!.id}:${date}` : null;
    if (key !== null && claims.get(key) === 1 && !taken.has(key)) {
      await tx.calendarLesson.update({ where: { id: lesson.id }, data: { masterLessonId: found[0]!.id } });
      release.push(row.calendarLessonId);
      adopted++;
      if (keptIds.has(row.calendarLessonId)) keptRows.push({ calendarLessonId: lesson.id, date, masterLessonId: found[0]!.id });
      continue;
    }
    changedMasterIds.add(row.masterLessonId);
    if (!mayBeTaken(row)) {
      release.push(row.calendarLessonId);
      continue;
    }
    remove.push(lesson.id);
    removedOperations.push({
      calendarLessonId: lesson.id,
      date,
      substitute: lesson.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'),
      roomChanged: false,
      note: lesson.note !== null && lesson.note !== '',
      lessonLog: lesson._count.lessonLogs > 0,
      pupilMove: false,
      absenceCover: false,
      coverRequest: false,
      dayMoved: false,
      masterLessonId: row.masterLessonId,
      roomId: lesson.roomId,
    });
  }
  // What the rows about to go carried (PUB_DAY_OPS_LOST says all of it, g549 L-1). A note to the substitute counts as the lesson's log; the publisher learns only
  // that one exists (app.substitute_noted_lessons). A changed room is judged against the room the lesson was published with: the lesson's master is gone, the
  // snapshot of the publication that was valid on the day still has it. The rest (pupil moves, absence decisions, open cover requests) hang on the row.
  const noted = await substituteNotedLessons(tx, remove);
  const also = await dayOperationsOf(tx, remove);
  const publishedRooms = await publishedRoomsOf(tx, removedOperations, segments);
  const lostDayOperations: LostDayOperation[] = removedOperations
    .map((row): LostDayOperation => {
      const published = publishedRooms.get(row.calendarLessonId);
      const hanging = also.get(row.calendarLessonId);
      return {
        calendarLessonId: row.calendarLessonId,
        date: row.date,
        substitute: row.substitute,
        note: row.note,
        lessonLog: row.lessonLog || noted.has(row.calendarLessonId),
        roomChanged: published !== undefined && published !== row.roomId,
        pupilMove: hanging?.pupilMove ?? false,
        absenceCover: hanging?.absenceCover ?? false,
        coverRequest: hanging?.coverRequest ?? false,
        dayMoved: hanging?.dayMoved ?? false,
      };
    })
    .filter(carriesDayOperation);
  if (release.length > 0) {
    await tx.publicationPendingRemoval.deleteMany({ where: { calendarLessonId: { in: release } } });
  }
  // The recorded rows go with their lessons (ON DELETE CASCADE).
  if (remove.length > 0) {
    await tx.calendarLesson.deleteMany({ where: { id: { in: remove } } });
  }
  return { adopted, removed: remove.length, keptRows, lostDayOperations, changedMasterIds: [...changedMasterIds] };
}

/**
 * The room each row's lesson was PUBLISHED with, by row: the snapshot (PublishedLessons) of the publication that was valid on the row's day, for the master the row
 * belonged to. A row whose lesson is not in a snapshot has no entry (nothing to compare with, so no change is claimed). One query per publication, over the
 * lessons and not the rows.
 */
async function publishedRoomsOf(
  tx: PrismaClient,
  rows: ReadonlyArray<{ calendarLessonId: string; date: string; masterLessonId: string }>,
  segments: readonly ValiditySegment[],
): Promise<Map<string, string | null>> {
  const byPublication = new Map<string, Set<string>>();
  const publicationOf = new Map<string, string>();
  for (const row of rows) {
    const segment = segments.find((candidate) => candidate.from <= row.date && row.date <= candidate.to);
    if (!segment) continue;
    publicationOf.set(row.calendarLessonId, segment.publicationId);
    const masters = byPublication.get(segment.publicationId) ?? new Set<string>();
    masters.add(row.masterLessonId);
    byPublication.set(segment.publicationId, masters);
  }
  const rooms = new Map<string, string | null>();
  for (const [publicationId, masterIds] of byPublication) {
    const lessons = await tx.publishedLesson.findMany({
      where: { publicationId, masterLessonId: { in: [...masterIds] } },
      select: { masterLessonId: true, roomId: true },
    });
    for (const lesson of lessons) rooms.set(`${publicationId}:${lesson.masterLessonId}`, lesson.roomId);
  }
  const byRow = new Map<string, string | null>();
  for (const row of rows) {
    const key = `${publicationOf.get(row.calendarLessonId)}:${row.masterLessonId}`;
    if (rooms.has(key)) byRow.set(row.calendarLessonId, rooms.get(key) ?? null);
  }
  return byRow;
}

/**
 * The rows that have begun of a lesson this publish leaves out. The trigger
 * records every row of a template deleted in a draft, the past ones too
 * (20261011132000), so that a reader keyed on the published key — SS12000's
 * activityId, the teacher's delivered figures — sees no draft. A row that
 * has begun is never moved or deleted; once the deletion is published it is
 * what DIRECT makes it the moment a template goes, an orphan, and its record
 * is released.
 */
export async function releasePublishedPast(
  tx: PrismaClient,
  window: Pick<DraftWindow, 'academicYearId' | 'masters' | 'now'>,
): Promise<number> {
  const { count } = await tx.publicationPendingRemoval.deleteMany({
    where: {
      academicYearId: window.academicYearId,
      masterLessonId: { notIn: window.masters.map((master) => master.id) },
      calendarLesson: { is: { startsAt: { lte: window.now } } },
    },
  });
  return count;
}

/** The window a DRAFT publish may cover: never a day that has begun. */
export function draftWindow(
  year: { start: string; end: string },
  today: string,
  dto: { validFrom?: string; validTo?: string },
): { validFrom: string; validTo: string } | { error: string } {
  const validFrom = dto.validFrom ?? (today > year.start ? today : year.start);
  if (validFrom < today) return { error: 'PAST' };
  const validTo = dto.validTo === undefined || dto.validTo > year.end ? year.end : dto.validTo;
  const from = validFrom < year.start ? year.start : validFrom;
  if (from > validTo) return { error: 'EMPTY' };
  return { validFrom: from, validTo };
}

