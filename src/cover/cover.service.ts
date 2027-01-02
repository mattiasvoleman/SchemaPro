import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { CoverDecisionKind, PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import { loadBoardStore, type BoardStore, type BoardWrites } from './board-store';
import { loadUndoStore, undoFacts, type UndoFacts, type UndoIo, type UndoStore } from './undo-store';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { gatheredInto, NotificationsService, type NoticeInput } from '../notifications/notifications.service';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { RealtimeService } from '../realtime/realtime.service';
import {
  CalendarLessonsService,
  type CoverWarning,
  type LessonForAction,
} from '../calendar/calendar-lessons.service';
import { coTeacherOf } from '../calendar/lesson-teacher-rows';
import { followReleasedPasses, forgetKeptTeachers, rememberLessonTeachers, setKeptTeachers } from '../publication/held-passes';
import { planHeldUndo, type HeldUndoInput } from './held-undo';
import { planUnkeptUndo } from './unkept-undo';
import { undoInputs } from './undo-inputs';
import { publishedTemplates } from '../publication/cancellation-core';
import type { StaffingWarning } from '../staffing/staffing-checks';
import {
  pairsStatement,
  summaryOf,
  toBoardItem,
  deriveStatus,
  type BoardItem,
  type BoardSummary,
  type DerivedStatus,
  type PairRow,
} from './cover-board';
import { mondayOf } from '../calendar/school-weeks';
import { asDay, dayBounds, dayDate, schoolTimezone } from './cover-context';
import { OTHER_SCHOOL_MS, askElsewhere, askRestored, passKey, vikarieStandings, type AlsoElsewhere, type RestoredElsewhere, type Standing } from './cover-elsewhere';
import { lockDaysOfCancelled } from '../calendar/day-lock';
import {
  decisionsOn,
  lockAbsent,
  lockLessons,
  lockLessonsTogether,
  lockTeachers,
  SUPERVISED_STUDY_NOTE,
  staleVikarie,
  vikarieLeaving,
  withNamers,
  writeDecision,
  type DecisionRow,
  type PendingNotice,
  type RemovedTeacher,
} from './cover-decisions';
import { rethrowCoverError } from './cover-errors';
import { sendNotices, settleNotices, type Gathered } from './cover-notices';
import { sendClosed, type ClosedReason } from './cover-request-notices';
import type { CoverStore, OpenQuestion, PairReads } from './cover-store';
import { readBoardParts, type BoardConfirmation, type BoardRequest } from './cover-request-reads';
import { passSummaryOf, type PassBoardItem, type PassSummary } from './supervision-board';
import { readPassBoard } from './supervision-cover-reads';
import { sendPassNotices, settlePassNotices, type PassNotice } from './supervision-notices';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import type { BulkDto, CoverDecisionKindValue, CoverStatusValue, DecisionDto } from './dto/cover.dto';

export const COVER_STALE = 'COVER_STALE';
export const COVER_LESSON_HELD = 'COVER_LESSON_HELD';
export const COVER_LESSON_STARTED = 'COVER_LESSON_STARTED';
export const COVER_NOT_AFFECTED = 'COVER_NOT_AFFECTED';
export const COVER_NO_DECISION = 'COVER_NO_DECISION';
export const CO_TEACHER_MISSING = 'CO_TEACHER_MISSING';
export const COVER_UNDO_ORDER = 'COVER_UNDO_ORDER';
export const COVER_UNDO_CLASH = 'COVER_UNDO_CLASH';
export const COVER_RANGE = 'COVER_RANGE';
export const COVER_SUBSTITUTE_REQUIRED = 'COVER_SUBSTITUTE_REQUIRED';

/**
 * What the class, its guardians and the teachers concerned are told about a
 * lesson the board decided on, subject and start, never a reason:
 *
 *   * a vikarie: LESSON_SUBSTITUTE, and a cancellation: LESSON_CANCELLED, as
 *     the old page tells them, to the class and the teachers who left;
 *   * självstudier: LESSON_SUPERVISED_STUDY, to the class and the teacher
 *     who left. The class used to read it only in the lesson's note. When the
 *     one who left was the pass's last vikarie, the pass follows its lesson
 *     again, and whoever that puts on it is told with them;
 *   * the co-teacher takes it (CO_TEACHER): nothing to the class. The lesson
 *     runs as planned with a teacher already on it, and a notice would tell
 *     every family that a teacher is away and nothing they need to act on.
 *     Somebody the release of a pass puts on it is told alone (ArrivalNotice);
 *   * an undo that puts the lesson back as its timetable says, as far as the
 *     class was told (undoInTransaction): LESSON_REINSTATED, to the class and
 *     the teachers it puts back.
 */
export interface ClassNotice {
  lessonId: string;
  type: 'LESSON_SUBSTITUTE' | 'LESSON_CANCELLED' | 'LESSON_SUPERVISED_STUDY' | 'LESSON_REINSTATED';
  teacherIds: string[];
  /** The pupils named on the lesson before it was cancelled. One moved onto it for the day is taken off it with the cancellation (the move lapses), and is told all the same. */
  named?: string[];
}

/** Somebody who came onto a pass that was released when the co-teacher took the day (releaseAfterDecision): told that it goes ahead, as at Ångra, and nobody else is. */
export interface ArrivalNotice {
  kind: 'ARRIVING';
  userId: string;
  lessonId: string;
}
export type CoverNotice = PendingNotice | ArrivalNotice;

/** The decisions a class is told about; CO_TEACHER is not one (see ClassNotice). */
const TOLD_THE_CLASS: ReadonlySet<CoverDecisionKind> = new Set(['SUBSTITUTE', 'CANCELLED', 'SUPERVISED_STUDY']);

/** What a cover write leaves to do once it has committed. */
export interface CoverEffects {
  lessonIds: string[];
  dates: string[];
  notices: CoverNotice[];
  classNotices: ClassNotice[];
  warnings: Array<StaffingWarning | CoverWarning>;
  /** A rastvaktspass's vikarier, booked or no longer needed (Rastvakt i vardagen, 20261210090000). */
  passNotices: PassNotice[];
  /**
   * The vikarieförfrågningar a SUBSTITUTE decision ended (Vikariefrågan,
   * 20270102091000): a vikarie put on the lesson by the board settles every
   * question that asked for it, and the colleagues who had not answered, the
   * vikarie put there not among them, are told it is taken.
   */
  closedRequests: ClosedRequest[];
  /** Lessons an undo gave another teacher than the one the decision took off, the lesson having changed hands since (undoInTransaction). */
  reassigned: string[];
  /** Lessons an undo left with nobody, the lesson having no teacher any more. */
  untaught: string[];
  /** Who an undo gave a lesson although they teach another then: one of the two needs a vikarie. */
  doubleBooked: DoubleBooking[];
  /** Whom an undo put back on a lesson or a pass that goes ahead: asked about at the other school after the commit (`restoredElsewhere`). */
  restored: Standing[];
  /** Whom a step of this write took off a lesson (`takenOffOf`): one an earlier step of the same write put back is then not asked about. */
  takenOff: string[];
  /** The notices above were written in the transaction of the decision (`tellWithin`): nothing is left for `afterCommit` but the pass notices and the boards. */
  told?: boolean;
  /**
   * A press that puts a vikarie on many lessons (Fördela dagen, Fördela veckan, Vikarie till markerade): each person is told once for a week's lessons, not once for each
   * (G5c, common/notice-weeks.ts). Withdrawals, cancellations and the rest stay one for each lesson.
   */
  byWeek?: boolean;
  /**
   * The Monday of each lesson an Ångra was made on, by lesson id (D9): whoever the Ångra tells of two or more lessons of a week is told of them in one notice, the vikariepass that are
   * avbokade and those given back alike. The class is told as before. Notices written in pieces keep a person's week in one piece.
   */
  undoneWeeks?: Record<string, string>;
}

/**
 * WHAT A DECISION'S NOTICES ARE (g1 of the review of the time limits: "Beskeden vid vikariat får aldrig försvinna tyst"). They were written one lesson at a time after the commit, in one
 * transaction of 15 s, which ran out at about 75 lessons at 17 ms to the database: every notice of the batch was lost, the lessons stayed decided, the answer was 200 and the log said "failed"
 * with nothing to tell which. Since G5c they are gathered and written together (NotificationsService.notifyMany): the lessons, their rosters, guardians and families are read once, the rows go
 * in one statement for every 500 and the addresses in one read for every 500 people, so the statements no longer grow with the lessons. Now:
 *  - up to NOTICES_IN_THE_DECISION_MAX lessons the notices are written IN the decision's own transaction (`tellWithin`), and come with it. A write there that fails, or waits longer than
 *    NOTICE_LOCK_WAIT for a person's row, is taken back and made after the commit instead;
 *  - more (a long absence taken back, ended or changed can decide more than a bulk's 200), a decision that has used most of its transaction, and what was taken back are written after the
 *    commit in pieces of NOTICE_PIECE_LESSONS lessons, each a transaction of its own that is tried NOTICE_TRIES times, with ids of the notice, the person and the piece
 *    (NotificationsService `idempotencyKey`), so that a piece tried again, also one whose answer was lost, tells nobody twice. A press told by week (`byWeek`, G5c) is one piece whatever its size;
 *  - a piece that is not written in the end is said in the answer (`unnotified`, the lessons) and not only in the log, and the log says how many and never which.
 *  - the teacher apps hear of a lesson from the broadcast, which a piece makes in its own transaction: the lessons of a piece that was not written (or not tried, the time being out) are broadcast after the
 *    pieces, in a transaction of their own, so that a lesson whose notices were lost is not also lost to the apps.
 * The pieces are 25 lessons; an Ångra's are cut between its people's weeks and can be larger (`weekGroups`). The decision's own transaction (60 s) takes the notices when the decision itself has used no more than NOTICES_IN_THE_DECISION_BEFORE_MS of it.
 */
export const NOTICES_IN_THE_DECISION_MAX = 200;
export const NOTICE_PIECE_LESSONS = 25;
export const NOTICE_TRIES = 3;
/**
 * g579. A decision's notices join its transaction only while the transaction has been open for less than this (of the 60 s it has): a slow database that has spent most of them on the decision
 * leaves its notices to the pieces after the commit, as a decision of more than NOTICES_IN_THE_DECISION_MAX lessons does, and the decision does not time out for them.
 */
export const NOTICES_IN_THE_DECISION_BEFORE_MS = 18_000;
/**
 * A notice's row asks for a key-share lock on its person (the foreign key). Behind another transaction's FOR UPDATE it would wait for as long as that one holds it, and take the decision with
 * it when the decision's time runs out: inside the decision it waits this long and no longer.
 */
export const NOTICE_LOCK_WAIT = '5s';
/**
 * g579. `afterCommit` starts no try after this long: what is not written by then is said as not written. A bulk of 200 lessons is 8 pieces of up to 3 tries of 15 s (and 10 s to get a
 * connection), and the answer waits for all of them: a slow database would hold the person for minutes (measured: 144 s for 60 lessons at 60 ms more to every statement), and the road closes a
 * silent request at 300 s. The longest it can take now is this, one more try (up to CONNECTION_WAIT_MS to get a connection and 15 s in it) and the broadcast of the lessons whose pieces were not
 * written, a transaction of its own that is tried once (the same 10 s and 15 s): about 110 s, of which the broadcast is a fixed 13 statements when the database answers.
 */
export const NOTICES_BUDGET_MS = 60_000;

/** What `afterCommit` could not write: the lessons whose notices (to the class, the colleagues asked, the teachers) are not written, and the rastvaktspass whose vikarie was not told (by their shift); a client says so to the person who decided. */
export interface NoticeReport {
  unnotified: string[];
}

export interface ClosedRequest {
  requestId: string;
  lessonIds: string[];
  recipientIds: string[];
  /** Why the colleagues who did not get it are told it ended. Left out where somebody is put in (TAKEN). */
  reason?: ClosedReason;
}

/** What has no decision and has not passed on one date: the lessons and the passes (I dag on the start page). */
export interface OpenOnDate {
  lessons: number;
  passes: number;
}

export interface BoardResponse {
  from: string;
  to: string;
  items: BoardItem[];
  summary: BoardSummary;
  /** The period only: never a reason. */
  absences: { id: string; userId: string; startsAt: string; endsAt: string }[];
  /**
   * The board's lessons whose own teacher has left a note to the substitute
   * (Lektionslogg, 20261203090000): that there is one, never what it says.
   */
  notedLessonIds: string[];
  /** The other school's timetable could not be read: no row says that its vikarie is there too, whether or not they are. */
  elsewhereUnread?: true;
  /**
   * The rastvaktspass of the absent teachers over the window, and what has
   * been decided about each (Rastvakt i vardagen, 20261210090000;
   * supervision-board.ts). Never a reason or a pass's note.
   */
  supervision: PassBoardItem[];
  supervisionSummary: PassSummary;
  /**
   * The vikarieförfrågningar that ask for a lesson of the window, and what
   * each colleague answered (Vikariefrågan, 20270102091000;
   * cover-request-reads.ts). Ids and answers: never a reason.
   */
  requests: BoardRequest[];
  /** The vikarie's confirmations of the window's passes. */
  confirmations: BoardConfirmation[];
}

/** One pair, read inside a write's transaction after its locks. */
export interface PairState {
  absence: { id: string; userId: string; startsAt: Date; endsAt: Date; status: 'ACTIVE' | 'WITHDRAWN' };
  lesson: LessonForAction;
  decisions: DecisionRow[];
  decision: DecisionRow | undefined;
  absentOnLesson: boolean;
  isLive: boolean;
  derived: DerivedStatus;
}

const LIVE_STATUSES = ['SCHEDULED', 'CANCELLED', 'COMPLETED'];

/** What an answer says of the notices that were not written: nothing when all were, and the lessons when not (the client tells the person who decided). */
export const unsaid = (report: NoticeReport): Partial<NoticeReport> => (report.unnotified.length > 0 ? { unnotified: report.unnotified } : {});

const withElsewhere = <T extends object>(row: T, elsewhere: AlsoElsewhere[] | undefined): T => (elsewhere ? { ...row, elsewhere } : row);

/** Each of the teachers once, to be on the lesson at its time. */
const standingsOf = (lesson: { id: string; date: Date; startsAt: Date; endsAt: Date }, rows: readonly { teacherId: string }[]): Standing[] =>
  [...new Set(rows.map((row) => row.teacherId))].map((teacherId) => ({ teacherId, lessonId: lesson.id, date: asDay(lesson.date), startsAt: lesson.startsAt, endsAt: lesson.endsAt }));

/** `lessonId teacherId` of everybody who was on the lesson before a step and is not after it. */
const takenOffOf = (lessonId: string, before: readonly { teacherId: string }[], after: readonly { teacherId: string }[]): string[] => {
  const stays = new Set(after.map((row) => row.teacherId));
  return before.filter((row) => !stays.has(row.teacherId)).map((row) => `${lessonId} ${row.teacherId}`);
};

export interface DoubleBooking {
  lessonId: string;
  teacherId: string;
}

/** What a write that undid decisions says of the days it did not simply give back (`CoverEffects`: reassigned, untaught, doubleBooked). */
export interface UndoneDays {
  reassigned?: string[];
  untaught?: string[];
  doubleBooked?: DoubleBooking[];
}

export const undoneDaysIn = (effects: Pick<CoverEffects, 'reassigned' | 'untaught' | 'doubleBooked'>): UndoneDays => ({
  ...(effects.reassigned.length > 0 ? { reassigned: [...new Set(effects.reassigned)] } : {}),
  ...(effects.untaught.length > 0 ? { untaught: [...new Set(effects.untaught)] } : {}),
  ...(effects.doubleBooked.length > 0
    ? { doubleBooked: [...new Map(effects.doubleBooked.map((entry) => [`${entry.lessonId} ${entry.teacherId}`, entry])).values()] }
    : {}),
});

/** What an error is called in the log: the database's own code (a raw refusal's SQLSTATE), Prisma's (P2028) or its class, never its message (it may carry a person's data). */
export function errorTag(error: unknown): string {
  const e = error as { code?: unknown; name?: unknown; meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } } } | null | undefined;
  const raw = e?.meta?.driverAdapterError?.cause?.originalCode;
  if (typeof raw === 'string') return raw;
  if (typeof e?.code === 'string') return e.code;
  return typeof e?.name === 'string' ? e.name : 'unknown';
}

/** The lessons a decision's notices are about, once each and in the order the decision met them. */
export function lessonsOf(effects: CoverEffects): string[] {
  return [...new Set([...effects.lessonIds, ...effects.classNotices.map((notice) => notice.lessonId), ...effects.notices.map((notice) => notice.lessonId)])];
}

/**
 * An Ångra's lessons in groups that must be told together (D9): a person with notices about two lessons of one week has them in one group, and so the notice told by week is never written
 * from two pieces. The groups are in the order their first lesson was met.
 */
function weekGroups(lessons: readonly string[], effects: CoverEffects): string[][] {
  const parent = new Map<string, string>(lessons.map((id) => [id, id]));
  const root = (id: string): string => {
    let at = id;
    while (parent.get(at) !== at) {
      parent.set(at, parent.get(parent.get(at)!)!);
      at = parent.get(at)!;
    }
    return at;
  };
  const firstOf = new Map<string, string>();
  for (const notice of effects.notices) {
    const week = effects.undoneWeeks![notice.lessonId];
    if (week === undefined) continue;
    const key = `${notice.userId}|${week}`;
    const first = firstOf.get(key);
    if (first === undefined) firstOf.set(key, notice.lessonId);
    else parent.set(root(notice.lessonId), root(first));
  }
  const groups = new Map<string, string[]>();
  for (const id of lessons) {
    const group = groups.get(root(id));
    if (group) group.push(id);
    else groups.set(root(id), [id]);
  }
  return [...groups.values()];
}

/** Groups put into pieces of at most NOTICE_PIECE_LESSONS lessons, in order; a group larger than that is a piece of its own. */
function packed(groups: readonly string[][]): string[][] {
  const pieces: string[][] = [];
  for (const group of groups) {
    const last = pieces[pieces.length - 1];
    if (last && last.length + group.length <= NOTICE_PIECE_LESSONS) last.push(...group);
    else pieces.push([...group]);
  }
  return pieces;
}

const slices = (lessons: readonly string[]): string[][] =>
  Array.from({ length: Math.ceil(lessons.length / NOTICE_PIECE_LESSONS) }, (_, at) => lessons.slice(at * NOTICE_PIECE_LESSONS, (at + 1) * NOTICE_PIECE_LESSONS));

/**
 * The effects cut in pieces of NOTICE_PIECE_LESSONS lessons: each lesson's notices go with it, and the questions that were closed go with the first piece. A press whose bookings are
 * told by week (`byWeek`) is one piece, or a person with lessons in two pieces would be told twice; an Ångra (`undoneWeeks`) is cut between its people's weeks (`weekGroups`).
 */
export function piecesOf(effects: CoverEffects): CoverEffects[] {
  const lessons = lessonsOf(effects);
  if (effects.byWeek) return lessons.length > 0 || (effects.closedRequests?.length ?? 0) > 0 || (effects.passNotices?.length ?? 0) > 0 ? [{ ...effects, lessonIds: lessons }] : [];
  const cut = effects.undoneWeeks ? packed(weekGroups(lessons, effects)) : slices(lessons);
  const pieces = (cut.length > 0 ? cut : [[]]).map((ids, at): CoverEffects => {
    const mine = new Set(ids);
    return {
      ...emptyEffects(),
      ...(effects.undoneWeeks ? { undoneWeeks: effects.undoneWeeks } : {}),
      lessonIds: ids,
      notices: effects.notices.filter((notice) => mine.has(notice.lessonId)),
      classNotices: effects.classNotices.filter((notice) => mine.has(notice.lessonId)),
      closedRequests: at === 0 ? [...(effects.closedRequests ?? [])] : [],
      // The rastvaktspass' vikarier are told with the first piece: tried three times and under the piece's key like everybody else.
      passNotices: at === 0 ? [...(effects.passNotices ?? [])] : [],
    };
  });
  return pieces.filter((piece) => piece.lessonIds.length > 0 || piece.closedRequests.length > 0 || piece.passNotices.length > 0);
}

export const emptyEffects = (): CoverEffects => ({
  lessonIds: [],
  dates: [],
  notices: [],
  classNotices: [],
  warnings: [],
  passNotices: [],
  closedRequests: [],
  reassigned: [],
  untaught: [],
  doubleBooked: [],
  restored: [],
  takenOff: [],
});

/**
 * THE COVER BOARD (Vikarietavla): the pairs of a day or a week, and the
 * decisions on them — put in a substitute, cancel, självstudier under
 * tillsyn, the co-teacher takes it — each undoable, all admin.
 *
 * Every write here:
 *   1. enters the publication lock first (enterGrundschemaWrite: DIRECT never
 *      waits; a DRAFT publish in progress is 409 PUBLISH_IN_PROGRESS);
 *   2. locks the lesson rows (id order), then the people whose time it
 *      writes (cover-decisions.ts lockTeachers, id order);
 *   3. checks the pair is affected (404 COVER_NOT_AFFECTED), not ended
 *      (409 COVER_LESSON_HELD — held lessons are never rewritten) and that
 *      the status the admin saw is the status now (409 COVER_STALE);
 *   4. and AFTER the commit tells the substitutes (cover-notices.ts), the
 *      teacher apps (notifyLessonsChanged) and the admins' boards
 *      (cover_board_updated) — a rolled-back bulk has told nobody.
 */
@Injectable()
export class CoverService {
  private readonly logger = new Logger(CoverService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
    private readonly calendarLessons: CalendarLessonsService,
  ) {}

  /** The clock the rules are judged on; a method so a spec can hold it still. */
  now(): Date {
    return new Date();
  }

  /** The window's lessons and passes as the board judges them, on one clock. The board and the start page's counts are read from here, so the two cannot count differently. */
  private async readWindow(tx: PrismaClient, schoolId: string, timezone: string, from: string, to: string) {
    const winFrom = dayBounds(from, timezone).start;
    const winTo = dayBounds(to, timezone).end;
    const rows = (await tx.$queryRaw<PairRow[]>(pairsStatement({ schoolId, kind: 'window', from, to, winFrom, winTo }))) ?? [];
    const now = this.now();
    const items = rows.map((row) => toBoardItem(row, now));
    const absences =
      (await tx.teacherAbsence.findMany({
        where: { status: 'ACTIVE', startsAt: { lt: winTo }, endsAt: { gt: winFrom } },
        select: { id: true, userId: true, startsAt: true, endsAt: true },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      })) ?? [];
    // The absent teachers' passes over the same window, from the same absences (supervision-cover-reads.ts).
    const supervision = await readPassBoard(tx, { kind: 'window', from, to, absences }, timezone, now);
    return { rows, items, absences, supervision, now };
  }

  /**
   * What the start page says waits on the board (I dag): the lessons and passes without a decision that have not passed, on `date` and on the next date the school has lessons, each counted as the board
   * counts that one date. Counts only: nothing names a person, so nothing is recorded in the read log.
   */
  async openCounts(date: string, user: AuthenticatedUser): Promise<{ today: OpenOnDate; next: (OpenOnDate & { date: string }) | null }> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const timezone = await schoolTimezone(tx, schoolId);
      // Over weekends and holidays: the next date with a lesson that is not cancelled.
      const after = await tx.calendarLesson.findFirst({
        where: { schoolId, date: { gt: dayDate(date) }, status: { not: 'CANCELLED' } },
        orderBy: { date: 'asc' },
        select: { date: true },
      });
      const openOn = async (day: string): Promise<OpenOnDate> => {
        const { items, supervision } = await this.readWindow(tx, schoolId, timezone, day, day);
        return { lessons: summaryOf(items).open, passes: passSummaryOf(supervision).open };
      };
      const today = await openOn(date);
      const nextDate = after ? asDay(after.date) : null;
      return { today, next: nextDate ? { date: nextDate, ...(await openOn(nextDate)) } : null };
    });
  }

  async board(from: string, to: string, user: AuthenticatedUser): Promise<BoardResponse> {
    const schoolId = requireSchoolId(user);
    checkWindow(from, to, 7);
    const { board, timezone, vikaries } = await this.prisma.withRls(user, async (tx) => {
      const timezone = await schoolTimezone(tx, schoolId);
      const { rows, items, absences, supervision, now } = await this.readWindow(tx, schoolId, timezone, from, to);
      // Who is away over the window, the period without the reason
      // (STAFF_ABSENCES): the absences' people and the board's absent
      // teachers, which an ended absence's decisions can still show.
      await recordRead(
        tx,
        'STAFF_ABSENCES',
        [
          ...absences.map((absence) => absence.userId),
          ...items.map((item) => item.absentTeacherId),
          ...supervision.map((item) => item.absentTeacherId),
        ],
        user.channel,
      );
      const lessonIds = [...new Set(items.map((item) => item.lessonId))];
      const noted = await substituteNotedLessons(tx, lessonIds);
      const { requests, confirmations } = await readBoardParts(tx, lessonIds, now);
      // Whom the window's questions went to and what each answered: work
      // behaviour of named people, read as the counter's figures are.
      await recordRead(
        tx,
        'EMPLOYMENT',
        requests.flatMap((request) => request.recipients.map((recipient) => recipient.userId)),
        user.channel,
      );
      const board: BoardResponse = {
        from,
        to,
        items,
        summary: summaryOf(items),
        notedLessonIds: [...noted].sort(),
        absences: absences.map((a) => ({
          id: a.id,
          userId: a.userId,
          startsAt: a.startsAt.toISOString(),
          endsAt: a.endsAt.toISOString(),
        })),
        supervision,
        supervisionSummary: passSummaryOf(supervision),
        requests,
        confirmations,
      };
      // A school that shares no teacher is not asked about the other (the column of pairsStatement). A window without a lesson pair has no row to say so, and is asked.
      const shares = rows.length === 0 || rows.some((row) => row.sharesTeachers);
      return { board, timezone, vikaries: shares ? vikarieStandings(rows, supervision, now) : [] };
    });
    if (vikaries.length === 0) return board;
    try {
      const found = await this.prisma.withRls(user, (tx) => askElsewhere(tx, vikaries, timezone), { timeoutMs: OTHER_SCHOOL_MS });
      if (found.size === 0) return board;
      return {
        ...board,
        items: board.items.map((item) => withElsewhere(item, found.get(item.lessonId))),
        supervision: board.supervision.map((pass) => withElsewhere(pass, found.get(passKey(pass.shiftId, pass.date)))),
      };
    } catch (error) {
      this.logger.warn(`Other school not read for the cover board [school=${schoolId}, error=${errorTag(error)}]`);
      return { ...board, elsewhereUnread: true };
    }
  }

  /**
   * Of those an undo put back, who is at another school of the huvudman then (cover-elsewhere.ts). Asked once the undo is committed, in a transaction of its own: nothing here can stop an undo, and an answer that does
   * not come is said instead.
   */
  async restoredElsewhere(user: AuthenticatedUser, effects: Pick<CoverEffects, 'restored'>): Promise<RestoredElsewhere> {
    const restored = effects.restored ?? [];
    if (restored.length === 0) return {};
    const schoolId = requireSchoolId(user);
    try {
      return await this.prisma.withRls(user, (tx) => askRestored(tx, schoolId, restored, this.now()), { timeoutMs: OTHER_SCHOOL_MS });
    } catch (error) {
      this.logger.warn(`Other school not asked after an undo [school=${schoolId}, error=${errorTag(error)}]`);
      return { elsewhereUnchecked: true };
    }
  }

  async decide(
    lessonId: string,
    dto: DecisionDto,
    user: AuthenticatedUser,
  ): Promise<{ lessonId: string; absenceId: string; warnings: Array<StaffingWarning | CoverWarning> } & Partial<NoticeReport>> {
    const schoolId = requireSchoolId(user);
    const effects = await this.write(user, async (tx) => {
      await enterGrundschemaWrite(tx, schoolId);
      await lockAbsent(tx, [lessonId], [dto.absenceId], dto.substituteId ? [dto.substituteId] : []);
      await lockLessons(tx, [lessonId]);
      const done = await this.decideInTransaction(
        tx,
        { lessonId, absenceId: dto.absenceId, kind: dto.kind, substituteId: dto.substituteId, expected: dto.expected },
        user,
      );
      await this.tellWithin(tx, user, done);
      return done;
    });
    const report = await this.afterCommit(user, effects);
    this.logger.log(`Cover decided [lesson=${lessonId}, absence=${dto.absenceId}, kind=${dto.kind}]`);
    return { lessonId, absenceId: dto.absenceId, warnings: effects.warnings, ...unsaid(report) };
  }

  async undo(lessonId: string, absenceId: string, user: AuthenticatedUser): Promise<{ lessonId: string; absenceId: string } & UndoneDays & RestoredElsewhere & Partial<NoticeReport>> {
    const schoolId = requireSchoolId(user);
    const effects = await this.write(user, async (tx) => {
      await enterGrundschemaWrite(tx, schoolId);
      // The people an undo may put back, read before any lock (undoInTransaction reads again under the lesson's lock and takes any that came since).
      const restoring = (await decisionsOn(tx, [lessonId])).flatMap((row) => row.removedTeachers.map((removed) => removed.teacherId));
      await lockAbsent(tx, [lessonId], [absenceId], restoring);
      await lockLessons(tx, [lessonId]);
      const done = await this.undoInTransaction(tx, { lessonId, absenceId }, user);
      await this.tellWithin(tx, user, done);
      return done;
    });
    const report = await this.afterCommit(user, effects);
    this.logger.log(`Cover undone [lesson=${lessonId}, absence=${absenceId}]`);
    return { lessonId, absenceId, ...undoneDaysIn(effects), ...(await this.restoredElsewhere(user, effects)), ...unsaid(report) };
  }

  /** All or nothing: one transaction, the first refusal names its lesson and nothing is written. */
  async bulk(dto: BulkDto, user: AuthenticatedUser): Promise<{ done: number } & UndoneDays & RestoredElsewhere & Partial<NoticeReport>> {
    const schoolId = requireSchoolId(user);
    const effects = await this.write(user, async (tx) => {
      await enterGrundschemaWrite(tx, schoolId);
      const lessonIds = dto.items.map((item) => item.lessonId);
      const restoring = dto.action === 'UNDO' ? (await decisionsOn(tx, lessonIds)).flatMap((row) => row.removedTeachers.map((removed) => removed.teacherId)) : [];
      await lockAbsent(tx, lessonIds, dto.items.map((item) => item.absenceId), restoring);
      // A bulk reads and writes as sets, so its lessons are locked in one statement too; in the same order as one at a time.
      await lockLessonsTogether(tx, lessonIds);
      let items = dto.items;
      if (dto.action === 'UNDO') {
        // Everybody an undo of the batch could put back, locked once, in
        // order, before any of them is: two bulks never wait on each other
        // in a circle.
        const decisions = await decisionsOn(tx, lessonIds);
        await lockTeachers(
          tx,
          decisions.flatMap((row) => row.removedTeachers.map((removed) => removed.teacherId)),
        );
        // An undo of a cancellation reinstates, and the batch may span days.
        await lockDaysOfCancelled(tx, lessonIds);
        // Undo is LIFO per lesson (COVER_UNDO_ORDER), and the board lists a
        // lesson's pairs by teacher, not by when they were decided: the
        // batch is taken newest first per lesson, read here under the locks.
        items = newestFirstPerLesson(dto.items, decisions);
      } else {
        // A vikarie who is away has a pair of their own on the pass. Deciding the pair they stand in for takes them off the pass, and their pair with them: theirs is taken first.
        items = await this.vikariePairsFirst(tx, dto.items);
      }
      // Read once for all of them and written as sets (board-store.ts). A lesson with two pairs under Självstudier is decided as one alone is: the second pair must see
      // what the first released.
      const alone = dto.action === 'SUPERVISED_STUDY' ? sharedLessons(items) : new Set<string>();
      const board =
        dto.action === 'UNDO'
          ? undefined
          : await loadBoardStore(tx, schoolId, items.filter((item) => !alone.has(item.lessonId)));
      // A cancellation is of the lesson, so a second pair of it in the batch needs no decision of its own: it is asked to be open like the first, before anything is written.
      const settled = dto.action === 'CANCELLED' ? await this.sharingACancellation(board!.reads, items) : new Set<(typeof items)[number]>();
      // The passes a bulk cancel stops from following their lessons keep the teachers in one go, not one by one (held-passes.ts).
      if (dto.action === 'CANCELLED') await rememberLessonTeachers(tx, lessonIds);
      // Ångra reads once and writes as sets too (undo-store.ts), up to the next row on a lesson it has undone: that one is undone after what the first wrote.
      let undo: UndoStore | undefined;
      let undone = new Set<string>();
      const all = emptyEffects();
      for (const [at, item] of items.entries()) {
        if (settled.has(item)) continue;
        if (dto.action === 'UNDO' && (!undo || undone.has(item.lessonId))) {
          await undo?.flush();
          undo = await this.loadUndo(tx, schoolId, untilRepeated(items.slice(at)));
          undone = new Set();
        }
        undone.add(item.lessonId);
        try {
          const one =
            dto.action === 'UNDO'
              ? await this.undoInTransaction(tx, { lessonId: item.lessonId, absenceId: item.absenceId }, user, undo)
              : await this.decideInTransaction(
                  tx,
                  { lessonId: item.lessonId, absenceId: item.absenceId, kind: dto.action, expected: item.expected, remembered: true },
                  user,
                  undefined,
                  alone.has(item.lessonId) ? undefined : board,
                );
          merge(all, one);
        } catch (error) {
          throw naming(error, item.lessonId);
        }
      }
      await undo?.flush();
      if (board) {
        // Somebody a release put back on a lesson they were taken off as vikarie is not told that their cover is withdrawn.
        const back = await board.flush();
        all.notices = all.notices.filter((notice) => !(notice.kind === 'WITHDRAWN' && back.has(`${notice.lessonId} ${notice.userId}`)));
      }
      await this.tellWithin(tx, user, all);
      return all;
    });
    const report = await this.afterCommit(user, effects);
    this.logger.log(`Cover bulk [action=${dto.action}, items=${dto.items.length}]`);
    return { done: dto.items.length, ...undoneDaysIn(effects), ...(await this.restoredElsewhere(user, effects)), ...unsaid(report) };
  }

  /** The items whose lesson an earlier item of the batch cancels. */
  private async sharingACancellation<T extends { lessonId: string; absenceId: string; expected?: CoverStatusValue }>(reads: PairReads, items: readonly T[]): Promise<Set<T>> {
    const first = new Set<string>();
    const rest = items.filter((item) => first.has(item.lessonId) || !first.add(item.lessonId));
    for (const item of rest) {
      try {
        const { derived } = await this.readPair(reads, item.absenceId, item.lessonId, this.now());
        if (derived.status !== 'OPEN' || item.expected !== 'OPEN') throw stale(derived.status);
      } catch (error) {
        throw naming(error, item.lessonId);
      }
    }
    return new Set(rest);
  }

  /** The batch with the pairs of those who stand on the pass as vikarie ahead of the rest, else as it came. */
  private async vikariePairsFirst<T extends { lessonId: string; absenceId: string }>(tx: PrismaClient, items: readonly T[]): Promise<T[]> {
    const absences = (await tx.teacherAbsence.findMany({ where: { id: { in: items.map((item) => item.absenceId) } }, select: { id: true, userId: true } })) ?? [];
    const standing =
      (await tx.calendarLessonTeacher.findMany({
        where: { calendarLessonId: { in: items.map((item) => item.lessonId) }, role: 'SUBSTITUTE' },
        select: { calendarLessonId: true, teacherId: true },
      })) ?? [];
    const userOf = new Map(absences.map((absence) => [absence.id, absence.userId]));
    const vikaries = new Set(standing.map((row) => `${row.calendarLessonId}:${row.teacherId}`));
    const own = (item: T) => Number(vikaries.has(`${item.lessonId}:${userOf.get(item.absenceId)}`));
    return [...items].sort((a, b) => own(b) - own(a));
  }

  // ---------------------------------------------------------------------
  // In-transaction internals: the caller has entered the publication lock
  // and locked the lesson rows.

  async decideInTransaction(
    tx: PrismaClient,
    args: {
      lessonId: string;
      absenceId: string;
      kind: CoverDecisionKindValue;
      substituteId?: string;
      expected: CoverStatusValue;
      /** The pass's lesson teachers are kept already (a bulk cancel keeps them for all at once). */
      remembered?: boolean;
    },
    user: AuthenticatedUser,
    /** A vikarie's decision read and written elsewhere than `tx` (cover-store.ts): a day's apply, which decides SUBSTITUTE only. */
    store?: CoverStore,
    /** Inställt or Självstudier read and written for a whole bulk at once (board-store.ts). */
    board?: BoardStore,
  ): Promise<CoverEffects> {
    if (store && args.kind !== 'SUBSTITUTE') throw new Error('A store decides a vikarie only.');
    if (board && args.kind !== 'CANCELLED' && args.kind !== 'SUPERVISED_STUDY') throw new Error('A bulk store decides Inställt or Självstudier only.');
    const schoolId = requireSchoolId(user);
    const now = this.now();
    const reads = store ?? board?.reads ?? this.directPairReads(tx);
    const writes = board?.writes ?? this.directBoardWrites(tx);
    const state = await this.readPair(reads, args.absenceId, args.lessonId, now);
    const { lesson, absence } = state;
    if (lesson.endsAt.getTime() <= now.getTime()) throw held();
    if (state.derived.status !== 'OPEN' || args.expected !== 'OPEN') throw stale(state.derived.status);
    if (args.kind !== 'SUBSTITUTE' && args.substituteId !== undefined) {
      throw new BadRequestException({ message: 'substituteId hör bara till SUBSTITUTE.', code: COVER_SUBSTITUTE_REQUIRED });
    }
    const effects: CoverEffects = { ...emptyEffects(), lessonIds: [lesson.id], dates: [asDay(lesson.date)] };
    const absentRow = (lesson.teachers ?? []).find((t) => t.teacherId === absence.userId);
    const removedAbsent: RemovedTeacher[] = absentRow ? [{ teacherId: absentRow.teacherId, role: absentRow.role ?? 'LEAD' }] : [];
    const decidedByUserId = user.userId ?? null;
    // Decided otherwise than with a new vikarie, one who is away themself leaves the pass as any vikarie taken off does, and is told the same.
    const leaving = args.kind === 'SUBSTITUTE' ? null : vikarieLeaving(state.decision, state.decisions, lesson.teachers ?? [], absence.userId);
    const takeOffLeaving = async (): Promise<void> => {
      if (leaving) await writes.removeTeacher(lesson.id, leaving, 'SUBSTITUTE');
    };
    /** Not told that the cover is withdrawn when the release puts them on the pass as the lesson's teacher. */
    const tellLeaving = (arrived: readonly string[]): void => {
      if (leaving && !arrived.includes(leaving)) effects.notices.push({ kind: 'WITHDRAWN', userId: leaving, lessonId: lesson.id });
    };

    switch (args.kind) {
      case 'SUBSTITUTE': {
        if (!args.substituteId) {
          throw new BadRequestException({ message: 'substituteId: vem som vikarierar.', code: COVER_SUBSTITUTE_REQUIRED });
        }
        // The questions this decision ends (the trigger on TeacherAbsenceCovers
        // does it): read before it is written, for the colleagues to be told.
        const asked = await reads.openQuestions(absence.id, lesson.id, args.substituteId);
        for (const row of asked) effects.closedRequests.push(closedRequest(row));
        // The absent row is gone once a decision removed it. If that
        // decision's vikarie still holds the lesson but is away themself
        // (why the pair is OPEN again), the new vikarie takes THEIR row —
        // never a second one beside them. recordAssignment then records the
        // away vikarie's own pair as well, and tells them.
        const staleSubstitute = staleVikarie(state.decision, lesson.teachers ?? [], absence.userId);
        const outcome = await this.calendarLessons.assignInTransaction(
          tx,
          lesson.id,
          args.substituteId,
          absentRow ? absence.userId : staleSubstitute,
          user,
          { locked: true, decision: { absenceId: absence.id, absentTeacherId: absence.userId }, ...(store ? { store } : {}) },
        );
        effects.notices.push(...outcome.notices);
        effects.warnings.push(...outcome.result.warnings);
        // The class and the teachers who left, as the old PATCH tells them;
        // a vikarie replaced has their own notice, the new one theirs.
        const withdrawn = new Set(outcome.notices.filter((n) => n.kind === 'WITHDRAWN').map((n) => n.userId));
        effects.classNotices.push({
          lessonId: lesson.id,
          type: 'LESSON_SUBSTITUTE',
          teacherIds: outcome.removed
            .map((row) => row.teacherId)
            .filter((teacherId) => !withdrawn.has(teacherId) && teacherId !== args.substituteId),
        });
        return effects;
      }
      case 'CANCELLED': {
        // A lesson that has begun is not cancelled (as an avbokning never
        // cancels one): the class is in the room.
        if (lesson.startsAt.getTime() <= now.getTime()) throw started();
        // Read before the cancellation: after it nobody moved onto the lesson is named on it.
        const named = (lesson.participants ?? []).map((row) => row.studentId);
        await this.calendarLessons.cancelInTransaction(tx, lesson, { cause: 'TEACHER_UNAVAILABLE' }, { remembered: args.remembered, ...(board ? { write: writes.updateLesson } : {}) });
        await takeOffLeaving();
        tellLeaving([]);
        effects.classNotices.push({
          lessonId: lesson.id,
          type: 'LESSON_CANCELLED',
          teacherIds: (lesson.teachers ?? []).map((t) => t.teacherId).filter((teacherId) => teacherId !== leaving),
          ...(named.length > 0 ? { named } : {}),
        });
        await writes.writeDecision({
          schoolId,
          absenceId: absence.id,
          lessonId: lesson.id,
          absentTeacherId: absence.userId,
          decision: 'CANCELLED',
          removed: [],
          substituteId: null,
          decidedByUserId,
          existing: state.decision,
        });
        return effects;
      }
      case 'SUPERVISED_STUDY': {
        if (absentRow) await writes.removeTeacher(lesson.id, absence.userId);
        await takeOffLeaving();
        await writes.updateLesson(lesson.id, { note: SUPERVISED_STUDY_NOTE });
        await writes.writeDecision({
          schoolId,
          absenceId: absence.id,
          lessonId: lesson.id,
          absentTeacherId: absence.userId,
          decision: 'SUPERVISED_STUDY',
          removed: removedAbsent.map((row) => withNamers(row, state.decisions)),
          substituteId: null,
          previousNote: lesson.note === SUPERVISED_STUDY_NOTE ? null : lesson.note,
          decidedByUserId,
          existing: state.decision,
        });
        // A vikarie who was away takes the pass's lock with them. Asked after the decision, which keeps them off. Whoever the release puts on the pass supervises it, and is told so with the class.
        const releases = absentRow?.role === 'SUBSTITUTE' || Boolean(leaving);
        const classNotice: ClassNotice = { lessonId: lesson.id, type: 'LESSON_SUPERVISED_STUDY', teacherIds: removedAbsent.map((row) => row.teacherId) };
        effects.classNotices.push(classNotice);
        if (releases && board) {
          // Released with the others when the bulk is written; who came back onto the pass is said then.
          board.releaseLater({ lessonId: lesson.id, classNotice, leaving });
          tellLeaving([]);
          return effects;
        }
        const arrived = releases ? await this.releaseAfterDecision(tx, lesson.id) : [];
        tellLeaving(arrived);
        classNotice.teacherIds.push(...arrived);
        return effects;
      }
      case 'CO_TEACHER': {
        const others = (lesson.teachers ?? []).filter((t) => t.teacherId !== absence.userId);
        const away = await this.absentAmong(tx, others.map((t) => t.teacherId), lesson);
        if (others.every((t) => away.has(t.teacherId))) {
          throw new ConflictException({
            message: 'Ingen annan lärare som är på plats finns kvar på lektionen.',
            code: CO_TEACHER_MISSING,
          });
        }
        if (absentRow) {
          await tx.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: lesson.id, teacherId: absence.userId } });
        }
        await takeOffLeaving();
        // No class notice: the lesson runs as planned (see ClassNotice).
        await writeDecision(tx, {
          schoolId,
          absenceId: absence.id,
          lessonId: lesson.id,
          absentTeacherId: absence.userId,
          decision: 'CO_TEACHER',
          removed: removedAbsent.map((row) => withNamers(row, state.decisions)),
          substituteId: null,
          decidedByUserId,
          existing: state.decision,
        });
        const arrived = absentRow?.role === 'SUBSTITUTE' || leaving ? await this.releaseAfterDecision(tx, lesson.id) : [];
        for (const userId of arrived) effects.notices.push({ kind: 'ARRIVING', userId, lessonId: lesson.id });
        tellLeaving(arrived);
        return effects;
      }
    }
  }

  /** What a decision that puts nobody new on a lesson writes, one at a time into the transaction (board-store.ts keeps and writes the same for a whole bulk). */
  private directBoardWrites(tx: PrismaClient): BoardWrites {
    return {
      updateLesson: (id, data) => tx.calendarLesson.update({ where: { id }, data: { status: data.status, cancelCause: data.cancelCause, note: data.note } }),
      removeTeacher: async (lessonId, teacherId, role) => {
        await tx.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: lessonId, teacherId, ...(role ? { role } : {}) } });
      },
      writeDecision: (args) => writeDecision(tx, args),
    };
  }

  /** A decision that took the pass's last vikarie off released it: it follows its lesson (held-passes.ts). Answers who that put on it, for the caller to tell. */
  private async releaseAfterDecision(tx: PrismaClient, lessonId: string): Promise<readonly string[]> {
    const { arrived } = await followReleasedPasses(tx, [lessonId]);
    return arrived.get(lessonId) ?? [];
  }

  /**
   * "Ångra": the decision reversed, newest first per lesson
   * (COVER_UNDO_ORDER otherwise). The decision always goes. What it removed is
   * put back where that person still has the lesson in that role; where the
   * lesson has changed hands since, the day gets who has it now (`teachersNow`)
   * and the answer names the lesson (`reassigned`), or says that the lesson has
   * no teacher (`untaught`). Nobody is on a row twice, and no lesson gets a
   * second lead, or a grundschema lesson a second co-teacher. Never somebody put
   * back who now teaches elsewhere then (COVER_UNDO_CLASH). Who has the lesson
   * now is put there also when they teach elsewhere then (`doubleBooked`): a day
   * without a teacher shows nowhere, a double booking does.
   */
  async undoInTransaction(
    tx: PrismaClient,
    args: { lessonId: string; absenceId: string },
    user: AuthenticatedUser,
    /** Read and written for a whole bulk at once (undo-store.ts). */
    store?: UndoIo,
  ): Promise<CoverEffects> {
    const now = this.now();
    const io = store ?? this.directUndoIo(tx, requireSchoolId(user));
    const lesson = await io.lesson(args.lessonId);
    const decisions = await io.decisionsOn(lesson.id);
    const decision = decisions.find((row) => row.absenceId === args.absenceId);
    if (!decision) {
      throw new NotFoundException({ message: 'Det finns inget beslut att ångra för lektionen.', code: COVER_NO_DECISION });
    }
    if (lesson.endsAt.getTime() <= now.getTime()) throw held();
    const later = decisions.some(
      (row) =>
        row.id !== decision.id &&
        (row.decidedAt.getTime() > decision.decidedAt.getTime() ||
          (row.decidedAt.getTime() === decision.decidedAt.getTime() && row.id > decision.id)),
    );
    if (later) {
      throw new ConflictException({
        message: 'Ett senare beslut på lektionen måste ångras först.',
        code: COVER_UNDO_ORDER,
      });
    }

    const effects: CoverEffects = { ...emptyEffects(), lessonIds: [lesson.id], dates: [asDay(lesson.date)], undoneWeeks: { [lesson.id]: asDay(mondayOf(lesson.date)) } };
    const teachers = (lesson.teachers ?? []).map((t) => ({ teacherId: t.teacherId, role: t.role ?? 'LEAD' }));
    const inputs = undoInputs({ decision, decisions, teachers });
    const { substituteOut, staying, movedBack } = inputs;
    const { now: nowTeach, kept, outside } = await io.teachersNow(lesson);
    const reinstates =
      decision.decision === 'CANCELLED' && lesson.status === 'CANCELLED' && lesson.cancelCause === 'TEACHER_UNAVAILABLE';
    if (kept) {
      return this.undoHeld(io, {
        lesson,
        decision,
        decisions,
        effects,
        reinstates,
        outside,
        movedBack,
        plan: { ...inputs.held, kept, now: nowTeach, staysCancelled: lesson.status === 'CANCELLED' && !reinstates },
      });
    }
    // Only the rule of the last decision asks whether this pass follows its lesson still.
    const followsNot = inputs.unkept.lastDecision && nowTeach !== null && (await this.followsNoMore(io, lesson, outside));
    const gone = await this.goneSince(io, inputs.unkept.removed);
    const { put, restore, leaving, reassigned } = planUnkeptUndo({ ...inputs.unkept, gone, now: nowTeach, held: followsNot });
    if (reassigned) effects.reassigned.push(lesson.id);
    await io.lock(restore.map((row) => row.teacherId));
    const restoring = new Set(restore.map((row) => row.teacherId));
    await this.refuseOrSayClashes(io, lesson, put.map((row) => row.teacherId), restoring, effects);
    /** Those on the pass who stay on it. */
    const remaining = staying.filter((t) => !leaving.includes(t.teacherId));
    effects.takenOff.push(...takenOffOf(lesson.id, teachers, [...remaining, ...put]));
    // A cancellation removed nobody: reinstated, everybody on the pass is expected again.
    if (lesson.status !== 'CANCELLED' || reinstates) {
      effects.restored.push(...standingsOf(lesson, reinstates ? [...remaining, ...put] : put.filter((row) => !teachers.some((t) => t.teacherId === row.teacherId))));
    }
    if ((decision.removedTeachers.length > 0 || leaving.length > 0) && nowTeach !== null && nowTeach.teacherId === null && nowTeach.coTeacherId === null && remaining.length === 0 && put.length === 0) {
      effects.untaught.push(lesson.id);
    }

    if (substituteOut) {
      await io.removeSubstitute(lesson.id, substituteOut);
      // Not told that the cover is withdrawn when they have the day anyway, as the lesson's teacher since.
      if (!put.some((row) => row.teacherId === substituteOut)) {
        effects.notices.push({ kind: 'WITHDRAWN', userId: substituteOut, lessonId: lesson.id });
      }
    }
    // A vikarie who gets the pass back is booked again, and is told: the last they heard of it may be that they need not come.
    for (const row of put) {
      if ((lesson.status !== 'CANCELLED' || reinstates) && row.role === 'SUBSTITUTE' && !teachers.some((t) => t.teacherId === row.teacherId)) effects.notices.push({ kind: 'COVER', userId: row.teacherId, lessonId: lesson.id });
    }
    await this.closeUndo(io, {
      lesson,
      decision,
      decisions,
      effects,
      reinstates,
      movedBack,
      writeTeachers: async () => {
        // A vikarie comes back to a pass that followed its lesson: it stops following again, and keeps the lesson's teachers as they are now (held-passes.ts). A pass that
        // had a vikarie when this undo began has been locked all along, and keeps nothing new.
        if (put.some((row) => row.role === 'SUBSTITUTE') && !teachers.some((t) => t.role === 'SUBSTITUTE')) await io.rememberTeachers(lesson.id);
        if (leaving.length > 0) await io.removeTeachers(lesson.id, leaving);
        if (put.length > 0) await io.addTeachers(lesson.id, put);
      },
      // A cancellation removed nobody, and told the lesson's teachers.
      told: [...put.map((row) => row.teacherId), ...(decision.decision === 'CANCELLED' ? remaining.map((t) => t.teacherId) : [])],
    });
    return effects;
  }

  /** A pass that kept its lesson's teachers: what comes back and what the following changes, decided by planHeldUndo (held-undo.ts). */
  private async undoHeld(
    io: UndoIo,
    args: {
      lesson: LessonForAction;
      decision: DecisionRow;
      decisions: readonly DecisionRow[];
      effects: CoverEffects;
      reinstates: boolean;
      outside: boolean;
      movedBack: readonly string[];
      plan: Omit<HeldUndoInput, 'gone' | 'held'>;
    },
  ): Promise<CoverEffects> {
    const { lesson, decision, decisions, effects, reinstates, outside, movedBack } = args;
    const gone = await this.goneSince(io, args.plan.removed);
    const held = await this.followsNoMore(io, lesson, outside);
    const plan = planHeldUndo({ ...args.plan, gone, held });
    const onBefore = new Set(args.plan.teachers.map((t) => t.teacherId));
    const arriving = plan.on.map((row) => row.teacherId).filter((teacherId) => !onBefore.has(teacherId));
    effects.takenOff.push(...takenOffOf(lesson.id, args.plan.teachers, plan.after));
    await io.lock(plan.restoring);
    await this.refuseOrSayClashes(io, lesson, arriving, new Set(plan.restoring), effects);
    if (lesson.status !== 'CANCELLED' || reinstates) {
      effects.restored.push(...standingsOf(lesson, reinstates ? plan.after : arriving.map((teacherId) => ({ teacherId }))));
    }
    if (plan.reassigned) effects.reassigned.push(lesson.id);
    const now = args.plan.now;
    if ((decision.removedTeachers.length > 0 || plan.off.length > 0) && now !== null && now.teacherId === null && now.coTeacherId === null && plan.after.length === 0) {
      effects.untaught.push(lesson.id);
    }
    const substituteOut = args.plan.substituteOut;
    // Not told that the cover is withdrawn when they have the day anyway, as the lesson's teacher since.
    if (substituteOut && !plan.after.some((row) => row.teacherId === substituteOut)) {
      effects.notices.push({ kind: 'WITHDRAWN', userId: substituteOut, lessonId: lesson.id });
    }
    for (const row of plan.on) {
      if ((lesson.status !== 'CANCELLED' || reinstates) && row.role === 'SUBSTITUTE' && !onBefore.has(row.teacherId)) effects.notices.push({ kind: 'COVER', userId: row.teacherId, lessonId: lesson.id });
    }
    await this.closeUndo(io, {
      lesson,
      decision,
      decisions,
      effects,
      reinstates,
      movedBack,
      writeTeachers: async () => {
        if (plan.off.length > 0) await io.removeTeachers(lesson.id, plan.off);
        if (plan.on.length > 0) await io.addTeachers(lesson.id, plan.on);
        if (plan.released) await io.forgetTeachers(lesson.id);
        // Still locked, and a place went to the lesson's teacher of now: that one is what it keeps for the role, so that the release does not change it again.
        else if (plan.kept) await io.keepTeachers({ id: lesson.id, lead: plan.kept.teacherId, co: coTeacherOf(plan.kept) ?? null });
      },
      // Who is told that it goes ahead stands on the pass: not who the following took off.
      told: (decision.decision === 'CANCELLED' ? plan.after : plan.on).map((row) => row.teacherId),
    });
    return effects;
  }

  /** Those the decision took off who are no longer in the school: a person removed since has no row to make. */
  private async goneSince(io: UndoIo, removed: ReadonlyArray<{ teacherId: string }>): Promise<Set<string>> {
    const ids = removed.map((row) => row.teacherId);
    const known = ids.length > 0 ? await io.known(ids) : new Set<string>();
    return new Set(ids.filter((id) => !known.has(id)));
  }

  /** A pass that has begun or has a register, or lies on a date its lesson does not run on (a class teacher has moved it there): an undo gives it back exactly whom the decision took off. */
  private async followsNoMore(io: UndoIo, lesson: LessonForAction, outside: boolean): Promise<boolean> {
    return outside || lesson.startsAt <= this.now() || (await io.attended(lesson.id));
  }

  /** Those who are put on the pass must not teach elsewhere then: one the decision took off is refused, anybody else is said (doubleBooked). */
  private async refuseOrSayClashes(
    io: UndoIo,
    lesson: LessonForAction,
    teacherIds: readonly string[],
    restoring: ReadonlySet<string>,
    effects: CoverEffects,
  ): Promise<void> {
    for (const teacherId of teacherIds) {
      if (!(await io.clash(lesson, teacherId))) continue;
      if (restoring.has(teacherId)) {
        throw new ConflictException({
          message: 'Läraren undervisar på en annan lektion då och kan inte läggas tillbaka.',
          code: COVER_UNDO_CLASH,
        });
      }
      effects.doubleBooked.push({ lessonId: lesson.id, teacherId });
    }
  }

  /** What every undo ends with: the lesson itself, the rows, the decision away, and the class told when it goes ahead as planned. */
  private async closeUndo(
    io: UndoIo,
    args: {
      lesson: LessonForAction;
      decision: DecisionRow;
      decisions: readonly DecisionRow[];
      effects: CoverEffects;
      reinstates: boolean;
      /** The decisions that name the undone one's absent teacher as vikarie again (undo-inputs.ts). */
      movedBack: readonly string[];
      writeTeachers: () => Promise<void>;
      told: readonly string[];
    },
  ): Promise<void> {
    const { lesson, decision, decisions, effects, reinstates } = args;
    if (reinstates) await io.reinstate(lesson);
    if (decision.decision === 'SUPERVISED_STUDY' && lesson.note === SUPERVISED_STUDY_NOTE) await io.setNote(lesson.id, decision.previousNote);
    await args.writeTeachers();
    if (args.movedBack.length > 0) {
      // The trigger on TeacherAbsenceCovers closes the open questions of a pair whose vikarie is written: read first, for those asked to be told.
      for (const row of decisions.filter((one) => args.movedBack.includes(one.id))) {
        for (const asked of await io.openQuestions(row.absenceId, row.calendarLessonId, decision.absentTeacherId)) {
          // Nobody is put in by an undo: the question is withdrawn, not taken.
          effects.closedRequests.push({ ...closedRequest(asked), reason: 'WITHDRAWN' });
        }
      }
      await io.retarget(args.movedBack, decision.absentTeacherId);
    }
    await io.removeDecision(decision.id);

    // The class hears that the lesson goes ahead as planned when this undo
    // takes back the last thing it was told: a vikarie or självstudier, or
    // a cancellation this undo reinstates (one an avbokning holds since
    // stays cancelled, and says so). Another decision on the lesson that the
    // class was told about still stands, so then nothing is said.
    const backAsPlanned =
      TOLD_THE_CLASS.has(decision.decision as CoverDecisionKind) &&
      (decision.decision !== 'CANCELLED' || reinstates) &&
      !decisions.some((row) => row.id !== decision.id && TOLD_THE_CLASS.has(row.decision as CoverDecisionKind));
    if (backAsPlanned) {
      effects.classNotices.push({ lessonId: lesson.id, type: 'LESSON_REINSTATED', teacherIds: [...new Set(args.told)] });
    }
  }

  /**
   * Who the grundschema says has a calendar row's lesson now, as published for
   * the part of the year that governs the row (partDayOf): Direkt the lesson itself, Utkast the snapshot. Null for a
   * row that is no lesson of the grundschema's (an exam, an activity, a lesson
   * the draft has taken away and not published).
   */
  private async teachersNow(
    tx: PrismaClient,
    schoolId: string,
    lesson: LessonForAction,
  ): Promise<UndoFacts> {
    const row = await tx.calendarLesson.findUnique({
      where: { id: lesson.id },
      select: { masterLessonId: true, movedFromDate: true, teachersWhenLeft: true, studentGroup: { select: { academicYearId: true } } },
    });
    if (!row?.masterLessonId) return undoFacts(row, null, lesson.date);
    const templates = await publishedTemplates(tx, schoolId, row.studentGroup.academicYearId, [
      { id: lesson.id, date: lesson.date, movedFromDate: row.movedFromDate, masterLessonId: row.masterLessonId },
    ]);
    return undoFacts(row, templates.get(lesson.id), lesson.date);
  }

  private loadUndo(tx: PrismaClient, schoolId: string, items: ReadonlyArray<{ lessonId: string }>): Promise<UndoStore> {
    return loadUndoStore(tx, schoolId, items, {
      reinstate: (lesson, write) => this.calendarLessons.reinstateInTransaction(tx, lesson, write),
      openQuestions: this.directPairReads(tx).openQuestions,
    });
  }

  /** What an Ångra reads and writes, one at a time into the transaction (undo-store.ts reads and writes the same for a whole bulk). */
  private directUndoIo(tx: PrismaClient, schoolId: string): UndoIo {
    return {
      lesson: (lessonId) => this.calendarLessons.requireLesson(tx, lessonId),
      decisionsOn: (lessonId) => decisionsOn(tx, [lessonId]),
      teachersNow: (lesson) => this.teachersNow(tx, schoolId, lesson),
      attended: async (lessonId) => (await tx.attendanceRecord.count({ where: { calendarLessonId: lessonId } })) > 0,
      known: async (userIds) => new Set(((await tx.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true } })) ?? []).map((person) => person.id)),
      lock: (userIds) => lockTeachers(tx, userIds),
      clash: async (lesson, teacherId) =>
        Boolean(
          await tx.calendarLesson.findFirst({
            where: {
              schoolId: lesson.schoolId,
              id: { not: lesson.id },
              status: { in: ['SCHEDULED', 'COMPLETED'] },
              startsAt: { lt: lesson.endsAt },
              endsAt: { gt: lesson.startsAt },
              teachers: { some: { teacherId } },
            },
            select: { id: true },
          }),
        ),
      reinstate: async (lesson) => {
        await this.calendarLessons.reinstateInTransaction(tx, lesson);
      },
      setNote: async (lessonId, note) => {
        await tx.calendarLesson.update({ where: { id: lessonId }, data: { note } });
      },
      removeSubstitute: async (lessonId, teacherId) => {
        await tx.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: lessonId, teacherId, role: 'SUBSTITUTE' } });
      },
      removeTeachers: async (lessonId, teacherIds) => {
        await tx.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: lessonId, teacherId: { in: [...teacherIds] } } });
      },
      addTeachers: async (lessonId, rows) => {
        await tx.calendarLessonTeacher.createMany({ data: rows.map((row) => ({ schoolId, calendarLessonId: lessonId, teacherId: row.teacherId, role: row.role })) });
      },
      rememberTeachers: (lessonId) => rememberLessonTeachers(tx, [lessonId]),
      forgetTeachers: (lessonId) => forgetKeptTeachers(tx, [lessonId]),
      keepTeachers: (change) => setKeptTeachers(tx, [change]),
      openQuestions: (absenceId, lessonId, substituteId) => this.directPairReads(tx).openQuestions(absenceId, lessonId, substituteId),
      retarget: async (decisionIds, substituteId) => {
        await tx.teacherAbsenceCover.updateMany({ where: { id: { in: [...decisionIds] } }, data: { substituteId } });
      },
      removeDecision: async (decisionId) => {
        await tx.teacherAbsenceCover.delete({ where: { id: decisionId } });
      },
    };
  }

  /**
   * The notices of a decision, in the transaction of the decision itself when they fit (g1: NOTICES_IN_THE_DECISION_MAX lessons), so that they come with it. Called inside the write,
   * after the decisions; what it writes is marked on the effects (`told`), and `afterCommit` leaves it be.
   */
  async tellWithin(tx: PrismaClient, user: AuthenticatedUser, effects: CoverEffects): Promise<void> {
    if (effects.told || lessonsOf(effects).length > NOTICES_IN_THE_DECISION_MAX) return;
    if ((await this.spentMs(tx)) > NOTICES_IN_THE_DECISION_BEFORE_MS) return;
    // In a savepoint, and with the outbox marked: a notice that cannot be written takes the notices back and not the decision (a decision that is made must not wait for a notice), and they are
    // written after the commit in pieces, tried again and said in the answer if they fail (`afterCommit`). Mail and push of the notices that were rolled back are taken off too.
    const savepoint = `cover_notices_${randomUUID().replace(/-/g, '')}`;
    const mark = this.notifications.outboxMark(tx);
    await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
    try {
      // How long a row is waited for is the transaction's own again afterwards: rolled back with the savepoint, or put back here.
      const [setting] = (await tx.$queryRaw<Array<{ previous: string }>>`SELECT current_setting('lock_timeout') AS "previous"`) ?? [];
      await tx.$executeRaw`SELECT set_config('lock_timeout', ${NOTICE_LOCK_WAIT}, true)`;
      await this.tellIn(tx, user, effects, randomUUID(), false);
      await tx.$executeRaw`SELECT set_config('lock_timeout', ${setting?.previous ?? '0'}, true)`;
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
      effects.told = true;
    } catch (error) {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
      this.notifications.outboxTruncate(tx, mark);
      this.logger.warn(`Cover notices could not be written with the decision, they are tried after it [lessons=${lessonsOf(effects).length}, ${errorTag(error)}]`);
    }
  }

  /** How long the transaction has been open, by the database's own clock. */
  private async spentMs(tx: PrismaClient): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ seconds: number }>>`SELECT extract(epoch FROM (clock_timestamp() - transaction_timestamp()))::float8 AS seconds`;
    return (rows?.[0]?.seconds ?? 0) * 1000;
  }

  /**
   * Writes the notices of `effects` (the colleagues, the class, the questions that were closed) and, when `broadcast`, tells the teacher apps the lessons changed: all in `tx`, under `key`.
   * Inside the decision's own transaction (`tellWithin`) it does NOT broadcast: the teacher apps write the lesson they are sent into their offline cache, and RealtimeService.notifyLessonsChanged
   * is documented as called AFTER the write has committed; `afterCommit` broadcasts the lessons of a decision that told in its transaction.
   */
  private async tellIn(tx: PrismaClient, user: AuthenticatedUser, effects: CoverEffects, key: string, broadcast = true): Promise<void> {
    const schoolId = requireSchoolId(user);
    const notices = settleNotices(effects.notices);
    const classNotices = settleClassNotices(effects.classNotices);
    const closedRequests = settleClosedRequests(effects.closedRequests ?? []);
    const passNotices = settlePassNotices(effects.passNotices ?? []);
    if (notices.length > 0 || classNotices.length > 0 || closedRequests.length > 0 || passNotices.length > 0) {
      const timezone = await schoolTimezone(tx, schoolId);
      // Gathered in the order they are told and written together (notifyMany), so that the statements do not grow with the lessons. The order is the one the push reads: a person with
      // several of one kind has one push, made of the first of them.
      const gathered: NoticeInput[] = [];
      const sink = gatheredInto(gathered);
      const arriving = notices.filter((notice): notice is ArrivalNotice => notice.kind === 'ARRIVING');
      const lessonNotices =
        arriving.length > 0 || classNotices.length > 0
          ? await this.calendarLessons.boardNotices(tx, { arriving, classes: classNotices, timezone, idempotencyKey: key, actorId: user.userId, byWeek: effects.byWeek })
          : { arriving: [], classes: [] };
      const toldByWeek: Gathered = effects.undoneWeeks ? ['COVER', 'WITHDRAWN'] : effects.byWeek ? ['COVER'] : [];
      await sendNotices(sink, tx, schoolId, timezone, notices.filter((notice): notice is PendingNotice => notice.kind !== 'ARRIVING'), key, toldByWeek);
      gathered.push(...lessonNotices.arriving);
      await sendPassNotices(sink, tx, schoolId, timezone, passNotices, key);
      gathered.push(...lessonNotices.classes);
      // The colleagues asked who did not get it: it is taken (Vikariefrågan).
      for (const closed of closedRequests) {
        await sendClosed(sink, tx, {
          schoolId,
          timezone,
          context: { requestId: closed.requestId, lessonIds: closed.lessonIds },
          recipientIds: closed.recipientIds,
          reason: closed.reason ?? 'TAKEN',
          idempotencyKey: key,
        });
      }
      await this.notifications.notifyMany(tx, gathered);
    }
    if (broadcast && effects.lessonIds.length > 0) await this.realtime.notifyLessonsChanged(tx, [...new Set(effects.lessonIds)]);
    // A database error that something in this transaction swallowed (the broadcast swallows its own) leaves it aborted, and the COMMIT of an aborted transaction is a ROLLBACK that nobody is told
    // of: the piece would be taken for written. A statement asks, and an aborted transaction refuses it.
    await tx.$queryRaw`SELECT 1`;
  }

  /** A pause between two tries of a piece (a method, so that a spec can shorten it). */
  protected pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * After the commit: the notices that were not written with the decision, in pieces (each its own transaction, tried NOTICE_TRIES times, told under the piece's key), the rastvaktspass'
   * vikarier and the boards. Never throws, and says what it could not write: `unnotified` are the lessons whose notices are not written, and the caller puts them in its answer.
   */
  async afterCommit(user: AuthenticatedUser, effects: CoverEffects, key: string = randomUUID()): Promise<NoticeReport> {
    const schoolId = requireSchoolId(user);
    const unnotified: string[] = [];
    // The lessons whose teacher apps were not told in a piece (the piece was never written, or its time ran out): the lessons ARE changed, and the apps write what they are sent into their offline cache.
    const unheard: string[] = [];
    if (!effects.told) {
      const deadline = Date.now() + NOTICES_BUDGET_MS;
      const pieces = piecesOf(effects);
      for (const [index, piece] of pieces.entries()) {
        // A piece that is not written says its lessons, and the passes it carried by their shift (the client counts them). When the time is out the pieces that are left are not tried.
        if (Date.now() >= deadline) {
          this.logger.error(`Cover notices were not written: the time for them ran out [lessons=${piece.lessonIds.length}]`);
          unnotified.push(...piece.lessonIds, ...piece.passNotices.map((notice) => notice.shiftId));
          unheard.push(...piece.lessonIds);
        } else if (!(await this.tellPiece(user, piece, `${key}:${index}`, deadline))) {
          unnotified.push(...piece.lessonIds, ...piece.passNotices.map((notice) => notice.shiftId));
          unheard.push(...piece.lessonIds);
        }
      }
    }
    // A decision that told in its own transaction did not broadcast there (the lessons were not committed): the teacher apps hear of its lessons now. A piece that was written broadcast its own lessons
    // in its transaction; the lessons of a piece that was not are sent here, in a transaction of their own, because the apps hear of a lesson from the broadcast and from nothing else (g579's follow-up).
    const heard = [...new Set(effects.told ? effects.lessonIds : unheard)];
    if (heard.length > 0) {
      await this.prisma
        .withRls(user, (tx) => this.realtime.notifyLessonsChanged(tx, heard))
        .catch((error: unknown) => this.logger.warn(`Cover lessons not broadcast after commit [lessons=${heard.length}, ${errorTag(error)}]`));
    }
    const dates = [...new Set(effects.dates)].sort();
    if (dates.length > 0) {
      try {
        this.realtime.notifyCoverBoardChanged(schoolId, dates[0]!, dates[dates.length - 1]!);
      } catch {
        this.logger.debug(`Cover board broadcast failed [school=${schoolId}]`);
      }
    }
    return { unnotified };
  }

  /** One piece of notices in a transaction of its own, tried NOTICE_TRIES times (while `deadline` has not passed): the same key every time, so that a try that did commit and was not heard of is not told twice. */
  private async tellPiece(user: AuthenticatedUser, piece: CoverEffects, key: string, deadline: number): Promise<boolean> {
    let last = 'unknown';
    for (let attempt = 1; attempt <= NOTICE_TRIES; attempt += 1) {
      if (attempt > 1 && Date.now() >= deadline) break;
      try {
        await this.prisma.withRls(user, (tx) => this.tellIn(tx, user, piece, key));
        return true;
      } catch (error) {
        last = errorTag(error);
        this.logger.warn(`Cover notices: try ${attempt} of ${NOTICE_TRIES} failed [lessons=${piece.lessonIds.length}, ${last}]`);
        if (attempt < NOTICE_TRIES) await this.pause(200 * attempt);
      }
    }
    this.logger.error(`Cover notices were not written [lessons=${piece.lessonIds.length}, last=${last}]`);
    return false;
  }

  /** A write, with its database refusals as coded 4xx (cover-errors.ts). */
  async write<T>(user: AuthenticatedUser, body: (tx: PrismaClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.withRls(user, body, { timeoutMs: 60_000 });
    } catch (error) {
      rethrowCoverError(error);
    }
  }

  /**
   * The pair as a decision on it would find it (status, its decision, whether it is still affected), read from `reads`: what the substitute's preview says of a row
   * before anything is decided (Vikarie till markerade). The refusals of a decision are `decideInTransaction`'s own.
   */
  pairState(reads: PairReads, absenceId: string, lessonId: string): Promise<PairState> {
    return this.readPair(reads, absenceId, lessonId, this.now());
  }

  /** The pair's reads as they go to the transaction: the statements the board has always sent. */
  private directPairReads(tx: PrismaClient): PairReads {
    return {
      absence: (absenceId) =>
        tx.teacherAbsence.findUnique({
          where: { id: absenceId },
          // The period only; never the reason.
          select: { id: true, userId: true, startsAt: true, endsAt: true, status: true },
        }),
      lesson: (lessonId) => this.calendarLessons.requireLesson(tx, lessonId),
      decisionsOn: (lessonIds) => decisionsOn(tx, lessonIds),
      absentAmong: (userIds, lesson) => this.absentAmong(tx, userIds, lesson),
      openQuestions: async (absenceId, lessonId, substituteId) =>
        (await tx.coverRequestLesson.findMany({
          where: { open: true, absenceId, calendarLessonId: lessonId },
          select: {
            request: {
              select: {
                id: true,
                lessons: { select: { calendarLessonId: true } },
                recipients: { where: { answer: 'PENDING', userId: { not: substituteId } }, select: { userId: true } },
              },
            },
          },
        })) ?? [],
    };
  }

  private async readPair(reads: PairReads, absenceId: string, lessonId: string, now: Date): Promise<PairState> {
    const absence = await reads.absence(absenceId);
    if (!absence) throw notAffected();
    const lesson = await reads.lesson(lessonId);
    const decisions = await reads.decisionsOn([lesson.id]);
    const decision = decisions.find((row) => row.absenceId === absence.id);
    const teachers = lesson.teachers ?? [];
    const absentOnLesson = teachers.some((t) => t.teacherId === absence.userId);
    const overlapping = lesson.startsAt < absence.endsAt && lesson.endsAt > absence.startsAt;
    const isLive = absence.status === 'ACTIVE' && absentOnLesson && LIVE_STATUSES.includes(lesson.status) && overlapping;
    if (!isLive && !(decision && absence.status === 'ACTIVE')) throw notAffected();
    const substitutes = teachers.filter((t) => t.role === 'SUBSTITUTE' && t.teacherId !== absence.userId).map((t) => t.teacherId);
    const away = await reads.absentAmong(substitutes, lesson);
    const derived = deriveStatus(
      {
        lessonStatus: lesson.status,
        endsAt: lesson.endsAt,
        decision: (decision?.decision ?? null) as CoverDecisionKind | null,
        coveringSubstituteIds: substitutes.filter((id) => !away.has(id)),
        othersOnLesson: teachers.some((t) => t.teacherId !== absence.userId),
      },
      now,
    );
    return { absence, lesson, decisions, decision, absentOnLesson, isLive, derived };
  }

  /** Of these people, those with an ACTIVE absence overlapping the lesson. */
  private async absentAmong(
    tx: PrismaClient,
    userIds: readonly string[],
    lesson: { startsAt: Date; endsAt: Date },
  ): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows =
      (await tx.teacherAbsence.findMany({
        where: { userId: { in: [...userIds] }, status: 'ACTIVE', startsAt: { lt: lesson.endsAt }, endsAt: { gt: lesson.startsAt } },
        select: { userId: true },
      })) ?? [];
    return new Set(rows.map((row) => row.userId));
  }
}

/** The items up to the first whose lesson is already among them. */
const untilRepeated = <T extends { lessonId: string }>(items: readonly T[]): T[] => {
  const seen = new Set<string>();
  const end = items.findIndex((item) => seen.has(item.lessonId) || !seen.add(item.lessonId));
  return items.slice(0, end === -1 ? items.length : end);
};

/** The lessons that more than one of these items are about. */
const sharedLessons = (items: ReadonlyArray<{ lessonId: string }>): Set<string> => {
  const seen = new Set<string>();
  return new Set(items.filter((item) => seen.has(item.lessonId) || !seen.add(item.lessonId)).map((item) => item.lessonId));
};

const closedRequest = (asked: OpenQuestion): ClosedRequest => ({
  requestId: asked.request.id,
  lessonIds: asked.request.lessons.map((line) => line.calendarLessonId),
  recipientIds: asked.request.recipients.map((recipient) => recipient.userId),
});

export function merge(into: CoverEffects, from: CoverEffects): void {
  into.lessonIds.push(...from.lessonIds);
  into.dates.push(...from.dates);
  into.notices.push(...from.notices);
  into.classNotices.push(...from.classNotices);
  into.warnings.push(...from.warnings);
  into.passNotices.push(...(from.passNotices ?? []));
  into.closedRequests.push(...(from.closedRequests ?? []));
  into.reassigned.push(...(from.reassigned ?? []));
  into.untaught.push(...(from.untaught ?? []));
  into.doubleBooked.push(...(from.doubleBooked ?? []));
  // The steps of one write run one after the other: whom this one took off was put back by nobody any more.
  const off = new Set(from.takenOff ?? []);
  into.restored = [...into.restored.filter((standing) => !off.has(`${standing.lessonId} ${standing.teacherId}`)), ...(from.restored ?? [])];
  into.takenOff.push(...(from.takenOff ?? []));
  if (from.undoneWeeks) into.undoneWeeks = Object.assign(into.undoneWeeks ?? {}, from.undoneWeeks);
}

/** One notice per question, whatever number of its lessons the batch decided. */
export function settleClosedRequests(closed: readonly ClosedRequest[]): ClosedRequest[] {
  const byRequest = new Map<string, ClosedRequest>();
  for (const entry of closed) {
    const known = byRequest.get(entry.requestId);
    byRequest.set(
      entry.requestId,
      known
        ? {
            ...known,
            lessonIds: [...new Set([...known.lessonIds, ...entry.lessonIds])],
            recipientIds: [...new Set([...known.recipientIds, ...entry.recipientIds])],
          }
        : entry,
    );
  }
  return [...byRequest.values()];
}

/** One class notice per lesson and kind: two pairs of one lesson covered in a batch tell the class once. */
export function settleClassNotices(notices: readonly ClassNotice[]): ClassNotice[] {
  const byKey = new Map<string, ClassNotice>();
  for (const notice of notices) {
    const key = `${notice.lessonId}:${notice.type}`;
    const known = byKey.get(key);
    byKey.set(key, known ? { ...known, teacherIds: [...new Set([...known.teacherIds, ...notice.teacherIds])] } : notice);
  }
  return [...byKey.values()];
}

/**
 * A batch of undos, the decisions on each lesson newest first (the order
 * undoInTransaction demands), lessons in the order they were sent. An item
 * with no decision keeps its place last on its lesson and is refused there.
 */
export function newestFirstPerLesson<T extends { lessonId: string; absenceId: string }>(
  items: readonly T[],
  decisions: readonly DecisionRow[],
): T[] {
  const rank = new Map(decisions.map((row, index) => [`${row.calendarLessonId}:${row.absenceId}`, index]));
  const byLesson = new Map<string, T[]>();
  for (const item of items) byLesson.set(item.lessonId, [...(byLesson.get(item.lessonId) ?? []), item]);
  // decisionsOn reads oldest first (decidedAt, id): a higher index is newer.
  const at = (item: T) => rank.get(`${item.lessonId}:${item.absenceId}`) ?? -1;
  return [...byLesson.values()].flatMap((group) => [...group].sort((a, b) => at(b) - at(a)));
}

/** from ≤ to, at most `days` days inclusive. */
export function checkWindow(from: string, to: string, days: number): void {
  if (to < from) {
    throw new BadRequestException({ message: 'to: tidigast samma dag som from.', code: COVER_RANGE });
  }
  if (dayDate(to).getTime() - dayDate(from).getTime() > (days - 1) * 86_400_000) {
    throw new BadRequestException({ message: `Högst ${days} dagar åt gången.`, code: COVER_RANGE });
  }
}

function held(): ConflictException {
  return new ConflictException({ message: 'Lektionen har redan hållits och ändras inte.', code: COVER_LESSON_HELD });
}

function started(): ConflictException {
  return new ConflictException({
    message: 'Lektionen har redan börjat och kan inte ställas in. Tillsätt en vikarie eller välj självstudier.',
    code: COVER_LESSON_STARTED,
  });
}

function stale(current: string): ConflictException {
  return new ConflictException({
    message: 'Lektionen har ändrats sedan tavlan lästes. Läs om tavlan.',
    code: COVER_STALE,
    // params: the one place the error filter lets a value through, scalars only.
    params: { current },
  });
}

export function notAffected(): NotFoundException {
  return new NotFoundException({ message: 'Lektionen berörs inte av frånvaron.', code: COVER_NOT_AFFECTED });
}

/** A bulk or apply item's refusal, with the lesson it was about (in params, which the error filter passes). */
export function naming(error: unknown, lessonId: string): unknown {
  if (!(error instanceof HttpException)) return error;
  const body = error.getResponse();
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : { message: body };
  const params = typeof record.params === 'object' && record.params !== null ? (record.params as Record<string, unknown>) : {};
  return new HttpException({ ...record, params: { ...params, lessonId } }, error.getStatus());
}

