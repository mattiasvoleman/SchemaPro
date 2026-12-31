import type { PlannedMail, QueuedNotice, StoredEntry } from './notification-queue';
import { entriesOf } from './notification-plan';

/*
 * A mail or a push about a pupil's absence does not go to a guardian once the pupil is of age, also when it was written before
 * that day and waited in the queue (app.outbound_withheld_absence_notices, 20270426090000). The delivery asks when it plans the
 * row and again before each packet, as it does for leave (leave-delivery.ts).
 *
 * One entry can have the guardians of many pupils (the digest groups them by their counts) and one push can cover several
 * notices of one person. So what is held back is held back person by person: a mail packet goes to those who may still have
 * it, and a push stands as long as one of the notices it covers may. Its text was written when the row was planned, for all
 * it then covered, so the plural of a type that can be held back states no number (push-messages.ts).
 */

/** The notifications of the row that may have to be held back from a guardian: an unreported absence, and the guardians' digest. */
export function guardianAbsenceNotices(row: QueuedNotice): string[] {
  return entriesOf(row).flatMap((entry) => (isGuardianAbsence(entry) ? entry.recipients.map((r) => r.notificationId) : []));
}

/** Whether an entry is a notice of a pupil's absence that goes to guardians. */
export function isGuardianAbsence(entry: Pick<StoredEntry, 'type' | 'meta'>): boolean {
  return entry.type === 'ABSENCE_UNREPORTED' || (entry.type === 'ABSENCE_WATCH_DIGEST' && entry.meta['group'] === 'GUARDIAN');
}

/**
 * The addresses of a planned packet that belong to a recipient who may still have it. `addresses` are those of the entry's
 * recipients as they are now: an address that cannot be tied to one of them who may have the mail is left out, so that an
 * address changed since the packet was planned is never a way round.
 */
export function addressesStillAllowed(
  row: QueuedNotice,
  packet: PlannedMail,
  hidden: ReadonlySet<string>,
  addresses: ReadonlyMap<string, string>,
): string[] {
  const allowed = new Set(
    (entriesOf(row)[packet.e]?.recipients ?? []).flatMap((r) => (hidden.has(r.notificationId) ? [] : [addresses.get(r.userId)?.toLowerCase()])),
  );
  return packet.bcc.filter((address) => allowed.has(address.toLowerCase()));
}

/**
 * The pushes of a planned packet that may still go. A push names one of the notices it covers: where that one is held back
 * and another is not, the push goes and names the other.
 */
export function pushesStillAllowed<T extends { n: string; y: string }>(row: QueuedNotice, packet: readonly T[], hidden: ReadonlySet<string>): T[] {
  if (hidden.size === 0) return [...packet];
  const userOf = new Map<string, string>();
  const allowed = new Map<string, string>();
  for (const entry of entriesOf(row)) {
    for (const recipient of entry.recipients) {
      userOf.set(recipient.notificationId, recipient.userId);
      if (!hidden.has(recipient.notificationId)) allowed.set(`${recipient.userId}|${entry.type}`, recipient.notificationId);
    }
  }
  return packet.flatMap((push) => {
    if (!hidden.has(push.n)) return [push];
    const other = allowed.get(`${userOf.get(push.n)}|${push.y}`);
    return other === undefined ? [] : [{ ...push, n: other }];
  });
}
