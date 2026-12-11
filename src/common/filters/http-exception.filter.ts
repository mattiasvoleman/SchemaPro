import { createHash, randomUUID } from 'node:crypto';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import {
  DATABASE_BUSY,
  DATABASE_BUSY_DETAIL,
  DATABASE_BUSY_RETRY_AFTER_SECONDS,
  READ_TIMED_OUT,
  READ_TIMED_OUT_DETAIL,
  TRANSACTION_TIMED_OUT,
  TRANSACTION_TIMED_OUT_DETAIL,
  isPoolBusy,
} from '../../database/pool-wait';
import { outOfTime } from '../bulk';
import type { ProblemDetails } from '../interfaces/problem-details.interface';
import { areaRefusal, isWriteConflict, rawKeyRefusal, WRITE_CONFLICT, writeConflict, writeConflictState } from '../utils/prisma-errors';
import { viewerTokenOf } from '../../publication/public-token';
import { lessonExclusionConflict, lessonExclusionOf } from '../../calendar/lesson-exclusion';
import { ProbeUnavailableException } from '../probe-unavailable';

interface NormalizedError {
  status: number;
  title: string;
  detail: string;
  errors?: Record<string, string[]>;
  code?: string;
  params?: Record<string, string | number>;
  /** When to ask again, in whole seconds: sent as `Retry-After`. Only for a refusal that a moment can mend. */
  retryAfterSeconds?: number;
}

/**
 * The codes of what body-parser refuses before any route is reached (fromBodyParserError): a body past the limit (413), a body that is
 * not JSON (400) and a body in a content encoding it will not decompress (415). They carry no params. A page has a sentence for each
 * in its own language; the English `detail` is for whoever reads the JSON (the review of #415, LÅG-1).
 */
export const REQUEST_BODY_TOO_LARGE = 'REQUEST_BODY_TOO_LARGE';
export const REQUEST_BODY_NOT_JSON = 'REQUEST_BODY_NOT_JSON';
export const REQUEST_ENCODING_UNSUPPORTED = 'REQUEST_ENCODING_UNSUPPORTED';
/** The English detail of a body that is not JSON, for the filter's branch and for the error middleware that gives the 400 its code (http-defaults.ts). */
export const REQUEST_BODY_NOT_JSON_DETAIL = 'The request body is not valid JSON.';

/** What a problem `code` may look like: a name, not a sentence. */
const SAFE_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

/** What a key of a problem's `params` may look like: an argument name. */
const SAFE_PARAM_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/**
 * A thrower's `params`, when they are what a catalogue sentence substitutes:
 * a flat object of at most twenty short names, each a finite number or a
 * string of at most 200 characters. Anything else — a nested object, an
 * array, a long text — drops the whole member rather than part of it, so a
 * thrower cannot route a row, a stack or free text out through it by accident.
 */
function safeParams(value: unknown): Record<string, string | number> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 20) return undefined;
  for (const [key, item] of entries) {
    if (!SAFE_PARAM_KEY.test(key)) return undefined;
    if (typeof item === 'number' ? !Number.isFinite(item) : typeof item !== 'string' || item.length > 200) {
      return undefined;
    }
  }
  return Object.fromEntries(entries) as Record<string, string | number>;
}

/**
 * Catches every unhandled error and renders an RFC-7807 `application/problem+json`
 * response. Internal details (stack traces, SQL, Prisma metadata, PII) are
 * logged server-side under a correlation id but NEVER returned to the client.
 */
/**
 * A Schemavisaren share token is a bearer credential: whoever holds the URL
 * reads the timetable until the link is revoked, which is why the database
 * keeps only its sha256. A 429 or a 500 on that route must not write it to
 * the log drain or echo it in `instance`. The path segment is replaced by the
 * first 6 hex digits of its sha256 — enough to match a line to a link's
 * stored hash, never enough to open it. A calendar feed's address
 * (Kalenderprenumeration, 20261112091000) is one too, ".ics" or not: the
 * token alone is hashed, as the feed's row keeps it. In any case of the
 * path's letters, as Express routes it.
 */
export function redactShareToken(url: string): string {
  return withoutSs12000Query(
    url.replace(
      /(\/(?:public\/v1\/(?:timetables|calendar-feeds)|api\/v1\/schemavisaren)\/)([^/?#]+)/i,
      (_match, prefix: string, segment: string) => {
        const ics = segment.endsWith('.ics');
        const spelled = ics ? segment.slice(0, -'.ics'.length) : segment;
        // A code is hashed as the database keeps it (upper case, no hyphens), however it was typed.
        const token = viewerTokenOf(spelled) ?? spelled;
        return `${prefix}sha256:${createHash('sha256').update(token).digest('hex').slice(0, 6)}…${ics ? '.ics' : ''}`;
      },
    ),
  );
}

/**
 * Under /ss12000/v2.0 a query can carry a personnummer, a name or an email
 * (civicNo=, nameContains=, eduPersonPrincipalName=; A1.4). The v2
 * controller's own filter logs path and status only, but a request no v2
 * route matches (an S1 endpoint SchemaPro does not serve, a wrong method)
 * lands here: the query is dropped from the log line and from `instance`.
 */
export function withoutSs12000Query(url: string): string {
  return /^[^?#]*\/ss12000\/v2\.0(?:[/?#]|$)/.test(url) ? url.replace(/[?#].*$/, '') : url;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    const traceId = randomUUID();
    const normalized = this.normalize(exception, request.method);

    const problem: ProblemDetails = {
      type: 'about:blank',
      title: normalized.title,
      status: normalized.status,
      detail: normalized.detail,
      instance: redactShareToken(request.originalUrl ?? request.url),
      traceId,
      ...(normalized.errors ? { errors: normalized.errors } : {}),
      ...(normalized.code ? { code: normalized.code } : {}),
      ...(normalized.code && normalized.params ? { params: normalized.params } : {}),
    };

    this.logError(exception, normalized, traceId, request);

    if (normalized.retryAfterSeconds !== undefined) {
      response.setHeader('Retry-After', String(normalized.retryAfterSeconds));
    }
    response
      .status(normalized.status)
      .setHeader('Content-Type', 'application/problem+json')
      .json(problem);
  }

  private normalize(exception: unknown, method?: string): NormalizedError {
    if (exception instanceof HttpException) {
      return this.fromHttpException(exception);
    }

    // An administrator's write outside their profile, refused by the
    // database (Roller i skolan): a 403 that says what, from any service.
    const area = areaRefusal(exception);
    if (area) {
      return {
        status: HttpStatus.FORBIDDEN,
        title: 'Forbidden',
        detail: area.message,
        code: area.code,
      };
    }

    // No connection came free in time: a busy server, answered as one. Before
    // the Prisma branch below, which would call it an unexpected database error.
    if (isPoolBusy(exception)) {
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        title: 'Service Unavailable',
        detail: DATABASE_BUSY_DETAIL,
        code: DATABASE_BUSY,
        retryAfterSeconds: DATABASE_BUSY_RETRY_AFTER_SECONDS,
      };
    }

    // A write the database aborted for another one that ran at once (a deadlock, 40P01, or a serialization failure, 40001): nothing was saved, and the answer is the 409
    // WRITE_CONFLICT "försök igen" that rethrowPrismaError gives. Here too for the services that do not call it, the calendar and the publication: their raw statements come as a
    // P2010 and their model calls as a P2034, and both answered 500. A transaction that has analysed the lesson tables (plan-hygiene.ts) holds that lock to its commit, so two
    // of one school can wait for each other.
    if (isWriteConflict(exception)) {
      return this.fromHttpException(writeConflict());
    }

    // The database refused a double booking of the grundschema (ML409, the trigger of 20270331090000), and no interceptor had named the other lesson (a route with
    // no signed-in reader, or a read of it that failed): still the 409 MASTER_LESSON_REFUSED with its reason, never a 500 "okänt fel".
    const doubleBooked = lessonExclusionOf(exception);
    if (doubleBooked !== null) {
      return this.fromHttpException(lessonExclusionConflict(doubleBooked));
    }

    // A transaction that started and ran out of its time (outOfTime, the one reading of it that bulkTransaction uses too): the 500 it is, said
    // as what it is. A route or a job that catches the same error itself, with a gate of its own, never gets here.
    if (outOfTime(exception) === 'ran out') {
      // A request that only reads saved nothing to look for: it is told to try again or ask for less (same status, same retries).
      if (method === 'GET' || method === 'HEAD') {
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          title: 'Internal Server Error',
          detail: READ_TIMED_OUT_DETAIL,
          code: READ_TIMED_OUT,
        };
      }
      return {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        title: 'Internal Server Error',
        detail: TRANSACTION_TIMED_OUT_DETAIL,
        code: TRANSACTION_TIMED_OUT,
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.fromPrismaError(exception);
    }

    if (exception instanceof Prisma.PrismaClientValidationError) {
      return {
        status: HttpStatus.BAD_REQUEST,
        title: 'Bad Request',
        detail: 'The request could not be processed.',
      };
    }

    const bodyParser = this.fromBodyParserError(exception);
    if (bodyParser) {
      return bodyParser;
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      title: 'Internal Server Error',
      detail: 'An unexpected error occurred. Please try again later.',
    };
  }

  /**
   * body-parser rejects a malformed or oversized body with a plain `Error`
   * carrying a `type` discriminator — not an `HttpException`. Without this it
   * fell through to the catch-all above, so a CSV import one row too large
   * came back as "an unexpected error occurred" with a 500, sending the caller
   * looking for a server fault that did not exist.
   *
   * Matched on `type` rather than on the `status` property these errors also
   * carry: an arbitrary thrown object must never be able to pick its own
   * response status.
   */
  private fromBodyParserError(exception: unknown): NormalizedError | null {
    if (!(exception instanceof Error)) return null;
    const type = (exception as Error & { type?: unknown }).type;

    switch (type) {
      case 'entity.too.large':
        return {
          status: HttpStatus.PAYLOAD_TOO_LARGE,
          title: this.titleFor(HttpStatus.PAYLOAD_TOO_LARGE),
          detail:
            'The request body is too large. Split the import into smaller ' +
            'files and upload them one at a time.',
          code: REQUEST_BODY_TOO_LARGE,
        };
      case 'entity.parse.failed':
        return {
          status: HttpStatus.BAD_REQUEST,
          title: this.titleFor(HttpStatus.BAD_REQUEST),
          detail: REQUEST_BODY_NOT_JSON_DETAIL,
          code: REQUEST_BODY_NOT_JSON,
        };
      case 'encoding.unsupported':
        return {
          status: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
          title: this.titleFor(HttpStatus.UNSUPPORTED_MEDIA_TYPE),
          detail: 'The request body uses an unsupported content encoding.',
          code: REQUEST_ENCODING_UNSUPPORTED,
        };
      // The other two refusals of the same parsers that a client's own header or form can cause: a charset other than UTF-8
      // (`Content-Type: application/json; charset=iso-8859-1`, which a Windows script or an older integration sends) and a form with
      // more fields than the parser reads. Both were the catch-all's 500 "an unexpected error occurred", logged as a fault of ours.
      case 'charset.unsupported':
        return {
          status: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
          title: this.titleFor(HttpStatus.UNSUPPORTED_MEDIA_TYPE),
          detail: 'The request body uses an unsupported character set. Send it as UTF-8.',
          code: REQUEST_ENCODING_UNSUPPORTED,
        };
      case 'parameters.too.many':
        return {
          status: HttpStatus.PAYLOAD_TOO_LARGE,
          title: this.titleFor(HttpStatus.PAYLOAD_TOO_LARGE),
          detail: 'The request body has too many fields.',
          code: REQUEST_BODY_TOO_LARGE,
        };
      default:
        return null;
    }
  }

  private fromHttpException(exception: HttpException): NormalizedError {
    const status = exception.getStatus();
    const body = exception.getResponse();
    const title = this.titleFor(status);

    if (typeof body === 'string') {
      return { status, title, detail: body };
    }

    const record = body as Record<string, unknown>;
    const rawMessage = record.message;

    // class-validator (via ValidationPipe) returns an array of messages.
    if (Array.isArray(rawMessage)) {
      return {
        status,
        title,
        detail: 'One or more fields failed validation.',
        errors: { body: rawMessage.map((message) => String(message)) },
      };
    }

    // A thrower's `code` survives, and nothing else of its body does. It is
    // what a client can act on without parsing a sentence, and a body such as
    // { message, code: 'ROOM_PROPOSAL_STALE' } used to arrive here and lose
    // exactly that half. Only a short token: anything else is dropped rather
    // than forwarded, so a thrower cannot put free text in it by accident.
    const code =
      typeof record.code === 'string' && SAFE_CODE.test(record.code)
        ? record.code
        : undefined;

    // And the values the code's sentence substitutes — STAFF_TEACHER_NOT_QUALIFIED
    // with the subject and the span — so a client renders the refusal in its
    // own language from the same catalogue the engine's refusals use, instead
    // of parsing `detail`. Only beside a code: params name a sentence's slots,
    // and without the sentence's name they mean nothing.
    const params = code ? safeParams(record.params) : undefined;

    return {
      status,
      title,
      detail:
        typeof rawMessage === 'string' ? rawMessage : this.detailFor(status),
      ...(code ? { code } : {}),
      ...(params ? { params } : {}),
    };
  }

  private fromPrismaError(
    exception: Prisma.PrismaClientKnownRequestError,
  ): NormalizedError {
    // A RAW statement's key refusal (a set statement of propagateTemplateChange, restore-calendar, the publication: P2010 with the SQLSTATE under
    // meta.driverAdapterError.cause) is the refusal its model call's twin is, and is answered as that is: 23505 as P2002, 23503 as P2003. The services of the
    // calendar, the swaps and the publication do not call rethrowPrismaError (only isWriteConflict), so this is the only place their raw refusals are read at all
    // (E9, g576): a bare P2010, and every other SQLSTATE, stay the 500 they were.
    if (exception.code === 'P2010') {
      const raw = rawKeyRefusal(exception);
      if (raw === 'UNIQUE') {
        return {
          status: HttpStatus.CONFLICT,
          title: 'Conflict',
          detail: 'A resource with the same unique identifier already exists.',
        };
      }
      if (raw === 'FOREIGN_KEY') {
        return {
          status: HttpStatus.BAD_REQUEST,
          title: 'Bad Request',
          detail: 'The request references a resource that does not exist.',
        };
      }
    }
    switch (exception.code) {
      case 'P2002':
        return {
          status: HttpStatus.CONFLICT,
          title: 'Conflict',
          detail: 'A resource with the same unique identifier already exists.',
        };
      case 'P2025':
        return {
          status: HttpStatus.NOT_FOUND,
          title: 'Not Found',
          detail: 'The requested resource does not exist.',
        };
      case 'P2003':
        return {
          status: HttpStatus.BAD_REQUEST,
          title: 'Bad Request',
          detail: 'The request references a resource that does not exist.',
        };
      default:
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          title: 'Internal Server Error',
          detail: 'An unexpected database error occurred.',
        };
    }
  }

  private logError(
    exception: unknown,
    normalized: NormalizedError,
    traceId: string,
    request: Request,
  ): void {
    // Log method + path + status only. Never log the request body (may contain PII).
    // A deadlock or a serialization failure is a 409 and a warning now (it was a 500 and an error with the stack), and a line that says only "409" is what every conflict says: this one
    // names its kind and the SQLSTATE the database gave (nothing of the statement), so that a deadlock, the kind the transactions that analyse the lesson tables can meet, is found and
    // counted in the log.
    const state = normalized.code === WRITE_CONFLICT ? writeConflictState(exception) : undefined;
    const kind = normalized.code === WRITE_CONFLICT ? ` ${WRITE_CONFLICT}${state ? ` ${state}` : ''}` : '';
    const context = `${request.method} ${redactShareToken(request.url)} -> ${normalized.status}${kind} [trace=${traceId}]`;

    // A health probe's 503 is a warning that says why, in one line: a deploy that cannot become ready is probed until its timeout.
    if (exception instanceof ProbeUnavailableException) {
      this.logger.warn(`${context} ${exception.reason}`);
      return;
    }
    // A busy pool is a warning, and its stack says nothing: it is the await that
    // gave up, not the code. While it lasts every request that meets it logs.
    if (normalized.status >= HttpStatus.INTERNAL_SERVER_ERROR && normalized.code !== DATABASE_BUSY) {
      const stack = exception instanceof Error ? exception.stack : undefined;
      this.logger.error(context, stack);
    } else {
      this.logger.warn(context);
    }
  }

  private titleFor(status: number): string {
    return this.detailFor(status);
  }

  private detailFor(status: number): string {
    const known: Record<number, string> = {
      [HttpStatus.BAD_REQUEST]: 'Bad Request',
      [HttpStatus.UNAUTHORIZED]: 'Unauthorized',
      [HttpStatus.FORBIDDEN]: 'Forbidden',
      [HttpStatus.NOT_FOUND]: 'Not Found',
      [HttpStatus.CONFLICT]: 'Conflict',
      [HttpStatus.PAYLOAD_TOO_LARGE]: 'Payload Too Large',
      [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'Unsupported Media Type',
      [HttpStatus.TOO_MANY_REQUESTS]: 'Too Many Requests',
      [HttpStatus.SERVICE_UNAVAILABLE]: 'Service Unavailable',
      [HttpStatus.INTERNAL_SERVER_ERROR]: 'Internal Server Error',
    };
    return known[status] ?? 'Error';
  }
}
