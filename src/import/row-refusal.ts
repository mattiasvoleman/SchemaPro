import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/** What a row that could not be written is told when nothing better is known. */
export const ROW_NOT_SAVED = 'Raden kunde inte importeras.';

/**
 * WHAT A SCHOOL IS TOLD ABOUT A ROW THE WRITE REFUSED (g433-L-1, g601-L-1). The report of an import is shown to the school and the same
 * sentence was logged, and for every error that was not one of our own it was the error's own message. A Prisma error's message prints the lines of
 * source code around the call (a path of a file in the image, with its line number) and the values the call was given, which are a person's name and
 * address; a refusal by a trigger or a CHECK comes through the driver in the same words. That is a second way out for what the exception filter
 * keeps back from every other answer ("no internal details"), and a person's data in a log.
 *
 * A refusal that is ONE OF OURS is an HttpException (a BadRequest, a Conflict, a Forbidden) whose sentence was written for the school in Swedish,
 * and it is what the row is told. Anything else, a Prisma error or an Error from below, is the plain sentence of `fallback`. What the log keeps of it is
 * `errorLabel`: the class and, for the database's, its code, and never the message.
 */
export function rowRefusalText(error: unknown, fallback: string = ROW_NOT_SAVED): string {
  if (!(error instanceof HttpException)) return fallback;
  const response = error.getResponse();
  const said = typeof response === 'string' ? response : (response as { message?: unknown } | null)?.message;
  if (typeof said === 'string' && said.trim() !== '') return said;
  if (Array.isArray(said)) {
    const sentences = said.filter((part): part is string => typeof part === 'string' && part.trim() !== '');
    if (sentences.length > 0) return sentences.join(' ');
  }
  return fallback;
}

/** The class of an error, and the code of a database's, for a log line: no message, since a message may hold a person's values. */
export function errorLabel(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return `${error.name} ${error.code}`;
  return error instanceof Error ? error.name : 'unknown';
}
