import type { OutboxEntry } from '../notifications/notification-outbox';

/*
 * The daily summary as the delivery has it (Kommande, 20270425100000). The database writes the notices and hands them back with
 * the addresses; the push and the e-mail go after the commit. It says that something in Kommande has changed and nothing about
 * what: no child, no subject, no date and no title, so that an inbox or a lock screen says nothing about a pupil. The list behind
 * the login has the rest. A person gets the push or the e-mail, not both (notification-plan.ts).
 */

/** A row of app.coming_digest. */
export interface ComingDigestRow {
  notification_id: string;
  user_id: string;
  email: string | null;
  meta: Record<string, unknown>;
}

export const COMING_DIGEST_SUBJECT = 'Coming up has changed / Kommande har ändrats';
export const COMING_DIGEST_BODY = [
  'Something in Coming up has been added, moved, called off or removed in the next two weeks. Log in to Rastra timetable to see more.',
  'Något i Kommande har lagts till, flyttats, strukits eller tagits bort de närmaste två veckorna. Logga in i Rastra Schema för att se mer.',
].join('\n\n');

/** One entry for the school's run: every recipient is told the same. */
export function comingDigestEntries(schoolId: string, rows: readonly ComingDigestRow[]): OutboxEntry[] {
  if (rows.length === 0) return [];
  return [
    {
      schoolId,
      type: 'COMING_DIGEST',
      meta: rows[0]!.meta,
      recipients: rows.map((row) => ({ userId: row.user_id, notificationId: row.notification_id })),
      email: {
        subject: COMING_DIGEST_SUBJECT,
        body: COMING_DIGEST_BODY,
        recipients: rows.flatMap((row) => (row.email ? [{ userId: row.user_id, email: row.email }] : [])),
      },
    },
  ];
}
