import { mayBeRewritten, mayBeTaken, type PendingRow } from './pending-rows';

/**
 * The one rule of which row's participants are written to follow the lesson (E9, #561, g561): the rule a hand edit in Direkt asks in SQL (rewritableRowsSql: status IN (SCHEDULED, CANCELLED),
 * startsAt > now, no attendance) and the publication in Utkast asks in memory (mayBeRewritten) must be the same, status by status, on the edge of the clock, and with attendance.
 */
const NOW = new Date('2096-09-01T08:00:00.000Z');
const row = (over: Partial<PendingRow> = {}): PendingRow => ({
  calendarLessonId: 'row',
  masterLessonId: 'm',
  date: '2096-09-05',
  startsAt: new Date('2096-09-05T08:00:00.000Z'),
  endsAt: new Date('2096-09-05T09:00:00.000Z'),
  subjectId: 's',
  studentGroupId: 'g',
  status: 'SCHEDULED',
  roomId: null,
  noted: false,
  extraGroupIds: [],
  pupilIds: [],
  substitute: false,
  attended: false,
  logged: false,
  ...over,
});

describe('mayBeRewritten', () => {
  it.each([
    ['SCHEDULED', true],
    ['CANCELLED', true],
    ['COMPLETED', false],
    ['RESCHEDULED', false],
  ])('a row ahead, %s, without attendance: %s', (status, expected) => {
    expect(mayBeRewritten(row({ status }), NOW)).toBe(expected);
  });

  it('is false for a row with attendance, whatever its status', () => {
    for (const status of ['SCHEDULED', 'CANCELLED']) expect(mayBeRewritten(row({ status, attended: true }), NOW)).toBe(false);
  });

  it('is false for a row that starts at the very instant of the clock or before it (startsAt > now, as the statement says), and true one millisecond after', () => {
    expect(mayBeRewritten(row({ status: 'CANCELLED', startsAt: new Date(NOW.getTime()) }), NOW)).toBe(false);
    expect(mayBeRewritten(row({ status: 'CANCELLED', startsAt: new Date(NOW.getTime() - 1) }), NOW)).toBe(false);
    expect(mayBeRewritten(row({ status: 'CANCELLED', startsAt: new Date(NOW.getTime() + 1) }), NOW)).toBe(true);
  });

  it('is the rule of mayBeTaken widened by the cancelled row, and by nothing else', () => {
    for (const status of ['SCHEDULED', 'CANCELLED', 'COMPLETED', 'RESCHEDULED']) {
      for (const attended of [false, true]) {
        for (const offset of [-1, 0, 1]) {
          const r = row({ status, attended, startsAt: new Date(NOW.getTime() + offset) });
          expect(mayBeRewritten(r, NOW)).toBe(mayBeTaken(r, NOW) || (status === 'CANCELLED' && !attended && offset > 0));
        }
      }
    }
  });
});
