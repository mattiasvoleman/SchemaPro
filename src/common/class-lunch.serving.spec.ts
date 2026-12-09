import { casesOf, cutOf, expectedVerdicts, verdictsOf, worldOf, alsoIsWhatTheEngineNames } from './__fixtures__/class-lunch-oracle-worlds';
import { ClassLunch, type ClassFrame, type ClassLunchWorld, type ClassServing, type LunchLock } from './class-lunch';

/*
 * Klassens lunchrast med SERVERING (matsalens sittningar), held to the engine.
 *
 * The oracle (optimization-engine/tests/test_class_lunch_serving_oracle.py) asks the engine's _verify_lunch about 2 000 small worlds, the narrow oracle's (a class's reservations, frames, locked
 * lessons and placed meals, some with periods) with the school's servings added, and writes __fixtures__/class-lunch-serving-cases.json. This asks the gateway's arithmetic about the same worlds
 * and fails on ANY difference in either direction; what the gateway answers for is read off the engine's refusals as class-lunch.narrow.spec.ts says.
 *
 * The three rules of the matching (servings.py): overlap of the years, the UNION of the windows (a serving permits, where a frame bounds), and a row of the weekday REPLACING the every-day rows
 * that day. Each window is cut to the grid inward and has to hold the break; the class may start where the servings' union and the frames' window both leave it room.
 */

const FIXTURE = casesOf('class-lunch-serving-cases.json');

describe('the engine\'s refusal of a class with no lunch break, with servings, asked of the oracle\'s worlds', () => {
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
    expect(said).toBeGreaterThan(1800);
  });

  it('is asked something that tells the servings apart from the frames and the locks', () => {
    expect(FIXTURE.filter((sample) => (sample.servings ?? []).length > 0).length).toBeGreaterThan(1500);
    const narrowed = FIXTURE.flatMap((sample) => expectedVerdicts(sample)).filter((row) => row.split('|')[4] !== '');
    expect(narrowed.filter((row) => row.endsWith('|locked_declared')).length).toBeGreaterThan(300);
    expect(narrowed.filter((row) => row.endsWith('|locked_closed_declared')).length).toBeGreaterThan(30);
    // The servings alone leave a class nowhere to eat, and the engine refuses whatever lands: no verdict ("låt stå").
    const silenced = FIXTURE.reduce((count, sample) => count + sample.expected.filter((row) => row[3] !== 'LUNCH_PLACEMENT_COLLIDES' && sample.alone.some((alone) => alone[0] === row[0] && alone[1] === row[1])).length, 0);
    expect(silenced).toBeGreaterThan(300);
    expect(FIXTURE.filter((sample) => sample.cut.periods > 1 && (sample.servings ?? []).length > 0).length).toBeGreaterThan(150);
  });
});

describe('the servings, in cases a person can read', () => {
  const rule = { startMinutes: 660, endMinutes: 750, minutes: 30 }; // 11:00-12:30, a 30-minute break: the starts are 11:00 to 12:00
  const base = (more: Partial<ClassLunchWorld>): ClassLunchWorld => ({ rule, eating: new Set(['7A']), sharing: new Map(), locks: [], meals: [], spans: new Map([['7A', [7, 7]]]), ...more });
  const lesson = (startMinutes: number, endMinutes: number, groupIds = ['7A']): LunchLock => ({ groupIds, dayOfWeek: 2, startMinutes, endMinutes });
  const sitting = (startMinutes: number, endMinutes: number, over: Partial<ClassServing> = {}): ClassServing => ({ minGrade: 7, maxGrade: 9, dayOfWeek: null, startMinutes, endMinutes, ...over });

  it('takes the starts a serving does not hold from a class, and refuses the landing that takes the last one it does', () => {
    // A sitting 11:00-12:00: the break may start between 11:00 and 11:30. A lesson 11:00-11:45 takes 10:31-11:44: only 11:45 and later are free of it, and they are not the sitting's.
    const world = base({ servings: [sitting(660, 720)] });
    expect(new ClassLunch(world).introducedBy([lesson(660, 705)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_declared', also: 'served' }]);
    // Without the sitting the same lesson leaves 11:45 to eat in.
    expect(new ClassLunch(base({})).introducedBy([lesson(660, 705)])).toEqual([]);
    // A lesson that leaves the last start the sitting allows (11:30) is let through.
    expect(new ClassLunch(world).introducedBy([lesson(660, 690)])).toEqual([]);
  });

  it('unites the windows of the servings that reach the class: a class may eat in either', () => {
    // 11:00-11:40 and 12:00-12:30: the starts are 11:00-11:10 and 12:00. A lesson 11:00-11:30 takes 10:31-11:29, so 11:30 and 11:40... are free of it but not the sittings'; 12:00 is the one left.
    const world = base({ servings: [sitting(660, 700), sitting(720, 750)] });
    expect(new ClassLunch(world).introducedBy([lesson(660, 690)])).toEqual([]);
    // A lesson 11:00-12:30 takes every start: it is refused whichever sitting the class could have used.
    expect(new ClassLunch(world).introducedBy([lesson(660, 750)])).toHaveLength(1);
  });

  it('lets a serving of the weekday take the place of the every-day ones that day, and only that day', () => {
    // Every day 12:00-12:30, Tuesday 11:00-11:40: on a Tuesday the class eats at 11:00-11:10 and nowhere else, whatever the every-day row says.
    const world = base({ servings: [sitting(720, 750), sitting(660, 700, { dayOfWeek: 2 })] });
    // A lesson 11:00-11:30 on a Tuesday takes the Tuesday sitting's starts: refused (the every-day sitting would have left 12:00).
    expect(new ClassLunch(world).introducedBy([lesson(660, 690)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_declared', also: 'served' }]);
    // The same lesson on a Wednesday is the every-day sitting's: 12:00 is free.
    expect(new ClassLunch(world).introducedBy([{ ...lesson(660, 690), dayOfWeek: 3 }])).toEqual([]);
  });

  it('matches by overlap of the years, and not a class whose years are not known', () => {
    const world = base({ servings: [sitting(660, 720)] });
    expect(new ClassLunch({ ...world, spans: new Map() }).introducedBy([lesson(660, 705)])).toEqual([]);
    expect(new ClassLunch({ ...world, spans: new Map([['7A', [4, 6]]]) }).introducedBy([lesson(660, 705)])).toEqual([]);
    // A class of years 6 and 7 has year-7 pupils in it: the sitting of 7-9 reaches it.
    expect(new ClassLunch({ ...world, spans: new Map([['7A', [6, 7]]]) }).introducedBy([lesson(660, 705)])).toHaveLength(1);
  });

  it('cuts a window to the grid inward, and lets a window too short for the break contribute nothing', () => {
    // 11:02-12:00: the first start is 11:05 (rounded up) and the last 11:30. A lesson 11:05-11:50 takes 10:36-11:49, so only 11:50 and later would be free, and they are not the sitting's.
    expect(new ClassLunch(base({ servings: [sitting(662, 720)] })).introducedBy([lesson(665, 710)])).toHaveLength(1);
    // A sitting 11:00-11:20 cannot hold a 30-minute break: with no other the class has nowhere to eat, whatever lands, and no landing is blamed.
    expect(new ClassLunch(base({ servings: [sitting(660, 680)] })).introducedBy([lesson(660, 705)])).toEqual([]);
    // With a second sitting that can, the short one is ignored and the class eats in the second.
    expect(new ClassLunch(base({ servings: [sitting(660, 680), sitting(690, 750)] })).introducedBy([lesson(660, 690)])).toEqual([]);
  });

  it('says what cuts the window truthfully: a frame and a serving each only when it does', () => {
    const frames: ClassFrame[] = [{ minGrade: 7, maxGrade: 9, dayOfWeek: null, startMinutes: 480, endMinutes: 960 }];
    // A frame 08:00-16:00 reaches the class and leaves the window whole; the serving is what takes the last start.
    expect(new ClassLunch(base({ frames, servings: [sitting(660, 720)] })).introducedBy([lesson(660, 705)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_declared', also: 'served' }]);
    // A sitting that holds the whole window (11:00-12:30) reaches the class and cuts nothing: the frame that closes at 11:45 is what takes the last start, and is the only one the sentence names.
    const whole = base({ frames: [{ ...frames[0]!, endMinutes: 705 }], servings: [sitting(660, 750)] });
    expect(new ClassLunch(whole).introducedBy([lesson(660, 690)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_declared', also: 'declared' }]);
    // The same of a reservation: the sitting is named only when it is among what takes the start.
    const closed = base({ reservations: [{ classId: '7A', dayOfWeek: 2, startMinutes: 720, endMinutes: 750 }], servings: [sitting(660, 750)] });
    expect(new ClassLunch(closed).introducedBy([lesson(660, 720)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_closed_declared', also: 'closed' }]);
    // Both cut: the sitting (11:00-12:00: the starts 11:00-11:30) and a frame that closes at 11:45 (11:00-11:15); the lesson takes the starts both leave.
    const both = base({ frames: [{ ...frames[0]!, endMinutes: 705 }], servings: [sitting(660, 720)] });
    expect(new ClassLunch(both).introducedBy([lesson(660, 690)])).toEqual([{ classId: '7A', dayOfWeek: 2, kind: 'NO_BREAK', causes: 'locked_declared', also: 'declared_served' }]);
  });
});
