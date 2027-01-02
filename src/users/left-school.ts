/**
 * Who has left school and is still active (D5): the pupils an activation left
 * with no class because their chain of classes ended at the school's last
 * grade (activation-plan.ts calls them graduates), found again afterwards.
 * Nothing records the label, so it is read off the class history: the pupil's
 * latest segment.
 *
 * A pupil is named here when all of this holds, and not otherwise:
 *
 *   - active, and in no class now (a pupil who goes a year again has one),
 *     with no start still planned;
 *   - the latest segment is in a läsår the active one was rolled from, and it
 *     held to that läsår's last day (a pupil taken out of a class in the
 *     middle of a year lacks one for another reason);
 *   - from that class the successor links do not reach the active läsår, and
 *     the class they break at is at or above the next year's graduating grade,
 *     which is exactly what the activation counts as a graduate. A class that
 *     has since been deleted is judged by the grade the segment kept.
 */
import type { Prisma } from '@prisma/client';
import { toDateString } from '../calendar/publish-days';
import {
  chainOf,
  followSuccessors,
  graduatesFrom,
  yearsAfter,
  type ActivationYear,
} from '../year-rollover/activation-plan';
import { plannedStartFrom } from './placement';

/** The pupils who left at one läsår's end and are still active. */
export interface LeftSchoolYear {
  academicYearId: string;
  name: string;
  /** The läsår's last day, YYYY-MM-DD. */
  endDate: string;
  studentIds: string[];
  /** Those of them the elevregister knows (SS12000): its sync does not make them active again. */
  registerIds: string[];
}

export interface WalkedGroup {
  id: string;
  academicYearId: string;
  gradeLevel: number | null;
  predecessorId: string | null;
}

export interface LatestSegment {
  academicYearId: string;
  /** Null when the class was deleted. */
  studentGroupId: string | null;
  gradeLevel: number | null;
  /** Exclusive, YYYY-MM-DD; null is the class the pupil is in. */
  validTo: string | null;
}

export interface CandidatePupil {
  id: string;
  fromRegister: boolean;
  latest: LatestSegment;
}

/** Pure: the rule above over what {@link readWhoLeft} read. Latest läsår first, ids sorted. */
export function whoLeft(
  years: readonly ActivationYear[],
  groups: readonly WalkedGroup[],
  pupils: readonly CandidatePupil[],
): LeftSchoolYear[] {
  const active = years.find((year) => year.isActive);
  if (!active) return [];
  const chain = chainOf(years, active.id);
  const yearById = new Map(chain.map((year) => [year.id, year]));
  const nextYearOf = yearsAfter(years, active.id);
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const successorOf = new Map<string, WalkedGroup>();
  for (const group of groups) {
    if (group.predecessorId) successorOf.set(group.predecessorId, group);
  }

  const byYear = new Map<string, LeftSchoolYear>();
  for (const pupil of pupils) {
    const { latest } = pupil;
    const year = yearById.get(latest.academicYearId);
    // The segment is exclusive at its end: one that held to the last day ends after it.
    if (!year || latest.validTo === null || latest.validTo <= year.endDate) continue;
    const home = latest.studentGroupId ? groupById.get(latest.studentGroupId) : undefined;
    let breaksAt: { academicYearId: string; gradeLevel: number | null } = latest;
    if (home) {
      const reached = followSuccessors(successorOf, home, active.id);
      if (reached.academicYearId === active.id) continue;
      breaksAt = reached;
    }
    if (!graduatesFrom(breaksAt.gradeLevel, nextYearOf.get(breaksAt.academicYearId)?.graduatingGradeLevel ?? null)) continue;
    let listed = byYear.get(year.id);
    if (!listed) {
      listed = { academicYearId: year.id, name: year.name, endDate: year.endDate, studentIds: [], registerIds: [] };
      byYear.set(year.id, listed);
    }
    listed.studentIds.push(pupil.id);
    if (pupil.fromRegister) listed.registerIds.push(pupil.id);
  }
  const startOf = new Map(chain.map((year) => [year.id, year.startDate]));
  return [...byYear.values()]
    .map((listed) => ({ ...listed, studentIds: listed.studentIds.sort(), registerIds: listed.registerIds.sort() }))
    .sort((a, b) => (startOf.get(a.academicYearId)! < startOf.get(b.academicYearId)! ? 1 : -1));
}

/** {@link whoLeft} over the school's rows, in the caller's transaction. `today` is the school's day: a start planned before it counts no more. */
export async function readWhoLeft(tx: Prisma.TransactionClient, schoolId: string, today: Date): Promise<LeftSchoolYear[]> {
  const rows = await tx.academicYear.findMany({
    where: { schoolId },
    select: {
      id: true,
      name: true,
      startDate: true,
      endDate: true,
      isActive: true,
      predecessorId: true,
      graduatingGradeLevel: true,
    },
  });
  const years = rows.map((year) => ({ ...year, startDate: toDateString(year.startDate), endDate: toDateString(year.endDate) }));
  const active = years.find((year) => year.isActive);
  const chain = active ? chainOf(years, active.id) : [];
  if (!active || chain.length === 0) return [];
  const chainIds = chain.map((year) => year.id);
  const groups = await tx.studentGroup.findMany({
    where: { schoolId, academicYearId: { in: [active.id, ...chainIds] } },
    select: { id: true, academicYearId: true, gradeLevel: true, predecessorId: true },
  });
  const pupils = await tx.user.findMany({
    where: {
      schoolId,
      role: 'STUDENT',
      isActive: true,
      studentGroupId: null,
      pseudonymisedAt: null,
      enrollments: { some: { academicYearId: { in: chainIds } } },
      NOT: { pupilChanges: { some: plannedStartFrom(today) } },
    },
    select: {
      id: true,
      ss12000Id: true,
      enrollments: {
        orderBy: [{ validFrom: 'desc' }],
        take: 1,
        select: { academicYearId: true, studentGroupId: true, gradeLevel: true, validTo: true },
      },
    },
  });
  return whoLeft(
    years,
    groups,
    pupils.flatMap((pupil) => {
      const latest = pupil.enrollments[0];
      if (!latest) return [];
      return [
        {
          id: pupil.id,
          fromRegister: pupil.ss12000Id !== null,
          latest: { ...latest, validTo: latest.validTo ? toDateString(latest.validTo) : null },
        },
      ];
    }),
  );
}
