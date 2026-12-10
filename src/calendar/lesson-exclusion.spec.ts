import { ConflictException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { firstValueFrom, of, throwError, type Observable } from 'rxjs';
import {
  LessonExclusionInterceptor,
  lessonExclusionConflict,
  lessonExclusionOf,
  nameTheOtherLesson,
  refusedByTheDatabase,
} from './lesson-exclusion';

const LESSON = '3f1b7c52-0a6e-4f0e-9b3a-1d2c3e4f5a6b';
const OTHER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

/** A failed COMMIT as Prisma 7.10 reports it: an Error named DriverAdapterError with the driver's cause. */
function commitFailure(detail: string, message = `ML409 TEACHER: lesson ${LESSON} stands against lesson ${OTHER}`): Error {
  const error = new Error('driver adapter error');
  error.name = 'DriverAdapterError';
  (error as Error & { cause?: unknown }).cause = { originalCode: 'ML409', originalMessage: message, detail };
  return error;
}

/** A statement's refusal as a raw call reports it: P2010 with the driver's cause under meta. */
function statementFailure(code: 'P2010' | 'P2039', detail: string): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Raw query failed. Code: `ML409`. Message: `ML409 GROUP: lesson x stands against lesson y`', {
    code,
    clientVersion: 'test',
    meta: { driverAdapterError: { cause: { originalCode: 'ML409', originalMessage: 'ML409 GROUP: lesson x stands against lesson y', detail } } },
  });
}

const DETAIL = (kind: string) => `kind=${kind} lessonId=${LESSON} otherLessonId=${OTHER}`;

describe('lessonExclusionOf: the trigger MasterLessons_a_lesson_is_booked_once (20270331090000)', () => {
  it.each(['TEACHER', 'ROOM', 'GROUP'] as const)('reads %s, the lesson written and the one it stood against, from a failed COMMIT', (kind) => {
    expect(lessonExclusionOf(commitFailure(DETAIL(kind)))).toEqual({ kind, lessonId: LESSON, otherLessonId: OTHER });
  });

  it.each(['P2010', 'P2039'] as const)('reads a statement refused as %s from the cause under meta', (code) => {
    expect(lessonExclusionOf(statementFailure(code, DETAIL('GROUP')))).toEqual({ kind: 'GROUP', lessonId: LESSON, otherLessonId: OTHER });
  });

  it('reads the rule and the two ids from the message when the driver carries no DETAIL', () => {
    expect(lessonExclusionOf(commitFailure('', `ML409 ROOM: lesson ${LESSON} stands against lesson ${OTHER}`))).toEqual({ kind: 'ROOM', lessonId: LESSON, otherLessonId: OTHER });
  });

  it('is still the refusal when the ids are missing: a rule is enough for a code and a reason', () => {
    expect(lessonExclusionOf(commitFailure('kind=TEACHER', 'ML409 TEACHER'))).toEqual({ kind: 'TEACHER', lessonId: null, otherLessonId: null });
  });

  it('is nothing else: another SQLSTATE, an exclusion constraint (23P01), a plain error, an unknown rule and a non-error', () => {
    const other = commitFailure(DETAIL('TEACHER'));
    (other as Error & { cause: { originalCode: string } }).cause.originalCode = 'AS409';
    expect(lessonExclusionOf(other)).toBeNull();
    expect(lessonExclusionOf(new Error(`ML409 TEACHER: lesson ${LESSON}`))).toBeNull();
    expect(lessonExclusionOf(commitFailure('kind=PUPILS'))).toBeNull();
    expect(lessonExclusionOf(commitFailure(DETAIL('PUPILS'), 'ML409 PUPILS: x'))).toBeNull();
    expect(lessonExclusionOf(undefined)).toBeNull();
    expect(lessonExclusionOf('ML409')).toBeNull();
    const exclusion = new Prisma.PrismaClientKnownRequestError('x', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: '23P01' } } } });
    expect(lessonExclusionOf(exclusion)).toBeNull();
  });
});

describe('lessonExclusionConflict: the 409 a clash has everywhere else', () => {
  const named = { id: OTHER, groupIds: new Set(['g1']), className: '7A', subjectName: 'Matematik', day: 2, start: 540, end: 600 };

  it.each(['TEACHER', 'ROOM', 'GROUP'] as const)('is MASTER_LESSON_REFUSED with reason %s and the other lesson by class, subject, day and clock', (kind) => {
    const conflict = lessonExclusionConflict({ kind, lessonId: LESSON, otherLessonId: OTHER }, named);
    expect(conflict).toBeInstanceOf(ConflictException);
    const body = conflict.getResponse() as { code: string; params: Record<string, unknown> };
    expect(body.code).toBe('MASTER_LESSON_REFUSED');
    expect(body.params).toMatchObject({ reason: kind, otherKind: 'LESSON', className: '7A', subjectName: 'Matematik', day: 2, start: '09:00', end: '10:00' });
    // never a person, and nothing that is not flat
    for (const value of Object.values(body.params)) expect(['string', 'number']).toContain(typeof value);
  });

  it('keeps a code and a reason when the other lesson cannot be named', () => {
    const body = lessonExclusionConflict({ kind: 'ROOM', lessonId: null, otherLessonId: null }).getResponse() as { code: string; params: Record<string, unknown> };
    expect(body.code).toBe('MASTER_LESSON_REFUSED');
    expect(body.params).toMatchObject({ reason: 'ROOM' });
    expect(body.params['className']).toBeUndefined();
  });

  it('says a class that holds the lesson as GROUP, never as the pupils the clash rule only shares', () => {
    const body = lessonExclusionConflict({ kind: 'GROUP', lessonId: LESSON, otherLessonId: OTHER }, { ...named, groupIds: new Set(['someone-else']) }).getResponse() as { params: Record<string, unknown> };
    expect(body.params['reason']).toBe('GROUP');
  });
});

describe('naming the other lesson', () => {
  const user = { authId: 'a', schoolId: 's' } as never;
  const row = {
    id: OTHER,
    dayOfWeek: 3,
    startTime: new Date('1970-01-01T13:15:00.000Z'),
    endTime: new Date('1970-01-01T14:00:00.000Z'),
    studentGroupId: 'g1',
    subject: { name: 'Kemi' },
    studentGroup: { name: '8B' },
    extraGroups: [{ studentGroupId: 'g2' }],
  };
  const prismaWith = (find: () => Promise<unknown>) => ({ withRls: (_user: unknown, fn: (tx: unknown) => unknown) => fn({ masterLesson: { findUnique: find } }) }) as never;

  it('reads class, subject, day and clock, and every class that attends', async () => {
    const other = await nameTheOtherLesson(prismaWith(async () => row), user, OTHER);
    expect(other).toMatchObject({ id: OTHER, className: '8B', subjectName: 'Kemi', day: 3, start: 13 * 60 + 15, end: 14 * 60 });
    expect([...other!.groupIds].sort()).toEqual(['g1', 'g2']);
  });

  it('is undefined for a lesson that is gone, and for a read that fails: the refusal is told without it', async () => {
    expect(await nameTheOtherLesson(prismaWith(async () => null), user, OTHER)).toBeUndefined();
    expect(await nameTheOtherLesson(prismaWith(async () => Promise.reject(new Error('boom'))), user, OTHER)).toBeUndefined();
  });

  it('refusedByTheDatabase is null for any other error and never reads for it', async () => {
    const find = jest.fn(async () => row);
    expect(await refusedByTheDatabase(prismaWith(find), user, new Error('x'))).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it('refusedByTheDatabase names the lesson for a signed-in reader, and says none for a route with no reader', async () => {
    const find = jest.fn(async () => row);
    const named = await refusedByTheDatabase(prismaWith(find), user, commitFailure(DETAIL('TEACHER')));
    expect((named!.getResponse() as { params: Record<string, unknown> }).params).toMatchObject({ reason: 'TEACHER', className: '8B', subjectName: 'Kemi', day: 3, start: '13:15', end: '14:00' });
    const unnamed = await refusedByTheDatabase(prismaWith(find), undefined, commitFailure(DETAIL('TEACHER')));
    expect((unnamed!.getResponse() as { params: Record<string, unknown> }).params['className']).toBeUndefined();
    expect(find).toHaveBeenCalledTimes(1);
  });
});

describe('LessonExclusionInterceptor: every route', () => {
  const context = { switchToHttp: () => ({ getRequest: () => ({ user: { authId: 'a', schoolId: 's' } }) }) } as unknown as ExecutionContext;
  const row = {
    id: OTHER,
    dayOfWeek: 1,
    startTime: new Date('1970-01-01T08:00:00.000Z'),
    endTime: new Date('1970-01-01T09:00:00.000Z'),
    studentGroupId: 'g1',
    subject: { name: 'Svenska' },
    studentGroup: { name: '7A' },
    extraGroups: [],
  };
  const interceptor = new LessonExclusionInterceptor({ withRls: (_user: unknown, fn: (tx: unknown) => unknown) => fn({ masterLesson: { findUnique: async () => row } }) } as never);
  const handler = (stream: Observable<unknown>): CallHandler => ({ handle: () => stream });

  it('answers a failed write as the 409 with the other lesson named, not as the 500 it would be', async () => {
    const result = firstValueFrom(interceptor.intercept(context, handler(throwError(() => commitFailure(DETAIL('GROUP'))))));
    await expect(result).rejects.toBeInstanceOf(ConflictException);
    await result.catch((error: ConflictException) => {
      expect(error.getResponse()).toMatchObject({ code: 'MASTER_LESSON_REFUSED', params: { reason: 'GROUP', className: '7A', subjectName: 'Svenska' } });
    });
  });

  it('lets every other error and every answer through untouched', async () => {
    const boom = new Error('boom');
    await expect(firstValueFrom(interceptor.intercept(context, handler(throwError(() => boom))))).rejects.toBe(boom);
    await expect(firstValueFrom(interceptor.intercept(context, handler(of({ ok: true }))))).resolves.toEqual({ ok: true });
  });
});
