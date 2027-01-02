import { apiRequest } from './api';
import type { Locale, Translate } from '../i18n';
import { movedFromWhen, shiftDate } from '../i18n/format';

/**
 * One pupil's PUBLISHED week, as the school shows it to the family and to the
 * pupil — GET /api/v1/family/schedule, the same read the web's /guardian card
 * makes, and the web's /student page for the names on its lessons.
 *
 * The gateway answers under the guardian's own RLS (20261013090000): another
 * family's child is the same 404 as an unknown id, the calendar is the
 * published layer (never a draft), and the answer carries no note, no cause,
 * no absence reason and no other pupil. Teachers are what the school chose to
 * show families, nobody on a cancelled or substituted lesson; the substitute
 * is a flag.
 *
 * Times are HH:MM strings on the SCHOOL's clock and dates YYYY-MM-DD; the
 * screen draws them as they come, so a phone on another zone shows the
 * school's day. The mapping below mirrors web/lib/family-schedule.ts — the
 * app is its own package, and a short rule is cheaper to keep in step than a
 * build-time link between the two.
 */

export type FamilyLessonStatus = 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';

export interface FamilyLesson {
  readonly id: string;
  readonly date: string;
  readonly start: string;
  readonly end: string;
  readonly subject: string;
  readonly subjectColor: string | null;
  readonly room: string | null;
  readonly teachers: readonly string[];
  readonly status: FamilyLessonStatus;
  readonly substitute: boolean;
  /** Lektionslogg: what the teacher wrote for this lesson. An older gateway sends neither. */
  readonly topic?: string | null;
  readonly homework?: string | null;
  /** The pupil is on this lesson because they were moved to it for the day. */
  readonly movedHere?: boolean;
  /** Where the lesson stood before it was moved for its day; null where it was not. An older gateway sends none of the three. */
  readonly movedFrom?: { readonly date: string; readonly start: string } | null;
  /** Held as supervised study: the teacher is away and nobody stands in. */
  readonly supervisedStudy?: boolean;
  /** Somebody gave the lesson another room for this day; an older gateway does not say. */
  readonly newRoom?: boolean;
}

export interface FamilyMeal {
  readonly id: string;
  readonly date: string;
  readonly start: string;
  readonly end: string;
}

export interface FamilyRast extends FamilyMeal {
  readonly name: string;
}

export interface FamilySchedule {
  readonly student: { readonly id: string; readonly firstName: string };
  /** The class a pupil is placed in before they start in it (next year's intake), and its first day. Absent from an older gateway. */
  readonly upcomingClass?: { readonly name: string; readonly from: string } | null;
  /** A class change or a start planned for a later day; only where there is one. Never a last day. */
  readonly classChange?: {
    readonly kind: 'START' | 'MOVE';
    readonly date: string;
    readonly className: string;
    readonly currentClassName: string | null;
  };
  readonly week: { readonly from: string; readonly to: string; readonly isoWeek: string };
  readonly today: string;
  readonly bounds: { readonly earliest: string; readonly latest: string | null };
  readonly timezone: string;
  readonly lessons: readonly FamilyLesson[];
  readonly lunches: readonly FamilyMeal[];
  readonly rasts: readonly FamilyRast[];
}

export type FamilyEntry =
  | { readonly kind: 'LESSON'; readonly key: string; readonly start: string; readonly end: string; readonly lesson: FamilyLesson }
  | { readonly kind: 'RAST'; readonly key: string; readonly start: string; readonly end: string; readonly name: string }
  | { readonly kind: 'LUNCH'; readonly key: string; readonly start: string; readonly end: string };

export interface FamilyDay {
  readonly date: string;
  readonly entries: readonly FamilyEntry[];
}

/** A child's week, or the pupil's own; `week` is any day of it, or null for the school's own current week. */
export function fetchFamilySchedule(studentId: string, week: string | null): Promise<FamilySchedule> {
  const query = `studentId=${encodeURIComponent(studentId)}${week ? `&week=${encodeURIComponent(week)}` : ''}`;
  return apiRequest<FamilySchedule>(`/api/v1/family/schedule?${query}`);
}

const ORDER: Record<FamilyEntry['kind'], number> = { LESSON: 0, RAST: 1, LUNCH: 2 };

/**
 * The week's days in the order they are lived: Monday to Friday always (an
 * empty day reads as empty, not as missing), Saturday and Sunday only when
 * something is on them; within a day by start, a lesson before a rast before
 * the lunch at the same minute.
 */
export function familyDays(schedule: FamilySchedule): FamilyDay[] {
  const byDate = new Map<string, FamilyEntry[]>();
  const push = (date: string, entry: FamilyEntry): void => {
    const list = byDate.get(date);
    if (list) list.push(entry);
    else byDate.set(date, [entry]);
  };
  for (const lesson of schedule.lessons) {
    push(lesson.date, { kind: 'LESSON', key: `L:${lesson.id}`, start: lesson.start, end: lesson.end, lesson });
  }
  for (const rast of schedule.rasts) {
    push(rast.date, { kind: 'RAST', key: `R:${rast.id}`, start: rast.start, end: rast.end, name: rast.name });
  }
  for (const lunch of schedule.lunches) {
    push(lunch.date, { kind: 'LUNCH', key: `M:${lunch.id}`, start: lunch.start, end: lunch.end });
  }
  const days: FamilyDay[] = [];
  for (let i = 0; i < 7; i++) {
    const date = shiftDate(schedule.week.from, i);
    const entries = byDate.get(date) ?? [];
    if (i >= 5 && entries.length === 0) continue;
    entries.sort((a, b) => (a.start !== b.start ? (a.start < b.start ? -1 : 1) : ORDER[a.kind] - ORDER[b.kind]));
    days.push({ date, entries });
  }
  return days;
}

/** Cancelled wins over a substitute. */
export function lessonState(lesson: FamilyLesson): 'cancelled' | 'substitute' | 'scheduled' {
  if (lesson.status === 'CANCELLED') return 'cancelled';
  if (lesson.substitute) return 'substitute';
  return 'scheduled';
}

/** What a lesson is marked with, as the web's lessonMarks: supervised study, the move in time, the new room, the other group. */
export function lessonMarks(lesson: FamilyLesson, t: Translate, locale: Locale): string[] {
  return [
    lesson.supervisedStudy ? t('marks.study') : null,
    lesson.movedFrom ? t('marks.movedFrom', { when: movedFromWhen(lesson.movedFrom, lesson.date, locale) }) : null,
    lesson.newRoom ? t('marks.newRoom') : null,
    lesson.movedHere ? t('marks.otherGroup') : null,
  ].filter((mark): mark is string => mark !== null);
}

/** Whether the week before / after the shown one is one the gateway answers. */
export function canStep(schedule: Pick<FamilySchedule, 'week' | 'bounds'>, direction: -1 | 1): boolean {
  const next = shiftDate(schedule.week.from, 7 * direction);
  if (direction < 0) return next >= schedule.bounds.earliest;
  return schedule.bounds.latest === null || next <= schedule.bounds.latest;
}

/** 43 from "2026-W43". */
export function weekNumber(isoWeek: string): number {
  return Number(isoWeek.slice(isoWeek.indexOf('W') + 1));
}
