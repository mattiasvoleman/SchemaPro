/**
 * The teacher's schedule when a rastvaktspass is among the lessons.
 *
 * The passes come from the gateway beside the lessons, which the screen reads
 * from Supabase itself, and each can fail without the other: a pass read that
 * fails says so and costs the schedule none of its lessons, and a schedule
 * that is empty is only empty when it has no pass either. Two places turn on
 * that and nothing else drew them: the condition that gives the list its
 * empty state (rows and passes both none), and the line that says the passes
 * could not be read (passesFailed, kept quiet while the lessons' own error is
 * shown). The screen is rendered whole here with both reads replaced, so what
 * is pinned is what a teacher sees.
 */
import React from 'react';
import { RefreshControl, StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import type { WeekPass } from '../../services/supervisionWeek';

let mockLessonRows: unknown[] = [];
let mockLessonError: { message: string } | null = null;
/** Answers held back, in the order the lessons are asked for: a read with none gets the rows above at once. */
let mockHeldLessons: Promise<{ data: unknown; error: unknown }>[] = [];
let mockGroups: { id: string; name: string }[] = [];
let mockGroupError: { message: string } | null = null;
/** The ids the group read asked about, one entry a read. */
const mockGroupAsked: string[][] = [];
/** The meta of the notice a screen opened by one reads, and the days each lesson read asked for. */
let mockNoticeMeta: Record<string, unknown> | null = null;
const mockAsked: string[] = [];
/** The columns each read asked for. */
const mockSelected: string[] = [];

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
const mockPush = jest.fn();
let mockParams: { notice?: string } = {};
const mockSetParams = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), setParams: mockSetParams }),
  useLocalSearchParams: () => mockParams,
  // As a focused tab: the count of open lessons is read when the schedule is seen.
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(effect, [effect]);
  },
}));
jest.mock('../../services/openLessons', () => ({ fetchOpenLessons: jest.fn(async () => null) }));
jest.mock('../../services/callHome', () => ({ ...jest.requireActual('../../services/callHome'), fetchMentees: jest.fn() }));
jest.mock('../../services/queuedRegisters', () => ({ queuedLessonIds: jest.fn(async () => new Set<string>()) }));
let mockWho = { role: 'TEACHER', teaches: false };
jest.mock('../../context/AuthContext', () => {
  // One object per person, so that a render does not reload the screen without end.
  const values = new Map<string, unknown>();
  return {
    useAuth: () => {
      const key = JSON.stringify(mockWho);
      if (!values.has(key)) values.set(key, { authState: { isAuthenticated: true, teacherId: 't1', ...mockWho }, isLoading: false });
      return values.get(key);
    },
  };
});
jest.mock('../../context/LocaleContext', () => {
  // One object, built in the factory: a new t per render would reload the screen without end.
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../context/SyncContext', () => {
  const value = { setActiveLesson: jest.fn() };
  return { useSync: () => value };
});
jest.mock('../../services/roster', () => ({ openLessonForAttendance: jest.fn() }));
// The lessons, as PostgREST answers them: the query is awaited at its last step.
jest.mock('../../services/supabase', () => {
  const answering = (answer: () => unknown) => {
    const query: Record<string, unknown> = { then: (resolve: (value: unknown) => unknown) => resolve(answer()) };
    query.select = (columns: string) => {
      mockSelected.push(columns);
      return query;
    };
    query.eq = () => query;
    for (const step of ['gte', 'lte']) {
      query[step] = (_column: string, day: string) => {
        mockAsked.push(`${step} ${day}`);
        return query;
      };
    }
    query.maybeSingle = () => Promise.resolve({ data: { meta: mockNoticeMeta }, error: null });
    query.in = (_column: string, ids: string[]) => {
      mockGroupAsked.push(ids);
      return query;
    };
    return query;
  };
  const lessons = answering(() => mockHeldLessons.shift() ?? (mockLessonError ? { data: null, error: mockLessonError } : { data: mockLessonRows, error: null }));
  const groups = answering(() => (mockGroupError ? { data: null, error: mockGroupError } : { data: mockGroups, error: null }));
  const notices = answering(() => ({ data: null, error: null }));
  return { getSupabase: () => ({ from: (table: string) => (table === 'StudentGroups' ? groups : table === 'Notifications' ? notices : lessons) }) };
});
// passCardsOf is the real one: the cards the screen draws are the service's.
jest.mock('../../services/supervisionWeek', () => ({
  ...jest.requireActual('../../services/supervisionWeek'),
  fetchSupervisionWeek: jest.fn(),
}));

jest.mock('../../services/schoolMenu', () => ({
  ...jest.requireActual('../../services/schoolMenu'),
  fetchSchoolMenu: jest.fn(async () => ({ days: [] })),
}));

import { fetchSupervisionWeek } from '../../services/supervisionWeek';
import { fetchOpenLessons, type OpenLesson } from '../../services/openLessons';
import { fetchMentees } from '../../services/callHome';
import { queuedLessonIds } from '../../services/queuedRegisters';
import { ApiError } from '../../services/api';
import { fetchSchoolMenu } from '../../services/schoolMenu';
import { shiftDate } from '../../i18n/format';
import { ScheduleScreen } from './ScheduleScreen';
import { formatDayHeading } from '../../i18n/format';

type Tree = TestRenderer.ReactTestRenderer;
type Instance = TestRenderer.ReactTestInstance;

const t = translatorFor('sv');

const LESSON = {
  lesson: {
    id: 'a',
    date: '2026-10-19',
    startsAt: '2026-10-19T08:10:00+00:00',
    endsAt: '2026-10-19T09:00:00+00:00',
    status: 'SCHEDULED',
    subject: { name: 'Svenska' },
    room: { name: 'A1' },
  },
};

const PASS: WeekPass = {
  kind: 'OWN',
  shiftId: 's1',
  date: '2026-10-19',
  startsAt: '2026-10-19T09:00:00Z',
  endsAt: '2026-10-19T09:20:00Z',
  areaName: 'Skolgården',
  siteName: 'Norra',
  handover: null,
};

const PASS_TITLE = `${t('schedule.passTitle')}  ·  Skolgården`;

const isHostOf = (node: Instance, name: string): boolean => (node.type as unknown) === name;
const textOf = (node: Instance): string => [node.props.children].flat(Infinity).join('');
const hasText = (tree: Tree, text: string): boolean => tree.root.findAll((n) => isHostOf(n, 'Text') && textOf(n) === text).length > 0;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(<ScheduleScreen />);
  });
  await settle();
  return tree;
}

/** A pull to refresh, as the list's RefreshControl hands it on. */
async function refresh(tree: Tree): Promise<void> {
  await act(async () => {
    tree.root.findByType(RefreshControl).props.onRefresh();
  });
  await settle();
}

/** The list's own style, flattened: the outermost node that is given sections. */
function listStyle(tree: Tree): Record<string, unknown> {
  const list = tree.root.findAll((n) => n.props.sections !== undefined && typeof n.props.renderItem === 'function')[0]!;
  return (StyleSheet.flatten(list.props.contentContainerStyle) as Record<string, unknown> | undefined) ?? {};
}

let tree: Tree | null = null;

// The first render of the screen is the one that loads React Native's list
// stack (SectionList, VirtualizedList, the touchables: its index requires them
// on first use), and on a cold transform cache that took 2.2 s here and more
// than a test's 5 s on a CI runner. A test that times out is not stopped: its
// body goes on into the next, which then draws a second tree inside its act()
// (the "overlapping act()" the first run of this file gave in CI), and into
// the environment's teardown. So the load is done once, before the tests,
// with an allowance of its own, with a lesson and a pass so that both cards
// are drawn; the tests are then measured on what they do.
beforeAll(async () => {
  mockLessonRows = [LESSON];
  jest.mocked(fetchSupervisionWeek).mockResolvedValue([PASS]);
  const warmed = await render();
  await act(async () => warmed.unmount());
}, 60_000);

beforeEach(() => {
  mockLessonRows = [];
  mockLessonError = null;
  mockGroups = [];
  mockGroupError = null;
  mockGroupAsked.length = 0;
  jest.mocked(fetchSupervisionWeek).mockResolvedValue([]);
  jest.mocked(fetchOpenLessons).mockReset().mockResolvedValue({ openAfterDays: 2, open: [] });
  jest.mocked(queuedLessonIds).mockReset().mockResolvedValue(new Set<string>());
  jest.mocked(fetchSchoolMenu).mockResolvedValue({ days: [] });
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
});

describe('ScheduleScreen', () => {
  describe('the lessons waiting for their register', () => {
    afterEach(() => {
      mockWho = { role: 'TEACHER', teaches: false };
    });

    const open = (count: number) => ({ openAfterDays: 2, open: Array.from({ length: count }, (_, index) => ({ lessonId: `l${index}` }) as OpenLesson) });

    it.each([
      [1, '1 lektion saknar närvaro'],
      [3, '3 lektioner saknar närvaro'],
    ])('says how many there are (%i) and opens the list', async (count, words) => {
      jest.mocked(fetchOpenLessons).mockResolvedValue(open(count));
      tree = await render();

      expect(hasText(tree, words)).toBe(true);
      const row = tree.root.find(
        (n) => typeof n.props.onPress === 'function' && n.findAll((m) => isHostOf(m, 'Text') && textOf(m) === words).length > 0 && !isHostOf(n, 'View'),
      );
      await act(async () => row.props.onPress());
      expect(mockPush).toHaveBeenCalledWith('/(app)/open-lessons');
    });

    it.each([
      ['there are none', { openAfterDays: 2, open: [] }],
      ['the gateway has no such list', null],
    ])('says nothing where %s', async (_when, answer) => {
      jest.mocked(fetchOpenLessons).mockResolvedValue(answer);
      tree = await render();

      expect(hasText(tree, t('openLessons.row', { count: 0 }))).toBe(false);
      expect(hasText(tree, t('openLessons.loadFailed'))).toBe(false);
    });

    it('says that they could not be read, beside the lessons, and reads again on the button', async () => {
      mockLessonRows = [LESSON];
      jest.mocked(fetchOpenLessons).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(open(2));
      tree = await render();

      expect(hasText(tree, t('openLessons.loadFailed'))).toBe(true);
      expect(hasText(tree, 'Svenska')).toBe(true);

      const retry = tree.root.find(
        (n) => typeof n.props.onPress === 'function' && n.findAll((m) => isHostOf(m, 'Text') && textOf(m) === t('openLessons.retry')).length > 0 && !isHostOf(n, 'View'),
      );
      await act(async () => retry.props.onPress());
      await settle();
      expect(hasText(tree, '2 lektioner saknar närvaro')).toBe(true);
    });

    it('does not count a lesson whose register waits on this phone', async () => {
      jest.mocked(fetchOpenLessons).mockResolvedValue(open(3));
      jest.mocked(queuedLessonIds).mockResolvedValue(new Set(['l1']));
      tree = await render();

      expect(queuedLessonIds).toHaveBeenCalledWith('t1');
      expect(hasText(tree, '2 lektioner saknar närvaro')).toBe(true);
    });

    it('reads the count again on a pull', async () => {
      tree = await render();
      jest.mocked(fetchOpenLessons).mockResolvedValue(open(1));

      await refresh(tree);

      expect(hasText(tree, '1 lektion saknar närvaro')).toBe(true);
    });

    it('is not asked for an administrator who does not teach', async () => {
      mockWho = { role: 'SCHOOL_ADMIN', teaches: false };
      tree = await render();

      expect(fetchOpenLessons).not.toHaveBeenCalled();
    });
  });

  describe('the row to the mentor class', () => {
    const TITLE = t('mentorClass.title');

    afterEach(() => {
      mockWho = { role: 'TEACHER', teaches: false };
    });

    it.each([
      ['a teacher', 'TEACHER', false, true],
      ['an administrator who teaches', 'SCHOOL_ADMIN', true, true],
      ['an administrator who does not', 'SCHOOL_ADMIN', false, false],
    ])('for %s', async (_name, role, teaches, offered) => {
      mockWho = { role, teaches };
      tree = await render();
      expect(hasText(tree, TITLE)).toBe(offered);
    });

    it('opens the list, and the schedule itself asks for no pupil of it', async () => {
      tree = await render();
      await refresh(tree);
      expect(fetchMentees).not.toHaveBeenCalled();
      const row = tree.root.find(
        (n) => typeof n.props.onPress === 'function' && n.findAll((m) => isHostOf(m, 'Text') && textOf(m) === TITLE).length > 0 && !isHostOf(n, 'View'),
      );
      await act(async () => row.props.onPress());
      expect(mockPush).toHaveBeenCalledWith('/(app)/mentor-class');
    });
  });

  describe('the entry to one’s own absence', () => {
    afterEach(() => {
      mockWho = { role: 'TEACHER', teaches: false };
    });

    it.each([
      ['a teacher', 'TEACHER', false, true],
      ['an administrator who teaches', 'SCHOOL_ADMIN', true, true],
      ['an administrator who does not', 'SCHOOL_ADMIN', false, false],
    ])('for %s', async (_name, role, teaches, offered) => {
      mockWho = { role, teaches };
      tree = await render();
      expect(hasText(tree, t('absence.entry'))).toBe(offered);
    });

    it('opens the screen', async () => {
      tree = await render();
      const entry = tree.root.find(
        (n) => typeof n.props.onPress === 'function' && n.findAll((m) => isHostOf(m, 'Text') && textOf(m) === t('absence.entry')).length > 0 && !isHostOf(n, 'View'),
      );
      await act(async () => entry.props.onPress());
      expect(mockPush).toHaveBeenCalledWith('/(app)/absence');
    });
  });

  describe('the list is empty only when it has neither a lesson nor a pass', () => {
    it.each([
      ['no lesson and no pass', [], [], true],
      ['a pass and no lesson', [], [PASS], false],
      ['a lesson and no pass', [LESSON], [], false],
      ['a lesson and a pass', [LESSON], [PASS], false],
    ] as const)('with %s', async (_name, lessons, passes, empty) => {
      mockLessonRows = [...lessons];
      jest.mocked(fetchSupervisionWeek).mockResolvedValue([...passes]);
      tree = await render();
      // The empty state fills the screen to centre its sentence; a list does not.
      expect(hasText(tree, t('schedule.emptyTitle'))).toBe(empty);
      expect(listStyle(tree).flexGrow).toBe(empty ? 1 : undefined);
      expect(hasText(tree, 'Svenska')).toBe(lessons.length > 0);
      expect(hasText(tree, PASS_TITLE)).toBe(passes.length > 0);
    });
  });

  describe('a pass read that fails', () => {
    const FAILED = t('schedule.passesError');

    it('says so, and costs the schedule none of its lessons', async () => {
      mockLessonRows = [LESSON];
      jest.mocked(fetchSupervisionWeek).mockRejectedValue(new Error('offline'));
      tree = await render();
      expect(hasText(tree, FAILED)).toBe(true);
      expect(hasText(tree, 'Svenska')).toBe(true);
    });

    it('says nothing when the passes were read', async () => {
      mockLessonRows = [LESSON];
      jest.mocked(fetchSupervisionWeek).mockResolvedValue([PASS]);
      tree = await render();
      expect(hasText(tree, FAILED)).toBe(false);
      expect(hasText(tree, PASS_TITLE)).toBe(true);
    });

    it("leaves the lessons' own error to say it, when both reads failed", async () => {
      mockLessonError = { message: 'permission denied' };
      jest.mocked(fetchSupervisionWeek).mockRejectedValue(new Error('offline'));
      tree = await render();
      expect(hasText(tree, t('schedule.loadError'))).toBe(true);
      expect(hasText(tree, FAILED)).toBe(false);
    });

    it('drops the passes it had when a refresh fails, and says nothing again once the next read arrives', async () => {
      mockLessonRows = [LESSON];
      jest.mocked(fetchSupervisionWeek).mockResolvedValue([PASS]);
      tree = await render();
      expect(hasText(tree, PASS_TITLE)).toBe(true);
      expect(hasText(tree, FAILED)).toBe(false);

      jest.mocked(fetchSupervisionWeek).mockRejectedValueOnce(new Error('offline'));
      await refresh(tree);
      // Passes that may be a week old are not shown beside a line that says they could not be read.
      expect(hasText(tree, PASS_TITLE)).toBe(false);
      expect(hasText(tree, FAILED)).toBe(true);
      expect(hasText(tree, 'Svenska')).toBe(true);

      await refresh(tree);
      expect(hasText(tree, FAILED)).toBe(false);
      expect(hasText(tree, PASS_TITLE)).toBe(true);
    });
  });

  describe('a lesson names its class or group, and says when the teacher holds it as a substitute', () => {
    const lessonOf = (id: string, role: string, studentGroupId: string | null, subject: string) => ({
      role,
      lesson: { ...LESSON.lesson, id, studentGroupId, subject: { name: subject } },
    });
    const cardOf = (label: string): Instance => tree!.root.find((n) => isHostOf(n, 'View') && n.props.accessibilityLabel === label);
    const textsIn = (node: Instance): string[] => node.findAll((n) => isHostOf(n, 'Text')).map(textOf);

    it('draws the group beside the room, and the word on a lesson held for another', async () => {
      mockLessonRows = [lessonOf('a', 'SUBSTITUTE', 'g1', 'Svenska'), lessonOf('b', 'LEAD', 'g2', 'Matematik')];
      mockGroups = [
        { id: 'g1', name: '7A' },
        { id: 'g2', name: 'Franska 7' },
      ];
      tree = await render();
      // Both ids, in one read.
      expect(mockGroupAsked).toEqual([['g1', 'g2']]);
      const covered = cardOf(`${t('schedule.openA11y', { subject: 'Svenska' })}, 7A, ${t('schedule.substitute')}`);
      expect(textsIn(covered)).toContain('7A  ·  A1');
      expect(textsIn(covered)).toContain(t('schedule.substitute'));
      const own = cardOf(`${t('schedule.openA11y', { subject: 'Matematik' })}, Franska 7`);
      expect(textsIn(own)).toContain('Franska 7  ·  A1');
      expect(textsIn(own)).not.toContain(t('schedule.substitute'));
    });

    // A lesson reaches Rooms by more than one key (the room it is in, the room it was moved from): PostgREST refuses an embed that does not name one.
    it('names the key the room is read by', async () => {
      mockSelected.length = 0;
      mockLessonRows = [lessonOf('a', 'LEAD', null, 'Svenska')];
      tree = await render();
      expect(mockSelected.join('\n')).toContain('room:Rooms!CalendarLessons_roomId_schoolId_fkey(name)');
      expect(mockSelected.join('\n')).not.toMatch(/Rooms\(/);
    });

    it('says on a moved lesson where it stood, on the card and aloud', async () => {
      const moved = lessonOf('a', 'LEAD', null, 'Svenska');
      mockLessonRows = [
        { ...moved, lesson: { ...moved.lesson, movedFromDate: '2026-10-16', movedFromStartsAt: '2026-10-16T10:15:00+00:00' } },
        lessonOf('b', 'LEAD', null, 'Matematik'),
      ];
      tree = await render();
      const words = t('marks.movedFrom', { when: 'fre 16 okt 10:15' });
      const marked = cardOf(`${t('schedule.openA11y', { subject: 'Svenska' })}, ${words}`);
      expect(textsIn(marked)).toContain(words);
      expect(textsIn(cardOf(t('schedule.openA11y', { subject: 'Matematik' })))).not.toContain(words);
    });

    it('says a lesson has a new room, beside a move where there is one, on the card and aloud', async () => {
      const both = lessonOf('a', 'LEAD', null, 'Svenska');
      const room = lessonOf('b', 'LEAD', null, 'Matematik');
      const same = lessonOf('c', 'LEAD', null, 'Engelska');
      const cancelled = lessonOf('d', 'LEAD', null, 'Idrott');
      const roomless = lessonOf('e', 'LEAD', null, 'Slöjd');
      const other = { roomId: 'r-2', roomChangedFromId: 'r-1' };
      mockLessonRows = [
        { ...both, lesson: { ...both.lesson, ...other, movedFromDate: '2026-10-16', movedFromStartsAt: '2026-10-16T10:15:00+00:00' } },
        { ...room, lesson: { ...room.lesson, ...other } },
        { ...same, lesson: { ...same.lesson, roomId: 'r-1', roomChangedFromId: 'r-1' } },
        { ...cancelled, lesson: { ...cancelled.lesson, ...other, status: 'CANCELLED' } },
        { ...roomless, lesson: { ...roomless.lesson, roomId: null, roomChangedFromId: 'r-1' } },
      ];
      tree = await render();
      const newRoom = t('marks.newRoom');
      const moved = t('marks.movedFrom', { when: 'fre 16 okt 10:15' });
      expect(textsIn(cardOf(`${t('schedule.openA11y', { subject: 'Svenska' })}, ${moved}, ${newRoom}`))).toContain(`${moved} · ${newRoom}`);
      expect(textsIn(cardOf(`${t('schedule.openA11y', { subject: 'Matematik' })}, ${newRoom}`))).toContain(newRoom);
      expect(textsIn(cardOf(t('schedule.openA11y', { subject: 'Engelska' })))).not.toContain(newRoom);
      for (const subject of ['Idrott', 'Slöjd']) {
        const cards = tree!.root.findAll((n) => isHostOf(n, 'View') && String(n.props.accessibilityLabel ?? '').includes(subject));
        expect(cards.length).toBeGreaterThan(0);
        for (const card of cards) expect([card.props.accessibilityLabel, ...textsIn(card)].join(' ')).not.toContain(newRoom);
      }
    });

    it('reads the two rooms the word "Ny sal" is said from', async () => {
      tree = await render();
      expect(mockSelected.find((text) => text.includes('CalendarLessons'))).toContain('roomId, roomChangedFromId');
    });

    it('says nothing of a move on a cancelled lesson', async () => {
      const moved = lessonOf('a', 'LEAD', null, 'Svenska');
      mockLessonRows = [
        {
          ...moved,
          lesson: { ...moved.lesson, status: 'CANCELLED', movedFromDate: '2026-10-16', movedFromStartsAt: '2026-10-16T10:15:00+00:00' },
        },
      ];
      tree = await render();
      const card = cardOf(`Svenska, ${t('common.cancelled')}`);
      expect(textsIn(card).join(' ')).not.toContain('Flyttad');
    });

    it('keeps the lessons when the names cannot be read', async () => {
      mockLessonRows = [lessonOf('a', 'LEAD', 'g1', 'Svenska')];
      mockGroupError = { message: 'offline' };
      tree = await render();
      expect(hasText(tree, 'Svenska')).toBe(true);
      expect(hasText(tree, 'A1')).toBe(true);
      expect(hasText(tree, t('schedule.loadError'))).toBe(false);
    });

    it('asks for no names when no lesson has a group', async () => {
      mockLessonRows = [lessonOf('a', 'LEAD', null, 'Svenska')];
      tree = await render();
      expect(mockGroupAsked).toEqual([]);
      expect(hasText(tree, 'Svenska')).toBe(true);
    });
  });
});

describe('the school’s menu in the teacher’s schedule', () => {
  const MONDAY = { date: '2026-10-19', text: 'Köttbullar\nPotatis' };
  const menu = jest.mocked(fetchSchoolMenu);
  const FAILED = `${t('schoolMenu.loadFailed')}.`;
  /** Every text of the screen, in the order it is drawn. */
  const drawnTexts = (tree: Tree): string[] => tree.root.findAll((n) => isHostOf(n, 'Text')).map(textOf);

  it('is asked for the days the schedule shows, and stands first under the day’s heading', async () => {
    mockLessonRows = [LESSON];
    menu.mockResolvedValue({ days: [MONDAY] });
    tree = await render();
    const [from, to] = menu.mock.calls[menu.mock.calls.length - 1]!;
    expect(to).toBe(shiftDate(from, 7));
    const texts = drawnTexts(tree);
    const heading = texts.indexOf('måndag 19 oktober');
    expect(heading).toBeGreaterThanOrEqual(0);
    expect(texts.indexOf(t('schoolMenu.menu'))).toBe(heading + 1);
    expect(texts.indexOf('Svenska')).toBeGreaterThan(texts.indexOf('Köttbullar\nPotatis'));
    const dishes = tree.root.findAll((n) => isHostOf(n, 'Text') && n.props.accessibilityLabel === 'Matsedel måndag: Köttbullar, Potatis');
    expect(dishes).toHaveLength(1);
    expect(dishes[0]!.props.accessibilityLanguage).toBe('sv-SE');
  });

  it('gives a day without lessons its heading too, and still says that there are none', async () => {
    menu.mockResolvedValue({ days: [MONDAY] });
    tree = await render();
    expect(hasText(tree, 'måndag 19 oktober')).toBe(true);
    expect(hasText(tree, 'Köttbullar\nPotatis')).toBe(true);
    expect(hasText(tree, t('schedule.emptyTitle'))).toBe(true);
    expect(listStyle(tree).flexGrow).toBeUndefined();
  });

  it.each([
    ['a school that has written none', () => Promise.resolve({ days: [] })],
    ['a gateway from before the menu', () => Promise.reject(new ApiError(404, 'Cannot GET /api/v1/menu'))],
  ])('draws nothing and says nothing for %s', async (_case, answer) => {
    mockLessonRows = [LESSON];
    menu.mockImplementation(answer);
    tree = await render();
    expect(hasText(tree, t('schoolMenu.menu'))).toBe(false);
    expect(hasText(tree, FAILED)).toBe(false);
    expect(hasText(tree, 'Svenska')).toBe(true);
  });

  it('says that it cannot be read without costing a lesson, and a pull reads it again', async () => {
    mockLessonRows = [LESSON];
    menu.mockRejectedValue(new Error('offline'));
    tree = await render();
    expect(hasText(tree, FAILED)).toBe(true);
    expect(hasText(tree, 'Svenska')).toBe(true);
    menu.mockResolvedValue({ days: [MONDAY] });
    await refresh(tree);
    expect(hasText(tree, FAILED)).toBe(false);
    expect(hasText(tree, 'Köttbullar\nPotatis')).toBe(true);
  });

  it('leaves the schedule’s own error to say it, when neither the schedule nor the menu could be read', async () => {
    mockLessonError = { message: 'permission denied' };
    menu.mockRejectedValue(new Error('offline'));
    tree = await render();
    expect(hasText(tree, t('schedule.loadError'))).toBe(true);
    expect(hasText(tree, FAILED)).toBe(false);
  });

  it('shows none of the days left behind when the menu of the week a notice opens cannot be read', async () => {
    const day = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    menu.mockResolvedValue({ days: [MONDAY] });
    tree = await render();
    expect(hasText(tree, 'Köttbullar\nPotatis')).toBe(true);
    menu.mockRejectedValue(new Error('offline'));
    mockNoticeMeta = { date: day };
    mockParams = { notice: 'n1' };
    try {
      await act(async () => tree!.update(<ScheduleScreen />));
      await settle();
      expect(hasText(tree, FAILED)).toBe(true);
      expect(hasText(tree, 'Köttbullar\nPotatis')).toBe(false);
    } finally {
      mockParams = {};
      mockNoticeMeta = null;
    }
  });

  it('keeps to the lessons’ days when the date turns under an open screen, until the schedule is read again', async () => {
    jest.useFakeTimers({ now: new Date('2027-01-04T23:59:00Z'), advanceTimers: true });
    try {
      tree = await render();
      expect(menu.mock.calls[menu.mock.calls.length - 1]).toEqual(['2027-01-04', '2027-01-11']);
      jest.setSystemTime(new Date('2027-01-05T00:01:00Z'));
      await act(async () => tree!.update(<ScheduleScreen />));
      await settle();
      expect(menu.mock.calls[menu.mock.calls.length - 1]).toEqual(['2027-01-04', '2027-01-11']);
      await refresh(tree);
      expect(menu.mock.calls[menu.mock.calls.length - 1]).toEqual(['2027-01-05', '2027-01-12']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('follows the week a notice opens, and comes back to the days from today with the schedule', async () => {
    const day = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const monday = shiftDate(day, -((new Date(`${day}T00:00:00.000Z`).getUTCDay() + 6) % 7));
    menu.mockImplementation(async (from) => ({ days: from === monday ? [{ date: monday, text: 'Ärtsoppa' }] : [] }));
    mockNoticeMeta = { date: day };
    mockParams = { notice: 'n1' };
    try {
      tree = await render();
      expect(menu.mock.calls[menu.mock.calls.length - 1]).toEqual([monday, shiftDate(monday, 6)]);
      expect(hasText(tree, 'Ärtsoppa')).toBe(true);
      // A week with a menu and no lessons says the week's own empty words.
      expect(hasText(tree, t('schedule.emptyWeekBody'))).toBe(true);
      const back = tree.root.findAll((n) => n.props.accessibilityRole === 'button' && n.findAll((c) => isHostOf(c, 'Text') && textOf(c) === t('schedule.fromToday')).length > 0)[0]!;
      await act(async () => {
        back.props.onPress();
      });
      await settle();
      expect(menu.mock.calls[menu.mock.calls.length - 1]![0]).toBe(new Date().toISOString().slice(0, 10));
      expect(hasText(tree, 'Ärtsoppa')).toBe(false);
    } finally {
      mockParams = {};
      mockNoticeMeta = null;
    }
  });
});

describe('ScheduleScreen opened by the notice that the schedule changed', () => {
  const DAY = 86_400_000;
  const later = new Date(Date.now() + 30 * DAY);
  const day = later.toISOString().slice(0, 10);
  const monday = new Date(later.getTime() - ((later.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
  const sunday = new Date(Date.parse(`${monday}T00:00:00.000Z`) + 6 * DAY).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);

  beforeEach(() => {
    mockAsked.length = 0;
    mockSetParams.mockClear();
    mockNoticeMeta = { date: day };
    mockParams = { notice: 'n1' };
  });
  afterEach(() => {
    mockParams = {};
    mockNoticeMeta = null;
    mockHeldLessons = [];
  });

  const held = () => {
    let answer!: (value: { data: unknown; error: unknown }) => void;
    mockHeldLessons.push(new Promise((resolve) => (answer = resolve)));
    return (value: { data: unknown; error: unknown }) => act(async () => answer(value));
  };
  const ofSubject = (name: string) => ({ lesson: { ...LESSON.lesson, subject: { name } } });
  const draws = (tree: Tree, name: string) => tree.root.findAll((n) => isHostOf(n, 'Text') && textOf(n).includes(name)).length > 0;

  it.each([
    ['its lessons', { data: [ofSubject('Bild')], error: null }],
    ['its failure', { data: null, error: { message: 'timeout' } }],
  ])('keeps the week when the read of the days from today answers after it, with %s', async (_, late) => {
    const answerToday = held();
    mockLessonRows = [ofSubject('Matematik')];
    tree = await render();
    expect(draws(tree, 'Matematik')).toBe(true);
    await answerToday(late);
    await settle();
    expect(draws(tree, 'Matematik')).toBe(true);
    expect(draws(tree, 'Bild')).toBe(false);
    expect(hasText(tree, t('schedule.loadError'))).toBe(false);
  });

  it('keeps spinning while the week is on its way, though the read of the days from today has answered', async () => {
    const answerToday = held();
    const answerWeek = held();
    tree = await render();
    await answerToday({ data: [ofSubject('Bild')], error: null });
    await settle();
    expect(tree.root.findAll((n) => isHostOf(n, 'ActivityIndicator'))).toHaveLength(1);
    await answerWeek({ data: [ofSubject('Matematik')], error: null });
    await settle();
    expect(tree.root.findAll((n) => isHostOf(n, 'ActivityIndicator'))).toHaveLength(0);
    expect(draws(tree, 'Matematik')).toBe(true);
    expect(draws(tree, 'Bild')).toBe(false);
  });

  it('reads and names the week of the day the notice names, and goes back to the days from today', async () => {
    tree = await render();
    expect(mockAsked.slice(-2)).toEqual([`gte ${monday}`, `lte ${sunday}`]);
    expect(hasText(tree, t('schedule.weekOf', { date: formatDayHeading(monday, 'sv') }))).toBe(true);
    const back = tree.root.findAll((n) => n.props.accessibilityRole === 'button' && n.findAll((c) => isHostOf(c, 'Text') && textOf(c) === t('schedule.fromToday')).length > 0)[0]!;
    await act(async () => {
      back.props.onPress();
    });
    await settle();
    expect(mockSetParams).toHaveBeenCalledWith({ notice: undefined });
    expect(mockAsked[mockAsked.length - 2]).toBe(`gte ${today}`);
  });

  it.each([
    ['a day the days from today already show', () => ({ date: new Date(Date.now() + DAY).toISOString().slice(0, 10) })],
    ['a lesson moved to tomorrow', () => ({ startsAt: new Date(Date.now() + DAY).toISOString() })],
    ['a row that names no day', () => ({})],
  ])('stays on the days from today for %s', async (_, meta) => {
    mockNoticeMeta = meta();
    tree = await render();
    expect(mockAsked.filter((step) => step.startsWith('gte')).every((step) => step === `gte ${today}`)).toBe(true);
    expect(hasText(tree, t('schedule.fromToday'))).toBe(false);
  });
});
