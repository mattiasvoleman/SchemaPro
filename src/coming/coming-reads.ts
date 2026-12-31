import { Prisma, type PrismaClient } from '@prisma/client';
import { localDateOf } from '../cover/cover-context';

/**
 * PLANNED EXAMS as far as they are laid, for whoever asks: app.coming_exams (20270419090000) answers name, subject, group, date and clock and no person, for an exam with a sitting whose
 * booking is approved, in an activity that stands. Never a window, never a proposal. Staff get the school's groups, a family its pupils'. The administrators' tables stay closed.
 */

/** The longest range the gateway asks the function for: a school year. */
export const COMING_MAX_DAYS = 366;

export interface LaidExam {
  examId: string;
  groupIds: string[];
  subjectId: string;
  name: string;
  date: string;
  start: string;
  end: string;
}

interface Row {
  examId: string;
  studentGroupId: string;
  subjectId: string;
  name: string;
  date: string;
  start: string;
  end: string;
}

/** One row per exam with its groups, in date, clock and name order. `from` and `to` are real days, at most COMING_MAX_DAYS apart. */
export async function laidExams(tx: PrismaClient, from: string, to: string): Promise<LaidExam[]> {
  const rows =
    (await tx.$queryRaw<Row[]>(Prisma.sql`
      SELECT "examId"::text AS "examId", "studentGroupId"::text AS "studentGroupId", "subjectId"::text AS "subjectId", "name",
             to_char("date", 'YYYY-MM-DD') AS "date", to_char("startTime", 'HH24:MI') AS "start", to_char("endTime", 'HH24:MI') AS "end"
        FROM app.coming_exams(${from}::date, ${to}::date)
       ORDER BY "date", "startTime", "name", "examId", "studentGroupId"`)) ?? [];
  const byExam = new Map<string, LaidExam>();
  for (const { studentGroupId, ...row } of rows) {
    const exam = byExam.get(row.examId);
    if (exam) exam.groupIds.push(studentGroupId);
    else byExam.set(row.examId, { ...row, groupIds: [studentGroupId] });
  }
  return [...byExam.values()];
}

/** The school's today, on the database's clock (app.school_today()). */
export async function schoolToday(tx: PrismaClient, timezone: string): Promise<string> {
  const rows = await tx.$queryRaw<{ today: string }[]>`SELECT app.school_today()::text AS today`;
  return rows?.[0]?.today ?? localDateOf(new Date(), timezone);
}
