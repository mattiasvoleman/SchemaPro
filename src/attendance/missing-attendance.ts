import { Prisma, type PrismaClient } from '@prisma/client';

/**
 * The lessons of a date that have ended and have no saved register, of the chosen school (app.lessons_without_attendance): it answers an administrator, with ids only, and
 * counts by Rapporteringsgrad's rule. The start page counts this list and the lesson page filters on it, so the number and the list are one read.
 */
export function readLessonsWithoutAttendance(db: PrismaClient, date: string) {
  return db.$queryRaw<Array<{ lesson_id: string }>>(Prisma.sql`SELECT lesson_id FROM app.lessons_without_attendance(${date}::date)`);
}
