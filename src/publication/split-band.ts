import { Prisma, type PrismaClient } from '@prisma/client';
import { withoutNestedLoops } from '../calendar/lesson-audience';
import type { PublishedMaster } from './published-grundschema';

/**
 * THE BAND BETWEEN THE HALVES OF A CUT, as a publication in Utkast reads it (E6-2b, U2).
 *
 * A cut of a lesson from a week (lesson-split.service.ts) makes a new lesson, B, of the weeks from the cut. In Direkt the cut moves the published rows itself. In Utkast it writes the
 * lessons only, and the rows stay on A until a publication carries the draft (draft-publish.ts, carryDraft), which compares each lesson with its row in the snapshot it carries from:
 * B has none, and A's says that A runs the whole year. Read like that, the cut is A cut short (its rows after the new end are taken, with a vikarie, a room for a day and a note) and
 * a new lesson B (laid out again). The band says what it is: B was cut from A (MasterLesson.splitOfId), and A's rows for B's weeks are B's.
 *
 * What the band does, for each half the snapshot lacks, whose band leads to a lesson that the snapshot has, of the same subject and class:
 *   - the half gets A's snapshot row under its own id (a row in memory, never in the table), so that the carry sees it as a lesson that has changed or not, as it sees any;
 *   - the rows of A that lie in the half's weeks are moved to it before anything else is written, and keep their ids: attendance, log, vikarie, room for a day, note.
 * The band is followed up through halves that are not in the snapshot either (B cut again into C before anything was published) to the first lesson that is. A half that the snapshot
 * has is its own lesson and the band is not used. A half that is parked occupies nothing and has no rows to receive.
 *
 * WHICH WEEKS ARE A HALF'S. Its own, from its first day to its last. The last half of a lesson, in the order of the first days, also takes what lies after its last day, which no other
 * half of the lesson is for: that is what the cut does in Direkt (relink: the rows of the last part are all that follow, whether or not the part is held then).
 */

/** The columns of a published row that the band needs to be found by. */
export interface BandedRow {
  masterLessonId: string;
  subjectId: string;
  studentGroupId: string;
  isParked: boolean;
}

/** A half that takes rows from the lesson it was cut from, and the days they are. A null bound is none. */
export interface BandedHalf {
  half: PublishedMaster;
  donorId: string;
  /** `YYYY-MM-DD`; null: from the first day of the carry. */
  from: string | null;
  /** `YYYY-MM-DD`; null: to the last day of the carry. */
  to: string | null;
}

const dayOf = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);

/**
 * The halves whose rows are the lesson they were cut from's. `published` is the snapshot the carry is in, `masters` the draft.
 * Nothing is read: the band is a column of the masters.
 */
export function bandedHalves(published: readonly BandedRow[], masters: readonly PublishedMaster[]): BandedHalf[] {
  const rows = new Map(published.map((row) => [row.masterLessonId, row]));
  const byId = new Map(masters.map((master) => [master.id, master]));
  const found: Array<{ half: PublishedMaster; donorId: string }> = [];
  for (const half of masters) {
    if (!half.splitOfId || rows.has(half.id) || half.isParked) continue;
    // Up through the halves that are cut again before they are published, to the first one the snapshot has. A band that goes round (the keys forbid it) ends the walk.
    const seen = new Set<string>([half.id]);
    let at: PublishedMaster | undefined = byId.get(half.splitOfId);
    while (at && !rows.has(at.id) && at.splitOfId && !seen.has(at.id)) {
      seen.add(at.id);
      at = byId.get(at.splitOfId);
    }
    const donor = at ? rows.get(at.id) : undefined;
    if (!donor || donor.isParked || donor.subjectId !== half.subjectId || donor.studentGroupId !== half.studentGroupId) continue;
    found.push({ half, donorId: donor.masterLessonId });
  }
  // Of the halves of one lesson, the one whose weeks begin last takes everything that follows its first day.
  const out: BandedHalf[] = [];
  const byDonor = new Map<string, Array<{ half: PublishedMaster; donorId: string }>>();
  for (const entry of found) byDonor.set(entry.donorId, [...(byDonor.get(entry.donorId) ?? []), entry]);
  for (const [donorId, halves] of byDonor) {
    halves.sort((a, b) => (dayOf(a.half.startDate) ?? '').localeCompare(dayOf(b.half.startDate) ?? '') || (a.half.id < b.half.id ? -1 : 1));
    halves.forEach(({ half }, index) => {
      out.push({ half, donorId, from: dayOf(half.startDate), to: index === halves.length - 1 ? null : dayOf(half.endDate) });
    });
  }
  return out.sort((a, b) => (a.half.id < b.half.id ? -1 : 1));
}

/** Where a half's weeks meet the days of the carry: the first and the last day of the rows it takes, or null when none of its weeks lie in them. */
export function daysOfBand(band: BandedHalf, carry: { from: string; to: string }): { from: string; to: string } | null {
  const from = band.from !== null && band.from > carry.from ? band.from : carry.from;
  const to = band.to !== null && band.to < carry.to ? band.to : carry.to;
  return from <= to ? { from, to } : null;
}

/**
 * Moves the rows of each donor in the days of each half to the half, all in one statement after the rows are held, in id order, as a hand edit holds the rows it writes (so that a
 * register save and the carry cannot take them in two orders). The held and the begun rows too: they belong to the lesson of their date, and their ids do not change.
 * Returns how many rows moved.
 *
 * FOR NO KEY UPDATE, which is what the UPDATE itself takes (no key is written) and what the rest of the carry takes of its rows (lockRowsInIdOrder, propagate-template.ts): a row held FOR UPDATE
 * is held against the rows that hang on it by a key (a register saved for the lesson, a vikarie, a lesson log, a cover request: each checks the row FOR KEY SHARE), and a publication holds
 * its rows to its end, up to the minutes it has. Measured: an attendance insert for a row held FOR UPDATE waited the rest of the holder's transaction, and 0.15 s for one held FOR NO KEY UPDATE.
 */
export async function moveBandRows(
  tx: PrismaClient,
  bands: readonly BandedHalf[],
  carry: { from: string; to: string },
  now: Date,
): Promise<number> {
  const moves = bands.flatMap((band) => {
    const days = daysOfBand(band, carry);
    return days ? [{ donorId: band.donorId, takerId: band.half.id, ...days }] : [];
  });
  if (moves.length === 0) return 0;
  const values = Prisma.join(moves.map((move) => Prisma.sql`(${move.donorId}::uuid, ${move.takerId}::uuid, ${move.from}::date, ${move.to}::date)`));
  // Both statements are planned without nested loops (`enable_nestloop` off for these two only, as the adoption and the audience do): under row security the planner expects ONE row
  // from the school's rows (every arm of the policy is an unknown to it) and nested-loops the VALUES of the halves against all of them. Measured on Postgres 17, a school of 60 classes
  // whose 1 500 lessons are all cut: 65 100 rows x 1 500 halves = 97.6 million comparisons, 35 s for the lock and 39 s for the update (auto_explain), with fresh statistics 12 s and 15 s.
  return withoutNestedLoops(tx, async () => {
    await tx.$queryRaw(Prisma.sql`
      SELECT c."id" FROM "CalendarLessons" c
        JOIN (VALUES ${values}) AS m("donor", "taker", "lo", "hi") ON c."masterLessonId" = m."donor" AND c."date" >= m."lo" AND c."date" <= m."hi"
       ORDER BY c."id" FOR NO KEY UPDATE OF c
    `);
    return tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessons" c SET "masterLessonId" = m."taker", "updatedAt" = ${now}::timestamptz
        FROM (VALUES ${values}) AS m("donor", "taker", "lo", "hi")
       WHERE c."masterLessonId" = m."donor" AND c."date" >= m."lo" AND c."date" <= m."hi"
    `);
  });
}

/** A lesson and the weeks it has now, `YYYY-MM-DD`, null: the läsår's own bound. */
export interface LessonWeeks {
  id: string;
  startDate: Date | null;
  endDate: Date | null;
}

/**
 * Which of these lessons have a row, in the days of the carry, that lies outside the weeks the lesson has: the rows the cut leaves without a lesson that holds them (a day nobody's weeks
 * reach, or the last half's rows after its end). One statement for all of them. A cut lesson with no such row has nothing for the carry to write (its rows are on the weeks it has, as they
 * were), and is not carried at all: a publication in which a big school cut every lesson would otherwise write every row of every half and of every lesson it was cut from, and send four
 * statements for each of them to say that nothing moved.
 */
export async function lessonsWithRowsOutsideTheirWeeks(tx: PrismaClient, lessons: readonly LessonWeeks[], carry: { from: string; to: string }): Promise<Set<string>> {
  if (lessons.length === 0) return new Set();
  const weeks = Prisma.join(lessons.map((lesson) => Prisma.sql`(${lesson.id}::uuid, ${dayOf(lesson.startDate) ?? '0001-01-01'}::date, ${dayOf(lesson.endDate) ?? '9999-12-31'}::date)`));
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT DISTINCT c."masterLessonId" AS "id"
      FROM "CalendarLessons" c
      JOIN (VALUES ${weeks}) AS w("id", "lo", "hi") ON c."masterLessonId" = w."id"
     WHERE c."date" >= ${carry.from}::date AND c."date" <= ${carry.to}::date AND (c."date" < w."lo" OR c."date" > w."hi")
  `);
  return new Set(rows.map((row) => row.id));
}
