import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { loadProblem } from '../services/coverRequests';
import { withinTime } from '../services/answerLimit';
import { answerAck, confirmAck, fetchMyAcks, isStale, savedAs, type AckMine, type ConfirmOutcome, type SendOutcome } from '../services/acknowledgements';

/**
 * The guardian's messages to confirm, for the Meddelanden tab
 * (services/acknowledgements.ts is the gateway client and the wording of an
 * outcome; this holds the screen's state around it).
 *
 * READ AGAIN WHEN THE TAB IS SEEN. A tab stays mounted once opened, and a
 * push about a message opens it: the list is read whenever the tab gains
 * focus and whenever the app returns to the front while it is focused, and
 * by a pull. A message the school has just asked about is therefore there
 * when the person arrives.
 *
 * ONE REQUEST PER MESSAGE. A confirmation, and a yes or a no, is single-flight
 * per message: while one is in the air its buttons are closed, and a second tap
 * that gets in before the render is dropped by the ref. Another message stays
 * pressable, so a request that hangs on a poor network does not lock the rest.
 * Nothing is queued (an answer must be made now, services/acknowledgements.ts).
 *
 * THE LIST COMES IN PAGES. The first read is the newest page; `fetchNextPage`
 * asks for the older page after the last message in hand and lays it under
 * the rest. A page that cannot be had says so beside the list (the same two
 * words as a read, OFFLINE or FAILED) and leaves every message already in
 * hand where it is. A read of the whole list (a pull, the tab seen again, the
 * app returning) starts over at the newest page: it is also how a message
 * that has moved on leaves the list, and an older page that was in the air
 * when it began is dropped, not laid under a list that is no longer the one it
 * followed. What waits is counted among the messages in hand only, and
 * `hasNextPage` is how the screen knows that is not all of them.
 *
 * AN ANSWER IS REMEMBERED OVER THE LIST. What the gateway answered is laid over
 * the row it belongs to, so a read that was already in the air when the person
 * tapped cannot bring the button back. A read that began after the answer came
 * has it already, or something newer (a yes on another device after a no here),
 * and takes the remembered one away. It is laid over the message wherever it
 * sits, on the first page or the fifth.
 *
 * ONE THING IS READ AGAIN AFTER AN ANSWER. Whether the school has written a no
 * about a child is told beside a yes only, so the gateway's answer to a yes to a
 * consent question says nothing of it: the message's page is read again and the
 * message's children are written, nothing else, since another press may have
 * answered by the time the read is in.
 *
 * NO ANSWER IS NO REFUSAL. When the gateway gives none of its own (the network
 * broke, the time ran out, a 5xx), what was pressed may have been saved. The
 * page that holds the message is read again, by the cursor of the message
 * above it, and the card shows what it says: saved counts as saved, anything
 * else is said to be unknown. The buttons stay closed while that is read.
 */

export interface AcknowledgementsState {
  /** The first read is under way. */
  readonly isLoading: boolean;
  /** A pull to refresh is under way. */
  readonly isRefreshing: boolean;
  /** Every page read so far, newest first, each message with the person's answer laid over it. */
  readonly items: readonly AckMine[];
  /** Whether any read has answered: a failed first read has no list to show. */
  readonly hasLoaded: boolean;
  /** Why the last read failed; the list shown, if any, is then the last one read. */
  readonly problem: 'OFFLINE' | 'FAILED' | null;
  /** The gateway has an older page than the last one read. */
  readonly hasNextPage: boolean;
  /** The older page is being asked for. */
  readonly isFetchingNextPage: boolean;
  /** Why the last ask for an older page failed, until the next ask or read; the messages in hand stay. */
  readonly nextPageProblem: 'OFFLINE' | 'FAILED' | null;
  /** The messages whose confirmation or answer is in the air. */
  readonly pending: ReadonlySet<string>;
  /** What became of the last tap on a message that was not taken (no network, a failure), until the next tap or read. */
  readonly failures: Readonly<Record<string, ConfirmOutcome>>;
  /** A message that has moved on without the person (their guardianship ended, it is gone, or it has been ended or answered), until the next tap or read. */
  readonly stale: StaleNote | null;
  readonly refresh: () => void;
  /** Asks for the page after the last message in hand; does nothing when there is none or one is already in the air. */
  readonly fetchNextPage: () => Promise<void>;
  /** Null when the tap was dropped because the message already had one in the air. */
  readonly confirm: (id: string) => Promise<ConfirmOutcome | null>;
  /** A yes or a no to a consent question; `change`: a yes that takes back the person's own no. Null as for confirm. */
  readonly answer: (id: string, yes: boolean, change: boolean) => Promise<ConfirmOutcome | null>;
}

/** The outcome of the tap that found its message moved on, and whether that tap was a yes or a no. */
export interface StaleNote {
  readonly outcome: ConfirmOutcome;
  readonly answering: boolean;
}

/** An answer the gateway has taken, laid over its message until a read that began later answers. */
interface Taken {
  readonly row: Pick<AckMine, 'ackedAt' | 'answer' | 'answeredAt'>;
  /** The newest read when the answer came. */
  readonly after: number;
}

function takenRow(outcome: ConfirmOutcome): Taken['row'] | null {
  if (outcome.kind === 'CONFIRMED') return { ackedAt: outcome.ackedAt, answer: 'YES', answeredAt: outcome.ackedAt };
  if (outcome.kind === 'DECLINED') return { ackedAt: null, answer: 'NO', answeredAt: outcome.declinedAt };
  return null;
}

/** The older page laid under the rows in hand, a message the gateway sends twice shown once. */
function appended(rows: readonly AckMine[], older: readonly AckMine[]): AckMine[] {
  const known = new Set(rows.map((row) => row.id));
  return [...rows, ...older.filter((row) => !known.has(row.id))];
}

function without<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const { [key]: _dropped, ...rest } = record;
  void _dropped;
  return rest;
}

export function useAcknowledgements(): AcknowledgementsState {
  const [rows, setRows] = useState<AckMine[]>([]);
  /** The id the older page is asked after; null: the last page is in hand. */
  const [cursor, setCursor] = useState<string | null>(null);
  const [isFetchingNextPage, setIsFetchingNextPage] = useState(false);
  const [nextPageProblem, setNextPageProblem] = useState<'OFFLINE' | 'FAILED' | null>(null);
  const [taken, setTaken] = useState<Record<string, Taken>>({});
  const [hasLoaded, setHasLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [problem, setProblem] = useState<'OFFLINE' | 'FAILED' | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [failures, setFailures] = useState<Record<string, ConfirmOutcome>>({});
  const [stale, setStale] = useState<StaleNote | null>(null);
  /** The newest read: an older answer arriving late never replaces it. */
  const newest = useRef(0);
  /** The newest read whose rows were written. */
  const applied = useRef(0);
  const alive = useRef(true);
  const inFlight = useRef(new Set<string>());
  const fetchingNext = useRef(false);
  const focused = useRef(false);
  /** The rows in hand, for the cursor of a read after a lost answer. */
  const held = useRef<readonly AckMine[]>([]);

  useEffect(() => {
    held.current = rows;
  }, [rows]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** `keepStale`: the read after a refusal keeps the sentence that explains why the list changed. */
  const load = useCallback(async (keepStale: boolean): Promise<void> => {
    const mine = ++newest.current;
    const current = (): boolean => alive.current && mine === newest.current;
    try {
      const page = await fetchMyAcks();
      if (!current()) return;
      applied.current = mine;
      setRows([...page.items]);
      // This read began after those answers came, so it knows of them.
      setTaken((all) => Object.fromEntries(Object.entries(all).filter(([, answer]) => answer.after >= mine)));
      setCursor(page.next);
      setNextPageProblem(null);
      setHasLoaded(true);
      setProblem(null);
      setFailures({});
      if (!keepStale) setStale(null);
    } catch (error) {
      const why = await loadProblem(error);
      if (current()) setProblem(why);
    } finally {
      if (current()) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void load(false);
      return () => {
        focused.current = false;
      };
    }, [load]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && focused.current) void load(false);
    });
    return () => subscription.remove();
  }, [load]);

  const refresh = useCallback((): void => {
    setIsRefreshing(true);
    void load(false);
  }, [load]);

  const fetchNextPage = useCallback(async (): Promise<void> => {
    if (cursor === null || fetchingNext.current) return;
    fetchingNext.current = true;
    setIsFetchingNextPage(true);
    setNextPageProblem(null);
    // A read of the whole list that begins while this is in the air starts over
    // at the newest page: this page then follows a list that is gone.
    const mine = newest.current;
    const current = (): boolean => alive.current && mine === newest.current;
    try {
      const page = await fetchMyAcks({ after: cursor });
      if (!current()) return;
      setRows((all) => appended(all, page.items));
      setCursor(page.next);
    } catch (error) {
      const why = await loadProblem(error);
      if (current()) setNextPageProblem(why);
    } finally {
      fetchingNext.current = false;
      if (alive.current) setIsFetchingNextPage(false);
    }
  }, [cursor]);

  /** What became of a press that got no answer: the page with the message, read again. */
  const readBack = useCallback(async (id: string, yes: boolean, query: { readonly after?: string }): Promise<ConfirmOutcome> => {
    const asked = newest.current;
    const page = await withinTime(() => fetchMyAcks(query)).catch(() => undefined);
    const row = page?.items.find((item) => item.id === id);
    if (!row) return { kind: 'LOST_UNREAD' };
    // Not over a list read after this one was asked for, nor kept for a card no longer in hand: its page is read afresh.
    if (alive.current && applied.current <= asked && held.current.some((item) => item.id === id)) {
      setRows((all) => all.map((item) => (item.id === id ? row : item)));
      // Laid over the row as an answer is, so that an older read still in the air cannot undo it.
      const after = newest.current;
      setTaken((all) => ({ ...all, [id]: { row: { ackedAt: row.ackedAt, answer: row.answer, answeredAt: row.answeredAt }, after } }));
    }
    return savedAs(row, yes) ?? { kind: 'LOST' };
  }, []);

  /** The children of a message read again after a yes to a consent question; the answer itself is left as it stands. */
  const readChildren = useCallback(async (id: string, query: { readonly after?: string }): Promise<void> => {
    const asked = newest.current;
    const page = await withinTime(() => fetchMyAcks(query)).catch(() => undefined);
    const read = page?.items.find((item) => item.id === id);
    // Not over a list read after this one was asked for.
    if (read && alive.current && applied.current <= asked) setRows((all) => all.map((item) => (item.id === id ? { ...item, children: read.children } : item)));
  }, []);

  const send = useCallback(
    async (id: string, answering: boolean, yes: boolean, call: () => Promise<SendOutcome>): Promise<ConfirmOutcome | null> => {
      if (inFlight.current.has(id)) return null;
      inFlight.current.add(id);
      setPending(new Set(inFlight.current));
      setFailures((all) => without(all, id));
      setStale(null);
      let outcome: ConfirmOutcome;
      // A message read after a lost answer is written whole (readBack), and needs no second read.
      let answered = false;
      // Where the card stood at the press: the list may have started over by the time there is something to read back.
      const at = held.current.findIndex((row) => row.id === id);
      const query = at > 0 ? { after: held.current[at - 1]!.id } : {};
      try {
        const sent = await call();
        answered = sent.kind !== 'UNANSWERED';
        outcome = sent.kind === 'UNANSWERED' ? await readBack(id, yes, query) : sent;
      } finally {
        inFlight.current.delete(id);
      }
      if (!alive.current) return outcome;
      setPending(new Set(inFlight.current));
      const row = takenRow(outcome);
      if (row) {
        const after = newest.current;
        setTaken((all) => ({ ...all, [id]: { row, after } }));
        if (answering && answered && outcome.kind === 'CONFIRMED') void readChildren(id, query);
      } else if (isStale(outcome)) {
        // The message has moved on without the person: the list is read
        // again, and the sentence stays above it, because the card it was
        // about may be gone by then.
        setStale({ outcome, answering });
        void load(true);
      } else {
        setFailures((all) => ({ ...all, [id]: outcome }));
      }
      return outcome;
    },
    [load, readBack, readChildren],
  );

  const confirm = useCallback((id: string) => send(id, false, true, () => confirmAck(id)), [send]);
  const answer = useCallback((id: string, yes: boolean, change: boolean) => send(id, true, yes, () => answerAck(id, yes, change)), [send]);

  const items = useMemo(
    () => rows.map((row) => (taken[row.id] ? { ...row, ...taken[row.id]!.row } : row)),
    [rows, taken],
  );

  return {
    isLoading,
    isRefreshing,
    items,
    hasLoaded,
    problem,
    hasNextPage: cursor !== null,
    isFetchingNextPage,
    nextPageProblem,
    pending,
    failures,
    stale,
    refresh,
    fetchNextPage,
    confirm,
    answer,
  };
}
