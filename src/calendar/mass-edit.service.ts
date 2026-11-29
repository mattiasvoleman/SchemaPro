import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { LessonWarning, UpdateMasterLessonResult } from './master-lessons.service';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { couldHaveMadeRoom, ringOf } from './mass-edit-plan';
import { outOfTime } from '../common/bulk';
import { requireSchoolId } from '../common/utils/request-context';
import { isWriteConflict, writeConflict } from '../common/utils/prisma-errors';
import { PrismaService } from '../database/prisma.service';
import { lockYearForRegeneration } from '../optimization/regeneration-lock';
import { DIRECT_REACH_UNANSWERED } from '../publication/direct-reach';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { parseTimeString } from '../common/utils/time';
import type { MassEditDto, MassEditOnClash, MassEditPatchDto } from './dto/mass-edit.dto';
import { LESSON_CHANGED } from './lesson-expectation';
import { exemptionsOf, type ExemptableRule } from './lesson-exemption';
import { LESSON_IS_PLACED, MasterLessonsService, type MasterLessonResult } from './master-lessons.service';
import { MASTER_LESSON_REFUSED } from './lesson-refusal';
import { orderOf, writeUntilStill, type Attempt, type PlannedItem } from './mass-edit-plan';
import { requireVersionName } from './schedule-version-name';
import { ScheduleVersionsService } from './schedule-versions.service';

/*
 * E5b, FLERA PÅ EN GÅNG: A CHANGE OF MANY LESSONS IN ONE TRANSACTION.
 *
 * `POST /api/v1/master-lessons/bulk`. The body is a list of lessons, each with what it is changed to (the fields of a hand edit's PATCH, restricted to those that a
 * selection is changed in together and that an undo can put back), and what to do with the lessons that cannot go. The request is one transaction:
 *
 *   1. the year's lock, as the other writers of many lessons take it (EXCLUSIVE, 5 s, 409 SCHEDULE_BUSY), so that two mass edits and a Generera queue and none reads the
 *      timetable the other is half way through (a dry run takes the hand edit's own share: it writes nothing that stays). It is held for AT MOST 15 s, which is what
 *      Generera waits for it (5 s) and ten more (MASS_EDIT_MAX_HOLD_MS): a Generera that has solved for minutes and meets the lock at the end of its run is failed whole
 *      after its 5 s, and the lock of a mass edit is the longest of them when it is not bounded. The bound is the transaction's time, and Prisma does not cut a statement that
 *      is waiting for a row somebody else holds: that wait (5 s at most, the transaction's lock_timeout) can run past it (measured, g544), so the lock is held 15 s and, then, that;
 *   2. a safety version, before the first write, in this transaction (a refused change leaves no version describing a change that never happened);
 *   3. each lesson written through the hand edit's own write (MasterLessonsService.updateIn): judged with the lessons before it in the transaction, locked when it
 *      moves, logged, announced, and its published lessons moved and asked about in Direkt, exactly as a PATCH of one lesson does it. The order is made
 *      (mass-edit-plan.ts), a lesson the judge refuses is rolled back to its savepoint and left as it was, and what is refused is tried again once more when something
 *      went through after it;
 *   4. the answer: how many went, how many did not and why, and the same request backwards.
 *
 * WHAT HAPPENS TO THE LESSONS THAT CANNOT GO is the caller's choice and is made with the numbers in front of it: `CANCEL` (the default) writes nothing and answers 409
 * MASS_EDIT_HAS_CLASHES with the two numbers; `PARK` writes what goes and sets the rest aside on the tray, which is how Skola24 keeps the timetable valid, with the
 * message before and not after. `dryRun` asks the question and writes nothing that stays: it is THE SAME CODE, run in the same transaction and rolled back, so the
 * "20 go, 2 clash" it answers is what the same request does when it is sent (the state in between can change, and a lesson that has changed is refused as STALE).
 *
 * THE QUESTION IN DIREKT (P5) is asked by the hand edit's write, after the first lesson that reaches published lessons, and its 409 ends the request whole: the page asks
 * and sends it again. A dry run answers as if it had been asked (it writes nothing that stays, so nobody is reached).
 */

/** The code of a mass edit that was told to cancel and has lessons that cannot go: nothing was written, and the two numbers say how many each. */
export const MASS_EDIT_HAS_CLASHES = 'MASS_EDIT_HAS_CLASHES';
/** The code of a mass edit whose transaction ran out of its time: nothing was written and no version was kept. */
export const MASS_EDIT_TIMED_OUT = 'MASS_EDIT_TIMED_OUT';

/**
 * HOW LONG A MASS EDIT MAY HOLD THE YEAR'S LOCK (g535 L-5). A write holds it EXCLUSIVE for the whole transaction, and a question holds the hand edit's share, which an exclusive
 * waiter queues behind: for as long as the request runs, Generera's save (which waits for the lock 5 s, regeneration-lock.ts, and then fails the whole run: the administrator
 * runs it again) and every hand edit of the year meet 409 SCHEDULE_BUSY. So the request is given what Generera waits and ten seconds more, whatever the number of lessons, and
 * a request that needs longer is a 409 MASS_EDIT_TIMED_OUT with nothing written, whose sentence asks for fewer lessons at a time.
 *
 * What fits (measured by the review of #535, real judge, 35 statements for each lesson that goes, 1.3 ms each on a local database): 100 lessons in 5 s when the database is on the
 * same host, in 14 s at 2 ms to it, in 26 s at 5 ms; so a request of 100 lessons is made at 2 ms and less, and 60 at 5 ms, and 30 at 10 ms.
 */
export const GENERERA_WAITS_FOR_THE_YEAR_MS = 5_000;
export const MASS_EDIT_MAX_HOLD_MS = GENERERA_WAITS_FOR_THE_YEAR_MS + 10_000;
export const massEditTimeoutMs = (): number => MASS_EDIT_MAX_HOLD_MS;

/** The sentence a lesson that is in a ring is told after the judge's own: why it was refused is a ring, and what to do about it (g535 L-6). */
export const MASS_EDIT_RING_SENTENCE =
  'Lektionerna väntar på varandra: var och en tar något som en annan av dem har. En ring går inte som en ändring i taget. Byt plats (för tider) eller Parkering i två steg (för lärare och salar) gör det.';

export type MassEditStatus = 'APPLIED' | 'PARKED' | 'REFUSED';

export interface MassEditLessonOutcome {
  lessonId: string;
  status: MassEditStatus;
  /** What the lesson was refused for: the hand edit's own codes (`MASTER_LESSON_REFUSED`, `LESSON_IS_PLACED`) or `LESSON_CHANGED` (somebody wrote it after the page read it). */
  code?: string;
  /** The judge's sentence, as a PATCH of the lesson alone would have said it. */
  message?: string;
  /** The rules the judge named, as `reasons` of the problem do (`TEACHER`, `ROOM`, `FRAME` …). */
  reasons?: string[];
  /**
   * What a PATCH of the lesson alone says beside the saved lesson, said only when there is something: the staffing policy's WARN (STAFF_TEACHER_NOT_QUALIFIED), the
   * ämnesfördelning, the teachers' days and weeks, the walks between sites, a parallel block split (BLOCK_SPLIT) and an exemption ended (EXEMPTION_ENDED). A mass edit
   * writes through the same write and says the same things; a selection is where they matter most.
   */
  warnings?: LessonWarning[];
  /** The server locked the lesson because it was moved (a lock the request asked for is not said). */
  lockedByMove?: true;
  /**
   * The lesson is refused because it waits for a lesson that waits for it (A takes B's teacher and B takes A's; A moves into B's place and B into A's): no order of the
   * writes lets one of them through, and `message` says so after the judge's sentence. A lesson in a ring is not set aside by `PARK`: it clashes with the others of the ring and
   * with nothing that is in the way of the change as a whole.
   */
  ring?: true;
}

export interface MassEditUndoItem {
  lessonId: string;
  patch: MassEditPatchDto;
}

export interface MassEditResult {
  /** The request was a question: nothing was written (and nothing was kept of what it tried). */
  dryRun: boolean;
  onClash: MassEditOnClash;
  /** The safety version, or null when nothing was written. */
  versionId: string | null;
  /** How many lessons the change went through for. */
  going: number;
  /** How many it did not: refused, and (with PARK) set aside. */
  clashing: number;
  /** How many of those were set aside on the tray. */
  parked: number;
  /** How many people (pupils and guardians) were told, once each, of the lessons whose published lessons moved or went. */
  told: number;
  /** One row for each lesson of the request, in the order the request gave them. */
  lessons: MassEditLessonOutcome[];
  /** The request that puts it back: send it as the items of a new mass edit. Empty for a dry run. */
  undo: MassEditUndoItem[];
}

/** What a refused lesson carries out of the loop. */
interface Refusal {
  code: string;
  message: string;
  reasons: string[];
}

/** A rolled-back run that answers: a dry run, and a request that wrote nothing. Thrown inside the transaction, so that it is rolled back, and caught outside it. */
class RolledBackWithResult {
  constructor(readonly result: MassEditResult) {}
}

interface Row {
  id: string;
  academicYearId: string;
  studentGroupId: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  roomId: string | null;
  teacherId: string | null;
  coTeacherId: string | null;
  isLocked: boolean;
  isParked: boolean;
}

/** The room and the teachers a lesson holds, and the ones its patch would have it hold (mass-edit-plan.ts: a lesson waits for the one that lets go of what it takes). */
function holdsOf(row: Row, patch: MassEditPatchDto): NonNullable<PlannedItem['holds']> {
  const of = (room: string | null, teacher: string | null, coTeacher: string | null): string[] => [
    ...(room === null ? [] : [`room:${room}`]),
    ...[teacher, coTeacher].flatMap((id) => (id === null ? [] : [`teacher:${id}`])),
  ];
  // The class is in both lists: it is what the lesson is held against wherever it stands, and a key in both is never taken (the order does not change).
  const group = `group:${row.studentGroupId}`;
  return {
    from: [...of(row.roomId, row.teacherId, row.coTeacherId), group],
    to: [...of(patch.roomId !== undefined ? patch.roomId : row.roomId, patch.teacherId !== undefined ? patch.teacherId : row.teacherId, patch.coTeacherId !== undefined ? patch.coTeacherId : row.coTeacherId), group],
  };
}

const hhmm = (time: Date): string => time.toISOString().slice(11, 16);
const minutes = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const minutesOfClock = (clock: string): number => {
  const parsed = parseTimeString(clock);
  return parsed.getUTCHours() * 60 + parsed.getUTCMinutes();
};

/** The fields a mass edit changes and its undo puts back. */
const RESTORED = ['dayOfWeek', 'startTime', 'endTime', 'roomId', 'teacherId', 'coTeacherId', 'isLocked', 'isParked'] as const;
type Restored = (typeof RESTORED)[number];

/** The values of the restored fields as a row holds them, in the forms the request takes. */
function valuesOf(source: Row | MasterLessonResult): Record<Restored, unknown> {
  const time = (value: Date | string): string => (typeof value === 'string' ? value.slice(0, 5) : hhmm(value));
  return {
    dayOfWeek: source.dayOfWeek,
    startTime: time(source.startTime),
    endTime: time(source.endTime),
    roomId: source.roomId,
    teacherId: source.teacherId,
    coTeacherId: source.coTeacherId,
    isLocked: source.isLocked,
    isParked: source.isParked,
  };
}

/** The refusal a hand edit's write answers a lesson with, or null for any other error (which ends the request). */
function refusalOf(error: unknown): Refusal | null {
  if (!(error instanceof HttpException) || error.getStatus() !== 409) return null;
  const body = error.getResponse() as { code?: unknown; message?: unknown; params?: { reasons?: unknown; reason?: unknown } };
  const code = body.code;
  if (code !== MASTER_LESSON_REFUSED && code !== LESSON_IS_PLACED && code !== LESSON_CHANGED) return null;
  const reasons = typeof body.params?.reasons === 'string' ? body.params.reasons : typeof body.params?.reason === 'string' ? body.params.reason : '';
  return { code, message: typeof body.message === 'string' ? body.message : '', reasons: reasons === '' ? [] : reasons.split(',') };
}

/** The fields of a patch that change a lesson (`propagate` and `expected` say how, and what the page saw: a patch of those alone changes nothing). */
const CHANGES = ['dayOfWeek', 'startTime', 'endTime', 'roomId', 'teacherId', 'coTeacherId', 'isLocked', 'isParked', 'exempt'] as const;
const changesSomething = (patch: MassEditPatchDto): boolean => CHANGES.some((field) => patch[field] !== undefined);

const isDirectReachQuestion = (error: unknown): boolean =>
  error instanceof HttpException && error.getStatus() === 409 && (error.getResponse() as { code?: unknown }).code === DIRECT_REACH_UNANSWERED;

/**
 * The 409 of a request told to cancel that has lessons that cannot go: nothing was written, and it says how many go and how many do not, and WHICH and WHY (g535 L-9): the
 * request that is sent without a question before it (the undo of the toast) has no dry run to read the lessons from. The problem forwards only flat params (a list is a string
 * under 200 characters), so: the first lessons that cannot go (`lessonIds`, five at most, in the order of the request), what they were refused for (`reasons`, each rule once),
 * how many were changed by somebody else since the page read them (`changed`), are a förläggning's (`placed`) and are in a ring (`ring`). The sentence names the first of them
 * as the judge said it, with the requirement.
 */
function clashesOf(
  outcome: { applied: readonly unknown[]; refused: ReadonlyArray<{ item: { lessonId: string }; refusal: Refusal }> },
  total: number,
  order: ReadonlyMap<string, number>,
  ring: ReadonlySet<string>,
): ConflictException {
  const refused = [...outcome.refused].sort((a, b) => order.get(a.item.lessonId)! - order.get(b.item.lessonId)!);
  const reasons: string[] = [];
  for (const entry of refused) for (const reason of entry.refusal.reasons) if (!reasons.includes(reason) && [...reasons, reason].join(',').length <= 200) reasons.push(reason);
  const first = refused[0]!;
  const inRing = refused.filter((entry) => ring.has(entry.item.lessonId)).length;
  const sentence = [
    `${outcome.applied.length} av ${total} lektioner går och ${refused.length} krockar, så ingenting ändrades.`,
    first.refusal.message === '' ? null : `Först i listan: ${first.refusal.message}`,
    inRing > 0 ? `${inRing} av dem är en ring. ${MASS_EDIT_RING_SENTENCE}` : null,
    'Välj att ändra de som går och parkera resten, eller avbryt.',
  ];
  return new ConflictException({
    message: sentence.filter((part) => part !== null).join(' '),
    code: MASS_EDIT_HAS_CLASHES,
    params: {
      going: outcome.applied.length,
      clashing: refused.length,
      changed: refused.filter((entry) => entry.refusal.code === LESSON_CHANGED).length,
      placed: refused.filter((entry) => entry.refusal.code === LESSON_IS_PLACED).length,
      ring: inRing,
      lessonIds: refused.slice(0, 5).map((entry) => entry.item.lessonId).join(','),
      reasons: reasons.join(','),
    },
  });
}

@Injectable()
export class MassEditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly masters: MasterLessonsService,
    private readonly versions: ScheduleVersionsService,
  ) {}

  async edit(dto: MassEditDto, user: AuthenticatedUser): Promise<MassEditResult> {
    const ids = dto.items.map((item) => item.lessonId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('items: a lesson is named twice.');
    // A lesson with nothing to change is no request: it would be counted as one that goes, and a request of only those would save a version of nothing (g535 L-8).
    if (dto.items.some((item) => !changesSomething(item.patch))) throw new BadRequestException('items: every lesson says what it is changed to (a day, a time, a room, a teacher, a lock, a lesson set aside or an exemption).');
    // A name the school gives a version is held to what a named version is (a name you can see, no NUL: the database refuses that one with a 500 after the lock is taken).
    if (dto.versionName !== undefined && dto.versionName.trim() !== '') requireVersionName(dto.versionName);
    try {
      return await this.prisma.withRls(user, (tx) => this.editIn(tx, dto, user), { timeoutMs: massEditTimeoutMs() });
    } catch (error) {
      if (error instanceof RolledBackWithResult) return error.result;
      if (isWriteConflict(error)) throw writeConflict();
      // The transaction was rolled back when its time ran out, so a second try is as safe as the first.
      if (outOfTime(error) === 'ran out') {
        const seconds = Math.round(massEditTimeoutMs() / 1000);
        throw new ConflictException({
          message: `Ändringen hann inte på ${seconds} sekunder, så ingenting skrevs och ingen version sparades. Ändra färre lektioner åt gången.`,
          code: MASS_EDIT_TIMED_OUT,
          params: { lessons: ids.length, seconds },
        });
      }
      throw error;
    }
  }

  private async editIn(tx: PrismaClient, dto: MassEditDto, user: AuthenticatedUser): Promise<MassEditResult> {
    const dryRun = dto.dryRun === true;
    // The lessons whose published lessons moved or went: the classes are told once for all of them, and not once for each (a pupil whose morning moved gets one notice).
    const told: MasterLessonResult[] = [];
    const onClash: MassEditOnClash = dto.onClash ?? 'CANCEL';
    await enterGrundschemaWrite(tx, requireSchoolId(user));

    // The lessons as they stand, under row-level security (another school's are not found).
    const readRows = async (): Promise<Row[]> => {
      const found: Row[] = await tx.masterLesson.findMany({
        where: { id: { in: dto.items.map((item) => item.lessonId) } },
        select: { id: true, academicYearId: true, studentGroupId: true, dayOfWeek: true, startTime: true, endTime: true, roomId: true, teacherId: true, coTeacherId: true, isLocked: true, isParked: true },
      });
      if (found.length !== dto.items.length) throw new NotFoundException('En av lektionerna finns inte.');
      return found;
    };
    // The year's lock is the year's of THESE lessons, so they are read before it.
    let rows = await readRows();
    const yearId = rows[0]!.academicYearId;
    if (rows.some((row) => row.academicYearId !== yearId)) throw new BadRequestException('items: lessons of one läsår.');

    // EXCLUSIVE for a write, as Ta in and the other writers of many lessons take it; a dry run writes nothing that stays and takes the hand edit's own share (inside updateIn).
    if (!dryRun) {
      await lockYearForRegeneration(tx, yearId);
      // AFTER the lock, read again: waiting for it is waiting for the hand edits that were under way (they hold the year's share), and one of them may have written a lesson of
      // the selection in the meantime. What the lessons held before the first read is what the plan is ordered by and what the undo puts back: put back from the reading
      // before the lock it would take a colleague's change with it, and `expected` would not stop it (the undo expects what THIS change gave).
      rows = await readRows();
    }
    const byId = new Map(rows.map((row) => [row.id, row]));

    // Before the first write, in THIS transaction.
    const version = dryRun
      ? null
      : await this.versions.snapshotInTransaction(tx, yearId, dto.versionName?.trim() || 'Före mängdändring', user);

    // The exemptions the lessons stand with, for the undo to say again: a lesson moved out of the time it was exempt for loses the exemption (it is for the time it was given for).
    const exemptions: ReadonlyMap<string, readonly ExemptableRule[]> = dryRun
      ? new Map()
      : new Map((await tx.masterLesson.findMany({ where: { id: { in: dto.items.map((item) => item.lessonId) } }, select: { id: true, exemptFrom: true } })).map((entry) => [entry.id, exemptionsOf(entry.exemptFrom)]));

    const planned = dto.items.map((item): PlannedItem & { patch: MassEditPatchDto } => {
      const row = byId.get(item.lessonId)!;
      const from = { dayOfWeek: row.dayOfWeek, startMinutes: minutes(row.startTime), endMinutes: minutes(row.endTime) };
      const to = {
        dayOfWeek: item.patch.dayOfWeek ?? from.dayOfWeek,
        startMinutes: item.patch.startTime !== undefined ? minutesOfClock(item.patch.startTime) : from.startMinutes,
        endMinutes: item.patch.endTime !== undefined ? minutesOfClock(item.patch.endTime) : from.endMinutes,
      };
      const moves = to.dayOfWeek !== from.dayOfWeek || to.startMinutes !== from.startMinutes || to.endMinutes !== from.endMinutes;
      return { lessonId: item.lessonId, from, to: moves ? to : null, holds: holdsOf(row, item.patch), patch: item.patch };
    });

    let savepoints = 0;
    /** One try of one lesson: kept when it goes, rolled back to the savepoint when the judge refuses it, the whole request ended for anything else. */
    const attempt = async (item: PlannedItem & { patch: MassEditPatchDto }): Promise<Attempt<UpdateMasterLessonResult | null, Refusal>> => {
      const name = `mass_edit_${(savepoints += 1)}`;
      await tx.$executeRawUnsafe(`SAVEPOINT ${name}`);
      try {
        const result = await this.masters.updateIn(tx, item.lessonId, item.patch, user, told);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
        return { kind: 'APPLIED', result };
      } catch (error) {
        // A dry run is asked "what would this do", not "would the school be asked": the write has been made when the question is thrown (it is thrown after
        // the published lessons have moved), and the dry run keeps it, so that the lessons after it are judged with it there, and rolls everything back at the end.
        if (dryRun && isDirectReachQuestion(error)) {
          await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
          return { kind: 'APPLIED', result: null };
        }
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
        const refusal = refusalOf(error);
        if (refusal) return { kind: 'REFUSED', refusal };
        throw error;
      }
    };

    // A lesson the judge refused for a clash is tried once more only when a lesson went through from a place it asks for; what is refused for another reason (LESSON_CHANGED, LESSON_IS_PLACED) is not made any different by the others.
    const outcome = await writeUntilStill(orderOf(planned), attempt, undefined, (item, refusal, wentThrough) => refusal.code === MASTER_LESSON_REFUSED && couldHaveMadeRoom(item, wentThrough));

    // The lessons refused that wait for each other (g535 L-6): no order lets one of them through, and each is refused because of the others of the ring.
    const ring = ringOf(outcome.refused.filter((refused) => refused.refusal.code === MASTER_LESSON_REFUSED).map((refused) => refused.item));

    // The lessons that cannot go, set aside when that is what was asked (and in a write only: a dry run says how many, and parks nobody). Not a ring: set aside, the
    // lessons that only wait for each other would be taken off the timetable for a change that is possible as a swap.
    const parked: Array<{ item: PlannedItem & { patch: MassEditPatchDto }; refusal: Refusal }> = [];
    if (onClash === 'PARK' && !dryRun) {
      for (const refused of outcome.refused) {
        if (refused.refusal.code !== MASTER_LESSON_REFUSED || ring.has(refused.item.lessonId)) continue;
        // Nothing the page expected of it any more: the lesson is set aside as it stands now, which is what is read, not what the page saw.
        await this.masters.updateIn(tx, refused.item.lessonId, { isParked: true }, user, told);
        parked.push(refused);
      }
    }

    // Written in this transaction, so a request that is refused or rolled back tells nobody, and delivered after the commit. A question tells nobody.
    const people = dryRun ? 0 : await this.masters.tellOnce(tx, requireSchoolId(user), told);

    const order = new Map(dto.items.map((item, index) => [item.lessonId, index]));
    const lessons: MassEditLessonOutcome[] = [
      ...outcome.applied.map(
        ({ item, result }): MassEditLessonOutcome => ({
          lessonId: item.lessonId,
          status: 'APPLIED',
          ...(result?.warnings?.length ? { warnings: result.warnings } : {}),
          ...(result?.lockedByMove ? { lockedByMove: true as const } : {}),
        }),
      ),
      ...outcome.refused.map(({ item, refusal }): MassEditLessonOutcome => ({
        lessonId: item.lessonId,
        status: parked.some((entry) => entry.item.lessonId === item.lessonId) ? 'PARKED' : 'REFUSED',
        code: refusal.code,
        message: ring.has(item.lessonId) ? `${refusal.message} ${MASS_EDIT_RING_SENTENCE}`.trim() : refusal.message,
        reasons: refusal.reasons,
        ...(ring.has(item.lessonId) ? { ring: true as const } : {}),
      })),
    ].sort((a, b) => order.get(a.lessonId)! - order.get(b.lessonId)!);

    const result: MassEditResult = {
      dryRun,
      onClash,
      told: people,
      versionId: version?.id ?? null,
      going: outcome.applied.length,
      clashing: outcome.refused.length,
      parked: parked.length,
      lessons,
      undo: dryRun ? [] : this.undoOf(byId, exemptions, outcome.applied, parked),
    };

    // A question writes nothing that stays.
    if (dryRun) throw new RolledBackWithResult({ ...result, versionId: null });
    // Told to cancel, and a lesson cannot go: nothing is written, and the two numbers say how many each (going may be none).
    if (outcome.refused.length > 0 && onClash === 'CANCEL') throw clashesOf(outcome, dto.items.length, order, ring);
    // Set aside what was refused for a clash only (MASTER_LESSON_REFUSED): a lesson somebody has changed since the page read it, and a lesson Generera wrote from a
    // förläggning, are not "in the way", and are left as they are and said.
    // Nothing written, nothing kept: a request that changed no lesson keeps no version of nothing.
    if (outcome.applied.length === 0 && parked.length === 0) throw new RolledBackWithResult({ ...result, versionId: null });
    return result;
  }

  /** The request that puts the lessons back: the values they held before, in the reverse order they were written in, each expecting what the change gave it. */
  private undoOf(
    before: ReadonlyMap<string, Row>,
    exemptions: ReadonlyMap<string, readonly ExemptableRule[]>,
    applied: ReadonlyArray<{ item: PlannedItem & { patch: MassEditPatchDto }; result: MasterLessonResult | null }>,
    parked: ReadonlyArray<{ item: PlannedItem & { patch: MassEditPatchDto } }>,
  ): MassEditUndoItem[] {
    const steps: MassEditUndoItem[] = [];
    for (const { item, result } of applied) {
      const row = before.get(item.lessonId)!;
      const held = valuesOf(row);
      const now = result ? valuesOf(result) : null;
      // The fields the change named, and the lock the write put on a lesson it moved (a lesson that was not locked and is now: Ångra takes it off again).
      const fields = RESTORED.filter((field) => item.patch[field] !== undefined || (field === 'isLocked' && now !== null && now.isLocked !== held.isLocked));
      const patch: Record<string, unknown> = Object.fromEntries(fields.map((field) => [field, held[field]]));
      if (item.patch.propagate !== undefined) patch['propagate'] = item.patch.propagate;
      const expected: Record<string, unknown> | null = now ? Object.fromEntries(fields.map((field) => [field, now[field]])) : null;
      // The exemption the lesson stood with, which a move ends: said again, so that the undo is judged as the lesson was. And one the request gave is taken back.
      const heldRules = exemptions.get(item.lessonId) ?? [];
      const nowRules = result ? exemptionsOf(result.exemptFrom) : null;
      if (nowRules !== null && (item.patch.exempt !== undefined || heldRules.join() !== nowRules.join())) {
        patch['exempt'] = heldRules;
        if (expected) expected['exempt'] = nowRules;
      }
      if (expected) patch['expected'] = expected;
      steps.push({ lessonId: item.lessonId, patch: patch as MassEditPatchDto });
    }
    for (const { item } of parked) {
      const row = before.get(item.lessonId)!;
      const held = valuesOf(row);
      // Put back where it stood: UN-parking is a placement, judged against the day and the time sent with it. Setting a lesson aside ends its exemption, so it is said again.
      const rules = exemptions.get(item.lessonId) ?? [];
      steps.push({
        lessonId: item.lessonId,
        patch: {
          isParked: false,
          dayOfWeek: held.dayOfWeek as number,
          startTime: held.startTime as string,
          endTime: held.endTime as string,
          roomId: held.roomId as string | null,
          ...(rules.length > 0 ? { exempt: [...rules] } : {}),
          expected: { isParked: true, ...(rules.length > 0 ? { exempt: [] } : {}) },
        },
      });
    }
    return steps.reverse();
  }
}
