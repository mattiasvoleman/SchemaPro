import { decidePendingRows, matchPendingRows, mayBeRewritten, mayBeTaken, movedAsks, type MovedPass, type PendingRow, type StandingRow } from './pending-rows';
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
/** A row the calendar has of a master beside the ones being decided: the lesson of the week of `week`, given on `date` at `hour` (UTC). */
const standing = (masterLessonId: string, week: string, date = week, hour = 8, status = 'SCHEDULED'): StandingRow => {
  const startsAt = new Date(`${date}T${String(hour).padStart(2, '0')}:00:00.000Z`);
  return { masterLessonId, week, status, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) };
};
const decide = (rows: PendingRow[], masters: PublishedMaster[], taken: string[] = [], stood: StandingRow[] = [], now = NOW) => {
  const match = matchPendingRows(rows, masters, TZ, now);
  return { match, decision: decidePendingRows(rows, match, new Set(taken), now, stood) };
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

describe('a planned pass moved for its date follows its lesson (E9, "Ett flyttat pass följer med när lektionen gjorts om")', () => {
  // Week 36 is Monday 09-03. The lesson is Wednesday 10:00; the pass was moved to the Thursday, or where `over` says.
  const at = (date: string, hour = 8) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00.000Z`);
  const from = { movedFromDate: '2096-09-05', movedFromStart: at('2096-09-05'), movedFromEnd: at('2096-09-05', 9) };
  const stoodAt = (date: string, hour = 8) => ({ date, startsAt: at(date, hour), endsAt: at(date, hour + 1) });
  const pass = (over: Partial<PendingRow> = {}) => row({ ...stoodAt('2096-09-06'), ...from, ...over });
  const came = master({ id: 'came' });
  const thursday = master({ id: 'thursday', dayOfWeek: 4 });
  const who = (rows: PendingRow[], masters: PublishedMaster[], stood: StandingRow[] = [], now = NOW) => {
    // As draft-publish.ts reads them: a row the calendar has takes its day too.
    const taken = stood.map((item) => `${item.masterLessonId}:${item.startsAt.toISOString().slice(0, 10)}`);
    const { decision } = decide(rows, masters, taken, stood, now);
    return { adopt: decision.adopt.map((item) => [item.masterLessonId, item.date]), removed: decision.remove.length };
  };

  it('goes before a cancelled pass moved into the same time, where neither has a lesson left where it came from', () => {
    const moved = (date: string) => ({ movedFromDate: date, movedFromStart: at(date), movedFromEnd: at(date, 9) });
    const cancelled = pass({ calendarLessonId: 'cancelled', status: 'CANCELLED', ...moved('2096-09-03') });
    const planned = pass({ calendarLessonId: 'planned', ...moved('2096-09-04') });
    expect(who([cancelled, planned], [thursday])).toEqual({ adopt: [['thursday', '2096-09-06']], removed: 0 });
  });

  it('is taken by the lesson standing where it was moved from, and stands where it went', () => {
    expect(who([pass()], [came])).toEqual({ adopt: [['came', '2096-09-06']], removed: 0 });
  });

  it('is taken as before when nothing stands where it came from', () => {
    expect(who([pass()], [thursday])).toEqual({ adopt: [['thursday', '2096-09-06']], removed: 0 });
  });

  it('is taken and laid again when the lesson where it came from has another audience, though one of its own stands where it went', () => {
    expect(who([pass()], [master({ id: 'came', groups: [G1] }), thursday])).toEqual({ adopt: [], removed: 1 });
  });

  it('goes to the lesson standing exactly where it went when that one would be laid on top of it, in the same week', () => {
    expect(who([pass()], [came, thursday])).toEqual({ adopt: [['thursday', '2096-09-06']], removed: 0 });
  });

  it('stays with the lesson it came from when the one where it went has a row of that week already, standing or being adopted', () => {
    // Its row of the week was moved to the Friday.
    expect(who([pass()], [came, thursday], [standing('thursday', '2096-09-03', '2096-09-07')]).adopt).toEqual([['came', '2096-09-06']]);
    expect(who([pass()], [came, thursday], [standing('thursday', '2096-09-10', '2096-09-13')]).adopt).toEqual([['thursday', '2096-09-06']]);
    // Two passes that changed places hold each other's lesson out of the way.
    const other = row({ ...stoodAt('2096-09-05'), movedFromDate: '2096-09-06', movedFromStart: at('2096-09-06'), movedFromEnd: at('2096-09-06', 9) });
    expect(who([pass(), other], [came, thursday]).adopt).toEqual([['came', '2096-09-06'], ['thursday', '2096-09-05']]);
  });

  it('is taken when the lesson that stands there has its row under the pass already: the two would be given at once', () => {
    expect(who([pass()], [came, thursday], [standing('thursday', '2096-09-03', '2096-09-06')])).toEqual({ adopt: [], removed: 1 });
    const half = master({ id: 'over', subjectId: 'sv', dayOfWeek: 4, startTime: clock('10:30'), endTime: clock('11:30') });
    expect(who([pass()], [came, half], [standing('over', '2096-09-03', '2096-09-06', 8)])).toEqual({ adopt: [], removed: 1 });
    // A row of it that only meets the pass, or one that is cancelled, is not under it.
    expect(who([pass()], [came, half], [standing('over', '2096-09-03', '2096-09-06', 9)]).removed).toBe(0);
    expect(who([pass()], [came, thursday], [standing('thursday', '2096-09-03', '2096-09-06', 8, 'CANCELLED')])).toEqual({ adopt: [['came', '2096-09-06']], removed: 0 });
    // Nor is one that is under it only as a row being adopted: a pass of that lesson itself, moved from another week to the same time.
    const same = row({ date: '2096-09-06', startsAt: at('2096-09-06'), endsAt: at('2096-09-06', 9) });
    expect(who([pass(), same], [came, thursday])).toEqual({ adopt: [['thursday', '2096-09-06']], removed: 1 });
  });

  it('is taken when a lesson of one of its classes would be laid over it, another subject or an extra class’s: no time gets two', () => {
    const over = (extra: Partial<Parameters<typeof master>[0]>) => master({ id: 'over', dayOfWeek: 4, startTime: clock('10:30'), endTime: clock('11:30'), ...extra });
    expect(who([pass()], [came, over({ subjectId: 'sv' })])).toEqual({ adopt: [], removed: 1 });
    expect(who([pass({ extraGroupIds: [G1] })], [master({ id: 'came', groups: [G1] }), over({ studentGroupId: G1 })])).toEqual({ adopt: [], removed: 1 });
    expect(who([pass()], [came, over({ subjectId: 'sv', studentGroupId: 'class-b', groups: [CLASS_A] })])).toEqual({ adopt: [], removed: 1 });
    // Another class, a time that only meets it, a lesson that does not run that week: nothing is in the way.
    expect(who([pass()], [came, over({ studentGroupId: 'class-b' })]).removed).toBe(0);
    expect(who([pass()], [came, over({ startTime: clock('11:00'), endTime: clock('12:00') })]).removed).toBe(0);
    expect(who([pass()], [came, over({ endDate: new Date('2096-09-05T00:00:00.000Z') })]).removed).toBe(0);
  });

  it('is its lesson’s on a visit to the same time a week later: the lesson lays nothing on a time it is held at', () => {
    const visit = pass(stoodAt('2096-09-12'));
    expect(who([visit], [came])).toEqual({ adopt: [['came', '2096-09-12']], removed: 0 });
    // Not when that lesson has another row of the week the pass came from.
    expect(who([visit], [came], [standing('came', '2096-09-03', '2096-09-04')])).toEqual({ adopt: [], removed: 1 });
  });

  it('once the time it came from has begun, is taken where it went as before, and by the lesson it came from only when nothing there takes it', () => {
    const later = new Date('2096-09-05T12:00:00.000Z');
    const moved = pass(stoodAt('2096-09-13'));
    expect(who([moved], [came, thursday], [], later).adopt).toEqual([['thursday', '2096-09-13']]);
    expect(who([moved], [came], [], later).adopt).toEqual([['came', '2096-09-13']]);
  });

  it('reads of the calendar the weeks the pass came from and stands in, and the day it stands on; nothing where no pass was moved', () => {
    expect(movedAsks(matchPendingRows([pass(stoodAt('2096-09-13'))], [came], TZ, NOW))).toEqual({ days: ['2096-09-13'], weeks: ['2096-09-10', '2096-09-03'] });
    expect(movedAsks(matchPendingRows([row()], [came], TZ, NOW))).toEqual({ days: [], weeks: [] });
    expect(movedAsks({ ...matchPendingRows([row()], [came], TZ, NOW), moved: undefined })).toEqual({ days: [], weeks: [] });
  });

  it('asks the rows of every lesson that could be laid over it', () => {
    const match = matchPendingRows([pass()], [came, master({ id: 'over', subjectId: 'sv', dayOfWeek: 4 })], TZ, NOW);
    expect(match.masterIds.sort()).toEqual(['came', 'over']);
  });

  it('does not count itself as standing on its old time when it was moved within its day and overlaps it', () => {
    const later = pass({ date: '2096-09-05', startsAt: new Date('2096-09-05T08:30:00.000Z'), endsAt: new Date('2096-09-05T09:30:00.000Z') });
    expect(who([later], [came])).toEqual({ adopt: [['came', '2096-09-05']], removed: 0 });
  });

  it('asks again when a pass that gave way was what kept another lesson out from under a pass', () => {
    const other = row({ ...stoodAt('2096-09-05'), movedFromDate: '2096-09-06', movedFromStart: at('2096-09-06'), movedFromEnd: at('2096-09-06', 9) });
    const sv = master({ id: 'over', subjectId: 'sv', dayOfWeek: 4, startTime: clock('10:30'), endTime: clock('11:30') });
    // The first is taken (the Swedish lesson would lie on it), so the other can no longer stay with the Thursday lesson and leave the Wednesday one to be laid under it.
    expect(who([pass(), other], [came, thursday, sv])).toEqual({ adopt: [['came', '2096-09-05']], removed: 1 });
  });

  it('is marked as moved no longer when the lesson standing where it went takes it, and is when its own lesson does', () => {
    const taken = pass();
    expect(decide([taken], [came, thursday]).decision.home).toEqual([taken.calendarLessonId]);
    expect(decide([pass()], [came]).decision.home).toEqual([]);
    expect(decide([pass()], [thursday]).decision.home).toEqual([]);
  });

  it('counts a pass moved back to where it stood as not moved: it is matched as any row, and is no second choice', () => {
    const back = pass(stoodAt('2096-09-05'));
    // A lesson of another subject lies over the Wednesday one: a moved pass would give way to it.
    const sv = master({ id: 'over', subjectId: 'sv', startTime: clock('10:30'), endTime: clock('11:30') });
    const match = matchPendingRows([back], [came, sv], TZ, NOW);
    expect([match.moved?.size, match.viaNewTime?.size]).toEqual([0, 0]);
    expect(who([back], [came, sv])).toEqual({ adopt: [['came', '2096-09-05']], removed: 0 });
  });

  describe('two passes that give way to the same lesson', () => {
    /** Both are moved to the Thursday, where its lesson stands, so each would be its row: neither may have it. */
    const neither = (rows: PendingRow[], masters: PublishedMaster[]) => {
      const match = matchPendingRows(rows, masters, TZ, NOW);
      // Each round of giveWay walks the moved passes once; a test that hangs says nothing, so more rounds than passes fail it.
      let rounds = 0;
      class Counted extends Map<string, MovedPass> {
        [Symbol.iterator]() {
          if (++rounds > 10) throw new Error('giveWay does not come to an end');
          return super[Symbol.iterator]();
        }
      }
      const { adopt, remove } = decidePendingRows(rows, { ...match, moved: new Counted(match.moved) }, new Set(), NOW);
      return { adopt: adopt.map((item) => [item.masterLessonId, item.date]), removed: remove.length };
    };

    it('gives it to neither, and comes to an end: a pass that has gone there is not asked again', () => {
      expect(neither([pass(), pass()], [came, thursday])).toEqual({ adopt: [], removed: 2 });
    });

    it('gives it to neither when they came from different days: the claim is on the day they stand on', () => {
      const tuesday = master({ id: 'tuesday', dayOfWeek: 2 });
      const other = pass({ movedFromDate: '2096-09-04', movedFromStart: at('2096-09-04'), movedFromEnd: at('2096-09-04', 9) });
      expect(neither([pass(), other], [came, tuesday, thursday])).toEqual({ adopt: [], removed: 2 });
    });
  });

  describe('another pass moved into the time it left (granskningen av #861, F1)', () => {
    // A is Wednesday, B Thursday, C Friday. `a` came from A; `b` came from B and stands on A's time.
    const a = (at_ = '2096-09-07') => pass(stoodAt(at_));
    const b = (over: Partial<PendingRow> = {}) => row({ ...stoodAt('2096-09-05'), movedFromDate: '2096-09-06', movedFromStart: at('2096-09-06'), movedFromEnd: at('2096-09-06', 9), ...over });
    const bAgain = master({ id: 'b-again', dayOfWeek: 2 });
    const outcome = (rows: PendingRow[], masters: PublishedMaster[]) => {
      const { decision } = decide(rows, masters);
      return { adopt: decision.adopt.map((item) => [item.calendarLessonId, item.masterLessonId, item.date]), remove: decision.remove.map((item) => item.calendarLessonId) };
    };

    it('R1: keeps the pass that follows its lesson, and takes the one moved into the time it left, whose lesson was given a new time', () => {
      const [first, second] = [a(), b()];
      expect(outcome([first, second], [came, bAgain])).toEqual({ adopt: [[first.calendarLessonId, 'came', '2096-09-07']], remove: [second.calendarLessonId] });
    });

    it('R2 and R2b: two passes that changed places, the second lesson given a new time or removed: the first is kept and the second taken', () => {
      for (const masters of [[came, bAgain], [came]]) {
        const [first, second] = [a('2096-09-06'), b()];
        expect(outcome([first, second], masters)).toEqual({ adopt: [[first.calendarLessonId, 'came', '2096-09-06']], remove: [second.calendarLessonId] });
      }
    });

    it('T3b: three in a ring, the third lesson given a new time: the two whose lessons stand are kept, the third is taken', () => {
      const first = a('2096-09-06');
      const third = row({ ...stoodAt('2096-09-05'), movedFromDate: '2096-09-07', movedFromStart: at('2096-09-07'), movedFromEnd: at('2096-09-07', 9) });
      const second = b(stoodAt('2096-09-07'));
      expect(outcome([first, third, second], [came, thursday, master({ id: 'c-again', dayOfWeek: 2 })])).toEqual({
        adopt: [
          [first.calendarLessonId, 'came', '2096-09-06'],
          [second.calendarLessonId, 'thursday', '2096-09-07'],
        ],
        remove: [third.calendarLessonId],
      });
    });

    it('gives the lesson to the pass moved into the time when the one that came from there gives way for another reason', () => {
      const [first, second] = [a('2096-09-06'), b()];
      const sv = master({ id: 'over', subjectId: 'sv', dayOfWeek: 4, startTime: clock('10:30'), endTime: clock('11:30') });
      expect(outcome([first, second], [came, sv])).toEqual({ adopt: [[second.calendarLessonId, 'came', '2096-09-05']], remove: [first.calendarLessonId] });
    });

    it('yields to a row that was never moved and stands on the lesson, so that the two claims do not take both', () => {
      const still = row({ ...stoodAt('2096-09-05') });
      const moved = a();
      expect(outcome([moved, still], [came])).toEqual({ adopt: [[still.calendarLessonId, 'came', '2096-09-05']], remove: [moved.calendarLessonId] });
    });

    it('is the second choice too when the time it came from has begun and a lesson stands where it went', () => {
      const later = new Date('2096-09-05T12:00:00.000Z');
      // `old` came from a Wednesday that has begun and stands on the Thursday of the week after; that Thursday's own pass was moved to the Friday.
      const old = pass(stoodAt('2096-09-13'));
      const own = row({ ...stoodAt('2096-09-14'), movedFromDate: '2096-09-13', movedFromStart: at('2096-09-13'), movedFromEnd: at('2096-09-13', 9) });
      const { decision } = decide([old, own], [came, thursday], [], [], later);
      expect(decision.adopt.map((item) => [item.calendarLessonId, item.masterLessonId])).toEqual([[own.calendarLessonId, 'thursday']]);
      expect(decision.remove.map((item) => item.calendarLessonId)).toEqual([old.calendarLessonId]);
    });
  });

  describe('a half class shares its pupils with its class (granskningen av #861, F2)', () => {
    const half = (id: string) => ({ studentGroupId: id, studentGroup: { id, name: id, halfOfId: CLASS_A } });
    const lessonOf = (id: string, over: Partial<PublishedMaster> = {}) => master({ id, ...half(id), ...over });
    const thursdayHalf = lessonOf('half-1', { dayOfWeek: 4 });

    it('takes a whole class’s pass that a lesson of one of its halves would be laid over', () => {
      expect(who([pass()], [came, thursdayHalf])).toEqual({ adopt: [], removed: 1 });
      expect(matchPendingRows([pass()], [came, thursdayHalf], TZ, NOW).masterIds.sort()).toEqual(['came', 'half-1']);
    });

    it('takes a half’s pass that a lesson of the whole class would be laid over', () => {
      expect(who([pass({ studentGroupId: 'half-1' })], [lessonOf('half-1'), thursday])).toEqual({ adopt: [], removed: 1 });
    });

    it('leaves the two halves of one class to lie on the same time: they share nobody', () => {
      expect(who([pass({ studentGroupId: 'half-1' })], [lessonOf('half-1'), lessonOf('half-2', { dayOfWeek: 4 })])).toEqual({ adopt: [['half-1', '2096-09-06']], removed: 0 });
    });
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
