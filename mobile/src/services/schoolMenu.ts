import { ApiError, apiRequest } from './api';

/**
 * The school's menu — GET /api/v1/menu (src/school-menu): one text per school and day, about the food and never about a
 * person. Everybody signed in at the school reads it, so one read serves the teacher's, the pupil's and the guardian's
 * schedule. The school is the account's own; the dates are the school's, as the schedule's are.
 */

export interface SchoolMenuDay {
  readonly date: string;
  /** One dish per line. */
  readonly text: string;
}

export interface SchoolMenuAnswer {
  readonly days: readonly SchoolMenuDay[];
}

/** The days from..to, both included; the gateway answers at most 42. */
export function fetchSchoolMenu(from: string, to: string): Promise<SchoolMenuAnswer> {
  const path = `/api/v1/menu?from=${from}&to=${to}`;
  return apiRequest(path);
}

/** A gateway from before the menu has no such route: there is no menu, and nothing has gone wrong. */
export const menuMissing = (error: unknown): boolean => error instanceof ApiError && error.status === 404;
