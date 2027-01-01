import type { PrismaClient } from '@prisma/client';
import type { Role } from '../auth/enums/role.enum';
import { readHomePupils, rostersOfYear } from '../year-rollover/projected-rosters';
import type { Named } from './intake';

/**
 * The pupils of the läsår after the active one, as its activation would leave them (projected-rosters.ts): next year's
 * intake, who are placed there already, and those the activation moves up. Read for *Vad kom in* alone, which shows the
 * prepared year on request; the active year's counts are read in intake.service.ts.
 */
export interface PreparedYearPupils {
  /** Each class of the year with its pupils after the activation; `isNew` for a class with no predecessor. */
  classSizes: { name: string; gradeLevel: number | null; pupils: number; isNew: boolean }[];
  /** Active pupils in a class of the year after the activation. */
  pupils: number;
  /** Pupils with a class now that the activation gives none in the year, graduates not counted. */
  withoutPlace: number;
  /** The classes the year's timplansposter reach no pupil of (as intake.service.ts's classesWithoutPosts). */
  classesWithoutPost: Named;
}

export async function readPreparedYear(tx: PrismaClient, viewer: { role: Role | string }, academicYearId: string): Promise<PreparedYearPupils> {
  const basis = await rostersOfYear(tx, viewer, academicYearId);
  const groups = await tx.studentGroup.findMany({
    where: { academicYearId },
    select: { id: true, name: true, kind: true, gradeLevel: true, halfOfId: true, predecessorId: true },
  });
  const classes = groups.filter((group) => group.kind === 'CLASS');
  const homes = classes.length === 0 ? [] : await readHomePupils(tx, basis, { role: 'STUDENT', isActive: true }, classes.map((group) => group.id));

  const inClass = new Map<string, number>();
  const classOf = new Map<string, string>();
  for (const pupil of homes) {
    if (pupil.studentGroupId === null) continue;
    inClass.set(pupil.studentGroupId, (inClass.get(pupil.studentGroupId) ?? 0) + 1);
    classOf.set(pupil.id, pupil.studentGroupId);
  }

  // A class is reached by a post of its own, of a half of it, or of a teaching group one of its pupils sits in.
  const posted = new Set(
    (await tx.teachingRequirement.findMany({ where: { academicYearId }, select: { studentGroupId: true } })).map((row) => row.studentGroupId),
  );
  const reached = new Set(posted);
  for (const group of groups) if (group.halfOfId && posted.has(group.id)) reached.add(group.halfOfId);
  const taught = groups.filter((group) => group.kind === 'TEACHING_GROUP' && posted.has(group.id)).map((group) => group.id);
  if (taught.length > 0) {
    for (const member of await tx.studentGroupMember.findMany({ where: { studentGroupId: { in: taught } }, select: { studentId: true } })) {
      const home = classOf.get(member.studentId);
      if (home) reached.add(home);
    }
  }
  const without = classes.filter((group) => !reached.has(group.id)).map((group) => group.name);

  return {
    classSizes: classes.map((group) => ({
      name: group.name,
      gradeLevel: group.gradeLevel,
      pupils: inClass.get(group.id) ?? 0,
      isNew: group.predecessorId === null,
    })),
    pupils: classOf.size,
    withoutPlace: basis.kind === 'PROJECTED' ? basis.counts.unplaced : 0,
    classesWithoutPost: { count: without.length, names: without },
  };
}
