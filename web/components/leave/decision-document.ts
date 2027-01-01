/*
 * The decision about a leave request on paper (K6b): what the sheet says, taken from the request as the page already has
 * it, so that printing reads nothing that looking did not. The names are the ones row security let the reader see: staff
 * see who decided, a family sees the role (rektor or the mentor), as the lists show it.
 */

export interface LeaveDecisionDocument {
  school: string;
  pupil: string;
  className: string | null;
  startDate: string;
  endDate: string;
  /** The request's skoldagar; null where the list has no facts (a family's). */
  schoolDays: number | null;
  status: "APPROVED" | "REJECTED";
  decidedAs: "MENTOR" | "ADMIN" | null;
  deciderName: string | null;
  decidedAt: string | null;
  note: string | null;
  reason: string;
  requestedBy: string | null;
  /** The request names no requester. */
  requesterRemoved: boolean;
  requestedAt: string;
}

/** A request that carries a school decision: only those have a decision to save. */
export function isDecided(status: string): status is "APPROVED" | "REJECTED" {
  return status === "APPROVED" || status === "REJECTED";
}
