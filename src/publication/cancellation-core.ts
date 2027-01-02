import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { keptOffRows } from '../cover/cover-decisions';
import { forBigKeyWrite } from '../database/plan-hygiene';
import type { Prisma, PrismaClient } from '@prisma/client';
import { insertInPieces } from '../common/insert-pieces';
import { todayInZone, zonedTimeToUtc } from '../common/utils/time';
import { runsOn } from '../calendar/lesson-recurrence';
import { movedRowUnder, NOT_MOVED, type MarkedRow, schoolDayFor } from '../calendar/moved-from';
import { sharedRoomsTake } from '../calendar/shared-room-day';
import { isoWeekday, publishSkips, timeToString } from '../calendar/publish-days';
import { landingContextOf } from './landing-context';
import { publishModeOf } from './publish-mode';
import { publishedTemplates, SLOT_SELECT, type SlotTemplate } from './published-templates';
import { followReleasedPasses, rememberLessonTeachers } from './held-passes';
import { lessonsMeetingABooking, lessonsMeetingALesson, type RoomAsk } from './room-taken';
import { selectLessons, type SelectionCandidate, type SelectionRule } from './cancellation-selection';
import type { CancellationSelectionDto } from './dto/cancellation-batch.dto';
import type { DigestLesson } from './cancellation-digest';
import type { ReversePreview } from './cancellation-batches.service';
import { ACADEMIC_YEAR_NOT_FOUND } from '../common/problems';

/*
 * THE AVBOKNING'S OWN PARTS, shared by the bulk avbokning
 * (cancellation-batches.service.ts) and the schemabrytande aktivitet that owns
 * one (schedule-activities.service.ts, activity-replacements.ts). They were
 * the lower half of the service; they moved here unchanged so that the
 * activity can cancel, reinstate and credit by the same code, and so that the
 * service can call the activity's replacement sync after a re-application
 * without the two files importing each other.
 */

export const CANCELLATION_STALE = 'CANCELLATION_STALE';
export const CANCELLATION_REVERSED = 'CANCELLATION_REVERSED';
export const CANCELLATION_RANGE = 'CANCELLATION_RANGE';
export const CANCELLATION_SCOPE = 'CANCELLATION_SCOPE';
export const CANCELLATION_CREDIT = 'CANCELLATION_CREDIT';

export const asDay = (value: Date): string => value.toISOString().slice(0, 10);
export const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
export const clock = (value: Date | null): string | null => (value ? value.toISOString().slice(11, 16) : null);
export const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);

export const CANDIDATE_SELECT = {
  id: true,
  date: true,
  startsAt: true,
  endsAt: true,
  status: true,
  note: true,
  subjectId: true,
  studentGroupId: true,
  studentGroup: { select: { name: true, gradeLevel: true } },
  subject: { select: { name: true } },
  extraGroups: { select: { studentGroupId: true, studentGroup: { select: { gradeLevel: true } } } },
  _count: { select: { attendanceRecords: true } },
} as const satisfies Prisma.CalendarLessonSelect;

export type CandidateRow = Prisma.CalendarLessonGetPayload<{ select: typeof CANDIDATE_SELECT }>;

export const toCandidate = (row: CandidateRow): SelectionCandidate => ({
  id: row.id,
  date: asDay(row.date),
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  status: row.status,
  attendance: row._count.attendanceRecords,
  studentGroupId: row.studentGroupId,
  gradeLevel: row.studentGroup.gradeLevel,
  groupName: row.studentGroup.name,
  subjectId: row.subjectId,
  subjectName: row.subject.name,
  extraGroups: row.extraGroups.map((entry) => ({
    studentGroupId: entry.studentGroupId,
    gradeLevel: entry.studentGroup.gradeLevel,
  })),
  note: row.note,
});

export interface StoredSelection {
  academicYearId: string;
  name: string;
  cause: 'EVENT' | 'MANUAL';
  fromDate: string;
  toDate: string;
  startTime: string | null;
  endTime: string | null;
  scope: 'SCHOOL' | 'GRADES' | 'GROUPS';
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  groupIds: string[];
}

export const BATCH_SELECT = {
  id: true,
  academicYearId: true,
  name: true,
  cause: true,
  fromDate: true,
  toDate: true,
  startTime: true,
  endTime: true,
  scope: true,
  minGradeLevel: true,
  maxGradeLevel: true,
  groupIds: true,
  cancelled: true,
  createdAt: true,
  createdByUserId: true,
  reversedAt: true,
  reinstated: true,
  skippedRoomTaken: true,
  notifies: true,
  _count: { select: { credits: true } },
} as const satisfies Prisma.CancellationBatchSelect;

export type BatchRow = Prisma.CancellationBatchGetPayload<{ select: typeof BATCH_SELECT }>;

export function storedSelection(row: BatchRow): StoredSelection {
  return {
    academicYearId: row.academicYearId,
    name: row.name,
    cause: row.cause as 'EVENT' | 'MANUAL',
    fromDate: asDay(row.fromDate),
    toDate: asDay(row.toDate),
    startTime: clock(row.startTime),
    endTime: clock(row.endTime),
    scope: row.scope as StoredSelection['scope'],
    minGradeLevel: row.minGradeLevel,
    maxGradeLevel: row.maxGradeLevel,
    groupIds: row.groupIds,
  };
}

/** A selected lesson as the digest reads it. */
export const digestLessonOf = (lesson: SelectionCandidate): DigestLesson => ({
  id: lesson.id,
  date: lesson.date,
  subjectId: lesson.subjectId,
  studentGroupId: lesson.studentGroupId,
  extraGroups: lesson.extraGroups,
});

/** The lessons a reversal reinstates, as the digest reads them. */
export async function digestLessonsOf(tx: PrismaClient, rows: ReadonlyArray<{ id: string }>): Promise<DigestLesson[]> {
  if (rows.length === 0) return [];
  const lessons = await tx.calendarLesson.findMany({
    where: { id: { in: rows.map((row) => row.id) } },
    select: {
      id: true,
      date: true,
      subjectId: true,
      studentGroupId: true,
      extraGroups: { select: { studentGroupId: true } },
    },
  });
  return lessons.map((lesson) => ({ ...lesson, date: asDay(lesson.date) }));
}

export function ruleOf(selection: StoredSelection, timezone: string, now: Date): SelectionRule {
  return {
    scope: selection.scope,
    minGradeLevel: selection.minGradeLevel,
    maxGradeLevel: selection.maxGradeLevel,
    groupIds: selection.groupIds,
    startTime: selection.startTime,
    endTime: selection.endTime,
    timezone,
    now,
  };
}

/** The cross-field rules a DTO cannot state, with the fields named. Mirrors the CHECKs. */
export function checkSelection(dto: CancellationSelectionDto): StoredSelection {
  if (dto.toDate < dto.fromDate) {
    throw new BadRequestException({ message: 'toDate: avbokningens sista dag ligger före den första.', code: CANCELLATION_RANGE });
  }
  if ((day(dto.toDate).getTime() - day(dto.fromDate).getTime()) / 86_400_000 > 30) {
    throw new BadRequestException({ message: 'toDate: en avbokning gäller högst 31 dagar.', code: CANCELLATION_RANGE });
  }
  if ((dto.startTime === undefined) !== (dto.endTime === undefined) || (dto.startTime && dto.endTime && dto.startTime >= dto.endTime)) {
    throw new BadRequestException({
      message: 'startTime/endTime: ett tidsfönster har en början före sitt slut, eller utelämnas helt.',
      code: CANCELLATION_RANGE,
    });
  }
  const span = dto.minGradeLevel !== undefined || dto.maxGradeLevel !== undefined;
  const groups = dto.groupIds !== undefined && dto.groupIds.length > 0;
  const scopeOk =
    dto.scope === 'SCHOOL'
      ? !span && !groups
      : dto.scope === 'GRADES'
        ? dto.minGradeLevel !== undefined && dto.maxGradeLevel !== undefined && dto.minGradeLevel <= dto.maxGradeLevel && !groups
        : groups && !span;
  if (!scopeOk) {
    throw new BadRequestException({
      message:
        'scope: SCHOOL anger varken årskurser eller grupper, GRADES anger minGradeLevel och maxGradeLevel i ordning, GROUPS anger groupIds.',
      code: CANCELLATION_SCOPE,
    });
  }
  return {
    academicYearId: dto.academicYearId,
    name: dto.name.trim(),
    cause: dto.cause,
    fromDate: dto.fromDate,
    toDate: dto.toDate,
    startTime: dto.startTime ?? null,
    endTime: dto.endTime ?? null,
    scope: dto.scope,
    minGradeLevel: dto.scope === 'GRADES' ? dto.minGradeLevel! : null,
    maxGradeLevel: dto.scope === 'GRADES' ? dto.maxGradeLevel! : null,
    groupIds: dto.scope === 'GROUPS' ? [...new Set(dto.groupIds!)] : [],
  };
}

/**
 * The dates a credit is written for: a whole-day batch's dates that lie
 * after the school's today and on which the batch cancels a lesson — a day
 * that had teaching to count. A day with a time window, or one already under
 * way, could be partly held, and a credit for all of it would count the held
 * part twice.
 */
export function creditDatesOf(selection: StoredSelection, matched: readonly SelectionCandidate[], today: string): string[] {
  if (selection.startTime !== null) return [];
  return [...new Set(matched.map((lesson) => lesson.date))].filter((date) => date > today).sort();
}

/** One credit per date for the school or the span, one per group per date for GROUPS. */
export function creditTargetsOf(
  selection: StoredSelection,
): Array<{ studentGroupId: string | null; minGradeLevel: number | null; maxGradeLevel: number | null }> {
  if (selection.scope === 'GROUPS') {
    return selection.groupIds.map((studentGroupId) => ({ studentGroupId, minGradeLevel: null, maxGradeLevel: null }));
  }
  return [{ studentGroupId: null, minGradeLevel: selection.minGradeLevel, maxGradeLevel: selection.maxGradeLevel }];
}

/**
 * The lessons a batch's selection takes now that it does not hold yet: what a
 * publish, a refill or a moved lesson has put into its days since. Never an
 * activity's replacement lesson, which stands in the cancelled ones' place.
 */
export async function pendingLessons(tx: PrismaClient, schoolId: string, row: BatchRow, timezone: string): Promise<SelectionCandidate[]> {
  const selection = storedSelection(row);
  const rows = await tx.calendarLesson.findMany({
    where: {
      schoolId,
      studentGroup: { is: { academicYearId: selection.academicYearId } },
      date: { gte: day(selection.fromDate), lte: day(selection.toDate) },
      batchLessons: { none: { batchId: row.id } },
      activityLinks: { none: {} },
    },
    select: CANDIDATE_SELECT,
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
  });
  return selectLessons(rows.map(toCandidate), ruleOf(selection, timezone, new Date())).matched;
}

/** Cancels the rows into the batch, keeping each one's note to give back. */
export async function cancelInto(
  tx: PrismaClient,
  schoolId: string,
  batchId: string,
  selection: Pick<StoredSelection, 'cause' | 'name'>,
  lessons: readonly SelectionCandidate[],
): Promise<number> {
  if (lessons.length === 0) return 0;
  // Each row of the batch is checked against its lesson by key: the plans a connection kept from tables of a page or two are thrown away first when it is thousands (plan-hygiene.ts, L-1).
  // In pieces (common/insert-pieces.ts): a batch covers up to 31 days, and a month of a school's lessons in one statement held the loop 0.3 s.
  await forBigKeyWrite(tx, lessons.length, () =>
    insertInPieces(
      lessons.map((lesson) => ({ batchId, calendarLessonId: lesson.id, schoolId, previousNote: lesson.note })),
      (data) => tx.cancellationBatchLesson.createMany({ data }),
    ),
  );
  // They stop following their lessons: what each lesson's teachers are now is kept (held-passes.ts).
  await rememberLessonTeachers(tx, lessons.map((lesson) => lesson.id));
  const { count } = await tx.calendarLesson.updateMany({
    where: {
      id: { in: lessons.map((lesson) => lesson.id) },
      status: 'SCHEDULED',
      startsAt: { gt: new Date() },
      attendanceRecords: { none: {} },
    },
    data: { status: 'CANCELLED', cancelCause: selection.cause, note: `Inställd: ${selection.name}` },
  });
  // Read and written in one transaction under the publication lock; a row
  // that changed in between (a cancel, a vikarie's first register) means the
  // preview no longer says what this would do.
  if (count !== lessons.length) throw stale();
  return count;
}

export { publishedTemplates, SLOT_SELECT, type SlotTemplate };

/**
 * A cancelled lesson carried back to the template's slot of its own week (see relocationsOf): where it stood, where it goes, and the
 * room and the LEAD the template gives it there.
 */
export interface Relocation {
  id: string;
  previousNote: string | null;
  from: string;
  to: string;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
  leadId: string | null;
  coTeacherId: string | null;
}

type Slot = { to: string; startsAt: Date; endsAt: Date; roomId: string | null; leadId: string | null; coTeacherId: string | null };

const shiftDay = (iso: string, by: number): string => new Date(Date.parse(`${iso}T00:00:00.000Z`) + by * 86_400_000).toISOString().slice(0, 10);

/**
 * A row that stands off its template's slot with no template change to account for it: the master was last written before the batch
 * was made, so the row was an exception when the batch took it (the class teacher moved the lesson for its date, a lesson was moved by
 * hand). Its own slot is the lesson, and a reversal puts it back there. DIRECT only: a DRAFT snapshot has no `updatedAt`, and a
 * publication writes the row where the grundschema says.
 */
function standsAsException(template: SlotTemplate | null, batch: BatchRow, lesson: { masterLessonId: string | null }): boolean {
  return (
    template !== null &&
    lesson.masterLessonId !== null &&
    template.isParked !== true &&
    template.updatedAt !== undefined &&
    template.updatedAt <= batch.createdAt
  );
}

/**
 * THE LESSON THAT A TEMPLATE MOVED OUT FROM UNDER A BATCH IS STILL THE CLASS'S LESSON THAT WEEK.
 *
 * A DIRECT school's edit of the template moves the rows it can carry (reconcilableLessons: SCHEDULED, ahead, no register) and
 * writes no row for the new day, so a lesson the batch had cancelled stays cancelled at the old slot and the new slot has no row:
 * the week's lesson is the cancelled one. When the batch is taken back it is that row that is the lesson, and deleting it (as a
 * row whose lesson already runs where the template says is deleted) leaves the class without it until the next publication.
 * So it goes to the template's slot of its own week: the date of the template's weekday in the row's ISO week, the template's own
 * hours, room and LEAD, provided that
 *
 *   - the school is DIRECT (a DRAFT school's publication writes the new day itself, and the row there is deleted as before);
 *   - the master lesson is there, is not parked, and was written after the batch was made (a row that was an exception before it
 *     is not carried: standsAsException);
 *   - the slot is ahead and the template runs on that date (its weeks and its dates), as propagateTemplateChange's standsAt asks,
 *     and the date is a day of the year that no lov and no closure of the class takes, as a publication asks (publishSkips): a
 *     row on such a day is deleted as before;
 *   - no other row of the master stands on that date already (a publication wrote it, and a batch still on took it: it is the
 *     lesson, and it may be one of THIS batch's, which is reinstated by the ordinary way; or another cancelled row of this batch
 *     came first): then the lesson is where it runs now and the old row is deleted, as before.
 *
 * The room is asked about at the new slot, in the template's room, like a reinstated lesson's (reversePlan). Three queries for the
 * year, the lov and the closures and one for all the rows' target days, none when no row is carried.
 *
 * A LESSON MOVED FOR ITS DATE is judged by the rule of every writer of the template (movedRowUnder, moved-from.ts), in DRAFT too:
 * no publication carries a cancelled row. It stays where it stands (`judged` STAYS) while the lesson stands where it was moved
 * from, or while the new place in that week has begun; it is carried to that place otherwise, moved no longer; and it is deleted
 * (`judged` GONE) when the lesson has no day there, or the day has its row already.
 */
async function relocationsOf(
  tx: PrismaClient,
  schoolId: string,
  batch: BatchRow,
  lessons: ReadonlyArray<{ id: string; date: Date; startsAt: Date; endsAt: Date; masterLessonId: string | null; studentGroupId: string } & MarkedRow>,
  templates: ReadonlyMap<string, SlotTemplate | null>,
  timezone: string,
  now: Date,
): Promise<{ slots: Map<string, Slot>; judged: Map<string, 'STAYS' | 'GONE'> }> {
  const slots = new Map<string, Slot>();
  const judged = new Map<string, 'STAYS' | 'GONE'>();
  const direct = (await publishModeOf(tx, schoolId)) === 'DIRECT';
  const today = await schoolDayFor(tx, lessons);
  const wanted: Array<Slot & { id: string; masterLessonId: string; studentGroupId: string; startTime: Date; endTime: Date; marked: boolean }> = [];
  for (const lesson of lessons) {
    const template = templates.get(lesson.id) ?? null;
    if (template === null || lesson.masterLessonId === null || template.isParked === true) continue;
    const exception = standsAsException(template, batch, lesson);
    const verdict = movedRowUnder(
      lesson,
      { ...template, startTime: timeToString(template.startTime), endTime: timeToString(template.endTime) },
      { timezone, now, today },
    );
    let to: string;
    let startsAt: Date;
    let endsAt: Date;
    if (verdict) {
      // Nothing was written to the lesson since the batch: the move is as the batch took it.
      if (exception || verdict.kind !== 'RETURNS') {
        judged.set(lesson.id, !exception && verdict.kind === 'GONE' ? 'GONE' : 'STAYS');
        continue;
      }
      ({ date: to, startsAt, endsAt } = verdict);
    } else {
      if (!direct || exception || template.updatedAt === undefined || runsAt(template, lesson, timezone)) continue;
      const date = asDay(lesson.date);
      to = shiftDay(shiftDay(date, 1 - isoWeekday(date)), template.dayOfWeek - 1);
      startsAt = zonedTimeToUtc(to, timeToString(template.startTime), timezone);
      endsAt = zonedTimeToUtc(to, timeToString(template.endTime), timezone);
      if (startsAt <= now || !runsOn(template, day(to))) continue;
    }
    wanted.push({
      marked: verdict !== null,
      id: lesson.id,
      masterLessonId: lesson.masterLessonId,
      studentGroupId: lesson.studentGroupId,
      startTime: template.startTime,
      endTime: template.endTime,
      to,
      startsAt,
      endsAt,
      roomId: template.roomId ?? null,
      leadId: template.teacherId ?? null,
      coTeacherId: template.coTeacherId ?? null,
    });
  }
  // A moved row that has nowhere to go is deleted: its date is no longer its own, and the lesson's place is not open to it.
  const settled = () => {
    for (const entry of wanted) if (entry.marked && !slots.has(entry.id)) judged.set(entry.id, 'GONE');
    return { slots, judged };
  };
  if (wanted.length === 0) return settled();

  // The days the school has: inside the year, and not a lov or a closure of the class. DIRECT's own edit does not ask (divergence (3)
  // of propagate-template.ts), but a publication would not have written the row, and a reversal is a new way to put one there.
  const year = await tx.academicYear.findUnique({ where: { id: batch.academicYearId }, select: { startDate: true, endDate: true } });
  if (!year) return settled();
  const targets = wanted.map((entry) => entry.to).sort();
  const landing = await landingContextOf(tx, batch.academicYearId, targets[0]!, targets[targets.length - 1]!, timezone);
  const open = wanted.filter(
    (entry) =>
      entry.to >= asDay(year.startDate) &&
      entry.to <= asDay(year.endDate) &&
      publishSkips({ studentGroupId: entry.studentGroupId, startTime: entry.startTime, endTime: entry.endTime }, entry.to, landing) === null,
  );
  if (open.length === 0) return settled();

  const there = await tx.calendarLesson.findMany({
    // Not the rows being carried (a template moved to another hour of the same day has its new slot on the very date the old row
    // stands on), but every other row of the lesson, also one of this batch that already runs at the template (a publication wrote
    // it and the batch took it, S7): the lesson is there, and the old row is deleted, not carried to stand beside it.
    where: {
      id: { notIn: wanted.map((entry) => entry.id) },
      masterLessonId: { in: [...new Set(open.map((entry) => entry.masterLessonId))] },
      date: { in: [...new Set(open.map((entry) => day(entry.to)))] },
    },
    select: { masterLessonId: true, date: true },
  });
  const taken = new Set(there.map((entry) => `${entry.masterLessonId}|${asDay(entry.date)}`));
  // A snapshot holds no key to its rooms: one that is gone since would be refused on the row. DIRECT's is the master's own.
  const named = direct ? [] : [...new Set(open.flatMap((entry) => (entry.roomId === null ? [] : [entry.roomId])))];
  const rooms = named.length === 0 ? null : new Set((await tx.room.findMany({ where: { id: { in: named } }, select: { id: true } })).map((room) => room.id));
  for (const entry of open) {
    const key = `${entry.masterLessonId}|${entry.to}`;
    if (taken.has(key)) continue;
    taken.add(key);
    const roomId = rooms && entry.roomId !== null && !rooms.has(entry.roomId) ? null : entry.roomId;
    slots.set(entry.id, { to: entry.to, startsAt: entry.startsAt, endsAt: entry.endsAt, roomId, leadId: entry.leadId, coTeacherId: entry.coTeacherId });
  }
  return settled();
}

/** Does the template run this row's lesson at exactly this date and slot? */
export function runsAt(template: SlotTemplate | null, row: { date: Date; startsAt: Date; endsAt: Date }, timezone: string): boolean {
  if (template === null) return false;
  const date = asDay(row.date);
  return (
    template.dayOfWeek === isoWeekday(date) &&
    zonedTimeToUtc(date, timeToString(template.startTime), timezone).getTime() === row.startsAt.getTime() &&
    zonedTimeToUtc(date, timeToString(template.endTime), timezone).getTime() === row.endsAt.getTime() &&
    runsOn(template, row.date)
  );
}

/**
 * `only` narrows the plan to some of the batch's lessons (an activity that
 * changes puts back the lessons it no longer takes, and keeps the rest);
 * without it the credits dated today or later go too, which a narrowed plan
 * leaves to its caller.
 */
export interface ReverseOptions {
  only?: ReadonlySet<string>;
}

/** Where one lesson of a batch would stand if it were put back: its slot and the room it would be in, before the room is asked. */
export interface PlacedLesson {
  entry: { previousNote: string | null };
  lesson: { id: string; date: Date; roomId: string | null };
  moved: Slot | null;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
}

/**
 * The first half of reversePlan: which of the batch's lessons can come back at all, and where each would stand (the template's slot
 * of its week where the template moved, else its own), with the lessons the template moved out from under the batch told apart.
 * Exported for the adapter probe's oracle, which asks the rooms one lesson at a time as reversePlan did before it asked them once.
 */
export async function placeCandidates(tx: PrismaClient, schoolId: string, row: BatchRow, timezone: string, options: ReverseOptions = {}) {
  const lessons = await tx.cancellationBatchLesson.findMany({
    where: { batchId: row.id, ...(options.only ? { calendarLessonId: { in: [...options.only] } } : {}) },
    // In the lessons' own order: what the plan carries is written one lesson at a time in the plan's order, and every other writer of these rows
    // takes them by id. Without it the order is the database's, and two reads of one transaction may differ (an ANALYZE between them is enough).
    orderBy: { calendarLessonId: 'asc' },
    select: {
      previousNote: true,
      calendarLesson: {
        select: {
          id: true,
          date: true,
          startsAt: true,
          endsAt: true,
          status: true,
          cancelCause: true,
          roomId: true,
          masterLessonId: true,
          studentGroupId: true,
          movedFromDate: true,
          movedFromStartsAt: true,
          movedFromEndsAt: true,
          _count: { select: { attendanceRecords: true } },
        },
      },
    },
  });
  const now = new Date();
  const candidates = lessons.filter(
    (entry) =>
      entry.calendarLesson.status === 'CANCELLED' &&
      entry.calendarLesson.cancelCause === row.cause &&
      entry.calendarLesson.startsAt > now &&
      entry.calendarLesson._count.attendanceRecords === 0,
  );
  const templateMoved: ReversePreview['removedTemplateMoved'] = [];
  // The slot the lesson runs at NOW. A publish since the batch materialises the
  // template's new day, and the batch takes that row too (S7); reinstating the
  // old day's row as well would give the class the lesson twice that week, at a
  // slot no timetable has any more. A DIRECT edit writes no row for the new day
  // (see relocationsOf).
  const templates = await publishedTemplates(
    tx,
    schoolId,
    row.academicYearId,
    candidates.map((entry) => entry.calendarLesson),
  );
  // A lesson moved for its date is judged in the week it was moved FROM (movedRowUnder), so the published template of that week answers for it, not that of the week it stands in.
  const moved = candidates.flatMap(({ calendarLesson: c }) => (c.movedFromDate ? [{ id: c.id, masterLessonId: c.masterLessonId, date: c.movedFromDate }] : []));
  for (const [id, template] of await publishedTemplates(tx, schoolId, row.academicYearId, moved)) if (template) templates.set(id, template);
  // A DIRECT edit of the template since the batch moved only the rows it could carry (the SCHEDULED ones), and wrote no row where
  // the cancelled one stood in the way: a lesson whose template moved and whose new day has no row is the class's lesson that
  // week, and it goes to the template's slot (relocation) instead of being deleted with the old one.
  const relocation = await relocationsOf(tx, schoolId, row, candidates.map((entry) => entry.calendarLesson), templates, timezone, now);
  // First where each lesson would stand, then whether its room is free there, asked once for all of them: the room test was two
  // statements for every lesson that has a room (a day of a school's lessons was hundreds of statements before anything was written).
  const placed: PlacedLesson[] = [];
  for (const entry of candidates) {
    const lesson = entry.calendarLesson;
    const template = templates.get(lesson.id) ?? null;
    const moved = relocation.slots.get(lesson.id) ?? null;
    const judged = relocation.judged.get(lesson.id);
    // Off the template's slot and carried nowhere: the template moved and the new day already has its row (or is no day of the
    // school's), and this one is deleted. Unless nothing moved the lesson: a row that was an exception when the batch took it
    // stands where it stands, and is put back there. A lesson moved for its date is `judged` by the move's own rule.
    if (judged === 'GONE' || (judged === undefined && moved === null && !runsAt(template, lesson, timezone) && !standsAsException(template, row, lesson))) {
      templateMoved.push({ lessonId: lesson.id, date: asDay(lesson.date) });
      continue;
    }
    const startsAt = moved?.startsAt ?? lesson.startsAt;
    const endsAt = moved?.endsAt ?? lesson.endsAt;
    // The room the lesson will have: the template's where it is carried to the template's slot, else its own.
    placed.push({ entry, lesson, moved, startsAt, endsAt, roomId: moved ? moved.roomId : lesson.roomId });
  }
  return { placed, templateMoved, notReinstatable: lessons.length - candidates.length };
}

/** The credits of the batch dated today or later, which a whole reversal takes back (a narrowed one leaves them to its caller). */
export async function creditIdsOf(tx: PrismaClient, row: BatchRow, timezone: string, options: ReverseOptions = {}): Promise<string[]> {
  if (options.only) return [];
  const today = asDay(todayInZone(timezone));
  const credits = await tx.cancellationBatchCredit.findMany({
    where: { batchId: row.id, credit: { is: { date: { gte: day(today) } } } },
    orderBy: { creditId: 'asc' },
    select: { creditId: true },
  });
  return credits.map((entry) => entry.creditId);
}

export async function reversePlan(
  tx: PrismaClient,
  schoolId: string,
  row: BatchRow,
  timezone: string,
  options: ReverseOptions = {},
) {
  const { placed, templateMoved, notReinstatable } = await placeCandidates(tx, schoolId, row, timezone, options);
  const skipped: ReversePreview['skippedRoomTaken'] = [];
  const reinstate: Array<{ id: string; previousNote: string | null }> = [];
  const relocate: Relocation[] = [];
  // The room's other SCHEDULED lessons, and its live bookings (the booking flow's own predicate: PENDING or APPROVED), over the
  // slot. A lesson there is no taking when the room is a shared one that holds both classes' pupils (Delade salar): asked only
  // of those that found one, and a booking only of those that found no lesson that took the room.
  const asks: RoomAsk[] = placed.flatMap((p) => (p.roomId === null ? [] : [{ lessonId: p.lesson.id, roomId: p.roomId, startsAt: p.startsAt, endsAt: p.endsAt }]));
  const meetsLesson = await lessonsMeetingALesson(tx, schoolId, asks);
  const shares = await sharedRoomsTake(tx, schoolId, asks.filter((ask) => meetsLesson.has(ask.lessonId)));
  const takenByLesson = (id: string) => meetsLesson.has(id) && !shares.has(id);
  const meetsBooking = await lessonsMeetingABooking(tx, asks.filter((ask) => !takenByLesson(ask.lessonId)));
  for (const { entry, lesson, moved, startsAt, endsAt, roomId } of placed) {
    if (roomId !== null) {
      const byLesson = takenByLesson(lesson.id);
      if (byLesson || meetsBooking.has(lesson.id)) {
        skipped.push({ lessonId: lesson.id, date: moved?.to ?? asDay(lesson.date), roomId, by: byLesson ? 'LESSON' : 'BOOKING' });
        continue;
      }
    }
    if (moved) {
      relocate.push({ id: lesson.id, previousNote: entry.previousNote, from: asDay(lesson.date), to: moved.to, startsAt, endsAt, roomId: moved.roomId, leadId: moved.leadId, coTeacherId: moved.coTeacherId });
    } else {
      reinstate.push({ id: lesson.id, previousNote: entry.previousNote });
    }
  }
  return { reinstate, relocate, skipped, templateMoved, notReinstatable, creditIds: await creditIdsOf(tx, row, timezone, options) };
}

export function stale(): ConflictException {
  return new ConflictException({
    message: 'Lektionerna i urvalet har ändrats sedan förhandsgranskningen. Granska igen.',
    code: CANCELLATION_STALE,
  });
}

export function reversed(): ConflictException {
  return new ConflictException({
    message: 'Avbokningen är redan återställd.',
    code: CANCELLATION_REVERSED,
  });
}


export type ReversalPlan = Awaited<ReturnType<typeof reversePlan>>;

/**
 * The teachers of a lesson carried to the template's slot are the template's, the LEAD as it is for a row a DIRECT edit carries
 * (propagate-template.ts) and the ASSISTANT with it: another teacher in either place goes, the template's are written, and nothing
 * of it when a vikarie holds the lesson (assignSubstitute replaced every row of it with the SUBSTITUTE, which goes with the lesson)
 * or the teacher has a row on it already. A lesson the template gives no teacher loses its LEAD, and one it gives no co-teacher its
 * ASSISTANT. One statement for each write, as the edit's.
 */
async function teachersFollowTemplate(tx: PrismaClient, lessonId: string, teacherId: string | null, coTeacherId: string | null, keptOff?: ReadonlyMap<string, unknown>): Promise<void> {
  // Nobody is beside themselves: a lesson that names one person for both is laid with them as lead (coTeacherOf).
  const beside = coTeacherId === teacherId ? null : coTeacherId;
  const unheld = { calendarLesson: { teachers: { none: { role: 'SUBSTITUTE' as const } } } };
  // A co-teacher who holds a day whose lead a decision took off stays on it where the lesson gives nobody to stand there instead, as in a publication and in Direkt (teacherFollow): the day
  // would be left with nobody. Only on a row with no lead, so this is asked before the lead goes.
  const holding = teacherId !== null && keptOff?.has(teacherId) === true && (beside === null || keptOff.has(beside));
  // The co-teacher who is not the template's goes: who takes over as lead may be that very person, and is on the row once
  // (a lesson whose two teachers changed places was left with no lead).
  await tx.calendarLessonTeacher.deleteMany({
    where: {
      calendarLessonId: lessonId,
      role: 'ASSISTANT',
      ...(beside ? { teacherId: { not: beside } } : {}),
      calendarLesson: { teachers: { ...unheld.calendarLesson.teachers, ...(holding ? { some: { role: 'LEAD' as const } } : {}) } },
    },
  });
  await tx.calendarLessonTeacher.deleteMany({
    where: { calendarLessonId: lessonId, role: 'LEAD', ...(teacherId ? { teacherId: { not: teacherId } } : {}), ...unheld },
  });
  // Who a day's decision has taken off the lesson is not put back on it (keptOffRows, teacherFollow); the lesson's lead still goes, so the day is open.
  if (teacherId && !keptOff?.has(teacherId)) await putOnLesson(tx, lessonId, teacherId, 'LEAD');
  if (beside && !keptOff?.has(beside)) await putOnLesson(tx, lessonId, beside, 'ASSISTANT');
}

/** One teacher written on one row, unless a vikarie holds it or they have a place on it already. */
async function putOnLesson(tx: PrismaClient, lessonId: string, teacherId: string, role: 'LEAD' | 'ASSISTANT'): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role")
    SELECT l."schoolId", l."id", ${teacherId}::uuid, ${role}::"TeacherAssignmentRole"
      FROM "CalendarLessons" l
     WHERE l."id" = ${lessonId}::uuid
       AND NOT EXISTS (
             SELECT 1 FROM "CalendarLessonTeachers" x
              WHERE x."calendarLessonId" = l."id"
                AND (x."role" = 'SUBSTITUTE' OR x."teacherId" = ${teacherId}::uuid))
  `;
}

/**
 * Writes a reversal plan's lessons: every reinstated row back to SCHEDULED
 * with the note it had, every relocated row carried to its template's slot,
 * every other row whose template has moved deleted, in the
 * statements the plan read them by (the guards repeated in the write). Shared
 * by a reversal of the whole batch and by an activity that puts back only some
 * of its lessons.
 */
export async function applyReinstatement(tx: PrismaClient, cause: BatchRow['cause'], plan: ReversalPlan): Promise<void> {
  const byNote = new Map<string | null, string[]>();
  for (const lesson of plan.reinstate) {
    const list = byNote.get(lesson.previousNote) ?? [];
    list.push(lesson.id);
    byNote.set(lesson.previousNote, list);
  }
  for (const [note, lessonIds] of byNote) {
    await tx.calendarLesson.updateMany({
      where: { id: { in: lessonIds }, status: 'CANCELLED', cancelCause: cause },
      data: { status: 'SCHEDULED', cancelCause: null, note },
    });
  }
  // A lesson carried to the template's slot: the same guards, and the new date, hours and room with it, and the template's teachers. Read before any is written: who a
  // day's decision keeps off each of them.
  const keptOff = await keptOffRows(tx, plan.relocate.map((move) => move.id));
  const carried: typeof plan.relocate = [];
  for (const move of plan.relocate) {
    const { count } = await tx.calendarLesson.updateMany({
      where: { id: move.id, status: 'CANCELLED', cancelCause: cause, startsAt: { gt: new Date() }, attendanceRecords: { none: {} } },
      data: {
        date: day(move.to),
        startsAt: move.startsAt,
        endsAt: move.endsAt,
        roomId: move.roomId,
        // On the lesson's room again, so no change of room for the day is left.
        roomChangedFromId: null,
        status: 'SCHEDULED',
        cancelCause: null,
        note: move.previousNote,
        // On the lesson's place now, moved or not before.
        ...NOT_MOVED,
      },
    });
    if (count > 0) carried.push(move);
  }
  // Released, a pass that kept its lesson's teachers follows the lesson from them, as a publication would have (held-passes.ts); a pass carried to another slot that kept none
  // gets the template's teachers, as before.
  const { followed } = await followReleasedPasses(tx, [...plan.reinstate.map((lesson) => lesson.id), ...carried.map((move) => move.id)]);
  for (const move of carried) {
    if (!followed.has(move.id)) await teachersFollowTemplate(tx, move.id, move.leadId, move.coTeacherId, keptOff.get(move.id));
  }
  if (plan.templateMoved.length > 0) {
    await tx.calendarLesson.deleteMany({
      where: {
        id: { in: plan.templateMoved.map((entry) => entry.lessonId) },
        status: 'CANCELLED',
        cancelCause: cause,
        startsAt: { gt: new Date() },
        attendanceRecords: { none: {} },
      },
    });
  }
}

/** The year, its timezone and the school's today; a selection's range must lie inside the year. */
export async function yearOf(
  tx: PrismaClient,
  academicYearId: string,
  selection: StoredSelection | null,
): Promise<{ timezone: string; today: string }> {
  const year = await tx.academicYear.findUnique({
    where: { id: academicYearId },
    select: { startDate: true, endDate: true, school: { select: { timezone: true } } },
  });
  if (!year) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
  if (selection && (selection.fromDate < asDay(year.startDate) || selection.toDate > asDay(year.endDate))) {
    throw new BadRequestException({
      message: `fromDate/toDate: avbokningen ligger inom läsåret (${asDay(year.startDate)}–${asDay(year.endDate)}).`,
      code: CANCELLATION_RANGE,
    });
  }
  if (selection && selection.scope === 'GROUPS') {
    const found = await tx.studentGroup.count({ where: { id: { in: selection.groupIds }, academicYearId } });
    if (found !== new Set(selection.groupIds).size) {
      throw new BadRequestException({
        message: 'groupIds: varje grupp ska vara en grupp i läsåret.',
        code: CANCELLATION_SCOPE,
      });
    }
  }
  return { timezone: year.school.timezone, today: asDay(todayInZone(year.school.timezone)) };
}
