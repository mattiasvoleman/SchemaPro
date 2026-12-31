import { handoverHash } from './handover-hash';

type Preview = Parameters<typeof handoverHash>[0];

const preview = (over: Record<string, unknown> = {}): Preview =>
  ({
    fromDate: '2027-03-01',
    mode: 'DIRECT',
    fromTeacher: { id: 'from' },
    toTeacher: { id: 'to' },
    posts: [],
    lessons: [],
    duties: [{ dutyId: 'd1', selected: true, action: 'MOVE' }],
    shifts: [{ shiftId: 's1', selected: true, action: 'SPLIT', changesFrom: '2027-03-01', blocked: null }],
    classes: [{ groupId: 'c1', selected: true, blocked: null, adds: true, removes: false }],
    exams: [{ examId: 'e1', selected: true, status: 'GOES', blocked: null }],
    ...over,
  }) as unknown as Preview;

const duty = preview().duties[0]!;
const shift = preview().shifts[0]!;
const classRow = preview().classes[0]!;
const exam = preview().exams[0]!;

// The start reads Pröva again and refuses an answer that is not the one the school saw: what comes, goes or is answered otherwise between the two has to show.
describe('what the school saw of the last step', () => {
  it.each<[string, Record<string, unknown>]>([
    ['an uppdrag that came', { duties: [duty, { ...duty, dutyId: 'd2' }] }],
    ['an uppdrag that is split now', { duties: [{ ...duty, action: 'SPLIT' }] }],
    ['a pass that came', { shifts: [shift, { ...shift, shiftId: 's2' }] }],
    ['a pass the board has decided on since', { shifts: [{ ...shift, blocked: 'BOARD_DECISION' }] }],
    ['a pass that changes from another day', { shifts: [{ ...shift, changesFrom: '2027-03-08' }] }],
    ['a klasslärarskap that came', { classes: [classRow, { ...classRow, groupId: 'c2' }] }],
    // Midnight: the date has come, and the leaving teacher is now taken off the class in the run.
    ['a date that has come since', { classes: [{ ...classRow, removes: true }] }],
    ['a successor appointed since', { classes: [{ ...classRow, adds: false }] }],
    ['an exam that came', { exams: [exam, { ...exam, examId: 'e2' }] }],
    ['a successor busy since', { exams: [{ ...exam, status: 'BLOCKED', blocked: 'SUCCESSOR_BUSY' }] }],
    ['a box the answer no longer ticks', { exams: [{ ...exam, selected: false }] }],
  ])('%s is another answer', (_name, over) => {
    expect(handoverHash(preview(over))).not.toBe(handoverHash(preview()));
  });

  it('is the same however the rows are read', () => {
    const two = [duty, { ...duty, dutyId: 'd2' }];
    expect(handoverHash(preview({ duties: [...two].reverse() }))).toBe(handoverHash(preview({ duties: two })));
  });
});
