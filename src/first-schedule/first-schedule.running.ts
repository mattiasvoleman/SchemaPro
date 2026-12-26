import { ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { FIRST_SCHEDULE_RUNNING } from './first-schedule.codes';

/**
 * Whether a run of Lägg ett första schema of the year is going: active and inside its lease. A run whose process is gone holds nothing off once the lease has run out.
 * Asked by a start of Generera under the year's lock (a run's start takes it exclusively), so the two do not begin beside each other.
 */
export async function yearHasRunningFirstSchedule(tx: PrismaClient, academicYearId: string): Promise<boolean> {
  return (await tx.firstScheduleRun.count({ where: { academicYearId, status: { in: ['PENDING', 'RUNNING', 'STOPPING'] }, leaseUntil: { gt: new Date() } } })) > 0;
}

/**
 * Whether a run that is going stands on this version: the one it saved before its first write. *Ångra allt* restores it and *Fortsätt* keeps it, so it is not taken away
 * while the run lives (a run that has ended may lose it: *Ångra allt* is then not offered, and *Fortsätt* is refused).
 */
export async function versionHasRunningFirstSchedule(tx: PrismaClient, versionId: string): Promise<boolean> {
  return (await tx.firstScheduleRun.count({ where: { versionId, status: { in: ['PENDING', 'RUNNING', 'STOPPING'] }, leaseUntil: { gt: new Date() } } })) > 0;
}

export function firstScheduleRunning(): ConflictException {
  return new ConflictException({
    message: 'Lägg ett första schema pågår för läsåret och skriver i schemat. Vänta tills körningen är klar, eller stoppa den.',
    code: FIRST_SCHEDULE_RUNNING,
  });
}
