import { ApiError, apiRequest } from './api';
import { formatDayHeading, localDate, shiftDate } from '../i18n/format';
import type { Locale, MessageKey } from '../i18n';

/**
 * The signed-in teacher's own absence (Jag är sjuk), through the gateway: the
 * same routes and the same rules as the web's /teacher/franvaro. The gateway
 * decides: a teacher reports only their own, only where the school allows it,
 * never backwards.
 *
 * NOTHING IS QUEUED AND NOTHING IS KEPT. The substitute is arranged in the
 * morning, so a report that left the phone hours later would be worse than
 * one that was never sent: a phone without a network says so. The reason is
 * health data: the list is read with no-store and held in memory only.
 *
 * NEVER "SENT" WITHOUT AN ANSWER. A request that got none (or a 5xx) may or
 * may not have been taken, so the list is read and says which; when it cannot
 * be read either, or cannot say, the reader is told that nobody knows.
 */

export type AbsencePhase = 'PLANNED' | 'ONGOING' | 'ENDED' | 'WITHDRAWN';

export interface OwnAbsence {
  readonly id: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly reasonId: string | null;
  readonly status: 'ACTIVE' | 'WITHDRAWN';
  readonly phase: AbsencePhase;
  readonly createdAt: string;
  readonly counts: { readonly covered: number; readonly cancelled: number; readonly handled: number };
  readonly passCounts?: { readonly covered: number; readonly handled: number };
}

export interface AbsenceReason {
  readonly id: string;
  readonly builtin: string | null;
  readonly label: string | null;
  readonly sortOrder: number;
  readonly archived: boolean;
}

/** A period as the form says it: the school's days, and a time on the first and on the last where it is part of a day. */
export interface AbsenceFields {
  readonly from: string;
  readonly to: string;
  readonly startTime: string | null;
  readonly endTime: string | null;
}

export interface SickReport extends AbsenceFields {
  readonly userId: string;
  readonly reasonId: string | null;
}

/** As the gateway's MAX_ABSENCE_DAYS. */
export const MAX_ABSENCE_DAYS = 186;
/** A teacher may withdraw an absence this long after reporting it, if nothing is decided on it. */
const WITHDRAW_WINDOW_MS = 60 * 60_000;
/** How long a request waits for its answer before the list is asked instead. */
export const ANSWER_WITHIN_MS = 15_000;

const PATH = '/api/v1/teacher-absences';

/**
 * A request with a time limit of its own (the gateway client has none). The limit covers the whole call, the bearer's
 * read with it: a signal that is aborted before the fetch starts keeps the request from leaving at all.
 */
function withinTime<T>(send: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error('No answer in time.'));
    }, ANSWER_WITHIN_MS);
    send(controller.signal).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('Request failed.'));
      },
    );
  });
}

/** Whether the school lets a teacher report their own absence (off unless it says so). */
export async function fetchSelfReport(): Promise<boolean> {
  const settings = await withinTime((signal) => apiRequest<{ teacherSelfReport?: boolean }>('/api/v1/cover/settings', { signal }));
  return settings.teacherSelfReport === true;
}

export function fetchReasons(): Promise<AbsenceReason[]> {
  return withinTime((signal) => apiRequest<AbsenceReason[]>('/api/v1/teacher-absence-reasons', { signal }));
}

/** The person's own absences: the current and coming ones, or with `ended` the ended and withdrawn ones too. */
export function fetchOwnAbsences(userId: string, ended = false, from?: string): Promise<OwnAbsence[]> {
  const query = `userId=${encodeURIComponent(userId)}${ended ? '&includeEnded=true' : ''}${from ? `&from=${from}` : ''}`;
  return withinTime((signal) => apiRequest<OwnAbsence[]>(`${PATH}?${query}`, { noStore: true, signal }));
}

/** The reasons to choose among, in the school's order. */
export function offeredReasons(reasons: readonly AbsenceReason[]): AbsenceReason[] {
  return reasons.filter((reason) => !reason.archived).sort((a, b) => a.sortOrder - b.sortOrder);
}

/** "Sjukdom" stands chosen where the school still has it, known by its key and never by its name; else none. */
export function preselectedReason(reasons: readonly AbsenceReason[]): string | null {
  return offeredReasons(reasons).find((reason) => reason.builtin === 'SICK')?.id ?? null;
}

const BUILTINS = ['SICK', 'CHILD_CARE', 'WORK_TRAVEL', 'PROFESSIONAL_DEVELOPMENT', 'OTHER'] as const;

/** A built-in category in the reader's language; a school's own by its label. */
export function reasonName(reason: AbsenceReason | undefined, t: (key: MessageKey) => string): string {
  const builtin = BUILTINS.find((key) => key === reason?.builtin);
  if (builtin) return t(`absence.reasons.${builtin}`);
  return reason?.label ?? t('absence.reasons.NONE');
}

const clock = (at: Date): string => `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;

/**
 * The form's fields back from a stored period, on the phone's clock (the gateway's fieldsOf): a period ending at
 * midnight ends the day before, and a midnight start or end is no time at all.
 */
export function fieldsOfAbsence(absence: Pick<OwnAbsence, 'startsAt' | 'endsAt'>): AbsenceFields {
  const start = new Date(absence.startsAt);
  const end = new Date(absence.endsAt);
  const startTime = clock(start) === '00:00' ? null : clock(start);
  const endTime = clock(end) === '00:00' ? null : clock(end);
  return { from: localDate(start), to: endTime === null ? shiftDate(localDate(end), -1) : localDate(end), startTime, endTime };
}

/** "tisdag 13 oktober", "tisdag 13 oktober 08:00–12:00", "måndag 12 oktober – fredag 16 oktober". */
export function periodText({ from, to, startTime, endTime }: AbsenceFields, locale: Locale): string {
  const first = formatDayHeading(from, locale);
  if (from === to) {
    return startTime === null && endTime === null ? first : `${first} ${startTime ?? '00:00'}–${endTime ?? '24:00'}`;
  }
  return `${first}${startTime ? ` ${startTime}` : ''} – ${formatDayHeading(to, locale)}${endTime ? ` ${endTime}` : ''}`;
}

/** Whether "Återkalla" is worth offering: before it starts, or within the hour of reporting with nothing decided. */
export function mayWithdraw(absence: OwnAbsence, now: number): boolean {
  if (absence.status !== 'ACTIVE') return false;
  if (Date.parse(absence.startsAt) > now) return true;
  const decided =
    absence.counts.covered +
    absence.counts.cancelled +
    absence.counts.handled +
    (absence.passCounts?.covered ?? 0) +
    (absence.passCounts?.handled ?? 0);
  return decided === 0 && now - Date.parse(absence.createdAt) < WITHDRAW_WINDOW_MS;
}

/** Why an absence cannot end at `at`, or null: it must end earlier than it did, and not before now. */
export function endProblem(absence: Pick<OwnAbsence, 'endsAt'>, at: Date, now: Date): 'absence.endAfter' | 'absence.endPast' | null {
  if (at.getTime() >= Date.parse(absence.endsAt)) return 'absence.endAfter';
  if (at.getTime() < now.getTime() - 60_000) return 'absence.endPast';
  return null;
}

/** An answer that refused the request: it was not carried out, and asking the list would tell nothing more. */
const refusal = (error: unknown): ApiError | null =>
  error instanceof ApiError && error.status < 500 && error.status !== 408 ? error : null;

/** Refused for a reason that passes: the same request a moment later may be taken. */
const passing = (error: ApiError): boolean =>
  error.status === 429 || error.code === 'PUBLISH_IN_PROGRESS' || error.code === 'WRITE_CONFLICT';

export type ReportOutcome =
  | { readonly kind: 'REGISTERED' }
  /** The period overlaps one already registered: that one's fields, and its id. */
  | { readonly kind: 'ALREADY'; readonly fields: AbsenceFields; readonly otherId: string }
  | { readonly kind: 'REFUSED'; readonly message: MessageKey }
  | { readonly kind: 'NOT_REGISTERED' }
  | { readonly kind: 'UNKNOWN' };

function reportRefused(error: ApiError): ReportOutcome {
  const { startsAt, endsAt, otherAbsenceId } = error.params ?? {};
  if (error.code === 'ABSENCE_OVERLAPS' && typeof startsAt === 'string' && typeof endsAt === 'string') {
    return { kind: 'ALREADY', fields: fieldsOfAbsence({ startsAt, endsAt }), otherId: String(otherAbsenceId ?? '') };
  }
  if (passing(error)) return { kind: 'REFUSED', message: 'absence.notNow' };
  const messages: Readonly<Record<string, MessageKey>> = {
    ABSENCE_SELF_REPORT_OFF: 'absence.selfReportOff',
    ABSENCE_TOO_FAR_BACK: 'absence.fromToday',
    ABSENCE_RANGE: 'absence.badRange',
    ABSENCE_REASON: 'absence.reasonGone',
  };
  return { kind: 'REFUSED', message: messages[error.code ?? ''] ?? 'absence.refused' };
}

const sameFields = (a: AbsenceFields, b: AbsenceFields): boolean =>
  a.from === b.from && a.to === b.to && a.startTime === b.startTime && a.endTime === b.endTime;

export async function sendReport(report: SickReport): Promise<ReportOutcome> {
  const { userId, from, to, startTime, endTime, reasonId } = report;
  try {
    await withinTime((signal) =>
      apiRequest(PATH, {
        method: 'POST',
        body: {
          userId,
          from,
          to,
          ...(startTime !== null ? { startTime } : {}),
          ...(endTime !== null ? { endTime } : {}),
          ...(reasonId !== null ? { reasonId } : {}),
        },
        signal,
      }),
    );
    return { kind: 'REGISTERED' };
  } catch (error) {
    const refused = refusal(error);
    if (refused) return reportRefused(refused);
    // With the ended ones from the first day on: a period that is over by now was still registered.
    const list = await fetchOwnAbsences(userId, true, from).catch(() => null);
    if (list === null) return { kind: 'UNKNOWN' };
    const active = list.filter((absence) => absence.status === 'ACTIVE').map(fieldsOfAbsence);
    if (active.some((fields) => sameFields(fields, report))) return { kind: 'REGISTERED' };
    // The list is read on the phone's clock and the report's days are the school's. Where the two differ, the report's
    // own row may read as another period, so a row on the same days, or the day beside them, says nothing either way.
    const near = active.some((fields) => fields.from <= shiftDate(report.to, 1) && fields.to >= shiftDate(report.from, -1));
    return { kind: near ? 'UNKNOWN' : 'NOT_REGISTERED' };
  }
}

export type ChangeOutcome =
  | { readonly kind: 'DONE' }
  | { readonly kind: 'REFUSED'; readonly message: MessageKey }
  | { readonly kind: 'NOT_DONE' }
  | { readonly kind: 'UNKNOWN' };

/** `decided` is what to say when a decision already stands on a lesson or a pass the change would leave behind. */
function changeRefused(error: ApiError, decided: MessageKey): ChangeOutcome {
  if (passing(error)) return { kind: 'REFUSED', message: 'absence.changeNotNow' };
  const messages: Readonly<Record<string, MessageKey>> = {
    ABSENCE_HAS_DECISIONS: decided,
    ABSENCE_HAS_HELD_DECISIONS: 'absence.heldDecisions',
    ABSENCE_WITHDRAW_TOO_LATE: 'absence.withdrawTooLate',
    ABSENCE_END: 'absence.endRefused',
    ABSENCE_SELF_REPORT_OFF: 'absence.selfReportOff',
    ABSENCE_WITHDRAWN: 'absence.gone',
    TEACHER_ABSENCE_NOT_FOUND: 'absence.gone',
  };
  return { kind: 'REFUSED', message: messages[error.code ?? ''] ?? 'absence.changeRefused' };
}

async function change(
  send: (signal: AbortSignal) => Promise<unknown>,
  userId: string,
  id: string,
  decided: MessageKey,
  done: (row: OwnAbsence) => boolean,
): Promise<ChangeOutcome> {
  try {
    await withinTime(send);
    return { kind: 'DONE' };
  } catch (error) {
    const refused = refusal(error);
    if (refused) return changeRefused(refused, decided);
    const list = await fetchOwnAbsences(userId, true).catch(() => null);
    if (list === null) return { kind: 'UNKNOWN' };
    const row = list.find((absence) => absence.id === id);
    return { kind: row && done(row) ? 'DONE' : 'NOT_DONE' };
  }
}

/** Ends the absence from `at`. The gateway moves an end a minute ahead of its clock at the earliest. */
export function sendEnd(userId: string, absence: Pick<OwnAbsence, 'id' | 'endsAt'>, at: Date, decided: MessageKey): Promise<ChangeOutcome> {
  return change(
    (signal) => apiRequest(`${PATH}/${absence.id}/end`, { method: 'POST', body: { at: at.toISOString() }, signal }),
    userId,
    absence.id,
    decided,
    // Earlier than it stood: ended. Not held to `at`, which was read on the phone's clock.
    (row) => Date.parse(row.endsAt) < Date.parse(absence.endsAt),
  );
}

export function sendWithdraw(userId: string, id: string, decided: MessageKey): Promise<ChangeOutcome> {
  return change(
    (signal) => apiRequest(`${PATH}/${id}/withdraw`, { method: 'POST', body: {}, signal }),
    userId,
    id,
    decided,
    (row) => row.status === 'WITHDRAWN',
  );
}
