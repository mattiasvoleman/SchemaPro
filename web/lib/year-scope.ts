// Which läsår's groups a picker offers.
//
// useGroups() returns every year's groups, and a group is listed by name. That
// was harmless while a school had one year. From the day a läsår is rolled
// until the day the next is activated, it has two, and every class name is
// there twice — next year's 8A (this year's 7A, promoted) beside this year's
// 8A. A home-class picker that offers both lets an admin put a pupil into the
// wrong cohort with a click that looks right, and activation then counts that
// pupil as already moved. So pickers filter to a year; the name lookups
// (groupName(id) and the like) need nothing, because an id is unique.

import type { AcademicYear, StudentGroup } from "@/lib/types";

/** A läsår's groups, in the order given (useGroups sorts by Swedish name). */
export function groupsOfYear<T extends Pick<StudentGroup, "academicYearId">>(
  groups: readonly T[] | undefined,
  yearId: string | null,
): T[] {
  if (!groups || yearId === null) return [];
  return groups.filter((group) => group.academicYearId === yearId);
}

export interface GroupOption {
  id: string;
  label: string;
}

type PlacementYear = Pick<AcademicYear, "id" | "name"> & Partial<Pick<AcademicYear, "startDate" | "predecessorId">>;

/** The läsår that start after the active one: a class there is a place the pupil has not started in. */
export function laterYearIds(years: readonly PlacementYear[] | undefined, activeYearId: string | null): Set<string> {
  const active = years?.find((year) => year.id === activeYearId)?.startDate;
  if (!years || !active) return new Set();
  return new Set(years.filter((year) => year.startDate !== undefined && year.startDate > active).map((year) => year.id));
}

/**
 * The one läsår after the active one that a pupil may be placed in before the shift: its successor, or the first that
 * starts after it. The gateway's rule (src/users/placement.ts), which refuses every other year.
 */
export function nextYearOf<T extends PlacementYear>(years: readonly T[] | undefined, activeYearId: string | null): T | undefined {
  if (!years || activeYearId === null) return undefined;
  const successor = years.find((year) => year.predecessorId === activeYearId);
  if (successor) return successor;
  const later = laterYearIds(years, activeYearId);
  return [...years].filter((year) => later.has(year.id)).sort((a, b) => a.startDate!.localeCompare(b.startDate!) || a.id.localeCompare(b.id))[0];
}

/**
 * The home classes a pupil can be put in: the active year's CLASS groups, and the following year's for a pupil who has
 * no class this year (next year's intake). A pupil who has one is moved by the läsårsskiftet.
 *
 * A pupil whose class is elsewhere — in last year's 7A while the activation
 * is still to come, or in a teaching group an old import made their home —
 * keeps that class in the list, so opening their form does not silently
 * change it. It is labelled with its year when the year is not the active
 * one ("8A (2026/27)"), which is the only thing telling it apart from the
 * active year's 8A. The following year's classes are labelled the same way.
 */
export function homeClassOptions(
  groups: readonly StudentGroup[] | undefined,
  years: readonly PlacementYear[] | undefined,
  activeYearId: string | null,
  currentGroupId: string | null,
): GroupOption[] {
  const options = groupsOfYear(groups, activeYearId)
    .filter((group) => group.kind === "CLASS")
    .map((group) => ({ id: group.id, label: group.name }));
  const current = currentGroupId === null ? undefined : groups?.find((group) => group.id === currentGroupId);
  if (current?.academicYearId !== activeYearId) {
    const next = nextYearOf(years, activeYearId);
    for (const group of groupsOfYear(groups, next?.id ?? null).filter((entry) => entry.kind === "CLASS")) {
      options.push({ id: group.id, label: groupLabel(group, years, activeYearId) });
    }
  }
  if (current && !options.some((option) => option.id === current.id)) {
    options.unshift({ id: current.id, label: groupLabel(current, years, activeYearId) });
  }
  return options;
}

/**
 * A group's name, with its year when that is not the active one: "8A" for
 * the active year's, "8A (2027/28)" for next year's. For lists that must
 * offer more than one year — class rules are written for next year's classes
 * before it is active, and attendance is reported for last year's after —
 * where filtering would hide what the admin came for.
 */
export function groupLabel(
  group: Pick<StudentGroup, "name" | "academicYearId">,
  years: readonly Pick<AcademicYear, "id" | "name">[] | undefined,
  activeYearId: string | null,
): string {
  if (group.academicYearId === activeYearId) return group.name;
  const year = years?.find((candidate) => candidate.id === group.academicYearId);
  return year ? `${group.name} (${year.name})` : group.name;
}
