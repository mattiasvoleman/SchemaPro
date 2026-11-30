import { decidePendingRows, matchPendingRows, mayBeTaken, type PendingRow } from './pending-rows';
import type { PublishedMaster } from './published-grundschema';

/**
 * The edges of pending-rows.ts that pending-rows.spec.ts leaves open (g556: mutants of the comparison that no test, no database probe and no run of the real publication
 * with a comparison to the old code fell on): the very instant a lesson begins, a Sunday lesson, a row that two masters could be and a row that only one is, and the
 * masters an adopted row says changed (none: a regeneration that changes nothing tells nobody).
 */
const TZ = 'Europe/Stockholm';
const NOW = new Date('2096-08-20T08:00:00.000Z');
const G1 = 'group-1';
const G2 = 'group-2';
const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const master = (over: Partial<PublishedMaster> & { groups?: string[] } = {}): PublishedMaster => {
  const { groups = [], ...rest } = over;
  return {
    id: 'm1',
    academicYearId: 'y',
    subjectId: 's1',
    studentGroupId: 'class-a',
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
    participants: [],
    subject: { id: 's1', name: 'Matte' },
    studentGroup: { id: 'class-a', name: '7A' },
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
  subjectId: 's1',
  studentGroupId: 'class-a',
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
const decide = (rows: PendingRow[], masters: PublishedMaster[]) => decidePendingRows(rows, matchPendingRows(rows, masters, TZ, NOW), new Set(), NOW);

describe('pending-rows: the edges', () => {
  it('a row that begins at the very instant of the publication has begun: it may not be taken (the database says startsAt > now too)', () => {
    const beginning = row({ startsAt: NOW, endsAt: new Date(NOW.getTime() + 3600_000) });
    expect(mayBeTaken(beginning, NOW)).toBe(false);
    const decision = decide([beginning], []);
    expect(decision.remove).toEqual([]);
    expect(decision.release).toEqual([beginning.calendarLessonId]);
  });

  it('adopts a Sunday lesson (ISO weekday 7)', () => {
    // 2096-09-09 is the Sunday after Wednesday 2096-09-05; 10:00 in the summer time is 08:00Z.
    const sunday = row({ date: '2096-09-09', startsAt: new Date('2096-09-09T08:00:00.000Z'), endsAt: new Date('2096-09-09T09:00:00.000Z') });
    expect(decide([sunday], [master({ dayOfWeek: 7 })]).adopt.map((item) => item.masterLessonId)).toEqual(['m1']);
  });

  it('a row that two masters could be (a cancelled one, kept by its time) does not make the claim of a master for the row that only it fits', () => {
    // m1 has the class G1, m2 the class G2. The cancelled row has neither: by time and place it could be either (and is adopted by neither). The ordinary row has G1: it is m1's.
    const ambiguous = row({ status: 'CANCELLED' });
    const ordinary = row({ extraGroupIds: [G1] });
    const decision = decide([ambiguous, ordinary], [master({ id: 'm1', groups: [G1] }), master({ id: 'm2', groups: [G2] })]);
    expect(decision.adopt.map((item) => [item.calendarLessonId, item.masterLessonId])).toEqual([[ordinary.calendarLessonId, 'm1']]);
  });

  it('says no master changed when every row is adopted: a regeneration that changes nothing tells nobody', () => {
    const decision = decide([row(), row({ date: '2096-09-12', startsAt: new Date('2096-09-12T08:00:00.000Z'), endsAt: new Date('2096-09-12T09:00:00.000Z') })], [master()]);
    expect(decision.adopt).toHaveLength(2);
    expect([...decision.changedMasterIds]).toEqual([]);
  });
});
