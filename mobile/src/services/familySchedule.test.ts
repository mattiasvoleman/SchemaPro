import { apiRequest } from './api';
import { translatorFor } from '../i18n';
import {
  canStep,
  familyDays,
  fetchFamilySchedule,
  lessonMarks,
  lessonState,
  weekNumber,
  type FamilyLesson,
  type FamilySchedule,
} from './familySchedule';

jest.mock('./api', () => ({ apiRequest: jest.fn(), ApiError: class extends Error {} }));

const lesson = (id: string, date: string, start: string, over: Partial<FamilyLesson> = {}): FamilyLesson => ({
  id,
  date,
  start,
  end: '23:59',
  subject: 'Matematik',
  subjectColor: null,
  room: 'B204',
  teachers: [],
  status: 'SCHEDULED',
  substitute: false,
  ...over,
});

const schedule = (over: Partial<FamilySchedule> = {}): FamilySchedule => ({
  student: { id: 'c-1', firstName: 'Alva' },
  week: { from: '2026-10-19', to: '2026-10-25', isoWeek: '2026-W43' },
  today: '2026-10-21',
  bounds: { earliest: '2026-10-12', latest: '2027-06-07' },
  timezone: 'Europe/Stockholm',
  lessons: [],
  lunches: [],
  rasts: [],
  ...over,
});

describe('fetchFamilySchedule', () => {
  it('asks the gateway for one child, at the school’s week unless a day is named', async () => {
    (apiRequest as jest.Mock).mockResolvedValue(schedule());
    await fetchFamilySchedule('00000000-0000-4000-8000-0000000000a1', null);
    await fetchFamilySchedule('00000000-0000-4000-8000-0000000000a1', '2026-10-12');
    expect((apiRequest as jest.Mock).mock.calls.map((call) => call[0])).toEqual([
      '/api/v1/family/schedule?studentId=00000000-0000-4000-8000-0000000000a1',
      '/api/v1/family/schedule?studentId=00000000-0000-4000-8000-0000000000a1&week=2026-10-12',
    ]);
  });
});

describe('familyDays', () => {
  it('has Monday to Friday always, and the weekend only when something is on it', () => {
    expect(familyDays(schedule()).map((day) => day.date)).toEqual([
      '2026-10-19',
      '2026-10-20',
      '2026-10-21',
      '2026-10-22',
      '2026-10-23',
    ]);
    expect(familyDays(schedule({ lessons: [lesson('l', '2026-10-24', '09:00')] })).map((day) => day.date)).toContain('2026-10-24');
  });

  it('crosses the October clock change by date, not by hours', () => {
    const days = familyDays(schedule({ lessons: [lesson('sun', '2026-10-25', '10:00')] }));
    expect(days.at(-1)).toMatchObject({ date: '2026-10-25' });
  });

  it('orders a day by the school’s HH:MM, lesson before rast before lunch', () => {
    const [monday] = familyDays(
      schedule({
        lessons: [lesson('b', '2026-10-19', '11:20'), lesson('a', '2026-10-19', '08:05')],
        rasts: [{ id: 'r', date: '2026-10-19', start: '11:20', end: '11:40', name: 'Lunchrast' }],
        lunches: [{ id: 'm', date: '2026-10-19', start: '11:20', end: '11:50' }],
      }),
    );
    expect(monday!.entries.map((entry) => entry.key)).toEqual(['L:a', 'L:b', 'R:r', 'M:m']);
    expect(monday!.entries[0]).toMatchObject({ start: '08:05' });
  });
});

describe('lessonState, canStep, weekNumber', () => {
  it('says cancelled before substitute', () => {
    expect(lessonState(lesson('x', '2026-10-19', '08:00', { status: 'CANCELLED', substitute: true }))).toBe('cancelled');
    expect(lessonState(lesson('x', '2026-10-19', '08:00', { substitute: true }))).toBe('substitute');
    expect(lessonState(lesson('x', '2026-10-19', '08:00'))).toBe('scheduled');
  });

  it('stops at the gateway’s first and last week', () => {
    expect(canStep(schedule(), -1)).toBe(true);
    expect(canStep(schedule({ week: { from: '2026-10-12', to: '2026-10-18', isoWeek: '2026-W42' } }), -1)).toBe(false);
    expect(canStep(schedule({ week: { from: '2027-06-07', to: '2027-06-13', isoWeek: '2027-W23' } }), 1)).toBe(false);
    expect(canStep(schedule({ bounds: { earliest: '2026-10-12', latest: null } }), 1)).toBe(true);
  });

  it('reads the week number', () => {
    expect(weekNumber('2026-W43')).toBe(43);
  });
});

describe('lessonMarks', () => {
  const t = translatorFor('sv');

  it('marks nothing on a lesson as it was laid, nor on one from a gateway that says nothing', () => {
    expect(lessonMarks(lesson('a', '2026-10-20', '08:00'), t, 'sv')).toEqual([]);
    expect(lessonMarks(lesson('a', '2026-10-20', '08:00', { movedFrom: null, movedHere: false, supervisedStudy: false }), t, 'sv')).toEqual([]);
  });

  it('says supervised study, then where the lesson stood, then the other group, in words', () => {
    const marked = lesson('a', '2026-10-20', '08:00', { movedHere: true, supervisedStudy: true, movedFrom: { date: '2026-10-20', start: '13:00' } });
    expect(lessonMarks(marked, t, 'sv')).toEqual(['Självstudier', 'Flyttad från tis 13:00', 'Bytt lektion']);
  });

  it('says a new room after the move and before the switched lesson', () => {
    const marked = lesson('a', '2026-10-20', '08:00', { movedHere: true, newRoom: true, movedFrom: { date: '2026-10-20', start: '13:00' } });
    expect(lessonMarks(marked, t, 'sv')).toEqual(['Flyttad från tis 13:00', 'Ny sal', 'Bytt lektion']);
    expect(lessonMarks(lesson('b', '2026-10-20', '08:00', { newRoom: true }), translatorFor('en'), 'en')).toEqual(['New room']);
    expect(lessonMarks(lesson('c', '2026-10-20', '08:00', { newRoom: false }), t, 'sv')).toEqual([]);
  });

  it('says the date as well when the lesson was moved from another week', () => {
    const marked = lesson('a', '2026-10-20', '08:00', { movedFrom: { date: '2026-10-16', start: '10:15' } });
    expect(lessonMarks(marked, t, 'sv')).toEqual(['Flyttad från fre 16 okt 10:15']);
    expect(lessonMarks(marked, translatorFor('en'), 'en')).toEqual(['Moved from Fri 16 Oct 10:15']);
  });

  it('says the weekday alone for another day of the same week', () => {
    const marked = lesson('a', '2026-10-22', '08:00', { movedFrom: { date: '2026-10-20', start: '10:15' } });
    expect(lessonMarks(marked, t, 'sv')).toEqual(['Flyttad från tis 10:15']);
  });
});
