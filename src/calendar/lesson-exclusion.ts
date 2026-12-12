import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { catchError, from, mergeMap, throwError, type Observable } from 'rxjs';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { driverAdapterCode } from '../common/utils/prisma-errors';
import { PrismaService } from '../database/prisma.service';
import { clashRefusalOf, type NamedLesson } from './lesson-judge';
import { lessonRefusedConflict } from './lesson-refusal';

/*
 * D1: THE DATABASE REFUSED A DOUBLE BOOKING, AND SAYS WHICH LESSON IT WAS AGAINST.
 *
 * Every write of the grundschema's lessons asks the clash rule first (MasterLessonsService.findConflicts) and then writes, in a read that nothing holds
 * still. Two writers that ask at once both hear "free", and both write. The trigger MasterLessons_a_lesson_is_booked_once (20270331090000) asks the same
 * question of the database when a transaction is to be confirmed, with the year's lock held, and refuses the one that comes second: SQLSTATE ML409,
 * DETAIL `kind=TEACHER|ROOM|GROUP lessonId=<uuid> otherLessonId=<uuid>`, ids and the rule and never a person.
 *
 * It arrives where the transaction ends, so from whichever write path was running. This module is the one place that reads it, for the three that answer
 * with it: the request (LessonExclusionInterceptor, every route), the exception filter (the net under it, with no lesson named), and a Generera run (which
 * stores it as the write conflict it was, run-failure.ts). All three say it as the hand edit says a clash: 409 MASTER_LESSON_REFUSED, the reason, and the other
 * lesson by class, subject, day and clock (lesson-refusal.ts), so that no client needs a sentence of its own.
 */

/** The SQLSTATE the trigger raises. */
export const LESSON_EXCLUSION_SQLSTATE = 'ML409';

export type LessonExclusionKind = 'TEACHER' | 'ROOM' | 'GROUP';

/** What the trigger named: the rule, the lesson that was being written (it is rolled back, so it is not found again) and the one it stood against. */
export interface LessonExclusion {
  kind: LessonExclusionKind;
  lessonId: string | null;
  otherLessonId: string | null;
}

interface Cause {
  originalCode?: unknown;
  originalMessage?: unknown;
  detail?: unknown;
}

const KINDS: readonly LessonExclusionKind[] = ['TEACHER', 'ROOM', 'GROUP'];
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * Recognises the trigger's refusal, as a failed COMMIT reports it (a DriverAdapterError whose cause carries the code), as a statement reports it (P2010
 * for raw SQL, P2039 for a model call: the cause under meta.driverAdapterError, the rendered message otherwise). Null for every other error.
 */
export function lessonExclusionOf(error: unknown): LessonExclusion | null {
  let cause: Cause | undefined;
  let rendered = '';
  if (driverAdapterCode(error) === LESSON_EXCLUSION_SQLSTATE) {
    cause = (error as { cause?: Cause }).cause;
  } else {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
    cause = (error.meta as { driverAdapterError?: { cause?: Cause } } | undefined)?.driverAdapterError?.cause;
    const byMeta = cause?.originalCode === LESSON_EXCLUSION_SQLSTATE;
    const byMessage = (error.code === 'P2039' || error.code === 'P2010') && error.message.includes(`Code: \`${LESSON_EXCLUSION_SQLSTATE}\``);
    if (!byMeta && !byMessage) return null;
    rendered = error.message;
  }
  const text = typeof cause?.originalMessage === 'string' ? cause.originalMessage : (/Message: `([\s\S]*)`/.exec(rendered)?.[1] ?? rendered);
  const detail = typeof cause?.detail === 'string' ? cause.detail : '';
  const kind = /kind=([A-Z]+)/.exec(detail)?.[1] ?? new RegExp(`${LESSON_EXCLUSION_SQLSTATE} ([A-Z]+):`).exec(text)?.[1];
  if (!KINDS.includes(kind as LessonExclusionKind)) return null;
  return {
    kind: kind as LessonExclusionKind,
    lessonId: new RegExp(`lessonId=(${UUID})`, 'i').exec(detail)?.[1] ?? new RegExp(`lesson (${UUID}) stands`, 'i').exec(text)?.[1] ?? null,
    otherLessonId: new RegExp(`otherLessonId=(${UUID})`, 'i').exec(detail)?.[1] ?? new RegExp(`against lesson (${UUID})`, 'i').exec(text)?.[1] ?? null,
  };
}

/** A name in a refusal's params: the exception filter drops the whole member past 200 characters (lesson-judge.ts). */
const NAME_LIMIT = 120;
const shortened = (text: string): string => (text.length <= NAME_LIMIT ? text : `${text.slice(0, NAME_LIMIT - 1)}…`);
const minutesOfTime = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();

/**
 * The 409 the hand edit gives a clash (MASTER_LESSON_REFUSED, `reason` TEACHER, ROOM or GROUP, and the other lesson in `params`), from what the trigger named.
 * Without `other` it still has a code and a reason, and says no lesson: the other may have gone since, or the reader could not look.
 */
export function lessonExclusionConflict(hit: LessonExclusion, other?: NamedLesson & { id: string }): ConflictException {
  const refusal =
    other === undefined
      ? { reason: hit.kind, params: {} }
      : clashRefusalOf({ kind: hit.kind, message: '', masterLessonId: other.id }, other, other.groupIds, { startMinutes: other.start, endMinutes: other.end });
  return lessonRefusedConflict([{ verdict: { refusals: [refusal] } }]);
}

/**
 * The lesson the trigger named, by class, subject, day and clock, read in a transaction of its own as the caller (the write that met the refusal is rolled
 * back). Undefined when it is gone or cannot be read: the refusal is then told without it.
 *
 * Known and accepted (g675 I-4): the other lesson is read as it stands committed. A row that the same transaction wrote and that the refusal rolled back is not found
 * (no lesson is named), and in a swap where both lessons move, the other one is named at its old time. Rare, and a sentence without a lesson is still a sentence.
 */
export async function nameTheOtherLesson(prisma: PrismaService, user: AuthenticatedUser, id: string): Promise<(NamedLesson & { id: string }) | undefined> {
  try {
    const row = await prisma.withRls(user, (tx) =>
      tx.masterLesson.findUnique({
        where: { id },
        select: {
          id: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          studentGroupId: true,
          subject: { select: { name: true } },
          studentGroup: { select: { name: true } },
          extraGroups: { select: { studentGroupId: true } },
        },
      }),
    );
    if (!row) return undefined;
    return {
      id: row.id,
      groupIds: new Set([row.studentGroupId, ...row.extraGroups.map((entry) => entry.studentGroupId)]),
      className: shortened(row.studentGroup.name),
      subjectName: shortened(row.subject.name),
      day: row.dayOfWeek,
      start: minutesOfTime(row.startTime),
      end: minutesOfTime(row.endTime),
    };
  } catch {
    return undefined;
  }
}

/** The 409 for an error that is the trigger's refusal, with the other lesson named; null for every other error. Never throws. */
export async function refusedByTheDatabase(prisma: PrismaService, user: AuthenticatedUser | undefined, error: unknown): Promise<ConflictException | null> {
  const hit = lessonExclusionOf(error);
  if (!hit) return null;
  const other = user && hit.otherLessonId ? await nameTheOtherLesson(prisma, user, hit.otherLessonId) : undefined;
  return lessonExclusionConflict(hit, other);
}

/**
 * Every route that writes the grundschema's lessons ends in one transaction, and the trigger answers where it ends. One interceptor, on every route, so that
 * no write path (the hand edit, a swap, Ta in, Flera på en gång, a restore, Generera's apply, the import, Skriv in förläggningarna, Optimera salar) answers
 * the refusal as a 500 "okänt fel", and a new path does not have to remember to (lesson-write-refusals.inventory.spec.ts holds the list of the paths).
 */
@Injectable()
export class LessonExclusionInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (lessonExclusionOf(error) === null) return throwError(() => error);
        const user = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>().user;
        return from(refusedByTheDatabase(this.prisma, user, error)).pipe(mergeMap((conflict) => throwError(() => conflict ?? error)));
      }),
    );
  }
}
