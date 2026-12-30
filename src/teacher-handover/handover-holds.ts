import type { PrismaClient } from '@prisma/client';
import { WRITTEN_KINDS } from './handover-plan';

/**
 * Of those taken off a pass, who a handover that stands gives it. A handover writes the passes by their own date (from the date they are the successor's, before it the leaving
 * teacher's), while the lesson of the grundschema may have the other of the two: it ended before the date and an occasion was moved past it, or it changed whole and one was moved
 * before it (teacher-handover.step.ts). Stands: *Ångra allt* has not begun, and something was written. `pairs`: who was taken off, and who the lesson has in that place now.
 * One statement, and none where there is nobody to ask about.
 */
export async function heldByHandover(
  tx: PrismaClient,
  pass: { schoolId: string; academicYearId: string; date: Date },
  pairs: ReadonlyArray<{ removed: string; holder: string }>,
): Promise<ReadonlySet<string>> {
  const held = new Set<string>();
  if (pairs.length === 0) return held;
  const runs =
    (await tx.teacherHandover.findMany({
      where: {
        schoolId: pass.schoolId,
        academicYearId: pass.academicYearId,
        undoStartedAt: null,
        items: { some: { kind: { in: [...WRITTEN_KINDS] } } },
        OR: pairs.flatMap(({ removed, holder }) => [
          { fromTeacherId: removed, toTeacherId: holder },
          { fromTeacherId: holder, toTeacherId: removed },
        ]),
      },
      select: { fromTeacherId: true, toTeacherId: true, fromDate: true },
      orderBy: [{ fromDate: 'asc' }, { createdAt: 'asc' }],
    })) ?? [];
  for (const { removed, holder } of pairs) {
    const between = runs.filter((run) => [run.fromTeacherId, run.toTeacherId].every((id) => id === removed || id === holder));
    if (between.length === 0) continue;
    // The latest that has its date behind the pass says whose it is; before them all, it is whom the first one took it from.
    const latest = between.filter((run) => run.fromDate.getTime() <= pass.date.getTime()).at(-1);
    if ((latest ? latest.toTeacherId : between[0]!.fromTeacherId) === removed) held.add(removed);
  }
  return held;
}
