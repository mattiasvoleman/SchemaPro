import type { PrismaClient } from '@prisma/client';
import type { LessonTeachers } from '../calendar/lesson-teacher-rows';
import { outsideTheLesson, publishedTemplates } from './published-templates';

/** The lesson's teachers now, as published for each row's date, and whether that date is one no half of the lesson runs on; null for a row that is no published lesson's. */
export async function lessonTeachersNow(
  tx: PrismaClient,
  rows: ReadonlyArray<{ id: string; schoolId: string; date: Date; movedFromDate?: Date | null; masterLessonId: string | null; academicYearId: string }>,
): Promise<Map<string, (LessonTeachers & { outside: boolean }) | null>> {
  const byYear = new Map<string, Array<(typeof rows)[number]>>();
  for (const row of rows) {
    const of = byYear.get(row.academicYearId);
    if (of) of.push(row);
    else byYear.set(row.academicYearId, [row]);
  }
  const out = new Map<string, (LessonTeachers & { outside: boolean }) | null>();
  for (const [academicYearId, of] of byYear) {
    const templates = await publishedTemplates(tx, of[0]!.schoolId, academicYearId, of);
    for (const row of of) {
      const template = templates.get(row.id);
      out.set(row.id, template ? { teacherId: template.teacherId ?? null, coTeacherId: template.coTeacherId ?? null, outside: outsideTheLesson(template, row.date) } : null);
    }
  }
  return out;
}
