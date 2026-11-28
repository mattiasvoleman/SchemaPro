import { ConflictException } from '@nestjs/common';
import {
  lessonKey,
  pairTemplates,
  planMoves,
  requireHandWorkAccepted,
  RESTORE_LOSES_HAND_WORK,
  templateKey,
  type MovableRow,
  type MovedLesson,
  type TemplateFields,
} from './restore-calendar';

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
  // rewrite them), and a lesson on the tray is on no day: a restore that read two lessons differing here as one lesson would move rows to a
  // lesson whose class, subject or audience is not theirs.
  it.each<[string, Partial<TemplateFields>]>([
    ['subject', { subjectId: 'subject-2' }],
    ['class', { studentGroupId: 'group-2' }],
    ['another group on it', { extraGroupIds: ['g1'] }],
    ['a pupil named on it', { studentIds: ['p1'] }],
    ['being on the tray', { isParked: true }],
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
      template({ isParked: true }),
    ]);
    expect(pairing.from).toEqual([null, null, null, null, null]);
    expect(pairing.replaced).toEqual([A]);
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

    it('prefers the lesson that is most alike to the one with the lower id', () => {
      // Two lessons of the same class and subject, and the year's lower id is the Wednesday lesson. The version has each of them a day later or
      // earlier: pairing in the order of the ids would give the Tuesday lesson the Wednesday lesson's rows.
      const wednesday = template({ dayOfWeek: 3, startTime: '10:00', endTime: '11:00', roomId: 'room-2' });
      const current = [{ id: A, ...wednesday }, { id: B, ...template() }];
      const pairing = pairTemplates(current, [template({ dayOfWeek: 2 }), { ...wednesday, dayOfWeek: 4 }]);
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
    const plan = planMoves([monday('r1', '2026-11-09')], moved({}, { coTeacherId: 'teacher-9' }), STOCKHOLM, NOW);
    expect(plan).toEqual({ writes: [], leads: [], stale: [], landedOn: [], moved: 0 });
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
      expect(plan.leads).toEqual([{ id: 'r1', teacherId: 'teacher-2' }]);
      expect(plan.writes).toEqual([]);
      expect(plan.moved).toBe(1);
    });

    it('stays with the vikarie on a row that has one: the vikarie follows the lesson', () => {
      const row = monday('r1', '2026-11-09', { teachers: [{ teacherId: 'teacher-5', role: 'SUBSTITUTE' }] });
      const plan = planMoves([row], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2', dayOfWeek: 2 }), STOCKHOLM, NOW);
      expect(plan.leads).toEqual([]);
      expect(plan.writes).toEqual([expect.objectContaining({ id: 'r1', date: '2026-11-10' })]);
    });

    it('stays on a row that has a vikarie beside the lead it had: the vikarie holds the lesson', () => {
      const row = monday('r1', '2026-11-09', {
        teachers: [{ teacherId: 'teacher-1', role: 'LEAD' }, { teacherId: 'teacher-5', role: 'SUBSTITUTE' }],
      });
      expect(planMoves([row], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).leads).toEqual([]);
    });

    it('stays on a row whose lead is somebody else than the teacher the lesson is leaving', () => {
      const row = monday('r1', '2026-11-09', { teachers: [{ teacherId: 'teacher-7', role: 'LEAD' }] });
      expect(planMoves([row], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).leads).toEqual([]);
    });

    it('takes the restored teacher on a row with no lead when the lesson had none, and takes none away when the restored lesson has none', () => {
      const bare = monday('r1', '2026-11-09', { teachers: [] });
      expect(planMoves([bare], moved({ teacherId: null }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).leads).toEqual([{ id: 'r1', teacherId: 'teacher-2' }]);
      expect(planMoves([monday('r1', '2026-11-09')], moved({ teacherId: 'teacher-1' }, { teacherId: null }), STOCKHOLM, NOW).leads).toEqual([{ id: 'r1', teacherId: null }]);
      // A row with no lead of a lesson that had one is not the lesson's row to change.
      expect(planMoves([bare], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).leads).toEqual([]);
    });

    it('is not put a second time on a row the restored teacher already has a place on', () => {
      const row = monday('r1', '2026-11-09', {
        teachers: [{ teacherId: 'teacher-1', role: 'LEAD' }, { teacherId: 'teacher-2', role: 'CO_TEACHER' }],
      });
      expect(planMoves([row], moved({ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }), STOCKHOLM, NOW).leads).toEqual([{ id: 'r1', teacherId: null }]);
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
    expect(plan.leads.map((lead) => lead.id)).toEqual(['r1', 'r2', 'r3']);
    expect(plan.moved).toBe(3);
  });
});

describe('requireHandWorkAccepted: lessons somebody had worked on go only when the school has been told how many', () => {
  const counts = { moved: 4, removed: 30, handChanged: 3 };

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
      params: { removed: 30, moved: 4, handChanged: 3 },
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
    expect(() => requireHandWorkAccepted({ moved: 40, removed: 400, handChanged: 0 }, undefined)).not.toThrow();
  });
});
