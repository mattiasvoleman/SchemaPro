import { BadRequestException, ConflictException, ForbiddenException, HttpException, InternalServerErrorException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DATABASE_BUSY, TRANSACTION_TIMED_OUT } from '../database/pool-wait';
import { directReachUnanswered } from '../publication/direct-reach';
import { WorkDaysRefusal } from './work-days';
import {
  DATABASE_CONNECTION_LOST,
  ENGINE_UNAVAILABLE_CODE,
  GENERATE_DATABASE_ERROR,
  GENERATE_FAILED_UNEXPECTED,
  GENERATE_LOCK_TIMEOUT,
  GENERATE_REFUSED,
  GENERATE_SERVICE_ERROR,
  GENERATE_WRITE_CONFLICT,
  GENERATE_END_NOT_RECORDED,
  RUN_END_NOT_RECORDED_DETAIL,
  failureAfterTheAnswer,
  runFailureOf,
} from './run-failure';

/*
 * E9 (omgång 15, beslutet ~06:55): a Generera run that ends FAILED ends with a code, whatever failed. A run that ended with none could not be told
 * from an answer lost after the engine had given it. Each way a run can fail without a code of its own is named here, and the last resort is a code too.
 * The database holds the net under it (OptimizationJobs_failed_has_a_code), proved by scripts/test/probe-motorns-svar.ts.
 */

const known = (code: string, meta?: Record<string, unknown>, message = 'boom') => new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test', ...(meta ? { meta } : {}) });

describe('runFailureOf: every failure of a run has a code', () => {
  it('stores a sentence of its own for a run that ended on the Direkt question: the refusal\'s promises a change that will not be made (g742, finding 7)', () => {
    const stored = runFailureOf(directReachUnanswered({ validFrom: '2026-08-17', validTo: '2027-06-11' }));

    expect(stored).toEqual({
      message: 'Körningen skulle ta bort publicerade lektioner i läget Direkt, och skolan har inte svarat på frågan om det, så ingenting skrevs. Svara på frågan eller byt till utkast och kör igen.',
      code: 'DIRECT_REACH_UNANSWERED',
      params: { validFrom: '2026-08-17', validTo: '2027-06-11' },
      subjectIds: [],
    });
    expect(stored.message).not.toContain('så görs ändringen');
  });

  it('keeps the code, the params and the sentence of a refusal that has them', () => {
    const refusal = new ConflictException({ message: 'Grundschemat har ändrats.', code: 'GENERATE_STALE', params: { changed: 'requirements', figure: 3, ignored: { nested: true } } });
    expect(runFailureOf(refusal)).toEqual({ message: 'Grundschemat har ändrats.', code: 'GENERATE_STALE', params: { changed: 'requirements', figure: 3 }, subjectIds: [] });
  });

  it('names the engine for a 502, 503 and 504 that has a sentence and no code, whatever the sentence says', () => {
    for (const status of [502, 503, 504]) {
      const failure = runFailureOf(new HttpException('The AI engine returned an error.', status));
      expect(failure).toMatchObject({ message: 'The AI engine returned an error.', code: ENGINE_UNAVAILABLE_CODE });
    }
    expect(runFailureOf(new ServiceUnavailableException('AI engine unavailable.')).code).toBe(ENGINE_UNAVAILABLE_CODE);
  });

  it('names a refusal with no code by its status: a 4xx is the gateway\'s refusal, a 5xx its own error', () => {
    expect(runFailureOf(new BadRequestException(['a', 'b'])).code).toBe(GENERATE_REFUSED);
    expect(runFailureOf(new ForbiddenException('No tenant.')).code).toBe(GENERATE_REFUSED);
    expect(runFailureOf(new InternalServerErrorException('oops')).code).toBe(GENERATE_SERVICE_ERROR);
    expect(runFailureOf(new HttpException({ message: 'x' }, 409)).code).toBe(GENERATE_REFUSED);
    expect(runFailureOf(new HttpException(null as never, 503)).code).toBe(ENGINE_UNAVAILABLE_CODE);
  });

  it('gives a code to a body with an empty or a non-string code', () => {
    expect(runFailureOf(new HttpException({ message: 'x', code: '' }, 400)).code).toBe(GENERATE_REFUSED);
    expect(runFailureOf(new HttpException({ message: 'x', code: 7 }, 400)).code).toBe(GENERATE_REFUSED);
  });

  it('says what the exception filter would have said of the database, with its own code for each way a transaction ends', () => {
    expect(runFailureOf(known('P2028', undefined, 'Transaction API error: Unable to start a transaction in the given time.')).code).toBe(DATABASE_BUSY);
    expect(runFailureOf(new Error('timeout exceeded when trying to connect')).code).toBe(DATABASE_BUSY);
    expect(runFailureOf(known('P2034')).code).toBe(GENERATE_WRITE_CONFLICT);
    expect(runFailureOf(known('P2010', { driverAdapterError: { cause: { originalCode: '40P01' } } })).code).toBe(GENERATE_WRITE_CONFLICT);
    expect(runFailureOf(known('P2010', { driverAdapterError: { cause: { originalCode: '55P03' } } })).code).toBe(GENERATE_LOCK_TIMEOUT);
    // D1: the week the engine laid stood against a lesson saved while it solved. The database refused the double booking at COMMIT (ML409, the adapter's own error), and the run lost a race.
    const refused = new Error('driver adapter error');
    refused.name = 'DriverAdapterError';
    (refused as Error & { cause?: unknown }).cause = { originalCode: 'ML409', originalMessage: 'ML409 TEACHER: lesson a stands against lesson b', detail: 'kind=TEACHER lessonId=a otherLessonId=b' };
    expect(runFailureOf(refused)).toMatchObject({ code: GENERATE_WRITE_CONFLICT, params: null });
    expect(runFailureOf(known('P2010', { driverAdapterError: { cause: { originalCode: 'ML409', originalMessage: 'ML409 ROOM: x', detail: 'kind=ROOM' } } })).code).toBe(GENERATE_WRITE_CONFLICT);
    expect(runFailureOf(known('P2028', undefined, 'Transaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 15000 ms')).code).toBe(TRANSACTION_TIMED_OUT);
    expect(runFailureOf(known('P1017')).code).toBe(DATABASE_CONNECTION_LOST);
    expect(runFailureOf(known('P2002')).code).toBe(GENERATE_DATABASE_ERROR);
    expect(runFailureOf(new Prisma.PrismaClientValidationError('bad', { clientVersion: 'test' })).code).toBe(GENERATE_DATABASE_ERROR);
  });

  it('gives everything else the last resort\'s code, with the exception\'s own sentence when it has one', () => {
    expect(runFailureOf(new TypeError('x is not a function'))).toMatchObject({ code: GENERATE_FAILED_UNEXPECTED, message: 'x is not a function' });
    expect(runFailureOf(new Error(''))).toMatchObject({ code: GENERATE_FAILED_UNEXPECTED, message: 'The optimization run failed.' });
    expect(runFailureOf('boom')).toMatchObject({ code: GENERATE_FAILED_UNEXPECTED, message: 'The optimization run failed.' });
  });

  it('names whose post a days refusal is about, through the caller\'s reading of it', () => {
    const refusal = new WorkDaysRefusal({ message: 'Days.', code: 'TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK', params: { limit: 2 } }, 422, ['teacher-1']);
    expect(runFailureOf(refusal, (error) => (error instanceof WorkDaysRefusal ? error.subjectIds : []))).toMatchObject({ code: 'TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK', subjectIds: ['teacher-1'] });
  });

  it('never returns without a code, whatever it is given', () => {
    const things: unknown[] = [undefined, null, 0, 'text', {}, [], new Error(), Object.create(null), new HttpException('x', 418), new HttpException({}, 500), known('P9999'), Symbol('s')];
    for (const thing of things) {
      const failure = runFailureOf(thing);
      expect(typeof failure.code).toBe('string');
      expect(failure.code).not.toBe('');
      expect(typeof failure.message).toBe('string');
    }
  });
});

describe('failureAfterTheAnswer: a failure after the engine\'s answer is the end that was not recorded (g736 F2, g736b F1)', () => {
  it.each([
    DATABASE_BUSY,
    DATABASE_CONNECTION_LOST,
    GENERATE_WRITE_CONFLICT,
    GENERATE_LOCK_TIMEOUT,
    GENERATE_DATABASE_ERROR,
    TRANSACTION_TIMED_OUT,
    GENERATE_FAILED_UNEXPECTED,
  ])('%s: stored under the end\'s own code and sentence, with the failure as the cause', (code) => {
    const failure = { message: 'Nothing was written.', code, params: { figure: 3 }, subjectIds: ['a'] };
    expect(failureAfterTheAnswer(failure)).toEqual({ message: RUN_END_NOT_RECORDED_DETAIL, code: GENERATE_END_NOT_RECORDED, params: { cause: code }, subjectIds: [] });
  });

  it('says nothing of an unchanged timetable or of nothing written, as the sentences of a write that never got through do', () => {
    expect(RUN_END_NOT_RECORDED_DETAIL).not.toMatch(/unchanged|nothing was/i);
    expect(RUN_END_NOT_RECORDED_DETAIL).toMatch(/could not record its end/);
  });
});
