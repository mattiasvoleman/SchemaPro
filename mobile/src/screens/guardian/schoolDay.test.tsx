/**
 * What "today" is on the guardian's two forms: the child's school's, not the phone's.
 *
 * The gateway holds an absence report and a leave request to the school's day
 * (ChildRow.schoolToday), wherever the phone is: in New York at 20:00 it is
 * already tomorrow in Stockholm. Four places on the two screens turn on that
 * and nothing else drew them: the day a report starts on (reportDate), whether
 * a report is offered to be taken back (mayWithdraw, against the day of the
 * report's own child), and the two days a leave starts and ends on. The
 * screens are rendered whole here, with the services under them replaced, so
 * what is pinned is what the guardian sees and what the gateway is sent.
 *
 * The two children's school days are 2099-01-01 and 2000-01-01, either side of
 * any day this suite can run on, so the phone's own date is wrong for both
 * without the test having to know it. The phone's day is pinned only where no
 * school day was given, with a fake Date.
 */
import React from 'react';
import { Alert } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import type { AbsenceReportRow, ChildRow, LeaveRequestRow } from '../../types';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  // As a focused tab: the leave screen reads when it is shown.
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(effect, [effect]);
  },
}));
jest.mock('../../context/AuthContext', () => {
  const value = { authState: { isAuthenticated: true, teacherId: 'g1', role: 'GUARDIAN' }, isLoading: false };
  return { useAuth: () => value };
});
jest.mock('../../context/LocaleContext', () => {
  // One object, built in the factory: a new t per render would reload a screen without end.
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../services/children', () => ({ fetchChildren: jest.fn() }));
jest.mock('../../services/absenceReports', () => ({
  // mayWithdraw and reportErrorKey are the real ones: the screen's calls of them are what is under test.
  ...jest.requireActual('../../services/absenceReports'),
  fetchAbsenceReports: jest.fn(),
  reportAbsence: jest.fn(),
  removeAbsenceReport: jest.fn(),
}));
jest.mock('../../services/leaveRequests', () => ({
  ...jest.requireActual('../../services/leaveRequests'),
  fetchLeaveRequests: jest.fn(),
  fetchLeavePolicy: jest.fn(),
  requestLeave: jest.fn(),
}));

import { DateButton } from '../../components/DateButton';
import { TimeButton } from '../../components/TimeButton';
import { ApiError } from '../../services/api';
import { fetchChildren } from '../../services/children';
import { fetchAbsenceReports, removeAbsenceReport, reportAbsence } from '../../services/absenceReports';
import { DEFAULT_LEAVE_POLICY, fetchLeavePolicy, fetchLeaveRequests, requestLeave } from '../../services/leaveRequests';
import { GuardianHomeScreen } from './GuardianHomeScreen';
import { LeaveRequestsScreen } from './LeaveRequestsScreen';

type Tree = TestRenderer.ReactTestRenderer;
type Instance = TestRenderer.ReactTestInstance;

const t = translatorFor('sv');

/** Ella's school is on 2099-01-01 and Liam's on 2000-01-01; Ella is the first, so the one chosen at first. */
const ELLA: ChildRow = { linkId: 'k1', id: 'c1', firstName: 'Ella', lastName: 'Svensson', isActive: true, schoolToday: '2099-01-01' };
const LIAM: ChildRow = { linkId: 'k2', id: 'c2', firstName: 'Liam', lastName: 'Svensson', isActive: true, schoolToday: '2000-01-01' };

const report = (id: string, studentId: string, date: string, reportedById = 'g1'): AbsenceReportRow => ({
  id,
  studentId,
  reportedById,
  date: `${date}T00:00:00.000Z`,
  startTime: null,
  endTime: null,
  type: 'SICK',
  note: null,
});

const isHost = (node: Instance): boolean => typeof node.type === 'string';
const isHostOf = (node: Instance, name: string): boolean => (node.type as unknown) === name;

function ancestors(node: Instance): Instance[] {
  const found: Instance[] = [];
  for (let parent = node.parent; parent; parent = parent.parent) found.push(parent);
  return found;
}

/** The text a host Text shows, as one string. */
const textOf = (node: Instance): string => [node.props.children].flat(Infinity).join('');

/** The one host Text that reads `text`. */
const textNode = (tree: Tree, text: string): Instance => tree.root.find((n) => isHostOf(n, 'Text') && textOf(n) === text);

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(Screen: React.ComponentType): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(<Screen />);
  });
  await settle();
  return tree;
}

/** Taps what holds the text `label`, as a finger would, and lets what it starts settle. */
async function press(tree: Tree, label: string): Promise<void> {
  const node = textNode(tree, label);
  const target = [node, ...ancestors(node)].find((n) => typeof n.props.onPress === 'function');
  if (!target) throw new Error(`nothing to press holds "${label}"`);
  await act(async () => {
    target.props.onPress();
  });
  await settle();
}

/** The field named `label`. */
const fieldOf = (tree: Tree, label: string): Instance =>
  tree.root.find((n) => isHostOf(n, 'TextInput') && n.props.accessibilityLabel === label);

async function type(tree: Tree, label: string, value: string): Promise<void> {
  await act(async () => {
    fieldOf(tree, label).props.onChangeText(value);
  });
}

/** What the field named `label` shows. */
const valueOf = (tree: Tree, label: string): unknown => fieldOf(tree, label).props.value;

/** The date field named `label`: tapped open and a day tapped (components/DateButton.test.tsx); here the day it hands the screen. */
const dayField = (tree: Tree, label: string): Instance => tree.root.find((n) => n.type === DateButton && n.props.label === label);
const dayOf = (tree: Tree, label: string): unknown => dayField(tree, label).props.value;
async function pick(tree: Tree, label: string, date: string): Promise<void> {
  await act(async () => {
    dayField(tree, label).props.onChange(date);
  });
}

let tree: Tree | null = null;

beforeEach(() => {
  jest.mocked(fetchChildren).mockResolvedValue([ELLA, LIAM]);
  jest.mocked(fetchAbsenceReports).mockResolvedValue([]);
  jest.mocked(fetchLeaveRequests).mockResolvedValue([]);
  jest.mocked(fetchLeavePolicy).mockResolvedValue(DEFAULT_LEAVE_POLICY);
  jest.mocked(reportAbsence).mockResolvedValue({ id: 'new', studentId: 'c1', date: '' });
  jest.mocked(requestLeave).mockResolvedValue({} as LeaveRequestRow);
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('GuardianHomeScreen', () => {
  const DATE = t('guardian.from');
  const UNTIL = t('guardian.until');

  describe('the day a report is for', () => {
    it("starts as the chosen child's school day, and follows the choice of child", async () => {
      tree = await render(GuardianHomeScreen);
      expect(dayOf(tree, DATE)).toBe('2099-01-01');
      await press(tree, 'Liam');
      expect(dayOf(tree, DATE)).toBe('2000-01-01');
      await press(tree, 'Ella');
      expect(dayOf(tree, DATE)).toBe('2099-01-01');
    });

    it("is sent to the gateway as the chosen child's school day", async () => {
      tree = await render(GuardianHomeScreen);
      await press(tree, 'Liam');
      await press(tree, t('guardian.submit'));
      expect(reportAbsence).toHaveBeenCalledTimes(1);
      expect(reportAbsence).toHaveBeenCalledWith({ studentId: 'c2', date: '2000-01-01', type: 'SICK' });
    });

    it('is the day the guardian picked, once they have picked one', async () => {
      tree = await render(GuardianHomeScreen);
      await pick(tree, DATE, '2099-02-03');
      expect(dayOf(tree, DATE)).toBe('2099-02-03');
      // The picked day stays when the child is changed: it is the guardian's, not the school's.
      await press(tree, 'Liam');
      expect(dayOf(tree, DATE)).toBe('2099-02-03');
      await press(tree, t('guardian.submit'));
      expect(reportAbsence).toHaveBeenCalledWith({ studentId: 'c2', date: '2099-02-03', type: 'SICK' });
    });

    it("is the phone's day only for a child whose gateway named no school day", async () => {
      // A gateway from before schoolToday: the field falls back to the phone's
      // calendar day, in the phone's zone. Only the clock is faked, so the
      // runner's own timers still run.
      jest.useFakeTimers({
        now: new Date(2026, 9, 19, 12, 0, 0),
        doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
      });
      jest.mocked(fetchChildren).mockResolvedValue([{ ...ELLA, schoolToday: undefined }]);
      tree = await render(GuardianHomeScreen);
      expect(dayOf(tree, DATE)).toBe('2026-10-19');
    });
  });

  describe("a report's offer to be taken back", () => {
    /** The date of each report that has a button to take it back, as the row shows it. */
    function withdrawableDates(root: Tree): string[] {
      const meta = /^(\d{4}-\d{2}-\d{2}) · /;
      const buttons = root.root.findAll((n) => isHost(n) && /^Ta bort anmälan för /.test(n.props.accessibilityLabel ?? ''));
      return buttons.map((button) => {
        const row = ancestors(button).find((a) => a.findAll((n) => isHostOf(n, 'Text') && meta.test(textOf(n))).length > 0)!;
        return meta.exec(textOf(row.find((n) => isHostOf(n, 'Text') && meta.test(textOf(n)))))![1]!;
      });
    }

    it("is decided by the day of the report's own child, whichever child is chosen, and by who made it", async () => {
      jest.mocked(fetchAbsenceReports).mockResolvedValue([
        // Ella's school is on 2099-01-01: the day before is past there, though it is still to come for the phone.
        report('r1', 'c1', '2098-12-31'),
        // Ella's own school day is not past.
        report('r2', 'c1', '2099-01-01'),
        // Liam's school is on 2000-01-01: the day itself, and the days after, are not past there, though they are for the phone.
        report('r3', 'c2', '2000-01-01'),
        report('r4', 'c2', '2000-01-03'),
        // The same days, made by another guardian of the family: not the guardian's to take back.
        report('r5', 'c2', '2000-01-04', 'g2'),
      ]);
      tree = await render(GuardianHomeScreen);
      // Ella is the child chosen, and her day is not the day of Liam's reports.
      expect(dayOf(tree, DATE)).toBe('2099-01-01');
      expect(withdrawableDates(tree)).toEqual(['2099-01-01', '2000-01-01', '2000-01-03']);
    });

    it('says which of two children with the same first and last name a report is about', async () => {
      jest.mocked(fetchChildren).mockResolvedValue([
        { ...ELLA, className: '7A' },
        { ...ELLA, linkId: 'k2', id: 'c2', className: '7B' },
      ]);
      jest.mocked(fetchAbsenceReports).mockResolvedValue([report('r1', 'c2', '2099-01-01')]);
      tree = await render(GuardianHomeScreen);
      const words = tree.root.findAll((n) => isHostOf(n, 'Text')).map(textOf);
      // Once as a chip of the form, once on the report.
      expect(words.filter((word) => word === 'Ella Svensson, 7B')).toHaveLength(2);
      expect(words.filter((word) => word === 'Ella Svensson, 7A')).toHaveLength(1);
      // The button, and the question before anything is taken back, say which child and day.
      const button = tree.root.find((n) => isHost(n) && n.props.accessibilityLabel === 'Ta bort anmälan för Ella Svensson, 7B, 1 januari 2099');
      await act(async () => [button, ...ancestors(button)].find((n) => typeof n.props.onPress === 'function')!.props.onPress());
      expect(Alert.alert).toHaveBeenLastCalledWith('Ta bort anmälan för Ella Svensson, 7B, 1 januari 2099?', t('guardian.deleteBody'), expect.anything());
      expect(removeAbsenceReport).not.toHaveBeenCalled();
    });

    it('asks about the row that was pressed, with its child and day, and not about the first', async () => {
      jest.mocked(fetchAbsenceReports).mockResolvedValue([report('r1', 'c1', '2099-01-02'), report('r2', 'c2', '2000-01-03')]);
      tree = await render(GuardianHomeScreen);
      const label = 'Ta bort anmälan för Liam Svensson, 3 januari 2000';
      const button = tree.root.find((n) => isHost(n) && n.props.accessibilityLabel === label);
      await act(async () => [button, ...ancestors(button)].find((n) => typeof n.props.onPress === 'function')!.props.onPress());
      expect(Alert.alert).toHaveBeenLastCalledWith(`${label}?`, t('guardian.deleteBody'), expect.anything());
      expect(removeAbsenceReport).not.toHaveBeenCalled();
    });

    it("follows the gateway's removable over the day when it has said one, whichever way it points", async () => {
      // The rows above carry no removable, which is a gateway from before the
      // field. A gateway that has it answers with the withdrawal's own rule, in
      // the school's day, and the screen takes its word and not the phone's
      // reckoning of the same rule.
      jest.mocked(fetchAbsenceReports).mockResolvedValue([
        // The guardian's own and still to come in Liam's school's day, but the gateway says no: not offered.
        { ...report('r1', 'c2', '2000-01-03'), removable: false },
        // Long past in Liam's school's day, but the gateway says yes: offered.
        { ...report('r2', 'c2', '1999-12-31'), removable: true },
      ]);
      tree = await render(GuardianHomeScreen);
      expect(withdrawableDates(tree)).toEqual(['1999-12-31']);
    });

    it('says why a report in another’s name has no button, without saying whose it is', async () => {
      jest.mocked(fetchAbsenceReports).mockResolvedValue([
        { ...report('r1', 'c2', '2099-01-03'), removable: false, byOther: true },
        { ...report('r2', 'c2', '2099-01-04'), removable: false },
        { ...report('r3', 'c2', '2099-01-05'), removable: true, byOther: true },
      ]);
      tree = await render(GuardianHomeScreen);
      const said = tree.root.findAll((n) => isHost(n) && [n.props.children].flat().join('') === t('guardian.reportedByOther'));
      expect(said).toHaveLength(1);
    });
  });

  describe('a report of several days, or of part of one (A1)', () => {
    const FIRST = t('guardian.from');
    const UNTIL = t('guardian.until');
    const timeField = (root: Tree, label: string): Instance => root.root.find((n) => n.type === TimeButton && n.props.label === label);
    const timeFields = (root: Tree): number => root.root.findAll((n) => n.type === TimeButton).length;
    const set = async (root: Tree, label: string, value: string): Promise<void> => {
      await act(async () => {
        timeField(root, label).props.onChange(value);
      });
    };

    it('is one whole day until something else is chosen', async () => {
      tree = await render(GuardianHomeScreen);
      expect([dayOf(tree, FIRST), dayOf(tree, UNTIL)]).toEqual(['2099-01-01', '2099-01-01']);
      expect([dayField(tree, FIRST).props.min, dayField(tree, UNTIL).props.min]).toEqual(['2099-01-01', '2099-01-01']);
      expect(timeFields(tree)).toBe(0);
    });

    it('sends the times of a part of a day, and refuses ones that run backwards without asking the gateway', async () => {
      tree = await render(GuardianHomeScreen);
      await press(tree, t('guardian.partOfDay'));
      expect(timeFields(tree)).toBe(2);
      await set(tree, t('guardian.fromTime'), '13:00');
      await press(tree, t('guardian.submit'));
      expect(reportAbsence).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t('guardian.timesBackwards'));

      await set(tree, t('guardian.toTime'), '14:30');
      await press(tree, t('guardian.submit'));
      expect(reportAbsence).toHaveBeenLastCalledWith({ studentId: 'c1', date: '2099-01-01', type: 'SICK', startTime: '13:00', endTime: '14:30' });
    });

    it('sends endDate and no times for several days, says what was written, and goes back to one day', async () => {
      tree = await render(GuardianHomeScreen);
      await press(tree, t('guardian.partOfDay'));
      await pick(tree, UNTIL, '2099-01-07');
      expect(timeFields(tree)).toBe(0);
      expect(textNode(tree, t('guardian.severalDays'))).toBeTruthy();

      jest.mocked(reportAbsence).mockResolvedValue({ id: 'n', studentId: 'c1', date: '', dates: ['2099-01-01', '2099-01-02', '2099-01-05'], alreadyReported: ['2099-01-06'] });
      await press(tree, t('guardian.submit'));
      expect(reportAbsence).toHaveBeenLastCalledWith({ studentId: 'c1', date: '2099-01-01', type: 'SICK', endDate: '2099-01-07' });
      expect(Alert.alert).toHaveBeenLastCalledWith(
        t('guardian.alertTitle'),
        `${t('guardian.reportedDays', { count: 3 })} ${t('guardian.alreadyReported', { count: 1 })}`,
      );
      expect(dayOf(tree, UNTIL)).toBe('2099-01-01');
    });

    it('refuses a part of a day that ends when it starts', async () => {
      tree = await render(GuardianHomeScreen);
      await press(tree, t('guardian.partOfDay'));
      await set(tree, t('guardian.toTime'), '08:00');
      await press(tree, t('guardian.submit'));
      expect(reportAbsence).not.toHaveBeenCalled();
    });

    it('offers no last day before the first one picked', async () => {
      tree = await render(GuardianHomeScreen);
      await pick(tree, FIRST, '2099-03-02');
      expect(dayField(tree, UNTIL).props.min).toBe('2099-03-02');
    });

    it('starts on the child who can be reported for, and has a line and no form for the one of age', async () => {
      jest.mocked(fetchChildren).mockResolvedValue([{ ...ELLA, ofAge: true }, LIAM]);
      tree = await render(GuardianHomeScreen);
      await press(tree, t('guardian.submit'));
      expect(reportAbsence).toHaveBeenLastCalledWith(expect.objectContaining({ studentId: LIAM.id }));
      await press(tree, 'Ella');
      expect(textNode(tree, t('guardian.childOfAge', { name: 'Ella' }))).toBeTruthy();
      expect(tree.root.findAll((n) => isHostOf(n, 'Text') && textOf(n) === t('guardian.submit'))).toHaveLength(0);
    });

    it('reads the children again when the gateway says that the child has come of age', async () => {
      jest.mocked(reportAbsence).mockRejectedValue(new ApiError(403, 'refused', 'ABSENCE_PUPIL_IS_OF_AGE'));
      tree = await render(GuardianHomeScreen);
      jest.mocked(fetchChildren).mockResolvedValue([{ ...ELLA, ofAge: true }, LIAM]);
      await press(tree, t('guardian.submit'));
      expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t('guardian.childCameOfAge'), undefined);
      expect(textNode(tree, t('guardian.childOfAge', { name: 'Ella' }))).toBeTruthy();
    });

    it('takes the last day along when the first is moved past it', async () => {
      tree = await render(GuardianHomeScreen);
      await pick(tree, UNTIL, '2099-01-07');
      await pick(tree, FIRST, '2099-02-02');
      expect(dayOf(tree, UNTIL)).toBe('2099-02-02');
    });

    it('forgets a last day the first is moved past, so it does not come back with the first', async () => {
      tree = await render(GuardianHomeScreen);
      await pick(tree, UNTIL, '2099-01-07');
      await pick(tree, FIRST, '2099-02-02');
      await pick(tree, FIRST, '2099-01-01');
      expect(dayOf(tree, UNTIL)).toBe('2099-01-01');
      await press(tree, t('guardian.submit'));
      expect(reportAbsence).toHaveBeenLastCalledWith({ studentId: 'c1', date: '2099-01-01', type: 'SICK' });
    });

    it('says the limit, leads to the leave tab, and offers the way again when the gateway refuses the span', async () => {
      tree = await render(GuardianHomeScreen);
      expect(textNode(tree, t('guardian.spanHint'))).toBeTruthy();
      await press(tree, t('guardian.applyLeave'));
      expect(mockPush).toHaveBeenLastCalledWith('/(guardian)/leave');

      mockPush.mockClear();
      jest.mocked(reportAbsence).mockRejectedValue(new ApiError(400, 'refused', 'ABSENCE_REPORT_TOO_LONG', { max: 5 }));
      await pick(tree, UNTIL, '2099-01-20');
      await press(tree, t('guardian.submit'));
      const [title, message, buttons] = jest.mocked(Alert.alert).mock.lastCall!;
      expect([title, message]).toEqual([t('guardian.alertTitle'), t('guardian.tooLong')]);
      expect(buttons?.map((button) => button.text)).toEqual([t('picker.close'), t('guardian.applyLeave')]);
      await act(async () => buttons![1]!.onPress!());
      expect(mockPush).toHaveBeenLastCalledWith('/(guardian)/leave');
    });

    it.each([
      ['ABSENCE_REPORT_NO_SCHOOL_DAY', 'guardian.noSchoolDay'],
      ['ABSENCE_ALREADY_REPORTED', 'guardian.alreadyAll'],
      [undefined, 'guardian.reportFailed'],
    ] as const)('says %s in the reader’s words, with no button of its own', async (code, key) => {
      jest.mocked(reportAbsence).mockRejectedValue(new ApiError(409, 'refused', code));
      tree = await render(GuardianHomeScreen);
      await press(tree, t('guardian.submit'));
      expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t(key), undefined);
    });

    it('goes to the school’s new today when the gateway says the day has passed, and says to send again', async () => {
      jest.mocked(reportAbsence).mockRejectedValueOnce(new ApiError(400, 'refused', 'ABSENCE_REPORT_PAST'));
      tree = await render(GuardianHomeScreen);
      await pick(tree, DATE, '2099-01-01');
      // The school has moved on a day since the screen was drawn.
      jest.mocked(fetchChildren).mockResolvedValue([{ ...ELLA, schoolToday: '2099-01-02' }, LIAM]);
      await press(tree, t('guardian.submit'));
      expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t('guardian.passedDayReset'), undefined);
      expect(dayOf(tree, DATE)).toBe('2099-01-02');
      await press(tree, t('guardian.submit'));
      expect(reportAbsence).toHaveBeenLastCalledWith({ studentId: 'c1', date: '2099-01-02', type: 'SICK' });
    });

    it('keeps the day, and says it has passed, when the children cannot be read again', async () => {
      jest.mocked(reportAbsence).mockRejectedValue(new ApiError(400, 'refused', 'ABSENCE_REPORT_PAST'));
      tree = await render(GuardianHomeScreen);
      await pick(tree, DATE, '2099-02-03');
      jest.mocked(fetchChildren).mockRejectedValue(new Error('offline'));
      await press(tree, t('guardian.submit'));
      expect(Alert.alert).toHaveBeenLastCalledWith(t('guardian.alertTitle'), t('guardian.passedDay'), undefined);
      expect(dayOf(tree, DATE)).toBe('2099-02-03');
    });

    it('offers a child of age no form and no way to the leave form from here', async () => {
      jest.mocked(fetchChildren).mockResolvedValue([{ ...ELLA, ofAge: true }]);
      tree = await render(GuardianHomeScreen);
      expect(textNode(tree, t('guardian.childOfAge', { name: 'Ella' }))).toBeTruthy();
      expect(tree.root.findAll((n) => isHostOf(n, 'Text') && textOf(n) === t('guardian.submit'))).toHaveLength(0);
      expect(tree.root.findAll((n) => isHostOf(n, 'Text') && textOf(n) === t('guardian.applyLeave'))).toHaveLength(0);
    });
  });
});

describe('LeaveRequestsScreen', () => {
  const FROM = t('leave.from');
  const TO = t('leave.to');
  const REASON = t('leave.reason');

  it("starts both days as the chosen child's school day, and follows the choice of child", async () => {
    tree = await render(LeaveRequestsScreen);
    expect([dayOf(tree, FROM), dayOf(tree, TO)]).toEqual(['2099-01-01', '2099-01-01']);
    await press(tree, 'Liam');
    expect([dayOf(tree, FROM), dayOf(tree, TO)]).toEqual(['2000-01-01', '2000-01-01']);
    await press(tree, 'Ella');
    expect([dayOf(tree, FROM), dayOf(tree, TO)]).toEqual(['2099-01-01', '2099-01-01']);
  });

  it("sends the school's day for each day the guardian did not pick, and the day picked for the one they did", async () => {
    tree = await render(LeaveRequestsScreen);
    await press(tree, 'Liam');
    await type(tree, REASON, 'Resa');
    await press(tree, t('leave.submit'));
    expect(requestLeave).toHaveBeenLastCalledWith({ studentId: 'c2', startDate: '2000-01-01', endDate: '2000-01-01', reason: 'Resa' });

    // A first day past the last takes the last with it: no request ends before it starts.
    await pick(tree, FROM, '2000-02-01');
    expect([dayOf(tree, FROM), dayOf(tree, TO)]).toEqual(['2000-02-01', '2000-02-01']);
    await pick(tree, TO, '2000-02-09');
    expect([dayOf(tree, FROM), dayOf(tree, TO)]).toEqual(['2000-02-01', '2000-02-09']);
    await type(tree, REASON, 'Resa');
    await press(tree, t('leave.submit'));
    expect(requestLeave).toHaveBeenLastCalledWith({ studentId: 'c2', startDate: '2000-02-01', endDate: '2000-02-09', reason: 'Resa' });
  });

  it('forgets a last day the first is moved past, so it does not come back with the first', async () => {
    tree = await render(LeaveRequestsScreen);
    await pick(tree, TO, '2099-01-05');
    await pick(tree, FROM, '2099-03-06');
    await pick(tree, FROM, '2099-01-01');
    expect([dayOf(tree, FROM), dayOf(tree, TO)]).toEqual(['2099-01-01', '2099-01-01']);
  });

  it("offers no first day before the child's today, and no last day before the first", async () => {
    tree = await render(LeaveRequestsScreen);
    expect([dayField(tree, FROM).props.min, dayField(tree, TO).props.min]).toEqual(['2099-01-01', '2099-01-01']);
    await pick(tree, FROM, '2099-03-02');
    expect([dayField(tree, FROM).props.min, dayField(tree, TO).props.min]).toEqual(['2099-01-01', '2099-03-02']);
  });

  it("starts at the phone's day only for a child whose gateway named no school day", async () => {
    jest.useFakeTimers({
      now: new Date(2026, 9, 19, 12, 0, 0),
      doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    });
    jest.mocked(fetchChildren).mockResolvedValue([{ ...ELLA, schoolToday: undefined }]);
    tree = await render(LeaveRequestsScreen);
    expect([dayOf(tree, FROM), dayOf(tree, TO)]).toEqual(['2026-10-19', '2026-10-19']);
  });
});
