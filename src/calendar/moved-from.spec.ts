import { movedFromAfter, movedRowUnder, ownDayOf, partDayOf, takesOf, type LessonPlace, type StandingLesson } from './moved-from';

const at = (day: string, clock: string): Date => new Date(`${day}T${clock}:00.000Z`);
const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const NONE = { movedFromDate: null, movedFromStartsAt: null, movedFromEndsAt: null, movedFromRoomId: null };

/** Monday 08:00-09:00 in room A, never moved. */
const lesson = (over: Partial<StandingLesson> = {}): StandingLesson => ({
  date: day('2027-03-22'),
  startsAt: at('2027-03-22', '08:00'),
  endsAt: at('2027-03-22', '09:00'),
  roomId: 'room-a',
  ...NONE,
  ...over,
});
const MONDAY = { movedFromDate: day('2027-03-22'), movedFromStartsAt: at('2027-03-22', '08:00'), movedFromEndsAt: at('2027-03-22', '09:00'), movedFromRoomId: 'room-a' };
/** The same lesson, moved to Tuesday 10:00-11:00 in room B. */
const moved = () => lesson({ date: day('2027-03-23'), startsAt: at('2027-03-23', '10:00'), endsAt: at('2027-03-23', '11:00'), roomId: 'room-b', ...MONDAY });

describe('movedFromAfter', () => {
  it.each([
    ['another day', at('2027-03-23', '08:00'), at('2027-03-23', '09:00')],
    ['another start', at('2027-03-22', '08:30'), at('2027-03-22', '09:00')],
    ['another end', at('2027-03-22', '08:00'), at('2027-03-22', '09:30')],
  ])('keeps the day, the clock and the room a first move found, to %s', (_label, startsAt, endsAt) => {
    expect(movedFromAfter(lesson(), { startsAt, endsAt })).toEqual(MONDAY);
  });

  it('keeps where the lesson first stood through a second move', () => {
    expect(movedFromAfter(moved(), { startsAt: at('2027-03-24', '13:00'), endsAt: at('2027-03-24', '14:00') })).toEqual(MONDAY);
  });

  it('takes the trace off when the lesson stands at its old time again', () => {
    expect(movedFromAfter(moved(), { startsAt: at('2027-03-22', '08:00'), endsAt: at('2027-03-22', '09:00') })).toEqual(NONE);
  });

  it('keeps none of a change that leaves the time alone', () => {
    expect(movedFromAfter(lesson(), { startsAt: at('2027-03-22', '08:00'), endsAt: at('2027-03-22', '09:00') })).toEqual(NONE);
  });

  it('keeps the room as none where the lesson had none, or where the room is gone since', () => {
    expect(movedFromAfter(lesson({ roomId: null }), { startsAt: at('2027-03-23', '08:00'), endsAt: at('2027-03-23', '09:00') }).movedFromRoomId).toBeNull();
    expect(movedFromAfter({ ...moved(), movedFromRoomId: null }, { startsAt: at('2027-03-24', '08:00'), endsAt: at('2027-03-24', '09:00') }).movedFromRoomId).toBeNull();
  });
});

describe('ownDayOf and partDayOf: which day a moved lesson is asked about', () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
  const now = new Date('2026-10-12T06:00:00.000Z');
  const iso = (value: Date) => value.toISOString().slice(0, 10);
  const asked = (date: string, movedFromDate: string | null) => {
    const row = { date: day(date), movedFromDate: movedFromDate ? day(movedFromDate) : null };
    return [iso(ownDayOf(row)), iso(partDayOf(row, now))];
  };

  it('both are the row’s own day for a lesson that was not moved', () => {
    expect(asked('2026-11-03', null)).toEqual(['2026-11-03', '2026-11-03']);
    expect(ownDayOf({ date: day('2026-11-03') })).toEqual(day('2026-11-03'));
  });

  it('both are the day it was moved from while that day is today or later', () => {
    expect(asked('2026-12-01', '2026-10-20')).toEqual(['2026-10-20', '2026-10-20']);
    expect(asked('2026-12-01', '2026-10-12')).toEqual(['2026-10-12', '2026-10-12']);
  });

  // A lesson of a week that has passed is still that week’s lesson, but nothing is published for that week any more: a teacher changed from today on must reach it.
  it('once that day has passed it is still that day’s lesson, and the part of the year it stands in governs it', () => {
    expect(asked('2026-12-01', '2026-10-09')).toEqual(['2026-10-09', '2026-12-01']);
  });
});

describe('takesOf: what a row that stays takes', () => {
  const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

  it('takesOf: a row takes its own day, and one moved to another day and held there also the time it stands at; a cancelled one holds no time', () => {
    const at = new Date('2026-10-21T13:00:00.000Z');
    expect(takesOf({ date: d('2026-10-21'), startsAt: at })).toEqual(['2026-10-21']);
    // Moved within its day: the day is all it takes.
    expect(takesOf({ date: d('2026-10-21'), movedFromDate: d('2026-10-21'), startsAt: at })).toEqual(['2026-10-21']);
    expect(takesOf({ date: d('2026-10-21'), movedFromDate: d('2026-10-13'), startsAt: at, status: 'SCHEDULED' })).toEqual(['2026-10-13', at.toISOString()]);
    expect(takesOf({ date: d('2026-10-21'), movedFromDate: d('2026-10-13'), startsAt: at, status: 'CANCELLED' })).toEqual(['2026-10-13']);
    expect(takesOf({ date: d('2026-10-21'), movedFromDate: d('2026-10-13') })).toEqual(['2026-10-13']);
  });
});

describe('movedRowUnder', () => {
  // The row of `moved()`: from Monday 22 March 2027 (ISO week 12) 08:00-09:00 in room A, now on Tuesday 10:00 in room B.
  const place = (over: Partial<LessonPlace> = {}): LessonPlace => ({ dayOfWeek: 1, startTime: '08:00', endTime: '09:00', roomId: 'room-a', ...over });
  const judge = (lessonNow: LessonPlace, options: Partial<Parameters<typeof movedRowUnder>[2]> = {}, row: Parameters<typeof movedRowUnder>[0] = moved()) =>
    movedRowUnder(row, lessonNow, { timezone: 'UTC', now: at('2027-03-01', '00:00'), ...options });

  it('says nothing of a row that is not marked as moved', () => {
    expect(judge(place(), {}, lesson())).toBeNull();
    expect(judge(place(), {}, { ...moved(), movedFromEndsAt: null })).toBeNull();
  });

  it.each<[string, Partial<LessonPlace>]>([
    ['nothing about it has changed', {}],
    ['its room has', { roomId: 'room-c' }],
    ['its weeks have, and the date is still one of them', { recurrence: 'EVEN_WEEKS', startDate: day('2027-03-22'), endDate: day('2027-03-22') }],
  ])('lets the move stand while the lesson stands where the row was moved from: %s', (_label, over) => {
    expect(judge(place(over))).toEqual({ kind: 'STAYS', roomId: 'room-b', movedFromRoomId: 'room-a' });
  });

  it('lets a room follow only where the row, or its origin, stands in the room the lesson left', () => {
    const to = place({ roomId: 'room-c' });
    // The move gave the row room B: only the origin follows.
    expect(judge(to, { roomLeft: 'room-a' })).toEqual({ kind: 'STAYS', roomId: 'room-b', movedFromRoomId: 'room-c' });
    expect(judge(to, { roomLeft: 'room-a' }, { ...moved(), roomId: 'room-a' })).toEqual({ kind: 'STAYS', roomId: 'room-c', movedFromRoomId: 'room-c' });
    // A lesson that had no room, or loses it.
    expect(judge(to, { roomLeft: null }, { ...moved(), roomId: null, movedFromRoomId: null })).toEqual({ kind: 'STAYS', roomId: 'room-c', movedFromRoomId: 'room-c' });
    expect(judge(place({ roomId: null }), { roomLeft: 'room-a' }, { ...moved(), roomId: 'room-a' })).toEqual({ kind: 'STAYS', roomId: null, movedFromRoomId: null });
  });

  it.each<[string, Partial<LessonPlace>, string, string, string]>([
    ['a later weekday', { dayOfWeek: 3 }, '2027-03-24', '08:00', '09:00'],
    ['the weekday the row was moved to', { dayOfWeek: 2 }, '2027-03-23', '08:00', '09:00'],
    ['another start', { startTime: '08:15' }, '2027-03-22', '08:15', '09:00'],
    ['another end', { endTime: '09:30' }, '2027-03-22', '08:00', '09:30'],
  ])('takes the row to the lesson’s new place in the week it was moved from, after %s', (_label, over, date, from, to) => {
    // Where the row stands now is not read: moved to another week, it goes back to the week it left all the same.
    for (const row of [moved(), { ...moved(), date: day('2027-04-07') }]) {
      expect(judge(place(over), {}, row)).toEqual({ kind: 'RETURNS', date, startsAt: at(date, from), endsAt: at(date, to), roomBefore: 'room-a' });
    }
  });

  it('goes back to an earlier weekday of the week, too', () => {
    const fromThursday = { ...moved(), movedFromDate: day('2027-03-25'), movedFromStartsAt: at('2027-03-25', '08:00'), movedFromEndsAt: at('2027-03-25', '09:00') };
    expect(judge(place(), {}, fromThursday)).toMatchObject({ kind: 'RETURNS', date: '2027-03-22' });
  });

  it('reads the lesson’s hours on the school’s clock', () => {
    // 08:00 in Stockholm before the change of clocks is 07:00 UTC: the row's origin, written at 08:00 UTC, is another time.
    expect(judge(place(), { timezone: 'Europe/Stockholm' })).toMatchObject({ kind: 'RETURNS', startsAt: at('2027-03-22', '07:00'), endsAt: at('2027-03-22', '08:00') });
  });

  it('keeps the row moved where the new place has begun, or is outside what the writer may write', () => {
    const later = place({ dayOfWeek: 3 });
    const stays = { kind: 'STAYS', roomId: 'room-b', movedFromRoomId: 'room-a' };
    expect(judge(later, { now: at('2027-03-24', '08:00') })).toEqual(stays);
    expect(judge(later, { now: new Date(at('2027-03-24', '08:00').getTime() - 1) })).toMatchObject({ kind: 'RETURNS' });
    expect(judge(later, { outside: (date) => date === '2027-03-24' })).toEqual(stays);
    expect(judge(later, { outside: (date) => date !== '2027-03-24' })).toMatchObject({ kind: 'RETURNS' });
  });

  it.each<[string, Partial<LessonPlace>, Partial<Parameters<typeof movedRowUnder>[2]>]>([
    ['it ends before the date', { endDate: day('2027-03-21') }, {}],
    ['it starts after the date', { startDate: day('2027-03-23') }, {}],
    ['its weeks no longer hold the date', { recurrence: 'ODD_WEEKS' }, {}],
    ['the class has no lesson that date', {}, { noDay: (date: string) => date === '2027-03-22' }],
    ['its new weekday is past its last date', { dayOfWeek: 3, endDate: day('2027-03-22') }, {}],
  ])('gives the row up when %s', (_label, over, options) => {
    expect(judge(place(over), options)).toEqual({ kind: 'GONE' });
    // Also where the row could not have been written there anyway.
    expect(judge(place(over), { ...options, now: at('2027-05-01', '00:00') })).toEqual({ kind: 'GONE' });
  });
});
