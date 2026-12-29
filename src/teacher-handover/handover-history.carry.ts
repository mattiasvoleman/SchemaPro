import type { PrismaClient } from '@prisma/client';

/*
 * A POST REPLACED BY OTHERS TAKES ITS HISTORY WITH IT. "Dela terminsvis i halvklass" removes the class's post and makes posts on its halves, and a removed
 * post takes its rows of "TeacherHandoverPosts" with it (ON DELETE CASCADE): the weeks before a handover's date would be charged to the successor. So the rows
 * are read before the post is removed and written again on the posts that carry it on, under the same handover and in the same order.
 */

/** The post's history as it is written back. Read with the post's row locked, so that no handover adds a row behind the read. */
export function readHistoryToCarry(tx: PrismaClient, requirementId: string) {
  return tx.teacherHandoverPost.findMany({
    where: { requirementId },
    select: {
      schoolId: true,
      handoverId: true,
      fromDate: true,
      fromTeacherId: true,
      toTeacherId: true,
      beforeTeacherId: true,
      beforeCoTeacherId: true,
      createdAt: true,
      shares: { select: { teacherId: true, lessons: true, minutes: true } },
    },
    orderBy: [{ fromDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
}

export type CarriedHistory = Awaited<ReturnType<typeof readHistoryToCarry>>;

export async function writeCarriedHistory(tx: PrismaClient, history: CarriedHistory, requirementIds: readonly string[]): Promise<void> {
  for (const requirementId of requirementIds) {
    for (const { shares, ...row } of history) {
      await tx.teacherHandoverPost.create({ data: { ...row, requirementId, ...(shares.length > 0 ? { shares: { create: shares } } : {}) } });
    }
  }
}
