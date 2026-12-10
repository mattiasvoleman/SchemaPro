import type { PrismaClient } from '@prisma/client';
import type { PublishMode } from '../publication/publish-mode';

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
  await tx.$executeRaw`
    SELECT 1 FROM "CalendarLessons" c
     WHERE c."masterLessonId" = ANY(${ids}::uuid[]) AND c."startsAt" > ${now}::timestamptz
     ORDER BY c."id" FOR NO KEY UPDATE`;
}

/**
 * The rows a publication in Utkast can write: those of the lessons it carries, in its range, and those the draft's deleted lessons left (the pending removals,
 * adopted or taken at the end of it). One statement for all of them, in id order, before the first write; the rows of one lesson are then read together
 * (readRowsAhead) without being held again.
 */
export async function holdRowsForCarry(
  tx: PrismaClient,
  carried: { academicYearId: string; masterLessonIds: readonly string[]; from: string; to: string; now: Date },
): Promise<void> {
  await tx.$executeRaw`
    SELECT 1 FROM "CalendarLessons" c
     WHERE c."id" IN (
             SELECT r."id" FROM "CalendarLessons" r WHERE r."masterLessonId" = ANY(${[...carried.masterLessonIds]}::uuid[])
             UNION ALL
             SELECT p."calendarLessonId" FROM "PublicationPendingRemovals" p WHERE p."academicYearId" = ${carried.academicYearId}::uuid)
       AND c."date" >= ${carried.from}::date AND c."date" <= ${carried.to}::date AND c."startsAt" > ${carried.now}::timestamptz
     ORDER BY c."id" FOR NO KEY UPDATE`;
}

/** A row as the publication's move reads it, with what tells whether it can be carried. */
export interface AheadRow {
  id: string;
  date: Date;
  startsAt: Date;
  roomId: string | null;
  note: string | null;
  teachers: { teacherId: string; role: string }[];
  _count: { lessonLogs: number };
  /** SCHEDULED and without attendance (reconcilableLessons, which also asks that it has not begun). */
  reconcilable: boolean;
}

/** Lessons read at a time: Prisma binds one id for each row of a relation it selects, and Postgres takes 32 767 (200 lessons of 43 weeks are 8 600 rows). */
const AHEAD_CHUNK = 200;

/**
 * Every row of the lessons in the range, every status (a row that stays still takes its day, NO TWIN), read together AFTER holdRowsForCarry has held them: what
 * a publication read lesson by lesson (two statements and a hold each) is read for all of them in two statements a chunk (g631 F2). A lesson with no row
 * in the range is in the map with none.
 */
export async function readRowsAhead(tx: PrismaClient, masterLessonIds: readonly string[], range: { from: string; to: string }): Promise<Map<string, AheadRow[]>> {
  const byLesson = new Map<string, AheadRow[]>(masterLessonIds.map((id) => [id, []]));
  const ids = [...byLesson.keys()];
  for (let at = 0; at < ids.length; at += AHEAD_CHUNK) {
    const rows = await tx.calendarLesson.findMany({
      where: {
        masterLessonId: { in: ids.slice(at, at + AHEAD_CHUNK) },
        date: { gte: new Date(`${range.from}T00:00:00.000Z`), lte: new Date(`${range.to}T00:00:00.000Z`) },
      },
      select: {
        id: true,
        masterLessonId: true,
        date: true,
        startsAt: true,
        status: true,
        roomId: true,
        note: true,
        teachers: { select: { teacherId: true, role: true } },
        _count: { select: { lessonLogs: true, attendanceRecords: true } },
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    for (const row of rows) {
      byLesson.get(row.masterLessonId!)!.push({
        id: row.id,
        date: row.date,
        startsAt: row.startsAt,
        roomId: row.roomId,
        note: row.note,
        teachers: row.teachers,
        _count: { lessonLogs: row._count.lessonLogs },
        reconcilable: row.status === 'SCHEDULED' && row._count.attendanceRecords === 0,
      });
    }
  }
  return byLesson;
}
