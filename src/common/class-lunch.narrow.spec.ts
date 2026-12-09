import { casesOf, cutOf, expectedVerdicts, keyOf, verdictsOf, worldOf, alsoIsWhatTheEngineNames } from './__fixtures__/class-lunch-oracle-worlds';
import { classesWithoutBreak, ClassLunch, type ClassFrame, type ClassLunchWorld, type LunchLock } from './class-lunch';

/*
 * Klassens lunchrast med STÄNGDA TIMMAR OCH RAMTID, held to the engine.
 *
 * The oracle (optimization-engine/tests/test_class_lunch_narrow_oracle.py) asks the engine's _verify_lunch about 2 000 small worlds in which a class has a reservation in part of the lunch
 * window, a frame cuts it, or both, with locked lessons and placed meals that run every week or only in some periods, and writes __fixtures__/class-lunch-narrow-cases.json. This asks the
 * gateway's arithmetic about the same worlds and fails on ANY difference in either direction.
 *
 * WHAT THE ENGINE SAYS AND WHAT THE GATEWAY ANSWERS FOR are two things (the oracle's header says why): for each (class, weekday, period) the fixture holds the engine's first refusal
 * (`expected`: the code, and `what` or `causes`) and what it says of the same cell with no locked lesson and no placed meal in the world (`alone`). A verdict here is the engine refusing a cell FOR
 * A LOCK, in a cell the school's own hours leave room in:
 *   - a meal on a lock (LUNCH_PLACEMENT_COLLIDES, what `locked`): MEAL_ON_LOCK. A meal on a reservation or on a day the class is not here is the school's own, and no landing's;
 *   - the locks alone leave no start (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK), and the narrowing alone does not: NO_BREAK;
 *   - the locks and the hours together (LUNCH_CAUSES_LEAVE_NO_BREAK, `causes` with `locked` in it): NO_BREAK with the engine's own `causes`;
 *   - when the hours alone leave the class nowhere to eat (`alone` refuses it), the engine refuses whatever lands, and there is no verdict: "låt stå".
 */

const FIXTURE = casesOf('class-lunch-narrow-cases.json');

describe('the engine\'s refusal of a class with no lunch break, with the school\'s own hours, asked of the oracle\'s worlds', () => {
  it('holds 2 000 worlds and says what the engine says of every class, weekday and period, no more and no less', () => {
    expect(FIXTURE).toHaveLength(2000);
    const differing: string[] = [];
    FIXTURE.forEach((sample, index) => {
      const ours = verdictsOf(worldOf(sample, cutOf(sample)));
      const theirs = expectedVerdicts(sample);
      if (ours.join(',') !== theirs.join(',')) differing.push(`#${index}: this says ${ours.join(' ') || 'none'}, the engine says ${theirs.join(' ') || 'none'}`);
    });
    expect(differing.slice(0, 5)).toEqual([]);
    expect(differing).toHaveLength(0);
  });

  it('says a class and a weekday nowhere to eat exactly where the engine refuses the same cell with no locked lesson and no placed meal (`alone`): the arithmetic of the board\'s class warning (g665)', () => {
    let said = 0;
    const differing: string[] = [];
    FIXTURE.forEach((sample, index) => {
      if (sample.rule) return;
      const lunch = new ClassLunch({ ...worldOf(sample, cutOf(sample)), locks: [], meals: [] });
      const refused = new Set(sample.alone.map(([klass, day]) => `${klass}|${day}`));
      for (const klass of sample.classes) {
        for (const day of [1, 2]) {
          const found = lunch.ownHoursLeaveNowhere(klass, day);
          const ours = found !== null;
          if (ours) said += 1;
          if (ours !== refused.has(`${klass}|${day}`)) differing.push(`#${index} ${klass} on day ${day}: this says ${ours ? 'nowhere' : 'a start'}, the engine says ${ours ? 'a start' : 'nowhere'}`);
          // The words are the engine's: the source it names for the cell (g665 L-2).
          const row = sample.alone.find(([k, d]) => k === klass && d === day);
          if (found !== null && row !== undefined && !alsoIsWhatTheEngineNames(found.also, row[2], row[3])) differing.push(`#${index} ${klass} on day ${day}: this says ${found.also}, the engine says ${row[2]} ${row[3]}`);
        }
      }
    });
    expect(differing.slice(0, 5)).toEqual([]);
    expect(said).toBeGreaterThan(600);
  });

  it('is asked something that tells the hours apart from the locks', () => {
    const codes = FIXTURE.flatMap((sample) => sample.expected.map((row) => row[3]));
    for (const code of ['LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK', 'LUNCH_PLACEMENT_COLLIDES', 'LUNCH_AVAILABILITY_LEAVES_NO_BREAK', 'LUNCH_CAUSES_LEAVE_NO_BREAK', 'LUNCH_NO_SERVING_FOR_GROUP'] as const) {
      expect(codes.filter((entry) => entry === code).length).toBeGreaterThan(30);
    }
    const narrowed = FIXTURE.flatMap((sample) => expectedVerdicts(sample)).filter((row) => row.split('|')[4] !== '');
    expect(narrowed.filter((row) => row.endsWith('|locked_closed')).length).toBeGreaterThan(30);
    expect(narrowed.filter((row) => row.endsWith('|locked_declared')).length).toBeGreaterThan(100);
    expect(narrowed.filter((row) => row.endsWith('|locked_closed_declared')).length).toBeGreaterThan(50);
    // The hours alone refuse a cell and the locks refuse it too: no verdict, "låt stå".
    const silenced = FIXTURE.reduce((count, sample) => count + sample.expected.filter((row) => row[3] !== 'LUNCH_PLACEMENT_COLLIDES' && sample.alone.some((alone) => alone[0] === row[0] && alone[1] === row[1])).length, 0);
    expect(silenced).toBeGreaterThan(300);
    // A reservation of a year range or a dated one narrows nothing, in a world that has them.
    expect(FIXTURE.filter((sample) => sample.narrow.closed.some((row) => row[0] === 'GRADE')).length).toBeGreaterThan(300);
    expect(FIXTURE.filter((sample) => sample.narrow.closed.some((row) => row[5] !== null)).length).toBeGreaterThan(100);
    expect(FIXTURE.filter((sample) => sample.cut.periods > 1 && (sample.narrow.frames.length > 0 || sample.narrow.closed.length > 0)).length).toBeGreaterThan(150);
  });
});

describe('what a landing introduces, with the school\'s own hours', () => {
  /** The landing is taken out of the world and put back: what it introduces is what the world says with it and not without it, in every cell, with the engine's `causes`. */
  it('is exactly the difference between the world with the lock and the world without it, for every lock of every world', () => {
    let asked = 0;
    let withCauses = 0;
    FIXTURE.forEach((sample, sampleIndex) => {
      const periods = cutOf(sample);
      const full = worldOf(sample, periods);
      if (full.locks.length === 0) return;
      const withLock = classesWithoutBreak(full);
      const withKeys = new Set(withLock.map((entry) => `${entry.classId}|${entry.dayOfWeek}|${entry.period ?? -1}|${entry.kind}`));
      full.locks.forEach((landing, index) => {
        if (periods === null && (index + sampleIndex) % 3 !== 0) return;
        const without: ClassLunchWorld = { ...full, locks: full.locks.filter((_lock, other) => other !== index) };
        const before = new Set(classesWithoutBreak(without).map((entry) => `${entry.classId}|${entry.dayOfWeek}|${entry.period ?? -1}|${entry.kind}`));
        const introduced = new ClassLunch(without).introducedBy([landing]);
        const expected = [...withKeys].filter((row) => !before.has(row));
        expect(introduced.map((entry) => `${entry.classId}|${entry.dayOfWeek}|${entry.period ?? -1}|${entry.kind}`).sort()).toEqual(expected.sort());
        // What it introduces says the same of the cause as the world with the lock does of the cell.
        for (const entry of introduced) {
          const standing = withLock.find((row) => row.classId === entry.classId && row.dayOfWeek === entry.dayOfWeek && (row.period ?? -1) === (entry.period ?? -1) && row.kind === entry.kind);
          expect(entry.causes).toEqual(standing?.causes);
          if (entry.causes !== undefined) withCauses += 1;
        }
        asked += 1;
      });
    });
    expect(asked).toBeGreaterThan(2000);
    expect(withCauses).toBeGreaterThan(100);
  });
});

describe('the school\'s own hours, in cases a person can read', () => {
  const rule = { startMinutes: 660, endMinutes: 750, minutes: 30 }; // 11:00-12:30, a 30-minute break
  const base = (more: Partial<ClassLunchWorld>): ClassLunchWorld => ({ rule, eating: new Set(['7A']), sharing: new Map(), locks: [], meals: [], spans: new Map([['7A', [7, 7]]]), ...more });
  const lesson = (startMinutes: number, endMinutes: number, groupIds = ['7A']): LunchLock => ({ groupIds, dayOfWeek: 2, startMinutes, endMinutes });

  it('lets a landing take a start a frame has already ruled out, and refuses the one that takes the last start the frame leaves', () => {
    // A frame 08:00-12:00 for years 7-9: the break (30 minutes) may start between 11:00 and 11:30. A lesson 11:00-11:45 takes 10:30-11:44, so 11:45 and later are free only outside the frame.
    const frames: ClassFrame[] = [{ minGrade: 7, maxGrade: 9, dayOfWeek: null, startMinutes: 480, endMinutes: 720 }];
    const world = base({ frames });
    expect(new ClassLunch(world).introducedBy([lesson(660, 705)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_declared', also: 'declared' }]);
    // Without the frame the same lesson leaves 11:45-12:00 (and later) to eat in.
    expect(new ClassLunch(base({})).introducedBy([lesson(660, 705)])).toEqual([]);
    // A lesson that leaves the last start the frame allows (11:30) is let through.
    expect(new ClassLunch(world).introducedBy([lesson(660, 690)])).toEqual([]);
  });

  it('says `locked_closed` when a reservation of the class takes the starts the locks leave, and `locked` when the locks alone do', () => {
    // 7A is closed 12:00-12:30 on Tuesdays (a part of the window): a lesson 11:00-12:00 takes every start but 12:00, and 12:00 is closed.
    const world = base({ reservations: [{ classId: '7A', dayOfWeek: 2, startMinutes: 720, endMinutes: 750 }] });
    expect(new ClassLunch(world).introducedBy([lesson(660, 720)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_closed', also: 'closed' }]);
    expect(new ClassLunch(world).introducedBy([lesson(660, 750)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK' }]);
    // Another weekday's row does not reach Tuesday, and a row with no weekday does.
    expect(new ClassLunch(base({ reservations: [{ classId: '7A', dayOfWeek: 3, startMinutes: 720, endMinutes: 750 }] })).introducedBy([lesson(660, 720)])).toEqual([]);
    expect(new ClassLunch(base({ reservations: [{ classId: '7A', dayOfWeek: null, startMinutes: 720, endMinutes: 750 }] })).introducedBy([lesson(660, 720)])).toHaveLength(1);
  });

  it('owes a class nothing the day it is closed the whole window, read on the engine\'s grid and not in the minutes of the row', () => {
    // A row from 11:02 floors to the slot of 11:00 and covers the window; compared as minutes it would not, and the class would be refused a break it is not owed.
    const world = base({ reservations: [{ classId: '7A', dayOfWeek: 2, startMinutes: 662, endMinutes: 750 }] });
    expect(new ClassLunch(world).introducedBy([lesson(660, 750)])).toEqual([]);
    // A meal the school placed on a lock is a landing's, and not on the day the class is not here. A row that ends before the meal's start leaves the class its day and the meal on the lock.
    const meal = { groupId: '7A', dayOfWeek: 2, startMinutes: 720 };
    const lock = lesson(705, 750);
    const refused = (startMinutes: number, endMinutes: number): string[] =>
      new ClassLunch(base({ locks: [lock], meals: [meal], reservations: [{ classId: '7A', dayOfWeek: 2, startMinutes, endMinutes }] })).withoutBreak().map((entry) => entry.kind);
    expect(refused(660, 750)).toEqual([]);
    expect(refused(662, 750)).toEqual([]);
    expect(refused(660, 690)).toEqual(['MEAL_ON_LOCK']);
    // A row that ends a slot short of the window's end, or starts a slot after its start, is not "the class is not here", but it forbids the meal's start (12:00): the engine refuses the meal on the class's own
    // reservation whatever the locks are (without the lock the same cell is refused all the same), so the lock is no landing's to answer for (g662 L-3, the oracles' `mealsAlone`).
    expect(refused(660, 745)).toEqual([]);
    expect(refused(665, 750)).toEqual([]);
  });

  it('blames no landing for a meal on a lock when a meal of the class lies on its reservation, in either order: the first the engine reaches is not known, and the refusal stands without the lock (g662 L-3)', () => {
    // 7A eats 11:00 and 12:00 on Tuesday (dated meals on one weekday); a reservation 10:45-11:15 forbids 11:00 and a lock 11:50-12:20 lies on 12:00.
    const reservation = { classId: '7A', dayOfWeek: 2, startMinutes: 645, endMinutes: 675 };
    const early = { groupId: '7A', dayOfWeek: 2, startMinutes: 660 };
    const late = { groupId: '7A', dayOfWeek: 2, startMinutes: 720 };
    const lock = lesson(710, 740);
    const kinds = (meals: typeof early[], reservations = [reservation]): string[] => new ClassLunch(base({ locks: [lock], meals, reservations })).withoutBreak().map((entry) => entry.kind);
    expect(kinds([late])).toEqual(['MEAL_ON_LOCK']);
    expect(kinds([early])).toEqual([]);
    expect(kinds([early, late])).toEqual([]);
    expect(kinds([late, early])).toEqual([]);
    // Two meals that both lie on a lock are still a landing's, and the reservation gone the meal on the lock is the only no.
    expect(kinds([late, { ...late, startMinutes: 725 }])).toEqual(['MEAL_ON_LOCK']);
    expect(kinds([early, late], [])).toEqual(['MEAL_ON_LOCK']);
  });

  it('lets a meal known only to be dated lie on nothing: it silences no meal beside it that lies on a lock, whatever reservation the day has (g665)', () => {
    // 08:00-10:50 forbids the starts of slots -5 to 33 (a break of six slots): a slot that is none (null) must not be read as slot 0 and found among them.
    const reservation = { classId: '7A', dayOfWeek: 2, startMinutes: 480, endMinutes: 650 };
    const onLock = { groupId: '7A', dayOfWeek: 2, startMinutes: 720 };
    const dated = { groupId: '7A', dayOfWeek: 2, startMinutes: 660, dated: true };
    const kinds = (meals: Array<typeof onLock & { dated?: boolean }>): string[] => new ClassLunch(base({ locks: [lesson(710, 740)], meals, reservations: [reservation] })).withoutBreak().map((entry) => entry.kind);
    expect(kinds([onLock])).toEqual(['MEAL_ON_LOCK']);
    expect(kinds([dated, onLock])).toEqual(['MEAL_ON_LOCK']);
  });

  it('blames no landing when the school\'s own hours leave the class nowhere to eat: the engine refuses whatever lands', () => {
    // A frame that closes at 11:15 leaves a 30-minute break no start in 11:00-12:30, with or without a lesson.
    const world = base({ frames: [{ minGrade: 7, maxGrade: 7, dayOfWeek: null, startMinutes: 480, endMinutes: 675 }] });
    expect(new ClassLunch(world).introducedBy([lesson(660, 720)])).toEqual([]);
    expect(new ClassLunch(world).withoutBreak()).toEqual([]);
    // The same of reservations alone.
    const closed = base({ reservations: [{ classId: '7A', dayOfWeek: 2, startMinutes: 660, endMinutes: 735 }] });
    expect(new ClassLunch(closed).introducedBy([lesson(660, 720)])).toEqual([]);
  });

  it('does not read a frame for a class whose years are not known, nor one of other years, nor one of another weekday', () => {
    const frames: ClassFrame[] = [{ minGrade: 7, maxGrade: 9, dayOfWeek: 2, startMinutes: 480, endMinutes: 720 }];
    expect(new ClassLunch(base({ frames, spans: new Map() })).introducedBy([lesson(660, 705)])).toEqual([]);
    expect(new ClassLunch(base({ frames, spans: new Map([['7A', [4, 6]]]) })).introducedBy([lesson(660, 705)])).toEqual([]);
    expect(new ClassLunch(base({ frames: [{ ...frames[0]!, dayOfWeek: 3 }] })).introducedBy([lesson(660, 705)])).toEqual([]);
    // Two frames compose by their intersection: the earlier close and the later open.
    const both: ClassFrame[] = [{ minGrade: 7, maxGrade: 9, dayOfWeek: null, startMinutes: 480, endMinutes: 780 }, { minGrade: 0, maxGrade: 12, dayOfWeek: 2, startMinutes: 480, endMinutes: 720 }];
    expect(new ClassLunch(base({ frames: both })).introducedBy([lesson(660, 705)])).toHaveLength(1);
  });

  it('holds in every period alike: a lock of the autumn takes the break the hours leave, in the autumn only', () => {
    const world = base({
      periodCount: 2,
      frames: [{ minGrade: 7, maxGrade: 9, dayOfWeek: null, startMinutes: 480, endMinutes: 720 }],
    });
    const autumn: LunchLock = { ...lesson(660, 705), periods: [true, false] };
    expect(new ClassLunch(world).introducedBy([autumn])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_declared', also: 'declared', period: 0 }]);
  });

  it("blames the ramtid in a sentence only when it cuts the window: the engine's `causes` names it whenever a frame reaches the class, `also` does not", () => {
    // A frame 08:00-15:00 reaches the class and leaves the window as it is; the reservation is what takes the last start.
    const world = base({
      frames: [{ minGrade: 7, maxGrade: 9, dayOfWeek: null, startMinutes: 480, endMinutes: 900 }],
      reservations: [{ classId: '7A', dayOfWeek: 2, startMinutes: 720, endMinutes: 750 }],
    });
    expect(new ClassLunch(world).introducedBy([lesson(660, 720)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_closed_declared', also: 'closed' }]);
    // The same school with a frame that cuts it says both.
    const cut = base({ ...world, frames: [{ minGrade: 7, maxGrade: 9, dayOfWeek: null, startMinutes: 480, endMinutes: 735 }] });
    expect(new ClassLunch(cut).introducedBy([lesson(660, 720)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_closed_declared', also: 'closed_declared' }]);
  });

  it('is asked as it always was by a world with no reservation and no frame', () => {
    const world = base({ spans: undefined });
    expect(new ClassLunch(world).introducedBy([lesson(660, 735)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK' }]);
  });
});
