/** Öppna lektioner, rendered whole with the list read and the opening of a lesson replaced. Under TZ=UTC. */
import React from 'react';
import { AccessibilityInfo, ActivityIndicator, RefreshControl } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import type { OpenLesson } from '../../services/openLessons';

const mockPush = jest.fn();
const mockNavigate = jest.fn();
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: mockNavigate, replace: jest.fn(), back: jest.fn() }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(effect, [effect]);
  },
}));
jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
const mockSetActive = jest.fn();
jest.mock('../../context/SyncContext', () => {
  const value = { setActiveLesson: (...args: unknown[]) => mockSetActive(...args) };
  return { useSync: () => value };
});
jest.mock('../../context/AuthContext', () => {
  const value = { authState: { isAuthenticated: true, teacherId: 't1' } };
  return { useAuth: () => value };
});
jest.mock('../../services/queuedRegisters', () => ({ queuedLessonIds: jest.fn() }));
jest.mock('../../services/roster', () => ({ openLessonForAttendance: jest.fn() }));
jest.mock('../../services/openLessons', () => ({ ...jest.requireActual('../../services/openLessons'), fetchOpenLessons: jest.fn() }));

import { fetchOpenLessons } from '../../services/openLessons';
import { queuedLessonIds } from '../../services/queuedRegisters';
import { openLessonForAttendance } from '../../services/roster';
import { OpenLessonsScreen } from './OpenLessonsScreen';

const t = translatorFor('sv');
const fetchList = jest.mocked(fetchOpenLessons);
const openLesson = jest.mocked(openLessonForAttendance);
const queued = jest.mocked(queuedLessonIds);

const LESSON: OpenLesson = {
  lessonId: 'l-1',
  date: '2026-10-12',
  startsAt: '2026-10-12T08:10:00.000Z',
  endsAt: '2026-10-12T09:00:00.000Z',
  subjectName: 'Svenska',
  groupName: '7A',
  overdue: true,
};

type Tree = TestRenderer.ReactTestRenderer;
let tree: Tree | null = null;

const settle = (): Promise<void> => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));

async function render(): Promise<Tree> {
  await act(async () => {
    tree = TestRenderer.create(<OpenLessonsScreen />);
  });
  await settle();
  return tree!;
}

const hasText = (rendered: Tree, text: string): boolean =>
  rendered.root.findAll((n) => (n.type as unknown) === 'Text' && [n.props.children].flat(Infinity).join('') === text).length > 0;

const row = (rendered: Tree) => rendered.root.findAll((n) => typeof n.props.onPress === 'function' && String(n.props.accessibilityLabel ?? '').includes('Svenska'))[0]!;

beforeEach(() => {
  mockPush.mockReset();
  mockSetActive.mockReset();
  openLesson.mockReset();
  fetchList.mockReset().mockResolvedValue({ openAfterDays: 2, open: [LESSON] });
  queued.mockReset().mockResolvedValue(new Set<string>());
});

afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
});

it('lists the lessons, each read aloud whole, and says before they start that a late mark tells the home', async () => {
  const rendered = await render();

  expect(row(rendered).props.accessibilityLabel).toBe('Öppna Svenska för närvaro, måndag 12 oktober, 08:10–09:00, 7A, Öppen för länge');
  expect(hasText(rendered, t('openLessons.alerts'))).toBe(true);
  expect(hasText(rendered, t('openLessons.intro', { count: 2 }))).toBe(true);
  expect(hasText(rendered, t('openLessons.overdue'))).toBe(true);
});

it('opens the register of the lesson tapped, without a room', async () => {
  const lesson = { id: 'l-1', startTime: LESSON.startsAt, endTime: LESSON.endsAt, subjectName: 'Svenska', roomName: '—', studentIds: ['s1'] };
  openLesson.mockResolvedValue({ kind: 'OPEN', lesson, fromCache: false });
  const rendered = await render();

  await act(async () => row(rendered).props.onPress());

  expect(openLesson.mock.calls[0]![0]).toEqual({ id: 'l-1', startTime: LESSON.startsAt, endTime: LESSON.endsAt, subjectName: 'Svenska', roomName: t('common.noValue') });
  expect(mockSetActive).toHaveBeenCalledWith(lesson, { fromCache: false, fromList: true });
  expect(mockPush).toHaveBeenCalledWith('/(app)/attendance');
});

it('opens a lesson once for two taps before the screen is drawn again', async () => {
  openLesson.mockReturnValue(new Promise(() => undefined));
  const rendered = await render();
  const card = row(rendered);

  await act(async () => {
    card.props.onPress();
    card.props.onPress();
  });

  expect(openLesson).toHaveBeenCalledTimes(1);
});

it('says why a lesson did not open, and stays', async () => {
  openLesson.mockImplementation(async (_lesson, reload) => {
    await reload();
    return { kind: 'NOT_OPENED', message: 'schedule.refused.NOT_ASSIGNED' };
  });
  const rendered = await render();

  await act(async () => row(rendered).props.onPress());
  await settle();

  expect(hasText(rendered, t('schedule.refused.NOT_ASSIGNED'))).toBe(true);
  expect(mockPush).not.toHaveBeenCalled();
});

it('says so where the list cannot be read, and reads it again on the button', async () => {
  fetchList.mockRejectedValueOnce(new Error('offline'));
  const rendered = await render();

  expect(hasText(rendered, t('openLessons.loadFailed'))).toBe(true);
  expect(hasText(rendered, t('openLessons.emptyTitle'))).toBe(false);

  const retry = rendered.root.findAll(
    (n) => typeof n.props.onPress === 'function' && n.findAll((c) => (c.type as unknown) === 'Text' && c.props.children === t('openLessons.retry')).length > 0,
  )[0]!;
  await act(async () => retry.props.onPress());
  await settle();

  expect(hasText(rendered, t('openLessons.loadFailed'))).toBe(false);
  expect(row(rendered)).toBeDefined();
});

/** A read that fails when the test says so. */
function held(): { readonly promise: Promise<never>; readonly fail: () => void } {
  let fail!: () => void;
  const promise = new Promise<never>((_resolve, reject) => {
    fail = () => reject(new Error('offline'));
  });
  return { promise, fail };
}

const pressRetry = async (rendered: Tree): Promise<void> => {
  const retry = rendered.root.findAll(
    (n) => typeof n.props.onPress === 'function' && n.findAll((c) => (c.type as unknown) === 'Text' && c.props.children === t('openLessons.retry')).length > 0,
  )[0]!;
  await act(async () => retry.props.onPress());
  await settle();
};

it('shows that the button was pressed where there is no list, and says the same failure anew', async () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  try {
    fetchList.mockRejectedValueOnce(new Error('offline'));
    const rendered = await render();
    const again = held();
    fetchList.mockReturnValueOnce(again.promise);
    await pressRetry(rendered);

    expect(rendered.root.findAllByType(ActivityIndicator).length).toBeGreaterThan(0);
    expect(hasText(rendered, t('openLessons.loadFailed'))).toBe(false);
    await act(async () => again.fail());
    await settle();

    expect(rendered.root.findAllByType(ActivityIndicator)).toHaveLength(0);
    expect(hasText(rendered, t('openLessons.loadFailed'))).toBe(true);
    expect(announce.mock.calls).toEqual([[t('openLessons.loadFailed')], [t('openLessons.loadFailed')]]);
  } finally {
    announce.mockRestore();
  }
});

it('shows the read on the list already there as a pull does, when the button was pressed', async () => {
  const rendered = await render();
  fetchList.mockRejectedValueOnce(new Error('offline'));
  await act(async () => rendered.root.findByType(RefreshControl).props.onRefresh());
  await settle();
  const again = held();
  fetchList.mockReturnValueOnce(again.promise);
  await pressRetry(rendered);

  expect(rendered.root.findByType(RefreshControl).props.refreshing).toBe(true);
  expect(pressable(rendered).length).toBeGreaterThan(0);
  expect(hasText(rendered, t('openLessons.loadFailed'))).toBe(false);
  await act(async () => again.fail());
  await settle();

  expect(rendered.root.findByType(RefreshControl).props.refreshing).toBe(false);
  expect(hasText(rendered, t('openLessons.loadFailed'))).toBe(true);
});

it('does not say that no lesson is open under a read that failed', async () => {
  fetchList.mockResolvedValueOnce({ openAfterDays: 2, open: [] });
  const rendered = await render();
  expect(hasText(rendered, t('openLessons.emptyTitle'))).toBe(true);
  fetchList.mockRejectedValueOnce(new Error('offline'));
  await act(async () => rendered.root.findByType(RefreshControl).props.onRefresh());
  await settle();

  expect(hasText(rendered, t('openLessons.loadFailed'))).toBe(true);
  expect(hasText(rendered, t('openLessons.emptyTitle'))).toBe(false);
});

it.each([
  ['no open lesson', { openAfterDays: 2, open: [] }, 'openLessons.emptyTitle'],
  ['a gateway without the list', null, 'openLessons.unavailable'],
] as const)('says which where there is %s', async (_what, answer, words) => {
  fetchList.mockResolvedValue(answer);
  const rendered = await render();

  expect(hasText(rendered, t(words))).toBe(true);
});

it('reads the list again on a pull', async () => {
  const rendered = await render();
  fetchList.mockResolvedValue({ openAfterDays: 2, open: [] });

  await act(async () => rendered.root.findByType(RefreshControl).props.onRefresh());
  await settle();

  expect(hasText(rendered, t('openLessons.emptyTitle'))).toBe(true);
});

const pressable = (rendered: Tree) =>
  rendered.root.findAll((n) => typeof n.props.onPress === 'function' && String(n.props.accessibilityLabel ?? '').includes('Svenska'));

it('says of a register waiting on this phone that it is saved, and does not open it', async () => {
  queued.mockResolvedValue(new Set(['l-1']));
  const rendered = await render();

  expect(queued).toHaveBeenCalledWith('t1');
  expect(hasText(rendered, t('openLessons.queued'))).toBe(true);
  expect(pressable(rendered)).toHaveLength(0);
  const spoken = 'Svenska, måndag 12 oktober, 08:10–09:00, 7A, Öppen för länge, Sparad i telefonen, skickas när det finns nät';
  expect(rendered.root.findAll((n) => n.props.accessibilityLabel === spoken).length).toBeGreaterThan(0);
});

it('says it also where the list cannot be read again, on the list already shown', async () => {
  const rendered = await render();
  expect(pressable(rendered).length).toBeGreaterThan(0);
  queued.mockResolvedValue(new Set(['l-1']));
  fetchList.mockRejectedValueOnce(new Error('offline'));

  await act(async () => rendered.root.findByType(RefreshControl).props.onRefresh());
  await settle();

  expect(hasText(rendered, t('openLessons.loadFailed'))).toBe(true);
  expect(hasText(rendered, t('openLessons.queued'))).toBe(true);
  expect(pressable(rendered)).toHaveLength(0);
});
