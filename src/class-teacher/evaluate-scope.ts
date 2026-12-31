import { HttpException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { ConflictReads } from '../calendar/conflict-reads';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import { reconcilableLessons } from '../calendar/propagate-template';
import { isoWeekday, type PublishDaysContext } from '../calendar/publish-days';
import type { GradeNumbering } from '../common/grade-numbering';
import { toWallClock, zonedTimeToUtc } from '../common/utils/time';
import { schoolTimezone } from '../cover/cover-context';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import { landingContextOf } from '../publication/landing-context';
import { publishModeOf, type PublishMode } from '../publication/publish-mode';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import { boardFactsFrom, readBoardRaw, type BoardFacts, type BoardRaw, type BoardReadInput } from '../swaps/board-rules';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import type { ChangeRow, FrameInput } from './class-teacher-engine';
import type { FrameReason } from './class-teacher.types';
import { isOccasionKind } from './class-teacher.types';
import { DATE_LESSON_ORDER, DATE_LESSON_SELECT, directReadsOf, type DateLessonRow, type DatedContext, type DatedReads } from './dated-conflicts';
import { directDayReads, publishedRowsWhere, type PublishedDayReads } from './published-day';

/*
 * THE READS OF A LIST OF DRAFTS, MADE ONCE FOR ALL OF THEM (E5a, the review of the time limits, row 9).
 *
 * `ClassTeacherEngine.evaluate` judges ONE draft and reads the school as it goes: the frame, the lesson's version, the clash rule's day, the pupils of the year, the board's frames and
 * meals, the date's closures. The administrator's list of waiting drafts and a klasslärare's check judge every draft of the school or of a class in one transaction of 15 s, and judged
 * them one at a time: 29 statements for a change of room or of day, so ≈ 30 drafts used the transaction up and the list failed every 45 seconds, when the page asked again.
 *
 * An EvaluateScope belongs to ONE such transaction, and nothing is written in it. `prime` reads, for all the drafts together, what each of them would have read for itself (a statement
 * for all of the frames, one for all of the lessons' versions, the date's lessons of every date, every booking, every closure, the board's facts of every group, weekday and date), and
 * `evaluate` takes from that what its draft would have read: the same rows filtered to its own key. Nothing is a new rule. The rule keeps ONE body, and `evaluate`
 * without a scope reads as it always did (publication judges one draft in the transaction that writes it, and the preview one that is not written).
 *
 * A read the scope was not primed for (a draft it did not see) is made as the rule would have made it, once, and kept. No answer is kept beyond the scope: it holds the school as it
 * was when read, and must never outlive the transaction it was made in, nor be shared between requests.
 */

/** What the engine gives the scope that the scope must not import from it (the engine imports the scope). */
export interface ScopeDeps {
  masters: MasterLessonsService;
  frameInputOf(row: ChangeRow): FrameInput;
  askFrame(tx: PrismaClient, input: FrameInput, creating: boolean): Promise<FrameReason | null>;
  lessonState(tx: PrismaClient, layer: 'master' | 'calendar', lessonId: string): Promise<LessonState | null>;
  placedMasters(tx: PrismaClient, lessonIds: readonly string[]): Promise<Set<string>>;
}

export interface LessonState {
  version: string;
  snapshot: Record<string, unknown>;
}

/** The dated lesson a change of one date is judged by. */
export const OCCASION_SELECT = {
  id: true,
  date: true,
  movedFromDate: true,
  startsAt: true,
  endsAt: true,
  roomId: true,
  subjectId: true,
  studentGroupId: true,
  studentGroup: { select: { academicYearId: true } },
  teachers: { select: { teacherId: true } },
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
} as const;
export type OccasionRow = Prisma.CalendarLessonGetPayload<{ select: typeof OCCASION_SELECT }>;

/** The template lesson a change of the template is judged by. */
export const MASTER_INCLUDE = {
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
  subject: { select: { name: true } },
} as const;
export type MasterRow = Prisma.MasterLessonGetPayload<{ include: typeof MASTER_INCLUDE }>;

/** What a lesson that is somebody else's names of a template lesson in a clash. */
const OTHER_SELECT = {
  id: true,
  dayOfWeek: true,
  startTime: true,
  endTime: true,
  subject: { select: { name: true } },
  studentGroup: { select: { name: true } },
} as const;
export type OtherMasterRow = Prisma.MasterLessonGetPayload<{ select: typeof OTHER_SELECT }>;

/** A dated lesson of a template that a change of the template would reconcile (reconcilableLessons), as the exceptions and the removal read it. */
const RECONCILABLE_SELECT = {
  id: true,
  masterLessonId: true,
  date: true,
  startsAt: true,
  endsAt: true,
  roomId: true,
  movedFromDate: true,
  movedFromStartsAt: true,
  movedFromEndsAt: true,
  studentGroup: { select: { name: true } },
  _count: { select: { lessonLogs: true } },
} as const;
export type ReconcilableRow = Prisma.CalendarLessonGetPayload<{ select: typeof RECONCILABLE_SELECT }>;

const dayOf = (date: Date): string => date.toISOString().slice(0, 10);
const dateOf = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
/** The most rows a statement of this list is given in one VALUES list (12 parameters a row). */
const FRAME_BATCH = 400;

/**
 * Where a change of ONE DATE puts the lesson: its own date and hours, or the date and hours it is moved to, and the room it is given. One body, for the judge of a single draft and for
 * the scope that reads for all of them.
 */
export function placementOf(
  change: Pick<ChangeRow, 'kind' | 'targetDate' | 'targetStart' | 'targetEnd' | 'targetRoomId'>,
  lesson: Pick<OccasionRow, 'date' | 'startsAt' | 'endsAt' | 'roomId'>,
  timezone: string,
): { date: string; startsAt: Date; endsAt: Date; roomId: string | null } {
  let startsAt = lesson.startsAt;
  let endsAt = lesson.endsAt;
  let date = dayOf(lesson.date);
  let roomId = lesson.roomId;
  if (change.kind === 'OCCASION_MOVE' && change.targetDate && change.targetStart && change.targetEnd) {
    date = dayOf(change.targetDate);
    startsAt = zonedTimeToUtc(date, toWallClock(change.targetStart), timezone);
    endsAt = zonedTimeToUtc(date, toWallClock(change.targetEnd), timezone);
  }
  if (change.targetRoomId) roomId = change.targetRoomId;
  return { date, startsAt, endsAt, roomId };
}

export class EvaluateScope {
  /** The clash rule's own cache (conflict-reads.ts): the same reads, answered once for the whole list. */
  readonly reads = new ConflictReads();
  private readonly memo = new Map<string, Promise<unknown>>();

  private readonly frames = new Map<string, FrameReason | null>();
  private readonly states = new Map<string, LessonState | null>();
  private readonly placed = new Set<string>();
  private readonly placedAsked = new Set<string>();
  private readonly occasions = new Map<string, OccasionRow | null>();
  private readonly masterRows = new Map<string, MasterRow | null>();
  private readonly others = new Map<string, OtherMasterRow>();
  private readonly othersYears = new Set<string>();
  private readonly dateLessons = new Map<string, DateLessonRow[]>();
  private readonly datesRead = new Set<string>();
  /** For each school and year: the days the moves go to, and which of them the published calendar holds. */
  private readonly publishedDays = new Map<string, { asked: Set<string>; published: Set<string> }>();
  /** The bookings read, and the rooms and the span they were read for. */
  private bookings: { rows: Array<{ roomId: string; startsAt: Date; endsAt: Date }>; rooms: Set<string>; from: Date; to: Date } | null = null;
  /** The closures of the dates of each year, and the dates they were read for. */
  private readonly closures = new Map<string, { rows: Array<{ date: Date; userId: string | null; roomId: string | null; studentGroupId: string | null; startTime: Date; endTime: Date }>; days: Set<string> }>();
  /** `${year}|${timezone}` -> the lov and closures of the span read for it (read, not under way: a read nobody waits for is a rejection nobody handles when the transaction ends). */
  private readonly landings = new Map<string, { from: string; to: string; context: PublishDaysContext }>();
  /** A year's board, and the groups, weekdays and dates it was read for. */
  private readonly boards = new Map<string, { raw: BoardRaw; groups: Set<string>; weekdays: Set<number>; days: Set<string> }>();
  /** What a change of each template would reconcile, for the templates read; and the ones of them with a note to a substitute. */
  private readonly reconcilable = new Map<string, ReconcilableRow[]>();
  private readonly notedRows = new Set<string>();
  private noted = new Set<string>();
  /** The groups the clash rule will ask about, by the year whose basis reads their pupils. */
  private readonly groupsOfYear = new Map<string, Set<string>>();

  constructor(private readonly deps: ScopeDeps) {}

  /** A read answered once for the arguments that make its key. */
  once<T>(key: string, load: () => Promise<T>): Promise<T> {
    let answer = this.memo.get(key) as Promise<T> | undefined;
    if (!answer) {
      answer = load();
      this.memo.set(key, answer);
      answer.catch(() => this.memo.delete(key));
    }
    return answer;
  }

  // ---------------------------------------------------------------------
  // One answer for each draft, read for all of them
  // ---------------------------------------------------------------------

  async frame(tx: PrismaClient, change: ChangeRow): Promise<FrameReason | null> {
    if (this.frames.has(change.id)) return this.frames.get(change.id) ?? null;
    const reason = await this.deps.askFrame(tx, this.deps.frameInputOf(change), false);
    this.frames.set(change.id, reason);
    return reason;
  }

  async state(tx: PrismaClient, layer: 'master' | 'calendar', lessonId: string): Promise<LessonState | null> {
    const key = `${layer}|${lessonId}`;
    if (this.states.has(key)) return this.states.get(key) ?? null;
    const state = await this.deps.lessonState(tx, layer, lessonId);
    this.states.set(key, state);
    return state;
  }

  async isPlaced(tx: PrismaClient, lessonId: string): Promise<boolean> {
    if (!this.placedAsked.has(lessonId)) {
      for (const id of await this.deps.placedMasters(tx, [lessonId])) this.placed.add(id);
      this.placedAsked.add(lessonId);
    }
    return this.placed.has(lessonId);
  }

  mode(tx: PrismaClient, schoolId: string): Promise<PublishMode> {
    return this.once(`mode|${schoolId}`, () => publishModeOf(tx, schoolId));
  }

  timezone(tx: PrismaClient, schoolId: string): Promise<string> {
    return this.once(`timezone|${schoolId}`, () => schoolTimezone(tx, schoolId));
  }

  async occasion(tx: PrismaClient, lessonId: string): Promise<OccasionRow | null> {
    if (!this.occasions.has(lessonId)) this.occasions.set(lessonId, await tx.calendarLesson.findUnique({ where: { id: lessonId }, select: OCCASION_SELECT }));
    return this.occasions.get(lessonId) ?? null;
  }

  async master(tx: PrismaClient, lessonId: string): Promise<MasterRow | null> {
    if (!this.masterRows.has(lessonId)) this.masterRows.set(lessonId, await tx.masterLesson.findUnique({ where: { id: lessonId }, include: MASTER_INCLUDE }));
    return this.masterRows.get(lessonId) ?? null;
  }

  /** What the clash rule and the board read a year through: its pupils (the roster basis) and the way its årskurser are numbered. */
  datedContext(tx: PrismaClient, academicYearId: string): Promise<DatedContext> {
    return this.once(`context|${academicYearId}`, async () => {
      const year = await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { gradeNumbering: true } });
      return {
        masters: this.deps.masters,
        basis: await rostersOfYear(tx, { role: 'SCHOOL_ADMIN' }, academicYearId),
        gradeNumbering: (year?.gradeNumbering ?? 'NIOARIG') as GradeNumbering,
      };
    });
  }

  /**
   * The year's roster basis for priming, or none when the year's classes cannot be counted yet (a year two ahead of the active one: `rostersOfYear` says so with a 409). A draft that is
   * judged before the clash rule is reached (refused, out of date, gone) never asks for it, and the list must not fail for the year's sake; a draft that does reach it asks again, and
   * the failure is the one it always was (a failed read is not kept). Only the answers of the application are left for evaluate to give: a database error is not.
   */
  private async datedContextIfCounted(tx: PrismaClient, academicYearId: string): Promise<DatedContext | null> {
    try {
      return await this.datedContext(tx, academicYearId);
    } catch (error) {
      if (error instanceof HttpException) return null;
      throw error;
    }
  }

  /** The facts of ONE placement of a date, taken from the reads made for all of them. */
  dated(tx: PrismaClient, schoolId: string): DatedReads {
    const direct = directReadsOf(tx, schoolId);
    return {
      conflictReads: this.reads,
      lessonsOfDate: async (date, lessonId) => {
        if (!this.datesRead.has(date)) return direct.lessonsOfDate(date, lessonId);
        return (this.dateLessons.get(date) ?? []).filter((row) => row.id !== lessonId);
      },
      roomIsBooked: async (roomId, startsAt, endsAt) => {
        const read = this.bookings;
        if (read === null || !read.rooms.has(roomId) || startsAt < read.from || endsAt > read.to) return direct.roomIsBooked(roomId, startsAt, endsAt);
        return read.rows.some((booking) => booking.roomId === roomId && booking.startsAt < endsAt && booking.endsAt > startsAt);
      },
      datedClosures: async (placement, own) => {
        const read = this.closures.get(placement.academicYearId);
        if (!read || !read.days.has(placement.date)) return direct.datedClosures(placement, own);
        const day = dateOf(placement.date).getTime();
        return read.rows.filter(
          (row) =>
            row.date.getTime() === day &&
            ((row.userId !== null && placement.teacherIds.includes(row.userId)) ||
              (placement.roomId !== null && row.roomId === placement.roomId) ||
              (row.studentGroupId !== null && own.includes(row.studentGroupId))),
        );
      },
      landing: (academicYearId, date, timezone) => {
        const read = this.landings.get(`${academicYearId}|${timezone}`);
        return read && date >= read.from && date <= read.to ? Promise.resolve(read.context) : direct.landing(academicYearId, date, timezone);
      },
      boardFacts: (input) => this.boardFacts(tx, input),
    };
  }

  /** Whether a day is published, and its lov, from what was read for all of the moves. */
  dayReads(tx: PrismaClient, timezone: string): PublishedDayReads {
    const direct = directDayReads(tx, timezone);
    return {
      dayIsPublished: async (schoolId, academicYearId, day) => {
        const read = this.publishedDays.get(`${schoolId}|${academicYearId}`);
        return read?.asked.has(day) ? read.published.has(day) : direct.dayIsPublished(schoolId, academicYearId, day);
      },
      landing: (academicYearId, day) => {
        const read = this.landings.get(`${academicYearId}|${timezone}`);
        return read && day >= read.from && day <= read.to ? Promise.resolve(read.context) : direct.landing(academicYearId, day);
      },
    };
  }

  /** The board's facts for one lesson, from what was read for all of them, or as `readBoardFacts` reads them when the year was not primed. */
  async boardFacts(tx: PrismaClient, input: BoardReadInput): Promise<BoardFacts> {
    const read = this.boards.get(input.academicYearId);
    if (read && input.groupIds.every((id) => read.groups.has(id)) && read.weekdays.has(input.weekday) && (!input.date || read.days.has(input.date.day))) {
      return boardFactsFrom(read.raw, input);
    }
    const own = await readBoardRaw(tx, {
      academicYearId: input.academicYearId,
      schoolId: input.schoolId,
      basis: input.basis,
      groupIds: input.groupIds,
      weekdays: [input.weekday],
      days: input.date ? [input.date.day] : [],
    });
    return boardFactsFrom(own, input);
  }

  /** The template lessons a clash is named by, from the year's own read, or as the rule reads them. */
  async othersNamed(tx: PrismaClient, academicYearId: string, ids: readonly string[]): Promise<OtherMasterRow[]> {
    if (!this.othersYears.has(academicYearId)) {
      return tx.masterLesson.findMany({ where: { id: { in: [...ids] } }, select: OTHER_SELECT });
    }
    const found: OtherMasterRow[] = [];
    const missing: string[] = [];
    for (const id of ids) {
      const row = this.others.get(id);
      if (row) found.push(row);
      else missing.push(id);
    }
    if (missing.length > 0) found.push(...(await tx.masterLesson.findMany({ where: { id: { in: missing } }, select: OTHER_SELECT })));
    return found;
  }

  /** The rows of a template a change of it would reconcile, in the order of their start, as `reconcilableLessons` selects them. */
  async reconcilableOf(tx: PrismaClient, masterId: string): Promise<ReconcilableRow[]> {
    const read = this.reconcilable.get(masterId);
    if (read) return read;
    return tx.calendarLesson.findMany({ where: reconcilableLessons(masterId), select: RECONCILABLE_SELECT, orderBy: { startsAt: 'asc' } });
  }

  /** Which of the lessons have a note to a substitute: the ones read together answer from that read, any other as the function is asked. */
  async notedAmong(tx: PrismaClient, ids: readonly string[]): Promise<Set<string>> {
    const known = ids.filter((id) => this.notedRows.has(id));
    const unknown = ids.filter((id) => !this.notedRows.has(id));
    const found = new Set(known.filter((id) => this.noted.has(id)));
    if (unknown.length > 0) for (const id of await substituteNotedLessons(tx, unknown)) found.add(id);
    return found;
  }

  // ---------------------------------------------------------------------
  // Priming: what all of the drafts will ask, asked once
  // ---------------------------------------------------------------------

  async prime(tx: PrismaClient, rows: readonly ChangeRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.primeFrames(tx, rows);
    await this.primeStates(tx, rows);
    // What `evaluate` settles before it reads anything of the school (the frame refuses, the lesson is gone, the draft is out of date, a template lesson Generera wrote) is read for
    // by nobody: a list of drafts that are refused costs the statements of the frame and the versions, as it did when each was judged alone.
    const templateAll = rows.filter((row) => !isOccasionKind(row.kind) && row.masterLessonId);
    const askedMasters = [...new Set(templateAll.filter((row) => this.reachesTheRule(row, false)).map((row) => row.masterLessonId as string))];
    if (askedMasters.length > 0) {
      for (const id of await this.deps.placedMasters(tx, askedMasters)) this.placed.add(id);
      for (const id of askedMasters) this.placedAsked.add(id);
    }
    const live = rows.filter((row) => this.reachesTheRule(row, true));
    const templateRows = live.filter((row) => !isOccasionKind(row.kind) && row.masterLessonId);
    const occasionRows = live.filter((row) => isOccasionKind(row.kind) && row.calendarLessonId);
    const masterIds = [...new Set(templateRows.map((row) => row.masterLessonId as string))];
    for (const schoolId of new Set(live.map((row) => row.schoolId))) {
      await this.mode(tx, schoolId);
      await this.timezone(tx, schoolId);
    }
    await this.primeDated(tx, occasionRows);
    await this.primeTemplates(tx, templateRows, masterIds);
    await this.primeBoards(tx, occasionRows, templateRows);
    await this.primeGroups(tx);
  }

  /**
   * Whether `evaluate` goes on from this draft to the clash rule: it does not for a draft with no lesson, one the frame refuses, one whose lesson is gone or has changed since the draft
   * was written, and (for the template, once `placed` is read) a lesson Generera wrote. An answer the scope does not hold is not an answer: the draft is taken to go on, and evaluate
   * reads for it as it always did.
   */
  private reachesTheRule(row: ChangeRow, afterPlaced: boolean): boolean {
    const dated = isOccasionKind(row.kind);
    const lessonId = dated ? row.calendarLessonId : row.masterLessonId;
    if (!lessonId) return false;
    const frame = this.frames.get(row.id);
    if (frame !== undefined && frame !== null) return false;
    const state = this.states.get(`${dated ? 'calendar' : 'master'}|${lessonId}`);
    if (state === null) return false;
    if (state !== undefined && state.version !== row.baseVersion) return false;
    if (!dated && afterPlaced && this.placed.has(lessonId)) return false;
    return true;
  }

  /** The frame of every draft: the one function, called once for each row of one statement. */
  private async primeFrames(tx: PrismaClient, rows: readonly ChangeRow[]): Promise<void> {
    for (let at = 0; at < rows.length; at += FRAME_BATCH) {
      const part = rows.slice(at, at + FRAME_BATCH);
      const values = part.map((row) => {
        const input = this.deps.frameInputOf(row);
        return Prisma.sql`(${row.id}::uuid, ${input.teacherId}::uuid, ${input.studentGroupId}::uuid, ${input.kind}::"ClassTeacherChangeKind", ${input.masterLessonId}::uuid, ${input.calendarLessonId}::uuid,
          ${input.targetDate}::date, ${input.targetDayOfWeek}::integer, ${input.targetStart}::time, ${input.targetEnd}::time, ${input.targetRoomId}::uuid, ${input.keepEnd}::time)`;
      });
      const answers = await tx.$queryRaw<{ id: string; reason: string | null }[]>(Prisma.sql`
        SELECT t."id"::text AS "id", app.class_teacher_frame(t."teacher", t."class", t."kind", t."master", t."calendar", t."tdate", t."tday", t."tstart", t."tend", t."troom", t."keep", false) AS "reason"
          FROM (VALUES ${Prisma.join(values)}) AS t("id", "teacher", "class", "kind", "master", "calendar", "tdate", "tday", "tstart", "tend", "troom", "keep")`);
      const byId = new Map((answers ?? []).map((answer) => [answer.id, answer.reason]));
      // The statement answers for every row it was given; a draft it did not answer for is asked for by itself when it is judged, and never taken for a draft with no refusal.
      for (const row of part) if (byId.has(row.id)) this.frames.set(row.id, (byId.get(row.id) ?? null) as FrameReason | null);
    }
  }

  /** The version and the snapshot of every lesson the drafts name: the two functions, once for each id of one statement for each layer. */
  private async primeStates(tx: PrismaClient, rows: readonly ChangeRow[]): Promise<void> {
    const calendarIds = [...new Set(rows.filter((row) => isOccasionKind(row.kind) && row.calendarLessonId).map((row) => row.calendarLessonId as string))];
    const masterIds = [...new Set(rows.filter((row) => !isOccasionKind(row.kind) && row.masterLessonId).map((row) => row.masterLessonId as string))];
    const read = async (layer: 'calendar' | 'master', ids: string[]) => {
      if (ids.length === 0) return;
      const found = await tx.$queryRaw<{ id: string; version: string | null; snapshot: Record<string, unknown> | null }[]>(
        layer === 'calendar'
          ? Prisma.sql`SELECT l."id"::text AS "id", app.class_teacher_calendar_version(l."id") AS "version", app.class_teacher_calendar_snapshot(l."id") AS "snapshot" FROM unnest(${ids}::uuid[]) AS l("id")`
          : Prisma.sql`SELECT l."id"::text AS "id", app.class_teacher_master_version(l."id") AS "version", app.class_teacher_master_snapshot(l."id") AS "snapshot" FROM unnest(${ids}::uuid[]) AS l("id")`,
      );
      const byId = new Map((found ?? []).map((row) => [row.id, row]));
      for (const id of ids) {
        const row = byId.get(id);
        // A lesson that is not there answers with no version; a lesson the statement did not answer for is read by itself when it is judged.
        if (!row) continue;
        this.states.set(`${layer}|${id}`, row.version === null || row.snapshot === null ? null : { version: row.version, snapshot: row.snapshot });
      }
    };
    await read('calendar', calendarIds);
    await read('master', masterIds);
  }

  /** The groups the clash rule will ask about for a year: the candidates', and the ones of the lessons they are held against. */
  private groupsToRead(academicYearId: string, ids: Iterable<string>): void {
    const set = this.groupsOfYear.get(academicYearId) ?? new Set<string>();
    for (const id of ids) set.add(id);
    this.groupsOfYear.set(academicYearId, set);
  }

  /** Which of the days the moves go to are published: one statement for each school and year. */
  private async primePublishedDays(tx: PrismaClient, occasionRows: readonly ChangeRow[]): Promise<void> {
    const wanted = new Map<string, { schoolId: string; academicYearId: string; days: Set<string> }>();
    for (const row of occasionRows) {
      if (row.kind !== 'OCCASION_MOVE' || !row.targetDate) continue;
      const lesson = this.occasions.get(row.calendarLessonId as string);
      if (!lesson) continue;
      const academicYearId = lesson.studentGroup.academicYearId;
      const key = `${row.schoolId}|${academicYearId}`;
      const entry = wanted.get(key) ?? { schoolId: row.schoolId, academicYearId, days: new Set<string>() };
      entry.days.add(dayOf(row.targetDate));
      wanted.set(key, entry);
    }
    for (const [key, { schoolId, academicYearId, days }] of wanted) {
      const found = await tx.calendarLesson.groupBy({ by: ['date', 'movedFromDate'], where: publishedRowsWhere(schoolId, academicYearId, [...days]) });
      this.publishedDays.set(key, { asked: days, published: new Set(found.map((row) => dayOf(row.movedFromDate ?? row.date))) });
    }
  }

  /** The dated lessons of the changes of one date, the lessons of those dates, the bookings, the closures and the lov. */
  private async primeDated(tx: PrismaClient, occasionRows: readonly ChangeRow[]): Promise<void> {
    if (occasionRows.length === 0) return;
    const ids = [...new Set(occasionRows.map((row) => row.calendarLessonId as string))];
    for (const lesson of await tx.calendarLesson.findMany({ where: { id: { in: ids } }, select: OCCASION_SELECT })) this.occasions.set(lesson.id, lesson);
    for (const id of ids) if (!this.occasions.has(id)) this.occasions.set(id, null);
    await this.primePublishedDays(tx, occasionRows);

    interface Wanted {
      academicYearId: string;
      date: string;
      startsAt: Date;
      endsAt: Date;
      roomId: string | null;
      groups: string[];
      teachers: string[];
      timezone: string;
    }
    const wanted: Wanted[] = [];
    for (const row of occasionRows) {
      if (row.kind === 'OCCASION_CANCEL') continue;
      const lesson = this.occasions.get(row.calendarLessonId as string);
      if (!lesson) continue;
      const timezone = await this.timezone(tx, row.schoolId);
      const placed = placementOf(row, lesson, timezone);
      wanted.push({
        academicYearId: lesson.studentGroup.academicYearId,
        date: placed.date,
        startsAt: placed.startsAt,
        endsAt: placed.endsAt,
        roomId: placed.roomId,
        groups: [lesson.studentGroupId, ...lesson.extraGroups.map((group) => group.studentGroupId)],
        teachers: lesson.teachers.map((teacher) => teacher.teacherId),
        timezone,
      });
    }
    if (wanted.length === 0) return;

    // The date's lessons, every date at once.
    const dates = [...new Set(wanted.map((one) => one.date))];
    const lessons = await tx.calendarLesson.findMany({
      where: { schoolId: { in: [...new Set(occasionRows.map((row) => row.schoolId))] }, date: { in: dates.map(dateOf) }, status: { in: ['SCHEDULED', 'COMPLETED'] } },
      select: DATE_LESSON_SELECT,
      orderBy: DATE_LESSON_ORDER,
    });
    for (const date of dates) this.dateLessons.set(date, []);
    for (const lesson of lessons) this.dateLessons.get(dayOf(lesson.date))?.push(lesson);
    for (const date of dates) this.datesRead.add(date);

    // The bookings, every room and span at once.
    const rooms = [...new Set(wanted.flatMap((one) => (one.roomId ? [one.roomId] : [])))];
    if (rooms.length > 0) {
      const from = new Date(Math.min(...wanted.map((one) => one.startsAt.getTime())));
      const to = new Date(Math.max(...wanted.map((one) => one.endsAt.getTime())));
      this.bookings = {
        rows: await tx.roomBooking.findMany({
          where: { roomId: { in: rooms }, status: 'APPROVED', startsAt: { lt: to }, endsAt: { gt: from } },
          select: { roomId: true, startsAt: true, endsAt: true },
        }),
        rooms: new Set(rooms),
        from,
        to,
      };
    }

    // The closures written for the dates and the lov, each year at once.
    for (const academicYearId of new Set(wanted.map((one) => one.academicYearId))) {
      const ofYear = wanted.filter((one) => one.academicYearId === academicYearId);
      const days = [...new Set(ofYear.map((one) => one.date))];
      const teacherIds = [...new Set(ofYear.flatMap((one) => one.teachers))];
      const roomIds = [...new Set(ofYear.flatMap((one) => (one.roomId ? [one.roomId] : [])))];
      const groupIds = [...new Set(ofYear.flatMap((one) => one.groups))];
      const found = await tx.availabilityConstraint.findMany({
        where: {
          type: 'UNAVAILABLE',
          date: { in: days.map(dateOf) },
          AND: [constraintsOfYear(academicYearId)],
          OR: [
            ...(teacherIds.length > 0 ? [{ userId: { in: teacherIds } }] : []),
            ...(roomIds.length > 0 ? [{ roomId: { in: roomIds } }] : []),
            { studentGroupId: { in: groupIds } },
          ],
        },
        select: { date: true, userId: true, roomId: true, studentGroupId: true, startTime: true, endTime: true },
      });
      this.closures.set(academicYearId, { rows: found.filter((row): row is typeof row & { date: Date } => row.date !== null), days: new Set(days) });
      const sorted = [...days].sort();
      for (const timezone of new Set(ofYear.map((one) => one.timezone))) {
        const from = sorted[0]!;
        const to = sorted[sorted.length - 1]!;
        // Awaited where it is asked: a read that is left running while the next year's closures are read is one nobody waits for when that read fails, and a rejection nobody waits for ends the process.
        this.landings.set(`${academicYearId}|${timezone}`, { from, to, context: await landingContextOf(tx, academicYearId, from, to, timezone) });
      }
      this.groupsToRead(academicYearId, groupIds);
      for (const lesson of lessons) {
        this.groupsToRead(academicYearId, [lesson.studentGroupId, ...lesson.extraGroups.map((extra) => extra.studentGroupId)]);
      }
    }
  }

  /** The template lessons, the names a clash is told by, the days they are held against, and what a change of the template reconciles. */
  private async primeTemplates(tx: PrismaClient, templateRows: readonly ChangeRow[], masterIds: readonly string[]): Promise<void> {
    if (masterIds.length === 0) return;
    const lessons = await tx.masterLesson.findMany({ where: { id: { in: [...masterIds] } }, include: MASTER_INCLUDE });
    for (const lesson of lessons) this.masterRows.set(lesson.id, lesson);
    for (const id of masterIds) if (!this.masterRows.has(id)) this.masterRows.set(id, null);

    for (const academicYearId of new Set(lessons.map((lesson) => lesson.academicYearId))) {
      // The names a clash with a template lesson of the year is told by: all of them, once.
      for (const other of await tx.masterLesson.findMany({ where: { academicYearId }, select: OTHER_SELECT })) this.others.set(other.id, other);
      this.othersYears.add(academicYearId);
    }
    // The year's lessons of each weekday a draft puts a lesson on, held whole for the clash rule's reads.
    const days = new Set<string>();
    for (const row of templateRows) {
      const lesson = this.masterRows.get(row.masterLessonId as string);
      if (lesson && row.targetDayOfWeek !== null) {
        days.add(`${lesson.academicYearId}|${row.targetDayOfWeek}`);
        this.groupsToRead(lesson.academicYearId, [lesson.studentGroupId, ...lesson.extraGroups.map((extra) => extra.studentGroupId)]);
      }
    }
    for (const key of days) {
      const [academicYearId, day] = key.split('|') as [string, string];
      const whole = (await this.reads.readDayWhole(academicYearId, Number(day), () => this.deps.masters.readWholeDay(tx, academicYearId, Number(day)))) as Array<{
        studentGroupId: string;
        extraGroups: Array<{ studentGroupId: string }>;
      }>;
      for (const lesson of whole) this.groupsToRead(academicYearId, [lesson.studentGroupId, ...lesson.extraGroups.map((extra) => extra.studentGroupId)]);
    }

    // What a change of the template reconciles, for a school that publishes at once: one read for all the templates (the exceptions and the removal both read it).
    const direct = new Set<string>();
    for (const schoolId of new Set(templateRows.map((row) => row.schoolId))) if ((await this.mode(tx, schoolId)) === 'DIRECT') direct.add(schoolId);
    const wantedMasters = [...new Set(templateRows.filter((row) => direct.has(row.schoolId)).map((row) => row.masterLessonId as string))];
    if (wantedMasters.length > 0) {
      for (const id of wantedMasters) this.reconcilable.set(id, []);
      const found = await tx.calendarLesson.findMany({ where: reconcilableLessons(wantedMasters), select: RECONCILABLE_SELECT, orderBy: { startsAt: 'asc' } });
      for (const row of found) if (row.masterLessonId) this.reconcilable.get(row.masterLessonId)?.push(row);
      const moved = new Set(templateRows.filter((row) => row.kind === 'TEMPLATE_MOVE').map((row) => row.masterLessonId as string));
      const rowIds = found.filter((row) => row.masterLessonId && moved.has(row.masterLessonId)).map((row) => row.id);
      this.noted = await substituteNotedLessons(tx, rowIds);
      for (const id of rowIds) this.notedRows.add(id);
    }
  }

  /** The board's facts of every group, weekday and date of the drafts, a year at a time. */
  private async primeBoards(tx: PrismaClient, occasionRows: readonly ChangeRow[], templateRows: readonly ChangeRow[]): Promise<void> {
    interface Wanted {
      schoolId: string;
      academicYearId: string;
      groups: string[];
      weekday: number;
      day: string | null;
    }
    const wanted: Wanted[] = [];
    for (const row of occasionRows) {
      if (row.kind === 'OCCASION_CANCEL') continue;
      const lesson = this.occasions.get(row.calendarLessonId as string);
      if (!lesson) continue;
      const timezone = await this.timezone(tx, row.schoolId);
      const placed = placementOf(row, lesson, timezone);
      wanted.push({
        schoolId: row.schoolId,
        academicYearId: lesson.studentGroup.academicYearId,
        groups: [lesson.studentGroupId, ...lesson.extraGroups.map((group) => group.studentGroupId)],
        weekday: isoWeekday(placed.date),
        day: placed.date,
      });
    }
    for (const row of templateRows) {
      const lesson = this.masterRows.get(row.masterLessonId as string);
      if (!lesson || row.targetDayOfWeek === null) continue;
      wanted.push({
        schoolId: row.schoolId,
        academicYearId: lesson.academicYearId,
        groups: [lesson.studentGroupId, ...lesson.extraGroups.map((group) => group.studentGroupId)],
        weekday: row.targetDayOfWeek,
        day: null,
      });
    }
    for (const academicYearId of new Set(wanted.map((one) => one.academicYearId))) {
      const ofYear = wanted.filter((one) => one.academicYearId === academicYearId);
      const context = await this.datedContextIfCounted(tx, academicYearId);
      if (!context) continue;
      const groups = [...new Set(ofYear.flatMap((one) => one.groups))];
      const weekdays = [...new Set(ofYear.map((one) => one.weekday))];
      const days = [...new Set(ofYear.flatMap((one) => (one.day ? [one.day] : [])))];
      this.boards.set(academicYearId, {
        raw: await readBoardRaw(tx, { academicYearId, schoolId: ofYear[0]!.schoolId, basis: context.basis, groupIds: groups, weekdays, days }),
        groups: new Set(groups),
        weekdays: new Set(weekdays),
        days: new Set(days),
      });
    }
  }

  /** The groups the clash rule asks about, and their halves and pupils, read together for each year before the drafts are judged. */
  private async primeGroups(tx: PrismaClient): Promise<void> {
    for (const [academicYearId, groups] of this.groupsOfYear) {
      const asked = [...groups];
      const context = await this.datedContextIfCounted(tx, academicYearId);
      if (!context) continue;
      const found = await this.reads.groupsInPlay(tx, asked, null);
      const halves = await this.reads.halvesOfClasses(tx, asked);
      await this.reads.pupilsOf(tx, context.basis, [...new Set([...found.map((group) => group.id), ...halves.map((group) => group.id)])]);
    }
  }
}
