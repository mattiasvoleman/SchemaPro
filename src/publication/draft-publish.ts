import { Prisma, type PrismaClient } from '@prisma/client';
import { forBigKeyWrite } from '../database/plan-hygiene';
import { audienceChanged, rewriteAudience, rewriteCopies, withoutNestedLoops, type Audience, type CopyRewrite, type PreviousAudience } from '../calendar/lesson-audience';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import { dayOperationsOf } from '../calendar/lost-day-operations';
import { endSettledTrayNotes, outsideTrayKeepsSql, trayHoldsSql, type TrayHold, type TrayKeeps } from '../calendar/tray-rows';
import {
  carriesDayOperation,
  propagateTemplateChange,
  type LostDayOperation,
  reconcilableRowsSql,
} from '../calendar/propagate-template';
import { coTeacherOf, writeCollectedTeachers, type TeacherWrites } from '../calendar/lesson-teacher-rows';
import { keptOffRows } from '../cover/cover-decisions';
import { holdRowsForCarry, readRowsAhead, type AheadRow } from '../calendar/hold-lesson-rows';
import { isoWeekday, parseUtcDate } from '../calendar/publish-days';
import { setKeptTeachers } from './held-passes';
import { originTemplates } from './published-templates';
import type { GateEntry } from './publication-gates';
import { effectiveSegments, type ValiditySegment } from './publication-validity';
import { decidePendingRows, matchPendingRows, movedAsks, type PendingMatch, type PendingRow, type StandingRow } from './pending-rows';
import { PART_DAY, partDayOf, schoolDayFor } from '../calendar/moved-from';
import { roomChangedWhen } from '../calendar/room-change';
import { timeOfDayInZone, todayInZone } from '../common/utils/time';
import { readDraftMasters, slotChanged, snapshotRanges, type PublishedMaster } from './published-grundschema';
import { bandedHalves, daysOfHalf, lessonsWithRowsOutsideTheirWeeks, mergedBackHalves, moveBandRows, takeBackHalfRows } from './split-band';
import { landingContextOf } from './landing-context';
import { teachingOf, type LaidLesson } from './rearranged-lessons';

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

/** A lesson that was on the tray when it was last published and is deleted since: none of the lessons that went (a parked one stands nowhere), yet its rows stood until now. */
export interface TakenFromTray {
  /** The lesson as the first of its taken rows in time was laid for it. */
  lesson: LaidLesson;
  /** The teachers and second teachers on its taken rows. */
  teacherIds: string[];
}

/** The teachers a lesson made again took off the rows it took over. */
export interface Exchanged {
  lessonId: string;
  teacherIds: string[];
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
   * Rows that stay as they are because they say what happened (begun, or with attendance) and stand on the very time of the lesson the draft made again with another
   * audience: the publication lays no second row on the time (g549 L-2), and says it. A cancelled row ahead is adopted too, but is given the lesson's participants.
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
  /**
   * The lessons as the window's publications had them, the vanished ones without the classes and pupils that have gone since: the notices pair the ones that are gone or made
   * again under another id by what they hold (rearranged-lessons.ts, g561 L-4).
   */
  publishedBefore: LaidLesson[];
  /**
   * The teachers and second teachers each lesson has in the window's published periods that do not lie wholly behind: a lesson published in two periods under two teachers changes
   * the weeks of both (teacher-notices.ts). The families read publishedBefore.
   */
  taughtBefore: Map<string, Set<string>>;
  /**
   * Lessons of the draft that come to weeks which did not hold them: no publication of the year has had one, or a published period of the window that does not lie wholly behind
   * holds it neither by its id nor as the same teaching. Their teachers are told of them, whether or not a row moves.
   */
  newToWeeks: Set<string>;
  /** The lessons deleted from the tray whose rows the publication takes: their teachers and families are told by these (publications.service.ts). */
  takenFromTray: TakenFromTray[];
  /**
   * Who stood on a coming row that a lesson made again took over and stands on it no more, by the lesson that took it over: none of the lessons that went says them where
   * the old one was on the tray, or was published with another teacher in an earlier period than the one it is paired by.
   */
  exchanged: Exchanged[];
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

/** Whether the lesson has a day of its weekday in the period, within its own first and last day. */
function hasADayIn(lesson: Pick<PublishedMaster, 'dayOfWeek' | 'startDate' | 'endDate'>, period: { from: string; to: string }): boolean {
  const first = lesson.startDate?.toISOString().slice(0, 10) ?? period.from;
  const last = lesson.endDate?.toISOString().slice(0, 10) ?? period.to;
  const from = first > period.from ? first : period.from;
  const day = parseUtcDate(from);
  day.setUTCDate(day.getUTCDate() + ((lesson.dayOfWeek - isoWeekday(from) + 7) % 7));
  return day.toISOString().slice(0, 10) <= (last < period.to ? last : period.to);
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
    publishedBefore: [],
    taughtBefore: new Map(),
    newToWeeks: new Set(),
    takenFromTray: [],
    exchanged: [],
  };
  const heldAhead: Array<{ from: string; to: string; ids: Set<string>; teaching: Set<string> }> = [];
  const laid = new Map<string, LaidLesson>();
  const taught = (lessonId: string, ...ids: Array<string | null>): void => {
    const held = carry.taughtBefore.get(lessonId) ?? new Set<string>();
    for (const id of ids) if (id !== null) held.add(id);
    carry.taughtBefore.set(lessonId, held);
  };
  const today = todayInZone(window.timezone, window.now).toISOString().slice(0, 10);
  const landing = await landingContextOf(tx, window.academicYearId, window.validFrom, window.validTo, window.timezone);
  const byId = new Map(window.masters.map((master) => [master.id, master]));
  const periods = effectiveSegments(await snapshotRanges(tx, window.academicYearId));
  const segments = periods.filter((segment) => segment.to >= window.validFrom && segment.from <= window.validTo);
  // A week is split where the range begins or ends inside it. A changed
  // master crosses such an edge when its old and its new weekday fall on
  // opposite sides of it: the rows on the far side belong to another
  // segment and are never written (propagate-template.ts, 'publish'), so the
  // week keeps the old day's lesson as well as the new one, or neither.
  const crossesEdge = (a: number, b: number): boolean => crossesWeekEdge(window, a, b);
  const split = new Set<string>();
  const changed = new Set<string>();

  // Every segment's snapshot first: which lessons the publication can write, so that their rows are held in one statement, in id order, before the first of them is
  // written (hold-lesson-rows.ts), and then read together instead of lesson by lesson (g631 F2: two reads and a hold a lesson were three quarters of a big publication).
  const snapshots = new Map<string, Awaited<ReturnType<typeof tx.publishedLesson.findMany>>>();
  for (const { publicationId } of segments) {
    if (!snapshots.has(publicationId)) {
      snapshots.set(publicationId, await tx.publishedLesson.findMany({ where: { publicationId }, orderBy: { masterLessonId: 'asc' } }));
    }
  }
  // The lessons on the tray a draft has noted rows of (S2b): their rows are held with the others and taken before the moves.
  const holds = trayHoldsOfDraft(window.masters);
  const carried = new Set<string>(holds.map((hold) => hold.id));
  for (const snapshot of snapshots.values()) {
    for (const band of bandedHalves(snapshot, window.masters)) carried.add(band.half.id).add(band.donorId);
    for (const { half, donor } of mergedBackHalves(snapshot, window.masters)) carried.add(half.masterLessonId).add(donor.id);
    for (const before of snapshot) {
      const after = byId.get(before.masterLessonId);
      if (after && (slotChanged(before, after) || before.coTeacherId !== after.coTeacherId || audienceChanged({ groupIds: before.extraGroupIds, studentIds: before.studentIds }, audienceOf(after)))) {
        carried.add(before.masterLessonId);
      }
    }
  }
  await holdRowsForCarry(tx, { academicYearId: window.academicYearId, masterLessonIds: [...carried], from: window.validFrom, to: window.validTo, now: window.now });
  const tray = await settleTrayNotes(tx, window, holds, segments);
  carry.removed += tray.removed;
  carry.lostDayOperations.push(...tray.lostDayOperations);
  for (const id of tray.changedMasterIds) changed.add(id);
  // What a row moved from a day that has passed may still have (F9): the part of that day, asked of the lesson the row is now. The rows read ahead are asked for together
  // (originsAhead), since a statement or seven for every lesson that had one added up; a lesson a move reads itself, a half given back or one that took it, asks for its own.
  const originOf = (masterLessonId: string, together?: OriginsAhead) => async (rows: ReadonlyArray<{ id: string; movedFromDate: Date }>) =>
    together && rows.every((row) => together.asked.has(row.id))
      ? together.found
      : originTemplates(tx, window.schoolId, window.academicYearId, rows.map((row) => ({ ...row, masterLessonId })));
  // The teacher assignments of the moved lessons, written once for all of them after the moves (a new teacher was two statements a lesson).
  const teacherWrites: TeacherWrites = { rewrite: [], create: [] };

  for (const segment of segments) {
    const from = segment.from < window.validFrom ? window.validFrom : segment.from;
    const to = segment.to > window.validTo ? window.validTo : segment.to;
    const snapshot = snapshots.get(segment.publicationId)!;
    // A lesson that was cut from another in the draft, and that the snapshot lacks, is the weeks of that lesson from the cut (split-band.ts): it takes the lesson's row as its own
    // and the rows of its weeks, which keep their ids and what hangs on them, and the loop below sees it as a lesson that has changed, or not, like any. Nothing is told of a cut.
    const bands = bandedHalves(snapshot, window.masters);
    await moveBandRows(tx, bands, { from, to }, window.now);
    const donorRows = new Map(snapshot.map((row) => [row.masterLessonId, row]));
    const published = [...snapshot, ...bands.map((band) => ({ ...donorRows.get(band.donorId)!, masterLessonId: band.half.id }))].sort((a, b) =>
      a.masterLessonId < b.masterLessonId ? -1 : a.masterLessonId > b.masterLessonId ? 1 : 0,
    );
    for (const row of published) laid.set(row.masterLessonId, { ...row, id: row.masterLessonId });
    if (segment.to >= today) {
      const standing = published.filter((row) => !row.isParked);
      heldAhead.push({
        from: from > today ? from : today,
        to,
        ids: new Set(standing.map((row) => row.masterLessonId)),
        teaching: new Set(standing.map((row) => teachingOf({ ...row, id: row.masterLessonId }))),
      });
    }
    // A half that was published and has been taken away, while the lesson it was cut from has its weeks (a restore of a version from before the cut, a merge): its rows are that lesson's,
    // given to it and moved as it is (split-band.ts). It is no lesson that went: the families are not told that it is gone.
    const back = mergedBackHalves(snapshot, window.masters);
    if (back.length > 0) {
      const gave = await takeBackHalfRows(tx, back, window.academicYearId, { from, to }, window.now);
      for (const { half, donor } of back) {
        laid.delete(half.masterLessonId);
        // Whoever stood on the half stands on the rows the lesson takes back.
        if (segment.to >= today && gave.has(half.masterLessonId)) taught(donor.id, half.teacherId, half.coTeacherId);
        const days = daysOfHalf(half, { from, to });
        const teachersOnly = !slotChanged({ ...half, startDate: donor.startDate, endDate: donor.endDate }, donor);
        if (!gave.has(half.masterLessonId) || !days || (teachersOnly && half.coTeacherId === donor.coTeacherId)) continue;
        const result = await propagateTemplateChange(
          tx,
          { id: donor.id, dayOfWeek: half.dayOfWeek, teacherId: half.teacherId, coTeacherId: half.coTeacherId, roomId: half.roomId },
          {
            dayOfWeek: donor.dayOfWeek,
            startTime: donor.startTime,
            endTime: donor.endTime,
            roomId: donor.roomId,
            teacherId: donor.teacherId,
            coTeacherId: donor.coTeacherId,
            studentGroupId: donor.studentGroupId,
            recurrence: donor.recurrence,
            startDate: donor.startDate,
            endDate: donor.endDate,
          },
          { timezone: window.timezone, schoolId: window.schoolId, mode: 'publish', range: days, landing, now: window.now, teachersOnly, originOf: originOf(donor.id) },
        );
        carry.moved += result.moved;
        carry.removed += result.removed;
        carry.cancelled += result.cancelled;
        carry.movedIds.push(...result.movedIds);
        carry.lostDayOperations.push(...result.lostDayOperations);
        if (result.moved + result.removed > 0) changed.add(donor.id);
      }
    }
    // The halves of a cut and the lessons they were cut from: when only their weeks differ from the snapshot's, the cut is all that has happened, and no row is changed by it. The same
    // goes for a lesson that has taken a half back, its weeks grown: the rows of the half are given to it above, and the rows it already had are as they were (g634 F9: each of them was
    // written and counted as moved, and the class was told of a change that was none).
    const cutLessons = new Set([...bands.flatMap((band) => [band.half.id, band.donorId]), ...back.map((entry) => entry.donor.id)]);
    const onlyWeeks = (before: (typeof published)[number]): boolean => {
      const after = byId.get(before.masterLessonId);
      return !!after && cutLessons.has(after.id) && slotChanged(before, after) && !slotChanged({ ...before, startDate: after.startDate, endDate: after.endDate }, after);
    };
    // Such a lesson has nothing to be carried unless a row lies outside its weeks (a row of no half's weeks, or the last half's rows after its end): one statement says which.
    const toClean = await lessonsWithRowsOutsideTheirWeeks(
      tx,
      published.filter(onlyWeeks).map((row) => byId.get(row.masterLessonId)!),
      { from, to },
    );
    // The rows of the lessons this segment moves, read together now that the band has given its rows to the halves. A donor that took a half back is read by the move
    // itself: its rows were just written.
    const gaveBack = new Set(back.map((entry) => entry.donor.id));
    const ahead = await readRowsAhead(
      tx,
      published.flatMap((before) => {
        const after = byId.get(before.masterLessonId);
        const moves = !!after && (before.coTeacherId !== after.coTeacherId || (slotChanged(before, after) && !(onlyWeeks(before) && !toClean.has(after.id))));
        return moves && !gaveBack.has(before.masterLessonId) ? [before.masterLessonId] : [];
      }),
      { from, to },
    );
    const together = await originsAhead(tx, window, ahead);
    // Who had each lesson here: the teachers of its published row who stand on a row of it that is still to come. The published row alone is not enough for that: a lesson
    // cut since has its earlier weeks on the other half. A lesson that is gone has no rows under its id, and a donor's were just written: their published row says it.
    if (segment.to >= today) {
      const left = { from: from > today ? from : today, to };
      for (const row of published) {
        const had = [row.teacherId, row.coTeacherId];
        if (!byId.has(row.masterLessonId) || gaveBack.has(row.masterLessonId)) {
          if (!row.isParked && hasADayIn(row, left)) taught(row.masterLessonId, ...had);
          continue;
        }
        const coming = ahead.get(row.masterLessonId)?.filter((lesson) => lesson.startsAt > window.now) ?? [];
        const onRows = new Set(coming.flatMap((lesson) => lesson.teachers.map((teacher) => teacher.teacherId)));
        taught(row.masterLessonId, ...had.filter((id) => id !== null && onRows.has(id)));
      }
    }
    for (const before of published) {
      const after = byId.get(before.masterLessonId);
      if (!after) continue;
      const newCoTeacher = before.coTeacherId !== after.coTeacherId;
      if (!slotChanged(before, after) && !newCoTeacher) continue;
      const onlyItsWeeks = onlyWeeks(before);
      // Nothing of the slot is to be written: it is as it was, or the lesson was only cut and no row lies outside its weeks. A new co-teacher is written then as well.
      const teachersOnly = !slotChanged(before, after) || (onlyItsWeeks && !toClean.has(after.id));
      if (teachersOnly && !newCoTeacher) continue;
      const result = await propagateTemplateChange(
        tx,
        { id: before.masterLessonId, dayOfWeek: before.dayOfWeek, teacherId: before.teacherId, coTeacherId: before.coTeacherId, roomId: before.roomId },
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
          ahead: ahead.get(before.masterLessonId),
          teacherWrites: ahead.has(before.masterLessonId) ? teacherWrites : undefined,
          teachersOnly,
          originOf: originOf(before.masterLessonId, together),
        },
      );
      // A lesson that is cut at a week and has no other change has every row of its weeks written back as it was ('publish' writes the rows field by field and counts each): none of them
      // moved, and nobody is told that a cut changed their week. What it takes (a row outside every half's weeks) is counted and told as ever.
      const writtenBack = onlyItsWeeks && !newCoTeacher;
      const moved = writtenBack ? 0 : result.moved;
      carry.moved += moved;
      carry.removed += result.removed;
      carry.cancelled += result.cancelled;
      if (!writtenBack) carry.movedIds.push(...result.movedIds);
      carry.lostDayOperations.push(...result.lostDayOperations);
      if (moved + result.removed > 0) changed.add(after.id);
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
      const now = audienceOf(after);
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

  await writeCollectedTeachers(tx, window.schoolId, teacherWrites);
  // A lesson the last publication had on the tray, deleted since: nothing else says who loses its rows.
  const pending = await settlePendingRemovals(tx, window, segments, (id) => !byId.has(id) && laid.get(id)?.isParked === true);
  await releasePublishedPast(tx, window);
  if (holds.length > 0) await endSettledTrayNotes(tx, window.academicYearId, window.now);
  carry.adopted = pending.adopted;
  carry.takenFromTray = pending.takenFromTray;
  carry.exchanged = pending.exchanged;
  carry.removed += pending.removed;
  carry.keptRows.push(...pending.keptRows);
  carry.lostDayOperations.push(...pending.lostDayOperations);
  for (const id of pending.changedMasterIds) changed.add(id);
  carry.changedMasterIds = [...changed].sort();
  // What the vanished lessons had, of what is still there (the snapshot's arrays keep a class or a pupil that has gone): one read of each for all of them.
  const vanished = [...laid.values()].filter((lesson) => !byId.has(lesson.id));
  if (vanished.length > 0) {
    const alive = await survivors(tx, [...new Set(vanished.flatMap((lesson) => lesson.extraGroupIds))], [...new Set(vanished.flatMap((lesson) => lesson.studentIds))]);
    for (const lesson of vanished) {
      laid.set(lesson.id, { ...lesson, extraGroupIds: lesson.extraGroupIds.filter((id) => alive.groups.has(id)), studentIds: lesson.studentIds.filter((id) => alive.students.has(id)) });
    }
  }
  carry.publishedBefore = [...laid.values()];
  for (const master of window.masters) {
    if (master.isParked) continue;
    const teaching = teachingOf({ ...master, extraGroupIds: master.extraGroups.map((entry) => entry.studentGroupId), studentIds: master.participants.map((entry) => entry.studentId) });
    if (heldAhead.some((period) => !period.ids.has(master.id) && !period.teaching.has(teaching) && hasADayIn(master, period))) carry.newToWeeks.add(master.id);
  }
  // Asked only of a year that has been published, and only about the lessons this window's periods do not hold.
  const unheld = periods.length === 0 ? [] : window.masters.filter((master) => !master.isParked && !laid.has(master.id)).map((master) => master.id);
  if (unheld.length > 0) {
    const had = await tx.publishedLesson.findMany({
      where: { academicYearId: window.academicYearId, masterLessonId: { in: unheld } },
      distinct: ['masterLessonId'],
      select: { masterLessonId: true },
    });
    const seen = new Set(had.map((row) => row.masterLessonId));
    // One that is a lesson that went, made again under another id with the same teaching and the same weeks (after a Generera), comes to no week it did not have.
    const contentOf = (lesson: LaidLesson) => `${teachingOf(lesson)}|${lesson.startDate?.toISOString() ?? ''}|${lesson.endDate?.toISOString() ?? ''}`;
    const went = new Set(carry.publishedBefore.filter((lesson) => !lesson.isParked && !byId.has(lesson.id)).map(contentOf));
    for (const id of unheld) {
      const master = byId.get(id)!;
      const again = went.has(contentOf({ ...master, extraGroupIds: master.extraGroups.map((entry) => entry.studentGroupId), studentIds: master.participants.map((entry) => entry.studentId) }));
      if (!seen.has(id) && !again) carry.newToWeeks.add(id);
    }
  }
  return carry;
}

/** The rows of `ahead` that were moved for their date (`asked`), and of those from a passed day what that day was published with (`found`). */
interface OriginsAhead {
  asked: ReadonlySet<string>;
  found: Awaited<ReturnType<typeof originTemplates>>;
}

async function originsAhead(tx: PrismaClient, window: DraftWindow, ahead: ReadonlyMap<string, readonly AheadRow[]>): Promise<OriginsAhead> {
  const rows = [...ahead].flatMap(([masterLessonId, of]) => of.flatMap((row) => (row.movedFromDate ? [{ id: row.id, movedFromDate: row.movedFromDate, masterLessonId }] : [])));
  return { asked: new Set(rows.map((row) => row.id)), found: await originTemplates(tx, window.schoolId, window.academicYearId, rows) };
}

/** The extra classes and named pupils a lesson of the draft has. */
function audienceOf(lesson: PublishedMaster): Audience {
  return {
    groupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
    studentIds: lesson.participants.map((entry) => entry.studentId),
  };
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

/** The recorded rows' details are read this many at a time. */
const PENDING_CHUNK = 5000;
/** A set statement over this many rows: long enough to be few, short enough to be a statement and not an hour. */
const SET_CHUNK = 10000;

/** What the matching asks of a recorded row (pending-rows.ts), for these calendar lessons between two days. */
function pendingRowDetails(tx: PrismaClient, ids: readonly string[], validFrom: string, validTo: string) {
  return tx.$queryRaw<Array<Omit<PendingRow, 'calendarLessonId' | 'masterLessonId'> & { id: string }>>(Prisma.sql`
    SELECT c."id", c."date"::text AS "date", c."startsAt", c."endsAt", c."subjectId", c."studentGroupId", c."status"::text AS "status", c."roomId",
           (c."note" IS NOT NULL AND c."note" <> '') AS "noted",
           ARRAY(SELECT g."studentGroupId" FROM "CalendarLessonGroups" g WHERE g."calendarLessonId" = c."id") AS "extraGroupIds",
           ARRAY(SELECT p."studentId" FROM "CalendarLessonStudents" p WHERE p."calendarLessonId" = c."id" AND p."moveId" IS NULL) AS "pupilIds",
           EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id" AND t."role" = 'SUBSTITUTE') AS "substitute",
           EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id") AS "attended",
           EXISTS (SELECT 1 FROM "LessonLogs" l WHERE l."calendarLessonId" = c."id") AS "logged",
           c."movedFromDate"::text AS "movedFromDate", c."movedFromStartsAt" AS "movedFromStart", c."movedFromEndsAt" AS "movedFromEnd"
      FROM "CalendarLessons" c
     WHERE c."id" = ANY(${ids}::uuid[]) AND ${PART_DAY} >= ${validFrom}::date AND ${PART_DAY} <= ${validTo}::date
     ORDER BY c."id"
  `);
}

/**
 * The rows recorded for the window: which they are in one statement of the record alone, and then what each is and what hangs on it a chunk of ids at a time, by
 * key. NO JOIN of the record with the calendar: recorded in one transaction with the regeneration that deleted the lessons, the record has no statistics when the
 * publication reads it, the planner takes it for one row, and it then drove a nested loop that scanned the school's whole date range of CalendarLessons once for each
 * recorded row (26 040 rows: 340 million buffer reads, 151 s in the one statement; measured with auto_explain). Two statements that each look rows up by key cannot
 * be planned like that, whatever the statistics say.
 */
export async function readPendingRows(tx: PrismaClient, window: DraftWindow): Promise<PendingRow[]> {
  const recorded = await tx.$queryRaw<Array<{ id: string; masterLessonId: string }>>(Prisma.sql`
    SELECT "calendarLessonId" AS "id", "masterLessonId" FROM "PublicationPendingRemovals"
     WHERE "academicYearId" = ${window.academicYearId}::uuid
     ORDER BY "calendarLessonId"
  `);
  const masterOf = new Map(recorded.map((row) => [row.id, row.masterLessonId]));
  const rows: PendingRow[] = [];
  for (let from = 0; from < recorded.length; from += PENDING_CHUNK) {
    const ids = recorded.slice(from, from + PENDING_CHUNK).map((row) => row.id);
    const details = await pendingRowDetails(tx, ids, window.validFrom, window.validTo);
    for (const { id, ...rest } of details) rows.push({ calendarLessonId: id, masterLessonId: masterOf.get(id)!, ...rest });
  }
  return rows;
}

/**
 * Of these recorded rows, the ones the next publication would adopt, by its own match and decision (pending-rows.ts) of the draft as it stands: there is a lesson made again on their day and
 * time. The other recorded rows of the same days, subjects and classes are matched beside them, since two that claim one lesson are adopted by neither.
 *
 * KNOWN LIMIT (granskningen av #861, F6). Rows of other subjects, classes and days are not read, so a moved pass can give way here for want of the row that holds a lesson standing over
 * it, and a pass moved into its time then be answered as adopted where the publication keeps the first one: four of 90 258 random cases, all with two rows of one original time.
 */
export async function rowsToBeAdopted(
  tx: PrismaClient,
  school: { schoolId: string; academicYearId: string },
  ids: readonly string[],
  now = new Date(),
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { schoolId, academicYearId } = school;
  const asked = await tx.calendarLesson.findMany({ where: { schoolId, id: { in: [...ids] } }, select: { date: true, movedFromDate: true, subjectId: true, studentGroupId: true } });
  if (asked.length === 0) return new Set();
  // Every recorded row that could claim a lesson on a day one of these does: a claim is made on the day a row stands on, or on the day it was moved from.
  const days = [...new Set(asked.flatMap((row) => [row.date, row.movedFromDate]).flatMap((date) => (date ? [date.getTime()] : [])))].map((time) => new Date(time));
  const recorded = await tx.publicationPendingRemoval.findMany({
    where: {
      schoolId,
      academicYearId,
      calendarLesson: {
        schoolId,
        subjectId: { in: [...new Set(asked.map((row) => row.subjectId))] },
        studentGroupId: { in: [...new Set(asked.map((row) => row.studentGroupId))] },
        OR: [{ date: { in: days } }, { movedFromDate: { in: days } }],
      },
    },
    select: { calendarLessonId: true, masterLessonId: true, calendarLesson: { select: { date: true, movedFromDate: true } } },
  });
  if (recorded.length === 0) return new Set();
  const masterOf = new Map(recorded.map((row) => [row.calendarLessonId, row.masterLessonId]));
  const today = await schoolDayFor(tx, recorded.map((row) => row.calendarLesson));
  const own = recorded.map((row) => partDayOf(row.calendarLesson, today).toISOString().slice(0, 10)).sort();
  const details = await pendingRowDetails(tx, [...masterOf.keys()], own[0]!, own[own.length - 1]!);
  const rows: PendingRow[] = details.map(({ id, ...rest }) => ({ calendarLessonId: id, masterLessonId: masterOf.get(id)!, ...rest }));
  const { timezone } = await tx.school.findUniqueOrThrow({ where: { id: schoolId }, select: { timezone: true } });
  const match = matchPendingRows(rows, await readDraftMasters(tx, academicYearId), timezone, now);
  // As settlePendingRemovals asks it: a claim is on the day of match.stands, which for a cancelled pass that was moved is the day it was moved from.
  const claimed = [...new Set(match.stands.values())].map(parseUtcDate);
  const taken = await tx.calendarLesson.findMany({ where: { schoolId, masterLessonId: { in: match.masterIds }, date: { in: claimed } }, select: { masterLessonId: true, date: true } });
  // Only a moved pass asks the weeks (decidePendingRows).
  const standing = match.moved?.size ? (await rowsStanding(tx, match, rows)).standing : undefined;
  const decision = decidePendingRows(rows, match, new Set(taken.map((row) => `${row.masterLessonId}:${row.date.toISOString().slice(0, 10)}`)), now, standing);
  const theirs = new Set(ids);
  return new Set(decision.adopt.map((item) => item.calendarLessonId).filter((id) => theirs.has(id)));
}

/**
 * What the calendar holds already of the matched masters, for decidePendingRows: the dates their rows of the window are on (`taken`), and, where a moved pass asks (movedAsks),
 * their rows with the week each is a lesson of and where it stands (`standing`). The recorded rows are not among the latter: they are the ones being decided.
 */
async function rowsStanding(
  tx: PrismaClient,
  match: PendingMatch,
  recorded: readonly PendingRow[],
  window?: Pick<DraftWindow, 'validFrom' | 'validTo'>,
): Promise<{ taken: Set<string>; standing: StandingRow[] }> {
  const taken = new Set<string>();
  const standing: StandingRow[] = [];
  if (match.masterIds.length === 0) return { taken, standing };
  const mine = new Set(recorded.map((row) => row.calendarLessonId));
  const asks = movedAsks(match);
  const inWindow = window ? Prisma.sql`("date" >= ${window.validFrom}::date AND "date" <= ${window.validTo}::date) OR` : Prisma.empty;
  const rows = await tx.$queryRaw<Array<StandingRow & { id: string; date: string }>>(Prisma.sql`
    SELECT "id", "masterLessonId", "date"::text AS "date", date_trunc('week', COALESCE("movedFromDate", "date"))::date::text AS "week", "startsAt", "endsAt", "status"::text AS "status"
      FROM "CalendarLessons"
     WHERE "masterLessonId" = ANY(${match.masterIds}::uuid[])
       AND (${inWindow} "date" = ANY(${asks.days}::date[]) OR date_trunc('week', COALESCE("movedFromDate", "date"))::date = ANY(${asks.weeks}::date[]))
  `);
  for (const row of rows) {
    if (!window || (row.date >= window.validFrom && row.date <= window.validTo)) taken.add(`${row.masterLessonId}:${row.date}`);
    if (!mine.has(row.id)) standing.push(row);
  }
  return { taken, standing };
}

/** A set statement over `items`, SET_CHUNK at a time. */
async function inChunks<T>(items: readonly T[], run: (chunk: T[]) => Promise<unknown>): Promise<void> {
  for (let from = 0; from < items.length; from += SET_CHUNK) await run(items.slice(from, from + SET_CHUNK));
}

/**
 * The rows the publication is about to write (adopt, take), locked in ASCENDING ID ORDER before any of them is written: the order every other writer of lesson rows takes
 * them in (a pupil's move, app.lesson_pupil_move; a register save; an edit: `ORDER BY id`, common/lock-order.ts). A write statement that is left to take the rows as its plan
 * reaches them (the heap order of a bitmap scan, which is not the order of the ids) can hold a row that a writer in id order waits for while it waits for a row that writer holds:
 * a deadlock that the database ends by aborting one of the two, and when it is the publication it is the work of minutes (g556: forced with two rows). The ids are cut in
 * ascending order, so the chunks lock the rows in that order too.
 */
export async function lockRowsInIdOrder(tx: PrismaClient, ids: readonly string[]): Promise<void> {
  await inChunks([...ids].sort(), async (chunk) => {
    await tx.$queryRaw(Prisma.sql`SELECT count(*)::int FROM (SELECT 1 FROM "CalendarLessons" WHERE "id" = ANY(${chunk}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE) AS locked`);
  });
}

/** The days of what a publication says, in date order, and the same day in id order: the answer is cut at twenty entries, and rows come out of a read in the order of their (random) ids. */
const byDay = (a: { date: string; calendarLessonId: string }, b: { date: string; calendarLessonId: string }) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.calendarLessonId < b.calendarLessonId ? -1 : a.calendarLessonId > b.calendarLessonId ? 1 : 0;

/** A row a publication is about to take, with what says whether anyone worked with it. */
interface TakenRow {
  calendarLessonId: string;
  date: string;
  /** The day the row was moved from, where it was moved for its date: which publication governs it (partDayOf). */
  movedFromDate?: string | null;
  masterLessonId: string;
  roomId: string | null;
  substitute: boolean;
  noted: boolean;
  logged: boolean;
}

/**
 * What the rows about to go carried (PUB_DAY_OPS_LOST says all of it, g549 L-1), read BEFORE they are taken. A note to the substitute counts as the lesson's log; the
 * publisher learns only that one exists (app.substitute_noted_lessons). A changed room is judged against the room the lesson was published with: the snapshot of the
 * publication that was valid on the day has it. The rest (pupil moves, absence decisions, open cover requests) hang on the row.
 */
async function lostWith(tx: PrismaClient, rows: readonly TakenRow[], segments: readonly ValiditySegment[]): Promise<LostDayOperation[]> {
  const ids = rows.map((row) => row.calendarLessonId);
  const sorted = [...rows].sort(byDay);
  const noted = await substituteNotedLessons(tx, ids);
  const also = await dayOperationsOf(tx, ids);
  const publishedRooms = await publishedPlacesOf(tx, sorted, segments);
  return sorted
    .map((row): LostDayOperation => {
      const published = publishedRooms.get(row.calendarLessonId);
      const hanging = also.get(row.calendarLessonId);
      return {
        calendarLessonId: row.calendarLessonId,
        date: row.date,
        substitute: row.substitute,
        note: row.noted,
        lessonLog: row.logged || noted.has(row.calendarLessonId),
        roomChanged: published !== undefined && published.roomId !== row.roomId,
        pupilMove: hanging?.pupilMove ?? false,
        absenceCover: hanging?.absenceCover ?? false,
        coverRequest: hanging?.coverRequest ?? false,
        dayMoved: hanging?.dayMoved ?? false,
      };
    })
    .filter(carriesDayOperation);
}

/**
 * The rows are taken as they were when they were READ, which may be seconds ago: a register saved for one of them since (it holds the row FOR SHARE while it saves, and the
 * delete waits for it and then takes the register with the row, ON DELETE CASCADE), or a cancellation, makes it a row the publication may not take (the one rule, mayBeTaken).
 * Asked again here, in the statement that deletes. A row that fails it stays, an orphan; the lesson is laid out beside it as for any row that was not taken.
 * The rows go with what hangs on them (ON DELETE CASCADE: the teachers, the extra classes, the pupils, the notes, the activities), each by its key: the plans of those cascades
 * are made against the tables as they are now (plan-hygiene.ts).
 * The statement answers what it took: a row it passes over is neither counted as removed nor named among what was lost (PUB_DAY_OPS_LOST), since it stands (g624 F7).
 */
async function takeRows(tx: PrismaClient, ids: readonly string[], now: Date): Promise<Set<string>> {
  const gone = new Set<string>();
  await forBigKeyWrite(tx, ids.length, () =>
    inChunks(ids, async (chunk) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        DELETE FROM "CalendarLessons" c
         WHERE c."id" = ANY(${chunk}::uuid[]) AND c."status" = 'SCHEDULED' AND c."startsAt" > ${now}
           AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")
        RETURNING c."id"
      `);
      for (const row of rows) gone.add(row.id);
    }),
  );
  return gone;
}

/** The lessons on the tray that the draft has noted what they may keep of (tray-rows.ts). */
function trayHoldsOfDraft(masters: readonly PublishedMaster[]): TrayHold[] {
  return masters.flatMap((master) => (master.isParked && master.trayRows ? [{ id: master.id, keeps: master.trayRows as unknown as TrayKeeps }] : []));
}

/**
 * THE TRAY (S2b). A restore of a version, or the board's Ångra, in Utkast has noted what a lesson on the tray may keep of its calendar (tray-rows.ts). The rows
 * of the window outside it go now, as a row that nobody adopts goes: the families are told and the publication says what hung on them. Before the moves, so that a
 * row that is taken is not moved.
 */
async function settleTrayNotes(
  tx: PrismaClient,
  window: DraftWindow,
  holds: readonly TrayHold[],
  segments: readonly ValiditySegment[],
): Promise<{ removed: number; lostDayOperations: LostDayOperation[]; changedMasterIds: string[] }> {
  if (holds.length === 0) return { removed: 0, lostDayOperations: [], changedMasterIds: [] };
  const rows = await tx.$queryRaw<TakenRow[]>(Prisma.sql`
    SELECT c."id" AS "calendarLessonId", c."masterLessonId" AS "masterLessonId", c."date"::text AS "date", c."movedFromDate"::text AS "movedFromDate", c."roomId" AS "roomId",
           (c."note" IS NOT NULL AND c."note" <> '') AS "noted",
           EXISTS (SELECT 1 FROM "CalendarLessonTeachers" x WHERE x."calendarLessonId" = c."id" AND x."role" = 'SUBSTITUTE') AS "substitute",
           EXISTS (SELECT 1 FROM "LessonLogs" l WHERE l."calendarLessonId" = c."id") AS "logged"
      FROM "CalendarLessons" c
      JOIN ${trayHoldsSql(holds)} ON c."masterLessonId" = t."id"
     WHERE ${outsideTrayKeepsSql(Prisma.sql`t."keeps"`)}
       AND ${PART_DAY} >= ${window.validFrom}::date AND ${PART_DAY} <= ${window.validTo}::date
       AND ${reconcilableRowsSql(window.now)}
  `);
  if (rows.length === 0) return { removed: 0, lostDayOperations: [], changedMasterIds: [] };
  const ids = rows.map((row) => row.calendarLessonId);
  await lockRowsInIdOrder(tx, ids);
  const lost = await lostWith(tx, rows, segments);
  const gone = await takeRows(tx, ids, window.now);
  return {
    removed: gone.size,
    lostDayOperations: lost.filter((operation) => gone.has(operation.calendarLessonId)),
    changedMasterIds: [...new Set(rows.filter((row) => gone.has(row.calendarLessonId)).map((row) => row.masterLessonId))],
  };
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
 *
 * A BIG SCHOOL (E9, "Publiceringen klarar en stor skola"). A school that makes its lessons again in Utkast records every upcoming row, and the publication
 * settles them all in its one transaction (120 s when it was written; 240 s in Utkast since 2026-12-06). Three things limited it, each measured: the read loaded the rows with their teachers, classes and pupils as
 * relations, and Prisma binds one id per row for each (Postgres takes 32 767, so 51 840 rows failed on the read and 25 920 went through); every adoption was an
 * UPDATE of its own, 7 ms a row on the database of the measure and 17 ms or more to the production one (the round trip, measured in #569), so 120 s ended at about 16 000 rows there and at about 7 000 here; and the ids of the rows to release and to take went in an `IN` list, one
 * bind each. Now the rows are read in plain SQL, the ids at once and then their details a chunk of ids at a time (what hangs on a row is an EXISTS or an array of the one statement), matched in memory
 * against the masters by an index of (subject, class, weekday), and written with a set statement: the adoptions as one UPDATE over `unnest` arrays, the release and
 * the removal as `= ANY(array)`, in chunks of a size that keeps each statement short. Bound parameters are a handful whatever the size of the school.
 *
 * A cancelled row ahead and without attendance on the time of a lesson made again with other participants is adopted and given the lesson's (rewriteCopies, at
 * most five statements for every 5 000 rows): still cancelled, but the day it is reinstated it says who the lesson is for. A row that has begun or has attendance keeps what it has.
 */
export async function settlePendingRemovals(
  tx: PrismaClient,
  window: DraftWindow,
  segments: readonly ValiditySegment[],
  /** The masters whose taken rows are said in the answer (`takenFromTray`). */
  leftTheTray: (masterLessonId: string) => boolean = () => false,
): Promise<{ adopted: number; removed: number; keptRows: KeptRow[]; lostDayOperations: LostDayOperation[]; changedMasterIds: string[]; takenFromTray: TakenFromTray[]; exchanged: Exchanged[] }> {
  // The read of the rows is planned by what the database knows of them, and what it knows is little in the cases that matter (a school's rows laid out an hour ago have
  // no statistics, and then the rows of a chunk are reached through a bitmap scan of the school's whole range, row security asked of every row of it: 11 to 16 s for a chunk of
  // five thousand, measured on Postgres 17 with 60 760 rows), or it is compiled at length where JIT is on, Postgres's own default (statistics fresh: the read is 90 ms and the
  // database compiles it for 4.7 s: 13 reads, 65 s). Production sets jit = off in its configuration file, so there only the first case is met; JIT is turned off here for
  // a database that has it on. No bitmap scan and no JIT for the read, which reaches the rows by their key (0.27 s a chunk in the first case, 0.09 s in the second). The bitmap scan is on
  // again after it; JIT stays off for the rest of this transaction (SET LOCAL), whose statements are many and short.
  await tx.$executeRawUnsafe('SET LOCAL jit = off');
  await tx.$executeRawUnsafe('SET LOCAL enable_bitmapscan = off');
  const rows = await readPendingRows(tx, window);
  await tx.$executeRawUnsafe('SET LOCAL enable_bitmapscan = on');
  if (rows.length === 0) return { adopted: 0, removed: 0, keptRows: [], lostDayOperations: [], changedMasterIds: [], takenFromTray: [], exchanged: [] };

  // Which masters each row could be an instance of, by (subject, class, weekday) (pending-rows.ts), then the dates those masters already have rows on, and then
  // what each row is: adopted, kept, taken or released.
  const match = matchPendingRows(rows, window.masters, window.timezone, window.now);
  const { taken, standing } = await rowsStanding(tx, match, rows, window);
  const decision = decidePendingRows(rows, match, taken, window.now, standing);
  // What the publication says (PUB_DAY_OPS_LOST, PUB_ROWS_KEPT) lists the days in date order, and the same day in id order: the answer is cut at twenty entries, and
  // the rows come out of the read in the order of their (random) ids, which is no order a reader can use and not the one the record was written in.
  const keptRows: KeptRow[] = decision.adopt
    .filter((item) => item.kept)
    .map((item) => ({ calendarLessonId: item.calendarLessonId, date: item.date, masterLessonId: item.masterLessonId }))
    .sort(byDay);
  const remove = decision.remove.map((row) => row.calendarLessonId);
  const release = decision.release;
  const changedMasterIds = decision.changedMasterIds;
  await lockRowsInIdOrder(tx, [...decision.adopt.map((item) => item.calendarLessonId), ...decision.remove.map((row) => row.calendarLessonId)]);
  const lostDayOperations = await lostWith(
    tx,
    decision.remove.map((row) => ({ calendarLessonId: row.calendarLessonId, date: row.date, movedFromDate: row.movedFromDate, masterLessonId: row.masterLessonId, roomId: row.roomId, substitute: row.substitute, noted: row.noted, logged: row.logged })),
    segments,
  );
  // The adoptions, as set statements (`updatedAt` as the client's own update would write it), then the release of the records, then the removal. A removed row
  // goes with what hangs on it (ON DELETE CASCADE), the record included.
  //
  // The join of the rows with the `unnest` is planned without nested loops (`enable_nestloop` off for these statements only). Under row security the update's own
  // conditions make the planner reach the rows through the school's whole range of the table, and for rows it has no statistics for (a school's rows written an hour
  // ago, a record written minutes ago) it expects one row, so it nested-looped the 10 000 `unnest` rows against it: 260 million comparisons, 75 s for one chunk
  // (auto_explain). A hash join over the same rows is 20 ms. The condition on the ids beside the join (`= ANY`) is kept so that the rows are read by their key.
  //
  // NO `try`/`finally` around the statement: one that fails aborts the transaction, which is the end of the setting too (SET LOCAL), and a restoring statement in a
  // `finally` is refused with 25P02 ("current transaction is aborted") and then REPLACES the error that matters: a deadlock (40P01, which `isWriteConflict` answers
  // as 409 "försök igen"), a refusal of row security (42501), a trigger's own refusal. The caller (and the preview, which turns the message into a gate) would
  // be told that the transaction was aborted and not why.
  //
  // `updatedAt` is the API's clock when the rows are written, as the client's own update wrote it, and not `now()`, which is the instant the transaction began: the calendar
  // feed makes every event's SEQUENCE from this column (calendar-feed/ics.ts), and a publication of a large school may have been open for a minute or two, in which another
  // writer's cancellation would otherwise come after a later stamp (g558, the same in propagate-template.ts).
  // A row taken by the lesson that stands where it was moved to is that lesson's ordinary pass, and is no longer marked as moved (decision.home, pending-rows.ts).
  const home = new Set(decision.home);
  const adoptions = decision.adopt.map((item) => ({ id: item.calendarLessonId, master: item.masterLessonId, home: home.has(item.calendarLessonId) }));
  await inChunks(adoptions, (chunk) =>
    withoutNestedLoops(tx, () =>
      tx.$executeRaw(Prisma.sql`
        UPDATE "CalendarLessons" c SET "masterLessonId" = v."master", "updatedAt" = ${new Date().toISOString()}::timestamptz,
               "movedFromDate" = CASE WHEN v."home" THEN NULL ELSE c."movedFromDate" END,
               "movedFromStartsAt" = CASE WHEN v."home" THEN NULL ELSE c."movedFromStartsAt" END,
               "movedFromEndsAt" = CASE WHEN v."home" THEN NULL ELSE c."movedFromEndsAt" END,
               "movedFromRoomId" = CASE WHEN v."home" THEN NULL ELSE c."movedFromRoomId" END
          FROM unnest(${chunk.map((item) => item.id)}::uuid[], ${chunk.map((item) => item.master)}::uuid[], ${chunk.map((item) => item.home)}::boolean[]) AS v("id", "master", "home")
         WHERE c."id" = ANY(${chunk.map((item) => item.id)}::uuid[]) AND c."id" = v."id"
      `),
    ),
  );
  // The rows follow the lesson that adopted them (adoptedRowsFollowTheirLesson): the teacher and the room it has now, where they are not what the lesson they were laid for was published with.
  let exchanged: Exchanged[] = [];
  {
    const mastersOf = new Map(window.masters.map((master) => [master.id, master]));
    const recorded = new Map(rows.map((row) => [row.calendarLessonId, row]));
    const places = await publishedPlacesOf(
      tx,
      decision.adopt
        .filter((item) => !item.kept)
        .map((item) => ({ calendarLessonId: item.calendarLessonId, date: item.date, movedFromDate: recorded.get(item.calendarLessonId)!.movedFromDate, masterLessonId: recorded.get(item.calendarLessonId)!.masterLessonId })),
      segments,
    );
    const follow = decision.adopt.flatMap((item) => {
      const was = places.get(item.calendarLessonId);
      const master = mastersOf.get(item.masterLessonId);
      if (item.kept || !was || !master) return [];
      const now = { roomId: master.roomId, teacherId: master.teacherId, coTeacherId: coTeacherOf(master) ?? null };
      return was.roomId !== now.roomId || was.teacherId !== now.teacherId || was.coTeacherId !== now.coTeacherId ? [{ id: item.calendarLessonId, was, now }] : [];
    });
    if (follow.length > 0) exchanged = byAdoptingLesson(await adoptedRowsFollowTheirLesson(tx, window, follow), decision.adopt);
  }
  // A cancelled row adopted by a lesson made again with other participants is given the lesson's (E9, beslutet ~22:10): still cancelled, but the day it is reinstated it says
  // who the lesson is for. The rows are locked by the adoption above.
  const mastersById = new Map(window.masters.map((master) => [master.id, master]));
  const rowById = new Map(rows.map((row) => [row.calendarLessonId, row]));
  const copies: CopyRewrite[] = decision.adopt
    .filter((item) => item.rewrite)
    .map((item) => {
      const row = rowById.get(item.calendarLessonId)!;
      const master = mastersById.get(item.masterLessonId)!;
      return {
        id: item.calendarLessonId,
        has: { groupIds: row.extraGroupIds, studentIds: row.pupilIds },
        after: { groupIds: master.extraGroups.map((entry) => entry.studentGroupId), studentIds: master.participants.map((entry) => entry.studentId) },
      };
    });
  const late = new Set((await rewriteCopies(tx, window.schoolId, window.now, copies)).skipped);
  // A row that was given attendance, or marked held (COMPLETED), between the read and the write above is left as it was: it too keeps its participants, and the publication says so (PUB_ROWS_KEPT). One clock (`now`) is the publication's for the read and for the choice, so a row does not begin in between.
  if (late.size > 0) {
    keptRows.push(...decision.adopt.filter((item) => late.has(item.calendarLessonId)).map((item) => ({ calendarLessonId: item.calendarLessonId, date: item.date, masterLessonId: item.masterLessonId })));
    keptRows.sort(byDay);
  }
  await inChunks(release, (chunk) => tx.$executeRaw(Prisma.sql`DELETE FROM "PublicationPendingRemovals" WHERE "calendarLessonId" = ANY(${chunk}::uuid[])`));
  // Who stands on the rows of a lesson from the tray is read before they go: an assignment goes with its row (ON DELETE CASCADE).
  const fromTray = decision.remove.filter((row) => leftTheTray(row.masterLessonId));
  const assigned: Array<{ id: string; teacherId: string }> = [];
  await inChunks(fromTray.map((row) => row.calendarLessonId), async (chunk) => {
    assigned.push(
      ...(await tx.$queryRaw<Array<{ id: string; teacherId: string }>>(Prisma.sql`
        SELECT "calendarLessonId" AS "id", "teacherId" FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = ANY(${chunk}::uuid[]) AND "role" <> 'SUBSTITUTE'
      `)),
    );
  });
  const gone = await takeRows(tx, remove, window.now);
  return {
    adopted: decision.adopt.length,
    removed: gone.size,
    keptRows,
    lostDayOperations: lostDayOperations.filter((operation) => gone.has(operation.calendarLessonId)),
    changedMasterIds: [...changedMasterIds],
    takenFromTray: trayLessonsTaken(fromTray.filter((row) => gone.has(row.calendarLessonId)), assigned, window.timezone),
    exchanged,
  };
}

/** The teachers taken off the rows, each once a lesson that adopted them, both in id order. */
function byAdoptingLesson(off: ReadonlyArray<{ id: string; teacherId: string }>, adopted: ReadonlyArray<{ calendarLessonId: string; masterLessonId: string }>): Exchanged[] {
  if (off.length === 0) return [];
  const lessonOf = new Map(adopted.map((item) => [item.calendarLessonId, item.masterLessonId]));
  const found = new Map<string, Set<string>>();
  for (const { id, teacherId } of off) {
    const lessonId = lessonOf.get(id)!;
    found.set(lessonId, (found.get(lessonId) ?? new Set<string>()).add(teacherId));
  }
  return [...found].sort(([a], [b]) => a.localeCompare(b)).map(([lessonId, teachers]) => ({ lessonId, teacherIds: [...teachers].sort() }));
}

/** One entry a lesson, as its first row in time was laid: the lesson's own place, before a move for the day (moved-from.ts). */
function trayLessonsTaken(rows: readonly PendingRow[], assigned: ReadonlyArray<{ id: string; teacherId: string }>, timezone: string): TakenFromTray[] {
  const onRow = new Map<string, string[]>();
  for (const { id, teacherId } of assigned) onRow.set(id, [...(onRow.get(id) ?? []), teacherId]);
  const found = new Map<string, { lesson: LaidLesson; teachers: Set<string> }>();
  for (const row of [...rows].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())) {
    const entry = found.get(row.masterLessonId) ?? {
      lesson: {
        id: row.masterLessonId,
        subjectId: row.subjectId,
        studentGroupId: row.studentGroupId,
        extraGroupIds: row.extraGroupIds,
        studentIds: row.pupilIds,
        teacherId: null,
        coTeacherId: null,
        roomId: row.roomId,
        dayOfWeek: isoWeekday(row.movedFromDate ?? row.date),
        startTime: timeOfDayInZone(row.movedFromStart ?? row.startsAt, timezone),
        endTime: timeOfDayInZone(row.movedFromEnd ?? row.endsAt, timezone),
        recurrence: 'ALL_WEEKS' as const,
        startDate: null,
        endDate: null,
        isParked: false,
      },
      teachers: new Set<string>(),
    };
    for (const id of onRow.get(row.calendarLessonId) ?? []) entry.teachers.add(id);
    found.set(row.masterLessonId, entry);
  }
  return [...found.values()].map(({ lesson, teachers }) => ({ lesson, teacherIds: [...teachers].sort() }));
}

/**
 * The room and the teachers each row's lesson was PUBLISHED with, by row: the snapshot (PublishedLessons) of the publication that was valid on the row's day, for the master
 * the row belonged to. A row whose lesson is not in a snapshot has no entry (nothing to compare with, so no change is claimed). One query per publication, over the
 * lessons and not the rows.
 */
async function publishedPlacesOf(
  tx: PrismaClient,
  rows: ReadonlyArray<{ calendarLessonId: string; date: string; movedFromDate?: string | null; masterLessonId: string }>,
  segments: readonly ValiditySegment[],
): Promise<Map<string, LessonPlace>> {
  const byPublication = new Map<string, Set<string>>();
  const publicationOf = new Map<string, string>();
  const today = await schoolDayFor(tx, rows);
  for (const row of rows) {
    const day = partDayOf({ date: new Date(`${row.date}T00:00:00.000Z`), movedFromDate: row.movedFromDate ? new Date(`${row.movedFromDate}T00:00:00.000Z`) : null }, today).toISOString().slice(0, 10);
    const segment = segments.find((candidate) => candidate.from <= day && day <= candidate.to);
    if (!segment) continue;
    publicationOf.set(row.calendarLessonId, segment.publicationId);
    const masters = byPublication.get(segment.publicationId) ?? new Set<string>();
    masters.add(row.masterLessonId);
    byPublication.set(segment.publicationId, masters);
  }
  const places = new Map<string, LessonPlace>();
  for (const [publicationId, masterIds] of byPublication) {
    const lessons = await tx.publishedLesson.findMany({
      where: { publicationId, masterLessonId: { in: [...masterIds] } },
      select: { masterLessonId: true, roomId: true, teacherId: true, coTeacherId: true },
    });
    for (const lesson of lessons) places.set(`${publicationId}:${lesson.masterLessonId}`, { roomId: lesson.roomId, teacherId: lesson.teacherId, coTeacherId: coTeacherOf(lesson) ?? null });
  }
  const byRow = new Map<string, LessonPlace>();
  for (const row of rows) {
    const key = `${publicationOf.get(row.calendarLessonId)}:${row.masterLessonId}`;
    const place = places.get(key);
    if (place) byRow.set(row.calendarLessonId, place);
  }
  return byRow;
}

/** Where a lesson has a row stand and who teaches it: what an adopted row is compared by. */
export interface LessonPlace {
  roomId: string | null;
  teacherId: string | null;
  coTeacherId: string | null;
}

/**
 * A row a lesson has adopted follows the lesson, as a row of a lesson that is changed does (propagateTemplateChange, the rule of the move): the lead teacher only on a row whose lead is
 * the teacher of the lesson it was published with and that no vikarie holds, and the room only on a row still in the room that lesson was published with, so that a room changed for a
 * day stays. A lesson made again with another teacher, or a half put together again with the lesson it was cut from, had its rows adopted and left with the old teacher and the old
 * room, which the draft no longer says (found in E6-2b). The rows that may not be written are left as they are: they have begun, or have attendance, or are kept (`kept`). Nothing is
 * sent for a row whose lesson has the teacher and the room it was published with, which is nearly all of them. A row already in the new lesson's room is written too where it says a new
 * room (roomChangedFromId): it is the lesson's own room now.
 *
 * Answers who was taken off which row and is not on it now: the teachers' notices are told them.
 */
export async function adoptedRowsFollowTheirLesson(
  tx: PrismaClient,
  window: Pick<DraftWindow, 'schoolId' | 'now'>,
  adopted: ReadonlyArray<{ id: string; was: LessonPlace; now: LessonPlace }>,
): Promise<Array<{ id: string; teacherId: string }>> {
  // Every statement names its rows by id (c.id = ANY) beside the join on the list: joined alone, with nested loops off, it was read along the time index, through every school's coming rows.
  const teacher = adopted.filter((item) => item.was.teacherId !== item.now.teacherId);
  const coTeacher = adopted.filter((item) => item.was.coTeacherId !== item.now.coTeacherId);
  const room = adopted.filter((item) => item.was.roomId !== item.now.roomId);
  const stamp = new Date().toISOString();
  // Who a day's decision has taken off a row is not put back on it (teacherFollow): a lesson that names them is, for that row, a lesson that names nobody there.
  const keptOff = await keptOffRows(tx, [...new Set([...teacher, ...coTeacher].map((item) => item.id))]);
  const keptFrom = (id: string, teacherId: string | null): boolean => teacherId !== null && keptOff.get(id)?.has(teacherId) === true;
  const takenOff: Array<{ id: string; teacherId: string }> = [];
  // The co-teacher by the lead's rule, its assignment taken off before the lead is given (whoever takes over as lead is then not on the row twice) and the new one put there
  // after it (whoever stops being lead is then free to be it). The statements that put someone there ask whether the place is empty, as teacherFollow does: the one taken off
  // here, and one a day's decision had emptied. Dropped with nobody in their place, a co-teacher stays on a row whose lead a decision took off (they may be holding it), and
  // gives way there when the lesson names one again (no `was`: whoever stands beside on a row without a lead).
  await inChunks(coTeacher, (chunk) =>
    withoutNestedLoops(tx, async () => {
      const ids = chunk.map((item) => item.id);
      const holds = chunk.map(
        (item) =>
          item.now.teacherId !== null &&
          (item.now.coTeacherId === null || keptFrom(item.id, item.now.coTeacherId)) &&
          (item.was.teacherId === item.now.teacherId || keptFrom(item.id, item.now.teacherId)),
      );
      const off = await tx.$queryRaw<Array<{ id: string; teacherId: string }>>(Prisma.sql`
        DELETE FROM "CalendarLessonTeachers" t
         USING unnest(${ids}::uuid[], ${chunk.map((item) => item.was.coTeacherId)}::uuid[], ${holds}::boolean[]) AS v("id", "was", "holds"), "CalendarLessons" c
         WHERE t."calendarLessonId" = ANY(${ids}::uuid[]) AND t."calendarLessonId" = v."id" AND t."role" = 'ASSISTANT'
           AND (t."teacherId" = v."was" OR (v."was" IS NULL AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" h WHERE h."calendarLessonId" = t."calendarLessonId" AND h."role" = 'LEAD')))
           AND c."id" = v."id" AND c."id" = ANY(${ids}::uuid[]) AND c."startsAt" > ${window.now}
           AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")
           AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" s WHERE s."calendarLessonId" = c."id" AND s."role" = 'SUBSTITUTE')
           AND (NOT v."holds" OR EXISTS (SELECT 1 FROM "CalendarLessonTeachers" l WHERE l."calendarLessonId" = c."id" AND l."role" = 'LEAD'))
        RETURNING v."id" AS "id", t."teacherId" AS "teacherId"
      `);
      takenOff.push(...(off ?? []));
    }),
  );
  await inChunks(teacher, (chunk) =>
    withoutNestedLoops(tx, async () => {
      const ids = chunk.map((item) => item.id);
      const off = await tx.$queryRaw<Array<{ id: string; teacherId: string }>>(Prisma.sql`
        DELETE FROM "CalendarLessonTeachers" t
         USING unnest(${ids}::uuid[], ${chunk.map((item) => item.was.teacherId)}::uuid[]) AS v("id", "was"), "CalendarLessons" c
         WHERE t."calendarLessonId" = ANY(${ids}::uuid[]) AND t."calendarLessonId" = v."id" AND t."role" = 'LEAD' AND t."teacherId" = v."was"
           AND c."id" = v."id" AND c."id" = ANY(${ids}::uuid[]) AND c."startsAt" > ${window.now}
           AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")
           AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" s WHERE s."calendarLessonId" = c."id" AND s."role" = 'SUBSTITUTE')
        RETURNING v."id" AS "id", t."teacherId" AS "teacherId"
      `);
      takenOff.push(...(off ?? []));
      // The new lead takes every place no lead holds (the statements below ask); another lead given for the day stays.
      const give = chunk.filter((item) => item.now.teacherId !== null && !keptFrom(item.id, item.now.teacherId));
      if (give.length === 0) return;
      // Who takes over as lead is listed once: their co-teacher assignment goes (a lesson whose two teachers changed places has had it taken above).
      await tx.$executeRaw(Prisma.sql`
        DELETE FROM "CalendarLessonTeachers" t
         USING unnest(${give.map((item) => item.id)}::uuid[], ${give.map((item) => item.now.teacherId)}::uuid[]) AS v("id", "teacher"), "CalendarLessons" c
         WHERE t."calendarLessonId" = ANY(${give.map((item) => item.id)}::uuid[]) AND t."calendarLessonId" = v."id" AND t."role" = 'ASSISTANT' AND t."teacherId" = v."teacher"
           AND c."id" = v."id" AND c."id" = ANY(${give.map((item) => item.id)}::uuid[]) AND c."startsAt" > ${window.now}
           AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")
           AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" s WHERE s."calendarLessonId" = c."id" AND s."role" IN ('LEAD', 'SUBSTITUTE'))
      `);
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
        SELECT ${window.schoolId}::uuid, v."id", v."teacher", 'LEAD'::"TeacherAssignmentRole"
          FROM unnest(${give.map((item) => item.id)}::uuid[], ${give.map((item) => item.now.teacherId)}::uuid[]) AS v("id", "teacher")
          JOIN "CalendarLessons" c ON c."id" = v."id"
         WHERE c."id" = ANY(${give.map((item) => item.id)}::uuid[]) AND c."startsAt" > ${window.now}
           AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")
           AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" s WHERE s."calendarLessonId" = c."id" AND (s."role" IN ('LEAD', 'SUBSTITUTE') OR s."teacherId" = v."teacher"))
      `);
    }),
  );
  await inChunks(coTeacher.filter((item) => item.now.coTeacherId !== null && !keptFrom(item.id, item.now.coTeacherId)), (chunk) =>
    withoutNestedLoops(tx, () =>
      tx.$executeRaw(Prisma.sql`
        INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
        SELECT ${window.schoolId}::uuid, v."id", v."teacher", 'ASSISTANT'::"TeacherAssignmentRole"
          FROM unnest(${chunk.map((item) => item.id)}::uuid[], ${chunk.map((item) => item.now.coTeacherId)}::uuid[]) AS v("id", "teacher")
          JOIN "CalendarLessons" c ON c."id" = v."id"
         WHERE c."id" = ANY(${chunk.map((item) => item.id)}::uuid[]) AND c."startsAt" > ${window.now}
           AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")
           AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" s WHERE s."calendarLessonId" = c."id" AND (s."role" IN ('ASSISTANT', 'SUBSTITUTE') OR s."teacherId" = v."teacher"))
      `),
    ),
  );
  await inChunks(room, (chunk) =>
    withoutNestedLoops(tx, () =>
      tx.$executeRaw(Prisma.sql`
        UPDATE "CalendarLessons" c
           SET "roomId" = CASE WHEN c."roomId" IS NOT DISTINCT FROM NULLIF(v."was", '')::uuid THEN NULLIF(v."now", '')::uuid ELSE c."roomId" END,
               ${roomChangedWhen(Prisma.sql`CASE WHEN c."roomId" IS NOT DISTINCT FROM NULLIF(v."was", '')::uuid THEN NULLIF(v."now", '')::uuid ELSE c."roomId" END`, Prisma.sql`NULLIF(v."now", '')::uuid`)},
               "movedFromRoomId" = CASE WHEN c."movedFromDate" IS NOT NULL AND c."movedFromRoomId" IS NOT DISTINCT FROM NULLIF(v."was", '')::uuid THEN NULLIF(v."now", '')::uuid ELSE c."movedFromRoomId" END,
               "updatedAt" = ${stamp}::timestamptz
          FROM unnest(${chunk.map((item) => item.id)}::uuid[], ${chunk.map((item) => item.was.roomId ?? '')}::text[], ${chunk.map((item) => item.now.roomId ?? '')}::text[]) AS v("id", "was", "now")
         WHERE c."id" = ANY(${chunk.map((item) => item.id)}::uuid[]) AND c."id" = v."id"
           AND (c."roomId" IS NOT DISTINCT FROM NULLIF(v."was", '')::uuid OR (c."movedFromDate" IS NOT NULL AND c."movedFromRoomId" IS NOT DISTINCT FROM NULLIF(v."was", '')::uuid)
                OR (c."roomChangedFromId" IS NOT NULL AND c."roomId" IS NOT DISTINCT FROM NULLIF(v."now", '')::uuid))
           AND c."startsAt" > ${window.now}
           AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")
      `),
    ),
  );
  // A cancelled pass is locked and keeps its lesson's teachers (held-passes.ts). Written above, it keeps the lesson's new ones for those roles, or its release would follow
  // from a teacher it no longer has. The same passes as above: ahead, without a register, without a vikarie.
  await inChunks([...new Set([...teacher, ...coTeacher])], (chunk) =>
    withoutNestedLoops(tx, () =>
      setKeptTeachers(
        tx,
        chunk.map((item) => ({
          id: item.id,
          lead: item.was.teacherId === item.now.teacherId ? undefined : item.now.teacherId,
          co: item.was.coTeacherId === item.now.coTeacherId ? undefined : item.now.coTeacherId,
          wasLead: item.was.teacherId,
          wasCo: item.was.coTeacherId,
        })),
        Prisma.sql`AND c."startsAt" > ${window.now}
          AND NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id")
          AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" s WHERE s."calendarLessonId" = c."id" AND s."role" = 'SUBSTITUTE')`,
      ),
    ),
  );
  // Two who changed places stand on the row still: only who is on it in neither place is gone from it.
  const after = new Map(adopted.map((item) => [item.id, [item.now.teacherId, item.now.coTeacherId]]));
  return takenOff.filter((row) => !after.get(row.id)?.includes(row.teacherId));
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
  window: Pick<DraftWindow, 'schoolId' | 'academicYearId' | 'masters' | 'now'>,
): Promise<number> {
  const { count } = await tx.publicationPendingRemoval.deleteMany({
    where: {
      academicYearId: window.academicYearId,
      masterLessonId: { notIn: window.masters.map((master) => master.id) },
      calendarLesson: { is: { schoolId: window.schoolId, startsAt: { lte: window.now } } },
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

