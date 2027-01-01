import { withinTime } from './answerLimit';
import { ApiError, apiRequest } from './api';
import type { MessageKey } from '../i18n';
import type { AbsenceReportRow, AbsenceReportType } from '../types';

/**
 * A guardian's and a pupil of age's absence reports (frånvaroanmälan), through the gateway.
 *
 * GET /api/v1/absence-reports answers the reports row security shows the
 * caller, a guardian's own children's or a pupil's own, and records the read in the read log
 * (Läslogg). It orders them by date, newest first (then by when they were
 * made), and answers at most 200; the list shows the first of them and offers
 * the rest (AbsenceReportList). reportedById decides whether it offers to take
 * a report back (only its reporter may); createdAt is carried but drawn
 * nowhere.
 *
 * A report is made and withdrawn through the gateway too. It derives the
 * school from the pupil and the reporter from the bearer, so the phone no
 * longer reads the child's Users row to learn the school. It refuses another
 * family's child (403), a malformed report (400), and the withdrawal of a past
 * report or of one somebody else made (400, 403). A refusal is the gateway
 * client's ApiError, thrown as it came.
 */

export function fetchAbsenceReports(): Promise<AbsenceReportRow[]> {
  // Health data: the phone's HTTP cache is not to keep the answer past a sign-out.
  return apiRequest<AbsenceReportRow[]>('/api/v1/absence-reports', { noStore: true });
}

export interface AbsenceReportInput {
  readonly studentId: string;
  readonly date: string;
  readonly type: AbsenceReportType;
  /** The last day of a report of several: a whole day each school day, so no times beside it. */
  readonly endDate?: string;
  /** "HH:MM", both or neither: a part of the one date. */
  readonly startTime?: string;
  readonly endTime?: string;
}

/** What a report of several days answers beside its first day: the days written and the days that were reported already. */
export interface AbsenceReported {
  readonly id: string;
  readonly studentId: string;
  readonly date: string;
  readonly dates?: readonly string[];
  readonly alreadyReported?: readonly string[];
}

/** The screen asks for no note, so none is sent. */
export function reportAbsence(input: AbsenceReportInput): Promise<AbsenceReported> {
  const { studentId, date, type, endDate, startTime, endTime } = input;
  return apiRequest('/api/v1/absence-reports', {
    method: 'POST',
    body: {
      studentId,
      date,
      type,
      ...(endDate !== undefined ? { endDate } : {}),
      ...(startTime !== undefined && endTime !== undefined ? { startTime, endTime } : {}),
    },
  });
}

/** The sentence for a refused report: the gateway's code where the reader can act on it. */
export function reportErrorKey(error: unknown): MessageKey {
  const code = error instanceof ApiError ? error.code : undefined;
  if (code === 'ABSENCE_REPORT_PAST') return 'guardian.passedDay';
  if (code === 'ABSENCE_PUPIL_IS_OF_AGE') return 'guardian.childCameOfAge';
  if (code === 'ABSENCE_REPORT_TOO_LONG') return 'guardian.tooLong';
  if (code === 'ABSENCE_REPORT_NO_SCHOOL_DAY') return 'guardian.noSchoolDay';
  if (code === 'ABSENCE_ALREADY_REPORTED') return 'guardian.alreadyAll';
  // A pupil's report alone: the school no longer has them as of age.
  if (code === 'FAMILY_PUPIL_NOT_OF_AGE') return 'studentAbsence.notOfAge';
  return 'guardian.reportFailed';
}

/**
 * Whether to offer taking a report back: the gateway's own answer when it
 * gave one (removable, its withdrawal's rule in the school's day), else the
 * rule as the phone knew it, against `today` (schoolDate): its reporter, and
 * not a past day. The phone's clock and zone decide nothing the gateway
 * already said, so a guardian abroad is not offered a withdrawal it refuses.
 */
export function mayWithdraw(report: AbsenceReportRow, me: string | null | undefined, today: string): boolean {
  return report.removable ?? (report.reportedById === me && report.date.slice(0, 10) >= today);
}

/**
 * Withdraws a report for today or later. The gateway refuses a past one (400),
 * and one another guardian made (403): only the reporter may withdraw it. An
 * answer that does not come in time is a failure, and may still have been done.
 */
export function removeAbsenceReport(id: string): Promise<{ id: string }> {
  return withinTime((signal) => apiRequest(`/api/v1/absence-reports/${encodeURIComponent(id)}`, { method: 'DELETE', signal }));
}

/** The sentence for a report that could not be taken back. */
export function removeErrorKey(error: unknown): MessageKey {
  // No answer, or a server that failed: nobody knows whether the report went, so the list is pointed at.
  if (!(error instanceof ApiError) || error.status >= 500) return 'guardian.removeUnknown';
  if (error.code === 'ABSENCE_REPORT_NOT_FOUND') return 'guardian.removeGone';
  if (error.params?.['reason'] === 'PAST_ABSENCE_REPORTS_CANNOT_BE') return 'guardian.removePast';
  return 'guardian.removeFailed';
}
