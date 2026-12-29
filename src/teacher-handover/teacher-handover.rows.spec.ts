import { classifyDatedRows, joinsSuccessor, rowRolesAfter, rowRolesOf, settleRows, writesRow, type DatedRow } from './teacher-handover.rows';

/*
 * WHICH DATED ROWS A HANDOVER WRITES, AND WHAT IT WRITES ON THEM. The rule of a row somebody stands in on (M1): the leaving teacher who is still on the row is swapped
 * for the successor, and the vikarie stays; a row whose vikarie is for the leaving teacher, who is then not on it, is left as it is.
 */

const NOW = new Date('2027-01-05T10:00:00.000Z');
const choice = { fromId: 'from', toId: 'to', now: NOW, movingIds: new Set(['master']), leavingIds: new Set(['master']), clashingIds: new Set<string>(), everything: true };

const row = (teachers: DatedRow['teachers'], over: Partial<DatedRow> = {}): DatedRow => ({
  id: 'r1',
  date: new Date('2027-01-12T00:00:00.000Z'),
  startsAt: new Date('2027-01-12T08:00:00.000Z'),
  endsAt: new Date('2027-01-12T09:00:00.000Z'),
  status: 'SCHEDULED',
  masterLessonId: 'master',
  subjectId: 's',
  studentGroupId: 'g',
  teachers,
  _count: { attendanceRecords: 0 },
  ...over,
});

const judged = (entry: DatedRow) => classifyDatedRows([entry], choice).classified[0]!;

describe('a row somebody stands in on (M1)', () => {
  const coBesideVikarie = row([
    { teacherId: 'from', role: 'ASSISTANT' },
    { teacherId: 'sub', role: 'SUBSTITUTE' },
  ]);

  it('writes the successor in the co-teacher’s place while somebody stands in for the lead, and keeps the vikarie', () => {
    const entry = judged(coBesideVikarie);
    expect(entry.kind).toBe('TAKEN_OVER');
    expect(writesRow(entry, 'from', 'to')).toBe(true);
    expect(rowRolesAfter(rowRolesOf(coBesideVikarie.teachers, 'from', 'to'), { otherLead: false, successorLeads: false })).toEqual({ from: null, to: 'ASSISTANT' });
  });

  it('writes a cancelled one as well', () => {
    const entry = judged(row(coBesideVikarie.teachers, { status: 'CANCELLED' }));
    expect(entry.kind).toBe('CANCELLED');
    expect(writesRow(entry, 'from', 'to')).toBe(true);
  });

  it('leaves the row where the vikarie has the leaving teacher’s place', () => {
    const entry = judged(
      row([
        { teacherId: 'x', role: 'LEAD' },
        { teacherId: 'sub', role: 'SUBSTITUTE' },
      ]),
    );
    expect(entry.kind).toBe('OTHER_SUBSTITUTE');
    expect(writesRow(entry, 'from', 'to')).toBe(false);
  });

  it('leaves a cancelled row whose vikarie is for the leaving teacher', () => {
    const entry = judged(row([{ teacherId: 'sub', role: 'SUBSTITUTE' }], { status: 'CANCELLED' }));
    expect(writesRow(entry, 'from', 'to')).toBe(false);
  });

  it('counts the successor’s clash of a swapped row as of any other', () => {
    expect(joinsSuccessor(judged(coBesideVikarie), 'to')).toBe(true);
    const theirs = [{ id: 'own', date: coBesideVikarie.date, startsAt: coBesideVikarie.startsAt, endsAt: coBesideVikarie.endsAt, subjectId: 's', studentGroupId: 'h' }];
    const settled = settleRows([judged(coBesideVikarie)], theirs, 'to');
    expect(settled.going).toEqual([]);
    expect(settled.busy.map((entry) => entry.row.id)).toEqual(['r1']);
  });
});
