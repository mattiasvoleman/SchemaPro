import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import { rostersOf, type RosterScope } from '../calendar/lesson-roster';
import { PrismaService } from '../database/prisma.service';
import { nameAmong, type NamedChild } from '../family/child-name';
import { NotificationDeliveryService } from './notification-delivery.service';
import { RECIPIENT_CHUNK, type OutboxEntry, type OutboxSettled } from './notification-outbox';

/**
 * The id of a notice that is told under a key: the same key, person and kind give the same id (a version 5 style uuid of their SHA-1), so that telling it again writes nothing new. A caller that
 * has to tell the same people more than once (a write that is cut in pieces and a piece that is tried again) gives its pieces keys of their own and cannot tell anybody twice.
 */
export function noticeId(key: string, userId: string, type: string): string {
  // The person is in it, and a person's id is one school's: that is all that keeps two schools' notices apart (see the key's comment in notifyUsers, g579-L-9).
  const bytes = createHash('sha1').update(`${key}|${userId}|${type}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type NotificationKind =
  | 'ABSENCE_UNREPORTED'
  | 'LEAVE_DECIDED'
  | 'LESSON_CANCELLED'
  | 'LESSON_SUBSTITUTE'
  | 'LESSON_ROOM_CHANGED'
  | 'SCHEDULE_CHANGED'
  | 'ROOM_BOOKING_DECIDED'
  | 'TEACHER_ABSENCE_REPORTED'
  | 'LESSON_COVER_WITHDRAWN'
  | 'LESSON_REINSTATED'
  | 'LESSON_SUPERVISED_STUDY'
  | 'CANCELLATION_DIGEST'
  | 'LEAVE_REQUESTED'
  | 'SUPERVISION_COVER'
  | 'SUPERVISION_COVER_WITHDRAWN'
  | 'COVER_REQUESTED'
  | 'COVER_REQUEST_ACCEPTED'
  | 'COVER_REQUEST_CLOSED'
  | 'ABSENCE_WATCH_DIGEST'
  | 'CRISIS_ALARM'
  | 'CRISIS_ENDED'
  | 'CRISIS_GUARDIAN_AFTER'
  | 'LESSON_REPORT_REMINDER'
  | 'REPORTING_RATE_DIGEST'
  | 'ACK_REQUESTED'
  | 'ACK_REMINDER'
  | 'LESSON_PUPIL_MOVED'
  | 'EXTERNAL_BOOKING_CLASH'
  | 'LEAVE_CONSENT_REQUESTED'
  | 'LEAVE_CONSENT_REMINDER'
  | 'LEAVE_CONSENT_REFUSED'
  | 'FIXED_CLEANINGS_PAUSE'
  | 'COMING_DIGEST'
  | 'CONSENT_WITHDRAWN';


/** Pupils asked for their guardians in one statement: a bind parameter each, and Postgres takes 32 767. */
const GUARDIAN_CHUNK = 5_000;

/** A child a guardian's notice names (`meta.children`): the id lets a pupil's removal take the name with it (app.notices_forget_pupils). */
export interface NoticeChild {
  id: string;
  name: string;
}

/** The children to name, by the guardian whose notice names them (NotificationsService.childrenToName). */
export type NoticeChildren = ReadonlyMap<string, readonly NoticeChild[]>;

/** One notice, as `notifyUsers` writes it and `notifyMany` writes many of. */
export interface NoticeInput {
  schoolId: string;
  userIds: string[];
  type: NotificationKind;
  meta: Record<string, unknown>;
  email?: { subject: string; body: string };
  /**
   * Set by a caller that may tell the same notice again (see `noticeId`): the rows get ids of the key, the person and the kind, and a row that is there already is left as it is, so a retry
   * of a write whose answer was lost writes nobody twice. The mail and the push are queued after the commit as ever, and a try that never committed queued none.
   *
   * THE KEY IS THE SERVER'S AND NEVER A CLIENT'S (g579-L-9). `Notifications` has a primary key without the school (`id` alone), and `skipDuplicates` leaves a row that is
   * there already without a word: also one of ANOTHER school, which this transaction cannot see (row-level security) and which then hides that the notice was not written.
   * The id is of the key, the person and the kind, and a person's id is one school's, so two schools never meet while every caller builds its key from what it wrote
   * itself (a run's id, a lesson's, a request's). A key that a request chose (a header, a field of a body) would let a client write the id of a notice it has no
   * right to, and ask whether it exists by whether its own notice appears. A caller that has only a client's value makes its own key from a server's: `randomUUID()`.
   * A migration that makes the key `(id, schoolId)` (as `tenant-keys-composite-sweep`) is the other way to close it, and is not made.
   */
  idempotencyKey?: string;
  /** Put on the row of the guardian it is keyed by, as `meta.children`, and nowhere else: the push and the mail are built of the notice's meta alone. */
  children?: NoticeChildren;
  /**
   * For a notice that says something else to some of them: the `meta` of the person keyed by, in place of `meta`. The rows are still written together, and what
   * leaves the inbox goes out one entry per `meta`, each to the people whose rows hold it.
   */
  metaFor?: ReadonlyMap<string, Record<string, unknown>>;
}

/** What a writer of notices one at a time asks for: the service itself, or a list that gathers them for `notifyMany`. */
export type NoticeSink = Pick<NotificationsService, 'notifyUsers'>;

/** A sink that keeps the notices handed to it, in the order they came, so that a caller with many can write them together (`notifyMany`). */
export const gatheredInto = (notices: NoticeInput[]): NoticeSink => ({
  notifyUsers: async (_tx, notice) => {
    notices.push(notice);
    return new Set(notice.userIds).size;
  },
});

/** Where a transaction's outbox is kept (PrismaService.commitLocal). */
const OUTBOX = {};

/**
 * In-app notifications, mirrored to e-mail after the commit.
 *
 * Rows are written inside the caller's RLS transaction (staff-insert policy)
 * with ids the gateway gives them, and never read back: a TEACHER may insert
 * a notification for a pupil's guardian but not SELECT it, and an INSERT …
 * RETURNING applies the SELECT arms to the new rows, so createManyAndReturn
 * would fail every attendance submit that tells a guardian (RLS 29h).
 *
 * Everything beyond the inbox happens after the commit: the notice joins the
 * transaction's outbox, and one PrismaService.onCommit hook hands the whole
 * outbox to NotificationDeliveryService once the transaction has committed.
 * A rolled-back write tells nobody.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: NotificationDeliveryService,
  ) {}

  /**
   * Writes one notification per recipient. When the notice has somewhere to
   * go beyond the inbox, e-mail addresses are resolved inside the
   * transaction (as (userId, address) pairs) and the notice is delivered
   * after the commit — never blocking or failing the mutation. Recipients
   * are taken RECIPIENT_CHUNK at a time, each chunk its own outbox entry;
   * every recipient is written.
   */
  async notifyUsers(tx: PrismaClient, notice: NoticeInput): Promise<number> {
    return this.notifyMany(tx, [notice]);
  }

  /**
   * Several notices written together, as `notifyUsers` writes each: the rows of all of them in one statement for every RECIPIENT_CHUNK rows, the addresses of all who are
   * mailed read once (RECIPIENT_CHUNK people at a time), and then the same outbox entries, in the order the notices came. A bulk decision writes the notices of two hundred
   * lessons in the statements of one (cover.service.ts). Answers the recipients of all the notices, counted once for each notice.
   *
   * The bell and the app list a person's notices by `createdAt`, newest first, and Prisma gives every row of one `createMany` the same. Several notices written together are
   * therefore stamped a millisecond apart, in the order they came and ending now, so that they are listed as when each was written on its own.
   */
  async notifyMany(tx: PrismaClient, notices: readonly NoticeInput[]): Promise<number> {
    const now = Date.now();
    const prepared = notices.flatMap((notice, at) => {
      const userIds = [...new Set(notice.userIds)];
      if (userIds.length === 0) return [];
      const metaOf = (userId: string) => notice.metaFor?.get(userId) ?? notice.meta;
      const rows = userIds.map((userId) => ({
        id: notice.idempotencyKey === undefined ? randomUUID() : noticeId(notice.idempotencyKey, userId, notice.type),
        schoolId: notice.schoolId,
        userId,
        type: notice.type,
        meta: (notice.children?.has(userId) ? { ...metaOf(userId), children: notice.children.get(userId) } : metaOf(userId)) as Prisma.InputJsonValue,
        ...(notices.length > 1 ? { createdAt: new Date(now - (notices.length - 1 - at)) } : {}),
      }));
      const external = this.delivery.wants({ type: notice.type, email: notice.email });
      return [{ notice, userIds, rows, metaOf, external, mails: external && Boolean(notice.email) && this.delivery.emailConfigured() }];
    });
    const rows = prepared.flatMap((entry) => entry.rows);
    // A row that is there already is left as it is, for the notices that may be told again; the others have ids nobody has.
    const again = prepared.some((entry) => entry.notice.idempotencyKey !== undefined);
    for (let at = 0; at < rows.length; at += RECIPIENT_CHUNK) {
      await tx.notification.createMany({ data: rows.slice(at, at + RECIPIENT_CHUNK), ...(again ? { skipDuplicates: true } : {}) });
    }

    const mailed = [...new Set(prepared.flatMap((entry) => (entry.mails ? entry.userIds : [])))];
    const addresses: Array<{ userId: string; email: string }> = [];
    for (let at = 0; at < mailed.length; at += RECIPIENT_CHUNK) {
      const found = await tx.user.findMany({
        where: { id: { in: mailed.slice(at, at + RECIPIENT_CHUNK) }, isActive: true },
        select: { id: true, email: true },
      });
      // A person with no address (Personer utan e-postadress) gets the notice in the inbox they cannot open yet, and no mail.
      for (const row of found) if (row.email !== null) addresses.push({ userId: row.id, email: row.email });
    }

    for (const { notice, rows: own, metaOf, external, mails } of prepared) {
      if (!external) continue;
      const outbox = this.outboxOf(tx);
      if (!outbox) {
        // Not a withRls transaction: there is no commit to wait for, and
        // delivering now could tell somebody about a write that never lands.
        // The inbox rows are still written, every one of them.
        this.logger.warn(`Notice not delivered: no transaction to wait for [type=${notice.type}]`);
        continue;
      }
      const theirAddresses = new Set(own.map((row) => row.userId));
      const emailRecipients = mails ? addresses.filter((entry) => theirAddresses.has(entry.userId)) : [];
      for (let at = 0; at < own.length; at += RECIPIENT_CHUNK) {
        const chunk = own.slice(at, at + RECIPIENT_CHUNK);
        // One entry per meta: everybody's, where the notice says the same to all.
        const byMeta = new Map<Record<string, unknown>, typeof chunk>();
        for (const row of chunk) byMeta.set(metaOf(row.userId), [...(byMeta.get(metaOf(row.userId)) ?? []), row]);
        for (const [meta, told] of byMeta) {
          const theirs = new Set(told.map((row) => row.userId));
          outbox.push({
            schoolId: notice.schoolId,
            type: notice.type,
            meta,
            recipients: told.map((row) => ({ userId: row.userId, notificationId: row.id })),
            ...(notice.email
              ? { email: { subject: notice.email.subject, body: notice.email.body, recipients: emailRecipients.filter((r) => theirs.has(r.userId)) } }
              : {}),
          });
        }
      }
    }

    return prepared.reduce((sum, entry) => sum + entry.userIds.length, 0);
  }

  /**
   * Hands notices already written in `tx` to the delivery after the commit,
   * as notifyUsers does with its own rows. For the one writer that is not
   * notifyUsers: the database's LEAVE_REQUESTED notices to the mentors
   * (20261023091000). The LeaveRequests_tell_mentors trigger writes them for
   * every new request (app.leave_tell_mentors), because the filer may neither
   * insert a teacher's notification nor read a teacher's address, and
   * app.leave_requests_tell_new_mentors for a staff write that has since
   * given a mentor a pending request. app.leave_request_notices and that
   * catch-up hand the rows back with the addresses (family/leave-notices.ts).
   * The e-mail goes only when it is configured, and nothing goes outside a
   * withRls transaction.
   */
  deliver(tx: PrismaClient, entry: OutboxEntry): void {
    if (entry.recipients.length === 0) return;
    if (!this.delivery.wants({ type: entry.type, email: entry.email })) return;
    const outbox = this.outboxOf(tx);
    if (!outbox) {
      this.logger.warn(`Notice not delivered: no transaction to wait for [type=${entry.type}]`);
      return;
    }
    const { email, ...rest } = entry;
    outbox.push(email && this.delivery.emailConfigured() ? { ...rest, email } : rest);
  }

  /**
   * Hands notices whose transaction has COMMITTED to the delivery, for a
   * writer with no outbox: a transaction withRls did not open, which is the
   * SS12000 sync's (withSyncPrincipal) and an integration key's
   * (withServicePrincipal), whose leave catch-up the database now answers
   * (20261101090000). The caller calls this after that transaction resolved,
   * never inside it, so a rolled-back write tells nobody. Filtered as
   * deliver() filters, as one batch. `settled` hears how the batch went
   * (OutboxSettled): true at once when nothing in it leaves the inbox, true
   * later when the e-mail and the push were taken, false when one was
   * refused, and never when the process stops first.
   */
  deliverCommitted(entries: readonly OutboxEntry[], settled?: OutboxSettled): void {
    const batch = entries.flatMap((entry) => {
      if (entry.recipients.length === 0) return [];
      if (!this.delivery.wants({ type: entry.type, email: entry.email })) return [];
      const { email, ...rest } = entry;
      return [email && this.delivery.emailConfigured() ? { ...rest, email } : rest];
    });
    // Written to the queue on a later turn, and told by the listener when this process has worked it through.
    void this.delivery.enqueue(batch, settled);
  }

  /**
   * Where the transaction's outbox stands (the mail and the push that wait for the commit), for a writer that may roll a part of the transaction back to a savepoint: the notices of the part
   * must not be delivered for rows that are not written. `outboxTruncate` puts the outbox back to the mark.
   */
  outboxMark(tx: PrismaClient): number {
    return this.outboxOf(tx)?.length ?? 0;
  }

  outboxTruncate(tx: PrismaClient, mark: number): void {
    const outbox = this.outboxOf(tx);
    if (outbox) outbox.length = Math.min(outbox.length, mark);
  }

  /** The transaction's outbox, delivered by one hook after its commit; undefined outside withRls. */
  private outboxOf(tx: PrismaClient): OutboxEntry[] | undefined {
    return this.prisma.commitLocal<OutboxEntry[]>(tx, OUTBOX, () => {
      const entries: OutboxEntry[] = [];
      this.prisma.onCommit(tx, async () => this.delivery.enqueue(entries));
      return entries;
    });
  }

  /**
   * Everybody a notice about these lessons reaches: the active pupils on
   * their rosters (calendar/lesson-roster.ts: home classes, teaching groups
   * and pupils named on the lesson) and all their guardians.
   */
  async recipientsForLessons(tx: PrismaClient, scopes: readonly RosterScope[]): Promise<string[]> {
    const rosters = await rostersOf(tx, scopes, { pupils: 'ACTIVE' });
    const pupils = [...new Set(rosters.flatMap((roster) => [...roster]))];
    return [...pupils, ...(await this.guardiansOf(tx, pupils))];
  }

  /**
   * recipientsForLessons, lesson by lesson: the people each scope reaches, in the scopes' order, from one read of the rosters and one of
   * the guardians. A restore that reaches hundreds of lessons asks for all of them at once, and tells each person once (restore-calendar.ts,
   * tellFamilies); asking per lesson would pay the same statements hundreds of times.
   */
  async recipientsPerLesson(tx: PrismaClient, scopes: readonly RosterScope[]): Promise<string[][]> {
    const rosters = await rostersOf(tx, scopes, { pupils: 'ACTIVE' });
    const pupils = [...new Set(rosters.flatMap((roster) => [...roster]))];
    const guardiansOfPupil = new Map<string, string[]>();
    for (let at = 0; at < pupils.length; at += GUARDIAN_CHUNK) {
      const links = await tx.guardianStudent.findMany({
        where: { studentId: { in: pupils.slice(at, at + GUARDIAN_CHUNK) } },
        select: { studentId: true, guardianId: true },
      });
      for (const link of links) guardiansOfPupil.set(link.studentId, [...(guardiansOfPupil.get(link.studentId) ?? []), link.guardianId]);
    }
    return rosters.map((roster) => {
      const own = [...roster];
      return [...own, ...new Set(own.flatMap((pupilId) => guardiansOfPupil.get(pupilId) ?? []))];
    });
  }

  /**
   * The guardians who may be told that these pupils were absent, by pupil. The database answers, and answers none for a pupil
   * of age (20270423090000), so the one reporting learns nothing of the day.
   */
  async guardiansToTellOfAbsence(tx: PrismaClient, studentIds: string[]): Promise<Map<string, string[]>> {
    const byPupil = new Map<string, string[]>();
    if (studentIds.length === 0) return byPupil;
    const links = await tx.$queryRaw<Array<{ studentId: string; guardianId: string }>>`
      SELECT student_id::text AS "studentId", guardian_id::text AS "guardianId"
        FROM app.absence_notice_guardians(${studentIds}::uuid[])`;
    for (const link of links) byPupil.set(link.studentId, [...(byPupil.get(link.studentId) ?? []), link.guardianId]);
    return byPupil;
  }

  /**
   * The children to name in a notice about lessons, by guardian: each of `userIds` with more than one child at school, and those of the children that are
   * among `concerned`, each called as the guardian's own pages call them (family/child-name.ts). A lesson's recipients hold its pupils beside their
   * guardians, so they are `concerned` unless the caller says otherwise. One statement a call, however many are asked about; some paths call once for
   * each lesson they tell about.
   */
  async childrenToName(tx: PrismaClient, userIds: readonly string[], concerned: readonly string[] = userIds): Promise<NoticeChildren> {
    const named = new Map<string, NoticeChild[]>();
    if (userIds.length === 0) return named;
    const rows = await tx.$queryRaw<Array<NamedChild & { guardianId: string }>>`
      SELECT gs."guardianId"::text AS "guardianId", s."id"::text AS "id", s."firstName", s."lastName", g."name" AS "className"
        FROM "GuardianStudents" gs
        JOIN "Users" s ON s."id" = gs."studentId" AND s."schoolId" = gs."schoolId" AND s."role" = 'STUDENT' AND s."isActive"
        LEFT JOIN "StudentGroups" g ON g."id" = s."studentGroupId" AND g."kind" = 'CLASS'
       WHERE gs."guardianId" = ANY (${[...userIds]}::uuid[])`;
    const families = new Map<string, NamedChild[]>();
    for (const { guardianId, ...child } of rows) families.set(guardianId, [...(families.get(guardianId) ?? []), child]);
    const asked = new Set(concerned);
    for (const [guardianId, children] of families) {
      if (children.length < 2) continue;
      const here = children.filter((child) => asked.has(child.id)).map((child) => ({ id: child.id, name: nameAmong(child, children) }));
      if (here.length > 0) named.set(guardianId, here.sort((a, b) => a.name.localeCompare(b.name, 'sv')));
    }
    return named;
  }

  /** Guardians of the given students. */
  async guardiansOf(tx: PrismaClient, studentIds: string[]): Promise<string[]> {
    if (studentIds.length === 0) return [];
    const links = await tx.guardianStudent.findMany({
      where: { studentId: { in: studentIds } },
      select: { guardianId: true },
    });
    return links.map((link) => link.guardianId);
  }
}
