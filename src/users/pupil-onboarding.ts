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
  /** Null when there is none, for a guardian with a protected identity and for an ended one. */
  phone: string | null;
  protectedIdentity?: true;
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
  /** The pupil is in one of the groups. */
  member: boolean;
  /** Few enough of the class are outside them for the ones who are to be asked about (pupil-gaps.ts). */
  asked: boolean;
}

export interface OnboardingYear {
  id: string;
  name: string;
  isActive: boolean;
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
    /** Skyddad identitet, where true. */
    protectedIdentity?: true;
  };
  /** The class the register holds for the pupil today, whichever läsår the page shows. */
  placement: OnboardingPlacement | null;
  /**
   * The first day and class of a pupil whose start is planned (a waiting START), who has no class until then; `overdue`
   * where the day has passed with the change unmade.
   */
  start: { date: string; classId: string; className: string; overdue?: true } | null;
  /** The läsår the halves, groups and divisions below are of; null in a school with none to show. */
  year: OnboardingYear | null;
  /** What the page may switch between: the active läsår, the one that follows it, and the class's own. */
  years: OnboardingYear[];
  /** The pupil's class in `year`: for a year not yet active, as its activation would leave them. */
  yearClass: GroupRef | null;
  /** The class lists of `year` cannot be counted yet: the year before it is not activated. */
  classListsRefused: boolean;
  guardians: OnboardingGuardian[];
  /** The halves of `yearClass`; empty where it has none. */
  halves: GroupRef[];
  halfId: string | null;
  /** The teaching groups of `year` the pupil is in, halves not among them. */
  groups: GroupRef[];
  divisions: OnboardingDivision[];
  /** The class's open consent lists on which the pupil has no answer and no request that waits. */
  consents: { listId: string; title: string }[];
}

export type RemainingRow =
  | { code: 'NO_CLASS'; area: 'PERSONAL' }
  /** No active guardian; `ended` when somebody who has left is still linked. */
  | { code: 'NO_GUARDIAN'; area: 'PERSONAL'; ended: boolean }
  | { code: 'NO_HALF'; area: 'PLANERING'; groups: string[] }
  /** A question, never an error: the class is divided and the pupil is in none of the groups. */
  | { code: 'PARALLEL_GROUP'; area: 'PLANERING'; key: string; groups: string[] }
  | { code: 'PUPIL_NOT_INVITED'; area: 'PERSONAL' }
  | { code: 'GUARDIAN_NOT_INVITED'; area: 'PERSONAL'; guardianId: string; name: string }
  | { code: 'CONSENT_NOT_ASKED'; area: 'DRIFT'; listId: string; title: string }
  /** A pupil of age answers for themself and is not asked: the answer is written down in Checklistor. */
  | { code: 'CONSENT_NOT_RECORDED'; area: 'DRIFT'; listId: string; title: string };

export interface PupilOnboarding extends OnboardingFacts {
  remaining: RemainingRow[];
}

/** A pupil who has left is asked for nothing. */
export function remainingOf(facts: OnboardingFacts): RemainingRow[] {
  const { pupil } = facts;
  if (!pupil.isActive) return [];
  const rows: RemainingRow[] = [];
  // A pupil with a planned start has the class they will begin in; one whose day has passed unmade has none.
  if (!facts.placement && (!facts.start || facts.start.overdue)) rows.push({ code: 'NO_CLASS', area: 'PERSONAL' });
  // A pupil of age needs none. One whose age the school does not know is asked for one.
  if (pupil.ofAge !== true && !facts.guardians.some((guardian) => guardian.isActive)) {
    rows.push({ code: 'NO_GUARDIAN', area: 'PERSONAL', ended: facts.guardians.length > 0 });
  }
  if (facts.halves.length > 0 && facts.halfId === null) {
    rows.push({ code: 'NO_HALF', area: 'PLANERING', groups: facts.halves.map((half) => half.name) });
  }
  for (const division of facts.divisions) {
    if (division.asked && !division.member) {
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
  const consent = pupil.ofAge === true ? 'CONSENT_NOT_RECORDED' : 'CONSENT_NOT_ASKED';
  for (const list of facts.consents) rows.push({ code: consent, area: 'DRIFT', listId: list.listId, title: list.title });
  return rows;
}
