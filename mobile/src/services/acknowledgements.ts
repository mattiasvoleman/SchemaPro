import { ApiError, apiRequest } from './api';
import { withinTime } from './answerLimit';
import { noNetwork } from './network/deviceOffline';
import type { MessageKey, Translate } from '../i18n';
import type { Tone } from '../theme/tokens';

/**
 * Kvittens (F4), the guardian's side: the messages the school has asked them
 * to confirm, and the tap that confirms one. Through the gateway's
 * /api/v1/acknowledgements, a GUARDIAN's and nobody else's (the staff's
 * routes under the same prefix are the web's).
 *
 * TWO KINDS OF MESSAGE. An ordinary one is confirmed, once. A question about a
 * consent (`consent`) is answered yes or no, and the answer can be changed
 * until the school ends the list (`closed`). A question does not ask about a
 * child who is of age (`ofAge`): they answer for themselves. A yes says that it is one
 * (`consent: true` in the body), since the gateway takes no consent from a tap
 * that says only "read"; a yes that takes back a no says that too (`change`).
 *
 * THE GATEWAY SENDS ONLY THE GUARDIAN'S OWN ROW. `ackedAt` is when this
 * person confirmed, and nothing says whether the other guardian of the child
 * has: under ANY the school is satisfied by either of them, under ALL it
 * needs both, and neither is ever said here. The screen words the rule and
 * stops there.
 *
 * THE LIST COMES IN PAGES, newest first (fetchMyAcks): a guardian with many
 * messages reaches the oldest one that still waits by asking for the page
 * after the last they have. Nothing here counts what the gateway has not sent:
 * the messages that wait are counted among the ones in hand (waitingCount).
 *
 * NOTHING HERE IS QUEUED. A confirmation is a statement that the person has
 * read the message now; one delivered later by a queue would say they had
 * when they had not. A phone with no network, or a request that never
 * reached the gateway, is answered OFFLINE and nothing is kept: the button
 * stays and the person taps again. The gateway answers a second tap with the
 * time of the first, so a double tap is harmless, and the screen closes the
 * button while a request is in the air all the same.
 *
 * The refusals carry a `code` (ack.service.ts): ACK_NOT_FOUND (404, the
 * message is gone or is not this person's), ACK_CUSTODY_ENDED (409, they are
 * no longer the child's guardian), ACK_NOT_A_GUARDIAN (403),
 * ACK_CONSENT_LIST_CLOSED, ACK_ANSWER_CHANGE_NEEDED and ACK_PUPIL_OF_AGE (409,
 * the question has been ended or answered, or the child has come of age, since
 * the list was read) and CONSENT_ANSWER_REQUIRED
 * (400, a confirmation of a message that asks for a consent). The screen words
 * each in the reader's language rather than show the gateway's Swedish.
 */

export type AckRule = 'ANY' | 'ALL';

export type AckAnswer = 'YES' | 'NO';

export interface AckChild {
  readonly id: string;
  readonly name: string;
  /** A consent question does not ask about this child, who answers for themself. */
  readonly ofAge: boolean;
  /** Beside a yes of the guardian's own: a no that the school wrote after the question stands about this child. */
  readonly staffNo: boolean;
}

/** A request as its guardian sees it (ack-views.ts AckMine): their own children and their own confirmation. */
export interface AckMine {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly rule: AckRule;
  readonly authorName: string;
  readonly createdAt: string;
  readonly children: readonly AckChild[];
  /** When this guardian confirmed, or said yes to a consent question; null while they have not. */
  readonly ackedAt: string | null;
  /** A question about a consent: answered yes or no, and changeable until it is ended. */
  readonly consent: boolean;
  /** The guardian's own answer; NO only to a consent question. */
  readonly answer: AckAnswer | null;
  readonly answeredAt: string | null;
  /** The question is ended: no answer and no change. */
  readonly closed: boolean;
}

/** A row as a gateway may send it: one without the consent fields asks for no consent and has ended nothing, a child without `ofAge` is not of age and one without `staffNo` has no such no. */
type AckMineRow = Omit<AckMine, 'children' | 'consent' | 'answer' | 'answeredAt' | 'closed'> &
  Partial<Pick<AckMine, 'consent' | 'answer' | 'answeredAt' | 'closed'>> & {
    readonly children: ReadonlyArray<{ readonly id: string; readonly name: string; readonly ofAge?: boolean; readonly staffNo?: boolean }>;
  };

function asMine(row: AckMineRow): AckMine {
  return {
    ...row,
    children: row.children.map((child) => ({ id: child.id, name: child.name, ofAge: child.ofAge === true, staffNo: child.staffNo === true })),
    consent: row.consent === true,
    answer: row.answer ?? (row.ackedAt === null ? null : 'YES'),
    answeredAt: row.answeredAt ?? row.ackedAt,
    closed: row.closed === true,
  };
}

/** A page of a list (ack-views.ts AckPage): the items, newest first, and the id to ask after for the next, older page (null: that was the last). */
export interface AckPage<T> {
  readonly items: readonly T[];
  readonly next: string | null;
}

/** Which page to ask for: after the message with this id, at most this many (the gateway answers 50 and allows 100). */
export interface AckPageQuery {
  readonly after?: string;
  readonly limit?: number;
}

const BASE = '/api/v1/acknowledgements';

/** Newest first, as the gateway sends them: sorted here too, so the list never depends on that. */
export function newestFirst(rows: readonly AckMine[]): AckMine[] {
  return [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

/** A consent question that asks this guardian about nobody: every child in it is of age. */
export function allOfAge(row: Pick<AckMine, 'consent' | 'children'>): boolean {
  return row.consent && row.children.length > 0 && row.children.every((child) => child.ofAge);
}

/** How many of the messages in hand still wait for this guardian (more may wait on a page not yet asked for): neither confirmed nor answered, not ended, and about somebody. */
export function waitingCount(rows: readonly AckMine[]): number {
  return rows.filter((row) => row.ackedAt === null && row.answer !== 'NO' && !row.closed && !allOfAge(row)).length;
}

/** The query string for what is set, and nothing for what is not. */
function queryOf(query: AckPageQuery): string {
  const parts: string[] = [];
  if (query.after !== undefined) parts.push(`after=${encodeURIComponent(query.after)}`);
  if (query.limit !== undefined) parts.push(`limit=${encodeURIComponent(String(query.limit))}`);
  return parts.length === 0 ? '' : `?${parts.join('&')}`;
}

/**
 * GET /api/v1/acknowledgements/mine, one page: without `after` the newest
 * messages, with it the page of older ones that follows that message. A page
 * can hold fewer than asked (the gateway leaves out a request that concerns
 * none of the guardian's children), and still have an older one behind it:
 * only `next` says whether there is more. A bare array is the answer from
 * before the route paged (capped at 100); it is read as the one page it is.
 * A 404 WITHOUT a code is a gateway that has no such route (one from before
 * Kvittens, or rolled back past it) and has nothing to ask: an empty page, not
 * an error on every visit. The route's own refusals carry a code.
 */
export async function fetchMyAcks(query: AckPageQuery = {}): Promise<AckPage<AckMine>> {
  try {
    const page = await apiRequest<AckMineRow[] | { items?: AckMineRow[]; next?: unknown } | undefined>(`${BASE}/mine${queryOf(query)}`);
    if (Array.isArray(page)) return { items: newestFirst(page.map(asMine)), next: null };
    return { items: newestFirst((page?.items ?? []).map(asMine)), next: typeof page?.next === 'string' ? page.next : null };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && !error.code) return { items: [], next: null };
    throw error;
  }
}

export type ConfirmOutcome =
  /** Confirmed, or a yes to a consent question. */
  | { readonly kind: 'CONFIRMED'; readonly ackedAt: string }
  /** A no to a consent question. */
  | { readonly kind: 'DECLINED'; readonly declinedAt: string }
  /** ACK_CONSENT_LIST_CLOSED or ACK_ANSWER_CHANGE_NEEDED: the question has been ended or answered since the list was read. */
  | { readonly kind: 'MOVED' }
  /** ACK_PUPIL_OF_AGE: every child the question is about has come of age since the list was read. */
  | { readonly kind: 'OF_AGE' }
  /** CONSENT_ANSWER_REQUIRED: the message asks for a consent, which the card in hand did not say. */
  | { readonly kind: 'ASKS_CONSENT' }
  /** ACK_CUSTODY_ENDED: the message no longer concerns this guardian. */
  | { readonly kind: 'ENDED' }
  /** ACK_NOT_FOUND: the message is gone, or never was this person's. */
  | { readonly kind: 'GONE' }
  /** ACK_NOT_A_GUARDIAN: only a guardian confirms. */
  | { readonly kind: 'NOT_GUARDIAN' }
  /** The phone is joined to no network: nothing was sent. Never queued. */
  | { readonly kind: 'OFFLINE' }
  /** No answer of the gateway's own, and the message read again does not show what was pressed. */
  | { readonly kind: 'LOST' }
  /** No answer of the gateway's own, and the message could not be read again either. */
  | { readonly kind: 'LOST_UNREAD' }
  | { readonly kind: 'FAILED' };

/** What a POST comes to before the message has been read again (useAcknowledgements). */
export type SendOutcome = ConfirmOutcome | { readonly kind: 'UNANSWERED' };

/**
 * No answer of the gateway's own: nothing at all, none in time, a body that
 * could not be read, or a 5xx, which a server on the way may have given. What
 * was pressed may have been saved. DATABASE_BUSY is the gateway saying that
 * nothing was done.
 */
function isUnanswered(error: unknown): boolean {
  return !(error instanceof ApiError) || (error.status >= 500 && error.code !== 'DATABASE_BUSY');
}

function failureOf(error: unknown): SendOutcome {
  if (isUnanswered(error) || !(error instanceof ApiError)) return { kind: 'UNANSWERED' };
  switch (error.code) {
    case 'ACK_CUSTODY_ENDED':
      return { kind: 'ENDED' };
    case 'ACK_NOT_FOUND':
      return { kind: 'GONE' };
    case 'ACK_NOT_A_GUARDIAN':
      return { kind: 'NOT_GUARDIAN' };
    case 'ACK_CONSENT_LIST_CLOSED':
    case 'ACK_ANSWER_CHANGE_NEEDED':
      return { kind: 'MOVED' };
    case 'ACK_PUPIL_OF_AGE':
      return { kind: 'OF_AGE' };
    case 'CONSENT_ANSWER_REQUIRED':
      return { kind: 'ASKS_CONSENT' };
    default:
      return { kind: 'FAILED' };
  }
}

/** The time the gateway answered, and now when it answered none: the next read of the list corrects it. */
const timeOf = (value: unknown): string => (typeof value === 'string' ? value : new Date().toISOString());

/**
 * What the message says of a press that got no answer: saved when it shows the
 * yes or the no that was pressed (ordinary confirmation: a yes), null when it
 * does not.
 */
export function savedAs(row: AckMine, yes: boolean): ConfirmOutcome | null {
  if (row.answer !== (yes ? 'YES' : 'NO')) return null;
  return yes ? { kind: 'CONFIRMED', ackedAt: timeOf(row.ackedAt) } : { kind: 'DECLINED', declinedAt: timeOf(row.answeredAt) };
}

/**
 * One POST on a message. A phone joined to no network at all says OFFLINE
 * without asking; one that only doubts its network tries, because the gateway
 * may well be reachable. The request has a time limit, so that one that hangs
 * does not keep the buttons closed.
 */
async function post(id: string, action: 'confirm' | 'decline', body?: Record<string, boolean>): Promise<SendOutcome> {
  if (await noNetwork()) return { kind: 'OFFLINE' };
  try {
    const done = await withinTime((signal) =>
      apiRequest<{ ackedAt?: unknown; declinedAt?: unknown } | undefined>(`${BASE}/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
        signal,
        ...(body === undefined ? {} : { body }),
      }),
    );
    return action === 'decline'
      ? { kind: 'DECLINED', declinedAt: timeOf(done?.declinedAt) }
      : { kind: 'CONFIRMED', ackedAt: timeOf(done?.ackedAt) };
  } catch (error) {
    return failureOf(error);
  }
}

/**
 * POST /api/v1/acknowledgements/:id/confirm of an ordinary message, no body.
 * The answer is the time of the first confirmation (the gateway's, not the
 * phone's clock).
 */
export function confirmAck(id: string): Promise<SendOutcome> {
  return post(id, 'confirm');
}

/**
 * A yes or a no to a consent question. A yes is a confirmation that says it is
 * about a consent, and `change` that it takes back the guardian's own no; a no
 * has its own route and no body.
 */
export function answerAck(id: string, yes: boolean, change: boolean): Promise<SendOutcome> {
  if (!yes) return post(id, 'decline');
  return post(id, 'confirm', change ? { consent: true, change: true } : { consent: true });
}

// ─── What the screen says of an outcome ───────────────────────────────────────

export interface Note {
  readonly tone: Tone;
  readonly text: string;
}

/** What is not an answer taken, which the card itself shows. */
type Refusal = Exclude<ConfirmOutcome['kind'], 'CONFIRMED' | 'DECLINED'>;

const NOTE_KEY: Record<Refusal, { readonly tone: Tone; readonly key: MessageKey }> = {
  ENDED: { tone: 'neutral', key: 'acks.custodyEnded' },
  GONE: { tone: 'neutral', key: 'acks.gone' },
  NOT_GUARDIAN: { tone: 'danger', key: 'acks.notGuardian' },
  MOVED: { tone: 'warning', key: 'acks.moved' },
  OF_AGE: { tone: 'warning', key: 'acks.ofAgeRefused' },
  ASKS_CONSENT: { tone: 'warning', key: 'acks.asksConsent' },
  OFFLINE: { tone: 'warning', key: 'acks.offline' },
  LOST: { tone: 'warning', key: 'acks.lost' },
  LOST_UNREAD: { tone: 'warning', key: 'acks.lostUnread' },
  FAILED: { tone: 'danger', key: 'acks.failed' },
};

/** The same in the words of a question that is answered and not confirmed. */
const ANSWER_NOTE_KEY: Partial<Record<Refusal, MessageKey>> = {
  ENDED: 'acks.custodyEndedAnswer',
  NOT_GUARDIAN: 'acks.notGuardianAnswer',
  OFFLINE: 'acks.answerOffline',
  LOST: 'acks.answerLost',
  LOST_UNREAD: 'acks.answerLostUnread',
  FAILED: 'acks.answerFailed',
};

/** The sentence for an outcome that is not an answer taken, in the reader's language; `answering`: the tap was a yes or a no. */
export function noteOf(outcome: ConfirmOutcome, t: Translate, answering = false): Note | null {
  if (outcome.kind === 'CONFIRMED' || outcome.kind === 'DECLINED') return null;
  const note = NOTE_KEY[outcome.kind];
  return { tone: note.tone, text: t((answering ? ANSWER_NOTE_KEY[outcome.kind] : undefined) ?? note.key) };
}

/** The refusals after which the message has moved on without the guardian: the list is read again. */
export function isStale(outcome: ConfirmOutcome): boolean {
  return outcome.kind === 'ENDED' || outcome.kind === 'GONE' || outcome.kind === 'MOVED' || outcome.kind === 'OF_AGE' || outcome.kind === 'ASKS_CONSENT';
}
