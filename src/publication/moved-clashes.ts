import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { clockOf, readRowMeetings, rowPairs, textOf, type MeetingRow, type ParkedClashRange } from './parked-clashes';
import type { GateFinding } from './publication-gates';
import { KIND_LABEL, WEEKDAY } from './publication-gates.reader';

/*
 * PUB_MOVED_CLASHES: what stands on the time of a pass moved for its day (CalendarLessons.movedFrom*).
 *
 * A moved pass stays where it was put while the grundschema goes on: the publication that follows can lay a lesson of the same class, teacher or room on it, or one that was there may have come
 * to share it since. So the rows are asked as the publication leaves them (in its transaction, after its writes): which planned passes moved for their day, from now and in the days of the
 * publication, meet a row that is not cancelled, whether or not its lesson changed. What stands there is said however it came (a lesson reinstated onto the pass may have been put back with the
 * clash known). The rule and the statement are PUB_PARKED_CLASHES' (parked-clashes.ts); a pair with a lesson parked by hand is that check's and not counted here.
 * A substitute is a teacher of the row as any other: a busy one is refused where one is chosen (assignSubstitute, the cover board, a day's apply, a colleague's yes), so one who meets has come to it
 * since, by a publication or a lesson reinstated.
 */

/**
 * The planned rows moved for their date, from now, that the days of the publication hold: they stand on one of them, or were moved from one of them while that day is ahead (partDayOf, the
 * rows the publication writes: a range that begins or ends inside a week holds one of the two days and not the other). By the partial index on the school's moved rows, which are few beside its rows.
 */
const movedRows = (range: ParkedClashRange): Prisma.Sql => Prisma.sql`
      SELECT c."schoolId", c.id, c."date", c."startsAt", c."endsAt", sc.timezone
      FROM (
        SELECT l."schoolId", l.id, l."date", l."startsAt", l."endsAt", l.status, l."movedFromDate" FROM "CalendarLessons" l WHERE l."schoolId" = ${range.schoolId}::uuid AND l."movedFromDate" IS NOT NULL OFFSET 0
      ) c
      JOIN "Schools" sc ON sc.id = c."schoolId"
      WHERE c.status <> 'CANCELLED' AND c."startsAt" > ${range.now}
        AND (c."date" BETWEEN ${range.from}::date AND ${range.to}::date
          OR (c."movedFromDate" BETWEEN ${range.from}::date AND ${range.to}::date AND c."movedFromDate" >= (SELECT app.school_today())))
  `;

/**
 * PUB_MOVED_CLASHES: one line for each pair, with the number of days and the first of them; the earliest first. `from` and `to` of a line are its first and last day.
 * One statement, and no read at all beyond it where nothing meets a moved pass.
 */
export async function movedClashFinding(tx: PrismaClient, user: AuthenticatedUser, range: ParkedClashRange): Promise<GateFinding> {
  const answer = await readRowMeetings(tx, movedRows(range));
  if (answer.every((line) => line.key !== null)) return { code: 'PUB_MOVED_CLASHES', count: 0 };
  const pairs = (await rowPairs(tx, user, range.academicYearId, answer, (row) => row.moved)).filter(({ own, other }) => !own.parked && !other.parked);
  const entries = pairs.map(({ kind, own: moved, other, weekday, dates }) => {
    const sameTime = clockOf(moved) === clockOf(other);
    const side = (row: MeetingRow) => `${row.moved ? 'det flyttade passet ' : ''}${textOf(row)}${sameTime ? '' : ` ${clockOf(row)}`}`;
    const sorted = [...dates].sort();
    const days = `${sorted.length} ${sorted.length === 1 ? 'dag' : 'dagar'} fr.o.m. ${sorted[0]}`;
    return {
      label: `${KIND_LABEL[kind]}: ${side(other)} och ${side(moved)}, ${WEEKDAY[weekday]}${sameTime ? ` ${clockOf(moved)}` : ''}, ${days}`,
      from: sorted[0]!,
      to: sorted[sorted.length - 1]!,
    };
  });
  entries.sort((a, b) => a.from.localeCompare(b.from) || a.label.localeCompare(b.label, 'sv'));
  return { code: 'PUB_MOVED_CLASHES', count: entries.length, entries };
}
