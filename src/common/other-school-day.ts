import { Prisma, type PrismaClient } from '@prisma/client';
import { zonedTimeToUtc } from './utils/time';

/**
 * A SHARED TEACHER'S TIMES AT ANOTHER SCHOOL OF THE HUVUDMAN, ON A DATE.
 *
 * What a single date's questions ask (a vikarie, a moved lesson, a free teacher, an invigilator): app.shared_teacher_day (20270421090000), one set of busy times
 * per teacher and other school, in this school's clock. The week's questions (Generera, the board, publication) go on asking app.shared_teacher_busy.
 *
 * NEVER WHY. A time is taken or it is not: a lesson that stands, one that is cancelled, one the teacher is replaced on and one they are away from answer the same,
 * and the database takes a moved lesson's old time away itself. Only the other school's name may be said of it.
 *
 * Answered to an administrator who reads Schemaläggning; to anybody else it is empty, so a read under a teacher's own claims tells nothing.
 */

/** A time a teacher is at another school, the walk between the schools on both sides, and that school's name. */
export interface ElsewhereSpan {
  start: number;
  end: number;
  school: string;
}

interface ElsewhereRow {
  date: string;
  teacher_id: string;
  school: string;
  start_time: Date;
  end_time: Date;
  travel_minutes: number | null;
}

const clock = (value: Date): string => value.toISOString().slice(11, 16);

/**
 * The spans of every shared teacher of the chosen school on the dates, by date and by this school's own teacher row. ONE statement however many dates; a school
 * that shares nobody gets an empty answer.
 */
export async function readElsewhere(
  tx: PrismaClient,
  dates: readonly string[],
  timezone: string,
): Promise<Map<string, Map<string, ElsewhereSpan[]>>> {
  const out = new Map<string, Map<string, ElsewhereSpan[]>>();
  if (dates.length === 0) return out;
  const rows =
    (await tx.$queryRaw<ElsewhereRow[]>(
      Prisma.sql`SELECT d::text AS date, t.teacher_id, s.name AS school, t.start_time, t.end_time, t.travel_minutes
                   FROM unnest(${[...dates]}::date[]) AS d
                  CROSS JOIN LATERAL app.shared_teacher_day(d) t
                   JOIN app.sibling_schools() s ON s.school_id = t.school_id`,
    )) ?? [];
  for (const row of rows) {
    if (!row?.teacher_id || !row.start_time) continue;
    const walk = Math.max(0, row.travel_minutes ?? 0) * 60_000;
    const byTeacher = out.get(row.date) ?? new Map<string, ElsewhereSpan[]>();
    out.set(row.date, byTeacher);
    byTeacher.set(row.teacher_id, [
      ...(byTeacher.get(row.teacher_id) ?? []),
      {
        start: zonedTimeToUtc(row.date, clock(row.start_time), timezone).getTime() - walk,
        end: zonedTimeToUtc(row.date, clock(row.end_time), timezone).getTime() + walk,
        school: row.school,
      },
    ]);
  }
  return out;
}

/** The names of the schools the spans are at, each once, in Swedish order, as one text. */
export function schoolNames(spans: readonly ElsewhereSpan[]): string {
  return [...new Set(spans.map((span) => span.school))].sort((a, b) => a.localeCompare(b, 'sv')).join(', ');
}
