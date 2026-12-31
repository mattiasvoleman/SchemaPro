import type { PrismaClient } from '@prisma/client';
import { askKeptOffOnce } from '../cover/cover-decisions';
import type { PublishMode } from '../publication/publish-mode';
import { OWN_DAY } from './moved-from';

/*
 * THE ROWS OF SEVERAL LESSONS, HELD IN ONE ORDER (g576 L-1, g568 par 7).
 *
 * propagateTemplateChange holds one lesson's published rows in id order before it writes them. A transaction that writes SEVERAL lessons (a swap, a block card's
 * move or cut, Flera på en gång, Ta bort av flera, Ta in, the publication that carries a draft) made one such hold for each lesson, in the order it came to
 * them. A writer that holds rows of two of those lessons in id order (lockLessons: a vikarie's decision, an absence, a request) then met it crosswise: it holds
 * a row of the second lesson and waits for one of the first, which the transaction holds while it waits for that row of the second. The database ends it by
 * aborting one of the two (409 WRITE_CONFLICT; 16 to 20 of 20 rounds when the two meet), and when it is the publication it is the work of minutes.
 *
 * So each of those transactions holds the rows of ALL its lessons here, in one statement in ascending id order, before the first of them is written: the two
 * writers then queue. FOR NO KEY UPDATE, which is what the writes take (no key is written; a row removed by the same transaction is upgraded, which waits only
 * for an insert in flight). A register save waits for it as it waits for any move of the row (5 s, then 409 ATTENDANCE_REGISTER_BUSY).
 *
 * Only the rows that have not begun: that is what the writes reach, and a lesson already begun or held is left to its register. A lesson cut at a week re-links
 * rows of that week that have begun too, under its own statement: the one place a row outside this hold is locked later.
 */

/**
 * The rows of `masterLessonIds` held for a write of several lessons. In Utkast the grundschema's own writes leave the calendar alone, and one lesson's rows are
 * held by its own write, so neither sends anything. Statement budgets: one statement for a transaction that writes two lessons or more.
 */
export async function holdRowsOfLessons(tx: PrismaClient, mode: PublishMode, masterLessonIds: readonly string[], now: Date = new Date()): Promise<void> {
  const ids = [...new Set(masterLessonIds)];
  if (mode === 'DRAFT' || ids.length < 2) return;
  const held = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT c."id" FROM "CalendarLessons" c
     WHERE c."masterLessonId" = ANY(${ids}::uuid[]) AND c."startsAt" > ${now}::timestamptz
     ORDER BY c."id" FOR NO KEY UPDATE`;
  askKeptOffOnce(tx, (held ?? []).map((row) => row.id));
}

/**
 * The lessons a card move takes along (moveBlockCardWork: the block on the card's times, or whose times the card's block takes), found from the lessons that lead the cards,
 * so that a request that moves cards holds their rows in the same statement as the lessons it names, in one id order. A card's move holds its followers' rows itself, but by then
 * the request holds the rows of the lessons it named, and a follower with a lower id is taken after them: a writer that holds that row and asks for a named lesson's waits for
 * what the request waits for (g692, scripts/test/probe-radlas.ts (rl-g)). The lessons of the linked block (a superset of those standing on the card's time: a lesson held and not
 * written is no harm), found as holdBlockCard finds the block's other lessons.
 */
export async function followersOfCards(tx: PrismaClient, leaderIds: readonly string[]): Promise<string[]> {
  if (leaderIds.length === 0) return [];
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT DISTINCT ml."id"::text AS "id"
      FROM "MasterLessons" lead
      JOIN "TeachingRequirements" own ON own."academicYearId" = lead."academicYearId" AND own."studentGroupId" = lead."studentGroupId" AND own."subjectId" = lead."subjectId"
      JOIN "TeachingBlocks" b ON b."id" = own."blockId"
      JOIN "TeachingBlocks" linked ON linked."id" = b."sameTimesAsBlockId" OR linked."sameTimesAsBlockId" = b."id"
      JOIN "TeachingRequirements" post ON post."blockId" = linked."id"
      JOIN "MasterLessons" ml ON ml."academicYearId" = post."academicYearId" AND ml."studentGroupId" = post."studentGroupId" AND ml."subjectId" = post."subjectId" AND ml."isParked" = false
     WHERE lead."id" = ANY(${[...leaderIds]}::uuid[])`;
  return rows.map((row) => row.id);
}

/**
 * The rows a publication in Utkast can write: those of the lessons it carries, in its range and not yet begun, and those the draft's deleted lessons left (the
 * pending removals, adopted or taken at the end of it), held in ascending id order before the first write. The rows of one lesson are then read together
 * (readRowsAhead) without being held again. A publication that carries no lesson writes the pending rows alone, and settlePendingRemovals holds those in one order
 * of its own (lockRowsInIdOrder): nothing is held here.
 *
 * THE IDS FIRST, EACH BY ITSELF, AND THE LOCK BY KEY. The record of the pending removals is written in the transaction that regenerated the lessons and has no
 * statistics when the publication reads it: joined to the calendar (`id IN (SELECT ... FROM the record)`) the plan took it for one row and read the school's rows
 * once for each of them, 54 s and 112 s of one statement for 32 000 rows (the big school's probe). By `id = ANY` the rows are reached through their key.
 */
export async function holdRowsForCarry(
  tx: PrismaClient,
  carried: { academicYearId: string; masterLessonIds: readonly string[]; from: string; to: string; now: Date },
): Promise<void> {
  if (carried.masterLessonIds.length === 0) return;
  const own = await tx.$queryRaw<Array<{ id: string; date: string; ownDay?: string; ahead: boolean }>>`
    SELECT "id"::text AS "id", "date"::text AS "date", COALESCE("movedFromDate", "date")::text AS "ownDay", ("startsAt" > ${carried.now}::timestamptz) AS "ahead" FROM "CalendarLessons"
     WHERE "masterLessonId" = ANY(${[...carried.masterLessonIds]}::uuid[])`;
  const pending = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "calendarLessonId"::text AS "id" FROM "PublicationPendingRemovals" WHERE "academicYearId" = ${carried.academicYearId}::uuid`;
  const ids = [
    ...new Set([
      // By the day it stands on or by its own: the carry writes the rows of the second, and the audience and the adoption reach rows by both.
      ...own.filter((row) => row.ahead && [row.date, row.ownDay ?? row.date].some((day) => day >= carried.from && day <= carried.to)).map((row) => row.id),
      ...pending.map((row) => row.id),
    ]),
  ].sort();
  for (let at = 0; at < ids.length; at += HOLD_CHUNK) {
    await tx.$executeRaw`
      SELECT 1 FROM "CalendarLessons" WHERE "id" = ANY(${ids.slice(at, at + HOLD_CHUNK)}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;
  }
  askKeptOffOnce(tx, ids);
}

/** A statement of the carry's hold over this many ids, cut in ascending order, so that the chunks hold the rows in that order too (as lockRowsInIdOrder does). */
const HOLD_CHUNK = 10_000;

/** A row as the publication's move reads it, with what tells whether it can be carried. */
export interface AheadRow {
  id: string;
  date: Date;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
  note: string | null;
  /** Where the lesson stood before it was moved for its date (moved-from.ts, movedRowUnder); all null: not moved. */
  movedFromDate: Date | null;
  movedFromStartsAt: Date | null;
  movedFromEndsAt: Date | null;
  movedFromRoomId: string | null;
  teachers: { teacherId: string; role: string }[];
  _count: { lessonLogs: number };
  /** SCHEDULED and without attendance (reconcilableLessons, which also asks that it has not begun). */
  reconcilable: boolean;
  status?: string;
}

/** Lessons read at a time: a statement of 200 lessons of 43 weeks reads 8 600 rows. */
const AHEAD_CHUNK = 200;

/**
 * Every row of the lessons in the range, by the day it stands on or by its own (ownDayOf), every status (a row that stays still takes its day, NO TWIN), read together AFTER holdRowsForCarry has held them: what
 * a publication read lesson by lesson (two statements and a hold each) is read for all of them in one statement a chunk (g631 F2). A lesson with no row in the range
 * is in the map with none.
 *
 * RAW, WITH WHAT HANGS ON A ROW ASKED ROW BY ROW, as settlePendingRemovals reads its rows. Prisma's `_count` is a join of a GROUP BY over the WHOLE related table: the
 * attendance of a school's year, aggregated once for each chunk. An EXISTS or an array of one row's is a lookup by its key.
 */
export async function readRowsAhead(tx: PrismaClient, masterLessonIds: readonly string[], range: { from: string; to: string }): Promise<Map<string, AheadRow[]>> {
  const byLesson = new Map<string, AheadRow[]>(masterLessonIds.map((id) => [id, []]));
  const ids = [...byLesson.keys()];
  for (let at = 0; at < ids.length; at += AHEAD_CHUNK) {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        masterLessonId: string;
        date: string;
        startsAt: Date;
        endsAt: Date;
        status: string;
        roomId: string | null;
        note: string | null;
        movedFromDate: string | null;
        movedFromStartsAt: Date | null;
        movedFromEndsAt: Date | null;
        movedFromRoomId: string | null;
        logs: number;
        attended: boolean;
        teacherIds: string[];
        roles: string[];
      }>
    >`
      SELECT c."id", c."masterLessonId", c."date"::text AS "date", c."startsAt", c."endsAt", c."status"::text AS "status", c."roomId", c."note",
             c."movedFromDate"::text AS "movedFromDate", c."movedFromStartsAt", c."movedFromEndsAt", c."movedFromRoomId",
             (SELECT count(*)::int FROM "LessonLogs" l WHERE l."calendarLessonId" = c."id") AS "logs",
             EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id") AS "attended",
             ARRAY(SELECT t."teacherId"::text FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id" ORDER BY t."teacherId") AS "teacherIds",
             ARRAY(SELECT t."role"::text FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id" ORDER BY t."teacherId") AS "roles"
        FROM "CalendarLessons" c
       WHERE c."masterLessonId" = ANY(${ids.slice(at, at + AHEAD_CHUNK)}::uuid[])
         AND (${OWN_DAY} BETWEEN ${range.from}::date AND ${range.to}::date OR c."date" BETWEEN ${range.from}::date AND ${range.to}::date)
       ORDER BY c."date", c."id"`;
    for (const row of rows) {
      byLesson.get(row.masterLessonId)!.push({
        id: row.id,
        date: new Date(`${row.date}T00:00:00.000Z`),
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        roomId: row.roomId,
        note: row.note,
        movedFromDate: row.movedFromDate === null ? null : new Date(`${row.movedFromDate}T00:00:00.000Z`),
        movedFromStartsAt: row.movedFromStartsAt,
        movedFromEndsAt: row.movedFromEndsAt,
        movedFromRoomId: row.movedFromRoomId,
        teachers: row.teacherIds.map((teacherId, index) => ({ teacherId, role: row.roles[index]! })),
        _count: { lessonLogs: row.logs },
        reconcilable: row.status === 'SCHEDULED' && !row.attended,
        status: row.status,
      });
    }
  }
  return byLesson;
}
