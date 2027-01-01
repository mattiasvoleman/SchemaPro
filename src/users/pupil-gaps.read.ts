import type { PrismaClient } from '@prisma/client';
import type { Role } from '../auth/enums/role.enum';
import { readHomeClassesOf, readHomePupils, rostersOfYear, type RosterBasis } from '../year-rollover/projected-rosters';
import { divisionsOf, type Division, type GroupRef, type TeachingGroupFacts } from './pupil-gaps';

/** One class of a läsår with what its pupils are asked about: its halves and the divisions of it. */
export interface ClassGaps {
  id: string;
  name: string;
  /** The class's active pupils; for a läsår not yet active, as its activation would leave them (projected-rosters.ts). */
  pupilIds: string[];
  halves: (GroupRef & { memberIds: ReadonlySet<string> })[];
  divisions: Division[];
}

const byName = new Intl.Collator('sv', { numeric: true });

/**
 * The class of `academicYearId` one pupil is in as `basis` has it: for a year not yet active, the class its activation
 * would leave them in (projected-rosters.ts). Null for none.
 */
export async function readClassInYear(
  tx: PrismaClient,
  basis: RosterBasis,
  academicYearId: string,
  studentId: string,
): Promise<GroupRef | null> {
  const [home] = await readHomeClassesOf(tx, basis, [studentId]);
  if (!home?.studentGroupId) return null;
  return tx.studentGroup.findFirst({ where: { id: home.studentGroupId, academicYearId, kind: 'CLASS' }, select: { id: true, name: true } });
}

/** The classes of `academicYearId`, or the ones `classIds` names, read in the caller's transaction and under its row security. */
export async function readClassGaps(
  tx: PrismaClient,
  viewer: { role: Role | string },
  academicYearId: string,
  classIds?: readonly string[],
  /** The year's roster basis where the caller has read it already. */
  known?: RosterBasis,
): Promise<ClassGaps[]> {
  const classes = await tx.studentGroup.findMany({
    where: { academicYearId, kind: 'CLASS', ...(classIds ? { id: { in: [...classIds] } } : {}) },
    select: { id: true, name: true, halves: { select: { id: true, name: true } } },
  });
  if (classes.length === 0) return [];
  const teaching = await tx.studentGroup.findMany({
    where: { academicYearId, kind: 'TEACHING_GROUP', halfOfId: null },
    select: { id: true, name: true, replacesSubjectId: true },
  });
  // No class with halves and fewer than two groups: nothing to ask, and no pupil is read.
  if (teaching.length < 2 && classes.every((group) => group.halves.length === 0)) return [];
  const basis = known ?? (await rostersOfYear(tx, viewer, academicYearId));
  const pupils = await readHomePupils(tx, basis, { role: 'STUDENT', isActive: true }, classes.map((group) => group.id));
  const posts =
    teaching.length === 0
      ? []
      : await tx.teachingRequirement.findMany({
          where: { academicYearId, studentGroupId: { in: teaching.map((group) => group.id) } },
          select: { studentGroupId: true, blockId: true, subjectId: true },
        });
  const asked = [...teaching.map((group) => group.id), ...classes.flatMap((group) => group.halves.map((half) => half.id))];
  const members =
    asked.length === 0
      ? []
      : await tx.studentGroupMember.findMany({ where: { studentGroupId: { in: asked } }, select: { studentGroupId: true, studentId: true } });

  const memberIds = new Map<string, Set<string>>();
  for (const row of members) {
    const ids = memberIds.get(row.studentGroupId) ?? new Set<string>();
    memberIds.set(row.studentGroupId, ids.add(row.studentId));
  }
  const facts: TeachingGroupFacts[] = teaching.map((group) => {
    const own = posts.filter((post) => post.studentGroupId === group.id);
    return {
      id: group.id,
      name: group.name,
      blockIds: own.flatMap((post) => (post.blockId === null ? [] : [post.blockId])),
      subjectIds: own.map((post) => post.subjectId),
      replaces: group.replacesSubjectId != null,
      memberIds: memberIds.get(group.id) ?? new Set(),
    };
  });

  return classes.map((group) => {
    const pupilIds = pupils.filter((pupil) => pupil.studentGroupId === group.id).map((pupil) => pupil.id);
    return {
      id: group.id,
      name: group.name,
      pupilIds,
      halves: group.halves
        .map((half) => ({ id: half.id, name: half.name, memberIds: memberIds.get(half.id) ?? new Set<string>() }))
        .sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1)),
      divisions: divisionsOf(pupilIds, facts),
    };
  });
}

/** The pupils of `gaps` in none of their class's halves, where it has them. */
export function pupilsWithoutHalf(gaps: readonly ClassGaps[]): string[] {
  return gaps.flatMap((group) =>
    group.halves.length === 0 ? [] : group.pupilIds.filter((id) => !group.halves.some((half) => half.memberIds.has(id))),
  );
}

/** The pupils of `gaps` that some division of their class asks about, each once. */
export function pupilsOutsideDivisions(gaps: readonly ClassGaps[]): string[] {
  return gaps.flatMap((group) => group.pupilIds.filter((id) => group.divisions.some((division) => division.asked && !division.covered.has(id))));
}
