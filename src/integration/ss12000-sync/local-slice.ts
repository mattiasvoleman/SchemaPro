import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { LocalSlice } from './diff';

/**
 * The part of the school a diff compares against, read in one transaction
 * (the sync principal's for a run, the admin's or the sync's for an apply),
 * and the hash that says whether it is still what the diff saw.
 *
 * With `lock`, every row the apply may write or rely on is first locked FOR
 * NO KEY UPDATE (users, groups, guardian links, teaching memberships, duty
 * links of the school) — the lock an UPDATE that changes no unique-indexed
 * column takes anyway, so it queues a concurrent PATCH exactly as the write
 * would and leaves inserts that merely reference these rows alone (see
 * PrismaService, "Which row lock"). Read after the lock, under READ
 * COMMITTED, the slice is what the apply will write against.
 */
export interface SliceReadOptions {
  lock: boolean;
}

export interface SourceBasis {
  modifiedCursor: Date | null;
  deletedCursor: Date | null;
  organisationIds: string[];
}

export interface SchoolSlice extends LocalSlice {
  timezone: string;
}

const day = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);

export async function readLocalSlice(tx: PrismaClient, schoolId: string, options: SliceReadOptions): Promise<SchoolSlice> {
  if (options.lock) {
    // The school's people, before any of their rows (20261112091000): a
    // guardian making a calendar feed takes this lock shared before it locks
    // the guardian's row and then the child's (app.calendar_feed_create). The
    // scan below locks in the table's order, which can be the child before
    // the guardian; without the lock first, each side could hold the row the
    // other waits for.
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`Users:${schoolId}`}, 0))`);
    await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "Users" WHERE "schoolId" = ${schoolId}::uuid FOR NO KEY UPDATE`);
    await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "StudentGroups" WHERE "schoolId" = ${schoolId}::uuid FOR NO KEY UPDATE`);
    await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "GuardianStudents" WHERE "schoolId" = ${schoolId}::uuid FOR NO KEY UPDATE`);
    await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "StudentGroupMembers" WHERE "schoolId" = ${schoolId}::uuid FOR NO KEY UPDATE`);
    await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "Ss12000DutyLinks" WHERE "schoolId" = ${schoolId}::uuid FOR NO KEY UPDATE`);
    // An admin's apply locks the units it may write; the sync principal has
    // no UPDATE arm on them, so for it this locks nothing, and it writes none.
    // A row lock queues no INSERT, so the school's unit lock too (migration
    // 20261031090000): a unit an admin adds meanwhile waits for the apply.
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`SchoolUnits:${schoolId}`}, 0))`);
    await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "SchoolUnits" WHERE "schoolId" = ${schoolId}::uuid FOR NO KEY UPDATE`);
  }
  const [school, users, groups, members, links, dutyLinks, years, deactivations, units, protections] = await Promise.all([
    tx.school.findFirst({ where: { id: schoolId }, select: { name: true, timezone: true } }),
    tx.user.findMany({
      where: { schoolId },
      select: {
        id: true,
        role: true,
        firstName: true,
        lastName: true,
        email: true,
        isActive: true,
        studentGroupId: true,
        ss12000Id: true,
        invitedAt: true,
        updatedAt: true,
        // PupilAdultDates: the sync reads and writes its own school's, as an administrator does.
        adultDate: { select: { adultFrom: true, fromRegister: true } },
      },
      orderBy: { id: 'asc' },
    }),
    tx.studentGroup.findMany({
      where: { schoolId },
      select: { id: true, name: true, kind: true, academicYearId: true, gradeLevel: true, ss12000Id: true, updatedAt: true },
      orderBy: { id: 'asc' },
    }),
    tx.studentGroupMember.findMany({ where: { schoolId }, select: { studentGroupId: true, studentId: true } }),
    tx.guardianStudent.findMany({ where: { schoolId }, select: { guardianId: true, studentId: true, origin: true } }),
    tx.ss12000DutyLink.findMany({
      where: { schoolId },
      select: { id: true, userId: true, academicYearId: true, ss12000DutyId: true, dutyRole: true, startDate: true, endDate: true, endedAt: true },
      orderBy: { id: 'asc' },
    }),
    tx.academicYear.findMany({
      where: { schoolId },
      select: { id: true, startDate: true, endDate: true, isActive: true, gradeNumbering: true },
      orderBy: { startDate: 'asc' },
    }),
    // When an applied sync change last deactivated each person: a person an
    // admin deactivated (or touched) since is not the sync's to reactivate.
    tx.ss12000SyncChange.findMany({
      where: { schoolId, op: 'DEACTIVATE', applied: true, localId: { not: null } },
      select: { localId: true, runId: true },
    }),
    tx.schoolUnit.findMany({
      where: { schoolId },
      select: { id: true, name: true, code: true, schoolTypes: true, gradeFrom: true, gradeTo: true, ss12000Id: true, updatedAt: true },
      orderBy: { id: 'asc' },
    }),
    // The marks of a protected identity (20270107090000): what the diff sets
    // or lifts against. Not in the basis hash: a mark set or removed between
    // the diff and the apply meets an insert that skips it or a delete that
    // finds nothing, never a wrong write, and a run is not made stale for it.
    tx.personProtection.findMany({ where: { schoolId }, select: { userId: true, source: true, kind: true }, orderBy: { userId: 'asc' } }),
  ]);
  const runIds = [...new Set(deactivations.map((change) => change.runId))];
  const runs = runIds.length
    ? await tx.ss12000SyncRun.findMany({ where: { id: { in: runIds }, schoolId }, select: { id: true, appliedAt: true } })
    : [];
  const appliedAt = new Map(runs.map((run) => [run.id, run.appliedAt]));
  const lastSyncDeactivation = new Map<string, number>();
  for (const change of deactivations) {
    const at = appliedAt.get(change.runId)?.getTime();
    if (at === undefined || !change.localId) continue;
    lastSyncDeactivation.set(change.localId, Math.max(at, lastSyncDeactivation.get(change.localId) ?? 0));
  }

  return {
    schoolName: school?.name ?? '',
    timezone: school?.timezone ?? 'Europe/Stockholm',
    users: users.map((user) => {
      const deactivatedAt = lastSyncDeactivation.get(user.id);
      return {
        id: user.id,
        role: user.role,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        isActive: user.isActive,
        studentGroupId: user.studentGroupId,
        ss12000Id: user.ss12000Id,
        invited: user.invitedAt !== null,
        updatedAt: user.updatedAt,
        adultFrom: day(user.adultDate?.adultFrom ?? null),
        adultFromRegister: user.adultDate?.fromRegister ?? false,
        deactivatedBySync: !user.isActive && deactivatedAt !== undefined && user.updatedAt.getTime() <= deactivatedAt,
      };
    }),
    groups: groups.map((group) => ({ ...group })),
    teachingMembers: members,
    guardianLinks: links,
    dutyLinks: dutyLinks.map((link) => ({
      id: link.id,
      userId: link.userId,
      academicYearId: link.academicYearId,
      ss12000DutyId: link.ss12000DutyId,
      dutyRole: link.dutyRole,
      startDate: day(link.startDate) ?? '',
      endDate: day(link.endDate),
      ended: link.endedAt !== null,
    })),
    years: years.map((year) => ({
      id: year.id,
      startDate: day(year.startDate) ?? '',
      endDate: day(year.endDate) ?? '',
      isActive: year.isActive,
      // Only when tioårig: a nine-year year is the row it always was.
      ...(year.gradeNumbering === 'TIOARIG' ? { gradeNumbering: year.gradeNumbering } : {}),
    })),
    units: units.map((unit) => ({ ...unit, schoolTypes: [...unit.schoolTypes] })),
    protections,
    lastAppliedAt: null,
  };
}

/**
 * sha256 over the canonical JSON of every compared column of the slice, the
 * active year and the source's cursors and organisations. Order-independent:
 * every list is sorted before hashing. The apply recomputes it against the
 * rows it has locked and refuses a diff whose basis moved (409
 * SS12000_DIFF_STALE).
 */
export function basisHash(slice: LocalSlice, source: SourceBasis): string {
  const sortBy = <T>(rows: T[], key: (row: T) => string) => [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const canonical = {
    users: sortBy(slice.users, (u) => u.id).map((u) => [
      u.id, u.role, u.firstName, u.lastName, u.email?.toLowerCase() ?? null, u.isActive, u.studentGroupId, u.ss12000Id, u.invited,
      // Only where there is a day of age (K6b): a school without one hashes as it did, and a day set or moved between the
      // dry run and the apply, by hand or by the register, makes the run stale.
      ...(u.adultFrom ? [u.adultFrom, u.adultFromRegister] : []),
    ]),
    groups: sortBy(slice.groups, (g) => g.id).map((g) => [g.id, g.name, g.kind, g.academicYearId, g.gradeLevel, g.ss12000Id]),
    members: slice.teachingMembers.map((m) => `${m.studentGroupId}|${m.studentId}`).sort(),
    links: slice.guardianLinks.map((l) => `${l.guardianId}|${l.studentId}|${l.origin}`).sort(),
    duties: sortBy(slice.dutyLinks, (d) => d.id).map((d) => [
      d.id, d.userId, d.academicYearId, d.ss12000DutyId, d.dutyRole, d.startDate, d.endDate, d.ended,
    ]),
    activeYear: slice.years.find((year) => year.isActive)?.id ?? null,
    // Only when the school has units: a school without any hashes as it did
    // before skolenheter, so a dry run made before them still applies.
    ...((slice.units ?? []).length > 0
      ? {
          units: sortBy(slice.units!, (u) => u.id).map((u) => [
            u.id, u.name, u.code, [...u.schoolTypes].sort().join(','), u.gradeFrom, u.gradeTo, u.ss12000Id,
          ]),
        }
      : {}),
    source: {
      modifiedCursor: source.modifiedCursor?.toISOString() ?? null,
      deletedCursor: source.deletedCursor?.toISOString() ?? null,
      organisationIds: [...source.organisationIds].sort(),
    },
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
