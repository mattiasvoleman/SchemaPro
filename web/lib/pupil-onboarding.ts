/**
 * Ny elev, as the page sees it: the gateway's answer (src/users/pupil-onboarding.ts) and the few things the page works out
 * from it: which section a row is mended in, and what changed between two reads, which is what is read out after a save.
 *
 * A module of its own and not lib/queries.ts, which is in every route's chunk (bundle-gate-measurement): the page alone loads it.
 */

export interface GroupRef {
  id: string;
  name: string;
}

export interface OnboardingGuardian {
  linkId: string;
  guardianId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  /** Null when there is none, and for a guardian with a protected identity. */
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
  isActive: boolean;
  /** The year's first day while the pupil has not started in it; null from that day on. */
  starts: string | null;
}

export interface OnboardingDivision {
  key: string;
  groups: GroupRef[];
  /** The pupil is in one of the groups. */
  member: boolean;
  /** Few enough of the class are outside them for the page to ask about the ones who are (src/users/pupil-gaps.ts). */
  asked: boolean;
}

export interface OnboardingYear {
  id: string;
  name: string;
  isActive: boolean;
}

export type RemainingRow =
  | { code: "NO_CLASS"; area: "PERSONAL" }
  /** No active guardian; `ended` when somebody who has left is still linked. */
  | { code: "NO_GUARDIAN"; area: "PERSONAL"; ended: boolean }
  | { code: "NO_HALF"; area: "PLANERING"; groups: string[] }
  | { code: "PARALLEL_GROUP"; area: "PLANERING"; key: string; groups: string[] }
  | { code: "PUPIL_NOT_INVITED"; area: "PERSONAL" }
  | { code: "GUARDIAN_NOT_INVITED"; area: "PERSONAL"; guardianId: string; name: string }
  | { code: "CONSENT_NOT_ASKED"; area: "DRIFT"; listId: string; title: string }
  /** A pupil of age is not asked: the answer they give is written down in Checklistor. */
  | { code: "CONSENT_NOT_RECORDED"; area: "DRIFT"; listId: string; title: string };

export interface PupilOnboarding {
  pupil: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    isActive: boolean;
    invitedAt: string | null;
    adultFrom: string | null;
    ofAge: boolean | null;
    /** Skyddad identitet. */
    protectedIdentity?: true;
  };
  /** The class the register holds for the pupil today, whichever läsår the page shows. */
  placement: OnboardingPlacement | null;
  /** The first day and class of a pupil whose start is planned, who has no class until then; `overdue` where the day has passed unmade. */
  start?: { date: string; classId: string; className: string; overdue?: boolean } | null;
  /** The läsår the halves, groups and divisions are of. */
  year: OnboardingYear | null;
  /** What the page may switch between: the active läsår, the one that follows it and the class's own. */
  years: OnboardingYear[];
  /** The pupil's class in `year`: for a year not yet active, as its activation would leave them. */
  yearClass: GroupRef | null;
  /** The class lists of `year` cannot be counted yet. */
  classListsRefused: boolean;
  guardians: OnboardingGuardian[];
  halves: GroupRef[];
  halfId: string | null;
  groups: GroupRef[];
  divisions: OnboardingDivision[];
  consents: { listId: string; title: string }[];
  remaining: RemainingRow[];
}

/** The sections of the page, in the order they stand, and the id each has. */
export const SECTIONS = {
  details: "ny-elev-uppgifter",
  guardians: "ny-elev-vardnadshavare",
  groups: "ny-elev-grupper",
  invitations: "ny-elev-inbjudan",
} as const;

export type SectionKey = keyof typeof SECTIONS;

/** Where on the page a row is mended; null for one mended on another page (a consent list is asked from Checklistor). */
export function sectionOf(row: RemainingRow): SectionKey | null {
  switch (row.code) {
    case "NO_CLASS":
      return "details";
    case "NO_GUARDIAN":
      return "guardians";
    case "NO_HALF":
    case "PARALLEL_GROUP":
      return "groups";
    case "PUPIL_NOT_INVITED":
    case "GUARDIAN_NOT_INVITED":
      return "invitations";
    case "CONSENT_NOT_ASKED":
    case "CONSENT_NOT_RECORDED":
      return null;
  }
}

/** One row from the next, over two reads: the code, and for the codes that come once per thing, the thing. */
export function rowKey(row: RemainingRow): string {
  switch (row.code) {
    case "GUARDIAN_NOT_INVITED":
      return `${row.code}:${row.guardianId}`;
    case "PARALLEL_GROUP":
      return `${row.code}:${row.key}`;
    case "CONSENT_NOT_ASKED":
    case "CONSENT_NOT_RECORDED":
      return `${row.code}:${row.listId}`;
    default:
      return row.code;
  }
}

/** The rows that went and the rows that came between two reads. */
export function changedRows(before: readonly RemainingRow[], after: readonly RemainingRow[]): { gone: RemainingRow[]; added: RemainingRow[] } {
  const was = new Set(before.map(rowKey));
  const is = new Set(after.map(rowKey));
  return { gone: before.filter((row) => !is.has(rowKey(row))), added: after.filter((row) => !was.has(rowKey(row))) };
}
