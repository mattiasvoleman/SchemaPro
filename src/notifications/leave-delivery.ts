import type { OutboxEntry } from './notification-outbox';
import type { QueuedNotice, StoredEntry } from './notification-queue';
import { entriesOf } from './notification-plan';

/*
 * What the delivery knows about leave requests (K6b). Two things, both about a mail
 * or a push that waits in the queue (H3, 20270309090000):
 *
 *   - A notice that ASKS something about a request (a mentor to decide it, a guardian
 *     to consent to it) is not sent once the request no longer waits: taken back by
 *     whoever filed it, decided, or ended by a guardian's no. The delivery asks the
 *     database (app.outbound_closed_leave_requests) when it plans the row and again
 *     before each packet, so a row that waited out a provider's outage is stopped too.
 *     What TELLS an outcome (LEAVE_DECIDED, LEAVE_CONSENT_REFUSED) is never held back.
 *
 *   - The mail names the school: a login may have a row in two schools, and two
 *     identical mails say nothing about which. The name is put in the subject and the
 *     text when the row is written, so that a retry sends the same mail.
 */

/** The notices that ask somebody for something about a request that waits. */
export const LEAVE_ASK_TYPES: ReadonlySet<string> = new Set(['LEAVE_REQUESTED', 'LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER']);

/** The types whose mail names the school; TEACHER_ABSENCE_REPORTED is K6's other mail (the review of #491, L-2). */
export const SCHOOL_NAMED_TYPES: ReadonlySet<string> = new Set([
  'LEAVE_REQUESTED',
  'LEAVE_DECIDED',
  'LEAVE_CONSENT_REQUESTED',
  'LEAVE_CONSENT_REMINDER',
  'LEAVE_CONSENT_REFUSED',
  'TEACHER_ABSENCE_REPORTED',
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The request an entry asks about, or null: nothing else is ever held back. */
export function askedRequestOf(entry: Pick<StoredEntry, 'type' | 'meta'>): string | null {
  if (!LEAVE_ASK_TYPES.has(entry.type)) return null;
  const id = entry.meta['leaveRequestId'];
  return typeof id === 'string' && UUID.test(id) ? id : null;
}

/**
 * The row without the people of the entries whose request is closed, for planning: the entries stay in their places (a mail
 * packet names its entry by index), emptied of recipients and mail, so that a push counts only what still stands.
 */
export function withoutClosed(row: QueuedNotice, closed: ReadonlySet<string>): QueuedNotice {
  if (closed.size === 0) return row;
  const kept = entriesOf(row).map((entry, i) => {
    const request = askedRequestOf(row.entries[i]!);
    return request !== null && closed.has(request) ? { stored: { type: entry.type, meta: entry.meta, n: 0 }, recipients: [] } : { stored: row.entries[i]!, recipients: entry.recipients };
  });
  return {
    ...row,
    entries: kept.map((one) => one.stored),
    recipientIds: kept.flatMap((one) => one.recipients.map((r) => r.userId)),
    notificationIds: kept.flatMap((one) => one.recipients.map((r) => r.notificationId)),
  };
}

/**
 * The pushes of a planned packet that are not stale. A push is one per person and kind in a transaction, so it stands as
 * long as one of the notices it covers is about a request that still waits; the others in the packet are not about leave.
 */
export function openPushes<T extends { n: string; y: string }>(row: QueuedNotice, packet: readonly T[], closed: ReadonlySet<string>): T[] {
  if (closed.size === 0) return [...packet];
  const userOf = new Map<string, string>();
  const waiting = new Set<string>();
  entriesOf(row).forEach((entry, i) => {
    const request = askedRequestOf(row.entries[i]!);
    for (const recipient of entry.recipients) {
      userOf.set(recipient.notificationId, recipient.userId);
      if (request === null || !closed.has(request)) waiting.add(`${recipient.userId}|${entry.type}`);
    }
  });
  return packet.filter((push) => !LEAVE_ASK_TYPES.has(push.y) || waiting.has(`${userOf.get(push.n)}|${push.y}`));
}

/** The mail with the school in front: the subject as `Skolans namn: …`, the text with a first line that says it in both languages. */
export function namingTheSchool<T extends { subject: string; body: string }>(email: T, school: string): T {
  // A name is free text: a line break in a subject is refused by the provider, and would fail the mail.
  const name = school.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  if (!name) return email;
  return { ...email, subject: `${name}: ${email.subject}`, body: `School / Skola: ${name}\n\n${email.body}` };
}

/** The entries of a batch whose mail is to name the school, by school. */
export function schoolsToName(batch: readonly OutboxEntry[]): string[] {
  return [...new Set(batch.flatMap((entry) => (entry.email && SCHOOL_NAMED_TYPES.has(entry.type) ? [entry.schoolId] : [])))];
}
