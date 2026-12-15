import { ArgumentMetadata, BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { ImportFileRowsDto } from '../import/dto/import.dto';
import { TEXT_HAS_NUL_CHARACTER } from './problems';

/*
 * P4, g433 L-3: NO TEXT THE DATABASE CANNOT HOLD IS LET THROUGH ON ANY ROUTE.
 *
 * PostgreSQL's text and jsonb cannot hold U+0000 (22021 for text, 22P05 for jsonb's `\u0000`). 159 of the 163 free-text fields of the DTOs had no sentence of
 * their own for it, so a NUL in a name, a note or a search reached the statement as the driver's own sentence and a 500 (the transaction rolls back, so no row
 * is written, but the person is told the server failed, and a retry fails the same way). Four places answered before this one (the teachers' signature and note,
 * a scope assessment's note, a version's name, the people import's door); nothing did for the rest.
 *
 * This is the global pipe that runs after the ValidationPipe (APP_PIPE, in that order) and reads every argument a route takes from the request, the body, the
 * query and the path, strings and the keys of objects, to any depth, and answers 400 TEXT_HAS_NUL_CHARACTER before the handler runs. After the ValidationPipe, which has
 * judged the shape and has a sentence of its own for the fields that have one (they answer first, as they did); after the guards, so a caller who is not signed in
 * is still told so (401) and not that a character is wrong.
 *
 * THE IMPORT'S DOOR ANSWERS FOR ITS LISTS. The import controller's ImportBodyDoor (and the SS12000 roster route's) says which rows of a file have a NUL, by the file's own line
 * numbers (IMPORT_NUL_CHARACTER), and that is more use to a school than "a text has one". It is a pipe of the controller, so it runs after this one, and a NUL in a row
 * would be refused here first if the lists were not left to it: the `rows` of a body that is an ImportFileRowsDto (every DTO of the import is one) and the `persons` of the roster's
 * untyped body. Everything else in the request is judged here, the rest of the body, the query and the path.
 *
 * Not looked at: an argument a route takes in another way than @Body, @Query and @Param (a handler that reads `request.body` itself), and a socket's messages (a realtime
 * event writes nothing the database holds as text).
 */
@Injectable()
export class NulFreeTextPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'body' && metadata.type !== 'query' && metadata.type !== 'param') return value;
    if (hasNul(value, listsLeftToTheDoor(value, metadata))) {
      throw new BadRequestException({
        message: 'A text in the request has a NUL character (U+0000), which the database cannot store. Remove it and send the request again.',
        code: TEXT_HAS_NUL_CHARACTER,
      });
    }
    return value;
  }
}

const NO_LISTS: ReadonlySet<string> = new Set();
const ROWS: ReadonlySet<string> = new Set(['rows']);
const PERSONS: ReadonlySet<string> = new Set(['persons']);

/** The keys of the top object that ImportBodyDoor judges for this argument (import-body-door.pipe.ts): its `rows`, or the roster's `persons`. */
function listsLeftToTheDoor(value: unknown, metadata: ArgumentMetadata): ReadonlySet<string> {
  if (metadata.type !== 'body') return NO_LISTS;
  if (value instanceof ImportFileRowsDto) return ROWS;
  // The roster route's body is typed in the controller by a literal, which Nest reads as Object, and no DTO of it is made; its list is `persons`.
  const untyped = metadata.metatype === undefined || metadata.metatype === Object;
  return untyped && typeof value === 'object' && value !== null && Array.isArray((value as { persons?: unknown }).persons) ? PERSONS : NO_LISTS;
}

/**
 * Whether any string, or any key, in the value holds U+0000, to any depth. An explicit stack and not recursion: a body of up to a megabyte can be nested
 * far deeper than the call stack is, and a refusal that overflows it would be a 500 of its own. `skipAtTop` are keys of the value itself that are not
 * looked into (the lists the import's door judges).
 */
export function hasNul(value: unknown, skipAtTop: ReadonlySet<string>): boolean {
  if (typeof value === 'string') return value.includes('\u0000');
  const stack: object[] = [];
  const push = (node: unknown): boolean => {
    if (typeof node === 'string') return node.includes('\u0000');
    if (typeof node === 'object' && node !== null) stack.push(node);
    return false;
  };
  push(value);
  while (stack.length > 0) {
    const node = stack.pop() as object;
    if (Array.isArray(node)) {
      for (const child of node) if (push(child)) return true;
      continue;
    }
    for (const [key, child] of Object.entries(node)) {
      if (node === value && skipAtTop.has(key)) continue;
      if (key.includes('\u0000') || push(child)) return true;
    }
  }
  return false;
}
