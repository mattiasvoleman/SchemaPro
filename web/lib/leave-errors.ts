import { ApiError } from "@/lib/api";
import { failureText, type ProblemLookup } from "@/lib/api-error-text";
import { NETWORK_FAILURE } from "@/lib/network-failure";
import type { LeaveRequest } from "@/lib/types";

/**
 * What an inbox says of a decision or a referral that failed. A 409
 * LEAVE_REQUEST_DECIDED is a lost race: a co-mentor or rektor decided first,
 * or the request was passed on. For the mentor a 404 says the same, since a
 * request no longer theirs is one their transaction does not find; rektor
 * reads every request, so a 404 there is the gateway's own message, like
 * anything else.
 */
export function leaveActionError(
  error: unknown,
  view: "admin" | "mentor",
  copy: { alreadyDecided: string; fallback: string | ProblemLookup; awaitingConsent?: string },
): string {
  // Ledighetspolicy: a request still waiting for a guardian's consent is not
  // decided yet. The buttons are off for it, so this is a stale list.
  if (copy.awaitingConsent && error instanceof ApiError && error.status === 409 && error.code === "LEAVE_AWAITING_CONSENT") {
    return copy.awaitingConsent;
  }
  if (
    error instanceof ApiError &&
    ((error.status === 409 && error.code === "LEAVE_REQUEST_DECIDED") || (view === "mentor" && error.status === 404))
  ) {
    return copy.alreadyDecided;
  }
  return failureText(error, copy.fallback);
}

/**
 * What the family's list says of a request it could not take back (K6). A 409 LEAVE_REQUEST_DECIDED says it was decided, or ended,
 * between the list and the click (the list is read again, and shows how it ended); a 403 LEAVE_WITHDRAW_NOT_YOURS, a request another
 * guardian of the child filed. Anything else is the gateway's own message, as everywhere.
 */
export function leaveWithdrawError(error: unknown, copy: { decided: string; notYours: string; fallback: string | ProblemLookup }): string {
  if (error instanceof ApiError && error.status === 409 && error.code === "LEAVE_REQUEST_DECIDED") return copy.decided;
  if (error instanceof ApiError && error.status === 403 && error.code === "LEAVE_WITHDRAW_NOT_YOURS") return copy.notYours;
  return failureText(error, copy.fallback);
}

/** The most days a leave request covers, as the gateway counts them (LEAVE_REQUEST_MAX_DAYS). */
export const LEAVE_REQUEST_MAX_DAYS = 366;

/**
 * The last day a request starting on `start` (yyyy-mm-dd) may end: a year
 * of LEAVE_REQUEST_MAX_DAYS days with the first. Undefined for no start.
 */
export function lastLeaveDay(start: string): string | undefined {
  const from = Date.parse(`${start}T00:00:00Z`);
  if (Number.isNaN(from)) return undefined;
  return new Date(from + (LEAVE_REQUEST_MAX_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
}

/**
 * What the family's form says of a request the gateway refused. Its bounds
 * come with a code (LeaveService.createLeaveRequest), which this words in
 * the reader's language; anything else is the gateway's own message, as
 * before. The school's choices (Ledighetspolicy) are three more codes: a
 * request filed closer to its first day than the school's minimum
 * (params.days is that minimum), and a contact the school requires or that
 * was given in part.
 */
export function leaveRequestError(
  error: unknown,
  copy: {
    tooLong: (days: number) => string;
    endsBeforeStart: string;
    fallback: string | ProblemLookup;
    tooLate: (days: number) => string;
    contactRequired: string;
    contactIncomplete: string;
    /** A pupil's form only: the day of age has been taken away or moved since the page was loaded (K6b). */
    notOfAge?: string;
    /** A guardian's form only: the child has come of age since the page was loaded and applies for their own leave. */
    ofAge?: string;
  },
): string {
  if (copy.notOfAge && error instanceof ApiError && error.status === 403 && error.code === "LEAVE_PUPIL_NOT_OF_AGE") return copy.notOfAge;
  if (copy.ofAge && error instanceof ApiError && error.status === 403 && error.code === "LEAVE_PUPIL_IS_OF_AGE") return copy.ofAge;
  if (error instanceof ApiError && error.status === 400) {
    if (error.code === "LEAVE_REQUEST_TOO_LONG") {
      const days = Number(error.params?.days);
      return copy.tooLong(Number.isFinite(days) && days > 0 ? days : LEAVE_REQUEST_MAX_DAYS);
    }
    if (error.code === "LEAVE_REQUEST_ENDS_BEFORE_START") return copy.endsBeforeStart;
    if (error.code === "LEAVE_REQUEST_TOO_LATE") {
      const days = Number(error.params?.days);
      return copy.tooLate(Number.isFinite(days) && days > 0 ? days : 0);
    }
    if (error.code === "LEAVE_CONTACT_REQUIRED") return copy.contactRequired;
    if (error.code === "LEAVE_CONTACT_INCOMPLETE") return copy.contactIncomplete;
  }
  return failureText(error, copy.fallback);
}

/**
 * What a guardian is told when the answer to a request for consent was
 * refused (POST /leave-requests/:id/consent). The answer is final, so
 * every refusal says why nothing changed: the request was decided or ended
 * in between, the custody has ended, or the other answer was already given.
 */
export function leaveConsentError(
  error: unknown,
  copy: {
    notAGuardian: string;
    notFound: string;
    requestEnded: string;
    custodyEnded: string;
    answered: string;
    fallback: string | ProblemLookup;
  },
): string {
  if (error instanceof ApiError) {
    if (error.status === 403 && error.code === "LEAVE_CONSENT_NOT_A_GUARDIAN") return copy.notAGuardian;
    if (error.status === 404 && error.code === "LEAVE_CONSENT_NOT_FOUND") return copy.notFound;
    if (error.status === 409) {
      if (error.code === "LEAVE_CONSENT_REQUEST_ENDED") return copy.requestEnded;
      if (error.code === "LEAVE_CONSENT_CUSTODY_ENDED") return copy.custodyEnded;
      if (error.code === "LEAVE_CONSENT_ANSWERED") return copy.answered;
    }
  }
  return failureText(error, copy.fallback);
}

/** How long the list is waited for before a lost filing is said to be unknown. */
export const LIST_WITHIN_MS = 15_000;

/**
 * What became of a filing that got no answer of the gateway's own: nothing at all, or a 5xx, which a server on the way may have
 * given. The request may have reached the school, so the list is read before anything is said. "arrived": the list holds a waiting
 * request with the same pupil, days and reason, filed by `me`. "notListed": it does not. "unknown": the list could not be read
 * either, or it does not hold the request and a server on the way gave up waiting (502, 504), where it may still be on its way in.
 * Null: the gateway did answer, and the answer is worded as usual (leaveRequestError).
 */
export async function lostLeaveAnswer(
  error: unknown,
  sent: { studentId: string; startDate: string; endDate: string; reason: string },
  /** The signed-in person: another guardian's request with the same words is not the one that was sent. */
  me: string,
  reread: () => Promise<{ data?: readonly LeaveRequest[]; isError: boolean }>,
): Promise<"arrived" | "notListed" | "unknown" | null> {
  // An answer of the gateway's own: a refusal, or DATABASE_BUSY, which says that nothing was done. Anything else, a body that broke off or
  // could not be read included, may have reached the school, as in the app (isUnanswered).
  if (error instanceof ApiError && ((error.status < 500 && error.code !== NETWORK_FAILURE) || error.code === "DATABASE_BUSY")) return null;
  // The web's calls have no time limit of their own, and react-query holds a read while the browser is offline.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<{ data?: undefined; isError: true }>((resolve) => {
    timer = setTimeout(() => resolve({ isError: true }), LIST_WITHIN_MS);
  });
  const read = await Promise.race([reread(), gaveUp]);
  clearTimeout(timer);
  if (read.isError || !read.data) return "unknown";
  const listed = read.data.some(
    (leave) =>
      leave.status === "PENDING" &&
      (leave.requestedById === undefined || leave.requestedById === me) &&
      leave.studentId === sent.studentId &&
      leave.startDate.slice(0, 10) === sent.startDate &&
      leave.endDate.slice(0, 10) === sent.endDate &&
      leave.reason === sent.reason,
  );
  if (listed) return "arrived";
  // The gateway may still be at work: a list without the request settles nothing, and nobody is asked to try again.
  return error instanceof ApiError && (error.status === 502 || error.status === 504) ? "unknown" : "notListed";
}
