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
import { AccessibilityInfo, Alert, AppState, Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import type { AbsenceReportRow } from '../../types';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
const mockPush = jest.fn();
const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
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
import { ApiError } from '../../services/api';
import { fetchAbsenceReports, removeAbsenceReport, reportAbsence } from '../../services/absenceReports';
import { fetchFamilySchedule, type FamilySchedule } from '../../services/familySchedule';
import { StudentAbsenceScreen } from './StudentAbsenceScreen';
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

  it('is told where a longer absence is applied for, and offered no way there in the app', async () => {
    await render();
    expect(texts(tree)).toContain(t('studentAbsence.spanHint'));
    expect(texts(tree)).not.toContain(t('guardian.applyLeave'));
    jest.mocked(reportAbsence).mockRejectedValue(new ApiError(400, 'refused', 'ABSENCE_REPORT_TOO_LONG', { max: 5 }));
    await pick(t('guardian.until'), '2099-01-20');
    await press(t('guardian.submit'));
    expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t('studentAbsence.tooLong'), undefined);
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
    expect(removeAbsenceReport).toHaveBeenCalledWith('r1');
    expect(fetchAbsenceReports).toHaveBeenCalledTimes(2);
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
