import { decidePendingRows, matchPendingRows, mayBeRewritten, mayBeTaken, type PendingRow } from './pending-rows';
import type { PublishedMaster } from './published-grundschema';

/**
 * Which recorded rows a master adopts (E9, g543 L-6, g549 L-2 and L-5): the comparison that sat inside settlePendingRemovals and could be tried only against a database.
 * Wednesday 2096-09-05 (ISO week 36) 10:00-11:00 in Stockholm (08:00Z-09:00Z in the summer time) is the lesson of every test below.
 */
const TZ = 'Europe/Stockholm';
const NOW = new Date('2096-08-20T08:00:00.000Z');
const SUBJECT = 's1';
const CLASS_A = 'class-a';
const [G1, G2, G3] = ['group-1', 'group-2', 'group-3'];
const [P1, P2, P3] = ['pupil-1', 'pupil-2', 'pupil-3'];

const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const master = (over: Partial<PublishedMaster> & { groups?: string[]; pupils?: string[] } = {}): PublishedMaster => {
  const { groups = [], pupils = [], ...rest } = over;
  return {
    id: 'm1',
    academicYearId: 'y',
    subjectId: SUBJECT,
    studentGroupId: CLASS_A,
    teacherId: 't',
    coTeacherId: null,
    roomId: null,
    dayOfWeek: 3,
    startTime: clock('10:00'),
    endTime: clock('11:00'),
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isParked: false,
    isLocked: false,
    isGenerated: false,
    extraGroups: groups.map((studentGroupId) => ({ studentGroupId })),
    participants: pupils.map((studentId) => ({ studentId })),
    subject: { id: SUBJECT, name: 'Matte' },
    studentGroup: { id: CLASS_A, name: '7A' },
    ...rest,
  };
};
let counter = 0;
const row = (over: Partial<PendingRow> = {}): PendingRow => ({
  calendarLessonId: `row-${++counter}`,
  masterLessonId: 'old',
  date: '2096-09-05',
  startsAt: new Date('2096-09-05T08:00:00.000Z'),
  endsAt: new Date('2096-09-05T09:00:00.000Z'),
  subjectId: SUBJECT,
  studentGroupId: CLASS_A,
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
const decide = (rows: PendingRow[], masters: PublishedMaster[], taken: string[] = []) => {
  const match = matchPendingRows(rows, masters, TZ, NOW);
  return { match, decision: decidePendingRows(rows, match, new Set(taken), NOW) };
};
const adopted = (rows: PendingRow[], masters: PublishedMaster[], taken: string[] = []) => decide(rows, masters, taken).decision.adopt.map((item) => item.masterLessonId);

describe('matchPendingRows and decidePendingRows: the same lesson made again', () => {
  it('adopts a row for the master of its subject, class, weekday, clock and dates', () => {
    const r = row();
    expect(decide([r], [master()]).decision.adopt).toEqual([{ calendarLessonId: r.calendarLessonId, masterLessonId: 'm1', date: '2096-09-05', kept: false, rewrite: false }]);
  });

  it('does not adopt for another subject, class, weekday or clock', () => {
    expect(adopted([row()], [master({ subjectId: 'other' })])).toEqual([]);
    expect(adopted([row()], [master({ studentGroupId: 'class-b' })])).toEqual([]);
    expect(adopted([row()], [master({ dayOfWeek: 4 })])).toEqual([]);
    expect(adopted([row()], [master({ startTime: clock('10:05') })])).toEqual([]);
    expect(adopted([row()], [master({ endTime: clock('11:05') })])).toEqual([]);
  });

  it('does not adopt for a master that does not run that day (an odd-weeks lesson on an even week, a lesson that has ended)', () => {
    // 2096-09-05 is in ISO week 36: an even week.
    expect(adopted([row()], [master({ recurrence: 'ODD_WEEKS' })])).toEqual([]);
    expect(adopted([row()], [master({ recurrence: 'EVEN_WEEKS' })])).toEqual(['m1']);
    expect(adopted([row()], [master({ endDate: new Date('2096-08-31T00:00:00.000Z') })])).toEqual([]);
    expect(adopted([row()], [master({ startDate: new Date('2096-09-06T00:00:00.000Z') })])).toEqual([]);
  });

  it('does not adopt for a parked master: it is not on the timetable', () => {
    expect(adopted([row()], [master({ isParked: true })])).toEqual([]);
  });

  it('judges the clock in the school\'s zone, on the date: the same 10:00 is 09:00Z in the winter time', () => {
    const winter = row({ date: '2097-01-16', startsAt: new Date('2097-01-16T09:00:00.000Z'), endsAt: new Date('2097-01-16T10:00:00.000Z') });
    expect(adopted([winter], [master()])).toEqual(['m1']);
    const summerInstantOnAWinterDate = row({ date: '2097-01-16', startsAt: new Date('2097-01-16T08:00:00.000Z'), endsAt: new Date('2097-01-16T09:00:00.000Z') });
    expect(adopted([summerInstantOnAWinterDate], [master()])).toEqual([]);
  });
});

describe('the audience: another extra class or another named pupil is another lesson (g543 L-6, the nine cases of g549 M-2)', () => {
  it('adopts when the classes and the pupils are the same sets, whatever their order, and not otherwise', () => {
    expect(adopted([row({ extraGroupIds: [G1, G2], pupilIds: [P1, P2] })], [master({ groups: [G2, G1], pupils: [P2, P1] })])).toEqual(['m1']);
    expect(adopted([row()], [master()])).toEqual(['m1']);
  });

  it('does not adopt a lesson that was given a class, or had one taken off', () => {
    expect(adopted([row()], [master({ groups: [G1] })])).toEqual([]);
    expect(adopted([row({ extraGroupIds: [G1] })], [master()])).toEqual([]);
  });

  it('does not adopt for another class in the place of one (the same number of them: a comparison of sizes passes it)', () => {
    expect(adopted([row({ extraGroupIds: [G1] })], [master({ groups: [G2] })])).toEqual([]);
    expect(adopted([row({ pupilIds: [P1] })], [master({ pupils: [P2] })])).toEqual([]);
  });

  it('does not adopt when only the second of two classes (or of two pupils) differs (a comparison of the first passes it)', () => {
    expect(adopted([row({ extraGroupIds: [G1, G2] })], [master({ groups: [G1, G3] })])).toEqual([]);
    expect(adopted([row({ pupilIds: [P1, P2] })], [master({ pupils: [P1, P3] })])).toEqual([]);
  });

  it('does not adopt when the master has all of the row\'s and one more, or the row has all of the master\'s and one more', () => {
    expect(adopted([row({ extraGroupIds: [G1] })], [master({ groups: [G1, G2] })])).toEqual([]);
    expect(adopted([row({ extraGroupIds: [G1, G2] })], [master({ groups: [G1] })])).toEqual([]);
  });

  it('counts a class that is named twice once', () => {
    expect(adopted([row({ extraGroupIds: [G1, G1] })], [master({ groups: [G1] })])).toEqual(['m1']);
  });
});

describe('a row a klasslärare moved within its day is the lesson\'s row for the time it was moved from (g561 L-1)', () => {
  // The lesson stands 10:00 (08:00Z); the occasion was moved to 13:00 (11:00Z) and then cancelled, and the lesson is made again with another extra class.
  const movedTo = { startsAt: new Date('2096-09-05T11:00:00.000Z'), endsAt: new Date('2096-09-05T12:00:00.000Z') };
  const movedFrom = { movedFromStart: new Date('2096-09-05T08:00:00.000Z'), movedFromEnd: new Date('2096-09-05T09:00:00.000Z') };

  it('adopts the cancelled row for the lesson on its old time, and gives it the participants, so that no second row is laid beside it', () => {
    const r = row({ status: 'CANCELLED', extraGroupIds: [G1], ...movedTo, ...movedFrom });
    const { decision } = decide([r], [master({ groups: [G2] })]);
    expect(decision.adopt).toEqual([{ calendarLessonId: r.calendarLessonId, masterLessonId: 'm1', date: '2096-09-05', kept: false, rewrite: true }]);
  });

  it('adopts a held row too, which keeps what it has (PUB_ROWS_KEPT)', () => {
    const r = row({ status: 'COMPLETED', attended: true, extraGroupIds: [G1], ...movedTo, ...movedFrom });
    expect(decide([r], [master({ groups: [G2] })]).decision.adopt).toEqual([{ calendarLessonId: r.calendarLessonId, masterLessonId: 'm1', date: '2096-09-05', kept: true, rewrite: false }]);
  });

  it('takes a planned row ahead as before: it is laid again where the lesson stands', () => {
    const r = row({ ...movedTo, ...movedFrom });
    const { decision } = decide([r], [master()]);
    expect(decision.adopt).toEqual([]);
    expect(decision.remove.map((item) => item.calendarLessonId)).toEqual([r.calendarLessonId]);
  });

  it('is the row of the lesson on the old time when another lesson of the class stands on the time it was moved TO: that one is not a second candidate for it', () => {
    // The lesson at 13:00 (11:00Z) is another one of the class (the same subject and weekday): the cancelled row stands there only because it was moved there.
    const r = row({ status: 'CANCELLED', ...movedTo, ...movedFrom });
    const atMovedTo = master({ id: 'm2', startTime: clock('13:00'), endTime: clock('14:00') });
    expect(decide([r], [master(), atMovedTo]).decision.adopt.map((item) => [item.calendarLessonId, item.masterLessonId])).toEqual([[r.calendarLessonId, 'm1']]);
  });

  it('matches a row that was moved and moved back on its own time, as one that was never moved', () => {
    const r = row({ status: 'CANCELLED', extraGroupIds: [G1], ...movedFrom });
    expect(decide([r], [master({ groups: [G2] })]).decision.adopt.map((item) => item.masterLessonId)).toEqual(['m1']);
  });

  it('matches nothing for a row moved to another day: its date is not the one it was moved from', () => {
    const r = row({ status: 'CANCELLED', date: '2096-09-06', startsAt: new Date('2096-09-06T08:00:00.000Z'), endsAt: new Date('2096-09-06T09:00:00.000Z'), ...movedFrom });
    expect(decide([r], [master()]).decision.adopt).toEqual([]);
  });

  it('adopts a cancelled row moved to another day on the day it was moved from, and claims that day', () => {
    const r = row({ status: 'CANCELLED', date: '2096-09-06', startsAt: new Date('2096-09-06T08:00:00.000Z'), endsAt: new Date('2096-09-06T09:00:00.000Z'), movedFromDate: '2096-09-05', ...movedFrom });
    expect(decide([r], [master()]).decision.adopt.map((item) => item.masterLessonId)).toEqual(['m1']);
    // The lesson has a row on the day already: the claim is for the day it was moved from.
    expect(decide([r], [master()], ['m1:2096-09-05']).decision.adopt).toEqual([]);
    expect(decide([r], [master()], ['m1:2096-09-06']).decision.adopt).toHaveLength(1);
  });
});

describe('a lesson made again on the time its row was moved TO is that row\'s lesson when nothing stands where it was moved from (g627 L-2)', () => {
  // The lesson stood 10:00 on Wednesday (08:00Z); the occasion was moved to 13:00 (11:00Z) and cancelled; the lesson is made again at 13:00, with another extra class.
  const movedTo = { startsAt: new Date('2096-09-05T11:00:00.000Z'), endsAt: new Date('2096-09-05T12:00:00.000Z') };
  const movedFrom = { movedFromStart: new Date('2096-09-05T08:00:00.000Z'), movedFromEnd: new Date('2096-09-05T09:00:00.000Z') };
  const atMovedTo = (over: Partial<PublishedMaster> & { groups?: string[]; pupils?: string[] } = {}) => master({ startTime: clock('13:00'), endTime: clock('14:00'), ...over });

  it('adopts the cancelled row for the lesson that now stands on the time it was moved to, and gives it the participants: no second row is laid beside it', () => {
    const r = row({ status: 'CANCELLED', extraGroupIds: [G1], ...movedTo, ...movedFrom });
    const { decision } = decide([r], [atMovedTo({ groups: [G2] })]);
    expect(decision.adopt).toEqual([{ calendarLessonId: r.calendarLessonId, masterLessonId: 'm1', date: '2096-09-05', kept: false, rewrite: true }]);
  });

  it('adopts a held row so too, which keeps what it has (PUB_ROWS_KEPT)', () => {
    const r = row({ status: 'COMPLETED', attended: true, extraGroupIds: [G1], ...movedTo, ...movedFrom });
    expect(decide([r], [atMovedTo({ groups: [G2] })]).decision.adopt).toEqual([{ calendarLessonId: r.calendarLessonId, masterLessonId: 'm1', date: '2096-09-05', kept: true, rewrite: false }]);
  });

  it('adopts it with the same audience too, with nothing rewritten', () => {
    const r = row({ status: 'CANCELLED', ...movedTo, ...movedFrom });
    expect(decide([r], [atMovedTo()]).decision.adopt).toEqual([{ calendarLessonId: r.calendarLessonId, masterLessonId: 'm1', date: '2096-09-05', kept: false, rewrite: false }]);
  });

  it('prefers the lesson that still stands where the row was moved from: the one on the new time is no candidate for it (g561 L-1 stands)', () => {
    const r = row({ status: 'CANCELLED', extraGroupIds: [G1], ...movedTo, ...movedFrom });
    const { decision } = decide([r], [master({ id: 'm1', groups: [G2] }), atMovedTo({ id: 'm2', groups: [G2] })]);
    expect(decision.adopt.map((item) => [item.calendarLessonId, item.masterLessonId])).toEqual([[r.calendarLessonId, 'm1']]);
  });

  it('prefers a lesson of another audience on the old time to one with the row\'s own audience on the new time: the old time goes first, whatever the audience', () => {
    // The row has no extra class. A lesson with another class stands on the time it was moved from (the lesson made again, g549 L-2); another lesson of the class, with the row's own
    // audience, stands on the time it was moved to (it is no second candidate for the row).
    const r = row({ status: 'CANCELLED', ...movedTo, ...movedFrom });
    const { decision } = decide([r], [master({ id: 'm1', groups: [G2] }), atMovedTo({ id: 'm2' })]);
    expect(decision.adopt).toEqual([{ calendarLessonId: r.calendarLessonId, masterLessonId: 'm1', date: '2096-09-05', kept: false, rewrite: true }]);
  });

  it('lets the row that stands on the lesson keep it when another row was moved to the time of the lesson: the second choice yields (both rows adopted by neither would lay a twin)', () => {
    // 10:00 on Wednesday: the lesson (m1) made again, with another extra class. One row (a) was moved from 10:00 to 11:00 and cancelled: it stands on m1 where it was moved from. Another row (b) was
    // moved from 12:00 into the 10:00 the first one left, and cancelled: nothing stands on 12:00, so its second choice is m1 on its own time.
    const a = row({ status: 'CANCELLED', extraGroupIds: [G1], startsAt: new Date('2096-09-05T09:00:00.000Z'), endsAt: new Date('2096-09-05T10:00:00.000Z'), ...movedFrom });
    const b = row({
      status: 'CANCELLED', extraGroupIds: [G1], startsAt: new Date('2096-09-05T08:00:00.000Z'), endsAt: new Date('2096-09-05T09:00:00.000Z'),
      movedFromStart: new Date('2096-09-05T10:00:00.000Z'), movedFromEnd: new Date('2096-09-05T11:00:00.000Z'),
    });
    const { decision } = decide([a, b], [master({ groups: [G2] })]);
    expect(decision.adopt.map((item) => [item.calendarLessonId, item.masterLessonId])).toEqual([[a.calendarLessonId, 'm1']]);
    expect(decision.release).toContain(b.calendarLessonId);
  });

  it('gives a row moved to another day, on the time of a lesson of another audience, the lesson\'s participants, and claims the day it stands on now (the loose pass finds the new time too)', () => {
    // Moved from Wednesday 09-05 to Thursday 09-06 at the same clock and cancelled; the lesson made again on Thursdays has another extra class than the row.
    const r = row({ status: 'CANCELLED', extraGroupIds: [G1], date: '2096-09-06', startsAt: new Date('2096-09-06T08:00:00.000Z'), endsAt: new Date('2096-09-06T09:00:00.000Z'), movedFromDate: '2096-09-05', ...movedFrom });
    const thursday = master({ dayOfWeek: 4, groups: [G2] });
    expect(decide([r], [thursday]).decision.adopt).toEqual([{ calendarLessonId: r.calendarLessonId, masterLessonId: 'm1', date: '2096-09-06', kept: false, rewrite: true }]);
    expect(decide([r], [thursday], ['m1:2096-09-06']).decision.adopt).toEqual([]);
    expect(decide([r], [thursday], ['m1:2096-09-05']).decision.adopt).toHaveLength(1);
    const held = row({ status: 'COMPLETED', attended: true, extraGroupIds: [G1], date: '2096-09-06', startsAt: new Date('2096-09-06T08:00:00.000Z'), endsAt: new Date('2096-09-06T09:00:00.000Z'), movedFromDate: '2096-09-05', ...movedFrom });
    expect(decide([held], [thursday]).decision.adopt).toEqual([{ calendarLessonId: held.calendarLessonId, masterLessonId: 'm1', date: '2096-09-06', kept: true, rewrite: false }]);
  });

  it('adopts nothing when two lessons of the class stand on the time the row was moved to and none where it was moved from (as for any row two lessons could be)', () => {
    const r = row({ status: 'CANCELLED', ...movedTo, ...movedFrom });
    expect(decide([r], [atMovedTo({ id: 'm1' }), atMovedTo({ id: 'm2' })]).decision.adopt).toEqual([]);
    expect(decide([r], [atMovedTo({ id: 'm1', groups: [G2] }), atMovedTo({ id: 'm2', groups: [G3] })]).decision.adopt).toEqual([]);
  });

  it('adopts nothing when no lesson stands on either time', () => {
    const r = row({ status: 'CANCELLED', extraGroupIds: [G1], ...movedTo, ...movedFrom });
    expect(decide([r], [master({ startTime: clock('15:00'), endTime: clock('16:00'), groups: [G2] })]).decision.adopt).toEqual([]);
  });

  it('leaves a planned row ahead as it was: matched on its own time as always, taken and laid again when no lesson stands there', () => {
    const r = row({ ...movedTo, ...movedFrom });
    expect(decide([r], [atMovedTo()]).decision.adopt.map((item) => item.masterLessonId)).toEqual(['m1']);
    const gone = decide([r], [master()]).decision;
    expect(gone.adopt).toEqual([]);
    expect(gone.remove.map((item) => item.calendarLessonId)).toEqual([r.calendarLessonId]);
  });

  it('is the row of the lesson on another day when it was moved to another day and the lesson was moved there: the claim is for that day', () => {
    // Moved from Wednesday 09-05 to Thursday 09-06 at the same clock; the lesson is made again on Thursdays.
    const r = row({ status: 'CANCELLED', date: '2096-09-06', startsAt: new Date('2096-09-06T08:00:00.000Z'), endsAt: new Date('2096-09-06T09:00:00.000Z'), movedFromDate: '2096-09-05', ...movedFrom });
    expect(decide([r], [master({ dayOfWeek: 4 })]).decision.adopt.map((item) => item.masterLessonId)).toEqual(['m1']);
    // The lesson has a row on Thursday already: the claim is for Thursday and not for Wednesday.
    expect(decide([r], [master({ dayOfWeek: 4 })], ['m1:2096-09-06']).decision.adopt).toEqual([]);
    expect(decide([r], [master({ dayOfWeek: 4 })], ['m1:2096-09-05']).decision.adopt).toHaveLength(1);
  });

  it('leaves a row moved and moved back with nothing more to try', () => {
    const r = row({ status: 'CANCELLED', extraGroupIds: [G1], ...movedFrom });
    expect(decide([r], [atMovedTo({ groups: [G2] })]).decision.adopt).toEqual([]);
  });

  it('takes the claim of two rows for one lesson as it always did: neither is adopted', () => {
    const a = row({ status: 'CANCELLED', ...movedTo, ...movedFrom });
    const b = row({ status: 'CANCELLED', ...movedTo, ...movedFrom });
    expect(decide([a, b], [atMovedTo()]).decision.adopt).toEqual([]);
  });
});

describe('a planned pass moved away from where its lesson still stands is adopted by no lesson where it went (g850b, frö 125)', () => {
  // Moved from Wednesday 09-05 10:00 to the same time a week later, which is in the weeks of the other half of a cut lesson.
  const gone = (over: Partial<PendingRow> = {}) =>
    row({
      date: '2096-09-12',
      startsAt: new Date('2096-09-12T08:00:00.000Z'),
      endsAt: new Date('2096-09-12T09:00:00.000Z'),
      movedFromDate: '2096-09-05',
      movedFromStart: new Date('2096-09-05T08:00:00.000Z'),
      movedFromEnd: new Date('2096-09-05T09:00:00.000Z'),
      ...over,
    });
  const first = master({ id: 'first', endDate: new Date('2096-09-07T00:00:00.000Z') });
  const second = master({ id: 'second', startDate: new Date('2096-09-10T00:00:00.000Z') });

  it('is taken, to be laid again where it came from', () => {
    const r = gone();
    const { decision } = decide([r], [first, second]);
    expect(decision.adopt).toEqual([]);
    expect(decision.remove.map((item) => item.calendarLessonId)).toEqual([r.calendarLessonId]);
  });

  it('is taken too when the lesson where it came from has another audience: that one is laid there all the same', () => {
    expect(adopted([gone()], [master({ id: 'first', groups: [G1], endDate: first.endDate }), second])).toEqual([]);
  });

  it('is adopted where it stands when nothing stands where it came from any more', () => {
    expect(adopted([gone()], [second])).toEqual(['second']);
  });

  it('is adopted where it stands when the time it came from has begun: nothing would lay it again', () => {
    const past = { movedFromDate: '2096-08-15', movedFromStart: new Date('2096-08-15T08:00:00.000Z'), movedFromEnd: new Date('2096-08-15T09:00:00.000Z') };
    expect(adopted([gone(past)], [first, second])).toEqual(['second']);
  });

  it('is adopted as ever when it was moved back to the time it came from', () => {
    const back = { movedFromDate: '2096-09-12', movedFromStart: new Date('2096-09-12T08:00:00.000Z'), movedFromEnd: new Date('2096-09-12T09:00:00.000Z') };
    expect(adopted([gone(back)], [second])).toEqual(['second']);
  });

  it('is left to the lesson where it came from when it may not be taken (cancelled): adopted there as its own row, and nothing of it rewritten', () => {
    const { decision } = decide([gone({ status: 'CANCELLED' })], [first, second]);
    expect(decision.adopt.map((item) => [item.masterLessonId, item.kept, item.rewrite])).toEqual([['first', false, false]]);
  });
});

describe('claims: one row for a master and a day', () => {
  it('adopts neither of two rows that are the same instance of one master (it is not for either to say)', () => {
    expect(adopted([row(), row()], [master()])).toEqual([]);
  });

  it('adopts none when two masters could be the row\'s lesson', () => {
    expect(adopted([row()], [master({ id: 'm1' }), master({ id: 'm2' })])).toEqual([]);
  });

  it('adopts none for a master that already has a row on the day', () => {
    expect(adopted([row()], [master()], ['m1:2096-09-05'])).toEqual([]);
    expect(adopted([row()], [master()], ['m1:2096-09-09'])).toEqual(['m1']);
  });

  it('answers the masters it asked about, so that their dates are read before anything is written', () => {
    expect(decide([row()], [master({ id: 'm1' }), master({ id: 'm9', subjectId: 'other' })]).match.masterIds).toEqual(['m1']);
  });
});

describe('what is taken, left and kept', () => {
  it('takes a row nobody adopts when it is scheduled, ahead and without attendance, and says its master changed', () => {
    const r = row();
    const { decision } = decide([r], []);
    expect(decision.remove).toEqual([r]);
    expect(decision.release).toEqual([]);
    expect([...decision.changedMasterIds]).toEqual(['old']);
  });

  it('leaves a row nobody adopts that may not be taken (cancelled, with attendance, begun): its record is released and it stays', () => {
    const cancelled = row({ status: 'CANCELLED' });
    const attended = row({ attended: true });
    const begun = row({ startsAt: new Date('2096-08-19T08:00:00.000Z') });
    const { decision } = decide([cancelled, attended, begun], []);
    expect(decision.remove).toEqual([]);
    expect(decision.release.sort()).toEqual([cancelled.calendarLessonId, attended.calendarLessonId, begun.calendarLessonId].sort());
    expect(mayBeTaken(cancelled, NOW) || mayBeTaken(attended, NOW) || mayBeTaken(begun, NOW)).toBe(false);
  });

  it('adopts a row that may not be taken on the time of the lesson made again with another audience (no twin): a cancelled one is given the lesson\'s participants, one with attendance keeps its own and is said', () => {
    const nextWeek = { date: '2096-09-12', startsAt: new Date('2096-09-12T08:00:00.000Z'), endsAt: new Date('2096-09-12T09:00:00.000Z') };
    const cancelled = row({ status: 'CANCELLED', extraGroupIds: [G1] });
    const attended = row({ attended: true, ...nextWeek });
    const { decision } = decide([cancelled, attended], [master({ groups: [G2] })]);
    expect(decision.adopt.map((item) => [item.calendarLessonId, item.date, item.kept, item.rewrite])).toEqual([
      [cancelled.calendarLessonId, '2096-09-05', false, true],
      [attended.calendarLessonId, '2096-09-12', true, false],
    ]);
    expect(decision.remove).toEqual([]);
  });

  it('writes a cancelled row only while it is ahead and without attendance: begun, with attendance or completed it says what happened, and is only kept', () => {
    const ahead = row({ status: 'CANCELLED' });
    expect(mayBeRewritten(ahead, NOW)).toBe(true);
    expect(mayBeRewritten(row({ status: 'SCHEDULED' }), NOW)).toBe(true);
    expect(mayBeRewritten(row({ status: 'CANCELLED', attended: true }), NOW)).toBe(false);
    expect(mayBeRewritten(row({ status: 'CANCELLED', startsAt: new Date('2096-08-19T08:00:00.000Z') }), NOW)).toBe(false);
    expect(mayBeRewritten(row({ status: 'COMPLETED' }), NOW)).toBe(false);
    const begun = row({ startsAt: new Date('2096-08-19T08:00:00.000Z'), date: '2096-08-19', extraGroupIds: [G1] });
    const { decision } = decide([begun], [master({ groups: [G2] })]);
    expect(decision.adopt).toEqual([]);
  });

  it('gives a cancelled row the participants of the lesson whatever it had (pupils and classes), and keeps it cancelled', () => {
    const cancelled = row({ status: 'CANCELLED', extraGroupIds: [G1], pupilIds: [P1] });
    const { decision } = decide([cancelled], [master({ groups: [G2], pupils: [P2] })]);
    expect(decision.adopt).toEqual([{ calendarLessonId: cancelled.calendarLessonId, masterLessonId: 'm1', date: '2096-09-05', kept: false, rewrite: true }]);
    expect(cancelled.status).toBe('CANCELLED');
  });

  it('adopts neither of two rows on one day when both may not be taken (it is not for either to say), and leaves them as they are', () => {
    const cancelled = row({ status: 'CANCELLED', extraGroupIds: [G1] });
    const attended = row({ attended: true });
    const { decision } = decide([cancelled, attended], [master({ groups: [G2] })]);
    expect(decision.adopt).toEqual([]);
    expect(decision.release.sort()).toEqual([cancelled.calendarLessonId, attended.calendarLessonId].sort());
  });

  it('keeps a row with attendance when it is the only one on the master\'s day', () => {
    const attended = row({ attended: true, extraGroupIds: [G1] });
    const { decision } = decide([attended], [master({ groups: [G2] })]);
    expect(decision.adopt).toEqual([{ calendarLessonId: attended.calendarLessonId, masterLessonId: 'm1', date: '2096-09-05', kept: true, rewrite: false }]);
  });

  it('does not keep what could be taken: a scheduled row of another audience is taken and laid again with the copy it should have', () => {
    const r = row({ extraGroupIds: [G1] });
    const { decision } = decide([r], [master({ groups: [G2] })]);
    expect(decision.adopt).toEqual([]);
    expect(decision.remove).toEqual([r]);
  });

  it('keeps nothing where nothing stands on the time: a row of a lesson that is gone is only left', () => {
    const attended = row({ attended: true });
    expect(decide([attended], [master({ dayOfWeek: 4 })]).decision.adopt).toEqual([]);
  });
});
