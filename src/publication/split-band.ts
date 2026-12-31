import { Prisma, type PrismaClient } from '@prisma/client';
import { withoutNestedLoops } from '../calendar/lesson-audience';
import { PART_DAY } from '../calendar/moved-from';
import type { PublishedMaster } from './published-grundschema';
import type { LessonRecurrence } from '@prisma/client';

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
  return moveRowsByDays(tx, moves, now);
}

/** The rows of a lesson that some days govern (partDayOf; both ends included), given to another lesson. */
export interface RowsByDays {
  donorId: string;
  takerId: string;
  /** `YYYY-MM-DD`. */
  from: string;
  to: string;
}

/**
 * The statements of moveBandRows for rows that are named already: the rows of each donor in the days given go to the taker, held first, in one statement and then moved in one, with the
 * same plans and the same hold. A restore that cuts a lesson in Direkt (restore-halves.ts) is the other that moves rows by their dates this way. Returns how many rows moved.
 */
export async function moveRowsByDays(tx: PrismaClient, moves: readonly RowsByDays[], now: Date): Promise<number> {
  if (moves.length === 0) return 0;
  const values = Prisma.join(moves.map((move) => Prisma.sql`(${move.donorId}::uuid, ${move.takerId}::uuid, ${move.from}::date, ${move.to}::date)`));
  // Both statements are planned without nested loops (`enable_nestloop` off for these two only, as the adoption and the audience do): under row security the planner expects ONE row
  // from the school's rows (every arm of the policy is an unknown to it) and nested-loops the VALUES of the halves against all of them. Measured on Postgres 17, a school of 60 classes
  // whose 1 500 lessons are all cut: 65 100 rows x 1 500 halves = 97.6 million comparisons, 35 s for the lock and 39 s for the update (auto_explain), with fresh statistics 12 s and 15 s.
  return withoutNestedLoops(tx, async () => {
    await tx.$queryRaw(Prisma.sql`
      SELECT c."id" FROM "CalendarLessons" c
        JOIN (VALUES ${values}) AS m("donor", "taker", "lo", "hi") ON c."masterLessonId" = m."donor" AND ${PART_DAY} >= m."lo" AND ${PART_DAY} <= m."hi"
       ORDER BY c."id" FOR NO KEY UPDATE OF c
    `);
    return tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessons" c SET "masterLessonId" = m."taker", "updatedAt" = ${now}::timestamptz
        FROM (VALUES ${values}) AS m("donor", "taker", "lo", "hi")
       WHERE c."masterLessonId" = m."donor" AND ${PART_DAY} >= m."lo" AND ${PART_DAY} <= m."hi"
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
     WHERE ${PART_DAY} >= ${carry.from}::date AND ${PART_DAY} <= ${carry.to}::date AND (${PART_DAY} < w."lo" OR ${PART_DAY} > w."hi")
  `);
  return new Set(rows.map((row) => row.id));
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A half put together again in the draft (E6-2b, del 2)
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * A half that was published and has been taken away in the draft, while the lesson it was cut from has its weeks: a restore of a version from before the cut, or a merge. Its
 * published rows are the lesson's rows now. Left to adoption (pending-rows.ts) they are given to the lesson only where they stand on the very hour of a row the lesson would
 * lay, and a half that had another hour, day or room than the lesson was taken and laid again with what hung on its rows. The snapshot knows what the half was cut from
 * (PublishedLessons.splitOfId), so the rows are given to that lesson and moved as the lesson is: the move rule of any change, with the half's place as the place they leave.
 */
export interface SnapshotHalf {
  masterLessonId: string;
  splitOfId: string | null;
  subjectId: string;
  studentGroupId: string;
  extraGroupIds: readonly string[];
  studentIds: readonly string[];
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  isParked: boolean;
}

export interface MergedBack {
  half: SnapshotHalf;
  /** The lesson of the draft that holds the half's weeks now. */
  donor: PublishedMaster;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => [...new Set(a)].sort().join(',') === [...new Set(b)].sort().join(',');

/**
 * The halves of the snapshot that the draft has taken away and a lesson of the draft has put together again: the lesson the band names, or the one it leads up to through halves that
 * are gone too, of the same class, subject, audience and parity, not parked, whose weeks now reach all the half's weeks.
 */
export function mergedBackHalves(snapshot: readonly SnapshotHalf[], masters: readonly PublishedMaster[]): MergedBack[] {
  const byId = new Map(masters.map((master) => [master.id, master]));
  const rows = new Map(snapshot.map((row) => [row.masterLessonId, row]));
  const found: MergedBack[] = [];
  for (const half of snapshot) {
    if (byId.has(half.masterLessonId) || !half.splitOfId || half.isParked) continue;
    const seen = new Set<string>([half.masterLessonId]);
    let at: string | null = half.splitOfId;
    let donor: PublishedMaster | undefined;
    while (at && !seen.has(at)) {
      seen.add(at);
      donor = byId.get(at);
      if (donor) break;
      at = rows.get(at)?.splitOfId ?? null;
    }
    if (!donor || donor.isParked || donor.subjectId !== half.subjectId || donor.studentGroupId !== half.studentGroupId || donor.recurrence !== half.recurrence) continue;
    if (!sameSet(donor.extraGroups.map((entry) => entry.studentGroupId), half.extraGroupIds) || !sameSet(donor.participants.map((entry) => entry.studentId), half.studentIds)) continue;
    const reaches =
      (donor.startDate === null || (half.startDate !== null && donor.startDate <= half.startDate)) && (donor.endDate === null || (half.endDate !== null && half.endDate <= donor.endDate));
    if (reaches) found.push({ half, donor });
  }
  return found.sort((a, b) => (a.half.masterLessonId < b.half.masterLessonId ? -1 : 1));
}

/** The days of a half's weeks that lie in the days of the carry: where its rows are carried. */
export function daysOfHalf(half: Pick<SnapshotHalf, 'startDate' | 'endDate'>, carry: { from: string; to: string }): { from: string; to: string } | null {
  const first = dayOf(half.startDate);
  const last = dayOf(half.endDate);
  const from = first !== null && first > carry.from ? first : carry.from;
  const to = last !== null && last < carry.to ? last : carry.to;
  return from <= to ? { from, to } : null;
}

/**
 * Gives the recorded rows (PublicationPendingRemovals) of the halves to the lessons that have taken them back: held in id order, relinked, the records released. The records are read
 * alone and the rows by their ids, never joined (draft-publish.ts, readPendingRows: the record has no statistics when the publication reads it). Returns how many rows each half gave.
 * The rows are held FOR NO KEY UPDATE, as moveBandRows holds the rows it moves and the rest of the carry holds its own: the update writes no key, and a register saved on a row
 * need not wait for the publication's end.
 */
export async function takeBackHalfRows(
  tx: PrismaClient,
  merged: readonly MergedBack[],
  academicYearId: string,
  carry: { from: string; to: string },
  now: Date,
): Promise<Map<string, number>> {
  const gave = new Map<string, number>();
  if (merged.length === 0) return gave;
  const recorded = await tx.$queryRaw<Array<{ id: string; masterLessonId: string }>>(Prisma.sql`
    SELECT "calendarLessonId" AS "id", "masterLessonId" FROM "PublicationPendingRemovals"
     WHERE "academicYearId" = ${academicYearId}::uuid AND "masterLessonId" = ANY(${merged.map((entry) => entry.half.masterLessonId)}::uuid[])
     ORDER BY "calendarLessonId"
  `);
  if (recorded.length === 0) return gave;
  const donorOf = new Map(merged.map((entry) => [entry.half.masterLessonId, entry]));
  const ids = recorded.map((row) => row.id);
  const dated = await tx.$queryRaw<Array<{ id: string; date: string }>>(Prisma.sql`
    SELECT c."id", ${PART_DAY}::text AS "date" FROM "CalendarLessons" c WHERE c."id" = ANY(${ids}::uuid[]) ORDER BY c."id" FOR NO KEY UPDATE OF c
  `);
  const dateOf = new Map(dated.map((row) => [row.id, row.date]));
  const moving = recorded.flatMap((row) => {
    const entry = donorOf.get(row.masterLessonId)!;
    const days = daysOfHalf(entry.half, carry);
    const date = dateOf.get(row.id);
    return days && date !== undefined && date >= days.from && date <= days.to ? [{ id: row.id, donor: entry.donor.id, half: row.masterLessonId }] : [];
  });
  if (moving.length === 0) return gave;
  await tx.$executeRaw(Prisma.sql`
    UPDATE "CalendarLessons" c SET "masterLessonId" = v."donor", "updatedAt" = ${now}::timestamptz
      FROM unnest(${moving.map((row) => row.id)}::uuid[], ${moving.map((row) => row.donor)}::uuid[]) AS v("id", "donor")
     WHERE c."id" = ANY(${moving.map((row) => row.id)}::uuid[]) AND c."id" = v."id"
  `);
  await tx.$executeRaw(Prisma.sql`DELETE FROM "PublicationPendingRemovals" WHERE "calendarLessonId" = ANY(${moving.map((row) => row.id)}::uuid[])`);
  for (const row of moving) gave.set(row.half, (gave.get(row.half) ?? 0) + 1);
  return gave;
}
