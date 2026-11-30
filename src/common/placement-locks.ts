import type { PrismaClient } from '@prisma/client';

/*
 * FÖRLÄGGNINGAR SOM LÅS, LÄSTA LIKA (g557 L-1 och L-7).
 *
 * A förläggning (a row of TeachingRequirementPlacements) is a lock to the engine when it names a room: Generera sends it as a fixed lesson. Without a room it is a pinned lesson, which the
 * engine places itself, and a block's förläggning is always a pin. The lesson Generera writes from the row stands in the grundschema, locked and marked `fromPlacement`, until the next
 * Generera writes it again. If the row is taken away or moved, the lesson stays behind: a PHANTOM, which the engine reads no lock of (it is deleted with the draft, and not sent).
 *
 * Three roads read the locks the engine will be given: the world in memory (swaps/swap-snapshot.ts), the database read of the judge (calendar/lunch-break-reads.ts) and the engine's own
 * request (optimization-proxy.service.ts, from the rows). They said three things: the world counted every locked lesson written from a förläggning, the database read the ones with a room,
 * and the engine the rows. All three now say what the rows say: a lesson written from a förläggning is a lock when a row with a room stands behind it, and a phantom otherwise.
 */

/** The key a row and the lesson written from it share: the post's class and subject, the weekday and the start. */
export const placementKey = (studentGroupId: string, subjectId: string, dayOfWeek: number, startMinutes: number): string => `${studentGroupId}|${subjectId}|${dayOfWeek}|${startMinutes}`;

const minutesOf = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();

/** The keys of the förläggningar of a year that name a room (the ones that are locks), for one weekday or for all. */
export async function placementLockKeys(tx: PrismaClient, academicYearId: string, dayOfWeek?: number): Promise<Set<string>> {
  const rows = await tx.teachingRequirementPlacement.findMany({
    where: { requirement: { academicYearId }, roomId: { not: null }, ...(dayOfWeek !== undefined ? { dayOfWeek } : {}) },
    select: { dayOfWeek: true, startTime: true, requirement: { select: { studentGroupId: true, subjectId: true } } },
  });
  return new Set(rows.map((row) => placementKey(row.requirement.studentGroupId, row.requirement.subjectId, row.dayOfWeek, minutesOf(row.startTime))));
}
