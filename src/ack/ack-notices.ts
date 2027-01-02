import type { OutboxEntry } from '../notifications/notification-outbox';

/*
 * What a request and its reminder tell a guardian (Kvittens, 20270117091000).
 *
 * The notice in the inbox has the title, behind the login. The e-mail says
 * that a message waits and nothing else: no title, no pupil, no text, so the
 * message is read only after signing in, which is also where it is confirmed.
 * The push says less still (push-messages.ts). The database writes the
 * reminders (app.ack_remind_request) and hands them back with the addresses; the
 * request's own notices are written by the service in the staff member's
 * transaction.
 */

const EMAIL_SUBJECT = 'Message from the school / Meddelande från skolan';

const requestedBody =
  'The school has sent you a message and asks you to confirm that you have seen it. Log in to Rastra timetable to read it and confirm.\n\n' +
  'Skolan har skickat ett meddelande till dig och ber dig bekräfta att du har sett det. Logga in i Rastra Schema för att läsa det och bekräfta.';
const reminderBody =
  'A message from the school is waiting for your confirmation. Log in to Rastra timetable to read it and confirm.\n\n' +
  'Ett meddelande från skolan väntar på din bekräftelse. Logga in i Rastra Schema för att läsa det och bekräfta.';
// A question about a consent is answered yes or no, and asks for nothing to be confirmed (meta.consent).
const askedBody =
  'The school asks for your consent. Log in to Rastra timetable to read the message and answer.\n\n' +
  'Skolan ber om ditt samtycke. Logga in i Rastra Schema för att läsa meddelandet och svara.';
const askedReminderBody =
  'A question from the school about your consent is waiting for your answer. Log in to Rastra timetable to read it and answer.\n\n' +
  'En fråga från skolan om ditt samtycke väntar på ditt svar. Logga in i Rastra Schema för att läsa den och svara.';

/** The inbox row's meta and the e-mail of a new request; `consent` is a question about a consent. */
export function requestedEntries(
  requestId: string,
  title: string,
  consent = false,
): { meta: Record<string, unknown>; email: { subject: string; body: string } } {
  return {
    meta: consent ? { requestId, title, consent: true } : { requestId, title },
    email: { subject: EMAIL_SUBJECT, body: consent ? askedBody : requestedBody },
  };
}

/** A row of app.ack_remind_request. */
export interface ReminderRow {
  notification_id: string;
  user_id: string;
  school_id: string;
  email: string | null;
  meta: Record<string, unknown>;
}

/**
 * The delivery's entries for reminders the database wrote: one per school, since an entry has one school, and one for the
 * reminders of consent questions, which say something else.
 */
export function reminderEntries(rows: readonly ReminderRow[]): OutboxEntry[] {
  const groups = new Map<string, { schoolId: string; consent: boolean; told: ReminderRow[] }>();
  for (const row of rows) {
    const consent = row.meta['consent'] === true;
    const key = `${row.school_id}|${consent}`;
    const group = groups.get(key) ?? { schoolId: row.school_id, consent, told: [] };
    group.told.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ schoolId, consent, told }) => ({
    schoolId,
    type: 'ACK_REMINDER',
    meta: consent ? { consent: true } : {},
    recipients: told.map((row) => ({ userId: row.user_id, notificationId: row.notification_id })),
    email: {
      subject: 'Reminder / Påminnelse från skolan',
      body: consent ? askedReminderBody : reminderBody,
      recipients: told.flatMap((row) => (row.email ? [{ userId: row.user_id, email: row.email }] : [])),
    },
  }));
}
