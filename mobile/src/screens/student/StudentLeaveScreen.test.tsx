/**
 * A pupil of age's own leave request, and the way to it from their schedule.
 *
 * The screen is rendered whole with the services under it replaced, so what is
 * pinned is what the pupil sees and what the gateway is asked and sent: their
 * own id, the school's day and not the phone's (2099-01-01, which is never the
 * phone's), no name on a row, nothing asked of a guardian, every waiting
 * request taken back from its row, and nothing at all for a pupil who is not of
 * age. The form and the list are the guardian's (screens/family), whose other
 * states are pinned in LeaveRequestsScreen.test.
 */
import React from 'react';
import * as fs from 'fs';
import * as path from 'path';
import { AccessibilityInfo, Alert, AppState } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import type { LeavePolicy, LeaveRequestRow } from '../../types';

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
jest.mock('../../services/leaveRequests', () => ({
  // The wording, the policy's reading and the row arithmetic are the real ones: the screen's use of them is under test.
  ...jest.requireActual('../../services/leaveRequests'),
  fetchLeaveRequests: jest.fn(),
  fetchLeavePolicy: jest.fn(),
  requestLeave: jest.fn(),
  answerLeaveConsent: jest.fn(),
  withdrawLeaveRequest: jest.fn(),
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
import { fetchFamilySchedule, type FamilySchedule } from '../../services/familySchedule';
import {
  DEFAULT_LEAVE_POLICY,
  answerLeaveConsent,
  fetchLeavePolicy,
  fetchLeaveRequests,
  requestLeave,
  withdrawLeaveRequest,
} from '../../services/leaveRequests';
import { StudentLeaveScreen } from './StudentLeaveScreen';
import { StudentScheduleScreen } from './StudentScheduleScreen';
import StudentLayout from '../../../app/(student)/_layout';
import LeaveRoute from '../../../app/(student)/leave';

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

const policy = (over: Partial<LeavePolicy> = {}): LeavePolicy => ({ ...DEFAULT_LEAVE_POLICY, ...over });

const leave = (id: string, over: Partial<LeaveRequestRow> = {}): LeaveRequestRow => ({
  id,
  studentId: 'p1',
  requestedById: 'p1',
  startDate: '2099-02-02T00:00:00.000Z',
  endDate: '2099-02-06T00:00:00.000Z',
  reason: 'Familjeresa',
  status: 'PENDING',
  decisionNote: null,
  decidedAs: null,
  createdAt: '2099-01-01T08:00:00.000Z',
  ...over,
});

const isHostOf = (node: Instance, name: string): boolean => (node.type as unknown) === name;
const textOf = (node: Instance): string => [node.props.children].flat(Infinity).join('');
const texts = (tree: Tree): string[] => tree.root.findAll((n) => isHostOf(n, 'Text')).map(textOf);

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

async function render(Screen: React.ComponentType = StudentLeaveScreen): Promise<Tree> {
  await act(async () => {
    tree = TestRenderer.create(<Screen />);
  });
  await settle();
  return tree;
}

/** What a finger would hit for each Text that reads `label`. */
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

/** The buttons that take a request back, each as the holder of its press, by what a screen reader says of it. */
const takeBackButtons = (): Instance[] => {
  const holders = tree.root.findAll(
    (n) => typeof n.props.onPress === 'function' && String(n.props.accessibilityLabel).startsWith('Dra tillbaka') && !isHostOf(n, 'View'),
  );
  return holders.filter((holder) => !ancestors(holder).some((above) => holders.includes(above)));
};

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

// The form's fields in the order drawn: the two days, chosen by tapping, and what is typed.
const fieldLabels = (): unknown[] =>
  tree.root
    .findAll((n) => n.type === DateButton || isHostOf(n, 'TextInput'))
    .map((n) => (n.type === DateButton ? n.props.label : n.props.accessibilityLabel));

async function writeReason(text: string): Promise<void> {
  await act(async () => {
    tree.root.find((n) => isHostOf(n, 'TextInput') && n.props.accessibilityLabel === t('leave.reason')).props.onChangeText(text);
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
  jest.mocked(fetchLeaveRequests).mockResolvedValue([]);
  jest.mocked(fetchLeavePolicy).mockResolvedValue(policy());
  jest.mocked(requestLeave).mockResolvedValue({ id: 'r9', studentId: 'p1', status: 'PENDING' });
  jest.mocked(withdrawLeaveRequest).mockResolvedValue({ id: 'r1', status: 'WITHDRAWN' });
});

afterEach(async () => {
  await act(async () => tree.unmount());
  appState = undefined;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('a pupil of age', () => {
  it('applies for their own leave from the school’s day, with no child to choose, and reads the list again', async () => {
    await render();
    expect(jest.mocked(fetchFamilySchedule).mock.calls).toEqual([['p1', null]]);
    expect([day(t('leave.from')).props.value, day(t('leave.from')).props.min]).toEqual(['2099-01-01', '2099-01-01']);
    expect(texts(tree)).toContain(t('studentLeave.body'));
    expect(texts(tree)).not.toContain(t('leave.child'));
    await writeReason('Familjeresa');
    await press(t('leave.submit'));
    expect(requestLeave).toHaveBeenLastCalledWith({ studentId: 'p1', startDate: '2099-01-01', endDate: '2099-01-01', reason: 'Familjeresa' });
    expect(Alert.alert).toHaveBeenLastCalledWith(t('leave.alertTitle'), t('leave.submitted'));
    expect(fetchLeaveRequests).toHaveBeenCalledTimes(2);
  });

  it('is asked for a reason before anything is sent', async () => {
    await render();
    await writeReason('ab');
    await press(t('leave.submit'));
    expect(Alert.alert).toHaveBeenLastCalledWith(t('leave.alertTitle'), t('studentLeave.writeReason'));
    expect(requestLeave).not.toHaveBeenCalled();
  });

  it('is told nothing of guardians’ consent, also where the school asks every guardian', async () => {
    jest.mocked(fetchLeavePolicy).mockResolvedValue(policy({ requireAllGuardians: true, minDaysAhead: 7, shortNotice: 'FLAG' }));
    await render();
    expect(texts(tree)).not.toContain(t('leave.allGuardiansHint'));
    expect(texts(tree)).toContain(t('leave.minDaysFlag', { count: 7 }));
  });

  it.each([
    ['OPTIONAL', 'leave.fieldOptional', 'studentLeave.contactHintOptional'],
    ['REQUIRED', 'leave.fieldRequired', 'studentLeave.contactHintRequired'],
  ] as const)('is asked for a contact in words about themself (%s)', async (contact, label, hint) => {
    jest.mocked(fetchLeavePolicy).mockResolvedValue(policy({ contact }));
    await render();
    expect(fieldLabels()).toEqual([
      t('leave.from'),
      t('leave.to'),
      t('leave.reason'),
      t(label, { label: t('leave.contactName') }),
      t(label, { label: t('leave.contactPhone') }),
      t(label, { label: t('studentLeave.contactRelation') }),
    ]);
    expect(texts(tree)).toContain(t(hint));
  });

  it('sees their own requests headed by the days, and takes back every one that waits, also a guardian’s', async () => {
    jest.mocked(fetchLeaveRequests).mockResolvedValue([
      leave('r1'),
      leave('r2', { requestedById: 'g1', startDate: '2099-03-02T00:00:00.000Z', endDate: '2099-03-02T00:00:00.000Z' }),
      leave('r3', { status: 'APPROVED', decidedAs: 'ADMIN', startDate: '2099-04-06T00:00:00.000Z', endDate: '2099-04-07T00:00:00.000Z' }),
      // Row security answers a pupil their own rows alone; another's is not drawn whatever arrives.
      leave('r4', { studentId: 'p2', reason: 'Annans' }),
    ]);
    await render();
    expect(texts(tree)).toContain(t('studentLeave.listTitle'));
    expect(texts(tree).filter((text) => text.startsWith('2099-'))).toEqual([
      '2099-02-02 – 2099-02-06',
      '2099-03-02 – 2099-03-02',
      '2099-04-06 – 2099-04-07',
    ]);
    expect(texts(tree)).not.toContain('Annans');
    expect(takeBackButtons().map((button) => button.props.accessibilityLabel)).toEqual([
      'Dra tillbaka ledighetsansökan, 2099-02-02 till 2099-02-06',
      'Dra tillbaka ledighetsansökan, 2099-03-02 till 2099-03-02',
    ]);
  });

  it('is told where there are no requests yet', async () => {
    await render();
    expect(texts(tree)).toContain(t('studentLeave.empty'));
  });

  it('is never asked to consent, whatever a row says of consent', async () => {
    jest.mocked(fetchLeaveRequests).mockResolvedValue([
      leave('r1', { requestedById: 'g1', consent: { required: true, state: 'WAITING', mine: 'WAITING' } }),
    ]);
    await render();
    expect(texts(tree)).not.toContain(t('leave.consent.ask'));
    expect(texts(tree)).toContain(t('leave.consent.waiting'));
    expect(pressables(t('leave.consent.agree'))).toEqual([]);
    expect(answerLeaveConsent).not.toHaveBeenCalled();
  });

  it('is not told that every guardian consented, on a row a guardian filed before the day', async () => {
    jest.mocked(fetchLeaveRequests).mockResolvedValue([
      leave('r1', { requestedById: 'g1', consent: { required: true, state: 'GIVEN', mine: 'NOT_ASKED' } }),
    ]);
    await render();
    expect(texts(tree)).toContain('Familjeresa');
    expect(texts(tree)).not.toContain(t('leave.consent.allGiven'));
  });

  it('is asked before one is taken back, in words that name the days, and it is sent on a yes', async () => {
    jest.mocked(fetchLeaveRequests).mockResolvedValueOnce([leave('r1', { requestedById: 'g1' })]);
    jest.mocked(fetchLeaveRequests).mockResolvedValue([leave('r1', { requestedById: 'g1', status: 'WITHDRAWN' })]);
    await render();
    await act(async () => takeBackButtons()[0]!.props.onPress());
    expect(jest.mocked(Alert.alert).mock.lastCall!.slice(0, 2)).toEqual([
      t('leave.withdraw.confirmTitle'),
      t('studentLeave.withdrawBody', { from: '2099-02-02', to: '2099-02-06' }),
    ]);
    expect(withdrawLeaveRequest).not.toHaveBeenCalled();
    await answer(t('leave.withdraw.confirm'));
    expect(withdrawLeaveRequest).toHaveBeenCalledWith('r1');
    expect(Alert.alert).toHaveBeenLastCalledWith(t('leave.alertTitle'), t('leave.withdraw.done'));
    expect(texts(tree)).toContain(t('leave.status.WITHDRAWN'));
    expect(takeBackButtons()).toEqual([]);
  });

  it('is told from the list read again that a request whose answer was lost did arrive, and the form is emptied', async () => {
    jest.mocked(requestLeave).mockRejectedValue(new TypeError('Network request failed'));
    await render();
    await writeReason('Familjeresa');
    jest.mocked(fetchLeaveRequests).mockResolvedValue([
      leave('r9', { startDate: '2099-01-01T00:00:00.000Z', endDate: '2099-01-01T00:00:00.000Z' }),
    ]);
    await press(t('leave.submit'));
    expect(Alert.alert).toHaveBeenLastCalledWith(t('leave.alertTitle'), t('leave.filing.arrived'));
    expect(tree.root.find((n) => isHostOf(n, 'TextInput') && n.props.accessibilityLabel === t('leave.reason')).props.value).toBe('');
    expect(texts(tree)).toContain('2099-01-01 – 2099-01-01');
  });

  it('is told to look in the list where neither the request nor the list is answered', async () => {
    jest.mocked(requestLeave).mockRejectedValue(new TypeError('Network request failed'));
    await render();
    await writeReason('Familjeresa');
    jest.mocked(fetchLeaveRequests).mockRejectedValue(new TypeError('Network request failed'));
    await press(t('leave.submit'));
    expect(texts(tree)).toContain(t('leave.filing.noAnswer'));
    expect(texts(tree)).not.toContain(t('leave.filing.notListed'));
  });

  it('is told when the school no longer has them as of age', async () => {
    jest.mocked(requestLeave).mockRejectedValue(new ApiError(403, 'refused', 'LEAVE_PUPIL_NOT_OF_AGE'));
    await render();
    await writeReason('Familjeresa');
    await press(t('leave.submit'));
    expect(texts(tree)).toContain(t('studentLeave.notOfAge'));
  });

  it('is offered no last day more than a year with the first, and a last day left too far off is forgotten', async () => {
    await render();
    expect(day(t('leave.to')).props.max).toBe('2100-01-01');
    await pick(t('leave.from'), '2099-06-01');
    await pick(t('leave.to'), '2100-05-01');
    expect(day(t('leave.to')).props.max).toBe('2100-06-01');
    await pick(t('leave.from'), '2099-05-20');
    expect(day(t('leave.to')).props.value).toBe('2100-05-01');
    await pick(t('leave.from'), '2099-01-05');
    expect(day(t('leave.to')).props.value).toBe('2099-01-05');
  });

  it('sees the failure and no list where the list cannot be read, and still has the form', async () => {
    jest.mocked(fetchLeaveRequests).mockRejectedValue(new Error('offline'));
    await render();
    expect(texts(tree)).toContain(t('common.loadError'));
    expect(texts(tree)).not.toContain(t('studentLeave.listTitle'));
    expect(pressables(t('leave.submit'))).toHaveLength(1);
  });

  it('is shown the list read again when the app comes back to the front', async () => {
    await render();
    await act(async () => appState!('active'));
    await settle();
    expect(fetchLeaveRequests).toHaveBeenCalledTimes(2);
  });

  it('goes back to the schedule', async () => {
    await render();
    await press(t('studentLeave.back'));
    expect(mockNavigate).toHaveBeenCalledWith('/(student)/schedule');
  });

  it('finds the way here under the schedule’s title', async () => {
    await render(StudentScheduleScreen);
    await press(t('studentLeave.link'));
    expect(mockPush).toHaveBeenCalledWith('/(student)/leave');
  });
});

describe('a pupil of age, when an answer is late, lost or refused', () => {
  /** What the submit button says of itself: its words give way to a spinner while it sends. */
  const submitButton = (): Instance =>
    tree.root.find(
      (n) =>
        typeof n.props.onPress === 'function' &&
        !isHostOf(n, 'View') &&
        n.findAll((c) => isHostOf(c, 'ActivityIndicator') || (isHostOf(c, 'Text') && textOf(c) === t('leave.submit'))).length > 0 &&
        n.findAll((c) => isHostOf(c, 'TextInput')).length === 0 &&
        'disabled' in n.props,
    );

  it('is told from the list read again that a withdrawal whose answer was lost did go through', async () => {
    jest.mocked(fetchLeaveRequests).mockResolvedValueOnce([leave('r1')]).mockResolvedValue([leave('r1', { status: 'WITHDRAWN' })]);
    jest.mocked(withdrawLeaveRequest).mockRejectedValue(new TypeError('Network request failed'));
    await render();
    await act(async () => takeBackButtons()[0]!.props.onPress());
    await answer(t('leave.withdraw.confirm'));
    expect(Alert.alert).toHaveBeenLastCalledWith(t('leave.alertTitle'), t('leave.withdraw.done'));
  });

  it('cannot send the request twice while the first is on its way', async () => {
    jest.mocked(requestLeave).mockReturnValue(new Promise(() => undefined));
    await render();
    await writeReason('Familjeresa');
    expect(submitButton().props.disabled).toBe(false);
    await act(async () => {
      submitButton().props.onPress();
    });
    expect(submitButton().props.disabled).toBe(true);
  });

  it('hears on iOS that the list could not be read', async () => {
    jest.mocked(fetchLeaveRequests).mockRejectedValue(new TypeError('Network request failed'));
    await render();
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(t('common.loadError'));
  });

  it('is shown no list from before when a later read fails', async () => {
    jest.mocked(fetchLeaveRequests).mockResolvedValueOnce([leave('r1')]).mockRejectedValue(new TypeError('Network request failed'));
    await render();
    expect(texts(tree)).toContain('Familjeresa');
    await act(async () => appState!('active'));
    await settle();
    expect(texts(tree)).toContain(t('common.loadError'));
    expect(texts(tree)).not.toContain('Familjeresa');
  });

  it('is shown the latest read also where an earlier one answers after it', async () => {
    let late: (rows: LeaveRequestRow[]) => void = () => undefined;
    jest
      .mocked(fetchLeaveRequests)
      .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
      .mockResolvedValue([leave('r1', { reason: 'Den nya' })]);
    await render();
    await act(async () => appState!('active'));
    await settle();
    await act(async () => late([leave('r1', { reason: 'Den gamla' })]));
    await settle();
    expect(texts(tree)).toContain('Den nya');
    expect(texts(tree)).not.toContain('Den gamla');
  });
});

describe('a pupil who is not of age', () => {
  beforeEach(() => {
    mockAuth.authState = { isAuthenticated: true, teacherId: 'p1', role: 'STUDENT', teaches: false };
  });

  it('has no way here from the schedule', async () => {
    await render(StudentScheduleScreen);
    expect(texts(tree)).not.toContain(t('studentLeave.link'));
  });

  it('is told why there is nothing, and nothing is asked of the gateway', async () => {
    await render();
    expect(texts(tree)).toContain(t('studentLeave.notOfAge'));
    expect(pressables(t('leave.submit'))).toEqual([]);
    expect(fetchLeaveRequests).not.toHaveBeenCalled();
    expect(fetchLeavePolicy).not.toHaveBeenCalled();
    expect(fetchFamilySchedule).not.toHaveBeenCalled();
  });
});

describe('the view among the pupil’s tabs', () => {
  it('is a route and no tab of its own', async () => {
    mockTabs.length = 0;
    await render(StudentLayout);
    expect(mockTabs.find((tab) => tab.name === 'leave')?.options).toEqual({ href: null });
    expect(LeaveRoute).toBe(StudentLeaveScreen);
  });
});

describe('what is applied for stays off the phone', () => {
  it.each([
    'StudentLeaveScreen.tsx',
    '../family/LeaveRequestForm.tsx',
    '../family/LeaveRequestList.tsx',
    '../family/readLeavePolicy.ts',
    '../../services/leaveRequests.ts',
  ])('%s imports none of the app’s stores', (file) => {
    const imports = fs.readFileSync(path.join(__dirname, file), 'utf8').match(/from '[^']+'/g) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((from) => /secureToken|secure-store|AsyncStorage|async-storage|database|sqlite|file-system|Cache/i.test(from))).toEqual([]);
  });
});
