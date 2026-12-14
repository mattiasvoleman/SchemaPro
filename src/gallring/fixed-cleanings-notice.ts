import type { OutboxEntry } from '../notifications/notification-outbox';

/*
 * The notice that the fixed cleanings are paused (P4, 20270407090100), as the delivery has it.
 *
 * The database writes the notice (app.fixed_cleanings_notify) and hands it back with the addresses; the e-mail and the push go after the commit, through the delivery that
 * is there. What it says is which of the two it is and the date: no figure, no person. What is held back is on the page behind the login (app.fixed_cleanings_waiting).
 */

/** The job's name in the runner, in JobRuns and in JobClaims. */
export const FIXED_CLEANINGS_NOTICE_JOB = 'fixed-cleanings-notice';
/** The tick: whether a school's night is due is the claim's question, asked every five minutes. The database's list is empty outside the two windows. */
export const FIXED_CLEANINGS_NOTICE_INTERVAL_MS = 5 * 60 * 1000;
/** Schools claimed per tick, run one after another; the next tick takes the next ten. */
export const FIXED_CLEANINGS_NOTICE_SCHOOLS_PER_TICK = 10;
/** The school-local hour from which a school's night may be claimed: after the gallring's 03:00, before the school day has begun. */
export const FIXED_CLEANINGS_NOTICE_HOUR_LOCAL = 7;

/** A row of app.fixed_cleanings_notify. */
export interface NoticeRow {
  notification_id: string;
  user_id: string;
  email: string | null;
  meta: Record<string, unknown>;
}

export type Phase = 'AHEAD' | 'STARTED';

/** The phase a row says; one the database does not name is the milder, a week ahead. */
export function phaseOf(meta: Record<string, unknown>): Phase {
  return meta['phase'] === 'STARTED' ? 'STARTED' : 'AHEAD';
}

/**
 * The two sentences (English, Swedish) of each phase. The same words as the inbox's (web/messages, notices.fixedCleaningsPause). Each says the RULE ("for a school that has not decided") and not a fact about
 * the school that reads it, so that it stays true after the school has decided and after the dates it names (a notice stays in the inbox for months, g750 F5).
 */
export function noticeSentences(phase: Phase): { en: string; sv: string } {
  return phase === 'STARTED'
    ? {
        en: 'Since 1 January 2027 the fixed cleanings are paused for a school that has not decided. Decide under Data protection in Rastra timetable.',
        sv: 'Sedan 1 januari 2027 är de fasta städningarna pausade för en skola som inte har beslutat. Besluta under Dataskydd i Rastra Schema.',
      }
    : {
        en: 'From 1 January 2027 the fixed cleanings are paused for a school that has not decided before then. Decide under Data protection in Rastra timetable.',
        sv: 'Från 1 januari 2027 pausas de fasta städningarna för en skola som inte har beslutat före dess. Besluta under Dataskydd i Rastra Schema.',
      };
}

/** The delivery's entries for the notice the database wrote: one for each phase (a night writes one phase, but a row says its own), since an entry has one text. */
export function noticeEntries(schoolId: string, rows: readonly NoticeRow[]): OutboxEntry[] {
  const byPhase = new Map<Phase, NoticeRow[]>();
  for (const row of rows) byPhase.set(phaseOf(row.meta), [...(byPhase.get(phaseOf(row.meta)) ?? []), row]);
  return [...byPhase.entries()].map(([phase, told]) => {
    const { en, sv } = noticeSentences(phase);
    return {
      schoolId,
      type: 'FIXED_CLEANINGS_PAUSE' as const,
      meta: told[0]!.meta,
      recipients: told.map((row) => ({ userId: row.user_id, notificationId: row.notification_id })),
      email: {
        subject: 'Fixed cleanings / Fasta städningar',
        body: `${en}\n\n${sv}`,
        recipients: told.flatMap((row) => (row.email ? [{ userId: row.user_id, email: row.email }] : [])),
      },
    };
  });
}
