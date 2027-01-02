/**
 * Meddelanden (Kvittens), rendered whole with the gateway's two calls replaced.
 *
 * What is pinned is what a guardian sees and what the screen asks of the
 * gateway: the messages that concern their own children, newest first, with
 * the school's rule in words and never a word about the other guardian; one
 * button per message that cannot be pressed twice and closes while its
 * request is in the air; the card that turns into "Bekräftat <tid>"; an
 * offline phone told so and the button left to press again, with nothing
 * queued; a guardianship that has ended (409) or a message that is gone (404)
 * said kindly with the list read again; the list in pages (the summary that
 * claims no total while an older page exists, "Visa äldre" under the last card,
 * the page that fails without taking the cards above it with it); and what a
 * screen reader is told. Under TZ=UTC, so the instants read as written.
 */
import React from 'react';
import { AccessibilityInfo, Alert, AppState, Platform, RefreshControl } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import type { AckMine, AckPage, ConfirmOutcome } from '../../services/acknowledgements';

let mockLocale: 'sv' | 'en' = 'sv';
let mockFocusEffect: (() => void | (() => void)) | null = null;

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  // As a focused tab: the effect runs on mount; the test can run it again, as the tab gaining focus does.
  useFocusEffect: (effect: () => void | (() => void)) => {
    mockFocusEffect = effect;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(effect, [effect]);
  },
}));
jest.mock('../../context/LocaleContext', () => {
  // One object per language, built in the factory: a new t per render would reload the screen without end.
  const catalogue = require('../../i18n');
  const sv = { t: catalogue.translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  const en = { t: catalogue.translatorFor('en'), locale: 'en', setLocale: jest.fn() };
  return { useI18n: () => (mockLocale === 'en' ? en : sv) };
});
jest.mock('../../services/acknowledgements', () => ({
  ...jest.requireActual('../../services/acknowledgements'),
  fetchMyAcks: jest.fn(),
  confirmAck: jest.fn(),
  answerAck: jest.fn(),
}));
jest.mock('../../services/coverRequests', () => ({
  ...jest.requireActual('../../services/coverRequests'),
  loadProblem: jest.fn(),
}));

import { answerAck, confirmAck, fetchMyAcks } from '../../services/acknowledgements';
import { loadProblem } from '../../services/coverRequests';
import { AcknowledgementsScreen } from './AcknowledgementsScreen';

type Tree = TestRenderer.ReactTestRenderer;
type Instance = TestRenderer.ReactTestInstance;

const sv = translatorFor('sv');
const BUTTON = 'Jag har tagit del av detta';

const ack = (id: string, over: Partial<AckMine> = {}): AckMine => ({
  id,
  title: 'Utflykten är på torsdag',
  body: 'Ta med matsäck och regnkläder.',
  rule: 'ANY',
  authorName: 'Anna Lind',
  createdAt: '2026-10-13T07:00:00.000Z',
  children: [{ id: 'c-1', name: 'Alva Elev', ofAge: false, staffNo: false }],
  ackedAt: null,
  consent: false,
  answer: null,
  answeredAt: null,
  closed: false,
  ...over,
});

const isHostOf = (node: Instance, name: string): boolean => (node.type as unknown) === name;
const textOf = (node: Instance): string => [node.props.children].flat(Infinity).join('');
const texts = (tree: Tree): string[] => tree.root.findAll((n) => isHostOf(n, 'Text')).map(textOf);
const hasText = (tree: Tree, text: string): boolean => texts(tree).includes(text);

/** What a finger presses where each text `label` is: the nearest holder of an onPress. */
function touchables(tree: Tree, label: string): Instance[] {
  return tree.root
    .findAll((n) => isHostOf(n, 'Text') && textOf(n) === label)
    .map((node) => {
      for (let at: Instance | null = node; at; at = at.parent) {
        if (typeof at.props.onPress === 'function') return at;
      }
      throw new Error(`nothing to press holds "${label}"`);
    });
}

/** The one thing a finger presses where the text `label` is. */
function touchable(tree: Tree, label: string): Instance {
  const found = touchables(tree, label);
  if (found.length !== 1) throw new Error(`expected one "${label}" to press, found ${found.length}`);
  return found[0]!;
}

/** The nearest live region around a node, or null. */
function liveRegionAround(node: Instance): Instance | null {
  let at: Instance | null = node.parent;
  while (at && at.props.accessibilityLiveRegion !== 'polite') at = at.parent;
  return at;
}

const isInside = (outer: Instance, inner: Instance): boolean => {
  for (let at: Instance | null = inner.parent; at; at = at.parent) if (at === outer) return true;
  return false;
};

/** Every button that confirms, in the order the list shows them: the innermost holder of each press (a busy one shows a spinner, not its words). */
function buttons(tree: Tree): Instance[] {
  const holders = tree.root.findAll(
    (n) => typeof n.props.onPress === 'function' && n.props.accessibilityRole === 'button' && !isHostOf(n, 'View'),
  );
  return holders.filter((holder) => !holders.some((other) => other !== holder && isInside(holder, other)));
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function press(node: Instance): Promise<void> {
  await act(async () => {
    node.props.onPress();
  });
  await settle();
}

async function render(): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(<AcknowledgementsScreen />);
  });
  await settle();
  return tree;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const page = (items: AckMine[], next: string | null = null): AckPage<AckMine> => ({ items, next });
const read = (rows: AckMine[], next: string | null = null) => jest.mocked(fetchMyAcks).mockResolvedValue(page(rows, next));
const confirmed = (at = '2026-10-13T08:00:00.000Z'): ConfirmOutcome => ({ kind: 'CONFIRMED', ackedAt: at });

let tree: Tree | null = null;

// The first render of the screen loads React Native's list stack (FlatList,
// VirtualizedList, the touchables), which took seconds on a cold cache; a test
// that times out is not stopped and its body runs into the next. So it is done
// once, before the tests, with an allowance of its own (ScheduleScreen.test).
beforeAll(async () => {
  read([ack('warm')]);
  const warmed = await render();
  await act(async () => warmed.unmount());
}, 60_000);

beforeEach(() => {
  mockLocale = 'sv';
  mockFocusEffect = null;
  read([]);
  jest.mocked(confirmAck).mockResolvedValue(confirmed());
  jest.mocked(answerAck).mockImplementation(async (_id, yes) =>
    yes ? confirmed() : { kind: 'DECLINED', declinedAt: '2026-10-13T08:00:00.000Z' },
  );
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.mocked(loadProblem).mockResolvedValue('FAILED');
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
});

describe('AcknowledgementsScreen', () => {
  describe('the list', () => {
    it('draws a message with its title, sender and time, its text, the children it is about, the rule and one button', async () => {
      read([ack('a1', { children: [{ id: 'c-1', name: 'Alva Elev', ofAge: false, staffNo: false }, { id: 'c-2', name: 'Bo Elev', ofAge: false, staffNo: false }] })]);
      tree = await render();
      expect(hasText(tree, sv('acks.title'))).toBe(true);
      expect(hasText(tree, '1 meddelande väntar på din bekräftelse')).toBe(true);
      for (const text of [
        'Utflykten är på torsdag',
        'Från Anna Lind, tis 13 okt 07:00',
        'Ta med matsäck och regnkläder.',
        'Gäller: Alva Elev, Bo Elev',
        BUTTON,
      ]) {
        expect(texts(tree)).toContain(text);
      }
      expect(touchables(tree, BUTTON)).toHaveLength(1);
    });

    it('shows the messages in the order it is given, newest first', async () => {
      read([
        ack('new', { title: 'Beslutet om ledighet', createdAt: '2026-10-13T09:00:00.000Z' }),
        ack('old', { title: 'Utflykten är på torsdag', createdAt: '2026-10-01T09:00:00.000Z' }),
      ]);
      tree = await render();
      const titles = texts(tree).filter((text) => text === 'Beslutet om ledighet' || text === 'Utflykten är på torsdag');
      expect(titles).toEqual(['Beslutet om ledighet', 'Utflykten är på torsdag']);
    });

    it('counts the messages that wait, and says when none does', async () => {
      read([ack('a1'), ack('a2'), ack('a3', { ackedAt: '2026-10-13T08:00:00.000Z' })]);
      tree = await render();
      expect(hasText(tree, '2 meddelanden väntar på din bekräftelse')).toBe(true);
      await act(async () => tree?.unmount());
      read([ack('a3', { ackedAt: '2026-10-13T08:00:00.000Z' })]);
      tree = await render();
      expect(hasText(tree, sv('acks.subtitleNone'))).toBe(true);
    });

    it('says "all guardians" for the rule ALL and "one of you is enough" for ANY', async () => {
      read([ack('all', { rule: 'ALL', title: 'Beslutet' }), ack('any', { rule: 'ANY', title: 'Utflykten' })]);
      tree = await render();
      expect(hasText(tree, 'Skolan ber alla vårdnadshavare bekräfta')).toBe(true);
      expect(hasText(tree, 'Det räcker att en av er bekräftar')).toBe(true);
    });

    it('never says whether another guardian has confirmed, under either rule, confirmed or not', async () => {
      read([
        ack('a1', { rule: 'ALL' }),
        ack('a2', { rule: 'ANY' }),
        ack('a3', { rule: 'ALL', ackedAt: '2026-10-13T08:00:00.000Z' }),
        ack('a4', { rule: 'ANY', ackedAt: '2026-10-13T08:00:00.000Z' }),
      ]);
      tree = await render();
      const everything = texts(tree).join('|');
      expect(everything).not.toMatch(/den andra|andra vårdnadshavaren|annan vårdnadshavare|övriga|medförälder/i);
      expect(everything).not.toMatch(/other guardian|the other/i);
      // The rule is the school's request, in the words it was asked in.
      expect(everything).toContain('Skolan ber alla vårdnadshavare bekräfta');
    });

    it('words a sender-less message by the time it was sent', async () => {
      read([ack('a1', { authorName: '' })]);
      tree = await render();
      expect(hasText(tree, 'Skickat tis 13 okt 07:00')).toBe(true);
    });

    it('draws a message with no child in it without a line about children', async () => {
      read([ack('a1', { children: [] })]);
      tree = await render();
      expect(texts(tree).some((text) => text.startsWith('Gäller'))).toBe(false);
    });

    it('draws a message already confirmed as "Bekräftat <tid>" and without a button', async () => {
      read([ack('a1', { ackedAt: '2026-10-13T08:05:00.000Z' })]);
      tree = await render();
      expect(hasText(tree, 'Bekräftat tis 13 okt 08:05')).toBe(true);
      expect(hasText(tree, BUTTON)).toBe(false);
    });

    it('says there is nothing, in words, when the school has asked for nothing', async () => {
      tree = await render();
      expect(hasText(tree, sv('acks.emptyTitle'))).toBe(true);
      expect(hasText(tree, sv('acks.emptyBody'))).toBe(true);
    });

    it('reads again on a pull, and on the tab gaining focus', async () => {
      tree = await render();
      expect(fetchMyAcks).toHaveBeenCalledTimes(1);
      read([ack('a1')]);
      await act(async () => {
        tree!.root.findByType(RefreshControl).props.onRefresh();
      });
      await settle();
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
      expect(hasText(tree, BUTTON)).toBe(true);
      read([]);
      await act(async () => {
        mockFocusEffect?.();
      });
      await settle();
      expect(fetchMyAcks).toHaveBeenCalledTimes(3);
      expect(hasText(tree, BUTTON)).toBe(false);
    });

    it('reads again when the app returns to the front while the tab is open', async () => {
      tree = await render();
      // React Native's jest setup makes addEventListener a mock; the handler is the last one registered.
      const handler = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1] as (state: string) => void;
      await act(async () => handler('background'));
      expect(fetchMyAcks).toHaveBeenCalledTimes(1);
      await act(async () => handler('active'));
      await settle();
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
    });

    it('speaks English to an English reader', async () => {
      mockLocale = 'en';
      read([ack('a1', { rule: 'ALL' }), ack('a2', { ackedAt: '2026-10-13T08:05:00.000Z' })]);
      tree = await render();
      for (const text of [
        '1 message is waiting for your confirmation',
        'From Anna Lind, Tue 13 Oct 07:00',
        'About: Alva Elev',
        'The school asks all guardians to confirm',
        'One of you is enough to confirm',
        'I have taken note of this',
        'Confirmed Tue 13 Oct 08:05',
      ]) {
        expect(texts(tree)).toContain(text);
      }
    });
  });

  describe('the list in pages', () => {
    const OLDER = { title: 'Beslutet om ledighet', createdAt: '2026-09-01T07:00:00.000Z' };
    const MORE = 'Fler meddelanden finns: visa äldre';
    const SHOW_OLDER = 'Visa äldre';

    it('reads the newest page first, asks for no more, and shows no button when there is no older page', async () => {
      read([ack('a1')]);
      tree = await render();
      expect(fetchMyAcks).toHaveBeenCalledTimes(1);
      expect(fetchMyAcks).toHaveBeenCalledWith();
      expect(hasText(tree, '1 meddelande väntar på din bekräftelse')).toBe(true);
      expect(hasText(tree, MORE)).toBe(false);
      expect(hasText(tree, SHOW_OLDER)).toBe(false);
    });

    it('does not claim to know the total while an older page exists: the summary counts what is in hand and says more exist', async () => {
      read([ack('a1'), ack('a2')], 'a2');
      tree = await render();
      expect(hasText(tree, 'Minst 2 meddelanden väntar på din bekräftelse')).toBe(true);
      expect(hasText(tree, MORE)).toBe(true);
      expect(hasText(tree, '2 meddelanden väntar på din bekräftelse')).toBe(false);
      await act(async () => tree?.unmount());
      read([ack('a1', { ackedAt: '2026-10-13T08:00:00.000Z' })], 'a1');
      tree = await render();
      expect(hasText(tree, sv('acks.subtitleNoneMore'))).toBe(true);
      expect(hasText(tree, sv('acks.subtitleNone'))).toBe(false);
      expect(hasText(tree, MORE)).toBe(true);
    });

    it('shows "Visa äldre" under the last card, and asks for the page after the last message in hand', async () => {
      read([ack('a1'), ack('a2', { title: 'Andra' })], 'a2');
      tree = await render();
      jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([ack('a3', OLDER)]));
      await press(touchable(tree, SHOW_OLDER));
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
      expect(fetchMyAcks).toHaveBeenLastCalledWith({ after: 'a2' });
      const titles = texts(tree).filter((text) => ['Utflykten är på torsdag', 'Andra', 'Beslutet om ledighet'].includes(text));
      expect(titles).toEqual(['Utflykten är på torsdag', 'Andra', 'Beslutet om ledighet']);
      // The last page is in hand: the button and the sentence go, and the summary counts all three.
      expect(hasText(tree, SHOW_OLDER)).toBe(false);
      expect(hasText(tree, MORE)).toBe(false);
      expect(hasText(tree, '3 meddelanden väntar på din bekräftelse')).toBe(true);
    });

    it('goes on asking while pages keep a cursor, and each ask is after the last page’s own', async () => {
      read([ack('a1')], 'c1');
      tree = await render();
      jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([ack('a2', { ...OLDER, title: 'Andra' })], 'c2'));
      await press(touchable(tree, SHOW_OLDER));
      jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([ack('a3', { ...OLDER, title: 'Tredje' })]));
      await press(touchable(tree, SHOW_OLDER));
      expect(jest.mocked(fetchMyAcks).mock.calls.map(([query]) => query)).toEqual([undefined, { after: 'c1' }, { after: 'c2' }]);
      expect(hasText(tree, 'Tredje')).toBe(true);
      expect(hasText(tree, SHOW_OLDER)).toBe(false);
    });

    it('shows a message the gateway sends on two pages once', async () => {
      read([ack('a1'), ack('a2', { title: 'Andra' })], 'a2');
      tree = await render();
      jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([ack('a2', { title: 'Andra' }), ack('a3', OLDER)]));
      await press(touchable(tree, SHOW_OLDER));
      expect(texts(tree).filter((text) => text === 'Andra')).toHaveLength(1);
      expect(hasText(tree, 'Beslutet om ledighet')).toBe(true);
    });

    it('closes the button and words it as busy while the page is in the air, drops a second press, and opens it again after', async () => {
      read([ack('a1')], 'a1');
      tree = await render();
      const pending = deferred<AckPage<AckMine>>();
      jest.mocked(fetchMyAcks).mockReturnValueOnce(pending.promise);
      const button = touchable(tree, SHOW_OLDER);
      await press(button);
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
      const busy = touchable(tree, sv('acks.showOlderBusy'));
      expect(busy.props.disabled).toBe(true);
      expect(busy.props.accessibilityState).toEqual({ disabled: true, busy: true });
      await press(busy);
      await act(async () => button.props.onPress());
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);

      await act(async () => pending.resolve(page([ack('a2', OLDER)], 'a2')));
      await settle();
      const again = touchable(tree, SHOW_OLDER);
      expect(again.props.disabled).toBe(false);
      expect(again.props.accessibilityState).toEqual({ disabled: false, busy: false });
    });

    it('gives the button the role of a button and a name that says what it shows', async () => {
      read([ack('a1')], 'a1');
      tree = await render();
      const button = touchable(tree, SHOW_OLDER);
      expect(button.props.accessibilityRole).toBe('button');
      expect(button.props.accessibilityLabel).toBe('Visa äldre meddelanden');
    });

    it('keeps every card and says so, in place, when the older page cannot be had (no network), and asks again from the same button', async () => {
      read([ack('a1')], 'a1');
      tree = await render();
      jest.mocked(fetchMyAcks).mockRejectedValueOnce(new TypeError('Network request failed'));
      jest.mocked(loadProblem).mockResolvedValue('OFFLINE');
      await press(touchable(tree, SHOW_OLDER));
      expect(hasText(tree, sv('acks.olderOffline'))).toBe(true);
      expect(hasText(tree, 'Utflykten är på torsdag')).toBe(true);
      expect(touchables(tree, BUTTON)).toHaveLength(1);
      expect(hasText(tree, MORE)).toBe(true);
      // The read of the whole list did not fail, so its own sentence is not said.
      expect(hasText(tree, sv('acks.problemOffline'))).toBe(false);
      expect(hasText(tree, SHOW_OLDER)).toBe(false);
      const retry = touchable(tree, sv('acks.retryOlder'));
      expect(retry.props.accessibilityLabel).toBe('Försök igen att hämta äldre meddelanden');
      const note = tree.root.find((n) => isHostOf(n, 'Text') && textOf(n) === sv('acks.olderOffline'));
      expect(liveRegionAround(note)).not.toBeNull();

      jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([ack('a2', OLDER)]));
      await press(retry);
      expect(fetchMyAcks).toHaveBeenLastCalledWith({ after: 'a1' });
      expect(hasText(tree, sv('acks.olderOffline'))).toBe(false);
      expect(hasText(tree, 'Beslutet om ledighet')).toBe(true);
      expect(hasText(tree, 'Utflykten är på torsdag')).toBe(true);
    });

    it('says a page that failed otherwise as a failure, not as a missing network', async () => {
      read([ack('a1')], 'a1');
      tree = await render();
      jest.mocked(fetchMyAcks).mockRejectedValueOnce(new Error('HTTP 500'));
      await press(touchable(tree, SHOW_OLDER));
      expect(hasText(tree, sv('acks.olderFailed'))).toBe(true);
      expect(hasText(tree, sv('acks.olderOffline'))).toBe(false);
      expect(hasText(tree, 'Utflykten är på torsdag')).toBe(true);
    });

    it('clears the sentence about a failed page when the whole list is read again', async () => {
      read([ack('a1')], 'a1');
      tree = await render();
      jest.mocked(fetchMyAcks).mockRejectedValueOnce(new Error('HTTP 500'));
      await press(touchable(tree, SHOW_OLDER));
      expect(hasText(tree, sv('acks.olderFailed'))).toBe(true);
      await act(async () => {
        tree!.root.findByType(RefreshControl).props.onRefresh();
      });
      await settle();
      expect(hasText(tree, sv('acks.olderFailed'))).toBe(false);
      expect(hasText(tree, SHOW_OLDER)).toBe(true);
    });

    it('confirms a message that sits on an older page, lays the time over it there, and reads nothing again', async () => {
      read([ack('a1', { ackedAt: '2026-10-13T08:00:00.000Z' })], 'a1');
      tree = await render();
      jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([ack('a2', OLDER)]));
      await press(touchable(tree, SHOW_OLDER));
      await press(touchable(tree, BUTTON));
      expect(confirmAck).toHaveBeenCalledWith('a2');
      expect(hasText(tree, 'Bekräftat tis 13 okt 08:00')).toBe(true);
      expect(hasText(tree, BUTTON)).toBe(false);
      expect(hasText(tree, sv('acks.subtitleNone'))).toBe(true);
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
    });

    it('starts over at the newest page on a pull, and on the tab gaining focus', async () => {
      read([ack('a1')], 'a1');
      tree = await render();
      jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([ack('a2', OLDER)]));
      await press(touchable(tree, SHOW_OLDER));
      expect(hasText(tree, 'Beslutet om ledighet')).toBe(true);
      expect(hasText(tree, SHOW_OLDER)).toBe(false);
      read([ack('a1')], 'a1');
      await act(async () => {
        tree!.root.findByType(RefreshControl).props.onRefresh();
      });
      await settle();
      expect(fetchMyAcks).toHaveBeenLastCalledWith();
      expect(hasText(tree, 'Beslutet om ledighet')).toBe(false);
      expect(hasText(tree, SHOW_OLDER)).toBe(true);
    });

    it('drops an older page that was in the air when the whole list was read again', async () => {
      read([ack('a1')], 'a1');
      tree = await render();
      const pending = deferred<AckPage<AckMine>>();
      jest.mocked(fetchMyAcks).mockReturnValueOnce(pending.promise);
      await press(touchable(tree, SHOW_OLDER));
      read([ack('a1', { title: 'Nyläst' })], 'a1');
      await act(async () => {
        mockFocusEffect?.();
      });
      await settle();
      await act(async () => pending.resolve(page([ack('a2', OLDER)])));
      await settle();
      expect(hasText(tree, 'Nyläst')).toBe(true);
      expect(hasText(tree, 'Beslutet om ledighet')).toBe(false);
      // The list it followed is gone, so the person can ask again from the new one.
      expect(touchable(tree, SHOW_OLDER).props.disabled).toBe(false);
    });

    it('reads the list again from the newest page when a message on an older page has moved on (409), and keeps the sentence', async () => {
      read([ack('a1', { ackedAt: '2026-10-13T08:00:00.000Z' })], 'a1');
      tree = await render();
      jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([ack('a2', OLDER)]));
      await press(touchable(tree, SHOW_OLDER));
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'ENDED' });
      read([ack('a1', { ackedAt: '2026-10-13T08:00:00.000Z' })]);
      await press(touchable(tree, BUTTON));
      expect(hasText(tree, sv('acks.custodyEnded'))).toBe(true);
      expect(hasText(tree, 'Beslutet om ledighet')).toBe(false);
      expect(fetchMyAcks).toHaveBeenLastCalledWith();
    });

    it('does not say there are no messages for a first page with none in it that has older ones behind it', async () => {
      read([], 'p1');
      tree = await render();
      expect(hasText(tree, sv('acks.emptyTitle'))).toBe(false);
      expect(hasText(tree, sv('acks.emptyBody'))).toBe(false);
      expect(hasText(tree, MORE)).toBe(true);
      jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([ack('a1', OLDER)]));
      await press(touchable(tree, SHOW_OLDER));
      expect(fetchMyAcks).toHaveBeenLastCalledWith({ after: 'p1' });
      expect(hasText(tree, 'Beslutet om ledighet')).toBe(true);
    });

    it('speaks English to an English reader', async () => {
      mockLocale = 'en';
      read([ack('a1')], 'a1');
      tree = await render();
      for (const text of ['At least 1 message is waiting for your confirmation', 'There are more messages: show older', 'Show older']) {
        expect(texts(tree)).toContain(text);
      }
      jest.mocked(fetchMyAcks).mockRejectedValueOnce(new Error('HTTP 500'));
      await press(touchable(tree, 'Show older'));
      expect(texts(tree)).toContain('Older messages could not be fetched. Try again.');
      expect(texts(tree)).toContain('Try again');
    });
  });

  describe('reads that overlap', () => {
    it('never lets an older answer arriving late replace a newer one', async () => {
      read([ack('a1', { title: 'Första' })]);
      tree = await render();
      const slow = deferred<AckPage<AckMine>>();
      jest.mocked(fetchMyAcks).mockReturnValueOnce(slow.promise);
      await act(async () => {
        tree!.root.findByType(RefreshControl).props.onRefresh();
      });
      read([ack('a2', { title: 'Andra' })]);
      await act(async () => {
        mockFocusEffect?.();
      });
      await settle();
      expect(hasText(tree, 'Andra')).toBe(true);
      await act(async () => slow.resolve(page([ack('a1', { title: 'Första' })])));
      await settle();
      expect(hasText(tree, 'Andra')).toBe(true);
      expect(hasText(tree, 'Första')).toBe(false);
    });

    it('lets go of a request that is still in the air when the screen is left, without touching the screen again', async () => {
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        read([ack('a1')]);
        tree = await render();
        const pending = deferred<ConfirmOutcome>();
        jest.mocked(confirmAck).mockReturnValueOnce(pending.promise);
        await press(touchable(tree, BUTTON));
        await act(async () => tree?.unmount());
        tree = null;
        await act(async () => pending.resolve(confirmed()));
        await settle();
        expect(errors).not.toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }
    });
  });

  describe('when it cannot be read', () => {
    it('tells an offline phone so, in place of the list', async () => {
      jest.mocked(fetchMyAcks).mockRejectedValue(new TypeError('Network request failed'));
      jest.mocked(loadProblem).mockResolvedValue('OFFLINE');
      tree = await render();
      expect(hasText(tree, sv('acks.offlineTitle'))).toBe(true);
      expect(hasText(tree, sv('acks.problemOffline'))).toBe(true);
      expect(hasText(tree, sv('acks.emptyTitle'))).toBe(false);
    });

    it('says a read that failed otherwise, in place of the list', async () => {
      jest.mocked(fetchMyAcks).mockRejectedValue(new Error('HTTP 500'));
      tree = await render();
      expect(hasText(tree, sv('acks.failedTitle'))).toBe(true);
      expect(hasText(tree, sv('acks.problemFailed'))).toBe(true);
    });

    it('keeps the list it had and says it may be out of date when a later read fails offline', async () => {
      read([ack('a1')]);
      tree = await render();
      jest.mocked(fetchMyAcks).mockRejectedValue(new TypeError('Network request failed'));
      jest.mocked(loadProblem).mockResolvedValue('OFFLINE');
      await act(async () => {
        tree!.root.findByType(RefreshControl).props.onRefresh();
      });
      await settle();
      expect(hasText(tree, sv('acks.problemOffline'))).toBe(true);
      expect(hasText(tree, BUTTON)).toBe(true);
    });

    it('keeps the list it had and says the update failed when a later read fails otherwise', async () => {
      read([ack('a1')]);
      tree = await render();
      jest.mocked(fetchMyAcks).mockRejectedValue(new Error('HTTP 500'));
      await act(async () => {
        tree!.root.findByType(RefreshControl).props.onRefresh();
      });
      await settle();
      expect(hasText(tree, sv('acks.problemFailed'))).toBe(true);
      expect(hasText(tree, BUTTON)).toBe(true);
    });
  });

  describe('the tap', () => {
    it('confirms that message with the gateway, closes its button while the request is in the air, drops a second tap, and turns the card into "Bekräftat <tid>"', async () => {
      read([ack('a1'), ack('a2', { title: 'Beslutet om ledighet', createdAt: '2026-10-12T07:00:00.000Z' })]);
      tree = await render();
      const pending = deferred<ConfirmOutcome>();
      jest.mocked(confirmAck).mockReturnValueOnce(pending.promise);
      const [first, second] = buttons(tree);
      await press(first!);

      expect(confirmAck).toHaveBeenCalledTimes(1);
      expect(confirmAck).toHaveBeenCalledWith('a1');
      // That message's button is closed and busy; the other message stays pressable.
      expect(first!.props.disabled).toBe(true);
      expect(first!.props.accessibilityState).toEqual({ disabled: true, busy: true });
      expect(second!.props.disabled).toBe(false);
      // A second tap that gets in before the render is dropped.
      await press(first!);
      expect(confirmAck).toHaveBeenCalledTimes(1);

      await act(async () => pending.resolve(confirmed('2026-10-13T08:00:00.000Z')));
      await settle();

      expect(hasText(tree, 'Bekräftat tis 13 okt 08:00')).toBe(true);
      expect(touchables(tree, BUTTON)).toHaveLength(1);
      expect(hasText(tree, '1 meddelande väntar på din bekräftelse')).toBe(true);
      // The gateway has said all there is to say: the list is not read again.
      expect(fetchMyAcks).toHaveBeenCalledTimes(1);
    });

    it('can confirm two messages at once: one that hangs does not lock the other', async () => {
      read([ack('a1'), ack('a2', { title: 'Beslutet om ledighet', createdAt: '2026-10-12T07:00:00.000Z' })]);
      tree = await render();
      const hanging = deferred<ConfirmOutcome>();
      jest.mocked(confirmAck).mockReturnValueOnce(hanging.promise);
      const [first, second] = buttons(tree);
      await press(first!);
      await press(second!);
      expect(confirmAck).toHaveBeenCalledTimes(2);
      expect(jest.mocked(confirmAck).mock.calls.map(([id]) => id)).toEqual(['a1', 'a2']);
      expect(hasText(tree, 'Bekräftat tis 13 okt 08:00')).toBe(true);
      await act(async () => hanging.resolve(confirmed('2026-10-13T08:01:00.000Z')));
      await settle();
      expect(hasText(tree, 'Bekräftat tis 13 okt 08:01')).toBe(true);
      expect(hasText(tree, sv('acks.subtitleNone'))).toBe(true);
    });

    it('is not undone by a read that was already on its way when the person tapped', async () => {
      read([ack('a1')]);
      tree = await render();
      // A pull whose answer is slow, and still says "not confirmed".
      const slow = deferred<AckPage<AckMine>>();
      jest.mocked(fetchMyAcks).mockReturnValueOnce(slow.promise);
      await act(async () => {
        tree!.root.findByType(RefreshControl).props.onRefresh();
      });
      await press(touchable(tree, BUTTON));
      expect(hasText(tree, 'Bekräftat tis 13 okt 08:00')).toBe(true);
      await act(async () => slow.resolve(page([ack('a1')])));
      await settle();
      expect(hasText(tree, 'Bekräftat tis 13 okt 08:00')).toBe(true);
      expect(hasText(tree, BUTTON)).toBe(false);
    });

    it('tells an offline phone so, keeps the button pressable, queues nothing, and lets the person try again', async () => {
      read([ack('a1')]);
      tree = await render();
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'OFFLINE' });
      await press(touchable(tree, BUTTON));
      expect(hasText(tree, 'Bekräftelsen skickades inte. Kontrollera nätet och försök igen.')).toBe(true);
      expect(touchable(tree, BUTTON).props.disabled).toBe(false);
      expect(touchable(tree, BUTTON).props.accessibilityState).toEqual({ disabled: false, busy: false });
      expect(fetchMyAcks).toHaveBeenCalledTimes(1);

      await press(touchable(tree, BUTTON));
      expect(confirmAck).toHaveBeenCalledTimes(2);
      expect(hasText(tree, 'Bekräftat tis 13 okt 08:00')).toBe(true);
      expect(hasText(tree, 'Bekräftelsen skickades inte. Kontrollera nätet och försök igen.')).toBe(false);
    });

    it('says a failure, and lets the person try again', async () => {
      read([ack('a1')]);
      tree = await render();
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'FAILED' });
      await press(touchable(tree, BUTTON));
      expect(hasText(tree, sv('acks.failed'))).toBe(true);
      expect(touchable(tree, BUTTON).props.disabled).toBe(false);
    });

    it('says a refusal for someone who is not a guardian, and leaves the button', async () => {
      read([ack('a1')]);
      tree = await render();
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'NOT_GUARDIAN' });
      await press(touchable(tree, BUTTON));
      expect(hasText(tree, sv('acks.notGuardian'))).toBe(true);
      expect(touchable(tree, BUTTON).props.disabled).toBe(false);
    });

    it('says kindly that the message no longer concerns the guardian (409), reads the list again, and the card is gone', async () => {
      read([ack('a1'), ack('a2', { title: 'Beslutet om ledighet', createdAt: '2026-10-12T07:00:00.000Z' })]);
      tree = await render();
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'ENDED' });
      read([ack('a2', { title: 'Beslutet om ledighet', createdAt: '2026-10-12T07:00:00.000Z' })]);
      await press(buttons(tree)[0]!);
      expect(hasText(tree, 'Meddelandet gäller inte längre dig, så du behöver inte bekräfta det.')).toBe(true);
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
      expect(hasText(tree, 'Utflykten är på torsdag')).toBe(false);
      expect(hasText(tree, 'Beslutet om ledighet')).toBe(true);
      // The sentence is not an error: nothing is announced as an alert, and it clears on the next visit.
      read([ack('a2', { title: 'Beslutet om ledighet', createdAt: '2026-10-12T07:00:00.000Z' })]);
      await act(async () => {
        mockFocusEffect?.();
      });
      await settle();
      expect(hasText(tree, 'Meddelandet gäller inte längre dig, så du behöver inte bekräfta det.')).toBe(false);
    });

    it('says that a message that is gone is gone (404) and reads the list again', async () => {
      read([ack('a1')]);
      tree = await render();
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'GONE' });
      read([]);
      await press(touchable(tree, BUTTON));
      expect(hasText(tree, sv('acks.gone'))).toBe(true);
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
      expect(hasText(tree, BUTTON)).toBe(false);
    });

    it('keeps the sentence above the list even when the list cannot be read again', async () => {
      read([ack('a1')]);
      tree = await render();
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'ENDED' });
      jest.mocked(fetchMyAcks).mockRejectedValue(new TypeError('Network request failed'));
      jest.mocked(loadProblem).mockResolvedValue('OFFLINE');
      await press(touchable(tree, BUTTON));
      expect(hasText(tree, sv('acks.custodyEnded'))).toBe(true);
      expect(hasText(tree, sv('acks.problemOffline'))).toBe(true);
    });
  });

  describe('what a screen reader is told', () => {
    it('gives each button the role of a button, a name that says which message it confirms, and its state', async () => {
      read([ack('a1'), ack('a2', { title: 'Beslutet om ledighet', createdAt: '2026-10-12T07:00:00.000Z' })]);
      tree = await render();
      const [first, second] = buttons(tree);
      expect(first!.props.accessibilityRole).toBe('button');
      expect(first!.props.accessibilityLabel).toBe('Bekräfta att du har tagit del av meddelandet Utflykten är på torsdag');
      expect(second!.props.accessibilityLabel).toBe('Bekräfta att du har tagit del av meddelandet Beslutet om ledighet');
      expect(first!.props.accessibilityState).toEqual({ disabled: false, busy: false });
    });

    it('names a confirmed message and when, as one thing, and marks the glyph as decoration', async () => {
      read([ack('a1', { ackedAt: '2026-10-13T08:05:00.000Z' })]);
      tree = await render();
      const line = tree.root.find((n) => n.props.accessibilityLabel === 'Meddelandet Utflykten är på torsdag är bekräftat tis 13 okt 08:05');
      expect(line.props.accessible).toBe(true);
      const glyph = tree.root.find((n) => isHostOf(n, 'Text') && textOf(n) === '✓');
      expect(glyph.props.accessibilityElementsHidden).toBe(true);
    });

    it('marks each title and the screen’s own as a header', async () => {
      read([ack('a1')]);
      tree = await render();
      const headers = tree.root.findAll((n) => isHostOf(n, 'Text') && n.props.accessibilityRole === 'header').map(textOf);
      expect(headers).toEqual([sv('acks.title'), 'Utflykten är på torsdag']);
    });

    it('keeps the button’s place in a live region, so what it turns into is read out on Android', async () => {
      read([ack('a1')]);
      tree = await render();
      const button = touchable(tree, BUTTON);
      const region = liveRegionAround(button);
      expect(region).not.toBeNull();
      await press(button);
      const line = tree.root.find((n) => isHostOf(n, 'Text') && textOf(n) === 'Bekräftat tis 13 okt 08:00');
      // The same region, still mounted, now holding the confirmation.
      expect(liveRegionAround(line)).toBe(region);
    });

    it('announces on iOS, which has no live regions, what became of a press: the confirmation, or the note the card shows', async () => {
      read([ack('a1')]);
      tree = await render();
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'OFFLINE' });
      await press(touchable(tree, BUTTON));
      expect(jest.mocked(AccessibilityInfo.announceForAccessibility).mock.calls).toEqual([[sv('acks.offline')]]);
      await press(touchable(tree, BUTTON));
      expect(jest.mocked(AccessibilityInfo.announceForAccessibility).mock.calls).toEqual([
        [sv('acks.offline')],
        ['Du har bekräftat meddelandet Utflykten är på torsdag'],
      ]);
    });

    it('does not announce on Android as well: the live region says it, and saying it twice would be noise', async () => {
      const spy = jest.replaceProperty(Platform, 'OS', 'android');
      try {
        read([ack('a1')]);
        tree = await render();
        jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'OFFLINE' });
        await press(touchable(tree, BUTTON));
        await press(touchable(tree, BUTTON));
        expect(hasText(tree, 'Bekräftat tis 13 okt 08:00')).toBe(true);
        expect(AccessibilityInfo.announceForAccessibility).not.toHaveBeenCalled();
      } finally {
        spy.restore();
      }
    });

    it('reads a failure as a live region too, so a screen reader hears that the tap did not go through', async () => {
      read([ack('a1')]);
      tree = await render();
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'OFFLINE' });
      await press(touchable(tree, BUTTON));
      const note = tree.root.find((n) => isHostOf(n, 'Text') && textOf(n) === sv('acks.offline'));
      expect(liveRegionAround(note)).not.toBeNull();
    });
  });

  describe('a question about a consent', () => {
    const YES = 'Jag samtycker';
    const NO = 'Jag samtycker inte';
    const CHANGE = 'Ändra svaret';
    const question = (over: Partial<AckMine> = {}): AckMine =>
      ack('q1', { title: 'Foton på webbplatsen', rule: 'ALL', consent: true, ...over });
    const said = (answer: 'YES' | 'NO', over: Partial<AckMine> = {}): AckMine =>
      question({ answer, answeredAt: '2026-10-13T08:00:00.000Z', ackedAt: answer === 'YES' ? '2026-10-13T08:00:00.000Z' : null, ...over });
    /** The buttons of the last question asked, by their words. */
    const asked = (): { text: string; style?: string; onPress?: () => void }[] =>
      jest.mocked(Alert.alert).mock.calls.at(-1)![2] as { text: string; style?: string; onPress?: () => void }[];

    it('asks for a yes or a no and no confirmation, and says that all guardians are asked to answer', async () => {
      read([question()]);
      tree = await render();
      expect(touchables(tree, YES)).toHaveLength(1);
      expect(touchables(tree, NO)).toHaveLength(1);
      expect(hasText(tree, BUTTON)).toBe(false);
      expect(hasText(tree, 'Skolan ber alla vårdnadshavare svara')).toBe(true);
      expect(hasText(tree, '1 meddelande väntar på dig')).toBe(true);
      expect(touchable(tree, YES).props.accessibilityLabel).toBe('Jag samtycker: Foton på webbplatsen');
      expect(touchable(tree, NO).props.accessibilityLabel).toBe('Jag samtycker inte: Foton på webbplatsen');
    });

    const alva = { id: 'c-1', name: 'Alva Elev', ofAge: true, staffNo: false };
    const bo = { id: 'c-2', name: 'Bo Elev', ofAge: false, staffNo: false };

    it('takes no answer when every child in it is of age, says so, and waits for nothing', async () => {
      read([question({ children: [alva] })]);
      tree = await render();
      expect(hasText(tree, 'Eleven är myndig och svarar själv. Kontakta skolan om du har frågor.')).toBe(true);
      expect(hasText(tree, YES)).toBe(false);
      expect(hasText(tree, NO)).toBe(false);
      expect(hasText(tree, 'Skolan ber alla vårdnadshavare svara')).toBe(false);
      expect(hasText(tree, 'Inget meddelande väntar på dig')).toBe(true);
    });

    it('keeps an answer given before the child came of age, with no way to change it', async () => {
      read([said('YES', { children: [alva] })]);
      tree = await render();
      expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
      expect(hasText(tree, 'Eleven är myndig och svarar själv. Kontakta skolan om du har frågor.')).toBe(true);
      expect(touchables(tree, CHANGE)).toHaveLength(0);
    });

    it('says of an ended question about a child of age only who answers', async () => {
      read([question({ children: [alva], closed: true })]);
      tree = await render();
      expect(hasText(tree, 'Eleven är myndig och svarar själv. Kontakta skolan om du har frågor.')).toBe(true);
      expect(hasText(tree, 'Du har inte svarat.')).toBe(false);
    });

    it('says which child the answer is about when another of them is of age', async () => {
      read([question({ children: [alva, bo] })]);
      tree = await render();
      expect(hasText(tree, 'Ditt svar gäller Bo Elev. Alva Elev är myndig och svarar själv.')).toBe(true);
      expect(touchables(tree, YES)).toHaveLength(1);
      expect(hasText(tree, '1 meddelande väntar på dig')).toBe(true);
    });

    it('sends a yes as an answer that changes nothing, and shows it with the way to change it', async () => {
      read([question()]);
      tree = await render();
      await press(touchable(tree, YES));
      expect(answerAck).toHaveBeenCalledWith('q1', true, false);
      expect(confirmAck).not.toHaveBeenCalled();
      expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
      expect(touchables(tree, CHANGE)).toHaveLength(1);
      expect(hasText(tree, NO)).toBe(false);
      expect(hasText(tree, 'Inget meddelande väntar på dig')).toBe(true);
      // The one read after a yes: what the school has written about the child.
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
      expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith('Ditt svar är sparat: Foton på webbplatsen');
    });

    it('sends a no, shows it, and waits for nothing more', async () => {
      read([question()]);
      tree = await render();
      await press(touchable(tree, NO));
      expect(answerAck).toHaveBeenCalledWith('q1', false, false);
      expect(hasText(tree, 'Du samtycker inte, svarat tis 13 okt 08:00')).toBe(true);
      expect(touchables(tree, CHANGE)).toHaveLength(1);
      expect(hasText(tree, 'Inget meddelande väntar på dig')).toBe(true);
    });

    it('closes both buttons while the answer is in the air, and spins on the one pressed', async () => {
      read([question()]);
      tree = await render();
      const pending = deferred<ConfirmOutcome>();
      jest.mocked(answerAck).mockReturnValueOnce(pending.promise);
      const [yes, no] = buttons(tree);
      await press(no!);
      expect(yes!.props.disabled).toBe(true);
      expect(yes!.props.accessibilityState).toEqual({ disabled: true, busy: false });
      expect(no!.props.accessibilityState).toEqual({ disabled: true, busy: true });
      await press(yes!);
      expect(answerAck).toHaveBeenCalledTimes(1);
      await act(async () => pending.resolve({ kind: 'DECLINED', declinedAt: '2026-10-13T08:00:00.000Z' }));
      await settle();
      expect(hasText(tree, 'Du samtycker inte, svarat tis 13 okt 08:00')).toBe(true);
    });

    it('asks before a yes becomes a no, and sends it only on the answer', async () => {
      read([said('YES')]);
      tree = await render();
      await press(touchable(tree, CHANGE));
      expect(Alert.alert).toHaveBeenLastCalledWith('Ändra svaret till nej?', 'Då har du inte längre gett ditt samtycke. Skolan får veta det.', expect.any(Array));
      expect(asked().map((button) => [button.text, button.style])).toEqual([
        ['Avbryt', 'cancel'],
        [NO, 'destructive'],
      ]);
      expect(answerAck).not.toHaveBeenCalled();
      await act(async () => asked()[1]!.onPress!());
      await settle();
      expect(answerAck).toHaveBeenCalledWith('q1', false, false);
      expect(hasText(tree, 'Du samtycker inte, svarat tis 13 okt 08:00')).toBe(true);
    });

    it('asks before a no becomes a yes, and says that the yes takes it back', async () => {
      read([said('NO')]);
      tree = await render();
      await press(touchable(tree, CHANGE));
      expect(Alert.alert).toHaveBeenLastCalledWith('Ändra svaret till ja?', 'Då ger du ditt samtycke.', expect.any(Array));
      expect(asked().map((button) => [button.text, button.style])).toEqual([
        ['Avbryt', 'cancel'],
        [YES, 'default'],
      ]);
      await act(async () => asked()[1]!.onPress!());
      await settle();
      expect(answerAck).toHaveBeenCalledWith('q1', true, true);
      expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
    });

    it.each([
      ['a yes', said('YES', { closed: true }), 'Du samtycker, svarat tis 13 okt 08:00', 'Frågan är avslutad. Kontakta skolan om du vill ta tillbaka ditt samtycke.'],
      ['a no', said('NO', { closed: true }), 'Du samtycker inte, svarat tis 13 okt 08:00', 'Frågan är avslutad. Kontakta skolan om du vill ändra något.'],
      ['nothing', question({ closed: true }), 'Du har inte svarat.', 'Frågan är avslutad. Kontakta skolan om du vill ändra något.'],
    ])('shows an ended question that was answered with %s, and takes no other', async (_name, row, what, how) => {
      read([row]);
      tree = await render();
      expect(hasText(tree, what)).toBe(true);
      expect(hasText(tree, how)).toBe(true);
      expect(buttons(tree)).toHaveLength(0);
      expect(hasText(tree, 'Inget meddelande väntar på dig')).toBe(true);
    });

    const noted = (staffNo: boolean) => ({ id: 'c-1', name: 'Alva Elev', ofAge: false, staffNo });
    const STAFF_NO = 'Skolan har skrivit in ett nej för Alva Elev.';

    it.each([
      ['a yes', said('YES', { children: [noted(true)] }), true],
      ['a no', said('NO', { children: [noted(true)] }), false],
      ['nothing', question({ children: [noted(true)] }), false],
      ['a yes with no such no', said('YES', { children: [noted(false)] }), false],
    ])('says that the school has written a no about the child beside %s only when the answer is a yes and there is one', async (_name, row, shown) => {
      read([row]);
      tree = await render();
      expect(hasText(tree, STAFF_NO)).toBe(shown);
    });

    it('says the no as soon as the yes is in: the message is read again, since the answer to the press says nothing of it', async () => {
      read([question({ children: [noted(false)] })]);
      tree = await render();
      // The read after the press answers with the card as it was before it, but for the child: the answer given stands.
      read([question({ children: [noted(true)] })]);
      await press(touchable(tree, YES));
      await settle();
      expect(hasText(tree, STAFF_NO)).toBe(true);
      expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
    });

    it('sends the reader of an ended question with a no from the school to the school for any change', async () => {
      read([said('YES', { closed: true, children: [noted(true)] })]);
      tree = await render();
      expect(hasText(tree, STAFF_NO)).toBe(true);
      expect(hasText(tree, 'Frågan är avslutad. Kontakta skolan om du vill ändra något.')).toBe(true);
      expect(hasText(tree, 'Frågan är avslutad. Kontakta skolan om du vill ta tillbaka ditt samtycke.')).toBe(false);
    });

    it('lets a read that began after the answer have the last word', async () => {
      read([question()]);
      tree = await render();
      await press(touchable(tree, YES));
      // Another device has said no since.
      read([said('NO', { answeredAt: '2026-10-13T09:00:00.000Z' })]);
      await act(async () => {
        tree!.root.findByType(RefreshControl).props.onRefresh();
      });
      await settle();
      expect(hasText(tree, 'Du samtycker inte, svarat tis 13 okt 09:00')).toBe(true);
    });

    it('is not undone by a read that was already on its way', async () => {
      read([question()]);
      tree = await render();
      const slow = deferred<AckPage<AckMine>>();
      jest.mocked(fetchMyAcks).mockReturnValueOnce(slow.promise);
      await act(async () => {
        tree!.root.findByType(RefreshControl).props.onRefresh();
      });
      await press(touchable(tree, NO));
      await act(async () => slow.resolve(page([question()])));
      await settle();
      expect(hasText(tree, 'Du samtycker inte, svarat tis 13 okt 08:00')).toBe(true);
    });

    it('says that the question has moved on, reads the list again and shows it as it is', async () => {
      read([question()]);
      tree = await render();
      jest.mocked(answerAck).mockResolvedValueOnce({ kind: 'MOVED' });
      read([question({ closed: true })]);
      await press(touchable(tree, YES));
      expect(fetchMyAcks).toHaveBeenCalledTimes(2);
      expect(hasText(tree, 'Frågan har avslutats eller fått ett annat svar. Det du tryckte på sparades inte.')).toBe(true);
      expect(hasText(tree, 'Du har inte svarat.')).toBe(true);
      expect(jest.mocked(AccessibilityInfo.announceForAccessibility).mock.calls).toEqual([
        ['Frågan har avslutats eller fått ett annat svar. Det du tryckte på sparades inte.'],
      ]);
    });

    it('gives the two buttons when a confirmation is refused because the message asks for a consent', async () => {
      read([ack('q1')]);
      tree = await render();
      jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'ASKS_CONSENT' });
      read([question()]);
      await press(touchable(tree, BUTTON));
      expect(hasText(tree, BUTTON)).toBe(false);
      expect(touchables(tree, YES)).toHaveLength(1);
      expect(hasText(tree, 'Det här är en fråga om samtycke. Svara Jag samtycker eller Jag samtycker inte.')).toBe(true);
    });

    it('says an answer that did not go through in its own words, on the card, and keeps the buttons', async () => {
      read([question()]);
      tree = await render();
      jest.mocked(answerAck).mockResolvedValueOnce({ kind: 'OFFLINE' });
      await press(touchable(tree, YES));
      expect(hasText(tree, 'Svaret skickades inte. Kontrollera nätet och försök igen.')).toBe(true);
      expect(touchable(tree, YES).props.disabled).toBe(false);
      expect(touchable(tree, NO).props.disabled).toBe(false);
    });

    describe('a press that got no answer', () => {
      const LOST = 'Vi vet inte om svaret kom fram. Kortet visar det som är sparat nu. Försök igen om det inte stämmer.';
      const UNREAD = 'Vi vet inte om svaret kom fram. Öppna sidan igen när nätet fungerar.';
      const noAnswer = () => jest.mocked(answerAck).mockResolvedValueOnce({ kind: 'UNANSWERED' });

      it('counts as saved what the message read again shows, and says so', async () => {
        read([question()]);
        tree = await render();
        noAnswer();
        read([said('YES')]);
        await press(touchable(tree, YES));
        expect(fetchMyAcks).toHaveBeenCalledTimes(2);
        expect(fetchMyAcks).toHaveBeenLastCalledWith({});
        expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
        expect(hasText(tree, LOST)).toBe(false);
        expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith('Ditt svar är sparat: Foton på webbplatsen');
      });

      it('says that it is not known, with the card as it is saved, when the message does not show it', async () => {
        read([question()]);
        tree = await render();
        noAnswer();
        await press(touchable(tree, NO));
        expect(hasText(tree, LOST)).toBe(true);
        expect(touchable(tree, YES).props.disabled).toBe(false);
        expect(touchable(tree, NO).props.disabled).toBe(false);
        expect(jest.mocked(AccessibilityInfo.announceForAccessibility).mock.calls).toEqual([[LOST]]);
      });

      it('shows an answer saved elsewhere in the meantime, and still says that this one is not known', async () => {
        read([question()]);
        tree = await render();
        noAnswer();
        read([said('YES')]);
        await press(touchable(tree, NO));
        expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
        expect(hasText(tree, LOST)).toBe(true);
      });

      it('says to open the page again when the message cannot be read either', async () => {
        read([question()]);
        tree = await render();
        noAnswer();
        jest.mocked(fetchMyAcks).mockRejectedValueOnce(new TypeError('Network request failed'));
        await press(touchable(tree, YES));
        expect(hasText(tree, UNREAD)).toBe(true);
        expect(touchable(tree, YES).props.disabled).toBe(false);
      });

      it('does not hold the buttons for a read that hangs', async () => {
        read([question()]);
        tree = await render();
        noAnswer();
        jest.mocked(fetchMyAcks).mockReturnValueOnce(new Promise(() => undefined));
        jest.useFakeTimers();
        try {
          await act(async () => {
            touchable(tree!, YES).props.onPress();
          });
          await act(async () => {
            await jest.advanceTimersByTimeAsync(15_000);
          });
          expect(hasText(tree, UNREAD)).toBe(true);
          expect(buttons(tree)[0]!.props.disabled).toBe(false);
        } finally {
          jest.useRealTimers();
        }
      });

      it('reads the page that held the card at the press, though the list has started over meanwhile', async () => {
        jest.mocked(fetchMyAcks).mockImplementation(async (query) =>
          query?.after ? page([said('YES')]) : page([ack('n1', { createdAt: '2026-10-14T07:00:00.000Z' })], 'n1'),
        );
        tree = await render();
        jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([question()]));
        await press(touchable(tree, 'Visa äldre'));
        const slow = deferred<{ kind: 'UNANSWERED' }>();
        jest.mocked(answerAck).mockReturnValueOnce(slow.promise);
        await act(async () => touchable(tree!, YES).props.onPress());
        await act(async () => tree!.root.findByType(RefreshControl).props.onRefresh());
        await settle();
        await act(async () => slow.resolve({ kind: 'UNANSWERED' }));
        await settle();
        await press(touchable(tree, 'Visa äldre'));
        expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
        expect(hasText(tree, UNREAD)).toBe(false);
      });

      it('keeps nothing of a read of a card the list no longer holds: its page is read afresh', async () => {
        let older = question();
        jest.mocked(fetchMyAcks).mockImplementation(async (query) =>
          query?.after ? page([older]) : page([ack('n1', { createdAt: '2026-10-14T07:00:00.000Z' })], 'n1'),
        );
        tree = await render();
        await press(touchable(tree, 'Visa äldre'));
        const slow = deferred<{ kind: 'UNANSWERED' }>();
        jest.mocked(answerAck).mockReturnValueOnce(slow.promise);
        await act(async () => touchable(tree!, YES).props.onPress());
        await act(async () => tree!.root.findByType(RefreshControl).props.onRefresh());
        await settle();
        await act(async () => slow.resolve({ kind: 'UNANSWERED' }));
        await settle();
        older = said('YES');
        await press(touchable(tree, 'Visa äldre'));
        expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
      });

      it('does not write its read over a list read after it', async () => {
        read([question()]);
        tree = await render();
        noAnswer();
        const slow = deferred<AckPage<AckMine>>();
        jest.mocked(fetchMyAcks).mockReturnValueOnce(slow.promise);
        await press(touchable(tree, YES));
        read([said('YES')]);
        await act(async () => tree!.root.findByType(RefreshControl).props.onRefresh());
        await settle();
        await act(async () => slow.resolve(page([question()])));
        await settle();
        expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
      });

      it('closes the card when the message read again has been ended', async () => {
        read([question()]);
        tree = await render();
        noAnswer();
        read([question({ closed: true })]);
        await press(touchable(tree, YES));
        expect(hasText(tree, 'Du har inte svarat.')).toBe(true);
        expect(hasText(tree, YES)).toBe(false);
      });

      it('keeps what it read back against a read that was already on its way', async () => {
        read([question()]);
        tree = await render();
        const older = deferred<AckPage<AckMine>>();
        jest.mocked(fetchMyAcks).mockReturnValueOnce(older.promise);
        await act(async () => tree!.root.findByType(RefreshControl).props.onRefresh());
        noAnswer();
        jest.mocked(fetchMyAcks).mockResolvedValueOnce(page([said('NO')]));
        await press(touchable(tree, YES));
        await act(async () => older.resolve(page([question()])));
        await settle();
        expect(hasText(tree, 'Du samtycker inte, svarat tis 13 okt 08:00')).toBe(true);
      });

      it('reads the page that holds an older message, by the message above it', async () => {
        read([ack('n1', { createdAt: '2026-10-14T07:00:00.000Z' }), question()]);
        tree = await render();
        noAnswer();
        read([said('YES')]);
        await press(touchable(tree, YES));
        expect(fetchMyAcks).toHaveBeenLastCalledWith({ after: 'n1' });
        expect(hasText(tree, 'Du samtycker, svarat tis 13 okt 08:00')).toBe(true);
        expect(touchables(tree, BUTTON)).toHaveLength(1);
      });

      it('goes the same way for an ordinary confirmation', async () => {
        read([ack('a1')]);
        tree = await render();
        jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'UNANSWERED' });
        read([ack('a1', { ackedAt: '2026-10-13T08:00:00.000Z', answer: 'YES', answeredAt: '2026-10-13T08:00:00.000Z' })]);
        await press(touchable(tree, BUTTON));
        expect(hasText(tree, 'Bekräftat tis 13 okt 08:00')).toBe(true);
        expect(hasText(tree, sv('acks.lost'))).toBe(false);
      });

      it('says of an ordinary confirmation too that it is not known, and keeps the button', async () => {
        read([ack('a1')]);
        tree = await render();
        jest.mocked(confirmAck).mockResolvedValueOnce({ kind: 'UNANSWERED' });
        await press(touchable(tree, BUTTON));
        expect(hasText(tree, 'Vi vet inte om bekräftelsen kom fram. Kortet visar det som är sparat nu. Försök igen om det inte stämmer.')).toBe(true);
        expect(touchable(tree, BUTTON).props.disabled).toBe(false);
      });
    });
  });
});
