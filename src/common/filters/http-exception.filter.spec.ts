import {
  ConflictException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  type ArgumentsHost,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ProblemDetails } from '../interfaces/problem-details.interface';
import { REFUSED_STATEMENT_MESSAGE } from '../../database/ended-transaction-guard';
import { DATABASE_BUSY_RETRY_AFTER_SECONDS, READ_TIMED_OUT, READ_TIMED_OUT_DETAIL, TRANSACTION_TIMED_OUT, TRANSACTION_TIMED_OUT_DETAIL } from '../../database/pool-wait';
import { HttpExceptionFilter, redactShareToken } from './http-exception.filter';
import { ProbeUnavailableException } from '../probe-unavailable';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const prismaError = (code: string): Prisma.PrismaClientKnownRequestError =>
  new Prisma.PrismaClientKnownRequestError(`Simulated ${code}`, {
    code,
    clientVersion: Prisma.prismaVersion.client,
  });

describe('HttpExceptionFilter', () => {
  let filter: HttpExceptionFilter;
  let logger: { warn: jest.Mock; error: jest.Mock };
  let response: {
    status: jest.Mock;
    setHeader: jest.Mock;
    json: jest.Mock;
  };
  let request: { method: string; url: string; originalUrl?: string };
  let host: ArgumentsHost;

  beforeEach(() => {
    filter = new HttpExceptionFilter();
    logger = { warn: jest.fn(), error: jest.fn() };
    Object.assign(filter, { logger });

    request = {
      method: 'POST',
      url: '/api/v1/rooms',
      originalUrl: '/api/v1/rooms?include=bookings',
    };
    response = {
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;
  });

  const body = (): ProblemDetails =>
    response.json.mock.calls[0][0] as ProblemDetails;

  it('renders an HttpException as problem+json with its message as detail', () => {
    filter.catch(new NotFoundException('Booking not found.'), host);

    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'application/problem+json',
    );
    expect(body()).toEqual({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      detail: 'Booking not found.',
      instance: '/api/v1/rooms?include=bookings',
      traceId: expect.stringMatching(UUID_V4),
    });
  });

  // g690 F5: a deploy that cannot become ready is probed until its timeout, and each 503 was an error with a stack that did not say why.
  it('writes a health probe\'s 503 as one warning that says why, with no stack, and answers no more than the message', () => {
    filter.catch(new ProbeUnavailableException('Database is unreachable.', 'the database did not answer: no answer within 3000 ms'), host);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(body()).toMatchObject({ status: 503, detail: 'Database is unreachable.' });
    expect(JSON.stringify(body())).not.toContain('did not answer');
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls).toEqual([[expect.stringMatching(/-> 503 \[trace=[^\]]+\] the database did not answer: no answer within 3000 ms$/)]]);
  });

  it('carries a thrower’s code, so a client can act on the problem without parsing it', () => {
    // A stale room proposal means "compute again"; the page tells that apart
    // from a clash by this field alone.
    filter.catch(
      new ConflictException({ message: 'Grundschemat har ändrats.', code: 'ROOM_PROPOSAL_STALE' }),
      host,
    );

    expect(body()).toMatchObject({
      status: 409,
      detail: 'Grundschemat har ändrats.',
      code: 'ROOM_PROPOSAL_STALE',
    });
  });

  it('drops a code that is not a token, and every other key of the body', () => {
    filter.catch(
      new ConflictException({ message: 'Nope.', code: 'two words', internal: 'x' }),
      host,
    );

    expect(body()).not.toHaveProperty('code');
    expect(body()).not.toHaveProperty('internal');
  });

  it('drops a code that is not a string, even one that would spell a token', () => {
    filter.catch(new ConflictException({ message: 'Nope.', code: 409 }), host);

    expect(body()).not.toHaveProperty('code');
  });

  it('carries the params of a coded refusal, so the client renders the sentence itself', () => {
    filter.catch(
      new ConflictException({
        message: 'Läraren saknar behörighet i Matematik för åk 7–9.',
        code: 'STAFF_TEACHER_NOT_QUALIFIED',
        params: { role: 'TEACHER', subject: 'Matematik', grades: '7–9' },
      }),
      host,
    );

    expect(body()).toMatchObject({
      status: 409,
      code: 'STAFF_TEACHER_NOT_QUALIFIED',
      params: { role: 'TEACHER', subject: 'Matematik', grades: '7–9' },
    });
  });

  it.each([
    [
      'the engine’s ceiling, with the step its solve was in',
      'ENGINE_TIMED_OUT',
      { ceilingSeconds: 230, stage: 'SEARCH_CLONE', stageSeconds: 160, elapsedSeconds: 230 },
    ],
    ['the API’s own wait that ran out', 'ENGINE_WAIT_EXPIRED', { waitSeconds: 240, engineCeilingSeconds: 230 }],
    ['the road to the engine closing the call', 'ENGINE_PATH_CLOSED', { elapsedSeconds: 303, pathLimitSeconds: 300, engineCeilingSeconds: 590 }],
  ])('carries the figures of %s to the client whole (omgång 13, M2: only flat params reach it)', (_label, code, params) => {
    filter.catch(new ServiceUnavailableException({ message: 'The engine did not answer.', code, params }), host);

    expect(body()).toMatchObject({ status: 503, code, params });
  });

  it.each([
    ['a nested object', { role: { name: 'Anna' } }],
    ['an array', ['Matematik']],
    ['a long text', { subject: 'x'.repeat(201) }],
    ['a key that is not a name', { 'two words': 'x' }],
    ['a number that is not finite', { minutes: Number.NaN }],
    ['more than twenty values', Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`p${i}`, i]))],
  ])('drops the whole params member when it holds %s', (_label, params) => {
    filter.catch(
      new ConflictException({ message: 'Nej.', code: 'STAFF_TEACHER_OVER_TARGET', params }),
      host,
    );

    expect(body()).toMatchObject({ code: 'STAFF_TEACHER_OVER_TARGET' });
    expect(body()).not.toHaveProperty('params');
  });

  it('drops params that come without a code: they name no sentence', () => {
    filter.catch(new ConflictException({ message: 'Nej.', params: { minutes: 3 } }), host);

    expect(body()).not.toHaveProperty('params');
  });

  it('uses a string exception body directly and falls back to "Error" for unknown statuses', () => {
    filter.catch(new HttpException('I am a teapot', 418), host);

    expect(response.status).toHaveBeenCalledWith(418);
    expect(body()).toMatchObject({
      title: 'Error',
      status: 418,
      detail: 'I am a teapot',
    });
  });

  it('collects class-validator message arrays into errors.body, stringified', () => {
    filter.catch(
      new HttpException({ message: ['name must be shorter', 42] }, 400),
      host,
    );

    expect(body()).toMatchObject({
      status: 400,
      detail: 'One or more fields failed validation.',
      errors: { body: ['name must be shorter', '42'] },
    });
  });

  it('falls back to the canonical status text when the body has no usable message', () => {
    filter.catch(new HttpException({}, HttpStatus.FORBIDDEN), host);

    expect(body()).toMatchObject({
      title: 'Forbidden',
      status: 403,
      detail: 'Forbidden',
    });
    // 403 came from an object body; the plain exception message path too:
    expect(body().errors).toBeUndefined();
  });

  it('maps 429 to its known title', () => {
    filter.catch(
      new HttpException('Rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS),
      host,
    );

    expect(body()).toMatchObject({ title: 'Too Many Requests', status: 429 });
  });

  it.each([
    [400, 'Bad Request'],
    [401, 'Unauthorized'],
    [409, 'Conflict'],
    [413, 'Payload Too Large'],
    [415, 'Unsupported Media Type'],
    [503, 'Service Unavailable'],
    [500, 'Internal Server Error'],
  ])('titles a %i as "%s" and keeps the thrower’s detail', (status, title) => {
    filter.catch(new HttpException('Detail from the thrower.', status), host);

    expect(body()).toMatchObject({ status, title, detail: 'Detail from the thrower.' });
  });

  it.each([
    ['P2002', 409, 'Conflict', 'A resource with the same unique identifier already exists.'],
    ['P2025', 404, 'Not Found', 'The requested resource does not exist.'],
    ['P2003', 400, 'Bad Request', 'The request references a resource that does not exist.'],
  ])('maps Prisma %s to %i without leaking metadata', (code, status, title, detail) => {
    filter.catch(prismaError(code), host);

    expect(response.status).toHaveBeenCalledWith(status);
    expect(body()).toMatchObject({ status, title, detail });
    // The Prisma message ("Simulated ...") must never reach the client.
    expect(JSON.stringify(body())).not.toContain('Simulated');
  });

  describe('a raw statement’s key refusal (P2010, the SQLSTATE under meta.driverAdapterError.cause) is answered as its model call’s twin is (E9, g576)', () => {
    const raw = (originalCode?: string): Prisma.PrismaClientKnownRequestError =>
      new Prisma.PrismaClientKnownRequestError('Raw query failed. Simulated', {
        code: 'P2010',
        clientVersion: Prisma.prismaVersion.client,
        ...(originalCode === undefined ? {} : { meta: { driverAdapterError: { name: 'DriverAdapterError', cause: { originalCode, originalMessage: 'refused', kind: 'x' } } } }),
      });

    it.each([
      ['23505', 409, 'Conflict', 'A resource with the same unique identifier already exists.'],
      ['23503', 400, 'Bad Request', 'The request references a resource that does not exist.'],
    ])('SQLSTATE %s is a %i, as P2002 and P2003 are, and leaks nothing of the refusal', (originalCode, status, title, detail) => {
      filter.catch(raw(originalCode), host);

      expect(response.status).toHaveBeenCalledWith(status);
      expect(body()).toMatchObject({ status, title, detail });
      expect(JSON.stringify(body())).not.toMatch(/Simulated|refused|23505|23503/);
    });

    it.each(['23502', '23514', '42P01'])('SQLSTATE %s, and a P2010 with no cause at all, stay a generic 500', (originalCode) => {
      for (const error of [raw(originalCode), raw()]) {
        response.status.mockClear();
        filter.catch(error, host);
        expect(response.status).toHaveBeenCalledWith(500);
      }
    });
  });

  describe('a write the database aborted for another one that ran at once is the 409 WRITE_CONFLICT that says to try again, whatever shape it comes in', () => {
    const cause = (originalCode: string) => ({ originalCode, originalMessage: 'Simulated', kind: 'TransactionWriteConflict' });
    // A raw statement (the publication's and the calendar's, which do not call rethrowPrismaError), a model call, and a COMMIT (the adapter's own error, no code of Prisma's).
    const raw = (originalCode: string) =>
      new Prisma.PrismaClientKnownRequestError('Raw query failed. Simulated', {
        code: 'P2010',
        clientVersion: Prisma.prismaVersion.client,
        meta: { driverAdapterError: { name: 'DriverAdapterError', cause: cause(originalCode) } },
      });
    const atCommit = (originalCode: string) => Object.assign(new Error('Simulated'), { name: 'DriverAdapterError', cause: cause(originalCode) });

    it.each([
      ['a raw statement’s deadlock', () => raw('40P01')],
      ['a raw statement’s serialization failure', () => raw('40001')],
      ['a model call’s (P2034)', () => prismaError('P2034')],
      ['a deadlock at COMMIT', () => atCommit('40P01')],
    ])('%s', (_name, error) => {
      filter.catch(error(), host);

      expect(response.status).toHaveBeenCalledWith(409);
      expect(body()).toMatchObject({ status: 409, title: 'Conflict', code: 'WRITE_CONFLICT' });
      expect(body().detail).toMatch(/Inget sparades\. Försök igen\./);
      expect(JSON.stringify(body())).not.toMatch(/Simulated|40P01|40001/);
    });
  });

  describe('the log line of a write conflict names its kind and the SQLSTATE, and is a warning with no stack (g626)', () => {
    const cause = (originalCode: string) => ({ originalCode, originalMessage: 'Simulated', kind: 'TransactionWriteConflict' });
    const raw = (originalCode: string) =>
      new Prisma.PrismaClientKnownRequestError('Raw query failed. Simulated', {
        code: 'P2010',
        clientVersion: Prisma.prismaVersion.client,
        meta: { driverAdapterError: { name: 'DriverAdapterError', cause: cause(originalCode) } },
      });
    const atCommit = (originalCode: string) => Object.assign(new Error('Simulated'), { name: 'DriverAdapterError', cause: cause(originalCode) });

    it.each([
      ['a raw deadlock', () => raw('40P01'), '40P01'],
      ['a raw serialization failure', () => raw('40001'), '40001'],
      ['a model call (P2034)', () => prismaError('P2034'), 'P2034'],
      ['a deadlock at COMMIT', () => atCommit('40P01'), '40P01'],
    ])('%s', (_name, error, state) => {
      filter.catch(error(), host);

      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn.mock.calls[0][0]).toContain(`-> 409 WRITE_CONFLICT ${state} [trace=`);
      expect(logger.warn.mock.calls[0][0]).not.toMatch(/Simulated/);
    });

    it('a 409 a service has already made says WRITE_CONFLICT and no state, and any other 409 says neither', () => {
      filter.catch(new ConflictException({ message: 'x', code: 'WRITE_CONFLICT' }), host);
      expect(logger.warn.mock.calls[0][0]).toContain('-> 409 WRITE_CONFLICT [trace=');
      logger.warn.mockClear();
      filter.catch(new ConflictException('taken'), host);
      expect(logger.warn.mock.calls[0][0]).toContain('-> 409 [trace=');
    });
  });

  it('maps an unrecognized Prisma error code to a generic 500', () => {
    filter.catch(prismaError('P2010'), host);

    expect(body()).toMatchObject({
      status: 500,
      title: 'Internal Server Error',
      detail: 'An unexpected database error occurred.',
    });
  });

  describe('a pool with no connection to give', () => {
    const neverStarted = (): Prisma.PrismaClientKnownRequestError =>
      new Prisma.PrismaClientKnownRequestError('Transaction API error: Unable to start a transaction in the given time.', {
        code: 'P2028',
        clientVersion: Prisma.prismaVersion.client,
      });

    it.each([
      ['Prisma\'s wait for a transaction that never started (P2028)', neverStarted],
      ['pg\'s own wait for a connection', () => new Error('timeout exceeded when trying to connect')],
    ])('answers %s as a 503 DATABASE_BUSY, not a 500', (_name, error) => {
      filter.catch(error(), host);

      expect(response.status).toHaveBeenCalledWith(503);
      expect(body()).toMatchObject({
        status: 503,
        title: 'Service Unavailable',
        detail: 'The server is busy right now, and nothing was done. Try again in a moment.',
        code: 'DATABASE_BUSY',
      });
      expect(JSON.stringify(body())).not.toContain('Transaction API error');
    });

    it.each([
      ['Prisma\'s wait', neverStarted],
      ['pg\'s own wait', () => new Error('timeout exceeded when trying to connect')],
    ])('after %s, says when to ask again: Retry-After in whole seconds, as the throttlers send it', (_name, error) => {
      // The review of #419, L-1: a 503 with no Retry-After sends a client back at once, into the pool that refused it.
      filter.catch(error(), host);

      expect(response.setHeader).toHaveBeenCalledWith('Retry-After', String(DATABASE_BUSY_RETRY_AFTER_SECONDS));
      expect(DATABASE_BUSY_RETRY_AFTER_SECONDS).toBe(5);
    });

    it('sends no Retry-After with any other problem: a 500 is not a promise that a moment will help', () => {
      filter.catch(prismaError('P2010'), host);
      filter.catch(new NotFoundException('Booking not found.'), host);

      const named = response.setHeader.mock.calls.map(([header]: [string]) => header);
      expect(named).not.toContain('Retry-After');
    });

    it('logs it as a warning without a stack: the await that gave up says nothing, and every request that meets it logs', () => {
      filter.catch(neverStarted(), host);

      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn.mock.calls[0][0]).toContain('-> 503');
    });
  });

  describe('a transaction that started and ran out of its time', () => {
    const expired = () =>
      new Prisma.PrismaClientKnownRequestError(
        'Transaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 15000 ms, however 15012 ms passed since the start of the transaction.',
        { code: 'P2028', clientVersion: Prisma.prismaVersion.client },
      );
    const cancelled = () =>
      new Prisma.PrismaClientKnownRequestError('Raw query failed.', {
        code: 'P2010',
        clientVersion: Prisma.prismaVersion.client,
        meta: { driverAdapterError: { cause: { originalCode: '57014' } } },
      });
    const refused = () => new Error(REFUSED_STATEMENT_MESSAGE);

    it.each([
      ['Prisma\'s expiry of the transaction (P2028)', expired],
      ['the statement the database cancelled at its time (57014)', cancelled],
      ['the guard\'s refusal of the statement a plan sent after the transaction\'s time had ended it', refused],
    ])('answers %s as a 500 TRANSACTION_TIMED_OUT: the status it was, with a code and a sentence', (_name, error) => {
      filter.catch(error(), host);

      expect(response.status).toHaveBeenCalledWith(500);
      expect(body()).toMatchObject({
        status: 500,
        title: 'Internal Server Error',
        detail: TRANSACTION_TIMED_OUT_DETAIL,
        code: TRANSACTION_TIMED_OUT,
      });
      expect(JSON.stringify(body())).not.toContain('Transaction API error');
      expect(JSON.stringify(body())).not.toContain('expired transaction');
    });

    it('leaves a query sent after the transaction was rolled back or committed (a bug of the caller, not the clock) the anonymous 500: it did not run out of time', () => {
      for (const sentence of ['A query cannot be executed on a transaction that was rolled back.', 'A query cannot be executed on a committed transaction.']) {
        filter.catch(
          new Prisma.PrismaClientKnownRequestError(`Transaction API error: Transaction already closed: ${sentence}`, { code: 'P2028', clientVersion: Prisma.prismaVersion.client }),
          host,
        );
        expect(response.status).toHaveBeenLastCalledWith(500);
        expect(body()).not.toHaveProperty('code');
        expect(body().detail).toBe('An unexpected database error occurred.');
      }
    });

    it('does not say that nothing was saved, and does not ask for a second try: a route of several transactions may have saved some, and a second try may run out as well', () => {
      filter.catch(expired(), host);

      expect(body().detail).toMatch(/Check what was saved/);
      expect(body().detail).not.toMatch(/nothing/i);
      const named = response.setHeader.mock.calls.map(([header]: [string]) => header);
      expect(named).not.toContain('Retry-After');
    });

    it.each(['GET', 'HEAD'])('says a %s that ran out of its time as READ_TIMED_OUT: there is nothing it could have saved, so it is not sent to look for what was', (method) => {
      request.method = method;
      filter.catch(expired(), host);

      expect(response.status).toHaveBeenCalledWith(500);
      expect(body()).toMatchObject({ status: 500, detail: READ_TIMED_OUT_DETAIL, code: READ_TIMED_OUT });
      expect(body().detail).not.toMatch(/saved/i);
      expect(response.setHeader.mock.calls.map(([header]: [string]) => header)).not.toContain('Retry-After');
    });

    it.each(['POST', 'PATCH', 'PUT', 'DELETE'])('keeps TRANSACTION_TIMED_OUT for a %s: it may have saved something', (method) => {
      request.method = method;
      filter.catch(cancelled(), host);

      expect(body()).toMatchObject({ status: 500, detail: TRANSACTION_TIMED_OUT_DETAIL, code: TRANSACTION_TIMED_OUT });
    });

    it('is a 500 in the log as it was: an error with the route and the status, and not the warning of a busy pool', () => {
      filter.catch(expired(), host);

      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error.mock.calls[0][0]).toContain('-> 500');
    });

    it('leaves any other raw failure the anonymous 500 it was', () => {
      filter.catch(
        new Prisma.PrismaClientKnownRequestError('Raw query failed.', {
          code: 'P2010',
          clientVersion: Prisma.prismaVersion.client,
          meta: { driverAdapterError: { cause: { originalCode: '23514' } } },
        }),
        host,
      );
      expect(response.status).toHaveBeenLastCalledWith(500);
      expect(body()).not.toHaveProperty('code');
      expect(body().detail).toBe('An unexpected database error occurred.');
    });

    it('leaves a transaction that never started the 503 it is', () => {
      filter.catch(
        new Prisma.PrismaClientKnownRequestError('Transaction API error: Unable to start a transaction in the given time.', { code: 'P2028', clientVersion: Prisma.prismaVersion.client }),
        host,
      );
      expect(response.status).toHaveBeenLastCalledWith(503);
      expect(body()).toMatchObject({ code: 'DATABASE_BUSY' });
    });

    it('is an HttpException\'s own answer where the route said it (bulk\'s 409 BULK_TIMED_OUT is not turned into this one)', () => {
      filter.catch(new ConflictException({ message: 'Det tog för lång tid, så ingenting sparades.', code: 'BULK_TIMED_OUT' }), host);
      expect(response.status).toHaveBeenLastCalledWith(409);
      expect(body()).toMatchObject({ code: 'BULK_TIMED_OUT' });
    });
  });


  it('maps a Prisma validation error to a generic 400', () => {
    filter.catch(
      new Prisma.PrismaClientValidationError('bad query shape', {
        clientVersion: Prisma.prismaVersion.client,
      }),
      host,
    );

    expect(body()).toMatchObject({
      status: 400,
      title: 'Bad Request',
      detail: 'The request could not be processed.',
    });
    expect(JSON.stringify(body())).not.toContain('bad query shape');
  });

  it('hides unexpected errors behind a generic 500 and keeps the detail server-side', () => {
    filter.catch(new Error('secret internal detail'), host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(body()).toMatchObject({
      title: 'Internal Server Error',
      detail: 'An unexpected error occurred. Please try again later.',
    });
    expect(JSON.stringify(body())).not.toContain('secret internal detail');
  });

  describe('a request body that body-parser refused before any handler ran', () => {
    /** What body-parser rejects with: a plain Error with a `type` and a status of its own. */
    const bodyParserError = (type: string, status: number) =>
      Object.assign(new Error('raw body-parser message'), {
        type,
        status,
        statusCode: status,
        expose: true,
      });

    it.each([
      [
        'entity.too.large',
        413,
        'Payload Too Large',
        'The request body is too large. Split the import into smaller files and upload them one at a time.',
        'REQUEST_BODY_TOO_LARGE',
      ],
      ['entity.parse.failed', 400, 'Bad Request', 'The request body is not valid JSON.', 'REQUEST_BODY_NOT_JSON'],
      [
        'encoding.unsupported',
        415,
        'Unsupported Media Type',
        'The request body uses an unsupported content encoding.',
        'REQUEST_ENCODING_UNSUPPORTED',
      ],
      [
        'charset.unsupported',
        415,
        'Unsupported Media Type',
        'The request body uses an unsupported character set. Send it as UTF-8.',
        'REQUEST_ENCODING_UNSUPPORTED',
      ],
      ['parameters.too.many', 413, 'Payload Too Large', 'The request body has too many fields.', 'REQUEST_BODY_TOO_LARGE'],
    ])('answers %s with %i and says what to do about it, with a code the page words in its own language', (type, status, title, detail, code) => {
      // Not a 500: the CSV import one row too large used to come back as "an
      // unexpected error occurred", sending the caller after a server fault.
      // And not a sentence of the gateway's English to a Swedish reader: the code is what the page
      // has a sentence for (the review of #415, LÅG-1), the detail stays for whoever reads the JSON.
      filter.catch(bodyParserError(type, status), host);

      expect(response.status).toHaveBeenCalledWith(status);
      expect(body()).toMatchObject({ status, title, detail, code });
      expect(body()).not.toHaveProperty('params');
      expect(JSON.stringify(body())).not.toContain('raw body-parser message');
    });

    it('does not let a thrown object that is no Error borrow one of those answers', () => {
      filter.catch({ type: 'entity.too.large', status: 413 }, host);

      expect(response.status).toHaveBeenCalledWith(500);
      expect(body()).toMatchObject({ title: 'Internal Server Error' });
    });
  });

  it('logs 5xx with the stack under the same traceId it returned', () => {
    const boom = new Error('boom');
    filter.catch(boom, host);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
    const [context, stack] = logger.error.mock.calls[0] as [string, string];
    expect(context).toContain('POST /api/v1/rooms -> 500');
    expect(context).toContain(`[trace=${body().traceId}]`);
    expect(stack).toBe(boom.stack);
  });

  it('logs a thrown non-Error 5xx without a stack', () => {
    filter.catch('boom-string', host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('-> 500'),
      undefined,
    );
  });

  it('logs 4xx as a warning, never as an error', () => {
    filter.catch(new ForbiddenException(), host);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls[0][0]).toContain('POST /api/v1/rooms -> 403');
  });

  it('falls back to request.url for instance when originalUrl is missing', () => {
    delete request.originalUrl;

    filter.catch(new NotFoundException(), host);

    expect(body().instance).toBe('/api/v1/rooms');
  });
  it("never writes a Schemavisaren share token to the log or echoes it in instance", () => {
    const token = 'klass7AklasS7AklasS7AklasS7AklasS7AklasS7Ak';
    request.method = 'GET';
    request.url = `/public/v1/timetables/${token}?date=2026-02-30`;
    request.originalUrl = request.url;
    filter.catch(new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS), host);
    filter.catch(new Error('boom'), host);
    const logged = [...logger.warn.mock.calls, ...logger.error.mock.calls].map((call) => String(call[0])).join('\n');
    const instances = response.json.mock.calls.map((call) => (call[0] as ProblemDetails).instance).join('\n');
    expect(logged).not.toContain(token);
    expect(instances).not.toContain(token);
    expect(logged).toMatch(/\/public\/v1\/timetables\/sha256:[0-9a-f]{6}…\?date=2026-02-30 -> 429/);
    expect(redactShareToken('/api/v1/calendar/lessons?x=1')).toBe('/api/v1/calendar/lessons?x=1');
  });
  it("never writes a calendar feed's address to the log or echoes it in instance, .ics or not", () => {
    const token = 'kalenderKALENDERkalenderKALENDERkalenderKAL';
    request.method = 'GET';
    request.url = `/public/v1/calendar-feeds/${token}.ics`;
    request.originalUrl = request.url;
    filter.catch(new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS), host);
    filter.catch(new Error('boom'), host);
    const logged = [...logger.warn.mock.calls, ...logger.error.mock.calls].map((call) => String(call[0])).join('\n');
    const instances = response.json.mock.calls.map((call) => (call[0] as ProblemDetails).instance).join('\n');
    expect(logged).not.toContain(token);
    expect(instances).not.toContain(token);
    expect(logged).toMatch(/\/public\/v1\/calendar-feeds\/sha256:[0-9a-f]{6}…\.ics -> 429/);
    // The same marker with or without the name: the token is what is hashed.
    expect(redactShareToken(`/public/v1/calendar-feeds/${token}`)).toBe(redactShareToken(`/public/v1/calendar-feeds/${token}.ics`).slice(0, -4));
    // Express routes the path in any case of its letters, and so it is redacted.
    expect(redactShareToken(`/PUBLIC/V1/Calendar-Feeds/${token}.ics`)).not.toContain(token);
    expect(redactShareToken(`/Public/v1/Timetables/${token}`)).not.toContain(token);
  });
  it('never logs or echoes the query of an /ss12000/v2.0 request no v2 route matched (personnummer, name)', () => {
    request.method = 'GET';
    request.url = '/ss12000/v2.0/placements?child=bbbbbbbb-0000-4000-8000-000000000001&civicNo=201001012384&nameContains=Ella';
    request.originalUrl = request.url;
    filter.catch(new NotFoundException('Cannot GET'), host);
    request.method = 'DELETE';
    request.url = '/ss12000/v2.0/persons?civicNo=201001012384#x';
    request.originalUrl = request.url;
    filter.catch(new HttpException('Method Not Allowed', HttpStatus.METHOD_NOT_ALLOWED), host);
    const logged = [...logger.warn.mock.calls, ...logger.error.mock.calls].map((call) => String(call[0])).join('\n');
    const instances = response.json.mock.calls.map((call) => (call[0] as ProblemDetails).instance).join('\n');
    for (const leaked of ['201001012384', 'Ella', 'child=']) {
      expect(logged).not.toContain(leaked);
      expect(instances).not.toContain(leaked);
    }
    expect(logged).toContain('GET /ss12000/v2.0/placements -> 404');
    expect(instances).toContain('/ss12000/v2.0/persons');
    // Every other route keeps its query in the log, as before.
    expect(redactShareToken('/api/v1/ss12000/persons?limit=5')).toBe('/api/v1/ss12000/persons?limit=5');
    expect(redactShareToken('/ss12000/v2.0x?civicNo=1')).toBe('/ss12000/v2.0x?civicNo=1');
  });
});
