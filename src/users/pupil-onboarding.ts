/**
 * Ny elev: what is left to do for one pupil, said from what the school's rows hold and nothing else. PURE: the service
 * reads, this judges. No row is kept of it: a row is there while its cause is, and goes when somebody has done it,
 * whoever that was.
 *
 * `area` is who does it (src/auth/admin-areas.ts); the page says it to somebody whose profile does not write there.
 */

import type { GroupRef } from './pupil-gaps';

export interface OnboardingGuardian {
  linkId: string;
  guardianId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  invitedAt: string | null;
  isActive: boolean;
}

export interface OnboardingPlacement {
  classId: string;
  className: string;
  academicYearId: string;
  academicYearName: string;
  /** Whether the class's läsår is the active one. */
  isActive: boolean;
  /** The year's first day while the pupil has not started in it; null from that day on. */
  starts: string | null;
}

export interface OnboardingDivision {
  key: string;
  groups: GroupRef[];
  /** The pupil is in a group of the block or subject. */
  member: boolean;
}

export interface OnboardingFacts {
  pupil: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    isActive: boolean;
    invitedAt: string | null;
    adultFrom: string | null;
    /** Null where no day of age is set: the school does not know. */
    ofAge: boolean | null;
  };
  placement: OnboardingPlacement | null;
  /** The läsår whose teaching groups the pupil goes in: the class's, or the active one for a pupil with no class. */
  groupYearId: string | null;
  guardians: OnboardingGuardian[];
  /** The halves of the pupil's class; empty where it has none. */
  halves: GroupRef[];
  halfId: string | null;
  /** The teaching groups of the class's year the pupil is in, halves not among them. */
  groups: GroupRef[];
  divisions: OnboardingDivision[];
  /** The class's open consent lists on which the pupil has no answer and no request that waits. */
  consents: { listId: string; title: string }[];
}

export type RemainingRow =
  | { code: 'NO_CLASS'; area: 'PERSONAL' }
  | { code: 'NO_GUARDIAN'; area: 'PERSONAL' }
  | { code: 'NO_HALF'; area: 'PLANERING'; groups: string[] }
  /** A question, never an error: the class is divided and the pupil is in none of the groups. */
  | { code: 'PARALLEL_GROUP'; area: 'PLANERING'; key: string; groups: string[] }
  | { code: 'PUPIL_NOT_INVITED'; area: 'PERSONAL' }
  | { code: 'GUARDIAN_NOT_INVITED'; area: 'PERSONAL'; guardianId: string; name: string }
  | { code: 'CONSENT_NOT_ASKED'; area: 'DRIFT'; listId: string; title: string };

export interface PupilOnboarding extends OnboardingFacts {
  remaining: RemainingRow[];
}

/** A pupil who has left is asked for nothing. */
export function remainingOf(facts: OnboardingFacts): RemainingRow[] {
  const { pupil } = facts;
  if (!pupil.isActive) return [];
  const rows: RemainingRow[] = [];
  if (!facts.placement) rows.push({ code: 'NO_CLASS', area: 'PERSONAL' });
  // A pupil of age needs none. One whose age the school does not know is asked for one.
  if (pupil.ofAge !== true && facts.guardians.length === 0) rows.push({ code: 'NO_GUARDIAN', area: 'PERSONAL' });
  if (facts.halves.length > 0 && facts.halfId === null) {
    rows.push({ code: 'NO_HALF', area: 'PLANERING', groups: facts.halves.map((half) => half.name) });
  }
  for (const division of facts.divisions) {
    if (!division.member) {
      rows.push({ code: 'PARALLEL_GROUP', area: 'PLANERING', key: division.key, groups: division.groups.map((group) => group.name) });
    }
  }
  if (pupil.email !== null && pupil.invitedAt === null) rows.push({ code: 'PUPIL_NOT_INVITED', area: 'PERSONAL' });
  for (const guardian of facts.guardians) {
    if (guardian.isActive && guardian.email !== null && guardian.invitedAt === null) {
      rows.push({
        code: 'GUARDIAN_NOT_INVITED',
        area: 'PERSONAL',
        guardianId: guardian.guardianId,
        name: `${guardian.firstName} ${guardian.lastName}`,
      });
    }
  }
  for (const list of facts.consents) rows.push({ code: 'CONSENT_NOT_ASKED', area: 'DRIFT', listId: list.listId, title: list.title });
  return rows;
}
