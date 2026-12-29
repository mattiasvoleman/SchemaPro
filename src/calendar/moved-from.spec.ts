import { movedFromAfter, type StandingLesson } from './moved-from';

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
