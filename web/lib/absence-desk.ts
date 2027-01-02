/** The school's list of one day's absence reports and the box that adds to it (/admin/absence-reports). */

import { ApiError } from "@/lib/api";
import { NETWORK_FAILURE } from "@/lib/network-failure";
import type { AbsenceReport, AbsenceReportType } from "@/lib/types";

/** As many reports of one day as the gateway answers the school (ABSENCE_REPORTS_DAY_LIMIT). */
export const DAY_LIMIT = 1000;

/** The part of the day: all of it, until a time (comes later), from a time (goes home), or between two. */
export type Part = "DAY" | "LATE" | "LEAVES" | "BETWEEN";

export interface Draft {
  date: string;
  /** The last day of a report of several whole days; the date itself is one day. */
  until: string;
  part: Part;
  from: string;
  to: string;
  type: AbsenceReportType;
  note: string;
}

const DAY_STARTS = "00:00";
const DAY_ENDS = "23:59";

/** The pupil the box is about. */
export interface DeskPupil {
  id: string;
  name: string;
  className: string | null;
  protectedIdentity: boolean;
  /** Of age, as the search or the pupil's own page says it. A report that is changed carries no answer. */
  ofAge: boolean;
}

export interface Sibling {
  id: string;
  firstName: string;
  lastName: string;
  className: string | null;
  /** The guardians it shares with the pupil it was found through. */
  guardians: string[];
}

/** What GET /api/v1/guardian-links/siblings answers about a pupil who has just been reported. */
export interface DeskFamily {
  siblings: Sibling[];
}

/** Who to suggest next: those already offered and those just found, each once, but nobody this opening has reported. */
export function stillToReport(offered: readonly Sibling[], found: readonly Sibling[], reported: ReadonlySet<string>): Sibling[] {
  return [...new Map([...offered, ...found].map((sibling) => [sibling.id, sibling])).values()].filter((sibling) => !reported.has(sibling.id));
}

const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/**
 * The times a part of the day starts with, from the clock now (HH:MM): comes later at 10.00 before ten, else on the next whole
 * hour; between two times from now and an hour on. Never past midnight.
 */
export function timesFor(part: Part, now: string): { from: string; to: string } {
  const at = Number(now.slice(0, 2)) * 60 + Number(now.slice(3, 5));
  const to = part === "BETWEEN" ? at + 60 : at < 10 * 60 ? 10 * 60 : (Math.floor(at / 60) + 1) * 60;
  return { from: now, to: clockOf(Math.min(to, 23 * 60 + 59)) };
}

export const newDraft = (date: string, now: string): Draft => ({ date, until: date, part: "DAY", ...timesFor("LATE", now), type: "SICK", note: "" });

/** The draft a report is changed from. */
export function draftOf(report: AbsenceReport, now: string): Draft {
  const from = report.startTime?.slice(0, 5) ?? null;
  const to = report.endTime?.slice(0, 5) ?? null;
  const part: Part = from === null || to === null ? "DAY" : from === DAY_STARTS ? "LATE" : to === DAY_ENDS ? "LEAVES" : "BETWEEN";
  return {
    ...newDraft(report.date.slice(0, 10), now),
    part,
    ...(from !== null && part !== "LATE" ? { from } : {}),
    ...(to !== null && part !== "LEAVES" ? { to } : {}),
    type: report.type,
    note: report.note ?? "",
  };
}

/** The times the gateway takes for the part: both or neither. Several days are whole days. */
export function timesOf(draft: Draft): { startTime?: string; endTime?: string } {
  if (draft.until > draft.date || draft.part === "DAY") return {};
  if (draft.part === "LATE") return { startTime: DAY_STARTS, endTime: draft.to };
  if (draft.part === "LEAVES") return { startTime: draft.from, endTime: DAY_ENDS };
  return { startTime: draft.from, endTime: draft.to };
}

/** What is sent to POST /api/v1/absence-reports. */
export function reportBody(studentId: string, draft: Draft) {
  const note = draft.note.trim();
  return {
    studentId,
    date: draft.date,
    ...(draft.until > draft.date ? { endDate: draft.until } : timesOf(draft)),
    type: draft.type,
    ...(note ? { note } : {}),
  };
}

export type ReportBody = ReturnType<typeof reportBody>;

/** Whether the times of the draft can be sent: both there, and the end after the start. */
export function timesHold(draft: Draft): boolean {
  const { startTime, endTime } = timesOf(draft);
  return startTime === undefined || (startTime !== "" && endTime !== undefined && endTime > startTime);
}

/** Why the times cannot be sent, or null where they can. */
export function timesProblem(draft: Draft): "timesMissing" | "timesWrong" | null {
  if (timesHold(draft)) return null;
  const { startTime, endTime } = timesOf(draft);
  return startTime === "" || endTime === "" ? "timesMissing" : "timesWrong";
}

/** No answer of the gateway's own: the report may be on its way in, or already written. DATABASE_BUSY says that nothing was done. */
export function isUnanswered(error: unknown): boolean {
  return !(error instanceof ApiError) || ((error.status >= 500 || error.code === NETWORK_FAILURE) && error.code !== "DATABASE_BUSY");
}

/**
 * What became of a report that got no answer, read off the pupil's reports of the day: "arrived" where one by `me` with the
 * same type, times and note is listed, "unknown" where the list could not be read or a server on the way gave up waiting, else
 * "notListed".
 */
export function lostReport(error: unknown, sent: ReportBody, me: string, listed: readonly AbsenceReport[] | null): "arrived" | "notListed" | "unknown" {
  // The day's list says nothing of the other days, and an earlier report of the first one reads the same.
  if (listed === null || "endDate" in sent) return "unknown";
  const clock = (value: string | null) => value?.slice(0, 5) ?? undefined;
  const found = listed.some(
    (report) =>
      report.reportedById === me &&
      report.studentId === sent.studentId &&
      report.date.slice(0, 10) === sent.date &&
      report.type === sent.type &&
      (report.note ?? "") === ("note" in sent ? sent.note : "") &&
      clock(report.startTime) === ("startTime" in sent ? sent.startTime : undefined) &&
      clock(report.endTime) === ("endTime" in sent ? sent.endTime : undefined),
  );
  if (found) return "arrived";
  return error instanceof ApiError && (error.status === 502 || error.status === 504) ? "unknown" : "notListed";
}

export interface ClassGroup {
  /** Null: pupils without a class, which come last. */
  className: string | null;
  rows: AbsenceReport[];
}

const nameOf = (report: AbsenceReport) => (report.pupil ? `${report.pupil.lastName} ${report.pupil.firstName}` : "");

/** The reports of a day by class, each class by name; narrowed to those whose name or class holds the text. */
export function byClass(reports: readonly AbsenceReport[], text: string): ClassGroup[] {
  const asked = text.trim().toLocaleLowerCase("sv");
  const kept = asked
    ? reports.filter((report) =>
        `${report.pupil?.firstName ?? ""} ${report.pupil?.lastName ?? ""} ${report.pupil?.className ?? ""}`.toLocaleLowerCase("sv").includes(asked),
      )
    : reports;
  const groups = new Map<string | null, AbsenceReport[]>();
  for (const report of kept) {
    const key = report.pupil?.className ?? null;
    const rows = groups.get(key);
    if (rows) rows.push(report);
    else groups.set(key, [report]);
  }
  const order = new Intl.Collator("sv", { numeric: true });
  return [...groups]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : order.compare(a, b)))
    .map(([className, rows]) => ({
      className,
      rows: [...rows].sort((a, b) => order.compare(nameOf(a), nameOf(b)) || order.compare(a.startTime ?? "", b.startTime ?? "")),
    }));
}

/** Whether the list came back as long as the gateway lets a day's list be, so that there may be more. */
export const isCapped = (reports: readonly AbsenceReport[]): boolean => reports.length >= DAY_LIMIT;

export const pupilCount = (reports: readonly AbsenceReport[]): number => new Set(reports.map((report) => report.studentId)).size;
