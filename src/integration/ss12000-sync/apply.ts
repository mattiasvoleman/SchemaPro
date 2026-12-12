import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient, type SchoolUnitType } from '@prisma/client';
import { parseUtcDate } from '../../calendar/publish-days';
import { normaliseUnitTypes, SCHOOL_UNIT_TYPES, spansOverlap } from '../../school-units/school-unit-map';
import type { ChangeEntity, ChangeOp, ProtectionKind } from './diff';

/**
 * Writes the selected changes of a diff, in one transaction the caller
 * opened (the admin's, or the sync principal's for a scheduled auto-apply),
 * in dependency order:
 *
 *   skolenheter (create, link, update) -> groups (create, link, rename) ->
 *   persons (create, link, relink, names, reactivate) -> marks of a
 *   protected identity -> class moves -> teaching-group adds -> guardian
 *   links -> duty links -> deactivations -> e-mail addresses
 *
 * so a pupil created in this apply can be moved into a class created in it,
 * and a guardian linked in it can be linked to a child. A change that
 * depends on a person or group (a name, a class move, a group member, a
 * guardian link, a duty link) is resolved ONLY by the SOURCE's id: through
 * a row linked before this apply, or one this apply links, relinks or
 * creates. A local id the diff carries is never trusted for it, so when the
 * admin deselects a LINK ("not the same person"), the row the address
 * matched gets nothing — no name, no class, no guardian. A change whose
 * reference does not resolve is skipped with SS12000_DEPENDENCY_NOT_APPLIED
 * and stays unapplied. A member the source puts in a half of a class
 * (Halvklasser, 20261113090000) who is not that class's pupil now, or who is
 * in its other half, is skipped with SS12000_HALF_MEMBER_NOT_IN_CLASS: the
 * database refuses such a row, and one refusal would take the whole apply
 * with it, every night.
 *
 * Every write follows the column rules today's writers follow:
 *
 *   * A person is created as a catalogue row, exactly as UsersService.create
 *     does without sendInvitation: a placeholder authId (randomUUID) that
 *     matches no Supabase identity and invitedAt NULL. No identity is made
 *     and no mail sent; the person appears on the provisioning list.
 *   * A class is written by the statement that checks the role
 *     (`... WHERE role = 'STUDENT'`, as the v1 import does), so a row that
 *     became a teacher meanwhile is never put in a class; P4's trigger
 *     records the move.
 *   * A deactivation never touches a SCHOOL_ADMIN.
 *   * Writes are batched (createMany; UPDATE … FROM (VALUES …) in chunks of
 *     500) so a first apply of a few thousand rows fits the transaction.
 *   * updatedAt is the apply's own stamp, the same value the source's
 *     lastAppliedAt gets, so the apply's own writes never read as a local
 *     edit made after it.
 *
 *   * A skolenhet is written only when no other unit holds its code or an
 *     årskurs of its span, judged against the units as this apply leaves
 *     them (SCHOOL_UNIT_CODE_TAKEN, SCHOOL_UNIT_SPAN_OVERLAP): the unique
 *     index and the span trigger would otherwise fail the whole apply.
 *
 *   * A person the register marks as protected is never in Rastra unmarked
 *     once the apply has made them: the create, link or relink of such a
 *     person writes the mark (PersonProtections, source SS12000) with it,
 *     and a PROTECTION ADD marks one linked before, or the one local row
 *     the diff matched by address (after.byAddress) whether or not its LINK
 *     is applied. A PROTECTION END lifts the mark the sync wrote, and only
 *     that row: an administrator's mark is a row of its own and stands. They
 *     name the person by the source's id, in the change's after, as a duty
 *     link does; an END the database refuses (only those who decide lift a
 *     mark) is skipped with SS12000_PROTECTION_NOT_LIFTED. Each mark the sync
 *     writes carries the register's kind when the change does (after.kind,
 *     after.protectionKind on a person change; 20270111090000), and a
 *     PROTECTION UPDATE gives the sync's mark the register's kind; one gone
 *     since the diff is skipped with SS12000_TARGET_CHANGED. A mark set on
 *     the address alone holds no kind; the person's LINK or RELINK gives it
 *     the kind, in the same apply or a later one.
 *
 * Nothing else is deleted: no other statement here removes a row.
 */
export interface StoredChange {
  id: string;
  seq: number;
  entity: ChangeEntity;
  op: ChangeOp;
  externalId: string | null;
  localId: string | null;
  after: Record<string, unknown> | null;
  /** The diff's flag, held while the run is DIFF_READY: the change is about a person the register marks as protected. */
  protectedIdentity: boolean;
}

export interface ApplyOutcome {
  applied: string[];
  skipped: Array<{ id: string; code: string; entity: ChangeEntity; externalId: string | null }>;
}

const CHUNK = 500;

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
/** A kind of protection as the diff wrote it, or none. */
const kindIn = (value: unknown): ProtectionKind | null =>
  value === 'SEKRETESSMARKERING' || value === 'SKYDDAD_FOLKBOKFORING' ? value : null;
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) ? value : null);

function chunks<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < rows.length; at += CHUNK) out.push(rows.slice(at, at + CHUNK));
  return out;
}

/**
 * LINK, RELINK and GROUP LINK, one statement for each chunk of 500 and not one for each row (E5a, the review of the time limits, the admin's apply). A first apply of a school that
 * already has its people links every one of them: a statement each was 3 115 statements and 53 s at 17 ms for 3 060 people, in a transaction of 120 s.
 *
 * What a row at a time did is kept. The changes are taken in `seq` order. A change with no local row or no source id is neither applied nor skipped. Of the changes that name the
 * same local row only the first can link it (the row has a source id from then on), and the others are skipped as SS12000_TARGET_CHANGED, as the second statement for the row
 * was (its `ss12000Id IS NULL` no longer held). A change whose row is not what the diff saw (linked, deactivated, another school's, an administrator's for a relink, gone) is
 * skipped the same way: the statement returns the rows it linked, and the change's row is among them or it is not. Applied and skipped come out in `seq` order, as before. Two
 * changes that give two rows one source id break the unique index in the statement, as the second row's statement did, and the apply fails whole.
 */
async function linkByStatement(
  tx: PrismaClient,
  changes: StoredChange[],
  statement: (claims: StoredChange[]) => Prisma.Sql,
  linked: (change: StoredChange) => void,
  refused: (change: StoredChange) => void,
): Promise<void> {
  // A uuid is the same row whatever case it is written in: the statement answers `id::text`, which is lower case, and a change's id is compared as the database writes it.
  const idOf = (id: string) => id.toLowerCase();
  const seen = new Set<string>();
  const claims: StoredChange[] = [];
  const named: StoredChange[] = [];
  for (const change of changes) {
    if (!change.localId || !change.externalId) continue;
    named.push(change);
    if (!seen.has(idOf(change.localId))) {
      seen.add(idOf(change.localId));
      claims.push(change);
    }
  }
  const got = new Set<string>();
  for (const rows of chunks(claims)) {
    for (const row of (await tx.$queryRaw<Array<{ id: string }>>(statement(rows))) ?? []) got.add(idOf(row.id));
  }
  const winners = new Set(claims);
  for (const change of named) {
    if (winners.has(change) && got.has(idOf(change.localId!))) linked(change);
    else refused(change);
  }
}

/**
 * The member changes that would put a pupil in a half of a class they are
 * not in — by the member trigger's rule, the half's class or its
 * predecessor, read after this apply's own class moves — or in the class's
 * other half, already or earlier in this apply. Two reads, and only when a
 * change names a half.
 */
async function membersOutsideTheirHalf(
  tx: PrismaClient,
  adding: ReadonlyArray<{ change: StoredChange; groupId: string; userId: string }>,
): Promise<Set<string>> {
  const refused = new Set<string>();
  if (adding.length === 0) return refused;
  const halves = await tx.studentGroup.findMany({
    where: { id: { in: [...new Set(adding.map((row) => row.groupId))] }, halfOfId: { not: null } },
    select: { id: true, halfOfId: true, halfOf: { select: { predecessorId: true } } },
  });
  if (halves.length === 0) return refused;
  const halfById = new Map(halves.map((half) => [half.id, half]));
  const pupils = [...new Set(adding.filter((row) => halfById.has(row.groupId)).map((row) => row.userId))];
  const homeOf = new Map(
    (await tx.user.findMany({ where: { id: { in: pupils } }, select: { id: true, studentGroupId: true } })).map(
      (user) => [user.id, user.studentGroupId],
    ),
  );
  const placedIn = new Map(
    (
      await tx.studentGroupMember.findMany({
        where: { studentId: { in: pupils }, halfOfId: { not: null } },
        select: { studentId: true, studentGroupId: true, halfOfId: true },
      })
    ).map((row) => [`${row.halfOfId}|${row.studentId}`, row.studentGroupId]),
  );
  for (const { change, groupId, userId } of adding) {
    const half = halfById.get(groupId);
    if (!half?.halfOfId) continue;
    const home = homeOf.get(userId) ?? null;
    const inTheClass = home !== null && (home === half.halfOfId || home === half.halfOf?.predecessorId);
    const placed = placedIn.get(`${half.halfOfId}|${userId}`);
    if (!inTheClass || (placed !== undefined && placed !== groupId)) {
      refused.add(change.id);
      continue;
    }
    placedIn.set(`${half.halfOfId}|${userId}`, groupId);
  }
  return refused;
}

export async function applyChanges(
  tx: PrismaClient,
  schoolId: string,
  selected: StoredChange[],
  stamp: Date,
): Promise<ApplyOutcome> {
  const outcome: ApplyOutcome = { applied: [], skipped: [] };
  const applied = new Set<string>();
  const done = (change: StoredChange) => {
    outcome.applied.push(change.id);
    applied.add(change.id);
  };
  const skip = (change: StoredChange, code: string) =>
    outcome.skipped.push({ id: change.id, code, entity: change.entity, externalId: change.externalId });
  const of = (entity: ChangeEntity, op: ChangeOp) =>
    selected.filter((change) => change.entity === entity && change.op === op).sort((a, b) => a.seq - b.seq);

  // Source id -> local id, for every row linked before this apply.
  const userByExt = new Map<string, string>();
  const groupByExt = new Map<string, string>();
  for (const user of await tx.user.findMany({ where: { schoolId, ss12000Id: { not: null } }, select: { id: true, ss12000Id: true } })) {
    if (user.ss12000Id) userByExt.set(user.ss12000Id, user.id);
  }
  for (const group of await tx.studentGroup.findMany({ where: { schoolId, ss12000Id: { not: null } }, select: { id: true, ss12000Id: true } })) {
    if (group.ss12000Id) groupByExt.set(group.ss12000Id, group.id);
  }
  const userOf = (change: StoredChange): string | null => (change.externalId ? userByExt.get(change.externalId) ?? null : null);
  const groupOf = (change: StoredChange): string | null => {
    const groupExt = str(change.after?.['groupExternalId']);
    return groupExt ? groupByExt.get(groupExt) ?? null : null;
  };
  const personOf = (key: string) => (change: StoredChange): string | null => {
    const id = str(change.after?.[key]);
    return id ? userByExt.get(id) ?? null : null;
  };

  // --- skolenheter ------------------------------------------------------------
  await applyUnits(tx, schoolId, of, stamp, done, skip);

  // --- groups ---------------------------------------------------------------
  const groupCreates = of('GROUP', 'CREATE').filter((change) => change.externalId && change.after);
  const groupRows = groupCreates.map((change) => {
    const id = randomUUID();
    groupByExt.set(change.externalId!, id);
    done(change);
    return {
      id,
      schoolId,
      academicYearId: str(change.after!['academicYearId'])!,
      name: str(change.after!['name'])!,
      kind: change.after!['kind'] === 'TEACHING_GROUP' ? ('TEACHING_GROUP' as const) : ('CLASS' as const),
      gradeLevel: num(change.after!['gradeLevel']),
      ss12000Id: change.externalId!,
      updatedAt: stamp,
    };
  });
  for (const rows of chunks(groupRows)) await tx.studentGroup.createMany({ data: rows });

  await linkByStatement(
    tx,
    of('GROUP', 'LINK'),
    (claims) => Prisma.sql`
      UPDATE "StudentGroups" g SET "ss12000Id" = v.ext, "updatedAt" = ${stamp}
        FROM unnest(${claims.map((claim) => claim.localId)}::uuid[], ${claims.map((claim) => claim.externalId)}::uuid[]) AS v(id, ext)
       WHERE g."id" = v.id AND g."schoolId" = ${schoolId}::uuid AND g."ss12000Id" IS NULL
      RETURNING g."id"::text AS "id"`,
    (change) => {
      groupByExt.set(change.externalId!, change.localId!);
      done(change);
    },
    (change) => skip(change, 'SS12000_TARGET_CHANGED'),
  );
  for (const change of of('GROUP', 'UPDATE')) {
    const name = str(change.after?.['name']);
    if (!change.localId || !name) continue;
    await tx.studentGroup.updateMany({ where: { id: change.localId, schoolId }, data: { name, updatedAt: stamp } });
    done(change);
  }

  // --- persons --------------------------------------------------------------
  const personCreates = of('PERSON', 'CREATE').filter((change) => change.externalId && change.after);
  // The day a pupil is of age (K6b), where the register gave a birth date: its own table, written after the person.
  const createdDays: Array<{ userId: string; schoolId: string; adultFrom: Date; fromRegister: true }> = [];
  const personRows = personCreates.map((change) => {
    const id = randomUUID();
    userByExt.set(change.externalId!, id);
    done(change);
    const raw = change.after!['role'];
    const role: 'STUDENT' | 'TEACHER' | 'GUARDIAN' = raw === 'STUDENT' || raw === 'TEACHER' ? raw : 'GUARDIAN';
    return {
      id,
      schoolId,
      // A catalogue row: no Supabase identity, no mail (UsersService.create's rule).
      authId: randomUUID(),
      invitedAt: null,
      role,
      firstName: str(change.after!['firstName'])!,
      lastName: str(change.after!['lastName'])!,
      email: str(change.after!['email'])!,
      ss12000Id: change.externalId!,
      updatedAt: stamp,
    };
  });
  for (const rows of chunks(personRows)) await tx.user.createMany({ data: rows });
  for (const [index, change] of personCreates.entries()) {
    const born = str(change.after!['adultFrom']);
    const person = personRows[index]!;
    if (person.role === 'STUDENT' && born) createdDays.push({ userId: person.id, schoolId, adultFrom: parseUtcDate(born)!, fromRegister: true });
  }
  for (const rows of chunks(createdDays)) await tx.pupilAdultDate.createMany({ data: rows });

  // A LINK needs an active row, a RELINK links a row that was deactivated and wakes it (never an administrator's).
  await linkByStatement(
    tx,
    of('PERSON', 'LINK'),
    (claims) => Prisma.sql`
      UPDATE "Users" u SET "ss12000Id" = v.ext, "updatedAt" = ${stamp}
        FROM unnest(${claims.map((claim) => claim.localId)}::uuid[], ${claims.map((claim) => claim.externalId)}::uuid[]) AS v(id, ext)
       WHERE u."id" = v.id AND u."schoolId" = ${schoolId}::uuid AND u."ss12000Id" IS NULL AND u."isActive" = true
      RETURNING u."id"::text AS "id"`,
    (change) => {
      userByExt.set(change.externalId!, change.localId!);
      done(change);
    },
    (change) => skip(change, 'SS12000_TARGET_CHANGED'),
  );
  await linkByStatement(
    tx,
    of('PERSON', 'RELINK'),
    (claims) => Prisma.sql`
      UPDATE "Users" u SET "ss12000Id" = v.ext, "isActive" = true, "updatedAt" = ${stamp}
        FROM unnest(${claims.map((claim) => claim.localId)}::uuid[], ${claims.map((claim) => claim.externalId)}::uuid[]) AS v(id, ext)
       WHERE u."id" = v.id AND u."schoolId" = ${schoolId}::uuid AND u."ss12000Id" IS NULL AND u."role" <> 'SCHOOL_ADMIN'
      RETURNING u."id"::text AS "id"`,
    (change) => {
      userByExt.set(change.externalId!, change.localId!);
      done(change);
    },
    (change) => skip(change, 'SS12000_TARGET_CHANGED'),
  );

  const names: Array<{ change: StoredChange; userId: string }> = [];
  for (const change of of('PERSON', 'UPDATE').filter((c) => typeof c.after?.['firstName'] === 'string')) {
    const userId = userOf(change);
    if (!userId) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    names.push({ change, userId });
  }
  for (const rows of chunks(names)) {
    const values = rows.map(
      ({ change, userId }) => Prisma.sql`(${userId}::uuid, ${str(change.after!['firstName'])}, ${str(change.after!['lastName'])})`,
    );
    await tx.$executeRaw(Prisma.sql`
      UPDATE "Users" u
         SET "firstName" = v.first_name, "lastName" = v.last_name, "updatedAt" = ${stamp}
        FROM (VALUES ${Prisma.join(values)}) AS v(id, first_name, last_name)
       WHERE u."id" = v.id AND u."schoolId" = ${schoolId}::uuid AND u."role" <> 'SCHOOL_ADMIN'`);
    rows.forEach(({ change }) => done(change));
  }

  // The day a pupil is of age (K6b): a pupil's alone, as the table's trigger holds.
  const days: Array<{ change: StoredChange; userId: string }> = [];
  for (const change of of('PERSON', 'UPDATE').filter((c) => typeof c.after?.['adultFrom'] === 'string')) {
    const userId = userOf(change);
    if (!userId) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    days.push({ change, userId });
  }
  for (const rows of chunks(days)) {
    const values = rows.map(({ change, userId }) => Prisma.sql`(${userId}::uuid, ${str(change.after!['adultFrom'])}::date)`);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom", "fromRegister")
      SELECT u."id", u."schoolId", v.adult_from, true
        FROM (VALUES ${Prisma.join(values)}) AS v(id, adult_from)
        JOIN "Users" u ON u."id" = v.id AND u."schoolId" = ${schoolId}::uuid AND u."role" = 'STUDENT'
      ON CONFLICT ("userId") DO UPDATE SET "adultFrom" = excluded."adultFrom", "fromRegister" = true`);
    rows.forEach(({ change }) => done(change));
  }
  for (const change of of('PERSON', 'REACTIVATE')) {
    if (!change.localId) continue;
    await tx.user.updateMany({
      where: { id: change.localId, schoolId, isActive: false, role: { not: 'SCHOOL_ADMIN' } },
      data: { isActive: true, updatedAt: stamp },
    });
    done(change);
  }

  // --- marks of a protected identity (20270107090000) --------------------------
  // Each mark with the register's kind (20270111090000), when the change
  // carries one: what the SS12000 provider passes on.
  const marking = new Map<string, ProtectionKind | null>();
  const toMark = (userId: string, kind: ProtectionKind | null) => marking.set(userId, marking.get(userId) ?? kind);
  // The persons this apply creates, links or relinks: linked now, so their
  // mark holds the register's kind, also one the sync set before on the
  // address alone, with none (review of #265, N3).
  const linkedNow = new Map<string, ProtectionKind | null>();
  for (const op of ['CREATE', 'LINK', 'RELINK'] as const) {
    for (const change of of('PERSON', op)) {
      const userId = change.protectedIdentity && applied.has(change.id) ? userOf(change) : null;
      if (!userId) continue;
      const kind = kindIn(change.after?.['protectionKind']);
      toMark(userId, kind);
      linkedNow.set(userId, kind);
    }
  }
  // A person matched by address and not linked (after.byAddress) is marked,
  // or a mark so made lifted, by the local row the diff matched, whether or
  // not its LINK is applied: marking only keeps a person out of files, so
  // this is the one change that may name a local row the source id does
  // not reach. The row must still be the school's, and an ADD's row must
  // still have the address it was matched by.
  const viaAddress = [...of('PROTECTION', 'ADD'), ...of('PROTECTION', 'UPDATE'), ...of('PROTECTION', 'END')].filter(
    (change) => !personOf('personExternalId')(change) && change.after?.['byAddress'] === true,
  );
  const addressRows = new Map(
    (viaAddress.length === 0
      ? []
      : await tx.user.findMany({
          where: { schoolId, id: { in: [...new Set(viaAddress.map((change) => str(change.after?.['userLocalId'])).filter((id): id is string => id !== null))] } },
          select: { id: true, email: true },
        })
    ).flatMap((user) => (user.email === null ? [] : ([[user.id, user.email.trim().toLowerCase()]] as const))),
  );
  const byAddress = (change: StoredChange): string | null => {
    const local = str(change.after?.['userLocalId']);
    if (change.after?.['byAddress'] !== true || !local || !addressRows.has(local)) return null;
    const email = str(change.after?.['email']);
    return email === null || addressRows.get(local) === email ? local : null;
  };
  for (const change of of('PROTECTION', 'ADD')) {
    const userId = personOf('personExternalId')(change) ?? byAddress(change);
    if (!userId) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    toMark(userId, kindIn(change.after?.['kind']));
    done(change);
  }
  for (const rows of chunks([...marking.keys()].sort())) {
    await tx.personProtection.createMany({
      data: rows.map((userId) => ({ userId, schoolId, source: 'SS12000' as const, kind: marking.get(userId) ?? null })),
      skipDuplicates: true,
    });
  }
  const byKind = new Map<ProtectionKind | null, string[]>();
  for (const [userId, kind] of linkedNow) byKind.set(kind, [...(byKind.get(kind) ?? []), userId]);
  for (const [kind, users] of byKind) {
    for (const rows of chunks(users.sort())) {
      await tx.personProtection.updateMany({ where: { schoolId, userId: { in: rows }, source: 'SS12000' }, data: { kind } });
    }
  }
  // The register's kind on a mark the sync holds. A mark gone since the diff
  // (an administrator removed it) is not written again by a change of kind.
  const rekinding = new Map<ProtectionKind | null, Array<{ userId: string; change: StoredChange }>>();
  for (const change of of('PROTECTION', 'UPDATE')) {
    const userId = personOf('personExternalId')(change) ?? byAddress(change);
    if (!userId) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    const kind = kindIn(change.after?.['kind']);
    rekinding.set(kind, [...(rekinding.get(kind) ?? []), { userId, change }]);
  }
  for (const [kind, rows] of rekinding) {
    await tx.personProtection.updateMany({
      where: { schoolId, userId: { in: rows.map((row) => row.userId) }, source: 'SS12000' },
      data: { kind },
    });
    const held = new Set(
      (
        await tx.personProtection.findMany({
          where: { schoolId, userId: { in: rows.map((row) => row.userId) }, source: 'SS12000' },
          select: { userId: true },
        })
      ).map((row) => row.userId),
    );
    for (const { userId, change } of rows) {
      if (held.has(userId)) done(change);
      else skip(change, 'SS12000_TARGET_CHANGED');
    }
  }
  const lifting = new Map<string, StoredChange>();
  for (const change of of('PROTECTION', 'END')) {
    const userId = personOf('personExternalId')(change) ?? byAddress(change);
    if (!userId) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    lifting.set(userId, change);
  }
  for (const rows of chunks([...lifting.keys()].sort())) {
    await tx.personProtection.deleteMany({ where: { schoolId, userId: { in: rows }, source: 'SS12000' } });
  }
  // Lifting is a decision: the database lets only those who decide remove a
  // mark (person_protections_admin_delete). A mark still there was not lifted.
  const kept = new Set(
    lifting.size === 0
      ? []
      : (
          await tx.personProtection.findMany({
            where: { schoolId, userId: { in: [...lifting.keys()] }, source: 'SS12000' },
            select: { userId: true },
          })
        ).map((row) => row.userId),
  );
  for (const [userId, change] of lifting) {
    if (kept.has(userId)) skip(change, 'SS12000_PROTECTION_NOT_LIFTED');
    else done(change);
  }

  // --- class moves (role-guarded; P4's trigger records each) -----------------
  const moves: Array<{ change: StoredChange; userId: string; groupId: string }> = [];
  for (const change of of('CLASS_MEMBERSHIP', 'MOVE')) {
    const userId = userOf(change);
    const groupId = groupOf(change);
    if (!userId || !groupId) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    moves.push({ change, userId, groupId });
  }
  for (const rows of chunks(moves)) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "Users" u
         SET "studentGroupId" = v.group_id, "updatedAt" = ${stamp}
        FROM (VALUES ${Prisma.join(rows.map((row) => Prisma.sql`(${row.userId}::uuid, ${row.groupId}::uuid)`))}) AS v(id, group_id)
       WHERE u."id" = v.id AND u."schoolId" = ${schoolId}::uuid AND u."role" = 'STUDENT'
         AND u."studentGroupId" IS DISTINCT FROM v.group_id`);
    rows.forEach((row) => done(row.change));
  }

  // --- teaching-group members -------------------------------------------------
  const memberRows: Array<{ schoolId: string; studentGroupId: string; studentId: string }> = [];
  const adding: Array<{ change: StoredChange; groupId: string; userId: string }> = [];
  for (const change of of('GROUP_MEMBERSHIP', 'ADD')) {
    const userId = userOf(change);
    const groupId = groupOf(change);
    if (!userId || !groupId) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    adding.push({ change, groupId, userId });
  }
  const outsideTheirHalf = await membersOutsideTheirHalf(tx, adding);
  for (const { change, groupId, userId } of adding) {
    if (outsideTheirHalf.has(change.id)) {
      skip(change, 'SS12000_HALF_MEMBER_NOT_IN_CLASS');
      continue;
    }
    memberRows.push({ schoolId, studentGroupId: groupId, studentId: userId });
    done(change);
  }
  for (const rows of chunks(memberRows)) await tx.studentGroupMember.createMany({ data: rows, skipDuplicates: true });

  // --- guardian links -----------------------------------------------------------
  const linkRows: Array<{ schoolId: string; guardianId: string; studentId: string; origin: 'SS12000' }> = [];
  for (const change of of('RESPONSIBLE', 'ADD')) {
    const studentId = userOf(change);
    const guardianId = personOf('guardianExternalId')(change);
    if (!studentId || !guardianId) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    linkRows.push({ schoolId, guardianId, studentId, origin: 'SS12000' });
    done(change);
  }
  for (const rows of chunks(linkRows)) await tx.guardianStudent.createMany({ data: rows, skipDuplicates: true });

  // --- duty links -----------------------------------------------------------------
  const dutyRows: Prisma.Ss12000DutyLinkCreateManyInput[] = [];
  for (const change of of('DUTY_LINK', 'ADD')) {
    const userId = personOf('personExternalId')(change);
    const academicYearId = str(change.after?.['academicYearId']);
    const startDate = str(change.after?.['startDate']);
    if (!userId || !academicYearId || !startDate || !change.externalId) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    const endDate = str(change.after?.['endDate']);
    dutyRows.push({
      schoolId,
      userId,
      academicYearId,
      ss12000DutyId: change.externalId,
      dutyRole: str(change.after?.['dutyRole']) ?? 'Lärare',
      startDate: new Date(`${startDate}T00:00:00Z`),
      endDate: endDate ? new Date(`${endDate}T00:00:00Z`) : null,
      updatedAt: stamp,
    });
    done(change);
  }
  for (const rows of chunks(dutyRows)) await tx.ss12000DutyLink.createMany({ data: rows, skipDuplicates: true });
  for (const change of of('DUTY_LINK', 'UPDATE')) {
    const userId = personOf('personExternalId')(change);
    const startDate = str(change.after?.['startDate']);
    if (!change.localId || !userId || !startDate) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    const endDate = str(change.after?.['endDate']);
    await tx.ss12000DutyLink.updateMany({
      where: { id: change.localId, schoolId },
      data: {
        userId,
        dutyRole: str(change.after?.['dutyRole']) ?? 'Lärare',
        startDate: new Date(`${startDate}T00:00:00Z`),
        endDate: endDate ? new Date(`${endDate}T00:00:00Z`) : null,
        endedAt: null,
        updatedAt: stamp,
      },
    });
    done(change);
  }
  const ended = of('DUTY_LINK', 'END').filter((change) => change.localId);
  if (ended.length > 0) {
    await tx.ss12000DutyLink.updateMany({
      where: { id: { in: ended.map((change) => change.localId!) }, schoolId, endedAt: null },
      data: { endedAt: stamp, updatedAt: stamp },
    });
    ended.forEach(done);
  }

  // --- deactivations (never an admin; P4's trigger closes the class segment) ---------
  const deactivations = of('PERSON', 'DEACTIVATE').filter((change) => change.localId);
  for (const rows of chunks(deactivations)) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "Users"
         SET "isActive" = false, "updatedAt" = ${stamp}
       WHERE "schoolId" = ${schoolId}::uuid
         AND "id" IN (${Prisma.join(rows.map((change) => Prisma.sql`${change.localId}::uuid`))})
         AND "role" <> 'SCHOOL_ADMIN' AND "isActive"`);
    rows.forEach(done);
  }

  // --- e-mail addresses, last ---------------------------------------------------
  // An address is a key of Users (Users_schoolId_email_key), so changing one
  // locks the person's row FOR UPDATE until the apply commits, and a register
  // save that names the person (a pupil given a new record, the teacher
  // recording, a guardian it alerts) waits for that row at its foreign keys.
  // Written last, the row is held for the rest of this loop and the caller's
  // bookkeeping, not for the whole apply. One statement each, in the source's
  // order, as before: one statement for all would check the unique index row
  // by row in an order of its own, and could refuse an address another person
  // gives up in the same apply.
  for (const change of of('PERSON', 'UPDATE').filter((c) => typeof c.after?.['email'] === 'string')) {
    if (!change.localId) continue;
    await tx.user.updateMany({
      where: { id: change.localId, schoolId, role: { not: 'SCHOOL_ADMIN' } },
      data: { email: str(change.after!['email'])!, updatedAt: stamp },
    });
    done(change);
  }

  return outcome;
}

type Unit = { id: string; code: string | null; gradeFrom: number | null; gradeTo: number | null; ss12000Id: string | null };

const unitTypes = (value: unknown): SchoolUnitType[] | undefined =>
  Array.isArray(value)
    ? normaliseUnitTypes(value.filter((type): type is SchoolUnitType => (SCHOOL_UNIT_TYPES as readonly string[]).includes(type as string)))
    : undefined;

/** The skolenheter of a diff: see the column rules above. An admin's apply only; no unit change is automatic. */
async function applyUnits(
  tx: PrismaClient,
  schoolId: string,
  of: (entity: ChangeEntity, op: ChangeOp) => StoredChange[],
  stamp: Date,
  done: (change: StoredChange) => void,
  skip: (change: StoredChange, code: string) => void,
): Promise<void> {
  const changes = [...of('ORGANISATION', 'CREATE'), ...of('ORGANISATION', 'LINK'), ...of('ORGANISATION', 'UPDATE')];
  if (changes.length === 0) return;
  const units: Unit[] = await tx.schoolUnit.findMany({
    where: { schoolId },
    select: { id: true, code: true, gradeFrom: true, gradeTo: true, ss12000Id: true },
  });
  const unitOfExt = (ext: string | null) => (ext ? units.find((unit) => unit.ss12000Id === ext) ?? null : null);
  const span = (after: Record<string, unknown>) =>
    'gradeFrom' in after ? { gradeFrom: num(after['gradeFrom']), gradeTo: num(after['gradeTo']) } : undefined;
  const blocked = (self: string | null, code: string | null | undefined, wanted: ReturnType<typeof span>): string | null => {
    if (code && units.some((unit) => unit.id !== self && unit.code === code)) return 'SCHOOL_UNIT_CODE_TAKEN';
    if (wanted && units.some((unit) => unit.id !== self && spansOverlap(unit, wanted))) return 'SCHOOL_UNIT_SPAN_OVERLAP';
    return null;
  };
  /** The columns a change writes, from its after; only what it carries. */
  const columns = (after: Record<string, unknown>) => {
    const name = str(after['name']);
    const types = unitTypes(after['schoolTypes']);
    const wanted = span(after);
    return {
      ...(name !== null ? { name } : {}),
      ...('code' in after ? { code: str(after['code']) } : {}),
      ...(types !== undefined ? { schoolTypes: types } : {}),
      ...(wanted ? wanted : {}),
    };
  };

  for (const change of of('ORGANISATION', 'CREATE')) {
    const after = change.after;
    const name = str(after?.['name']);
    if (!after || !name || !change.externalId) continue;
    if (unitOfExt(change.externalId)) {
      skip(change, 'SS12000_TARGET_CHANGED');
      continue;
    }
    const data = columns(after);
    const refusal = blocked(null, data.code, span(after));
    if (refusal) {
      skip(change, refusal);
      continue;
    }
    const id = randomUUID();
    await tx.schoolUnit.create({ data: { id, schoolId, ...data, name, ss12000Id: change.externalId, updatedAt: stamp } });
    units.push({ id, code: data.code ?? null, gradeFrom: data.gradeFrom ?? null, gradeTo: data.gradeTo ?? null, ss12000Id: change.externalId });
    done(change);
  }

  for (const change of of('ORGANISATION', 'LINK')) {
    if (!change.localId || !change.externalId || !change.after) continue;
    const data = columns(change.after);
    const refusal = unitOfExt(change.externalId) ? 'SS12000_TARGET_CHANGED' : blocked(change.localId, data.code, undefined);
    if (refusal) {
      skip(change, refusal);
      continue;
    }
    const { count } = await tx.schoolUnit.updateMany({
      where: { id: change.localId, schoolId, ss12000Id: null },
      data: { ...data, ss12000Id: change.externalId, updatedAt: stamp },
    });
    if (count !== 1) {
      skip(change, 'SS12000_TARGET_CHANGED');
      continue;
    }
    const unit = units.find((row) => row.id === change.localId)!;
    Object.assign(unit, { ss12000Id: change.externalId, ...('code' in data ? { code: data.code } : {}) });
    done(change);
  }

  for (const change of of('ORGANISATION', 'UPDATE')) {
    if (!change.after) continue;
    // The unit linked before this apply, or the one it linked or created:
    // never a local id the source id does not reach.
    const unit = unitOfExt(change.externalId);
    if (!unit || (change.localId !== null && change.localId !== unit.id)) {
      skip(change, 'SS12000_DEPENDENCY_NOT_APPLIED');
      continue;
    }
    const data = columns(change.after);
    const refusal = blocked(unit.id, data.code, span(change.after));
    if (refusal) {
      skip(change, refusal);
      continue;
    }
    await tx.schoolUnit.updateMany({ where: { id: unit.id, schoolId }, data: { ...data, updatedAt: stamp } });
    Object.assign(unit, {
      ...('code' in data ? { code: data.code } : {}),
      ...('gradeFrom' in data ? { gradeFrom: data.gradeFrom, gradeTo: data.gradeTo } : {}),
    });
    done(change);
  }
}
