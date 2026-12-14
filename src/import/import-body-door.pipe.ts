import { ArgumentMetadata, BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { hasPersonalNumber } from '../schedule-exchange/file-safety';
import { IMPORT_NUL_CHARACTER, IMPORT_PERSONAL_NUMBER } from '../common/problems';

/** The most row numbers a refusal names; the rest are counted ("och 14 till"). */
export const DOOR_MAX_ROWS = 20;
/** How deep into a row a value is looked for: a row is a flat object, and a list of such, at most. */
const DEPTH = 4;

/**
 * THE DOOR ON THE VALUES OF AN IMPORT (g383-O-1, g433-L-3). The gateway's CSV import took typed rows from the browser and had a door on the
 * KEYS (a field called `personalNumber` is a 400 from the whitelist) and none on the VALUES. The browser holds a row with a personnummer
 * back before it is sent (web/lib/personal-number.ts, applyMapping), and the schedule exchange and the column templates refuse one on their own
 * side (src/schedule-exchange/file-safety.ts), but a client that posts rows of its own reached every text field of the import with whatever it
 * held: a personnummer written in a note, a name, a room, was stored. Rastra stores none, not even as a hash (the decision of 2026-11-05), and
 * a number that is stored can be echoed in a list, an export and a registerutdrag.
 *
 * So the same shape is looked for here, with the same function that decides it for a file (`hasPersonalNumber`: ten or twelve digits with a
 * valid date, a samordningsnummer, a TF number, in the spellings the file door knows), in every text value of every row of every import.
 * One refused row refuses the file, and says which rows, by the numbers of the file's own lines (`rowNumbers` as the report counts them) and
 * never by the value: the sentence has no digit of the number in it.
 *
 * The same walk looks for U+0000. PostgreSQL's text cannot hold it (22021), and 159 of the 163 text fields of the DTOs have no sentence of their
 * own for it: the cell reached the table as the driver's own sentence and a 500. The fields that have one (the teachers' signature and note) answer
 * first, as the ValidationPipe is global and runs before this pipe; this is the door for the rest of the import. Every other route has the global NulFreeTextPipe
 * (P4, g433 L-3, src/common/nul-free-text.pipe.ts: a 400 TEXT_HAS_NUL_CHARACTER, after the ValidationPipe), which runs before this pipe and therefore leaves the `rows` of
 * an import (an ImportFileRowsDto) and the roster's `persons` to it: a NUL in a row is told here, by the file's line numbers.
 *
 * Only the body of a request whose body has `rows`: nothing else of the controller (the user, the query) is looked at.
 *
 * THE SS12000 ROSTER IS THE SAME DOOR (g677-L-2). `POST /ss12000/v1/import/persons` (an integration key, an untyped `{ persons: [...] }`) writes a
 * person's names and a class name into the same tables as the import of the people file, and it stood outside this door: a personnummer in
 * `givenName` was stored, and a NUL in `groupDisplayName` reached the table as the driver's own sentence and a 500. A body that has `persons` and
 * no `rows` is therefore looked at the same way, by the place of the person in the list ("Post 3": the caller sends a list and not a file, so no
 * line numbers). The route says it with the pipe on its own method.
 */
@Injectable()
export class ImportBodyDoor implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'body' || value === null || typeof value !== 'object') return value;
    const body = value as { rows?: unknown; persons?: unknown; rowNumbers?: unknown };
    // Both lists are judged, whatever the body also holds: the roster route reads `persons` and ignores `rows`, so a body with an empty `rows` beside
    // `persons` would otherwise be judged as the empty one and let the people through (found in the review of #718).
    if (Array.isArray(body.rows)) refuseIfAny(body.rows, Array.isArray(body.rowNumbers) ? (body.rowNumbers as unknown[]) : [], false);
    if (Array.isArray(body.persons)) refuseIfAny(body.persons.map(rosterFieldsOf), [], true);
    return value;
  }
}

/**
 * The fields of a roster person that reach a table (Ss12000Service.importPersons reads these five and nothing else). A person who carries more
 * (an `id`, an `externalId`: the documented body has none, but a source system may add them) is judged on these only: a field nobody stores is no
 * personnummer stored, and 0.13 % of random UUIDs read as one (measured, 400 000 UUID v4), so a school's list of 2 000 persons, each with an id,
 * would be refused whole in nine cases out of ten.
 */
export const ROSTER_FIELDS = ['givenName', 'familyName', 'email', 'groupDisplayName', 'responsibleEmails'] as const;
function rosterFieldsOf(person: unknown): unknown {
  if (person === null || typeof person !== 'object' || Array.isArray(person)) return person;
  return Object.fromEntries(ROSTER_FIELDS.filter((field) => field in person).map((field) => [field, (person as Record<string, unknown>)[field]]));
}

/**
 * The row numbers of rowsText as the web's sentence takes them (common.codes.IMPORT_PERSONAL_NUMBER): the first DOOR_MAX_ROWS, how many there are, and how many are not
 * listed. The last of a whole list of two or more is apart ("3, 5" and "7"), so that each language puts its own "and" before it; a list cut off ends in "and N more".
 */
function rowParams(rows: readonly number[]): { rows: string; last: string; count: number; more: number } {
  const shown = [...new Set(rows)].sort((a, b) => a - b);
  const listed = shown.slice(0, DOOR_MAX_ROWS);
  const more = Math.max(0, shown.length - DOOR_MAX_ROWS);
  const apart = more === 0 && listed.length > 1;
  return { rows: (apart ? listed.slice(0, -1) : listed).join(', '), last: apart ? String(listed[listed.length - 1]) : '', count: shown.length, more };
}

/** One list judged: a personnummer first, then a NUL, as for a file; `roster` is a list of persons, told by their place and not by a line of a file. */
function refuseIfAny(list: readonly unknown[], numbers: readonly unknown[], roster: boolean): void {
  const personal: number[] = [];
  const nul: number[] = [];
  list.forEach((row, position) => {
    const found = { personal: false, nul: false };
    look(row, DEPTH, found);
    const number = typeof numbers[position] === 'number' ? (numbers[position] as number) : position + 1;
    if (found.personal) personal.push(number);
    if (found.nul) nul.push(number);
  });
  if (personal.length > 0) {
    const listed = rowParams(personal);
    throw new BadRequestException({
      message: `${rowsText(personal, roster)} något som ser ut som ett personnummer eller ett TF-nummer. Rastra sparar inga personnummer, så ingenting har lästs in. ${roster ? 'Ta bort uppgiften och skicka listan igen.' : 'Ta bort uppgiften ur filen och läs in den igen.'}`,
      code: IMPORT_PERSONAL_NUMBER,
      params: { rows: listed.rows, last: listed.last, count: listed.count, more: listed.more, source: roster ? 'ROSTER' : 'FILE' },
    });
  }
  if (nul.length > 0) {
    const listed = rowParams(nul);
    throw new BadRequestException({
      message: `${rowsText(nul, roster)} ett nolltecken (U+0000), som databasen inte kan spara. Ingenting har lästs in. ${roster ? 'Ta bort tecknet och skicka listan igen.' : 'Ta bort tecknet ur filen och läs in den igen.'}`,
      code: IMPORT_NUL_CHARACTER,
      params: { rows: listed.rows, last: listed.last, count: listed.count, more: listed.more, source: roster ? 'ROSTER' : 'FILE' },
    });
  }
}

/**
 * "Rad 3 har", "Rad 3, 7 och 12 har", "Rad 3, 7, … och 14 till har": the rows by the file's own numbers, and no value. A roster says "Post 3 har",
 * "Posterna 3 och 7 har": the places in the list it sent.
 */
function rowsText(rows: readonly number[], roster = false): string {
  const one = roster ? 'Post' : 'Rad';
  const many = roster ? 'Posterna' : 'Raderna';
  const shown = [...new Set(rows)].sort((a, b) => a - b);
  if (shown.length === 1) return `${one} ${shown[0]} har`;
  const listed = shown.slice(0, DOOR_MAX_ROWS).join(', ');
  const rest = shown.length - DOOR_MAX_ROWS;
  return rest > 0 ? `${many} ${listed} och ${rest} till har` : `${many} ${shown.slice(0, -1).join(', ')} och ${shown[shown.length - 1]} har`;
}

/**
 * A telephone number as a school writes it in a file: ten digits, the first a 0 (0701234567, or 070 123 45 67 with one space between digits), no hyphen or plus
 * before the last four. It has the shape of a personnummer when its digits read as a date (more than half of the numbers that begin 070 do), and the browser lets
 * it through in the column the importer reads as a telephone number (web/lib/column-mapping.ts, isBareTelephone), because it holds no row back for it: files with such
 * numbers import today. The door says the same, in the field that holds the telephone number of a person (`phone` of a pupil, a guardian and a teacher).
 */
const BARE_TELEPHONE = /^0\d(?: ?\d){8}$/;

/** Every text in a row, to a depth: whether one has a personnummer-shaped part, and whether one has a NUL. `phone` is whether the text is the value of a field called phone. */
function look(node: unknown, depth: number, found: { personal: boolean; nul: boolean }, phone = false): void {
  if (found.personal && found.nul) return;
  if (typeof node === 'string') {
    if (node.includes('\u0000')) found.nul = true;
    if (!(phone && BARE_TELEPHONE.test(node)) && hasPersonalNumber(node)) found.personal = true;
    return;
  }
  if (depth === 0 || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) look(child, depth - 1, found);
    return;
  }
  for (const [key, child] of Object.entries(node as Record<string, unknown>)) look(child, depth - 1, found, key === 'phone');
}
