import { ConflictException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';

/**
 * PUBLICERINGSLÄGE, as a writer and a reader see it (20261011100000).
 *
 * DIRECT — the default, and the absence of a settings row — is today's
 * behaviour: an edit to the grundschema reaches the calendar at once. DRAFT
 * keeps the edit a draft until an admin publishes it.
 */
export type PublishMode = 'DIRECT' | 'DRAFT';

/** The problem `code` of a writer that waited longer than 5 s for a publish. */
export const PUBLISH_IN_PROGRESS = 'PUBLISH_IN_PROGRESS';

/**
 * The FIRST statement of every grundschema writer: the shared publication
 * lock and the school's mode, in one statement (app.enter_grundschema_write).
 * A DRAFT publish holds the lock exclusively while it carries the draft over,
 * so a writer either lands before the publish reads the masters or after it
 * has snapshotted them — never in between, where the edit would be in the
 * calendar and missing from the snapshot, or the other way round.
 *
 * DIRECT pays this one statement and never waits on a publish: only a DRAFT
 * school's publish, a discard, a refill and a mode switch take the lock
 * exclusively. A writer that waits 5 s answers 409 PUBLISH_IN_PROGRESS.
 */
export async function enterGrundschemaWrite(tx: PrismaClient, schoolId: string): Promise<PublishMode> {
  try {
    const rows = await tx.$queryRaw<{ mode: string }[]>(
      Prisma.sql`SELECT app.enter_grundschema_write(${schoolId}::uuid) AS "mode"`,
    );
    return rows?.[0]?.mode === 'DRAFT' ? 'DRAFT' : 'DIRECT';
  } catch (error) {
    if (isLockTimeout(error)) throw publishInProgress();
    throw error;
  }
}

/** The exclusive side, for the publish, its preview, discard, refill and the mode switch. */
export async function enterPublication(tx: PrismaClient, schoolId: string): Promise<PublishMode> {
  try {
    const rows = await tx.$queryRaw<{ mode: string }[]>(
      Prisma.sql`SELECT app.enter_publication(${schoolId}::uuid) AS "mode"`,
    );
    return rows?.[0]?.mode === 'DRAFT' ? 'DRAFT' : 'DIRECT';
  } catch (error) {
    if (isLockTimeout(error)) throw publishInProgress();
    throw error;
  }
}

/**
 * The exclusive side WITHOUT queueing: tried every `everyMs` for at most
 * `waitMs`, and answers whether the school's publication lock was got.
 *
 * enterPublication waits in the lock queue, and a waiting exclusive request
 * makes every shared request that comes after it wait too, so a writer that
 * only needs the shared side is held up for as long as the publish in front of
 * it is open (and answers 409 after 5 s) for no fault of its own. This asks
 * pg_try_advisory_xact_lock instead, which never waits and so never stands in
 * anybody's way: the shared holders go on, and the caller comes back to ask
 * again. Used by the pass a schemabrytande aktivitet makes after its commit,
 * which wants to know that every publish open beside it has finished and can
 * do without if one does not. The key is the one app.enter_publication takes
 * (migration 20261011100000); the school is the caller's own, as the function
 * checks it is.
 */
export async function tryEnterPublication(
  tx: PrismaClient,
  schoolId: string,
  options: { waitMs?: number; everyMs?: number } = {},
): Promise<boolean> {
  const { waitMs = 10_000, everyMs = 100 } = options;
  const giveUpAt = Date.now() + waitMs;
  for (;;) {
    const rows = await tx.$queryRaw<{ got: boolean }[]>(
      Prisma.sql`SELECT pg_try_advisory_xact_lock(hashtext('publication'), hashtext(${schoolId}::uuid::text)) AS "got"`,
    );
    if (rows?.[0]?.got === true) return true;
    if (Date.now() >= giveUpAt) return false;
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

/**
 * ONE PUBLICATION OF A LÄSÅR AT A TIME, in Direkt too (E9, g560 M-3).
 *
 * A publication reads the rows that are laid already and lays the rest. In
 * Utkast it holds the publication lock exclusively; in Direkt it holds only the
 * shared side, so that edits and publications do not wait for each other, and
 * two publications of one läsår ran at once: both read that nothing was laid,
 * both laid every lesson, and the school had each lesson twice. (Only a
 * school's rasts hid it: the second one's rasts met the first one's, 23505, and
 * the second publication failed.)
 *
 * It is TRIED and never waited for: the second publication answers 409
 * PUBLISH_IN_PROGRESS at once. Nobody holds a connection while a whole läsår is
 * laid, and a lock that nobody waits for cannot be part of a deadlock, whatever
 * order a road takes it and the publication lock in.
 *
 * It is taken BEFORE the publication reads anything it decides by. Whoever gets
 * it therefore reads what the publication before it committed, and a preview
 * made before that is answered PUBLISH_STALE instead of being published. The
 * preview itself writes nothing that stays and does not take it. The refill
 * holds the exclusive side, which every publication in Direkt waits for.
 */
export async function claimYearPublication(tx: PrismaClient, schoolId: string, academicYearId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ got: boolean }[]>(
    Prisma.sql`SELECT pg_try_advisory_xact_lock(hashtextextended('publication-year:' || ${schoolId}::uuid::text || ':' || ${academicYearId}::uuid::text, 0)) AS "got"`,
  );
  if (rows?.[0]?.got === false) throw publishInProgress();
}

/**
 * The mode, read without a lock, through the one-word definer function: for
 * readers (a TEACHER cannot read the settings row, and needs only this).
 */
export async function publishModeOf(tx: PrismaClient, schoolId: string): Promise<PublishMode> {
  const rows = await tx.$queryRaw<{ mode: string }[]>(
    Prisma.sql`SELECT app.school_publish_mode(${schoolId}::uuid) AS "mode"`,
  );
  return rows?.[0]?.mode === 'DRAFT' ? 'DRAFT' : 'DIRECT';
}

export function publishInProgress(): ConflictException {
  return new ConflictException({
    message: 'Schemat publiceras just nu. Försök igen om en stund.',
    code: PUBLISH_IN_PROGRESS,
  });
}

/** 55P03 lock_not_available: a lock_timeout that ran out. */
export function isLockTimeout(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return error instanceof Error && /lock timeout|55P03/.test(error.message);
  }
  const cause = (error.meta as { driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined)
    ?.driverAdapterError?.cause;
  return cause?.originalCode === '55P03' || /55P03|lock timeout/.test(error.message);
}
