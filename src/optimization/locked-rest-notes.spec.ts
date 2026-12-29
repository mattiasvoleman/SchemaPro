import { lockedRestMessage, lockedRestNotes, TEACHER_REST_SHORT_BY_LOCKS, type LockedRestNight } from './locked-rest-notes';

const night = (more: Partial<LockedRestNight> = {}): LockedRestNight => ({ ruleId: 'r1', userId: 'u1', minutes: 660, firstDay: 1, weeks: 'ALL', ...more });

describe('lockedRestNotes', () => {
  it('is one note a night and teacher, about the teacher and naming nobody yet', () => {
    expect(lockedRestNotes([night({ weeks: 'ODD' })])).toEqual([
      {
        category: 'AVAILABILITY',
        code: TEACHER_REST_SHORT_BY_LOCKS,
        params: { day: 1, weeks: 'ODD', minutes: 660 },
        message: lockedRestMessage(night({ weeks: 'ODD' })),
        requirementIds: [],
        roomIds: [],
        constraintIds: [],
        resourceIds: ['r1'],
        resourceNames: [],
        subjectIds: ['u1'],
      },
    ]);
  });

  it('comes in weekday order, then by rule', () => {
    const notes = lockedRestNotes([night({ firstDay: 3 }), night({ ruleId: 'r2' }), night()]);
    expect(notes.map((note) => [note.params!.day, note.resourceIds[0]])).toEqual([
      [1, 'r1'],
      [1, 'r2'],
      [3, 'r1'],
    ]);
  });

  it('says the nights, the weeks and the minutes in English', () => {
    expect(lockedRestMessage(night())).toBe(
      'Locked lessons leave a teacher less than the 660 minutes of rest their work rule asks between Monday and Tuesday. The week is laid, and that night was not made shorter.',
    );
    expect(lockedRestMessage(night({ firstDay: 4, weeks: 'EVEN' }))).toContain('between Thursday and Friday in even weeks.');
  });
});
