import type { PrismaClient } from '@prisma/client';
import { publishedTemplates } from '../publication/published-templates';
import { publishModeOf } from '../publication/publish-mode';
import { publicationMoves, type DatedRow } from './teacher-handover.rows';

/**
 * The rows of these that the next publication moves the leaving teacher off (publicationMoves), each asked of the publication that holds on its own date. Asked by
 * Pröva, which counts, and by the job, which writes, of the rows whose lesson the draft does not give the leaving teacher. A school in Direkt has no such row: what
 * its grundschema says is what is published.
 */
export async function rowsAwaitingPublication(
  tx: PrismaClient,
  school: { schoolId: string; academicYearId: string },
  fromId: string,
  rows: ReadonlyArray<Pick<DatedRow, 'id' | 'date' | 'masterLessonId' | 'teachers'>>,
): Promise<Set<string>> {
  if (rows.length === 0 || (await publishModeOf(tx, school.schoolId)) === 'DIRECT') return new Set();
  const published = await publishedTemplates(tx, school.schoolId, school.academicYearId, rows);
  return new Set(rows.filter((row) => publicationMoves(row.teachers, published.get(row.id) ?? null, fromId)).map((row) => row.id));
}
