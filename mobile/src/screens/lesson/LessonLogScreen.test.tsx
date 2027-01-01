import React from 'react';
import { AccessibilityInfo, Alert, Platform, TextInput } from 'react-native';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

/**
 * Ämne och läxa, drawn: what the fields hold, what a save sends and says, and
 * what is kept when it cannot be sent. The requests themselves are the
 * service's (services/lessonLog.test.ts).
 */

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));

const mockNavigate = jest.fn();
/** The screen left and seen again: a tab stays mounted, and reads the lesson once more. */
let mockSeenAgain: () => void = () => undefined;
let mockLeft: void | (() => void);
let mockParams: { id?: string } = { id: 'l-1' };
jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: mockNavigate, push: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(() => {
      mockLeft = effect();
      mockSeenAgain = () => {
        mockLeft = effect();
      };
      return () => mockLeft?.();
    }, [effect]);
  },
}));

jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});

let mockUser: string | null = 'u1';
jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ authState: { isAuthenticated: mockUser !== null, teacherId: mockUser, role: 'TEACHER', teaches: false } }),
}));

let mockConnected = true;
jest.mock('../../context/NetworkContext', () => ({ useNetwork: () => ({ networkState: { isConnected: mockConnected } }) }));

jest.mock('../../services/lessonLog', () => ({
  ...jest.requireActual('../../services/lessonLog'),
  fetchLessonLog: jest.fn(),
  saveLessonLog: jest.fn(),
}));
jest.mock('../../services/supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

import { LessonLogScreen } from './LessonLogScreen';
import { DateButton } from '../../components/DateButton';
import { fetchLessonLog, saveLessonLog, type LogLesson, type LogText } from '../../services/lessonLog';
import { ApiError } from '../../services/api';
import { translatorFor } from '../../i18n';

const sv = translatorFor('sv');

const log: LogText = {
  topic: 'Bråk',
  homework: 'Sidan 12',
  homeworkDueDate: null,
  writtenBy: 'Anna Berg',
  updatedAt: '2026-10-14T07:00:00.000Z',
};

const view = (over: Partial<LogLesson> = {}): LogLesson => ({
  lesson: { id: 'l-1', date: '2026-10-14', start: '08:00', end: '09:00', status: 'SCHEDULED', subject: 'Matematik', groups: ['7A'], room: 'A1' },
  may: { writeLog: true },
  log,
  ...over,
});

let tree: ReactTestRenderer | null = null;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(): Promise<ReactTestRenderer> {
  await act(async () => {
    tree = TestRenderer.create(<LessonLogScreen />);
  });
  await settle();
  return tree!;
}

async function redraw(): Promise<void> {
  await act(async () => tree!.update(<LessonLogScreen />));
  await settle();
}

const isHost = (node: ReactTestInstance, name: string): boolean => (node.type as unknown) === name;
const textOf = (node: ReactTestInstance): string => [node.props.children].flat(Infinity).join('');
const texts = (): string[] => tree!.root.findAll((n) => isHost(n, 'Text')).map(textOf);

const fields = () => tree!.root.findAllByType(TextInput);
const field = (label: string) => fields().find((n) => n.props.accessibilityLabel === label)!;

/** The pressable whose words are these. */
function button(words: string): ReactTestInstance {
  return tree!.root
    .findAll((n) => typeof n.props.onPress === 'function' && !isHost(n, 'View'))
    .find((n) => n.findAll((m) => isHost(m, 'Text') && textOf(m) === words).length > 0)!;
}

const press = async (words: string): Promise<void> => {
  await act(async () => button(words).props.onPress());
  await settle();
};

const type = async (label: string, value: string): Promise<void> => {
  await act(async () => field(label).props.onChangeText(value));
};

beforeEach(() => {
  mockParams = { id: 'l-1' };
  mockConnected = true;
  mockUser = 'u1';
  jest.mocked(fetchLessonLog).mockResolvedValue(view());
  jest.mocked(saveLessonLog).mockResolvedValue({ kind: 'SAVED', log });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
  jest.restoreAllMocks();
});

describe('LessonLogScreen', () => {
  it('shows the lesson and what is written, with nothing to save until something is changed', async () => {
    await render();
    expect(texts()).toEqual(expect.arrayContaining([expect.stringContaining('Matematik · ')]));
    expect(field(sv('lessonLog.topic')).props.value).toBe('Bråk');
    expect(field(sv('lessonLog.homework')).props.value).toBe('Sidan 12');
    expect(button(sv('lessonLog.save')).props.disabled).toBe(true);
  });

  it('saves what is typed over the version it read, and says so', async () => {
    const saved = { ...log, topic: 'Procent' };
    jest.mocked(saveLessonLog).mockResolvedValue({ kind: 'SAVED', log: saved });
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    await press(sv('lessonLog.save'));
    expect(saveLessonLog).toHaveBeenCalledWith('l-1', log, { topic: 'Procent', homework: 'Sidan 12', due: null });
    expect(texts()).toContain(sv('lessonLog.saved'));
    expect(button(sv('lessonLog.save')).props.disabled).toBe(true);
  });

  it('offers to remove where both texts are emptied', async () => {
    await render();
    await type(sv('lessonLog.topic'), '');
    await type(sv('lessonLog.homework'), '');
    expect(button(sv('lessonLog.remove'))).toBeDefined();
  });

  it('sends nothing without a network, and keeps the text', async () => {
    mockConnected = false;
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    await press(sv('lessonLog.save'));
    expect(saveLessonLog).not.toHaveBeenCalled();
    expect(texts()).toContain(sv('lessonLog.offline'));
    expect(field(sv('lessonLog.topic')).props.value).toBe('Procent');
  });

  it.each([
    [{ kind: 'NOT_SAVED' } as const, 'lessonLog.notSaved' as const],
    [{ kind: 'UNKNOWN' } as const, 'lessonLog.unknown' as const],
    [{ kind: 'REFUSED', message: 'lessonLog.notYours' } as const, 'lessonLog.notYours' as const],
  ])('says %j and keeps the text', async (outcome, message) => {
    jest.mocked(saveLessonLog).mockResolvedValue(outcome);
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    await press(sv('lessonLog.save'));
    expect(texts()).toContain(sv(message));
    expect(field(sv('lessonLog.topic')).props.value).toBe('Procent');
  });

  it('keeps the text beside somebody else’s until it is asked to read again', async () => {
    jest.mocked(saveLessonLog).mockResolvedValue({ kind: 'STALE' });
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    await press(sv('lessonLog.save'));
    expect(texts()).toContain(sv('lessonLog.stale'));
    expect(field(sv('lessonLog.topic')).props.value).toBe('Procent');

    jest.mocked(fetchLessonLog).mockResolvedValue(view({ log: { ...log, topic: 'Geometri' } }));
    await press(sv('lessonLog.reread'));
    expect(field(sv('lessonLog.topic')).props.value).toBe('Geometri');
    expect(texts()).not.toContain(sv('lessonLog.stale'));
  });

  it('keeps what a save ended with while the teacher was elsewhere, until the screen is left again', async () => {
    let finish!: () => void;
    jest.mocked(saveLessonLog).mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({ kind: 'STALE' });
      }),
    );
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    await press(sv('lessonLog.save'));
    await act(async () => mockLeft?.());
    await act(async () => finish());
    await act(async () => mockSeenAgain());
    await settle();
    expect(texts()).toContain(sv('lessonLog.stale'));
    expect(button(sv('lessonLog.reread'))).toBeDefined();
    await act(async () => mockLeft?.());
    expect(texts()).not.toContain(sv('lessonLog.stale'));
  });

  it('lets no read that was on its way before a save put the old text back', async () => {
    await render();
    let answer!: (value: LogLesson) => void;
    (fetchLessonLog as jest.Mock).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await act(async () => mockSeenAgain());
    await type(sv('lessonLog.topic'), 'Procent');
    (saveLessonLog as jest.Mock).mockResolvedValue({ kind: 'SAVED', log: { ...log, topic: 'Procent' } });
    await press(sv('lessonLog.save'));

    await act(async () => answer(view()));

    expect(field(sv('lessonLog.topic')).props.value).toBe('Procent');
  });

  it('drops a second tap while the first is on its way, and holds the fields', async () => {
    let finish!: () => void;
    jest.mocked(saveLessonLog).mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({ kind: 'SAVED', log });
      }),
    );
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    const submit = button(sv('lessonLog.save'));
    await act(async () => {
      submit.props.onPress();
      submit.props.onPress();
    });
    expect(saveLessonLog).toHaveBeenCalledTimes(1);
    expect(field(sv('lessonLog.topic')).props.editable).toBe(false);
    await act(async () => finish());
  });

  it('while it saves: names the button, holds the date, and asks nothing about throwing away', async () => {
    const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    jest.mocked(fetchLessonLog).mockResolvedValue(view({ log: { ...log, homeworkDueDate: '2026-10-21' } }));
    jest.mocked(saveLessonLog).mockReturnValue(new Promise(() => undefined));
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    await press(sv('lessonLog.save'));
    const busy = tree!.root.findAll((n) => n.props.accessibilityState?.busy === true)[0]!;
    expect(busy.props.accessibilityLabel).toBe(sv('lessonLog.save'));
    expect(tree!.root.findByType(DateButton).props.disabled).toBe(true);
    await press(`‹ ${sv('tabs.attendance')}`);
    expect(asked).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith('/(app)/attendance');
  });

  it('keeps what is typed after a lesson is opened again while its save is still on its way', async () => {
    let finish!: () => void;
    jest.mocked(saveLessonLog).mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({ kind: 'SAVED', log: { ...log, topic: 'Procent' } });
      }),
    );
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    await press(sv('lessonLog.save'));
    mockParams = { id: 'l-2' };
    await redraw();
    mockParams = { id: 'l-1' };
    await redraw();
    await type(sv('lessonLog.topic'), 'Procent och decimaltal');
    await act(async () => finish());
    await act(async () => mockSeenAgain());
    await settle();
    expect(field(sv('lessonLog.topic')).props.value).toBe('Procent och decimaltal');
  });

  it('saves a kept draft over the version it was typed over, not over a newer one read since', async () => {
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    jest.mocked(fetchLessonLog).mockResolvedValue(view({ log: { ...log, topic: 'Geometri', updatedAt: '2026-10-14T09:00:00.000Z' } }));
    await act(async () => mockSeenAgain());
    await settle();
    await press(sv('lessonLog.save'));
    expect(saveLessonLog).toHaveBeenCalledWith('l-1', log, expect.objectContaining({ topic: 'Procent' }));
  });

  it('forgets the draft once it is saved, and shows what the school has after that', async () => {
    jest.mocked(saveLessonLog).mockResolvedValue({ kind: 'SAVED', log: { ...log, topic: 'Procent' } });
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    await press(sv('lessonLog.save'));
    jest.mocked(fetchLessonLog).mockResolvedValue(view({ log: { ...log, topic: 'Geometri' } }));
    await act(async () => mockSeenAgain());
    await settle();
    expect(field(sv('lessonLog.topic')).props.value).toBe('Geometri');
  });

  it('holds the homework too while it saves, and offers no day before the lesson', async () => {
    jest.mocked(saveLessonLog).mockReturnValue(new Promise(() => undefined));
    await render();
    await press(sv('lessonLog.addDue'));
    expect(tree!.root.findByType(DateButton).props.min).toBe('2026-10-14');
    await press(sv('lessonLog.save'));
    expect(field(sv('lessonLog.homework')).props.editable).toBe(false);
  });

  it('offers a date a week after the lesson, and takes it away again', async () => {
    await render();
    await press(sv('lessonLog.addDue'));
    await press(sv('lessonLog.save'));
    expect(saveLessonLog).toHaveBeenCalledWith('l-1', log, { topic: 'Bråk', homework: 'Sidan 12', due: '2026-10-21' });
  });

  it('says where a date would not be saved without a homework text', async () => {
    jest.mocked(fetchLessonLog).mockResolvedValue(view({ log: null }));
    await render();
    await press(sv('lessonLog.addDue'));
    expect(texts()).toContain(sv('lessonLog.dueNeedsText'));
  });

  it.each([
    ['lessonLog.topic' as const, 'lessonLog.topicTooLong' as const, 200],
    ['lessonLog.homework' as const, 'lessonLog.homeworkTooLong' as const, 1000],
  ])('says why %s cannot be saved when it is too long, aloud and once', async (label, sentence, max) => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const told = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    await render();
    const region = () => tree!.root.findAll((n) => isHost(n, 'View') && n.props.accessibilityLiveRegion === 'polite');
    const said = () => region().some((view) => view.findAll((n) => isHost(n, 'Text') && textOf(n) === sv(sentence, { max })).length > 0);
    expect(said()).toBe(false);
    await type(sv(label), 'å'.repeat(max + 1));
    await type(sv(label), 'å'.repeat(max + 2));
    expect(said()).toBe(true);
    expect(told.mock.calls).toEqual([[sv(sentence, { max })]]);
    expect(button(sv('lessonLog.save')).props.disabled).toBe(true);
    await type(sv(label), 'å');
    expect(said()).toBe(false);
  });

  it('marks a lesson that is not held, and no other', async () => {
    await render();
    expect(texts()).not.toContain(sv('common.cancelled'));
    const cancelled = view();
    jest.mocked(fetchLessonLog).mockResolvedValue({ ...cancelled, lesson: { ...cancelled.lesson, status: 'CANCELLED' } });
    await act(async () => mockSeenAgain());
    await settle();
    expect(texts()).toContain(sv('common.cancelled'));
  });

  it('shows that Försök igen is working, and says the failure again if it fails too', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const told = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    jest.mocked(fetchLessonLog).mockRejectedValue(new TypeError('Network request failed'));
    await render();
    let fail!: (error: Error) => void;
    jest.mocked(fetchLessonLog).mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const again = () => tree!.root.find((n) => n.props.accessibilityLabel === sv('lessonLog.retry') && typeof n.props.onPress === 'function');
    await act(async () => again().props.onPress());
    expect(again().props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(again().props.disabled).toBe(true);
    told.mockClear();

    await act(async () => fail(new TypeError('Network request failed')));
    await settle();

    expect(told).toHaveBeenCalledWith(sv('lessonLog.loadFailed'));
    expect(texts()).toContain(sv('lessonLog.retry'));
    expect(again().props.disabled).toBe(false);
  });

  it('shows somebody who may not write what is written, with no fields', async () => {
    jest.mocked(fetchLessonLog).mockResolvedValue(view({ may: { writeLog: false } }));
    await render();
    expect(fields()).toHaveLength(0);
    expect(texts()).toEqual(expect.arrayContaining([sv('lessonLog.readOnly'), 'Bråk', 'Sidan 12']));
  });

  it('keeps what is typed for a lesson while another is looked at, and shows nothing of it there', async () => {
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    mockParams = { id: 'l-2' };
    jest.mocked(fetchLessonLog).mockResolvedValue(view({ log: null }));
    await redraw();
    expect(field(sv('lessonLog.topic')).props.value).toBe('');
    mockParams = { id: 'l-1' };
    jest.mocked(fetchLessonLog).mockResolvedValue(view());
    await redraw();
    expect(field(sv('lessonLog.topic')).props.value).toBe('Procent');
  });

  it('keeps nothing typed past a sign-out, even where the screen lives through it', async () => {
    await render();
    await type(sv('lessonLog.topic'), 'Procent');
    mockUser = null;
    await redraw();
    mockUser = 'u2';
    await redraw();
    expect(field(sv('lessonLog.topic')).props.value).toBe('Bråk');
    // And the first person, signing in again, finds what the school has.
    mockUser = 'u1';
    await redraw();
    expect(field(sv('lessonLog.topic')).props.value).toBe('Bråk');
  });

  it('asks before leaving unsaved text behind', async () => {
    const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await render();
    await press(`‹ ${sv('tabs.attendance')}`);
    expect(asked).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith('/(app)/attendance');

    mockNavigate.mockClear();
    await type(sv('lessonLog.topic'), 'Procent');
    await press(`‹ ${sv('tabs.attendance')}`);
    expect(mockNavigate).not.toHaveBeenCalled();
    const discard = asked.mock.calls[0]![2]!.find((choice) => choice.text === sv('lessonLog.discard'))!;
    await act(async () => discard.onPress!());
    expect(mockNavigate).toHaveBeenCalledWith('/(app)/attendance');
    expect(field(sv('lessonLog.topic')).props.value).toBe('Bråk');
  });

  it.each([
    [new ApiError(404, 'x', 'LESSON_NOT_FOUND'), true, 'lessonLog.notFound' as const],
    [new TypeError('Network request failed'), true, 'lessonLog.loadFailed' as const],
    [new TypeError('Network request failed'), false, 'lessonLog.loadOffline' as const],
  ])('says why the lesson could not be read (%s)', async (error, connected, message) => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const told = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    mockConnected = connected;
    jest.mocked(fetchLessonLog).mockRejectedValue(error);
    await render();
    expect(texts()).toContain(sv(message));
    expect(told).toHaveBeenCalledWith(sv(message));
    expect(fields()).toHaveLength(0);
  });

  it('asks for no lesson where it was given none', async () => {
    mockParams = {};
    jest.mocked(fetchLessonLog).mockClear();
    await render();
    expect(fetchLessonLog).not.toHaveBeenCalled();
    expect(texts()).toContain(sv('lessonLog.notFound'));
  });
});
