import { ConflictException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { isLockTimeout } from '../publication/publish-mode';

/*
 * THE YEAR'S REGENERATION LOCK (Schemaförslag, design §4).
 *
 * Three writers replace a year's grundschema wholesale: Generera's persist,
 * the apply of a schemaförslag and a version restore. Each used to take only
 * the shared publication lock, which every grundschema writer holds at once,
 * so two of them could interleave on one year: a restore's delete skipped the
 * rows an apply had just inserted and then recreated its own on top of them,
 * and a generate that read the draft before an apply wrote its own answer over
 * the applied candidate. They now queue on one exclusive advisory lock per
 * year, taken straight after enterGrundschemaWrite (publication first, this
 * second — the order room and staffing apply already use).
 *
 * A 5 s lock_timeout, SET LOCAL for the rest of the transaction: a writer
 * queued behind a 20-second apply answers 409 instead of running into its own
 * transaction's 15 s and an unexplained 500 after a whole solve. Later waits
 * in the same transaction (a row a hand edit holds) are held to the same 5 s,
 * and a writer maps those to the same 409 — see isLockTimeout.
 *
 * Hand edits of the grundschema (MasterLessonsService) take it SHARED, at
 * most 5 s, before their first row lock (lockYearForGrundschemaEdit): edits
 * run beside each other as before, and an edit meeting a rewrite in progress
 * answers 409 SCHEDULE_BUSY within 5 s instead of waiting on the apply's row
 * locks into its own 15 s and a 500. Both sides take the advisory lock before
 * any row, so an apply and a hand edit cannot deadlock. The apply's FOR
 * UPDATE on the year's master rows stays, for any writer that takes no lock.
 *
 * Every key built from a year hashes the uuid's canonical text
 * (`${id}::uuid::text`), not the string the caller holds: a request body may
 * spell the year in upper case (class-validator's IsUUID accepts it), the
 * database prints it in lower case, and two spellings of one year must meet on
 * one key. The room and staffing applies key their own locks the same way.
 */

/** Generera's persist and a version restore queued behind another rewrite for 5 s. */
export const SCHEDULE_BUSY = 'SCHEDULE_BUSY';
/** The same wait for an apply, under the apply's own code. */
export const SCHEDULE_CANDIDATE_BUSY = 'SCHEDULE_CANDIDATE_BUSY';
/** The draft a candidate was solved from is not the draft any more. */
export const SCHEDULE_CANDIDATE_STALE = 'SCHEDULE_CANDIDATE_STALE';
/** A generate whose draft changed between its read and its write. */
export const GENERATE_STALE = 'GENERATE_STALE';

/**
 * The transactions that hold the year's lock EXCLUSIVE (g568): no other writer of the grundschema runs beside them, so the lunch day's lock (lockLunchDays) would wait for nobody and
 * cost a round trip. Ta in and a change of many lessons write a hundred lessons in such a transaction, each judged as a hand edit is; the weekday's lock was taken for them all the same.
 */
const EXCLUSIVE_TRANSACTIONS = new WeakSet<object>();
export const holdsTheYearExclusively = (tx: object): boolean => EXCLUSIVE_TRANSACTIONS.has(tx);

/**
 * The year's regeneration lock, exclusive, waited for at most 5 s. Call it
 * after enterGrundschemaWrite and before the first read the write depends on.
 */
export async function lockYearForRegeneration(
  tx: PrismaClient,
  academicYearId: string,
  busyCode: string = SCHEDULE_BUSY,
): Promise<void> {
  try {
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('grundschema-regenerate'), hashtext(${academicYearId}::uuid::text))`;
    EXCLUSIVE_TRANSACTIONS.add(tx);
  } catch (error) {
    if (isLockTimeout(error)) throw scheduleBusy(busyCode);
    throw error;
  }
}

/**
 * The year's start lock, for the two starts that put a solve in motion:
 * Generera's POST jobs and a candidate run's start. Each asks whether the
 * other is running and then inserts its own row; under this lock the second
 * of two simultaneous clicks reads the first one's row instead of passing the
 * same check beside it, so the engine never gets two solve streams for one
 * year. Taken AFTER the year's lock (shared by Generera's start, exclusive by
 * a run's: lockYearForGrundschemaEdit, lockYearForRegeneration) and before
 * any other advisory lock of the start, and held only for the check and the
 * insert, never while the year's lock is waited for: a start queued behind
 * another waits for its few statements, not for a rewrite (g699 L-6). No one
 * takes the year's lock with this one in hand, so the order cannot cycle.
 * A wait past 5 s is answered with `busyCode`.
 */
export async function lockYearForSolveStart(
  tx: PrismaClient,
  academicYearId: string,
  busyCode: string,
): Promise<void> {
  try {
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('grundschema-solve-start'), hashtext(${academicYearId}::uuid::text))`;
  } catch (error) {
    if (isLockTimeout(error)) throw scheduleBusy(busyCode);
    throw error;
  }
}

/**
 * The apply's three year locks, always in this order: the regeneration lock,
 * the room optimisation's, the staffing proposal's. Nothing else takes two of
 * them, so the order cannot cycle; holding all three makes a room or staffing
 * apply of the same year wait for the candidate's (each of those reads a basis
 * of its own afterwards and is refused as stale if the candidate changed it).
 */
export async function lockYearForCandidateApply(tx: PrismaClient, academicYearId: string): Promise<void> {
  await lockYearForRegeneration(tx, academicYearId, SCHEDULE_CANDIDATE_BUSY);
  try {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-optimization'), hashtext(${academicYearId}::uuid::text))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staffing-proposal'), hashtext(${academicYearId}::uuid::text))`;
  } catch (error) {
    if (isLockTimeout(error)) throw scheduleBusy(SCHEDULE_CANDIDATE_BUSY);
    throw error;
  }
}

/**
 * The room or staffing apply's own year key, waited for at most 5 s. Those
 * keys used to be held only by another apply of the same kind, a moment; a
 * candidate apply now holds both for its whole transaction (up to a minute),
 * and an unbounded wait ran into the waiter's own 15 s and a 500. Answered
 * with SCHEDULE_BUSY, whose sentence the room and staffing dialogs show as
 * the gateway's message. Only this statement is bounded: the transaction's
 * lock_timeout is put back after it, so the apply's later row waits stay as
 * they were.
 */
export async function lockApplyYearKey(
  tx: PrismaClient,
  key: 'room-optimization' | 'staffing-proposal',
  academicYearId: string,
): Promise<void> {
  try {
    const [setting] = await tx.$queryRaw<{ previous: string }[]>(
      Prisma.sql`SELECT current_setting('lock_timeout') AS "previous"`,
    );
    await tx.$executeRaw`SELECT set_config('lock_timeout', '5s', true)`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}), hashtext(${academicYearId}::uuid::text))`;
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${setting?.previous ?? '0'}, true)`;
  } catch (error) {
    if (isLockTimeout(error)) throw scheduleBusy(SCHEDULE_BUSY);
    throw error;
  }
}

/**
 * THE LUNCH DAY'S LOCK (g557 L-3). The year's lock a hand edit takes is SHARED, so two edits run side by side, and two lessons that each leave a class its one break alone can take it
 * together (12 of 12 rounds measured: both were written, and Generera then refuses the week). An edit that asks a landing in the lunch window, or on a meal the school placed by hand,
 * takes this one first: an advisory lock per (year, weekday), exclusive and held to the end of the transaction, taken AFTER the year's lock and in ascending weekday order when a
 * request has several (a card or a change of many lessons), so that no two requests wait on each other. The one that comes second waits for the first to commit, and reads the locks
 * with the first's lesson among them. Outside the window nothing is locked, and an edit that holds the year's lock exclusive (Ta in, a change of many lessons, a restore) is alone
 * already. Waited for at most 5 s, as the year's lock is: then SCHEDULE_BUSY, and the transaction's own lock_timeout is put back.
 *
 * ONE STATEMENT, not four (g568): each step reads the one before it, so Postgres runs them in this order: the caller's lock_timeout is read, set to 5 s, the lessons' own rows are held
 * (`rowIds`, in id order), every weekday's lock is taken (the array's order, which is ascending), and the caller's value is put back by the last SELECT, which has to consume every lock
 * row (an aggregate: a LIMIT would stop after the first weekday). At 20 ms to the database a landing in the window costs one round trip, not four.
 *
 * THE ROWS FIRST (g568). A card's move and a swap hold the rows of the lessons they move before they judge, and the weekday's lock comes after them. A hand edit of one of those lessons
 * took the weekday's lock and reached its row last, at the write: each held what the other waited for (40P01, 20 of 20 rounds when the two meet). The lessons the judged edit moves are
 * therefore held FOR NO KEY UPDATE, as the card and the swap hold theirs, before the weekday's lock: the year's lock, the rows, the weekday, in every road.
 */
export async function lockLunchDays(tx: PrismaClient, academicYearId: string, weekdays: readonly number[], rowIds: readonly string[] = []): Promise<void> {
  const days = [...new Set(weekdays)].sort((a, b) => a - b);
  if (days.length === 0) return;
  const rows = [...new Set(rowIds)].sort();
  try {
    await tx.$executeRaw`
      WITH prev AS MATERIALIZED (SELECT current_setting('lock_timeout') AS p),
           armed AS MATERIALIZED (SELECT prev.p, set_config('lock_timeout', '5s', true) AS armed FROM prev),
           held AS MATERIALIZED (
             SELECT armed.p, (SELECT count(*) FROM (SELECT m."id" FROM "MasterLessons" m WHERE m."id" = ANY(${rows}::uuid[]) ORDER BY m."id" FOR NO KEY UPDATE) AS rows_held) AS n
             FROM armed
           ),
           locked AS MATERIALIZED (
             SELECT held.p, pg_advisory_xact_lock(hashtext('grundschema-lunch-day'), hashtext(${academicYearId}::uuid::text || ':' || d.day::text)) AS got
             FROM held, unnest(${days}::int[]) WITH ORDINALITY AS d(day, n)
             ORDER BY d.n
           )
      SELECT set_config('lock_timeout', min(locked.p), true) FROM locked`;
  } catch (error) {
    if (isLockTimeout(error)) throw lunchDayBusy();
    throw error;
  }
}

/**
 * A landing in the lunch window that waited past the 5 s for the lessons' rows or the weekday's lock, held by another change (not a rewrite of the year: the sentence says what is going on, and the code is
 * the one the pages already handle). It is said of either wait: the statement cannot tell which of its locks it was waiting at, and a row is held by a card, a swap or a question as well as a weekday (g568b).
 */
export function lunchDayBusy(): ConflictException {
  return new ConflictException({
    message: 'En annan ändring håller just den här lektionen eller lunchfönstret samma dag och måste bli klar först. Försök igen om en stund.',
    code: SCHEDULE_BUSY,
    params: { by: 'LESSON' satisfies ScheduleBusyBy },
  });
}

/**
 * The week rules' turn (L2b). A post's ämnesfördelning and a teacher's days are counted over a whole week, and the proposals that write under the year's SHARED lock (a swap, Gör plats, a
 * run's brick) would each count without the other's lessons. Taken straight after the year's lock, before the post, the rooms and the rows, by every one of them, so that no two can wait for each
 * other. Waited for at most 5 s, and the transaction's own lock_timeout is put back, as lockApplyYearKey does.
 */
export async function lockWeekRules(tx: PrismaClient, of: { lessonIds: readonly string[] } | { academicYearId: string }): Promise<void> {
  const lessonIds = 'lessonIds' in of ? [...of.lessonIds] : [];
  const yearId = 'academicYearId' in of ? of.academicYearId : null;
  try {
    // One statement, as lockLunchDays: the caller's lock_timeout is read, set to 5 s for this wait and put back.
    await tx.$executeRaw`
      WITH prev AS MATERIALIZED (SELECT current_setting('lock_timeout') AS p),
           armed AS MATERIALIZED (SELECT prev.p, set_config('lock_timeout', '5s', true) AS armed FROM prev),
           years AS MATERIALIZED (SELECT "academicYearId" AS id FROM "MasterLessons" WHERE "id" = ANY(${lessonIds}::uuid[])
                                  UNION SELECT ${yearId}::uuid WHERE ${yearId}::uuid IS NOT NULL ORDER BY 1),
           locked AS MATERIALIZED (SELECT armed.p, pg_advisory_xact_lock(hashtext('grundschema-week-rules'), hashtext(years.id::text)) AS got FROM armed, years)
      SELECT set_config('lock_timeout', coalesce(min(locked.p), current_setting('lock_timeout')), true) FROM locked`;
  } catch (error) {
    if (isLockTimeout(error)) throw scheduleBusy(SCHEDULE_BUSY);
    throw error;
  }
}

/**
 * A hand edit's share of the year's regeneration lock (see the header): taken
 * after the edit has read which year it touches and before it locks or writes
 * any row. One statement, app.lock_years_for_grundschema_edit
 * (20261125090000): the years in sorted order, waited for at most 5 s with
 * the transaction's own lock_timeout put back after — then 409
 * SCHEDULE_BUSY with a sentence that says why.
 */
export async function lockYearForGrundschemaEdit(
  tx: PrismaClient,
  academicYearIds: string | readonly string[],
): Promise<void> {
  const years = [...new Set(typeof academicYearIds === 'string' ? [academicYearIds] : academicYearIds)];
  if (years.length === 0) return;
  try {
    await tx.$executeRaw`SELECT app.lock_years_for_grundschema_edit(${years}::uuid[])`;
  } catch (error) {
    if (isLockTimeout(error)) throw grundschemaBeingRewritten();
    throw error;
  }
}

/**
 * The same for edits named by their lessons (a block card's move): the years
 * are read in the same statement, a plain read under the caller's row-level
 * security, so no row is locked first and another school's year is never
 * waited for.
 */
export async function lockYearsOfLessonsForGrundschemaEdit(
  tx: PrismaClient,
  lessonIds: readonly string[],
): Promise<void> {
  if (lessonIds.length === 0) return;
  try {
    await tx.$executeRaw`SELECT app.lock_years_for_grundschema_edit(ARRAY(SELECT DISTINCT "academicYearId" FROM "MasterLessons" WHERE "id" = ANY(${[...lessonIds]}::uuid[])))`;
  } catch (error) {
    if (isLockTimeout(error)) throw grundschemaBeingRewritten();
    throw error;
  }
}

/** A hand edit that met a rewrite of the year: what is rewriting it, and what to do. */
export function grundschemaBeingRewritten(): ConflictException {
  return new ConflictException({
    message:
      'Grundschemat skrivs om just nu: ett schemaförslag tillämpas, en ändring av flera lektioner görs, Ta in skriver, Generera sparar eller en version återställs. Försök igen om en stund.',
    code: SCHEDULE_BUSY,
    params: { by: 'EDIT' satisfies ScheduleBusyBy },
  });
}

/**
 * Every master lesson of the year, locked FOR UPDATE until commit, in id
 * order so two lockers meet the rows in the same order. Blocks a hand update
 * or delete of any of them and the KEY SHARE a new MasterLessonGroups or
 * MasterLessonStudents row's foreign key takes, so no lesson can become
 * preserved (or stop being) under the apply. Returns the ids, sorted.
 */
export async function lockYearMasters(tx: PrismaClient, academicYearId: string): Promise<string[]> {
  try {
    const rows = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT "id"::text AS "id" FROM "MasterLessons" WHERE "academicYearId" = ${academicYearId}::uuid ORDER BY "id" FOR UPDATE`,
    );
    return (rows ?? []).map((row) => row.id);
  } catch (error) {
    if (isLockTimeout(error)) throw scheduleBusy(SCHEDULE_CANDIDATE_BUSY);
    throw error;
  }
}

/**
 * What it is that holds the base timetable when a write gives up waiting (SCHEDULE_BUSY), sent flat as `params.by` so that a client can say which: the web has a sentence for each
 * and falls back to `message` for a value it does not know (g568b L-6). RUN: another run or write of the whole year; LESSON: another change that holds the lesson or the lunch
 * window's weekday; EDIT: one of the writers of many lessons (a proposal applied, Ta in, Generera saving, a restored version); OTHER: a wait whose holder nobody can name.
 */
export type ScheduleBusyBy = 'RUN' | 'LESSON' | 'EDIT' | 'OTHER';

export function scheduleBusy(code: string = SCHEDULE_BUSY): ConflictException {
  return new ConflictException({
    message: 'Grundschemat skrivs om av en annan körning just nu. Försök igen om en stund.',
    code,
    params: { by: 'RUN' satisfies ScheduleBusyBy },
  });
}

/**
 * The same for a write of a whole year that gave up outside its own lock statements, above all at COMMIT: what is waited for there is the year's lessons lock of the rule against
 * a double booking (ML409), held by whoever is writing, mostly a hand edit, so the sentence names no one (g748).
 */
export function scheduleBusyUnnamed(): ConflictException {
  return new ConflictException({
    message: 'Grundschemat skrivs om just nu. Försök igen om en stund.',
    code: SCHEDULE_BUSY,
    params: { by: 'OTHER' satisfies ScheduleBusyBy },
  });
}

/**
 * A candidate that no longer fits the draft. `changed` names the basis parts
 * that differ (candidate-basis.ts), `refusalCode` the pre-flight refusal the
 * draft now meets (STAFF_UNSTAFFED_REQUIREMENTS, BLOCK_PARTLY_LOCKED_SUMMARY),
 * if any.
 *
 * Both twice: as fields of the body, for the gateway's own callers, and as
 * flat `params`, because the problem filter (http-exception.filter.ts) sends
 * a refusal's code and flat params and nothing else. The web reads the parts
 * from params.changed, comma-joined.
 */
export function scheduleCandidateStale(
  changed: readonly string[],
  refusalCode: string | null = null,
): ConflictException {
  return new ConflictException({
    message: 'Grundschemat har ändrats sedan förslagen togs fram. Uppdatera förslagen och välj igen.',
    code: SCHEDULE_CANDIDATE_STALE,
    changed: [...changed],
    refusalCode,
    params: {
      ...(changed.length > 0 ? { changed: changed.join(',') } : {}),
      ...(refusalCode ? { refusalCode } : {}),
    },
  });
}

/**
 * A Generera whose answer no longer fits the timetable it was asked about.
 *
 * `changed` names the basis parts that differ (candidate-basis.ts) and
 * `refusalCode` the pre-flight refusal the school now meets, when the write's
 * own read of the school was refused. Both only when the write read the basis
 * again, and then as flat `params`, because the problem filter sends a
 * refusal's code and flat params and nothing else (the job row stores them
 * beside the code). A refusal from one of the write's field checks names
 * neither, and is the body it always was.
 */
export function generateStale(changed: readonly string[] = [], refusalCode: string | null = null): ConflictException {
  return new ConflictException({
    message:
      'Grundschemat ändrades medan schemat genererades, så resultatet sparades inte. Generera igen.',
    code: GENERATE_STALE,
    ...(changed.length > 0 || refusalCode
      ? {
          params: {
            ...(changed.length > 0 ? { changed: changed.join(',') } : {}),
            ...(refusalCode ? { refusalCode } : {}),
          },
        }
      : {}),
  });
}

/**
 * A Generera refused by the write's own read of the school (what the engine
 * was sent, read again in the write's transaction), with what that read read
 * of a person's data. The refusal rolls the transaction back, and with it the
 * Läslogg row the read wrote; the caller (triggerScheduling) logs `employmentReads`
 * in a transaction of its own, because the read happened whatever came of it.
 * The body is generateStale's, byte for byte.
 */
export class GenerateStaleAtWrite extends ConflictException {
  constructor(
    changed: readonly string[],
    refusalCode: string | null,
    /** Users ids of the teachers whose post the read read (an EMPLOYMENT read). */
    readonly employmentReads: readonly string[],
  ) {
    super(generateStale(changed, refusalCode).getResponse());
  }
}
