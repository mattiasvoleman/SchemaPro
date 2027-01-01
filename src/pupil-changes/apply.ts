import type { PrismaClient, PupilChangeKind } from '@prisma/client';
import { assertPlaceable } from '../users/users.service';
import { readPlacementYears } from '../users/placement';
import {
  PUPIL_CHANGE_ALREADY_IN_CLASS,
  PUPIL_CHANGE_CLASS_GONE,
  PUPIL_CHANGE_CLASS_NOT_THIS_YEAR,
  PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL,
  PUPIL_CHANGE_START_HAS_A_CLASS,
  type PupilChangeRefusal,
} from './pupil-changes';

/** The pupil's row as the change finds it, locked by the caller. */
export interface PupilRow {
  role: string;
  isActive: boolean;
  studentGroupId: string | null;
}

export interface PlannedChange {
  studentId: string;
  kind: PupilChangeKind;
  studentGroupId: string | null;
}

/**
 * Makes one planned change on the pupil's row, through the rules of a hand change (users.service update): the same
 * placement rule, and the same write, so the database's triggers say what follows (the history, the SS12000 versions,
 * the halves, the calendar feeds, the plan itself marked done). A rule's no is returned, not thrown: the job keeps it on
 * the row, and "Gör nu" answers it to the person.
 *
 * The caller holds the school's people lock and the pupil's row, in that order (src/common/lock-order.ts). No class lock:
 * the sync identity has no UPDATE arm on StudentGroups, so FOR SHARE would lock nothing; the foreign key holds the class.
 */
export async function applyPupilChange(
  tx: PrismaClient,
  schoolId: string,
  change: PlannedChange,
  pupil: PupilRow | null,
): Promise<{ refused: PupilChangeRefusal } | { refused: null }> {
  if (!pupil || pupil.role !== 'STUDENT' || !pupil.isActive) return { refused: PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL };

  if (change.kind === 'END') {
    await tx.user.update({ where: { id: change.studentId }, data: { isActive: false } });
    return { refused: null };
  }

  const groupId = change.studentGroupId;
  const group = groupId ? await tx.studentGroup.findUnique({ where: { id: groupId }, select: { kind: true, academicYearId: true } }) : null;
  if (!groupId || !group || group.kind !== 'CLASS') return { refused: PUPIL_CHANGE_CLASS_GONE };
  // Dated changes are of the active läsår's classes; next year's is the läsårsskiftet's (and E4's placement).
  const years = await readPlacementYears(tx, schoolId);
  if (group.academicYearId !== years.activeId) return { refused: PUPIL_CHANGE_CLASS_NOT_THIS_YEAR };
  if (pupil.studentGroupId === groupId) return { refused: PUPIL_CHANGE_ALREADY_IN_CLASS };
  // A start is for a pupil in no class. One who has been placed by hand since (next year's class keeps the plan) is not moved.
  if (change.kind === 'START' && pupil.studentGroupId !== null) return { refused: PUPIL_CHANGE_START_HAS_A_CLASS };
  await assertPlaceable(tx, schoolId, groupId, pupil);
  await tx.user.update({ where: { id: change.studentId }, data: { studentGroupId: groupId } });
  return { refused: null };
}
