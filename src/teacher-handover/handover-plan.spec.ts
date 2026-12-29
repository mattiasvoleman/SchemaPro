import type { LessonWindow, YearDays } from '../calendar/lesson-weeks';
import {
  classifyRow,
  cutMondayFor,
  cutOfLesson,
  datedAction,
  datesMeet,
  dayBefore,
  firstDateOnOrAfter,
  handoverPost,
  postRoles,
  shiftChange,
  weekdayOf,
  type HandoverRow,
} from './handover-plan';

// Läsåret 2026/27: börjar måndagen 17 augusti, slutar fredagen 11 juni.
const year: YearDays = { startDate: '2026-08-17', endDate: '2027-06-11' };
const open: LessonWindow = { recurrence: 'ALL_WEEKS', startDate: null, endDate: null };

describe('the date of a handover', () => {
  it('names the weekday and the first date of a weekday from a day', () => {
    expect(weekdayOf('2027-01-11')).toBe(1);
    expect(weekdayOf('2027-01-17')).toBe(7);
    expect(firstDateOnOrAfter('2027-01-13', 3)).toBe('2027-01-13');
    expect(firstDateOnOrAfter('2027-01-13', 1)).toBe('2027-01-18');
    expect(firstDateOnOrAfter('2027-01-13', 5)).toBe('2027-01-15');
  });

  it('cuts a lesson at the Monday of the week it is first held from the date', () => {
    // A Wednesday handover: this week's Wednesday lessons go, next week's Monday ones.
    expect(cutMondayFor('2027-01-13', 3)).toBe('2027-01-11');
    expect(cutMondayFor('2027-01-13', 1)).toBe('2027-01-18');
  });

  it('cuts a lesson that runs over the date', () => {
    expect(cutOfLesson(open, year, '2027-01-11', 2)).toEqual({ kind: 'CUT', cutFrom: '2027-01-11' });
  });

  it('changes whole a lesson that begins on the date or after, and one before the first week', () => {
    expect(cutOfLesson({ ...open, startDate: '2027-02-01' }, year, '2027-01-11', 2)).toEqual({ kind: 'WHOLE' });
    expect(cutOfLesson(open, year, '2026-08-17', 1)).toEqual({ kind: 'WHOLE' });
    expect(cutOfLesson(open, year, '2026-08-17', 4)).toEqual({ kind: 'WHOLE' });
  });

  it('changes whole a weekend lesson asked from the weekend a year starts on, whose week is before the first school week', () => {
    // 2026-08-15 is a Saturday: the Saturday lesson's week, of Monday 10 August, is no week of the year.
    expect(cutOfLesson(open, { startDate: '2026-08-15', endDate: '2027-06-11' }, '2026-08-15', 6)).toEqual({ kind: 'WHOLE' });
  });

  it('says ENDED for a lesson that is over before the date', () => {
    expect(cutOfLesson({ ...open, endDate: '2026-12-18' }, year, '2027-01-11', 2)).toEqual({ kind: 'ENDED' });
  });

  it('cuts a lesson of odd weeks too, and ends one with no week left', () => {
    const odd: LessonWindow = { recurrence: 'ODD_WEEKS', startDate: null, endDate: null };
    expect(cutOfLesson(odd, year, '2027-01-18', 2)).toEqual({ kind: 'CUT', cutFrom: '2027-01-18' });
    expect(cutOfLesson(odd, year, '2027-06-14', 2)).toEqual({ kind: 'ENDED' });
  });
});

describe('a dated row', () => {
  it('is moved, split or left by its own dates', () => {
    expect(datedAction(null, null, '2027-01-11', year.startDate)).toBe('SPLIT');
    expect(datedAction(null, null, year.startDate, year.startDate)).toBe('MOVE');
    expect(datedAction('2027-01-11', null, '2027-01-11', year.startDate)).toBe('MOVE');
    expect(datedAction(null, '2027-01-10', '2027-01-11', year.startDate)).toBe('ENDED');
    expect(datedAction(null, '2027-01-11', '2027-01-11', year.startDate)).toBe('SPLIT');
  });

  it('says when a pass really changes hands, its weekday at a time', () => {
    // 2027-01-11 is a Monday: a Thursday pass changes on the 14th.
    expect(shiftChange(null, null, '2027-01-11', year, 4)).toEqual({ action: 'SPLIT', changesFrom: '2027-01-14' });
    expect(shiftChange('2027-01-11', null, '2027-01-11', year, 4)).toEqual({ action: 'MOVE', changesFrom: '2027-01-14' });
    expect(shiftChange(null, null, year.startDate, year, 4)).toEqual({ action: 'MOVE', changesFrom: '2026-08-20' });
    expect(shiftChange(null, '2027-01-14', '2027-01-11', year, 4)).toEqual({ action: 'SPLIT', changesFrom: '2027-01-14' });
    expect(shiftChange(null, '2027-01-13', '2027-01-11', year, 4)).toEqual({ action: 'ENDED', changesFrom: null });
    // A pass that starts later changes from its own first day.
    expect(shiftChange('2027-03-01', null, '2027-01-11', year, 1)).toEqual({ action: 'MOVE', changesFrom: '2027-03-01' });
  });

  it('ends the day before', () => {
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
  });

  it('meets another by the days they share', () => {
    expect(datesMeet({ from: null, to: null }, { from: '2027-01-01', to: '2027-02-01' })).toBe(true);
    expect(datesMeet({ from: '2027-01-01', to: '2027-02-01' }, { from: '2027-02-01', to: null })).toBe(true);
    expect(datesMeet({ from: '2027-02-02', to: null }, { from: '2027-01-01', to: '2027-02-01' })).toBe(false);
    expect(datesMeet({ from: null, to: '2026-12-31' }, { from: '2027-01-01', to: null })).toBe(false);
  });
});

describe('the teachers of a post', () => {
  const post = { teacherId: 'from', coTeacherId: null as string | null };

  it('names every place the leaving teacher holds', () => {
    expect(postRoles({ ...post, shares: [{ teacherId: 'from', lessons: 1, minutes: 60 }] }, 'from')).toEqual(['LEAD', 'SHARE']);
    expect(postRoles({ teacherId: 'x', coTeacherId: 'from' }, 'from')).toEqual(['CO_TEACHER']);
    expect(postRoles({ teacherId: null, coTeacherId: null }, 'from')).toEqual([]);
  });

  it('puts the successor in the lead and leaves no name twice', () => {
    expect(handoverPost({ teacherId: 'from', coTeacherId: 'to' }, 'from', 'to')).toEqual({ teacherId: 'to', coTeacherId: null });
    expect(handoverPost({ teacherId: 'to', coTeacherId: 'from' }, 'from', 'to')).toEqual({ teacherId: 'to', coTeacherId: null });
    expect(handoverPost({ teacherId: 'x', coTeacherId: 'from' }, 'from', 'to')).toEqual({ teacherId: 'x', coTeacherId: 'to' });
  });

  it('adds two shares of one length together and drops the lead’s own share', () => {
    const shared = handoverPost(
      {
        teacherId: 'x',
        coTeacherId: null,
        shares: [
          { teacherId: 'from', lessons: 2, minutes: 60 },
          { teacherId: 'to', lessons: 1, minutes: 60 },
          { teacherId: 'to', lessons: 1, minutes: 40 },
        ],
      },
      'from',
      'to',
    );
    expect(shared.shares).toEqual([
      { teacherId: 'to', lessons: 3, minutes: 60 },
      { teacherId: 'to', lessons: 1, minutes: 40 },
    ]);
    expect(handoverPost({ teacherId: 'from', coTeacherId: null, shares: [{ teacherId: 'to', lessons: 1, minutes: 60 }] }, 'from', 'to').shares).toEqual([]);
  });
});

describe('a dated lesson from the date', () => {
  const now = new Date('2027-01-05T10:00:00.000Z');
  const args = { fromId: 'from', toId: 'to', now, lessonsMoved: new Set(['master']), everything: true };
  const row = (over: Partial<HandoverRow> = {}): HandoverRow => ({
    startsAt: new Date('2027-01-12T08:00:00.000Z'),
    masterLessonId: 'master',
    hasAttendance: false,
    cancelled: false,
    teachers: [{ teacherId: 'from', role: 'LEAD' }],
    ...over,
  });

  it('takes over a coming lesson', () => {
    expect(classifyRow(row(), args)).toBe('TAKEN_OVER');
  });

  it('leaves a lesson begun or with attendance', () => {
    expect(classifyRow(row({ startsAt: now }), args)).toBe('PASSED');
    expect(classifyRow(row({ hasAttendance: true }), args)).toBe('PASSED');
  });

  it('makes a successor who stands in the ordinary teacher, and keeps another vikarie', () => {
    expect(classifyRow(row({ teachers: [{ teacherId: 'to', role: 'SUBSTITUTE' }] }), args)).toBe('BECOMES_ORDINARY');
    expect(classifyRow(row({ teachers: [{ teacherId: 'other', role: 'SUBSTITUTE' }] }), args)).toBe('OTHER_SUBSTITUTE');
    expect(classifyRow(row({ masterLessonId: null, teachers: [{ teacherId: 'from', role: 'ASSISTANT' }, { teacherId: 'to', role: 'SUBSTITUTE' }] }), args)).toBe('BECOMES_ORDINARY');
  });

  it('swaps the leaving teacher who stays on the row beside a vikarie for somebody else, and leaves the row whose vikarie is for them (M1)', () => {
    // The co-teacher of another's lesson, while somebody stands in for the lead: the co-teacher is on the row.
    expect(classifyRow(row({ teachers: [{ teacherId: 'from', role: 'ASSISTANT' }, { teacherId: 'sub', role: 'SUBSTITUTE' }] }), args)).toBe('TAKEN_OVER');
    expect(classifyRow(row({ teachers: [{ teacherId: 'from', role: 'LEAD' }, { teacherId: 'sub', role: 'SUBSTITUTE' }] }), args)).toBe('TAKEN_OVER');
    expect(classifyRow(row({ cancelled: true, teachers: [{ teacherId: 'from', role: 'ASSISTANT' }, { teacherId: 'sub', role: 'SUBSTITUTE' }] }), args)).toBe('CANCELLED');
    // The vikarie has taken the leaving teacher's place: they are not on the row.
    expect(classifyRow(row({ teachers: [{ teacherId: 'x', role: 'LEAD' }, { teacherId: 'sub', role: 'SUBSTITUTE' }] }), args)).toBe('OTHER_SUBSTITUTE');
  });

  it('says which rows the leaving teacher was put on by hand, and only for the whole tjänst', () => {
    expect(classifyRow(row({ masterLessonId: null }), args)).toBe('MANUAL');
    expect(classifyRow(row({ masterLessonId: null }), { ...args, everything: false })).toBe('UNTOUCHED');
  });

  it('says which of the leaving teacher’s own vikariat need a new vikarie', () => {
    expect(classifyRow(row({ masterLessonId: null, teachers: [{ teacherId: 'from', role: 'SUBSTITUTE' }] }), args)).toBe('LEAVING_SUBSTITUTES');
  });

  it('counts a cancelled coming lesson for itself, and needs no vikarie for one the leaving teacher stands in on', () => {
    expect(classifyRow(row({ cancelled: true }), args)).toBe('CANCELLED');
    expect(classifyRow(row({ cancelled: true, teachers: [{ teacherId: 'to', role: 'SUBSTITUTE' }] }), args)).toBe('CANCELLED');
    expect(classifyRow(row({ cancelled: true, masterLessonId: null, teachers: [{ teacherId: 'from', role: 'SUBSTITUTE' }] }), args)).toBe('UNTOUCHED');
    expect(classifyRow(row({ cancelled: true, teachers: [{ teacherId: 'x', role: 'LEAD' }] }), args)).toBe('UNTOUCHED');
    expect(classifyRow(row({ cancelled: true, startsAt: now }), args)).toBe('PASSED');
  });

  it('counts nothing that is nobody’s', () => {
    expect(classifyRow(row({ masterLessonId: 'other', teachers: [{ teacherId: 'x', role: 'LEAD' }] }), args)).toBeNull();
    // A moved lesson whose row has neither of the two (changed by hand) is left.
    expect(classifyRow(row({ teachers: [{ teacherId: 'x', role: 'LEAD' }] }), args)).toBe('UNTOUCHED');
  });
});
