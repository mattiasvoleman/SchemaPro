import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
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
import { LESSON_IS_PLACED, MasterLessonsService, type MasterLessonResult } from './master-lessons.service';
import { MASTER_LESSON_REFUSED } from './lesson-refusal';
import { orderOf, writeUntilStill, type Attempt, type PlannedItem } from './mass-edit-plan';
import { ScheduleVersionsService } from './schedule-versions.service';

/*
 * E5b, FLERA PÅ EN GÅNG: A CHANGE OF MANY LESSONS IN ONE TRANSACTION.
 *
 * `POST /api/v1/master-lessons/bulk`. The body is a list of lessons, each with what it is changed to (the fields of a hand edit's PATCH, restricted to those that a
 * selection is changed in together and that an undo can put back), and what to do with the lessons that cannot go. The request is one transaction:
 *
 *   1. the year's lock, as the other writers of many lessons take it (EXCLUSIVE, 5 s, 409 SCHEDULE_BUSY), so that two mass edits and a Generera queue and none reads the
 *      timetable the other is half way through (a dry run takes the hand edit's own share: it writes nothing that stays);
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

/** The time a mass edit of this many lessons may take, as Ta in's: 10 s and 0.6 s a lesson, never more than the 120 s the writers of a whole year stand at. */
export const massEditTimeoutMs = (lessons: number): number => Math.min(120_000, Math.max(15_000, 10_000 + lessons * 600));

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
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  roomId: string | null;
  teacherId: string | null;
  coTeacherId: string | null;
  isLocked: boolean;
  isParked: boolean;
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

const isDirectReachQuestion = (error: unknown): boolean =>
  error instanceof HttpException && error.getStatus() === 409 && (error.getResponse() as { code?: unknown }).code === DIRECT_REACH_UNANSWERED;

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
    try {
      return await this.prisma.withRls(user, (tx) => this.editIn(tx, dto, user), { timeoutMs: massEditTimeoutMs(ids.length) });
    } catch (error) {
      if (error instanceof RolledBackWithResult) return error.result;
      if (isWriteConflict(error)) throw writeConflict();
      // The transaction was rolled back when its time ran out, so a second try is as safe as the first.
      if (outOfTime(error) === 'ran out') {
        const seconds = Math.round(massEditTimeoutMs(ids.length) / 1000);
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
    const onClash: MassEditOnClash = dto.onClash ?? 'CANCEL';
    await enterGrundschemaWrite(tx, requireSchoolId(user));

    // The lessons as they stand, under row-level security (another school's are not found), before the year is locked: the lock is the year's of THESE lessons.
    const rows: Row[] = await tx.masterLesson.findMany({
      where: { id: { in: dto.items.map((item) => item.lessonId) } },
      select: { id: true, academicYearId: true, dayOfWeek: true, startTime: true, endTime: true, roomId: true, teacherId: true, coTeacherId: true, isLocked: true, isParked: true },
    });
    if (rows.length !== dto.items.length) throw new NotFoundException('En av lektionerna finns inte.');
    const yearId = rows[0]!.academicYearId;
    if (rows.some((row) => row.academicYearId !== yearId)) throw new BadRequestException('items: lessons of one läsår.');
    const byId = new Map(rows.map((row) => [row.id, row]));

    // EXCLUSIVE for a write, as Ta in and the other writers of many lessons take it; a dry run writes nothing that stays and takes the hand edit's own share (inside updateIn).
    if (!dryRun) await lockYearForRegeneration(tx, yearId);
    // Before the first write, in THIS transaction.
    const version = dryRun
      ? null
      : await this.versions.snapshotInTransaction(tx, yearId, dto.versionName?.trim() || 'Före mängdändring', user);

    const planned = dto.items.map((item): PlannedItem & { patch: MassEditPatchDto } => {
      const row = byId.get(item.lessonId)!;
      const from = { dayOfWeek: row.dayOfWeek, startMinutes: minutes(row.startTime), endMinutes: minutes(row.endTime) };
      const to = {
        dayOfWeek: item.patch.dayOfWeek ?? from.dayOfWeek,
        startMinutes: item.patch.startTime !== undefined ? minutesOfClock(item.patch.startTime) : from.startMinutes,
        endMinutes: item.patch.endTime !== undefined ? minutesOfClock(item.patch.endTime) : from.endMinutes,
      };
      const moves = to.dayOfWeek !== from.dayOfWeek || to.startMinutes !== from.startMinutes || to.endMinutes !== from.endMinutes;
      return { lessonId: item.lessonId, from, to: moves ? to : null, patch: item.patch };
    });

    let savepoints = 0;
    /** One try of one lesson: kept when it goes, rolled back to the savepoint when the judge refuses it, the whole request ended for anything else. */
    const attempt = async (item: PlannedItem & { patch: MassEditPatchDto }): Promise<Attempt<MasterLessonResult | null, Refusal>> => {
      const name = `mass_edit_${(savepoints += 1)}`;
      await tx.$executeRawUnsafe(`SAVEPOINT ${name}`);
      try {
        const result = await this.masters.updateIn(tx, item.lessonId, item.patch, user);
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

    const outcome = await writeUntilStill(orderOf(planned), attempt);

    // The lessons that cannot go, set aside when that is what was asked (and in a write only: a dry run says how many, and parks nobody).
    const parked: Array<{ item: PlannedItem & { patch: MassEditPatchDto }; refusal: Refusal }> = [];
    if (onClash === 'PARK' && !dryRun) {
      for (const refused of outcome.refused) {
        if (refused.refusal.code !== MASTER_LESSON_REFUSED) continue;
        // Nothing the page expected of it any more: the lesson is set aside as it stands now, which is what is read, not what the page saw.
        await this.masters.updateIn(tx, refused.item.lessonId, { isParked: true }, user);
        parked.push(refused);
      }
    }

    const order = new Map(dto.items.map((item, index) => [item.lessonId, index]));
    const lessons: MassEditLessonOutcome[] = [
      ...outcome.applied.map(({ item }): MassEditLessonOutcome => ({ lessonId: item.lessonId, status: 'APPLIED' })),
      ...outcome.refused.map(({ item, refusal }): MassEditLessonOutcome => ({
        lessonId: item.lessonId,
        status: parked.some((entry) => entry.item.lessonId === item.lessonId) ? 'PARKED' : 'REFUSED',
        code: refusal.code,
        message: refusal.message,
        reasons: refusal.reasons,
      })),
    ].sort((a, b) => order.get(a.lessonId)! - order.get(b.lessonId)!);

    const result: MassEditResult = {
      dryRun,
      onClash,
      versionId: version?.id ?? null,
      going: outcome.applied.length,
      clashing: outcome.refused.length,
      parked: parked.length,
      lessons,
      undo: dryRun ? [] : this.undoOf(byId, outcome.applied, parked),
    };

    // A question writes nothing that stays.
    if (dryRun) throw new RolledBackWithResult({ ...result, versionId: null });
    // Told to cancel, and a lesson cannot go: nothing is written, and the two numbers say how many each (going may be none).
    if (outcome.refused.length > 0 && onClash === 'CANCEL') {
      throw new ConflictException({
        message: `${outcome.applied.length} av ${dto.items.length} lektioner går och ${outcome.refused.length} krockar, så ingenting ändrades. Välj att ändra de som går och parkera resten, eller avbryt.`,
        code: MASS_EDIT_HAS_CLASHES,
        params: { going: outcome.applied.length, clashing: outcome.refused.length },
      });
    }
    // Set aside what was refused for a clash only (MASTER_LESSON_REFUSED): a lesson somebody has changed since the page read it, and a lesson Generera wrote from a
    // förläggning, are not "in the way", and are left as they are and said.
    // Nothing written, nothing kept: a request that changed no lesson keeps no version of nothing.
    if (outcome.applied.length === 0 && parked.length === 0) throw new RolledBackWithResult({ ...result, versionId: null });
    return result;
  }

  /** The request that puts the lessons back: the values they held before, in the reverse order they were written in, each expecting what the change gave it. */
  private undoOf(
    before: ReadonlyMap<string, Row>,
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
      if (now) patch['expected'] = Object.fromEntries(fields.map((field) => [field, now[field]]));
      steps.push({ lessonId: item.lessonId, patch: patch as MassEditPatchDto });
    }
    for (const { item } of parked) {
      const row = before.get(item.lessonId)!;
      const held = valuesOf(row);
      // Put back where it stood: UN-parking is a placement, judged against the day and the time sent with it.
      steps.push({
        lessonId: item.lessonId,
        patch: { isParked: false, dayOfWeek: held.dayOfWeek as number, startTime: held.startTime as string, endTime: held.endTime as string, roomId: held.roomId as string | null, expected: { isParked: true } },
      });
    }
    return steps.reverse();
  }
}
