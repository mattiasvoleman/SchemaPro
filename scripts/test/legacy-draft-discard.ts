/**
 * Kasta utkast as it was before the set statements (E9): a copy of the part of `DraftService.discard` that puts the published snapshot's lessons back, from the first
 * `deleteMany` to the relink, KEPT so that `probe-kasta-utkast.ts` can run it and the new `putPublishedMastersBack` on the same worlds and compare the tables. It sends an
 * upsert, two deletes and up to two inserts for each lesson and an UPDATE for each recorded calendar row: the statements the new one replaces. Not used by the product.
 */
import type { PrismaClient } from '@prisma/client';
import { exemptionsOf, keepExemptions } from '../../src/calendar/lesson-exemption';
import type { PublishedMaster } from '../../src/publication/published-grundschema';

export async function putPublishedMastersBackLegacy(
  tx: PrismaClient,
  input: { schoolId: string; academicYearId: string; published: readonly PublishedMaster[] },
): Promise<{ removed: number }> {
  const { schoolId, academicYearId, published } = input;
  const keep = new Set(published.map((row) => row.id));
  // The draft's own lessons go; they were never published, so the
  // trigger finds no published row of theirs to record.
  const { count: removed } = await tx.masterLesson.deleteMany({
    where: { academicYearId, id: { notIn: [...keep] } },
  });
  // A row put back across a changed time keeps its exemption only when the writer says so (MasterLessons_exemption_ends).
  await keepExemptions(tx);
  for (const row of published) {
    const data = {
      subjectId: row.subjectId,
      studentGroupId: row.studentGroupId,
      teacherId: row.teacherId,
      coTeacherId: row.coTeacherId,
      roomId: row.roomId,
      dayOfWeek: row.dayOfWeek,
      startTime: row.startTime,
      endTime: row.endTime,
      isLocked: row.isLocked,
      isGenerated: row.isGenerated,
      // Förlagda poster: a placed lesson comes back as one, so the next
      // Generera replaces it rather than meeting it beside its
      // förläggning (review of #293, MEDEL-2).
      fromPlacement: row.fromPlacement ?? false,
      // Undantag med flit: as it was published, and [] where it was none, so a draft's exemption does not outlive the discard.
      exemptFrom: exemptionsOf(row.exemptFrom),
      isParked: row.isParked,
      recurrence: row.recurrence,
      startDate: row.startDate,
      endDate: row.endDate,
    };
    await tx.masterLesson.upsert({
      where: { id: row.id },
      create: { id: row.id, schoolId, academicYearId, ...data },
      update: data,
    });
    await tx.masterLessonGroup.deleteMany({ where: { masterLessonId: row.id } });
    await tx.masterLessonStudent.deleteMany({ where: { masterLessonId: row.id } });
    if (row.extraGroups.length > 0) {
      await tx.masterLessonGroup.createMany({
        data: row.extraGroups.map((entry) => ({ schoolId, masterLessonId: row.id, studentGroupId: entry.studentGroupId })),
      });
    }
    if (row.participants.length > 0) {
      await tx.masterLessonStudent.createMany({
        data: row.participants.map((entry) => ({ schoolId, masterLessonId: row.id, studentId: entry.studentId })),
      });
    }
  }
  // A deleted lesson is back under its own id: its published rows are
  // its own again, and nothing is pending for it.
  const relink = await tx.publicationPendingRemoval.findMany({
    where: { academicYearId, masterLessonId: { in: [...keep] } },
    select: { calendarLessonId: true, masterLessonId: true },
  });
  for (const row of relink) {
    await tx.calendarLesson.update({ where: { id: row.calendarLessonId }, data: { masterLessonId: row.masterLessonId } });
  }
  if (relink.length > 0) {
    await tx.publicationPendingRemoval.deleteMany({
      where: { calendarLessonId: { in: relink.map((row) => row.calendarLessonId) } },
    });
  }
  return { removed };
}
