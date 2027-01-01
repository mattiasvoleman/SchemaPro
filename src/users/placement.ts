import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * Which läsår a pupil's home class may be in (Users.studentGroupId): the active one, or the one that follows it,
 * where next year's intake is placed before the shift. Every door where somebody chooses a pupil's class asks here
 * (POST and PATCH /users, the batch an import makes, massflytt). The SS12000 push and sync choose among the active
 * läsår's classes only and leave a pupil placed in a later läsår where they are, each with a guard of its own
 * (integration/ss12000.service.ts, integration/ss12000-sync/diff.ts).
 *
 * ONE CLASS. A pupil has one home class, so a pupil who is in a class this year is not placed in next year's:
 * that would take them out of this year's class, lists and schedule the same day. The läsårsskiftet moves them
 * (activation-plan.ts). A pupil placed in next year's class is left where they are by the activation.
 */

/** The class is in a läsår that takes no pupils: a past one, or one beyond the next. */
export const STUDENT_CLASS_YEAR_NOT_OPEN = 'STUDENT_CLASS_YEAR_NOT_OPEN';
/** The pupil is in a class this year, so the class of next year is the läsårsskiftet's to give. */
export const STUDENT_HAS_CLASS_THIS_YEAR = 'STUDENT_HAS_CLASS_THIS_YEAR';

export interface PlacementYear {
  id: string;
  startDate: Date;
  isActive: boolean;
  predecessorId: string | null;
}

export interface PlacementYears {
  /** Null in a school with no active läsår, where nothing is refused: it is still being set up. */
  activeId: string | null;
  /** The active läsår's successor, or the first that starts after it where the school made one by hand. */
  nextId: string | null;
  /** Every läsår that starts after the active one. A class there is a place the pupil has not started in. */
  laterIds: ReadonlySet<string>;
}

export function placementYearsOf(years: readonly PlacementYear[]): PlacementYears {
  const active = years.find((year) => year.isActive);
  if (!active) return { activeId: null, nextId: null, laterIds: new Set() };
  const later = years
    .filter((year) => year.startDate.getTime() > active.startDate.getTime())
    .sort((a, b) => a.startDate.getTime() - b.startDate.getTime() || (a.id < b.id ? -1 : 1));
  const next = years.find((year) => year.predecessorId === active.id) ?? later[0];
  return { activeId: active.id, nextId: next?.id ?? null, laterIds: new Set(later.map((year) => year.id)) };
}

export async function readPlacementYears(tx: Prisma.TransactionClient, schoolId: string): Promise<PlacementYears> {
  const years = await tx.academicYear.findMany({
    where: { schoolId },
    select: { id: true, startDate: true, isActive: true, predecessorId: true },
  });
  return placementYearsOf(years);
}

/**
 * The waiting start of a pupil whose first day is after `day` (PupilChanges, 20270508090000): they are at the school in the
 * register, in no class, and have not started. Readable by an administrator alone, as every reader of startedBy is.
 */
export function startsAfter(day: Date): Prisma.PupilChangeWhereInput {
  return { kind: 'START', doneAt: null, date: { gt: day } };
}

/** A waiting start that will be made: no rule has refused it and its class is there. Its pupil is not "utan klass". */
export const PLANNED_START = { kind: 'START', doneAt: null, refusedAt: null, studentGroupId: { not: null } } satisfies Prisma.PupilChangeWhereInput;

/**
 * A planned start that is still to come on `day`, the school's today: one whose day has passed with the change unmade (the
 * job stood, or failed) counts as no start, and its pupil is "utan klass" again.
 */
export function plannedStartFrom(day: Date): Prisma.PupilChangeWhereInput {
  return { ...PLANNED_START, date: { gte: day } };
}

/**
 * The pupils who have started by `day`, for a reader that takes every pupil of the school: not one who is only placed,
 * whose class is in a läsår that is not the active one and starts after the day, and not one whose start is planned for a
 * later day. Spread into a `where` with no OR or NOT of its own.
 */
export function startedBy(day: Date): Prisma.UserWhereInput {
  return {
    OR: [{ studentGroupId: null }, { studentGroup: { academicYear: { OR: [{ isActive: true }, { startDate: { lte: day } }] } } }],
    NOT: { pupilChanges: { some: startsAfter(day) } },
  };
}

/** What to select of a pupil's class for `classLabel`. */
export const CLASS_WITH_YEAR = { name: true, academicYear: { select: { name: true, isActive: true, startDate: true } } } as const;

interface ClassWithYear {
  name: string;
  academicYear?: { name: string; isActive: boolean; startDate: Date } | null;
}

/**
 * A pupil's class as a list of the whole school says it: with its läsår while the pupil has not started in it
 * ("7A (2027/28)"), so that next year's 7A is not taken for this year's.
 */
export function classLabel(group: ClassWithYear | null | undefined, day: Date): string | null {
  if (!group) return null;
  const year = group.academicYear;
  return year && !year.isActive && year.startDate.getTime() > day.getTime() ? `${group.name} (${year.name})` : group.name;
}

/** The refusal of a class in this läsår for any pupil, or null. */
export function yearRefusal(years: PlacementYears, targetYearId: string): BadRequestException | null {
  if (years.activeId === null || targetYearId === years.activeId || targetYearId === years.nextId) return null;
  return new BadRequestException({
    message: 'Eleven kan bara läggas i en klass i det aktiva läsåret eller i det som följer närmast.',
    code: STUDENT_CLASS_YEAR_NOT_OPEN,
  });
}

/**
 * The refusal of a move to a class of `targetYearId` for a pupil who has a class now (`currentYearId`, null for
 * none) and is at the school (`isActive`). Somebody who has left is in no list of this year to be taken out of.
 */
export function moveRefusal(
  years: PlacementYears,
  targetYearId: string,
  current: { yearId: string | null; isActive: boolean },
): BadRequestException | ConflictException | null {
  const closed = yearRefusal(years, targetYearId);
  if (closed) return closed;
  if (years.activeId === null || targetYearId === years.activeId) return null;
  if (!current.isActive || current.yearId !== years.activeId) return null;
  return new ConflictException({
    message: 'Eleven går i en klass i år och flyttas till nästa års klass vid läsårsskiftet.',
    code: STUDENT_HAS_CLASS_THIS_YEAR,
  });
}
