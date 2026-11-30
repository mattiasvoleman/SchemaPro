import { Prisma } from '@prisma/client';

/**
 * What a model call said about a refused row, said again for a raw statement.
 *
 * A unique key or a foreign key that refuses a row of a nested `create` came back as P2002 or P2003, which the HTTP filter answers 409 ("a resource with the same unique
 * identifier already exists") and 400 ("the request references a resource that does not exist"). The same refusal of `$executeRaw` is P2010 (adapter-raw-refusals-are-p2010)
 * with the SQLSTATE under `meta.driverAdapterError.cause.originalCode`, which the filter answers 500 "an unexpected database error". The utläggning's set statements
 * (materialise-writes.ts) are raw, so a lesson whose teacher is also its co-teacher (23505), two rasts of one class that start together (23505), or a template that names a
 * subject, a room or a teacher that is gone (23503) answered 409 or 400 before and 500 after. Every other refusal (RLS 42501, a deadlock 40P01, a CHECK) is read from the same
 * `meta` by its own reader and is left as it is.
 */
export function asModelError(error: unknown): unknown {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2010') return error;
  const cause = (error.meta as { driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined)?.driverAdapterError?.cause;
  const code = cause?.originalCode === '23505' ? 'P2002' : cause?.originalCode === '23503' ? 'P2003' : null;
  if (code === null) return error;
  return new Prisma.PrismaClientKnownRequestError(error.message, { code, clientVersion: error.clientVersion, ...(error.meta ? { meta: error.meta } : {}) });
}
