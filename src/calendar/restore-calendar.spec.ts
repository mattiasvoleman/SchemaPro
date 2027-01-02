import { ConflictException } from '@nestjs/common';
import * as breather from '../common/breather';
import {
  lessonKey,
  moveRows,
  pairTemplates,
  planMoves,
  requireHandWorkAccepted,
  RESTORE_LOSES_HAND_WORK,
  tellFamilies,
  templateKey,
  type MovableRow,
  type MovedLesson,
  type TemplateFields,
} from './restore-calendar';
import { NOT_MOVED } from './moved-from';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const D = '00000000-0000-4000-8000-00000000000d';

/** A Monday lesson of one class: everything a calendar row is made of. */
const template = (over: Partial<TemplateFields> = {}): TemplateFields => ({
  subjectId: 'subject-1',
  studentGroupId: 'group-1',
  teacherId: 'teacher-1',
  coTeacherId: null,
  roomId: 'room-1',
  dayOfWeek: 1,
  startTime: '08:00',
  endTime: '09:00',
  isParked: false,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

describe('templateKey: "the same template" is everything a calendar row is made of', () => {
  it('is the same for the same lesson, whatever order its groups and pupils come in', () => {
    expect(templateKey(template({ extraGroupIds: ['g2', 'g1'], studentIds: ['p2', 'p1'] }))).toBe(
      templateKey(template({ extraGroupIds: ['g1', 'g2'], studentIds: ['p1', 'p2'] })),
    );
  });

  // Each of these is a field the calendar row is made of (CalendarService.materialise): a restore that read two lessons as the same when one
  // of them differs here would carry the published rows to a template that says something other than they do, and nothing would show it.
  it.each<[string, Partial<TemplateFields>]>([
    ['subject', { subjectId: 'subject-2' }],
    ['class', { studentGroupId: 'group-2' }],
    ['teacher', { teacherId: 'teacher-2' }],
    ['no teacher', { teacherId: null }],
    ['co-teacher', { coTeacherId: 'teacher-3' }],
    ['room', { roomId: 'room-2' }],
    ['no room', { roomId: null }],
    ['weekday', { dayOfWeek: 2 }],
    ['start', { startTime: '08:05' }],
    ['end', { endTime: '09:05' }],
    ['weeks', { recurrence: 'ODD_WEEKS' }],
    ['first day', { startDate: '2026-09-01' }],
    ['last day', { endDate: '2026-12-18' }],
    ['another group on it', { extraGroupIds: ['g1'] }],
    ['a pupil named on it', { studentIds: ['p1'] }],
    ['being on the tray (a parked lesson publishes nothing)', { isParked: true }],
  ])('differs when the %s differs', (_field, over) => {
    expect(templateKey(template(over))).not.toBe(templateKey(template()));
  });
});

describe('lessonKey: "the same lesson, moved" is what a calendar row cannot be moved out of', () => {
  // A row is one class's lesson in one subject and carries its own copy of the other groups and the named pupils (a hand edit does not
  // rewrite them): a restore that read two lessons differing here as one lesson would move rows to a lesson whose class, subject or audience is
  // not theirs.
  it.each<[string, Partial<TemplateFields>]>([
    ['subject', { subjectId: 'subject-2' }],
    ['class', { studentGroupId: 'group-2' }],
    ['another group on it', { extraGroupIds: ['g1'] }],
    ['a pupil named on it', { studentIds: ['p1'] }],
  ])('differs when the %s differs', (_field, over) => {
    expect(lessonKey(template(over))).not.toBe(lessonKey(template()));
  });

  // And what a move changes is not in it.
  it.each<[string, Partial<TemplateFields>]>([
    ['teacher', { teacherId: 'teacher-2' }],
    ['co-teacher', { coTeacherId: 'teacher-3' }],
    ['room', { roomId: 'room-2' }],
    ['weekday', { dayOfWeek: 2 }],
    ['start', { startTime: '08:05' }],
    ['end', { endTime: '09:05' }],
    ['weeks', { recurrence: 'ODD_WEEKS' }],
    ['first day', { startDate: '2026-09-01' }],
    ['last day', { endDate: '2026-12-18' }],
    // A lesson on the tray keeps the rows it was published with, and one laid back moves them (g527): it is the same lesson.
    ['being on the tray', { isParked: true }],
  ])('is the same when the %s differs', (_field, over) => {
    expect(lessonKey(template(over))).toBe(lessonKey(template()));
  });
});

describe('pairTemplates', () => {
  it('takes over every row of a lesson the version holds unchanged, and replaces none', () => {
    const current = [{ id: A, ...template() }, { id: B, ...template({ dayOfWeek: 3 }) }];
    const pairing = pairTemplates(current, [template({ dayOfWeek: 3 }), template()]);
    expect(pairing.from).toEqual([{ id: B, exact: true }, { id: A, exact: true }]);
    expect(pairing.replaced).toEqual([]);
  });

  it('moves the rows of a lesson the version has on another place, and replaces a lesson it leaves out', () => {
    const current = [{ id: A, ...template() }, { id: B, ...template({ dayOfWeek: 3 }) }, { id: C, ...template({ subjectId: 'subject-2' }) }];
    const pairing = pairTemplates(current, [template(), template({ dayOfWeek: 3, roomId: 'room-2' })]);
    expect(pairing.from).toEqual([{ id: A, exact: true }, { id: B, exact: false }]);
    expect(pairing.replaced).toEqual([C]);
  });

  it('takes over nothing for a lesson that is new, and moves nothing to a lesson of another class, subject or audience', () => {
    const current = [{ id: A, ...template() }];
    const pairing = pairTemplates(current, [
      template({ subjectId: 'subject-2' }),
      template({ studentGroupId: 'group-2' }),
      template({ extraGroupIds: ['g1'] }),
      template({ studentIds: ['p1'] }),
    ]);
    expect(pairing.from).toEqual([null, null, null, null]);
    expect(pairing.replaced).toEqual([A]);
  });

  // The restore of the version from before a Ta in (the Ångra of E7a): the lesson was on the tray, and Ta in laid it. A lesson on the tray keeps the rows it
  // was published with, so the version's parked lesson is the year's placed lesson, and its rows go back to where the version has them.
  it.each<[string, Partial<TemplateFields>, Partial<TemplateFields>]>([
    ['parked in the version, placed now', { isParked: true }, { dayOfWeek: 4, startTime: '13:00', endTime: '14:00' }],
    ['placed in the version, parked now', { dayOfWeek: 4, startTime: '13:00', endTime: '14:00' }, { isParked: true }],
  ])('pairs a lesson that is %s as one lesson moved, and not as a lesson that went and one that came (g527)', (_what, inVersion, inYear) => {
    const pairing = pairTemplates([{ id: A, ...template(inYear) }], [template(inVersion)]);
    expect(pairing.from).toEqual([{ id: A, exact: false }]);
    expect(pairing.replaced).toEqual([]);
  });

  it('pairs one to one: two equal lessons in the version take two lessons of the year, and a third has none', () => {
    const current = [{ id: C, ...template() }, { id: A, ...template() }];
    const pairing = pairTemplates(current, [template(), template(), template()]);
    // In the order of the ids, so the same lesson takes the same rows every time.
    expect(pairing.from).toEqual([{ id: A, exact: true }, { id: C, exact: true }, null]);
    expect(pairing.replaced).toEqual([]);
  });

  it('leaves one of two equal lessons of the year to be replaced when the version holds one', () => {
    const current = [{ id: A, ...template() }, { id: B, ...template() }];
    const pairing = pairTemplates(current, [template()]);
    expect(pairing.from).toEqual([{ id: A, exact: true }]);
    expect(pairing.replaced).toEqual([B]);
  });

  it('is empty for an empty year and for an empty version', () => {
    expect(pairTemplates([], [template()])).toEqual({ from: [null], replaced: [] });
    expect(pairTemplates([{ id: D, ...template() }], [])).toEqual({ from: [], replaced: [D] });
  });

  describe('a lesson that has been moved takes the rows of the lesson it is most like', () => {
    // A class with its subject twice a week: Monday 08:00 in room 1 and Wednesday 10:00 in room 2.
    const monday = template();
    const wednesday = template({ dayOfWeek: 3, startTime: '10:00', endTime: '11:00', roomId: 'room-2' });

    it('pairs by what a move leaves alone: a Monday lesson that went to Tuesday is the Monday lesson, not the Wednesday one', () => {
      const current = [{ id: A, ...monday }, { id: B, ...wednesday }];
      const pairing = pairTemplates(current, [template({ dayOfWeek: 2 }), wednesday]);
      expect(pairing.from).toEqual([{ id: A, exact: false }, { id: B, exact: true }]);
      expect(pairing.replaced).toEqual([]);
    });

    it('lets the exact one go first: the Wednesday lesson is not given to a restored lesson that is alike in more fields', () => {
      const current = [{ id: A, ...monday }, { id: B, ...wednesday }];
      // The version's first lesson is alike the year's Wednesday lesson in its room and times, and alike the Monday lesson in its day: but
      // the Wednesday lesson is the version's second lesson, unchanged.
      const pairing = pairTemplates(current, [template({ startTime: '10:00', endTime: '11:00', roomId: 'room-2' }), wednesday]);
      expect(pairing.from).toEqual([{ id: A, exact: false }, { id: B, exact: true }]);
    });

    it('picks the most alike of the lessons left, and when they are alike alike, the lower id and the first of the version', () => {
      const current = [{ id: B, ...template({ teacherId: 'teacher-2' }) }, { id: A, ...template({ teacherId: 'teacher-3' }) }];
      const pairing = pairTemplates(current, [template({ dayOfWeek: 4 }), template({ dayOfWeek: 5 })]);
      expect(pairing.from).toEqual([{ id: A, exact: false }, { id: B, exact: false }]);
      expect(pairTemplates(current, [template({ dayOfWeek: 4 }), template({ dayOfWeek: 5 })])).toEqual(pairing);
    });

    it('breaks what is still a tie by the nearer hour, not by the lower id: the lesson at 08:00 is the lesson the version has at 08:10, whichever id it has (g543)', () => {
      // Two lessons of a subject on one morning, 08:00 and 09:00, and a version that has one lesson, at 08:10: no day, start or end is the same as either
      // lesson's, and the people and the weeks are the same, so both are as alike. The lower id is the 09:00 lesson in one of the two orders, and was given the
      // 08:00 lesson's rows.
      const early = template({ startTime: '08:00', endTime: '09:00' });
      const late = template({ startTime: '09:00', endTime: '10:00' });
      for (const [earlyId, lateId] of [[B, A], [A, B]]) {
        const pairing = pairTemplates([{ id: earlyId!, ...early }, { id: lateId!, ...late }], [template({ startTime: '08:10', endTime: '09:10' })]);
        expect(pairing.from).toEqual([{ id: earlyId, exact: false }]);
        expect(pairing.replaced).toEqual([lateId]);
      }
    });

    it('prefers the lesson that is most alike to the one with the lower id', () => {
      // Two lessons of the same class and subject, and the year's lower id is the Wednesday lesson. The version has each of them a day later or
      // earlier: pairing in the order of the ids would give the Tuesday lesson the Wednesday lesson's rows.
      const wednesday = template({ dayOfWeek: 3, startTime: '10:00', endTime: '11:00', roomId: 'room-2' });
      const current = [{ id: A, ...wednesday }, { id: B, ...template() }];
      const pairing = pairTemplates(current, [template({ dayOfWeek: 2 }), { ...wednesday, dayOfWeek: 4 }]);
      expect(pairing.from).toEqual([{ id: B, exact: false }, { id: A, exact: false }]);
    });

    // Two sessions of one class and subject at the same hour on different days (a fixed slot grid has many), the rooms or the teachers of the two
    // swapped, as when the version before a room optimisation is restored. Every field but the place ties, and the tie was the order of the ids and of the
    // version: half the time the Monday rows went to the Wednesday and the Wednesday rows to the Monday, with their vikarie, their note and their lesson log.
    it.each<[string, Partial<TemplateFields>, Partial<TemplateFields>]>([
      ['rooms', { roomId: 'room-1' }, { roomId: 'room-2' }],
      ['teachers', { teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }],
    ])('keeps a row on its day and hour when two sessions at one hour have swapped %s: the place is what a row stands on, not who or where', (_what, first, second) => {
      const monday = template(first);
      const wednesday = template({ dayOfWeek: 3, ...second });
      // The year has them swapped, and the Wednesday lesson has the lower id.
      const current = [
        { id: A, ...template({ dayOfWeek: 3, ...first }) },
        { id: B, ...template(second) },
      ];
      for (const restored of [[monday, wednesday], [wednesday, monday]]) {
        const pairing = pairTemplates(current, restored);
        expect(pairing.from[restored.indexOf(wednesday)]).toEqual({ id: A, exact: false });
        expect(pairing.from[restored.indexOf(monday)]).toEqual({ id: B, exact: false });
      }
    });

    // Each field of the likeness counts, and is held by a test of its own (g527: taken out one at a time, not one of them was missed by a test). Two lessons that
    // stand at the same place and differ from each other in the one field, a restored lesson that is moved and has the one the higher id has: the higher id
    // is the lesson it is most like, so it is the one that gives its rows.
    it.each<[string, Partial<TemplateFields>]>([
      ['teacher', { teacherId: 'teacher-2' }],
      ['co-teacher', { coTeacherId: 'teacher-3' }],
      ['room', { roomId: 'room-2' }],
      ['weeks', { recurrence: 'ODD_WEEKS' }],
      ['first day', { startDate: '2026-09-01' }],
      ['last day', { endDate: '2026-12-18' }],
    ])('counts the %s: of two lessons that differ in it, the restored lesson that has it takes the rows of the one that has it too', (_field, over) => {
      const current = [{ id: A, ...template() }, { id: B, ...template(over) }];
      const pairing = pairTemplates(current, [template({ ...over, dayOfWeek: 2 })]);
      expect(pairing.from).toEqual([{ id: B, exact: false }]);
      expect(pairing.replaced).toEqual([A]);
    });

    // And the place, which counts before them: the lesson that stands where the restored one does gives its rows, whatever else they have in common.
    it.each<[string, Partial<TemplateFields>]>([
      ['weekday', { dayOfWeek: 3 }],
      ['start', { startTime: '10:00' }],
      ['end', { endTime: '11:00' }],
    ])('counts the %s of the place: the lesson that stands where the restored lesson does gives its rows, though the other has the same room', (_field, place) => {
      const current = [{ id: A, ...template() }, { id: B, ...template(place) }];
      const pairing = pairTemplates(current, [template({ ...place, roomId: 'room-2' })]);
      expect(pairing.from).toEqual([{ id: B, exact: false }]);
      expect(pairing.replaced).toEqual([A]);
    });

    it('reads the other groups and the named pupils of a lesson in any order: the lesson is the same lesson', () => {
      expect(lessonKey(template({ extraGroupIds: ['g2', 'g1'], studentIds: ['p2', 'p1'] }))).toBe(lessonKey(template({ extraGroupIds: ['g1', 'g2'], studentIds: ['p1', 'p2'] })));
      const current = [{ id: A, ...template({ extraGroupIds: ['g2', 'g1'], studentIds: ['p2', 'p1'] }) }];
      const pairing = pairTemplates(current, [template({ extraGroupIds: ['g1', 'g2'], studentIds: ['p1', 'p2'], dayOfWeek: 2 })]);
      expect(pairing.from).toEqual([{ id: A, exact: false }]);
    });

    it('still pairs by the people when the place is the same: two lessons at one hour on one day, one of them with a new room', () => {
      // Two lessons of one class and subject at the same place (a lesson twice over, or a subject taught in two groups of the same class): the place ties, so what
      // is left decides.
      const current = [{ id: A, ...template({ roomId: 'room-1', teacherId: 'teacher-1' }) }, { id: B, ...template({ roomId: 'room-2', teacherId: 'teacher-2' }) }];
      const pairing = pairTemplates(current, [template({ roomId: 'room-3', teacherId: 'teacher-2' }), template({ roomId: 'room-4', teacherId: 'teacher-1' })]);
      expect(pairing.from).toEqual([{ id: B, exact: false }, { id: A, exact: false }]);
    });

    it('moves a lesson one to one: a third lesson of the version beside two of the year is new', () => {
      const current = [{ id: A, ...monday }, { id: B, ...wednesday }];
      const pairing = pairTemplates(current, [template({ dayOfWeek: 2 }), template({ dayOfWeek: 4 }), template({ dayOfWeek: 5 })]);
      expect(pairing.from.filter((match) => match !== null)).toHaveLength(2);
      expect(pairing.from.filter((match) => match === null)).toHaveLength(1);
      expect(pairing.replaced).toEqual([]);
    });
  });
});

describe('planMoves: where the rows of a lesson that was moved go', () => {
  const NOW = new Date('2026-11-02T06:00:00Z');
  const STOCKHOLM = 'Europe/Stockholm';
  const NONE = { rewrite: [], create: [] };
  const from = (over: Partial<TemplateFields> = {}) => ({ id: A, ...template(over) });
  const to = (over: Partial<TemplateFields> = {}) => ({ id: B, ...template(over) });
  const moved = (before: Partial<TemplateFields>, after: Partial<TemplateFields>): MovedLesson => ({ from: from(before), to: to(after) });
  /** A published Monday lesson 08:00-09:00 in Stockholm (winter time, UTC+1), in room 1, with teacher 1 as lead. */
  const monday = (id: string, date: string, over: Partial<MovableRow> = {}): MovableRow => ({
    id,
    date: new Date(`${date}T00:00:00Z`),
    startsAt: new Date(`${date}T07:00:00Z`),
    endsAt: new Date(`${date}T08:00:00Z`),
    roomId: 'room-1',
    teachers: [{ teacherId: 'teacher-1', role: 'LEAD' }],
    ...NOT_MOVED,
    ...over,
  });

  it('puts a row on the restored weekday of its own week, at the restored hour in the school’s clock', () => {
    const plan = planMoves([monday('r1', '2026-11-09')], moved({}, { dayOfWeek: 3, startTime: '10:00', endTime: '11:00' }), STOCKHOLM, NOW);
    expect(plan.writes).toEqual([
      { id: 'r1', date: '2026-11-11', startsAt: new Date('2026-11-11T09:00:00Z'), endsAt: new Date('2026-11-11T10:00:00Z'), roomId: 'room-1' },
    ]);
    expect(plan.landedOn).toEqual(['2026-11-11']);
    expect(plan.moved).toBe(1);
  });

  it('puts a row that stands on another weekday than its lesson (an earlier move carried it there) on the restored weekday of its own week', () => {
    // The lesson is a Monday lesson, but this row was carried to Tuesday the 10th: it is moved to the Wednesday of its own week, not two days on.
    const tuesday = monday('r1', '2026-11-10', { startsAt: new Date('2026-11-10T07:00:00Z'), endsAt: new Date('2026-11-10T08:00:00Z') });
    const plan = planMoves([tuesday], moved({ dayOfWeek: 1 }, { dayOfWeek: 3 }), STOCKHOLM, NOW);
    expect(plan.writes).toEqual([expect.objectContaining({ date: '2026-11-11' })]);
  });

  // A room given for a day (A4b) that the restored lesson has as its own is not a new room any more, though the row stands where it stood.
  it.each([
    ['is the restored lesson’s: written, for the mark to be taken off', 'room-2', 1],
    ['is not: left as it is', 'room-3', 0],
  ])('writes a row that keeps its place when the room it was given for the day %s', (_what, roomId, written) => {
    const row = monday('r1', '2026-11-09', { roomId, roomChangedFromId: 'room-9' });
    const plan = planMoves([row], moved({}, { roomId: 'room-2' }), STOCKHOLM, NOW);
    expect(plan.writes.map((write) => write.roomId)).toEqual(written ? ['room-2'] : []);
  });

  it('writes a moved row that stays in the room it was given for the day, where that is the restored lesson’s: the mark is taken off', () => {
    const row = monday('r1', '2026-11-11', {
      startsAt: new Date('2026-11-11T09:00:00Z'),
      endsAt: new Date('2026-11-11T10:00:00Z'),
      roomId: 'room-2',
      movedFromDate: new Date('2026-11-09T00:00:00Z'),
      movedFromStartsAt: new Date('2026-11-09T07:00:00Z'),
      movedFromEndsAt: new Date('2026-11-09T08:00:00Z'),
      movedFromRoomId: 'room-3',
      roomChangedFromId: 'room-3',
    });
    const plan = planMoves([row], moved({}, { roomId: 'room-2' }), STOCKHOLM, NOW);
    expect(plan.writes).toEqual([expect.objectContaining({ id: 'r1', roomId: 'room-2', staysMoved: true, movedFromRoomId: 'room-3' })]);
  });

  describe('NO TWIN: a row that changes day is not carried beside a row of the lesson that stays (propagateTemplateChange does the same)', () => {
    const thursday = (id: string, date: string) => monday(id, date, { startsAt: new Date(`${date}T14:00:00Z`), endsAt: new Date(`${date}T15:00:00Z`) });
    // The lesson is restored from Thursday to Wednesday: Thursday 12 November lands on Wednesday 11 November, and so does Thursday 19 on the 18th.
    const back = moved({ dayOfWeek: 4 }, { dayOfWeek: 3, startTime: '10:00', endTime: '11:00' });

    it('takes the row that would land on a day where a row stays (cancelled, with a register), and moves the others', () => {
      const plan = planMoves([thursday('twin', '2026-11-12'), thursday('moves', '2026-11-19')], back, STOCKHOLM, NOW, new Set(['2026-11-11']));
      expect(plan.writes.map((write) => write.id)).toEqual(['moves']);
      expect(plan.stale).toEqual(['twin']);
      expect(plan.landedOn).toEqual(['2026-11-18']);
      expect(plan.moved).toBe(1);
    });

    it('does not take a row for a row of the lesson that stays on another day, and asks nothing when nothing stays', () => {
      const plan = planMoves([thursday('r1', '2026-11-12')], back, STOCKHOLM, NOW, new Set(['2026-11-12']));
      expect(plan.stale).toEqual([]);
      expect(plan.writes.map((write) => write.id)).toEqual(['r1']);
      expect(planMoves([thursday('r1', '2026-11-12')], back, STOCKHOLM, NOW).stale).toEqual([]);
    });

    it('takes a row beside a row that is already on the restored weekday (reconcilable, it stays), and of two that land together the one that stood earlier keeps the day', () => {
      const onDay = monday('on-day', '2026-11-11', { startsAt: new Date('2026-11-11T09:00:00Z'), endsAt: new Date('2026-11-11T10:00:00Z') });
      expect(planMoves([onDay, thursday('beside', '2026-11-12')], back, STOCKHOLM, NOW).stale).toEqual(['beside']);
      const tuesday = monday('tue', '2026-11-17', { startsAt: new Date('2026-11-17T09:00:00Z'), endsAt: new Date('2026-11-17T10:00:00Z') });
      const plan = planMoves([thursday('thu', '2026-11-19'), tuesday], back, STOCKHOLM, NOW);
      expect(plan.stale).toEqual(['thu']);
      expect(plan.writes.map((write) => write.id)).toEqual(['tue']);
    });

    it('of two that land together keeps the one that carries most of its day, whichever stood earlier: a vikarie, a note or a room of its own (g641 L-6)', () => {
      const tuesday = monday('tue', '2026-11-17', { startsAt: new Date('2026-11-17T09:00:00Z'), endsAt: new Date('2026-11-17T10:00:00Z') });
      const withVikarie = thursday('thu', '2026-11-19');
      withVikarie.teachers = [{ teacherId: 'vikarie', role: 'SUBSTITUTE' }];
      for (const [kind, heavy] of [
        ['a vikarie', withVikarie],
        ['a note', { ...thursday('thu', '2026-11-19'), noted: true }],
        ['a room of its own', { ...thursday('thu', '2026-11-19'), roomId: 'room-2' }],
      ] as const) {
        const plan = planMoves([tuesday, heavy], back, STOCKHOLM, NOW);
        expect([kind, plan.stale, plan.writes.map((write) => write.id)]).toEqual([kind, ['tue'], ['thu']]);
      }
      // Equal weight: the one that stood earlier keeps the day, as before.
      expect(planMoves([tuesday, thursday('thu', '2026-11-19')], back, STOCKHOLM, NOW).stale).toEqual(['thu']);
      // And a row beside one that stays is taken whatever it carries.
      const onDay = monday('on-day', '2026-11-18', { startsAt: new Date('2026-11-18T09:00:00Z'), endsAt: new Date('2026-11-18T10:00:00Z') });
      expect(planMoves([onDay, withVikarie], back, STOCKHOLM, NOW).stale).toEqual(['thu']);
    });

    it('names the rows that compete for a day no row stays on, and weighs them with what is asked of them (a lesson log, a request: dayWorkOf), whichever stood earlier', () => {
      const tuesday = monday('tue', '2026-11-17', { startsAt: new Date('2026-11-17T09:00:00Z'), endsAt: new Date('2026-11-17T10:00:00Z') });
      const thu = thursday('thu', '2026-11-19');
      const first = planMoves([tuesday, thu], back, STOCKHOLM, NOW);
      expect(first.rivals.sort()).toEqual(['thu', 'tue']);
      expect(first.stale).toEqual(['thu']);
      const asked = planMoves([tuesday, thu], back, STOCKHOLM, NOW, new Set(), new Map([['thu', 1]]));
      expect(asked.stale).toEqual(['tue']);
      expect(asked.writes.map((write) => write.id)).toEqual(['thu']);
      // No rival: a row beside one that stays, or one alone on its day.
      expect(planMoves([thu], back, STOCKHOLM, NOW).rivals).toEqual([]);
      expect(planMoves([tuesday, thu], back, STOCKHOLM, NOW, new Set(['2026-11-18'])).rivals).toEqual([]);
    });

    it('a moved pass that stays and is held takes the time it stands at, not the day: rows that would land on that time are taken and compete for nothing', () => {
      const tuesday = monday('tue', '2026-11-17', { startsAt: new Date('2026-11-17T09:00:00Z'), endsAt: new Date('2026-11-17T10:00:00Z') });
      // Week 46's lesson, moved from its restored place (Wednesday 11 November 10:00) to Wednesday 18 November: it stays.
      const visitor = (hour: string, end: string) =>
        monday('visitor', '2026-11-18', {
          startsAt: new Date(`2026-11-18T${hour}:00Z`),
          endsAt: new Date(`2026-11-18T${end}:00Z`),
          movedFromDate: new Date('2026-11-11T00:00:00Z'),
          movedFromStartsAt: new Date('2026-11-11T09:00:00Z'),
          movedFromEndsAt: new Date('2026-11-11T10:00:00Z'),
          movedFromRoomId: 'room-1',
        });
      const atItsTime = planMoves([visitor('09', '10'), tuesday, thursday('thu', '2026-11-19')], back, STOCKHOLM, NOW);
      expect([atItsTime.stale.sort(), atItsTime.writes, atItsTime.rivals]).toEqual([['thu', 'tue'], [], []]);
      // At another hour of that day it takes none of them: the two compete for the day as they would alone.
      const another = planMoves([visitor('12', '13'), tuesday, thursday('thu', '2026-11-19')], back, STOCKHOLM, NOW);
      expect([another.stale, another.writes.map((write) => write.id), another.rivals.sort()]).toEqual([['thu'], ['tue'], ['thu', 'tue']]);
    });

    it('moveRows asks what the rival rows carry in one statement pair, only when two rows compete for a day, and plans again with it', async () => {
      const row = (id: string, date: string, hour: string) => ({ id, masterLessonId: B, date: new Date(`${date}T00:00:00Z`), startsAt: new Date(`${date}T${hour}:00Z`), endsAt: new Date(`${date}T${hour}:00Z`), roomId: 'room-1', teachers: [] });
      const tuesday = row('tue', '2026-11-17', '09');
      const thu = row('thu', '2026-11-19', '14');
      const answers: Record<string, unknown[]> = { rows: [tuesday, thu], work: [{ id: 'thu', logged: 1 }], operations: [] };
      const transaction = () => ({
        $queryRaw: jest.fn(async (query: { strings?: string[] }) => {
          const text = (query.strings ?? []).join('?');
          if (/AS "logged"/.test(text)) return answers.work;
          if (/AS "pupilMove"/.test(text)) return answers.operations;
          return answers.rows;
        }),
        $executeRaw: jest.fn(async () => 1),
        calendarLesson: { findMany: jest.fn(async () => []) },
        cancellationBatch: { count: jest.fn(async () => 0), findMany: jest.fn(async () => []) },
      });
      const context = { schoolId: 's', academicYearId: 'y', timezone: STOCKHOLM, now: NOW };
      const tx = transaction();
      const done = await moveRows(tx as never, [moved({ dayOfWeek: 4 }, { dayOfWeek: 3, startTime: '10:00', endTime: '11:00' })], context);
      expect(done).toMatchObject({ moved: 1, removed: 1 });
      const asks = (tx.$queryRaw.mock.calls as Array<[{ strings?: string[] }]>).filter(([query]) => /AS "logged"/.test((query.strings ?? []).join('?')));
      expect(asks).toHaveLength(1);
      // The row with the log is the one that is written: the statement that deletes names the other.
      const deletes = (tx.$executeRaw.mock.calls as unknown as Array<[{ strings?: string[]; values?: unknown[] }]>).filter(([query]) => /DELETE FROM "CalendarLessons"/.test((query.strings ?? []).join('?')));
      expect(deletes.map(([query]) => query.values)).toEqual([[['tue']]]);
      // One row alone on its day: nothing more is asked.
      const alone = transaction();
      answers.rows = [thu];
      await moveRows(alone as never, [moved({ dayOfWeek: 4 }, { dayOfWeek: 3, startTime: '10:00', endTime: '11:00' })], context);
      expect((alone.$queryRaw.mock.calls as Array<[{ strings?: string[] }]>).filter(([query]) => /AS "logged"/.test((query.strings ?? []).join('?')))).toHaveLength(0);
    });

    it('moveRows asks which days the moved lessons have rows that stay, in one statement, and only when a lesson changes weekday', async () => {
      const row = { id: 'twin', masterLessonId: B, date: new Date('2026-11-12T00:00:00Z'), startsAt: new Date('2026-11-12T14:00:00Z'), endsAt: new Date('2026-11-12T15:00:00Z'), roomId: 'room-1', teachers: [] };
      const transaction = (standingRows: unknown[], rows: unknown[] = [row]) => ({
        $queryRaw: jest.fn(async () => rows),
        $executeRaw: jest.fn(async () => 1),
        calendarLesson: { findMany: jest.fn(async () => standingRows) },
      });
      const context = { schoolId: 's', academicYearId: 'y', timezone: STOCKHOLM, now: NOW };
      const tx = transaction([{ masterLessonId: B, date: new Date('2026-11-11T00:00:00Z') }]);
      const done = await moveRows(tx as never, [moved({ dayOfWeek: 4 }, { dayOfWeek: 3, startTime: '10:00', endTime: '11:00' })], context);
      expect(done).toMatchObject({ moved: 0, removed: 1 });
      expect(tx.calendarLesson.findMany).toHaveBeenCalledTimes(1);
      // A new hour moves no row to another day: nothing is asked.
      const monday = { ...row, id: 'r1', date: new Date('2026-11-09T00:00:00Z'), startsAt: new Date('2026-11-09T07:00:00Z'), endsAt: new Date('2026-11-09T08:00:00Z') };
      const same = transaction([], [monday]);
      await moveRows(same as never, [moved({}, { startTime: '09:00', endTime: '10:00' })], context);
      expect(same.calendarLesson.findMany).not.toHaveBeenCalled();
    });
  });

  it('reads the hour in the clock of the day it lands on: summer time is two hours from UTC, winter time one', () => {
    const plan = planMoves(
      [monday('winter', '2026-11-09'), monday('summer', '2027-05-10', { startsAt: new Date('2027-05-10T06:00:00Z'), endsAt: new Date('2027-05-10T07:00:00Z') })],
      moved({}, { startTime: '09:00', endTime: '10:00' }),
      STOCKHOLM,
      NOW,
    );
    expect(plan.writes.map((write) => [write.id, write.startsAt.toISOString()])).toEqual([
      ['winter', '2026-11-09T08:00:00.000Z'],
      ['summer', '2027-05-10T07:00:00.000Z'],
    ]);
    // The same hour in another zone is another instant.
    const tokyo = planMoves([monday('r1', '2026-11-09')], moved({}, { startTime: '09:00', endTime: '10:00' }), 'Asia/Tokyo', NOW);
    expect(tokyo.writes[0]!.startsAt.toISOString()).toBe('2026-11-09T00:00:00.000Z');
  });

  it('writes nothing for a row that is where the restored lesson puts it, and says it reached none', () => {
    const plan = planMoves([monday('r1', '2026-11-09')], moved({}, {}), STOCKHOLM, NOW);
    expect(plan).toEqual({ writes: [], teachers: NONE, stale: [], landedOn: [], moved: 0, leftOpen: [], rivals: [] });
  });

  describe('the rows the move leaves with nobody, because a day’s decision keeps the restored teacher off them', () => {
    const lead = (teacherId: string) => ({ teacherId, role: 'LEAD' });
    /** The lesson goes back to teacher-2; the decision on the day took teacher-2 off it. */
    const back = (over: Partial<TemplateFields> = {}) => moved({}, { teacherId: 'teacher-2', ...over });
    const taken = (over: Partial<MovableRow> = {}) => monday('r1', '2026-11-09', { away: ['teacher-2'], ...over });
    const openOf = (row: MovableRow, lesson = back()) => planMoves([row], lesson, STOCKHOLM, NOW).leftOpen;

    it('names the row whose lead goes and whose new lead is kept off it', () => {
      expect(openOf(taken())).toEqual(['r1']);
    });

    it('names the row whose lead and co-teacher both go', () => {
      const both = taken({ teachers: [lead('teacher-1'), { teacherId: 'teacher-3', role: 'ASSISTANT' }] });
      expect(openOf(both, moved({ teacherId: 'teacher-1', coTeacherId: 'teacher-3' }, { teacherId: 'teacher-2', coTeacherId: null }))).toEqual(['r1']);
    });

    it.each([
      ['the day is to be studied without a teacher', taken({ studied: ['teacher-2'] }), back()],
      ['a vikarie holds it', taken({ teachers: [lead('teacher-1'), { teacherId: 'teacher-3', role: 'SUBSTITUTE' }] }), back()],
      ['nobody was on it before', taken({ teachers: [] }), back()],
      ['the decision took somebody else off it', taken({ away: ['teacher-9'] }), back()],
      ['a co-teacher of the restored lesson stands on it', taken(), back({ coTeacherId: 'teacher-3' })],
      ['the co-teacher it had holds the day', taken({ teachers: [{ teacherId: 'teacher-3', role: 'ASSISTANT' }] }), moved({ teacherId: 'teacher-1', coTeacherId: 'teacher-3' }, { teacherId: 'teacher-2' })],
      ['the restored lesson names nobody', taken(), moved({}, { teacherId: null })],
    ])('not the row where %s', (_why, row, lesson) => {
      expect(openOf(row, lesson)).toEqual([]);
    });

    it('not a row that is removed: beside a row of the lesson that stays on the day', () => {
      const thursday = taken({ id: 'twin', date: new Date('2026-11-12T00:00:00Z'), startsAt: new Date('2026-11-12T07:00:00Z'), endsAt: new Date('2026-11-12T08:00:00Z') });
      const plan = planMoves([thursday], moved({ dayOfWeek: 4 }, { dayOfWeek: 3, teacherId: 'teacher-2' }), STOCKHOLM, NOW, new Set(['2026-11-11']));
      expect([plan.stale, plan.leftOpen]).toEqual([['twin'], []]);
    });
  });

  describe('the room', () => {
    it('follows the lesson on a row that is still in the room the lesson is leaving', () => {
      const plan = planMoves([monday('r1', '2026-11-09')], moved({ roomId: 'room-1' }, { roomId: 'room-2' }), STOCKHOLM, NOW);
      expect(plan.writes).toEqual([expect.objectContaining({ id: 'r1', roomId: 'room-2' })]);
    });

    it('stays where it is on a row somebody moved to another room for that day', () => {
      const plan = planMoves([monday('r1', '2026-11-09', { roomId: 'room-3' })], moved({ roomId: 'room-1' }, { roomId: 'room-2' }), STOCKHOLM, NOW);
      expect(plan.writes).toEqual([]);
      expect(plan.moved).toBe(0);
    });

    it('follows a lesson that had no room to one that has, and one that has to none', () => {
      expect(planMoves([monday('r1', '2026-11-09', { roomId: null })], moved({ roomId: null }, { roomId: 'room-2' }), STOCKHOLM, NOW).writes[0]!.roomId).toBe('room-2');
      expect(planMoves([monday('r1', '2026-11-09')], moved({ roomId: 'room-1' }, { roomId: null }), STOCKHOLM, NOW).writes[0]!.roomId).toBeNull();
    });
  });

  describe('the lead teacher', () => {
    it('is the restored teacher on a row whose lead is the teacher the lesson is leaving', () => {
      const plan = planMoves([monday('r1', '2026-11-09')], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW);
      expect(plan.teachers).toEqual({ rewrite: ['r1'], create: [{ id: 'r1', teacherId: 'teacher-2' }] });
      expect(plan.writes).toEqual([]);
      expect(plan.moved).toBe(1);
    });

    it('stays with the vikarie on a row that has one: the vikarie follows the lesson', () => {
      const row = monday('r1', '2026-11-09', { teachers: [{ teacherId: 'teacher-5', role: 'SUBSTITUTE' }] });
      const plan = planMoves([row], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2', dayOfWeek: 2 }), STOCKHOLM, NOW);
      expect(plan.teachers).toEqual(NONE);
      expect(plan.writes).toEqual([expect.objectContaining({ id: 'r1', date: '2026-11-10' })]);
    });

    it('stays on a row that has a vikarie beside the lead it had: the vikarie holds the lesson', () => {
      const row = monday('r1', '2026-11-09', {
        teachers: [{ teacherId: 'teacher-1', role: 'LEAD' }, { teacherId: 'teacher-5', role: 'SUBSTITUTE' }],
      });
      expect(planMoves([row], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).teachers).toEqual(NONE);
    });

    it('stays on a row whose lead is somebody else than the teacher the lesson is leaving', () => {
      const row = monday('r1', '2026-11-09', { teachers: [{ teacherId: 'teacher-7', role: 'LEAD' }] });
      expect(planMoves([row], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).teachers).toEqual(NONE);
    });

    it('takes the restored teacher on a row with no lead when the lesson had none, and takes none away when the restored lesson has none', () => {
      const bare = monday('r1', '2026-11-09', { teachers: [] });
      expect(planMoves([bare], moved({ teacherId: null }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).teachers).toEqual({ rewrite: ['r1'], create: [{ id: 'r1', teacherId: 'teacher-2' }] });
      expect(planMoves([monday('r1', '2026-11-09')], moved({ teacherId: 'teacher-1' }, { teacherId: null }), STOCKHOLM, NOW).teachers).toEqual({ rewrite: ['r1'], create: [] });
      // A day whose lead a decision took off is the restored teacher's, as a hand edit and a publication write it.
      expect(planMoves([bare], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).teachers).toEqual({ rewrite: [], create: [{ id: 'r1', teacherId: 'teacher-2' }] });
    });

    it('takes the lead of a row the restored teacher stands on as co-teacher: the write takes that place first', () => {
      const row = monday('r1', '2026-11-09', {
        teachers: [{ teacherId: 'teacher-1', role: 'LEAD' }, { teacherId: 'teacher-2', role: 'ASSISTANT' }],
      });
      expect(planMoves([row], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).teachers).toEqual({
        rewrite: ['r1'],
        create: [{ id: 'r1', teacherId: 'teacher-2' }],
        unassist: [{ id: 'r1', teacherId: 'teacher-2' }],
      });
    });
  });

  describe('the co-teacher', () => {
    const lead = { teacherId: 'teacher-1', role: 'LEAD' };
    const beside = (teacherId: string) => ({ teacherId, role: 'ASSISTANT' });

    it('is put on a row where the restored lesson has one the year’s lesson had not, and the row is counted as reached', () => {
      const plan = planMoves([monday('r1', '2026-11-09')], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-1', coTeacherId: 'teacher-9' }), STOCKHOLM, NOW);
      expect(plan.teachers).toEqual({ rewrite: [], create: [], assist: [{ id: 'r1', teacherId: 'teacher-9' }] });
      expect(plan.writes).toEqual([]);
      expect(plan.moved).toBe(1);
    });

    it('takes the place of the one the lesson is leaving', () => {
      const row = monday('r1', '2026-11-09', { teachers: [lead, beside('teacher-8')] });
      const plan = planMoves([row], moved({ teacherId: 'teacher-1', coTeacherId: 'teacher-8' }, { teacherId: 'teacher-1', coTeacherId: 'teacher-9' }), STOCKHOLM, NOW);
      expect(plan.teachers).toEqual({ rewrite: [], create: [], unassist: [{ id: 'r1', teacherId: 'teacher-8' }], assist: [{ id: 'r1', teacherId: 'teacher-9' }] });
    });

    it('is taken off where the restored lesson has none, and stays on a row a vikarie holds', () => {
      const held = monday('r1', '2026-11-09', { teachers: [lead, beside('teacher-8')] });
      const covered = monday('r2', '2026-11-16', { teachers: [{ teacherId: 'teacher-5', role: 'SUBSTITUTE' }, beside('teacher-8')] });
      const plan = planMoves([held, covered], moved({ teacherId: 'teacher-1', coTeacherId: 'teacher-8' }, { teacherId: 'teacher-1', coTeacherId: null }), STOCKHOLM, NOW);
      expect(plan.teachers).toEqual({ rewrite: [], create: [], unassist: [{ id: 'r1', teacherId: 'teacher-8' }] });
      expect(plan.moved).toBe(1);
    });

    it('goes with the row that NO TWIN takes, not written on a row that is gone', () => {
      const back = moved({ dayOfWeek: 4 }, { dayOfWeek: 3, coTeacherId: 'teacher-9' });
      const thursday = monday('twin', '2026-11-12', { startsAt: new Date('2026-11-12T07:00:00Z'), endsAt: new Date('2026-11-12T08:00:00Z') });
      const plan = planMoves([thursday], back, STOCKHOLM, NOW, new Set(['2026-11-11']));
      expect(plan.stale).toEqual(['twin']);
      expect(plan.teachers.assist ?? []).toEqual([]);
    });
  });

  describe('the row the restored lesson cannot stand on is removed', () => {
    it('on a week the restored lesson does not run', () => {
      // 2026-11-09 is week 46 (even), 2026-11-16 week 47 (odd).
      const plan = planMoves([monday('even', '2026-11-09'), monday('odd', '2026-11-16')], moved({}, { recurrence: 'ODD_WEEKS' }), STOCKHOLM, NOW);
      expect(plan.stale).toEqual(['even']);
      expect(plan.moved).toBe(0);
    });

    it('outside the weeks the restored lesson runs between', () => {
      const plan = planMoves(
        [monday('before', '2026-11-09'), monday('in', '2026-11-16'), monday('after', '2026-11-23')],
        moved({}, { startDate: '2026-11-15', endDate: '2026-11-20' }),
        STOCKHOLM,
        NOW,
      );
      expect(plan.stale).toEqual(['before', 'after']);
    });

    it('when the day it would move to has begun: never into the past', () => {
      // It is Friday 2026-11-06 at noon. The row is that evening's, and the restored lesson is on Monday of the same week, which is behind us.
      const friday = new Date('2026-11-06T11:00:00Z');
      const row = monday('r1', '2026-11-06', { startsAt: new Date('2026-11-06T22:00:00Z'), endsAt: new Date('2026-11-06T23:00:00Z') });
      expect(planMoves([row], moved({ dayOfWeek: 5 }, { dayOfWeek: 1 }), STOCKHOLM, friday).stale).toEqual(['r1']);
      // The same row onto a day that is still ahead stands.
      expect(planMoves([row], moved({ dayOfWeek: 5 }, { dayOfWeek: 7 }), STOCKHOLM, friday).stale).toEqual([]);
    });

    it('and not the row of the same lesson that lands in the future', () => {
      const plan = planMoves([monday('r1', '2026-11-09')], moved({}, { dayOfWeek: 4 }), STOCKHOLM, NOW);
      expect(plan.stale).toEqual([]);
      expect(plan.writes).toEqual([expect.objectContaining({ date: '2026-11-12' })]);
    });
  });

  it('counts every row it writes or whose lead it changes once', () => {
    const rows = [monday('r1', '2026-11-09'), monday('r2', '2026-11-16'), monday('r3', '2026-11-23', { roomId: 'room-3' })];
    const plan = planMoves(rows, moved({ roomId: 'room-1', teacherId: 'teacher-1' }, { roomId: 'room-2', teacherId: 'teacher-2' }), STOCKHOLM, NOW);
    expect(plan.writes.map((write) => write.id)).toEqual(['r1', 'r2']);
    expect(plan.teachers.create.map((lead) => lead.id)).toEqual(['r1', 'r2', 'r3']);
    expect(plan.moved).toBe(3);
  });
});

describe('requireHandWorkAccepted: lessons somebody had worked on go only when the school has been told how many', () => {
  const counts = { moved: 4, removed: 30, handChanged: 3, lapsed: 1 };

  it('refuses a restore that takes more such lessons than the school said it knew of, and says how many, flat', () => {
    const error = (() => {
      try {
        requireHandWorkAccepted(counts, 2);
      } catch (thrown) {
        return thrown;
      }
      throw new Error('not refused');
    })();
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: RESTORE_LOSES_HAND_WORK,
      params: { removed: 30, moved: 4, handChanged: 3, lapsed: 1 },
    });
  });

  it('refuses when the school said nothing', () => {
    expect(() => requireHandWorkAccepted(counts, undefined)).toThrow(ConflictException);
    expect(() => requireHandWorkAccepted(counts, 0)).toThrow(ConflictException);
  });

  it('lets a restore through that takes as many as the school said, or fewer', () => {
    expect(() => requireHandWorkAccepted(counts, 3)).not.toThrow();
    expect(() => requireHandWorkAccepted(counts, 9)).not.toThrow();
  });

  it('asks nothing of a restore that takes none, whatever it moves and removes', () => {
    expect(() => requireHandWorkAccepted({ moved: 40, removed: 400, handChanged: 0, lapsed: 0 }, undefined)).not.toThrow();
  });
});

describe('tellFamilies: SCHEDULE_CHANGED to the pupils and guardians the restore reaches, once each', () => {
  const lesson = (id: string, over: Partial<TemplateFields> = {}) => ({ id, ...template(over) });
  const setup = (recipients: string[][]) => {
    const tx = { subject: { findMany: jest.fn().mockResolvedValue([{ id: 'subject-1', name: 'Matematik' }, { id: 'subject-2', name: 'Svenska' }]) } };
    const notifications = { recipientsPerLesson: jest.fn().mockResolvedValue(recipients), notifyUsers: jest.fn().mockResolvedValue(0), childrenToName: jest.fn().mockResolvedValue(new Map()) };
    return { tx, notifications, run: (lessons: Array<ReturnType<typeof lesson>>) => tellFamilies(tx as never, notifications, 'school-1', lessons) };
  };

  it('asks for nobody and writes nothing when no lesson was reached', async () => {
    const { tx, notifications, run } = setup([]);

    await expect(run([])).resolves.toBe(0);

    expect(notifications.recipientsPerLesson).not.toHaveBeenCalled();
    expect(notifications.notifyUsers).not.toHaveBeenCalled();
    expect(tx.subject.findMany).not.toHaveBeenCalled();
  });

  it('asks the rosters of all the lessons at once, each as the lesson attends: its class first, then the groups joined to it, and the pupils named on it', async () => {
    const { notifications, run } = setup([[], []]);

    await run([lesson(A, { extraGroupIds: ['group-2'], studentIds: ['pupil-1'], dayOfWeek: 2 }), lesson(B, { subjectId: 'subject-2', dayOfWeek: 3 })]);

    expect(notifications.recipientsPerLesson).toHaveBeenCalledTimes(1);
    expect(notifications.recipientsPerLesson.mock.calls[0]![1]).toEqual([
      { subjectId: 'subject-1', groupIds: ['group-1', 'group-2'], participantIds: ['pupil-1'] },
      { subjectId: 'subject-2', groupIds: ['group-1'], participantIds: [] },
    ]);
  });

  it('tells a person once, with the first lesson of the week that reaches them (earliest day, then earliest hour)', async () => {
    // Asked in the order of the week: the Monday lesson before the Wednesday one, and 08:00 before 13:00.
    const { notifications, run } = setup([['p1', 'g1'], ['p1', 'p2'], ['p1', 'p2', 'p3']]);

    const told = await run([
      lesson(C, { dayOfWeek: 3, startTime: '08:00', endTime: '09:00', subjectId: 'subject-2' }),
      lesson(B, { dayOfWeek: 1, startTime: '13:00', endTime: '14:00' }),
      lesson(A, { dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }),
    ]);

    expect(told).toBe(4);
    expect(notifications.notifyUsers.mock.calls.map((call) => [call[1].userIds, call[1].meta])).toEqual([
      [['p1', 'g1'], { subjectName: 'Matematik', dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }],
      [['p2'], { subjectName: 'Matematik', dayOfWeek: 1, startTime: '13:00', endTime: '14:00' }],
      [['p3'], { subjectName: 'Svenska', dayOfWeek: 3, startTime: '08:00', endTime: '09:00' }],
    ]);
    expect(notifications.notifyUsers.mock.calls.every((call) => call[1].type === 'SCHEDULE_CHANGED' && call[1].schoolId === 'school-1')).toBe(true);
  });

  it('orders two lessons at one hour by id, so the same restore always names the same lesson', async () => {
    const { notifications, run } = setup([['p1'], ['p1']]);

    await run([lesson(B, { subjectId: 'subject-2' }), lesson(A)]);

    expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
    expect(notifications.notifyUsers.mock.calls[0]![1].meta.subjectName).toBe('Matematik');
  });

  it('writes no notice for a lesson whose people have all been told already, and none for a lesson nobody attends', async () => {
    const { notifications, run } = setup([['p1'], ['p1'], []]);

    await run([lesson(A), lesson(B, { dayOfWeek: 2 }), lesson(C, { dayOfWeek: 3 })]);

    expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
  });

  it('names a guardian’s children by all the lessons together, and nobody in a piece of a run cut in pieces, which cannot see the later ones', async () => {
    const { tx, notifications, run } = setup([['p1', 'g'], ['p2', 'g']]);
    const children = new Map([['g', [{ id: 'p1', name: 'Ada' }, { id: 'p2', name: 'Bo' }]]]);
    notifications.childrenToName.mockResolvedValue(children);

    await run([lesson(A), lesson(B, { dayOfWeek: 2 })]);
    expect(notifications.childrenToName.mock.calls).toEqual([[tx, ['p1', 'g', 'p2']]]);
    expect(notifications.notifyUsers.mock.calls.map((call) => call[1].children)).toEqual([children, children]);

    notifications.childrenToName.mockClear();
    notifications.notifyUsers.mockClear();
    const told = new Set<string>();
    await expect(tellFamilies(tx as never, notifications, 'school-1', [lesson(A)], told)).resolves.toBe(2);
    expect(notifications.childrenToName).not.toHaveBeenCalled();
    expect(notifications.notifyUsers.mock.calls[0]![1].children).toBeUndefined();
    expect([...told]).toEqual(['p1', 'g']);
  });

  it('names a subject it cannot read as no subject rather than failing the restore', async () => {
    const { tx, notifications, run } = setup([['p1']]);
    tx.subject.findMany.mockResolvedValue([]);

    await run([lesson(A)]);

    expect(notifications.notifyUsers.mock.calls[0]![1].meta.subjectName).toBe('');
  });
});

describe("moveRows: the rows a restore moves are stamped with the API's clock (E9, g558 L-6)", () => {
  /** A transaction that answers the one read with one row and keeps the statements that write. */
  const transaction = (rows: unknown[]) => {
    const written: Array<{ text: string; values: unknown[] }> = [];
    const tx = {
      $queryRaw: jest.fn(async () => rows),
      $executeRaw: jest.fn(async (query: { strings: readonly string[]; values: unknown[] }) => {
        written.push({ text: query.strings.join('?'), values: query.values });
        return 1;
      }),
    };
    return { tx: tx as never, written };
  };

  it('writes "updatedAt" in the statement that moves them, as the instant of the write and not of the transaction', async () => {
    // A row of lesson B in room 1, and the restored lesson says room 2: the row changes place (no other day, so nothing lands on a batch).
    const row = { id: 'r1', masterLessonId: B, date: new Date('2096-11-05T00:00:00Z'), startsAt: new Date('2096-11-05T07:00:00Z'), endsAt: new Date('2096-11-05T08:00:00Z'), roomId: 'room-1', teachers: [{ teacherId: 'teacher-1', role: 'LEAD' }] };
    const { tx, written } = transaction([row]);
    const lesson: MovedLesson = { from: { id: A, ...template() }, to: { id: B, ...template({ roomId: 'room-2' }) } };
    const before = Date.now();
    await moveRows(tx, [lesson], { schoolId: 's', academicYearId: 'y', timezone: 'Europe/Stockholm', now: new Date('2096-01-01T00:00:00Z') });
    const after = Date.now();
    const update = written.find((statement) => /UPDATE "CalendarLessons"/.test(statement.text));
    expect(update).toBeDefined();
    expect(update!.text).toMatch(/"updatedAt" = \?::timestamptz/);
    const stamps = update!.values.filter((value): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) && Math.abs(new Date(value).getTime() - Date.now()) < 60_000);
    expect(stamps).toHaveLength(1);
    expect(new Date(stamps[0]!).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(stamps[0]!).getTime()).toBeLessThanOrEqual(after);
  });
});

describe('moveRows: the API’s other requests are let in while a year is planned (common/breather.ts)', () => {
  const rows = ['one', 'two', 'three'].map((lesson) => ({
    id: `row-${lesson}`,
    masterLessonId: lesson,
    date: new Date('2096-01-09T00:00:00Z'),
    startsAt: new Date('2096-01-09T07:00:00Z'),
    endsAt: new Date('2096-01-09T08:00:00Z'),
    roomId: 'room-1',
    teachers: [],
  }));
  const lessons = ['one', 'two', 'three'].map((id) => ({
    from: { id, ...template({ dayOfWeek: 1 }) },
    to: { id, ...template({ dayOfWeek: 1, roomId: 'room-2' }) },
  }));
  const context = { schoolId: 's', academicYearId: 'y', timezone: 'Europe/Stockholm', now: new Date('2095-01-01T00:00:00Z') };
  const database = () => ({ $queryRaw: jest.fn().mockResolvedValue(rows), $executeRaw: jest.fn().mockResolvedValue(1) });
  afterEach(() => jest.restoreAllMocks());

  it('gives the loop back between one lesson’s plan and the next', async () => {
    const breathe = jest.fn().mockResolvedValue(undefined);
    await moveRows(database() as never, lessons, { ...context, breathe });
    expect(breathe).toHaveBeenCalledTimes(3);
  });

  it('makes a breather of its own for a caller that has none, which is how a restore asks it', async () => {
    const breathe = jest.fn().mockResolvedValue(undefined);
    const made = jest.spyOn(breather, 'createBreather').mockReturnValue(breathe);
    await moveRows(database() as never, lessons, context);
    expect(made).toHaveBeenCalledTimes(1);
    expect(breathe).toHaveBeenCalledTimes(3);
  });

  it('holds the rows in a statement of its own before it reads them: a row reinstated since the first hold is held by nobody', async () => {
    const tx = database();
    await moveRows(tx as never, lessons, context);
    const [held, read] = tx.$queryRaw.mock.calls.map((call) => (call[0] as { sql: string }).sql);
    expect(held).toContain('ORDER BY c."id" FOR UPDATE OF c');
    expect(read).toContain('"CalendarLessonTeachers"');
  });
});
