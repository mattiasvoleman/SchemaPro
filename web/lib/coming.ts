/**
 * Kommande prov och inlämningar: the types of the gateway's answers (src/coming for staff, src/family for pupils and guardians) and the pure steps between them and the screen.
 * No React and no fetching: the hooks are lib/coming-queries.ts and lib/family-coming-queries.ts, loaded only by what shows them.
 *
 * A test or a hand-in is written here. Homework is the lesson log's text with a date, and a planned exam is the exam plan's; both are only listed.
 */

import { defaultPeriod, shiftDay } from "@/lib/lesson-log";
import { isoWeek } from "@/lib/utils";

/** The database's limits (20270419090000), in characters. */
export const COMING_TITLE_MAX = 120;
export const COMING_DETAILS_MAX = 1000;
export const WEEKLY_LIMIT_MIN = 1;
export const WEEKLY_LIMIT_MAX = 20;
/** The gateway's longest list, in days (src/coming/coming-reads.ts). */
export const COMING_MAX_DAYS = 366;
/** What the list opens on (the gateway's default), and what "show more" adds. */
export const COMING_STEP_DAYS = 28;

export type ComingKind = "EXAM" | "HAND_IN";
export type ComingItemType = ComingKind | "HOMEWORK" | "PLANNED_EXAM";

export interface ComingItem {
  type: ComingItemType;
  /** The task's, the lesson's (homework) or the exam's. */
  id: string;
  date: string;
  groupIds: string[];
  groups: string[];
  subjectId: string;
  subject: string;
  subjectColor: string | null;
  /** A task's title or an exam's name; null for homework, whose text is `details`. */
  title: string | null;
  details: string | null;
  start: string | null;
  end: string | null;
  cancelled: boolean;
  mayEdit: boolean;
  mayRemove: boolean;
  writtenBy: string | null;
  updatedAt: string | null;
}

/** One row of a pupil's list (GET family/coming): no group, teacher or writer is named to a family. */
export interface FamilyComingItem {
  type: ComingItemType;
  id: string;
  date: string;
  subjectId: string;
  subject: string;
  subjectColor: string | null;
  title: string | null;
  details: string | null;
  start: string | null;
  end: string | null;
  cancelled: boolean;
}

export interface FamilyComing {
  student: { id: string; firstName: string };
  today: string;
  from: string;
  to: string;
  /** A guardian of a pupil of age: nothing is listed. */
  ofAge: boolean;
  items: FamilyComingItem[];
}

export interface ComingSettings {
  weeklyLimit: number | null;
  dailyDigest: boolean;
}

export interface ComingList {
  today: string;
  from: string;
  to: string;
  weeklyLimit: number | null;
  items: ComingItem[];
}

export interface ComingWarningItem {
  date: string;
  kind: ComingKind | "PLANNED_EXAM";
  subject: string;
  group: string;
  title: string;
}

export interface ComingWarning {
  limit: number;
  week: { from: string; to: string; isoWeek: string };
  pupils: number;
  most: number;
  items: ComingWarningItem[];
}

export interface ComingAdvice {
  warning: ComingWarning | null;
  noLesson: boolean;
  /** The exams already laid in the schedule for the group in the subject that day. */
  plannedExams: { name: string; start: string; end: string }[];
  /** GET /coming/warning only: whether the reader may write such a task. A save's answer says nothing: it was written. */
  mayWrite?: boolean;
}

export interface ComingTask {
  id: string;
  groupId: string;
  subjectId: string;
  kind: ComingKind;
  title: string;
  details: string | null;
  dueDate: string;
  cancelled: boolean;
  writtenBy: string | null;
  updatedAt: string;
}

export interface ComingTaskAnswer extends ComingAdvice {
  task: ComingTask;
}

/** What the dialog is opened on: a task that exists, or a new one with what the opener knows. */
export interface ComingDraft {
  id: string | null;
  groupId: string;
  subjectId: string;
  kind: ComingKind;
  title: string;
  details: string;
  date: string;
  cancelled: boolean;
  mayRemove: boolean;
  /** The task's `updatedAt` as it was read; null for a new one. */
  basis: string | null;
}

export function newDraft(known: { groupId?: string; subjectId?: string; date?: string } = {}): ComingDraft {
  return {
    id: null,
    groupId: known.groupId ?? "",
    subjectId: known.subjectId ?? "",
    kind: "EXAM",
    title: "",
    details: "",
    date: known.date ?? "",
    cancelled: false,
    mayRemove: false,
    basis: null,
  };
}

/** The school's today, as the gateway reads it: the earliest day a task may be given. */
export function todayAt(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);
}

/** The day a new task opens on from a lesson's page: the lesson's, unless it has been, since the gateway takes no day before the school's today. */
export function dayToAdd(lessonDate: string, timeZone: string, now: Date = new Date()): string | undefined {
  return lessonDate >= todayAt(timeZone, now) ? lessonDate : undefined;
}

/** The draft of a listed task the reader may change; null for homework, a planned exam and another's task. */
export function draftOf(item: ComingItem): ComingDraft | null {
  if ((item.type !== "EXAM" && item.type !== "HAND_IN") || !item.mayEdit) return null;
  return {
    id: item.id,
    groupId: item.groupIds[0] ?? "",
    subjectId: item.subjectId,
    kind: item.type,
    title: item.title ?? "",
    details: item.details ?? "",
    date: item.date,
    cancelled: item.cancelled,
    mayRemove: item.mayRemove,
    basis: item.updatedAt,
  };
}

export interface ComingWeek<Item = ComingItem> {
  /** The Monday. */
  from: string;
  number: number;
  items: Item[];
}

export function weekNumberOfDay(date: string): number {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return isoWeek(new Date(year, month - 1, day));
}

/** The list by ISO week, in the order the gateway gave the items. */
export function weeksOf<Item extends { date: string }>(items: readonly Item[]): ComingWeek<Item>[] {
  const weeks: ComingWeek<Item>[] = [];
  for (const item of items) {
    const from = defaultPeriod(item.date).from;
    const last = weeks[weeks.length - 1];
    if (last && last.from === from) last.items.push(item);
    else weeks.push({ from, number: weekNumberOfDay(from), items: [item] });
  }
  return weeks;
}

/** The range one "show more" later, never longer than the gateway answers. */
export function longerRange(range: { from: string; to: string }): { from: string; to: string } {
  const longest = shiftDay(range.from, COMING_MAX_DAYS - 1);
  const next = shiftDay(range.to, COMING_STEP_DAYS);
  return { from: range.from, to: next < longest ? next : longest };
}

export const mayShowMore = (range: { from: string; to: string }): boolean => range.to < shiftDay(range.from, COMING_MAX_DAYS - 1);
