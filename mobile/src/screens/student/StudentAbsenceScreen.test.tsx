/**
 * A pupil of age's own absence report, and the way to it from their schedule.
 *
 * The screen is rendered whole with the services under it replaced, so what is
 * pinned is what the pupil sees and what the gateway is asked and sent: their
 * own id, the school's day and not the phone's (2099-01-01, which is never the
 * phone's), no name on a row, and nothing at all for a pupil who is not of age.
 */
import React from 'react';
import * as fs from 'fs';
import * as path from 'path';
import { AccessibilityInfo, Alert, AppState, Platform, StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import type { AbsenceReportRow } from '../../types';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
const mockPush = jest.fn();
const mockNavigate = jest.fn();
/** The tabs the pupil's layout declares, as it declares them. */
const mockTabs: Array<{ name: string; options?: { href?: null } }> = [];
jest.mock('expo-router', () => ({
  Tabs: Object.assign(({ children }: { children?: React.ReactNode }) => children, {
    Screen: (screen: { name: string; options?: { href?: null } }) => {
      mockTabs.push(screen);
      return null;
    },
  }),
  useRouter: () => ({ push: mockPush, navigate: mockNavigate }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(effect, [effect]);
  },
}));
const mockAuth: { authState: { isAuthenticated: boolean; teacherId: string; role: string; teaches: boolean; ofAge?: boolean }; isLoading: boolean } = {
  authState: { isAuthenticated: true, teacherId: 'p1', role: 'STUDENT', teaches: false },
  isLoading: false,
};
jest.mock('../../context/AuthContext', () => ({ useAuth: () => mockAuth }));
jest.mock('../../context/LocaleContext', () => {
  // One object, built in the factory: a new t per render would reload the screen without end.
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../services/absenceReports', () => ({
  // mayWithdraw and reportErrorKey are the real ones: the screen's calls of them are what is under test.
  ...jest.requireActual('../../services/absenceReports'),
  fetchAbsenceReports: jest.fn(),
  reportAbsence: jest.fn(),
  removeAbsenceReport: jest.fn(),
}));
jest.mock('../../services/familySchedule', () => ({
  ...jest.requireActual('../../services/familySchedule'),
  fetchFamilySchedule: jest.fn(),
}));
jest.mock('../family/FamilyWeek', () => {
  // The week itself is FamilyWeek's own tests': here only what the student screen puts under its title.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return { FamilyWeek: ({ selector }: { selector?: React.ReactNode }) => <View>{selector}</View> };
});

import { DateButton } from '../../components/DateButton';
import { ANSWER_WITHIN_MS } from '../../services/answerLimit';
import { ApiError } from '../../services/api';
import { fetchAbsenceReports, removeAbsenceReport, reportAbsence } from '../../services/absenceReports';
import { fetchFamilySchedule, type FamilySchedule } from '../../services/familySchedule';
import { StudentAbsenceScreen } from './StudentAbsenceScreen';
import StudentLayout from '../../../app/(student)/_layout';
import AbsenceRoute from '../../../app/(student)/absence';
import { StudentScheduleScreen } from './StudentScheduleScreen';

type Tree = TestRenderer.ReactTestRenderer;
type Instance = TestRenderer.ReactTestInstance;

const t = translatorFor('sv');

const week = (today: string): FamilySchedule => ({
  student: { id: 'p1', firstName: 'Ada' },
  week: { from: today, to: today, isoWeek: '2099-W01' },
  today,
  bounds: { earliest: today, latest: null },
  timezone: 'Europe/Stockholm',
  lessons: [],
  lunches: [],
  rasts: [],
});

const report = (id: string, date: string, removable: boolean, studentId = 'p1'): AbsenceReportRow => ({
  id,
  studentId,
  reportedById: removable ? 'p1' : 'g1',
  date: `${date}T00:00:00.000Z`,
  startTime: null,
  endTime: null,
  type: 'SICK',
  note: null,
  removable,
});

const isHostOf = (node: Instance, name: string): boolean => (node.type as unknown) === name;
const textOf = (node: Instance): string => [node.props.children].flat(Infinity).join('');
const texts = (tree: Tree): string[] => tree.root.findAll((n) => isHostOf(n, 'Text')).map(textOf);
const textNode = (tree: Tree, text: string): Instance => tree.root.find((n) => isHostOf(n, 'Text') && textOf(n) === text);

function ancestors(node: Instance): Instance[] {
  const found: Instance[] = [];
  for (let parent = node.parent; parent; parent = parent.parent) found.push(parent);
  return found;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

let tree: Tree;

async function render(Screen: React.ComponentType = StudentAbsenceScreen): Promise<Tree> {
  await act(async () => {
    tree = TestRenderer.create(<Screen />);
  });
  await settle();
  return tree;
}

/** What a finger would hit for each Text that reads `label`: the title and the button are both "Anmäl frånvaro". */
const pressables = (label: string): Instance[] =>
  tree.root
    .findAll((n) => isHostOf(n, 'Text') && textOf(n) === label)
    .map((node) => [node, ...ancestors(node)].find((n) => typeof n.props.onPress === 'function'))
    .filter((n): n is Instance => n !== undefined);

async function press(label: string): Promise<void> {
  const [target, ...others] = pressables(label);
  if (!target || others.length > 0) throw new Error(`not one thing to press holds "${label}"`);
  await act(async () => {
    target.props.onPress();
  });
  await settle();
}

/** Answers the question last asked with its button that reads `label`. */
async function answer(label: string): Promise<void> {
  const buttons = jest.mocked(Alert.alert).mock.lastCall?.[2] ?? [];
  await act(async () => buttons.find((button) => button.text === label)!.onPress?.());
  await settle();
}

const day = (label: string): Instance => tree.root.findAllByType(DateButton).find((n) => n.props.label === label)!;

async function pick(label: string, value: string): Promise<void> {
  await act(async () => {
    day(label).props.onChange(value);
  });
}

let appState: ((state: string) => void) | undefined;

beforeEach(() => {
  mockAuth.authState = { isAuthenticated: true, teacherId: 'p1', role: 'STUDENT', teaches: false, ofAge: true };
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appState = listener as (state: string) => void;
    return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
  jest.mocked(fetchFamilySchedule).mockResolvedValue(week('2099-01-01'));
  jest.mocked(fetchAbsenceReports).mockResolvedValue([]);
  jest.mocked(reportAbsence).mockResolvedValue({ id: 'r9', studentId: 'p1', date: '2099-01-01' });
  jest.mocked(removeAbsenceReport).mockResolvedValue({ id: 'r1' });
});

afterEach(async () => {
  await act(async () => tree.unmount());
  appState = undefined;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('a pupil of age', () => {
  it('reports their own absence from the school’s day, with no child to choose', async () => {
    await render();
    expect(jest.mocked(fetchFamilySchedule).mock.calls).toEqual([['p1', null]]);
    expect([day(t('guardian.from')).props.value, day(t('guardian.from')).props.min]).toEqual(['2099-01-01', '2099-01-01']);
    expect(texts(tree)).not.toContain(t('guardian.child'));
    await press(t('guardian.submit'));
    expect(reportAbsence).toHaveBeenLastCalledWith({ studentId: 'p1', date: '2099-01-01', type: 'SICK' });
    expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t('guardian.reported'));
    // The list is read again.
    expect(fetchAbsenceReports).toHaveBeenCalledTimes(2);
  });

  it('is told that a longer absence is a leave request, with the way there beside the sentence', async () => {
    await render();
    expect(texts(tree)).toContain(t('studentAbsence.spanHint'));
    await press(t('guardian.applyLeave'));
    expect(mockPush).toHaveBeenLastCalledWith('/(student)/leave');
    mockPush.mockClear();
    jest.mocked(reportAbsence).mockRejectedValue(new ApiError(400, 'refused', 'ABSENCE_REPORT_TOO_LONG', { max: 5 }));
    await pick(t('guardian.until'), '2099-01-20');
    await press(t('guardian.submit'));
    expect(jest.mocked(Alert.alert).mock.lastCall!.slice(0, 2)).toEqual([t('guardian.alertTitle'), t('studentAbsence.tooLong')]);
    await answer(t('guardian.applyLeave'));
    expect(mockPush).toHaveBeenLastCalledWith('/(student)/leave');
  });

  it('sees every report about themself, names nobody, and takes back only what the gateway lets them', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValue([
      report('r1', '2099-01-02', true),
      report('r2', '2099-01-03', false),
      // Row security answers a pupil their own rows alone; another's is not drawn whatever arrives.
      report('r3', '2099-01-04', true, 'p2'),
    ]);
    await render();
    expect(texts(tree).filter((text) => text.startsWith('2099-01-0'))).toEqual([
      expect.stringContaining('2099-01-02'),
      expect.stringContaining('2099-01-03'),
    ]);
    expect(texts(tree).filter((text) => text === t('common.delete'))).toHaveLength(1);
    await press(t('common.delete'));
    await answer(t('common.delete'));
    expect(removeAbsenceReport).toHaveBeenCalledWith('r1');
    expect(fetchAbsenceReports).toHaveBeenCalledTimes(2);
  });

  it('is asked before a report is taken back, and a no sends nothing', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValue([report('r1', '2099-01-02', true)]);
    await render();
    const [button] = pressables(t('common.delete'));
    expect(button!.props.accessibilityLabel).toBe('Ta bort anmälan, 2 januari 2099');
    await press(t('common.delete'));
    expect(Alert.alert).toHaveBeenLastCalledWith('Ta bort anmälan, 2 januari 2099?', t('studentAbsence.deleteBody'), expect.anything());
    await answer(t('common.cancel'));
    expect(removeAbsenceReport).not.toHaveBeenCalled();
  });

  it('sends one withdrawal until the list has been read again', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValueOnce([report('r1', '2099-01-02', true), report('r2', '2099-01-03', true)]);
    let gone!: () => void;
    jest.mocked(removeAbsenceReport).mockReturnValueOnce(new Promise((resolve) => { gone = () => resolve({ id: 'r1' }); }));
    await render();
    await act(async () => pressables(t('common.delete'))[0]!.props.onPress());
    await answer(t('common.delete'));
    await answer(t('common.delete'));
    expect(removeAbsenceReport).toHaveBeenCalledTimes(1);
    expect(pressables(t('common.delete')).map((button) => [button.props.disabled, button.props.accessibilityState])).toEqual([
      [true, { disabled: true, busy: true }],
      [true, { disabled: true, busy: false }],
    ]);
    // The other report can be taken back once this one is done.
    jest.mocked(fetchAbsenceReports).mockResolvedValue([report('r2', '2099-01-03', true)]);
    await act(async () => gone());
    await settle();
    expect(pressables(t('common.delete')).map((button) => button.props.disabled)).toEqual([false]);
    await press(t('common.delete'));
    await answer(t('common.delete'));
    expect(jest.mocked(removeAbsenceReport).mock.calls).toEqual([['r1'], ['r2']]);
  });

  it('takes back the row that was pressed, and asks with the safe answer marked', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValue([report('r1', '2099-01-02', true), report('r2', '2099-01-03', true)]);
    await render();
    await act(async () => pressables(t('common.delete'))[1]!.props.onPress());
    const [title, , buttons] = jest.mocked(Alert.alert).mock.lastCall!;
    expect(title).toBe('Ta bort anmälan, 3 januari 2099?');
    expect(buttons!.map((button) => [button.text, button.style])).toEqual([[t('common.cancel'), 'cancel'], [t('common.delete'), 'destructive']]);
    await answer(t('common.delete'));
    expect(jest.mocked(removeAbsenceReport).mock.calls).toEqual([['r2']]);
  });

  it('keeps the buttons off until the list has been read again, dims them, and waits no longer than the time limit', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValueOnce([report('r1', '2099-01-02', true)]);
    jest.mocked(fetchAbsenceReports).mockReturnValue(new Promise(() => undefined));
    await render();
    const style = (): Record<string, unknown> => StyleSheet.flatten(pressables(t('common.delete'))[0]!.props.style) as Record<string, unknown>;
    expect(style()).toMatchObject({ minHeight: 44, minWidth: 44, marginVertical: -10 });
    expect(style()['opacity']).toBeUndefined();
    await press(t('common.delete'));
    // The faked clock runs with the real one, so that settle() is answered.
    jest.useFakeTimers({ advanceTimers: true });
    try {
      await answer(t('common.delete'));
      // The gateway has answered; the list has not.
      expect(removeAbsenceReport).toHaveBeenCalledTimes(1);
      await act(async () => void jest.advanceTimersByTime(ANSWER_WITHIN_MS - 3_000));
      expect(pressables(t('common.delete'))[0]!.props.disabled).toBe(true);
      expect(style()['opacity']).toBe(0.5);
      await act(async () => void jest.advanceTimersByTime(3_000));
      expect(pressables(t('common.delete'))[0]!.props.disabled).toBe(false);
      expect(style()['opacity']).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('tells two parts of one day apart', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValue([
      { ...report('r1', '2099-01-02', true), startTime: '08:00:00', endTime: '09:30:00' },
      { ...report('r2', '2099-01-02', true), startTime: '13:00:00', endTime: '14:00:00' },
    ]);
    await render();
    expect(pressables(t('common.delete')).map((button) => button.props.accessibilityLabel)).toEqual([
      'Ta bort anmälan, 2 januari 2099, 08:00–09:30',
      'Ta bort anmälan, 2 januari 2099, 13:00–14:00',
    ]);
    await act(async () => pressables(t('common.delete'))[1]!.props.onPress());
    expect(jest.mocked(Alert.alert).mock.lastCall![0]).toBe('Ta bort anmälan, 2 januari 2099, 13:00–14:00?');
  });

  it('writes comes later and goes home as that, in the list and in the question', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValue([
      { ...report('r1', '2099-01-02', true), startTime: '00:00:00', endTime: '10:00:00' },
      { ...report('r2', '2099-01-02', true), startTime: '13:10:00', endTime: '23:59:00' },
    ]);
    await render();
    expect(texts(tree).filter((text) => text.startsWith('2099-01-02 · '))).toEqual(['2099-01-02 · Sjuk · till 10:00', '2099-01-02 · Sjuk · från 13:10']);
    await act(async () => pressables(t('common.delete'))[1]!.props.onPress());
    expect(jest.mocked(Alert.alert).mock.lastCall![0]).toBe('Ta bort anmälan, 2 januari 2099, från 13:10?');
  });

  it('is offered the rest as a button of 44', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValue(Array.from({ length: 31 }, (_, i) => report(`r${i}`, '2099-01-02', false)));
    await render();
    const [more] = pressables('Visa alla 31 anmälningar');
    expect(more!.props.accessibilityRole).toBe('button');
    expect((StyleSheet.flatten(more!.props.style) as Record<string, unknown>)['minHeight']).toBe(44);
  });

  it('is shown 30 reports and every later one they may take back, and the rest when asked for', async () => {
    const many = Array.from({ length: 33 }, (_, i) => report(`r${i}`, `2099-0${i < 16 ? 3 : i < 32 ? 2 : 1}-${String(28 - (i % 16)).padStart(2, '0')}`, i === 31));
    jest.mocked(fetchAbsenceReports).mockResolvedValue(many);
    await render();
    const rows = (): string[] => texts(tree).filter((text) => text.startsWith('2099-0')).map((text) => text.slice(0, 10));
    const days = many.map((row) => row.date.slice(0, 10));
    expect(rows()).toEqual([...days.slice(0, 30), days[31]]);
    expect(pressables(t('common.delete')).length).toBe(1);
    await press('Visa alla 33 anmälningar');
    expect(rows()).toEqual(days);
    // A number, not the instances: printing the instances of a failure hangs the runner.
    expect(pressables('Visa alla 33 anmälningar').length).toBe(0);
  });

  it('is offered no more where the one past 30 is shown already', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValue(Array.from({ length: 31 }, (_, i) => report(`r${i}`, '2099-01-02', i === 30)));
    await render();
    expect(pressables(t('common.delete')).length).toBe(1);
    expect(texts(tree).filter((text) => text.startsWith('Visa alla'))).toEqual([]);
  });

  it('is offered no more where 30 is all there is', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValue(Array.from({ length: 30 }, (_, i) => report(`r${i}`, '2099-01-02', false)));
    await render();
    expect(texts(tree).filter((text) => text.startsWith('Visa alla'))).toEqual([]);
  });

  it('keeps the school’s day when only the week cannot be read', async () => {
    await render();
    jest.mocked(fetchFamilySchedule).mockRejectedValue(new Error('offline'));
    await act(async () => appState!('active'));
    await settle();
    expect(fetchAbsenceReports).toHaveBeenCalledTimes(2);
    expect([day(t('guardian.from')).props.value, day(t('guardian.from')).props.min]).toEqual(['2099-01-01', '2099-01-01']);
  });

  it('goes to the school’s new today when the gateway says the day has passed', async () => {
    jest.mocked(reportAbsence).mockRejectedValueOnce(new ApiError(400, 'refused', 'ABSENCE_REPORT_PAST'));
    await render();
    await pick(t('guardian.from'), '2099-01-01');
    jest.mocked(fetchFamilySchedule).mockResolvedValue(week('2099-01-02'));
    await press(t('guardian.submit'));
    expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t('guardian.passedDayReset'), undefined);
    expect(day(t('guardian.from')).props.value).toBe('2099-01-02');
  });

  it('keeps the day, and says it has passed, when the school’s today cannot be read again', async () => {
    jest.mocked(reportAbsence).mockRejectedValue(new ApiError(400, 'refused', 'ABSENCE_REPORT_PAST'));
    await render();
    await pick(t('guardian.from'), '2099-02-03');
    jest.mocked(fetchFamilySchedule).mockRejectedValue(new Error('offline'));
    await press(t('guardian.submit'));
    expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t('guardian.passedDay'), undefined);
    expect(day(t('guardian.from')).props.value).toBe('2099-02-03');
  });

  it('is told when the school no longer has them as of age', async () => {
    jest.mocked(reportAbsence).mockRejectedValue(new ApiError(403, 'refused', 'FAMILY_PUPIL_NOT_OF_AGE'));
    await render();
    await press(t('guardian.submit'));
    expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t('studentAbsence.notOfAge'), undefined);
  });

  it('reads again when the app comes back to the front', async () => {
    await render();
    await act(async () => appState!('active'));
    await settle();
    expect(fetchAbsenceReports).toHaveBeenCalledTimes(2);
    expect(fetchFamilySchedule).toHaveBeenCalledTimes(2);
  });

  it.each(['ios', 'android'] as const)('is told on %s when the reports cannot be read, and shows no list kept from before', async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    jest.mocked(fetchAbsenceReports).mockResolvedValue([report('r1', '2099-01-02', true)]);
    await render();
    jest.mocked(fetchAbsenceReports).mockRejectedValue(new Error('offline'));
    await act(async () => appState!('active'));
    await settle();
    const said = textNode(tree, t('common.loadError'));
    expect(ancestors(said).some((n) => n.props.accessibilityLiveRegion === 'polite')).toBe(true);
    expect(texts(tree).some((text) => text.startsWith('2099-01-02'))).toBe(false);
    expect(texts(tree)).not.toContain(t('guardian.reportsEmpty'));
    expect(jest.mocked(AccessibilityInfo.announceForAccessibility).mock.calls).toEqual(os === 'ios' ? [[t('common.loadError')]] : []);
  });

  it('goes back to the schedule', async () => {
    await render();
    await press(t('studentAbsence.back'));
    expect(mockNavigate).toHaveBeenCalledWith('/(student)/schedule');
  });

  it('finds the way here under the schedule’s title', async () => {
    await render(StudentScheduleScreen);
    await press(t('studentAbsence.link'));
    expect(mockPush).toHaveBeenCalledWith('/(student)/absence');
  });
});

describe('a pupil who is not of age', () => {
  beforeEach(() => {
    mockAuth.authState = { isAuthenticated: true, teacherId: 'p1', role: 'STUDENT', teaches: false };
  });

  it('has no way here from the schedule', async () => {
    await render(StudentScheduleScreen);
    expect(texts(tree)).not.toContain(t('studentAbsence.link'));
  });

  it('is told why there is nothing, and nothing is asked of the gateway', async () => {
    await render();
    expect(texts(tree)).toContain(t('studentAbsence.notOfAge'));
    expect(pressables(t('guardian.submit'))).toEqual([]);
    expect(fetchAbsenceReports).not.toHaveBeenCalled();
    expect(fetchFamilySchedule).not.toHaveBeenCalled();
  });
});

describe('the view among the pupil’s tabs', () => {
  it('is a route and no tab of its own', async () => {
    mockTabs.length = 0;
    await render(StudentLayout);
    expect(mockTabs.filter((tab) => tab.options?.href !== null).map((tab) => tab.name)).toEqual(['schedule', 'attendance', 'notifications', 'settings']);
    expect(mockTabs.map((tab) => tab.name)).toContain('absence');
    expect(AbsenceRoute).toBe(StudentAbsenceScreen);
  });
});

describe('what the pupil is shown and told', () => {
  it('has a title said as a heading, and rows that are the report and its button and nothing else', async () => {
    jest.mocked(fetchAbsenceReports).mockResolvedValue([report('r1', '2099-01-02', true), report('r2', '2099-01-03', false)]);
    await render();
    const titles = tree.root.findAll((n) => isHostOf(n, 'Text') && textOf(n) === t('studentAbsence.title'));
    expect(titles.filter((n) => n.props.accessibilityRole === 'header')).toHaveLength(1);
    const all = texts(tree);
    expect(all.slice(all.indexOf(t('guardian.reportsTitle')) + 1)).toEqual([
      expect.stringContaining('2099-01-02'),
      t('common.delete'),
      expect.stringContaining('2099-01-03'),
    ]);
  });

  it.each([
    ['got no answer', new Error('offline'), 'guardian.removeUnknown'],
    ['was refused', new ApiError(403, 'refused', 'ABSENCE_ONLY_REPORTER'), 'guardian.removeFailed'],
    ['is gone already', new ApiError(404, 'refused', 'ABSENCE_REPORT_NOT_FOUND'), 'guardian.removeGone'],
    ['is about a day that has passed', new ApiError(400, 'refused', 'REQUEST_NOT_VALID', { reason: 'PAST_ABSENCE_REPORTS_CANNOT_BE' }), 'guardian.removePast'],
  ] as const)('is told when the withdrawal of a report %s, and the list is read again', async (_case, refusal, says) => {
    jest.mocked(fetchAbsenceReports).mockResolvedValueOnce([report('r1', '2099-01-02', true)]);
    jest.mocked(removeAbsenceReport).mockRejectedValue(refusal);
    await render();
    await press(t('common.delete'));
    await answer(t('common.delete'));
    expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t(says));
    expect(fetchAbsenceReports).toHaveBeenCalledTimes(2);
    expect(texts(tree)).toContain(t('guardian.reportsEmpty'));
  });

  it('cannot send twice while a report is on its way', async () => {
    jest.mocked(reportAbsence).mockReturnValue(new Promise(() => undefined));
    await render();
    const [button] = pressables(t('guardian.submit'));
    await act(async () => button!.props.onPress());
    expect(button!.props.disabled).toBe(true);
  });

  it('keeps the latest answer when an earlier read lands after it', async () => {
    let late!: (rows: AbsenceReportRow[]) => void;
    jest.mocked(fetchAbsenceReports).mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
    jest.mocked(fetchAbsenceReports).mockResolvedValue([report('new', '2099-01-03', true)]);
    await render();
    await act(async () => appState!('active'));
    await settle();
    await act(async () => late([report('old', '2099-01-02', true)]));
    await settle();
    expect(texts(tree).filter((text) => text.startsWith('2099-01-0'))).toEqual([expect.stringContaining('2099-01-03')]);
  });
});

describe('what is reported stays off the phone', () => {
  it.each(['StudentAbsenceScreen.tsx', '../family/AbsenceReportForm.tsx', '../family/AbsenceReportList.tsx', '../../services/absenceReports.ts'])(
    '%s imports none of the app’s stores',
    (file) => {
      const imports = fs.readFileSync(path.join(__dirname, file), 'utf8').match(/from '[^']+'/g) ?? [];
      expect(imports.length).toBeGreaterThan(0);
      expect(imports.filter((from) => /secureToken|secure-store|AsyncStorage|async-storage|database|sqlite|file-system|Cache/i.test(from))).toEqual([]);
    },
  );
});
