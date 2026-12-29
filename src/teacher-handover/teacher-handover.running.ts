import { ConflictException } from '@nestjs/common';
import type { PrismaClient, TeacherHandoverStatus } from '@prisma/client';
import { TEACHER_HANDOVER_ACTIVE } from '../common/problems';
import { lockYearForGrundschemaEdit } from '../optimization/regeneration-lock';

/** A run that is going, or about to. */
export const HANDOVER_ACTIVE: TeacherHandoverStatus[] = ['PENDING', 'RUNNING', 'STOPPING', 'UNDOING'];

/**
 * Whether a handover of the year is going: active and inside its lease. A run whose process is gone holds nothing off once the lease has run out, so a school is never
 * locked for longer than to the next sweep. Asked by every writer of the year's posts, lessons or calendar beside which a run would leave half of the year changed
 * (beslut 5): Generera, Lägg ett första schema, the candidates and their Verkställ, a restore of a version, the tjänsteförslag's Verkställ, a publication, a change
 * of publication mode, the copy of the year into the next, the schedule import, the post import, the term split, *Skriv in förläggningar* and *Ta in* on the board. Hand edits are not refused: a step reads again under the locks.
 */
export async function yearHasRunningHandover(tx: PrismaClient, academicYearId: string): Promise<boolean> {
  return (await tx.teacherHandover.count({ where: { academicYearId, status: { in: HANDOVER_ACTIVE }, leaseUntil: { gt: new Date() } } })) > 0;
}

/** Whether a run that is going anywhere in the school stands: asked by a change of publication mode, which is the school's and not a year's. */
export async function schoolHasRunningHandover(tx: PrismaClient): Promise<boolean> {
  return (await tx.teacherHandover.count({ where: { status: { in: HANDOVER_ACTIVE }, leaseUntil: { gt: new Date() } } })) > 0;
}

/** Whether a run that is going stands on this version: *Före överlämningen* is not taken away while the run lives. */
export async function versionHasRunningHandover(tx: PrismaClient, versionId: string): Promise<boolean> {
  return (await tx.teacherHandover.count({ where: { versionId, status: { in: HANDOVER_ACTIVE }, leaseUntil: { gt: new Date() } } })) > 0;
}

/**
 * For a write of a whole year that holds no claim of the year yet: takes the shared one, which a start and every step take alone, and then asks. None begins and no step
 * writes beside the asker until it commits. Taken before any row is locked, as a hand edit takes it. The caller has read that the year is the school's own.
 */
export async function refuseWhileHandoverRuns(tx: PrismaClient, academicYearId: string): Promise<void> {
  await lockYearForGrundschemaEdit(tx, academicYearId);
  if (await yearHasRunningHandover(tx, academicYearId)) throw teacherHandoverRunning();
}

export function teacherHandoverRunning(): ConflictException {
  return new ConflictException({
    message: 'En överlämning mellan två lärare pågår och skriver i läsårets poster, schema och kalender. Vänta tills den är klar, eller stoppa den.',
    code: TEACHER_HANDOVER_ACTIVE,
  });
}
