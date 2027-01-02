/** Sök (/admin/search): what POST /api/v1/search answers, and where a hit leads. */

import { gateOfPath, profileOpens, profileReadsPage, type AdminProfile } from "@/lib/admin-areas";
import type { UserRole } from "@/lib/types";

export interface SearchedPerson {
  id: string;
  role: UserRole;
  firstName: string;
  lastName: string;
  isActive: boolean;
  /** An administrator who also teaches has a timetable of their own. */
  teaches: boolean;
  classId: string | null;
  className: string | null;
  /** Skyddad identitet. */
  protectedIdentity?: true;
  /** Of age. Said of pupils, where pupils alone are asked for. */
  ofAge?: true;
}

export interface SearchView {
  groups: Array<{ id: string; name: string }>;
  rooms: Array<{ id: string; name: string }>;
  people: SearchedPerson[];
  more: boolean;
}

/** The fewest characters the gateway searches for. */
export const MIN_SEARCH = 2;

/** May the profile open the page at all, read-only included (lib/admin-areas.ts)? A link to a page it may not is not offered. */
export function opensPage(profile: AdminProfile | null, path: string): boolean {
  const gate = gateOfPath(path);
  return profileOpens(profile, gate) || profileReadsPage(profile, gate);
}

/** The grundschema narrowed to one class, teacher or room, as the page's address says it (lib/timetable-address.ts). */
export const timetableOf = (per: "group" | "teacher" | "room", id: string): string => `/admin/timetable?view=board${per === "group" ? "" : `&per=${per}`}&${per}=${id}`;

export type PersonLink = { key: "report" | "timetable" | "guardians" | "inPeople"; href: string };

/** A pupil's timetable is their class's; guardians and staff have their row in Personer, where the contact details are. */
export function personLinks(person: SearchedPerson, timetables: boolean, reports: boolean): PersonLink[] {
  const links: PersonLink[] = [];
  // The pupil's own page opens the box for an absence report. A pupil who has left has neither.
  if (reports && person.role === "STUDENT" && person.isActive) links.push({ key: "report", href: `/admin/people/pupil?id=${person.id}&anmal=1` });
  if (timetables && person.role === "STUDENT" && person.classId) links.push({ key: "timetable", href: timetableOf("group", person.classId) });
  if (timetables && (person.role === "TEACHER" || person.teaches)) links.push({ key: "timetable", href: timetableOf("teacher", person.id) });
  if (person.role === "STUDENT") links.push({ key: "guardians", href: `/admin/people?guardians=${person.id}` });
  links.push({ key: "inPeople", href: `/admin/people?person=${person.id}` });
  return links;
}
