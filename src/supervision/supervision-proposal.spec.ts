import {
  cutGap,
  followsOn,
  inRuns,
  proposeShifts,
  ramLeftFor,
  refusalOf,
  sitePair,
  uppdragCuts,
  type Engagement,
  type ProposalGap,
  type ProposalInput,
  type ProposalTeacher,
} from './supervision-proposal';

// 2027-01-04 is a Monday, ISO week 1 (odd).
const MONDAYS = ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25'];
const at = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

const gap = (start: string, end: string, over: Partial<ProposalGap> = {}): ProposalGap => ({
  areaId: 'yard',
  areaName: 'Skolgården',
  siteId: null,
  dayOfWeek: 1,
  start: at(start),
  end: at(end),
  from: MONDAYS[0]!,
  to: MONDAYS[3]!,
  days: MONDAYS,
  missing: 1,
  ...over,
});
const has = (kind: Engagement['kind'], start: string, end: string, over: Partial<Engagement> = {}): Engagement => ({
  teacherId: 't',
  kind,
  dayOfWeek: 1,
  start: at(start),
  end: at(end),
  from: '2026-08-17',
  to: '2027-06-11',
  weeks: 'ALL_WEEKS',
  siteId: null,
  ...over,
});
const teacher = (userId: string, over: Partial<ProposalTeacher> = {}): ProposalTeacher => ({
  userId,
  name: userId,
  percent: 100,
  ram: null,
  minutes: 0,
  ...over,
});
/** The uppdrag Rastvakt, all year unless dated. */
const ram = (minutes: number, from = '2026-08-17', to = '2027-06-11') => [{ minutes, from, to }];
const LUNCH = { start: at('11:00'), end: at('12:30'), minutes: 30 };
const rules = (over: Partial<ProposalInput> = {}) => ({ covers: [], away: [], lunch: null, travel: new Map<string, number>(), ...over });
const refusal = (wanted: ProposalGap, held: Engagement[], over: Partial<ProposalInput> = {}) => refusalOf(wanted, 't', held, rules(over));
const input = (over: Partial<ProposalInput>): ProposalInput => ({ gaps: [], teachers: [], engagements: [], ...rules(), ...over });

describe('refusalOf: who may never take a pass', () => {
  const pass = gap('10:00', '10:20');

  it('refuses a lesson, another pass and a closed or uppdrag time that shares a minute, and takes one that only touches', () => {
    expect(refusal(pass, [])).toBeNull();
    expect(refusal(pass, [has('LESSON', '09:00', '10:01')])).toBe('LESSON');
    expect(refusal(pass, [has('PASS', '10:19', '10:40')])).toBe('PASS');
    expect(refusal(pass, [has('CLOSED', '08:00', '16:00')])).toBe('CLOSED');
    expect(refusal(pass, [has('DUTY', '10:00', '11:00')])).toBe('CLOSED');
    expect(refusal(pass, [has('LESSON', '09:00', '10:00'), has('LESSON', '10:20', '11:00'), has('LESSON', '10:00', '10:20', { dayOfWeek: 2 })])).toBe('LESSON');
    expect(refusal(pass, [has('LESSON', '09:00', '10:00'), has('LESSON', '10:20', '11:00')])).toBeNull();
  });

  it('refuses a time at another school of the huvudman, and counts it as work', () => {
    expect(refusal(pass, [has('ELSEWHERE', '10:10', '11:00')])).toBe('OTHER_SCHOOL');
    expect(refusal(pass, [has('ELSEWHERE', '10:10', '11:00'), has('LESSON', '09:00', '10:10')])).toBe('LESSON');
    expect(refusal(gap('12:00', '12:21'), [has('ELSEWHERE', '07:20', '11:59')])).toBe('RAST');
  });

  it('takes a pass within the uppdrag Rastvakt’s own time, which is work and takes no lunch from it', () => {
    expect(refusal(pass, [has('RASTVAKT', '09:30', '10:30')])).toBeNull();
    expect(refusal(pass, [has('RASTVAKT', '10:00', '10:20')])).toBeNull();
    // It does not fit within it: stopped as by any other set time.
    expect(refusal(pass, [has('RASTVAKT', '10:05', '11:00')])).toBe('CLOSED');
    expect(refusal(pass, [has('RASTVAKT', '09:00', '10:15')])).toBe('CLOSED');
    // Everything else in the way still counts.
    expect(refusal(pass, [has('RASTVAKT', '09:30', '10:30'), has('LESSON', '10:00', '11:00')])).toBe('LESSON');
    // The whole lunch window set aside for rastvakt: the pass inside it takes no lunch, and the same time outside it does.
    const lunchtime = gap('11:30', '12:00');
    expect(refusal(lunchtime, [has('RASTVAKT', '11:00', '12:30')], { lunch: LUNCH })).toBeNull();
    expect(refusal(gap('12:00', '12:30'), [has('RASTVAKT', '11:00', '12:00'), has('LESSON', '12:30', '13:00')], { lunch: LUNCH })).toBe('LUNCH');
    // Work all the same: five hours and a pass in it.
    expect(refusal(gap('12:00', '12:21'), [has('RASTVAKT', '07:20', '12:30')])).toBe('RAST');
  });

  it('counts only what is there on a date the pass runs', () => {
    expect(refusal(pass, [has('LESSON', '10:00', '11:00', { from: '2027-02-01' })])).toBeNull();
    expect(refusal(pass, [has('LESSON', '10:00', '11:00', { to: '2027-01-03' })])).toBeNull();
    // Tuesday to Sunday: the dates meet the pass's, and no Monday is among them.
    expect(refusal(pass, [has('LESSON', '10:00', '11:00', { from: '2027-01-05', to: '2027-01-10' })])).toBeNull();
    expect(refusal(pass, [has('LESSON', '10:00', '11:00', { from: '2027-01-05', to: '2027-01-11' })])).toBe('LESSON');
    // A lesson every other week is there some week, and a pass is there every week.
    expect(refusal(pass, [has('LESSON', '10:00', '11:00', { weeks: 'EVEN_WEEKS' })])).toBe('LESSON');
  });

  it('refuses a pass the teacher takes as vikarie on one of the dates', () => {
    const cover = (date: string, start = '10:00', end = '10:20') => ({ teacherId: 't', date, start: at(start), end: at(end) });
    expect(refusal(pass, [], { covers: [cover('2027-01-11')] })).toBe('PASS');
    expect(refusal(pass, [], { covers: [cover('2027-02-01'), cover('2027-01-11', '10:20', '10:40'), { ...cover('2027-01-11'), teacherId: 'u' }] })).toBeNull();
  });

  it('refuses a teacher away for more than half of the dates left, and not for half', () => {
    const away = (dates: string[]) => dates.map((date) => ({ teacherId: 't', date, start: 0, end: 24 * 60 }));
    expect(refusal(pass, [], { away: away(MONDAYS.slice(0, 2)) })).toBeNull();
    expect(refusal(pass, [], { away: away(MONDAYS.slice(0, 3)) })).toBe('AWAY');
    // Away another part of the day is not away from the pass.
    expect(refusal(pass, [], { away: MONDAYS.map((date) => ({ teacherId: 't', date, start: at('13:00'), end: at('16:00') })) })).toBeNull();
  });

  it('never takes the last whole lunch in the window', () => {
    const lunchtime = gap('11:30', '12:00');
    expect(refusal(lunchtime, [], { lunch: LUNCH })).toBeNull();
    expect(refusal(lunchtime, [has('LESSON', '10:00', '11:30')], { lunch: LUNCH })).toBeNull();
    expect(refusal(lunchtime, [has('LESSON', '10:00', '11:30'), has('LESSON', '12:01', '13:00')], { lunch: LUNCH })).toBe('LUNCH');
    expect(refusal(lunchtime, [has('LESSON', '10:00', '11:30'), has('CLOSED', '12:01', '13:00')], { lunch: LUNCH })).toBe('LUNCH');
    // What starts after the window leaves nothing more to eat in: 12.00-12.20 is all there is.
    expect(refusal(lunchtime, [has('LESSON', '10:00', '11:30'), has('LESSON', '12:20', '12:30'), has('LESSON', '14:00', '15:00')], { lunch: LUNCH })).toBe('LUNCH');
    expect(refusal(lunchtime, [has('LESSON', '10:00', '11:30'), has('LESSON', '12:29', '13:00'), has('LESSON', '15:00', '16:00')], { lunch: { ...LUNCH, minutes: 45 } })).toBe('LUNCH');
    // Outside the window, and with no lunch at the school, a pass takes no lunch.
    expect(refusal(gap('13:00', '13:20'), [has('LESSON', '11:00', '12:30')], { lunch: LUNCH })).toBeNull();
    expect(refusal(lunchtime, [has('LESSON', '10:00', '11:30'), has('LESSON', '12:01', '13:00')])).toBeNull();
  });

  it('never makes more than five hours without half an hour, uppdrag times counted as work and closed times not', () => {
    const morning = [has('LESSON', '07:30', '09:45'), has('LESSON', '10:35', '12:11')];
    // 07.30-12.11 holds a fifty minute opening; a pass in it joins the two stretches.
    expect(refusal(gap('09:50', '10:30'), morning)).toBeNull();
    expect(refusal(gap('09:50', '10:30'), [has('LESSON', '07:00', '09:45'), has('LESSON', '10:35', '12:11')])).toBe('RAST');
    expect(refusal(gap('12:00', '12:20'), [has('LESSON', '07:20', '11:59')])).toBeNull();
    expect(refusal(gap('12:00', '12:21'), [has('LESSON', '07:20', '11:59')])).toBe('RAST');
    expect(refusal(gap('12:00', '12:21'), [has('DUTY', '07:20', '11:59')])).toBe('RAST');
    expect(refusal(gap('12:00', '12:21'), [has('CLOSED', '07:20', '11:59')])).toBeNull();
    // A long stretch elsewhere in the day is not the pass's doing.
    expect(refusal(gap('15:00', '15:20'), [has('LESSON', '07:00', '13:00')])).toBeNull();
  });

  it('asks the walk from the nearest lesson before and to the nearest after, and the same site where no figure is', () => {
    const inA = gap('10:00', '10:20', { siteId: 'A' });
    const travel = new Map([[sitePair('A', 'B'), 10]]);
    expect(refusal(inA, [has('LESSON', '08:00', '09:50', { siteId: 'B' })], { travel })).toBeNull();
    expect(refusal(inA, [has('LESSON', '08:00', '09:51', { siteId: 'B' })], { travel })).toBe('TRAVEL');
    expect(refusal(inA, [has('LESSON', '10:29', '11:00', { siteId: 'B' })], { travel })).toBe('TRAVEL');
    expect(refusal(inA, [has('LESSON', '08:00', '09:00', { siteId: 'C' })], { travel })).toBe('TRAVEL');
    expect(refusal(inA, [has('LESSON', '08:00', '09:00', { siteId: 'B' }), has('LESSON', '09:10', '09:55', { siteId: 'A' })], { travel })).toBeNull();
    expect(refusal(inA, [has('LESSON', '08:00', '09:55', { siteId: 'A' })], { travel })).toBeNull();
    expect(refusal(gap('10:00', '10:20'), [has('LESSON', '08:00', '09:55', { siteId: 'C' })], { travel })).toBeNull();
  });

  it('judges the day one period and one parity at a time', () => {
    const lunchtime = gap('11:30', '12:00');
    const autumn = { from: '2026-08-17', to: '2027-01-10' };
    const spring = { from: '2027-01-11', to: '2027-06-11' };
    // Each period leaves one lunch, not the same one: laid on top of each other they would leave none.
    expect(refusal(lunchtime, [has('LESSON', '10:00', '11:30', autumn), has('LESSON', '12:01', '13:00', spring)], { lunch: LUNCH })).toBeNull();
    expect(refusal(lunchtime, [has('LESSON', '10:00', '11:30', { weeks: 'ODD_WEEKS' }), has('LESSON', '12:01', '13:00', { weeks: 'EVEN_WEEKS' })], { lunch: LUNCH })).toBeNull();
    expect(refusal(lunchtime, [has('LESSON', '10:00', '11:30', spring), has('LESSON', '12:01', '13:00', spring)], { lunch: LUNCH })).toBe('LUNCH');
  });
});

describe('proposeShifts: who is chosen', () => {
  const chosen = (result: ReturnType<typeof proposeShifts>) => result.passes.map((pass) => pass.userId);

  it('asks only those with the uppdrag Rastvakt when somebody has it, and takes the most left of its time', () => {
    const teachers = [teacher('none'), teacher('little', { ram: ram(60), minutes: 30 }), teacher('much', { ram: ram(60), minutes: 10 })];
    const engagements = [has('PASS', '13:00', '13:30', { teacherId: 'little', dayOfWeek: 2 }), has('PASS', '13:00', '13:10', { teacherId: 'much', dayOfWeek: 3 })];
    const result = proposeShifts(input({ gaps: [gap('10:00', '10:20')], teachers, engagements }));
    expect(result.basis).toBe('UPPDRAG');
    expect(result.passes).toEqual([expect.objectContaining({ userId: 'much', minutesBefore: 10, ramLeft: 50 })]);
  });

  it('never gives more minutes a week than the uppdrag says, on whatever weekdays, and says who had no time left', () => {
    const gaps = [1, 2, 3, 4].map((dayOfWeek) => gap('10:00', '10:20', { dayOfWeek }));
    const result = proposeShifts(input({ gaps, teachers: [teacher('a', { ram: ram(60) })] }));
    expect(result.passes.map((pass) => [pass.gap.dayOfWeek, pass.ramLeft])).toEqual([
      [1, 60],
      [2, 40],
      [3, 20],
    ]);
    expect(result.unfilled.map((left) => [left.gap.dayOfWeek, left.reasons])).toEqual([[4, { RAM: 1 }]]);
    // Somebody busy then is said to be busy, not out of time.
    const busy = proposeShifts(input({ gaps: [gap('10:00', '10:20')], teachers: [teacher('a', { ram: ram(10) })], engagements: [has('LESSON', '10:00', '11:00', { teacherId: 'a' })] }));
    expect(busy.unfilled[0]!.reasons).toEqual({ LESSON: 1 });
  });

  it('sets no ceiling where nobody has the uppdrag', () => {
    const gaps = [1, 2, 3, 4, 5].map((dayOfWeek) => gap('10:00', '10:20', { dayOfWeek }));
    const result = proposeShifts(input({ gaps, teachers: [teacher('a')] }));
    expect(result.passes.map((pass) => pass.ramLeft)).toEqual([null, null, null, null, null]);
  });

  it('does not turn to the others when nobody with the uppdrag can', () => {
    const teachers = [teacher('none'), teacher('ram', { ram: ram(60) })];
    const result = proposeShifts(input({ gaps: [gap('10:00', '10:20')], teachers, engagements: [has('LESSON', '10:00', '11:00', { teacherId: 'ram' })] }));
    expect(result).toEqual({ basis: 'UPPDRAG', passes: [], unfilled: [expect.objectContaining({ missing: 1, reasons: { LESSON: 1 } })] });
  });

  it('without the uppdrag takes the fewest rastvakt minutes for the tjänstgöringsgrad, and reads none said as 100 %', () => {
    const teachers = [teacher('half', { percent: 50, minutes: 30 }), teacher('full', { percent: 100, minutes: 50 }), teacher('unsaid', { percent: null, minutes: 55 })];
    const result = proposeShifts(input({ gaps: [gap('10:00', '10:20')], teachers }));
    expect(result.basis).toBe('ALL_TEACHERS');
    expect(result.passes).toEqual([expect.objectContaining({ userId: 'full', minutesBefore: 50, ramLeft: null })]);
  });

  it('splits equal teachers by name and never by id, and counts what it has proposed', () => {
    const teachers = [teacher('a', { name: 'Öberg Olle' }), teacher('b', { name: 'Alm Anna' })];
    const gaps = [gap('10:00', '10:20'), gap('14:00', '14:20'), gap('15:00', '15:20')];
    expect(chosen(proposeShifts(input({ gaps, teachers })))).toEqual(['b', 'a', 'b']);
  });

  it('gives two places in one break to two teachers, and says the place nobody can take', () => {
    const teachers = [teacher('a'), teacher('b')];
    const result = proposeShifts(input({ gaps: [gap('10:00', '10:20', { missing: 3 })], teachers }));
    expect(chosen(result)).toEqual(['a', 'b']);
    expect(result.unfilled).toEqual([expect.objectContaining({ missing: 1, reasons: { PASS: 2 } })]);
  });

  it('fills the gap the fewest can take first', () => {
    // Only a can take the late gap; asked in the order of the day, a would take the early one and be too long at work.
    const teachers = [teacher('a'), teacher('b')];
    const engagements = [has('LESSON', '07:00', '09:00', { teacherId: 'a' }), has('LESSON', '09:25', '11:35', { teacherId: 'a' }), has('LESSON', '11:00', '13:00', { teacherId: 'b' })];
    const result = proposeShifts(input({ gaps: [gap('09:00', '09:20'), gap('11:40', '11:55')], teachers, engagements }));
    expect(result.passes.map((pass) => [pass.gap.start, pass.userId])).toEqual([
      [at('11:40'), 'a'],
      [at('09:00'), 'b'],
    ]);
  });
});

describe('inRuns: parts that follow on each other and say the same', () => {
  const part = (whole: number, from: string, to: string, who = 'a') => ({ whole, from, to, who });
  const runs = (items: ReturnType<typeof part>[]) =>
    inRuns(
      items,
      (item) => item,
      (item) => item.who,
    ).map((run) => run.map((item) => `${item.whole}:${item.from}:${item.who}`));

  it('joins them by date, and a run stands where its first item stood', () => {
    expect(runs([part(0, '2027-01-18', '2027-01-25'), part(1, '2027-01-04', '2027-01-04', 'b'), part(0, '2027-01-04', '2027-01-11')])).toEqual([
      ['0:2027-01-04:a', '0:2027-01-18:a'],
      ['1:2027-01-04:b'],
    ]);
  });

  it('stands a run where its first item stood, also where a later run of the same kind comes after another’s', () => {
    expect(runs([part(0, '2027-01-04', '2027-01-04'), part(1, '2027-01-04', '2027-01-04', 'b'), part(0, '2027-01-18', '2027-01-18')])).toEqual([
      ['0:2027-01-04:a'],
      ['1:2027-01-04:b'],
      ['0:2027-01-18:a'],
    ]);
  });

  it('joins neither another gap’s part, nor another answer, nor over a week that no part has', () => {
    // The week after, and the same gap: the batch asks this of a row that names more than one part.
    expect(followsOn(part(0, '2027-01-04', '2027-01-11'), part(0, '2027-01-18', '2027-01-25'))).toBe(true);
    expect(followsOn(part(0, '2027-01-04', '2027-01-11'), part(1, '2027-01-18', '2027-01-25'))).toBe(false);
    expect(runs([part(0, '2027-01-04', '2027-01-11'), part(1, '2027-01-18', '2027-01-25')])).toHaveLength(2);
    expect(runs([part(0, '2027-01-04', '2027-01-11'), part(0, '2027-01-18', '2027-01-25', 'b')])).toHaveLength(2);
    expect(runs([part(0, '2027-01-04', '2027-01-11'), part(0, '2027-01-25', '2027-02-01')])).toHaveLength(2);
    // One answer between two alike: they do not follow on each other.
    expect(runs([part(0, '2027-01-04', '2027-01-04'), part(0, '2027-01-11', '2027-01-11', 'b'), part(0, '2027-01-18', '2027-01-18')])).toHaveLength(3);
  });

  it('keeps the same weeks for everybody, whatever the parts', () => {
    const week = (index: number) => new Date(Date.parse('2027-01-04T00:00:00.000Z') + index * 7 * 86400000).toISOString().slice(0, 10);
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    let joined = 0;
    for (let round = 0; round < 500; round += 1) {
      const items: ReturnType<typeof part>[] = [];
      for (let whole = 0; whole < 3; whole += 1) {
        for (let at = 0; at < 12; ) {
          const length = 1 + random(3);
          // Now and then a part that has no date, and is not there.
          if (random(5) > 0) for (const who of ['a', 'b', 'c'].filter(() => random(2) === 0)) items.push(part(whole, week(at), week(at + length - 1), who));
          at += length;
        }
      }
      items.sort(() => random(3) - 1);
      const weeksOf = (whole: number, who: string, from: string, to: string) => {
        const list: string[] = [];
        for (let index = 0; week(index) <= to; index += 1) if (week(index) >= from) list.push(`${whole}|${who}|${week(index)}`);
        return list;
      };
      const before = items.flatMap((item) => weeksOf(item.whole, item.who, item.from, item.to)).sort();
      const result = inRuns(
        items,
        (item) => item,
        (item) => item.who,
      );
      const after = result.flatMap((run) => weeksOf(run[0]!.whole, run[0]!.who, run[0]!.from, run[run.length - 1]!.to)).sort();
      expect({ round, weeks: after }).toEqual({ round, weeks: before });
      expect(result.flat()).toHaveLength(items.length);
      joined += items.length - result.length;
    }
    expect(joined).toBeGreaterThan(1000);
  });
});

describe('ramLeftFor: what is left of the uppdrag for a pass', () => {
  const wanted = gap('10:00', '10:20');
  const passFrom = (from: string, over: Partial<Engagement> = {}) => has('PASS', '13:00', '13:20', { dayOfWeek: 2, from, ...over });

  it('takes the passes of each week, on any weekday, and nothing but passes', () => {
    expect(ramLeftFor(wanted, ram(60), [])).toBe(60);
    expect(ramLeftFor(wanted, ram(60), [passFrom('2026-08-17'), passFrom('2026-08-17', { dayOfWeek: 5 }), has('LESSON', '13:00', '14:00')])).toBe(20);
    // A Tuesday pass from the Tuesday after the first Monday is in that week.
    expect(ramLeftFor(gap('10:00', '10:20', { days: ['2027-01-04'] }), ram(60), [passFrom('2027-01-05')])).toBe(40);
    // One that ended the week before is not.
    expect(ramLeftFor(wanted, ram(60), [passFrom('2026-08-17', { to: '2026-12-29' })])).toBe(60);
  });

  it('says the least left on any of the dates', () => {
    // Four Mondays. A pass on one of them alone is taken from the figure for all.
    expect(ramLeftFor(wanted, ram(60), [passFrom('2027-01-25')])).toBe(40);
    expect(ramLeftFor(wanted, ram(60), [passFrom('2027-01-11')])).toBe(40);
    expect(ramLeftFor(wanted, ram(60), [passFrom('2026-08-17', { to: '2027-01-08' }), passFrom('2027-01-18', { dayOfWeek: 3 }), passFrom('2027-01-18', { dayOfWeek: 4 })])).toBe(20);
    // An autumn of 20 and a spring of 100 leave 20 for a pass that runs through both.
    expect(ramLeftFor(wanted, [...ram(20, '2026-08-17', '2027-01-10'), ...ram(100, '2027-01-11')], [])).toBe(20);
  });

  it('takes a pass of another weekday by the week it is in, not by the date of the gap', () => {
    // A Friday gap in the week of 4 January: a Monday pass that ended that Monday was in the week.
    expect(ramLeftFor(gap('10:00', '10:20', { dayOfWeek: 5, days: ['2027-01-08'] }), ram(60), [passFrom('2026-08-17', { dayOfWeek: 1, to: '2027-01-04' })])).toBe(40);
  });

  it('asks the one with the most left first, whatever minutes they hold', () => {
    const teachers = [teacher('a', { ram: ram(40) }), teacher('b', { ram: ram(100) })];
    expect(proposeShifts(input({ gaps: [wanted], teachers })).passes.map((entry) => entry.userId)).toEqual(['b']);
  });

  it('counts an uppdrag on its own dates only, never as the year’s average, and two in turn do not add up', () => {
    expect(ramLeftFor(wanted, ram(60, '2026-08-17', '2027-01-25'), [])).toBe(60);
    expect(ramLeftFor(wanted, ram(60, '2026-08-17', '2027-01-24'), [])).toBe(0);
    expect(ramLeftFor(wanted, [...ram(30, '2026-08-17', '2027-01-17'), ...ram(30, '2027-01-18', '2027-06-11')], [])).toBe(30);
    // Two at once do.
    expect(ramLeftFor(wanted, [...ram(30), ...ram(30)], [])).toBe(60);
  });

  it('asks nothing of an uppdrag that does not run on all the dates of the pass', () => {
    for (const person of [teacher('a', { ram: ram(60, '2026-08-17', '2027-01-03') }), teacher('a', { ram: ram(60, '2027-01-18') })]) {
      const result = proposeShifts(input({ gaps: [wanted], teachers: [person] }));
      expect([result.basis, result.passes, result.unfilled[0]!.reasons]).toEqual(['UPPDRAG', [], { RAM: 1 }]);
    }
  });
});

describe('uppdragCuts and cutGap: where a gap is cut in parts', () => {
  const person = (...spans: (readonly [string, string])[]) => ({ ram: spans.map(([from, to]) => ({ minutes: 20, from, to })) });
  const cuts = (...spans: (readonly [string, string])[]) => uppdragCuts([person(...spans)], '2027-01-01', '2027-06-11');
  const parts = (wanted: ProposalGap, dates: readonly string[]) => cutGap(wanted, dates).map((part) => [part.from, part.to, part.days.length]);

  it('cuts at the days after today where an uppdrag starts, and the day after one ends', () => {
    expect(cuts(['2027-01-11', '2027-01-20'])).toEqual(['2027-01-11', '2027-01-21']);
    // Today and before, and past the year: no cut.
    expect(cuts(['2027-01-01', '2027-06-11'])).toEqual([]);
    expect(cuts(['2026-08-17', '2027-01-01'])).toEqual(['2027-01-02']);
    expect(cuts(['2026-08-17', '2026-12-31'])).toEqual([]);
    // Two that change on the same day are one cut.
    expect(cuts(['2026-08-17', '2027-01-17'], ['2027-01-18', '2027-06-11'])).toEqual(['2027-01-18']);
    expect(uppdragCuts([{ ram: null }, person(['2027-02-01', '2027-06-11']), person(['2027-01-11', '2027-06-11'])], '2027-01-01', '2027-06-11')).toEqual([
      '2027-01-11',
      '2027-02-01',
    ]);
  });

  it('cuts on the läsår’s last day too, and a gap on its last date', () => {
    // One that starts that day, and one that ended the day before.
    expect(cuts(['2027-06-11', '2027-06-30'])).toEqual(['2027-06-11']);
    expect(cuts(['2026-08-17', '2027-06-10'])).toEqual(['2027-06-11']);
    // The gap's last Monday is a part of its own.
    expect(parts(gap('10:00', '10:20'), ['2027-01-25'])).toEqual([
      [MONDAYS[0], MONDAYS[2], 3],
      [MONDAYS[3], MONDAYS[3], 1],
    ]);
  });

  it('gives each part the weekday’s dates it runs on, from the first date on or after the cut', () => {
    const wanted = gap('10:00', '10:20');
    expect(parts(wanted, [])).toEqual([['2027-01-04', '2027-01-25', 4]]);
    // A Wednesday: the part starts the Monday after, and the one before ends a week before that.
    expect(parts(wanted, ['2027-01-13'])).toEqual([
      ['2027-01-04', '2027-01-11', 2],
      ['2027-01-18', '2027-01-25', 2],
    ]);
    // Two cuts in one week are one, and a cut before the first date or after the last is none.
    expect(parts(wanted, ['2027-01-02', '2027-01-12', '2027-01-15', '2027-01-26'])).toEqual([
      ['2027-01-04', '2027-01-11', 2],
      ['2027-01-18', '2027-01-25', 2],
    ]);
  });

  it('drops a part with no date to run on', () => {
    // The second week is a lov: a part of that week alone is none.
    const wanted = gap('10:00', '10:20', { days: ['2027-01-04', '2027-01-18', '2027-01-25'] });
    expect(parts(wanted, ['2027-01-11', '2027-01-18'])).toEqual([
      ['2027-01-04', '2027-01-04', 1],
      ['2027-01-18', '2027-01-25', 2],
    ]);
  });
});

/*
 * THE ORACLE: each proposed pass asked again, date by date and parity by parity, in minutes of the day. It shares no code with the module. Then each gap left
 * unfilled: nobody may pass the oracle for it.
 */
const DAY = 24 * 60;
const weekdays = (from: string, to: string) => {
  const dates: string[] = [];
  for (let time = Date.parse(`${from}T00:00:00Z`); time <= Date.parse(`${to}T00:00:00Z`); time += 7 * 24 * 60 * 60 * 1000) {
    dates.push(new Date(time).toISOString().slice(0, 10));
  }
  return dates;
};

function may(wanted: ProposalGap, teacherId: string, engagements: readonly Engagement[], all: ProposalInput): boolean {
  const own = engagements.filter((entry) => entry.teacherId === teacherId && entry.dayOfWeek === wanted.dayOfWeek);
  const dates = weekdays(wanted.from, wanted.to);
  const there = (entry: Engagement, date: string) => entry.from <= date && entry.to >= date;
  const share = (start: number, end: number) => start < wanted.end && end > wanted.start;
  const setAside = (entry: Engagement) => entry.kind === 'RASTVAKT' && entry.start <= wanted.start && entry.end >= wanted.end;
  if (own.some((entry) => !setAside(entry) && share(entry.start, entry.end) && dates.some((date) => there(entry, date)))) return false;
  if (all.covers.some((cover) => cover.teacherId === teacherId && wanted.days.includes(cover.date) && share(cover.start, cover.end))) return false;
  const gone = wanted.days.filter((date) => all.away.some((entry) => entry.teacherId === teacherId && entry.date === date && share(entry.start, entry.end)));
  if (gone.length > wanted.days.length / 2) return false;

  for (const date of dates) {
    for (const parity of ['ODD_WEEKS', 'EVEN_WEEKS']) {
      const today = own.filter((entry) => there(entry, date) && (entry.weeks === 'ALL_WEEKS' || entry.weeks === parity));
      const busy = Array<boolean>(DAY).fill(false);
      const work = Array<boolean>(DAY).fill(false);
      for (const entry of [...today, { start: wanted.start, end: wanted.end, kind: 'PASS' as const }]) {
        const aside = entry.kind === 'RASTVAKT' && entry.start <= wanted.start && entry.end >= wanted.end;
        for (let minute = entry.start; minute < entry.end; minute += 1) {
          if (!aside) busy[minute] = true;
          if (entry.kind !== 'CLOSED') work[minute] = true;
        }
      }
      const lunch = all.lunch;
      if (lunch && lunch.minutes > 0 && share(lunch.start, lunch.end)) {
        let found = false;
        for (let start = lunch.start; start + lunch.minutes <= lunch.end; start += 1) found ||= !busy.slice(start, start + lunch.minutes).some(Boolean);
        if (!found) return false;
      }
      // Walk out from the pass in both directions until half an hour of nothing.
      let first = wanted.start;
      for (let minute = wanted.start - 1, idle = 0; minute >= 0 && idle < 30; minute -= 1) {
        idle = work[minute] ? 0 : idle + 1;
        if (work[minute]) first = minute;
      }
      let last = wanted.end;
      for (let minute = wanted.end, idle = 0; minute < DAY && idle < 30; minute += 1) {
        idle = work[minute] ? 0 : idle + 1;
        if (work[minute]) last = minute + 1;
      }
      if (last - first > 300) return false;
      if (wanted.siteId === null) continue;
      const placed = today.filter((entry) => entry.siteId !== null);
      for (const side of ['before', 'after'] as const) {
        const ranged = placed
          .map((entry) => ({ entry, free: side === 'before' ? wanted.start - entry.end : entry.start - wanted.end }))
          .filter((row) => row.free >= 0);
        const nearest = Math.min(...ranged.map((row) => row.free));
        for (const row of ranged.filter((other) => other.free === nearest)) {
          if (row.entry.siteId === wanted.siteId) continue;
          const minutes = all.travel.get(sitePair(row.entry.siteId!, wanted.siteId));
          if (minutes === undefined || minutes > row.free) return false;
        }
      }
    }
  }
  return true;
}

/** The uppdrag's time, counted another way: date by date, each week's seven dates walked for the passes that have a date in it. */
function leftByDate(wanted: ProposalGap, person: ProposalTeacher, passes: readonly Engagement[]): number[] {
  const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
  return wanted.days.map((date) => {
    const monday = Date.parse(`${date}T00:00:00Z`) - ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) * DAY * 60_000;
    let left = person.ram!.filter((span) => span.from <= date && span.to >= date).reduce((sum, span) => sum + span.minutes, 0);
    for (const pass of passes) {
      if (pass.teacherId !== person.userId || pass.kind !== 'PASS') continue;
      for (let offset = 0; offset < 7; offset += 1) {
        const on = iso(monday + offset * DAY * 60_000);
        if (offset + 1 === pass.dayOfWeek && pass.from <= on && on <= pass.to) left -= pass.end - pass.start;
      }
    }
    return left;
  });
}
const enough = (left: readonly number[], length: number) => left.every((value) => value >= length);

/**
 * The weeks in which the proposal itself gave somebody more than the uppdrag says: a week it gave them a pass in, where all their passes come to more minutes than
 * the uppdrag has on any of the dates proposed that week. A week somebody is over in already gets nothing new.
 */
function weeksOver(all: ProposalInput, after: readonly Engagement[], passes: ReturnType<typeof proposeShifts>['passes']): string[] {
  return all.teachers.flatMap((person) =>
    MONDAYS.flatMap((monday) => {
      const sunday = new Date(Date.parse(`${monday}T00:00:00Z`) + 6 * DAY * 60_000).toISOString().slice(0, 10);
      const dates = passes.filter((pass) => pass.userId === person.userId).flatMap((pass) => pass.gap.days.filter((date) => date >= monday && date <= sunday));
      if (dates.length === 0) return [];
      const most = Math.max(...dates.map((date) => person.ram!.filter((span) => span.from <= date && span.to >= date).reduce((sum, span) => sum + span.minutes, 0)));
      const held = after
        .filter((entry) => entry.teacherId === person.userId && entry.kind === 'PASS')
        .filter((entry) => {
          const on = new Date(Date.parse(`${monday}T00:00:00Z`) + (entry.dayOfWeek - 1) * DAY * 60_000).toISOString().slice(0, 10);
          return entry.from <= on && on <= entry.to;
        })
        .reduce((sum, entry) => sum + entry.end - entry.start, 0);
      return held > most ? [`${person.userId} ${monday}: ${held} > ${most}`] : [];
    }),
  );
}

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function school(seed: number): ProposalInput {
  const next = random(seed);
  const pick = <T,>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  const many = <T,>(most: number, make: () => T) => Array.from({ length: Math.floor(next() * most) }, make);
  const ids = ['a', 'b', 'c', 'd'];
  const starts = ['2026-08-17', '2027-01-04', '2027-01-09', '2027-01-12', '2027-01-18'];
  const ends = ['2027-01-03', '2027-01-08', '2027-01-16', '2027-01-25', '2027-06-11'];
  const span = (longest: number) => {
    const start = at('07:00') + 5 * Math.floor(next() * 108);
    return { start, end: start + 5 * (1 + Math.floor(next() * (longest / 5))) };
  };
  const sites = [null, null, 'A', 'B', 'C'];
  const withRam = next() < 0.4;
  const spans = () => many(3, () => ({ minutes: pick([20, 40, 60, 90]), from: pick(starts), to: pick(ends) }));
  const school: ProposalInput = {
    teachers: ids.map((id) => teacher(id, { percent: pick([null, 40, 100]), ram: withRam && next() < 0.7 ? [...ram(pick([20, 40, 60])), ...spans()] : null, minutes: pick([0, 20, 60]) })),
    gaps: Array.from({ length: 1 + Math.floor(next() * 4) }, (_, index) => {
      const days = MONDAYS.slice(Math.floor(next() * 2), 2 + Math.floor(next() * 3));
      return gap('09:00', '09:20', {
        ...span(40),
        areaId: `area-${index}`,
        areaName: `Område ${index}`,
        siteId: pick(sites),
        from: days[0]!,
        to: days[days.length - 1]!,
        days,
        missing: pick([1, 1, 2]),
      });
    }),
    engagements: many(16, () =>
      has(pick(['LESSON', 'LESSON', 'PASS', 'ELSEWHERE', 'DUTY', 'RASTVAKT', 'RASTVAKT', 'CLOSED'] as const), '09:00', '10:00', {
        ...span(next() < 0.15 ? 300 : 90),
        teacherId: pick(ids),
        dayOfWeek: 1,
        from: pick(starts),
        to: pick(ends),
        weeks: pick(['ALL_WEEKS', 'ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const),
        siteId: pick(sites),
      }),
    ),
    covers: many(3, () => ({ teacherId: pick(ids), date: pick(MONDAYS), ...span(40) })),
    away: many(10, () => ({ teacherId: pick(ids), date: pick(MONDAYS), start: 0, end: pick([DAY, at('10:00')]) })),
    lunch: next() < 0.3 ? null : { start: at('10:30') + 5 * Math.floor(next() * 12), end: at('13:00'), minutes: pick([20, 30, 45]) },
    travel: new Map(next() < 0.5 ? [[sitePair('A', 'B'), pick([5, 20, 60])]] : []),
  };
  // Passes on other weekdays: they are in nobody's way on a Monday, and take the uppdrag's time.
  const others = many(5, () => has('PASS', '09:00', '10:00', { ...span(30), teacherId: pick(ids), dayOfWeek: pick([2, 3, 5]), from: pick(starts), to: pick(ends) }));
  // Only a lesson and a pass have a place, as the service builds them: an uppdrag's time and a closed time have none.
  const placed = school.engagements.map((entry) => (entry.kind === 'LESSON' || entry.kind === 'PASS' ? entry : { ...entry, siteId: null }));
  return { ...school, engagements: [...placed, ...others] };
}

describe('proposeShifts against the oracle', () => {
  it('proposes nobody the oracle refuses, and leaves no gap somebody could have taken, over 1 500 seeded schools', () => {
    let proposed = 0;
    let unfilled = 0;
    let outOfTime = 0;
    let cut = 0;
    for (let seed = 1; seed <= 1500; seed += 1) {
      const made = school(seed);
      // Cut as the service cuts, on the Friday before the first Monday.
      const cuts = uppdragCuts(made.teachers, '2027-01-01', '2027-06-11');
      const all = { ...made, gaps: made.gaps.flatMap((wanted) => cutGap(wanted, cuts).map((part) => ({ ...wanted, ...part }))) };
      cut += all.gaps.length - made.gaps.length;
      const result = proposeShifts(all);
      const asPass = (pass: (typeof result.passes)[number]): Engagement =>
        has('PASS', '00:00', '00:00', {
          teacherId: pass.userId,
          dayOfWeek: pass.gap.dayOfWeek,
          start: pass.gap.start,
          end: pass.gap.end,
          from: pass.gap.from,
          to: pass.gap.to,
          siteId: pass.gap.siteId,
        });
      for (const pass of result.passes) {
        const others = [...all.engagements, ...result.passes.filter((other) => other !== pass).map(asPass)];
        expect({ seed, pass: [pass.userId, pass.gap.areaId], may: may(pass.gap, pass.userId, others, all) }).toEqual({
          seed,
          pass: [pass.userId, pass.gap.areaId],
          may: true,
        });
      }
      // The uppdrag's time, pass by pass in the order they were given: each fitted what was left then on every date, and the figure said is the least of those.
      result.passes.forEach((pass, index) => {
        const person = all.teachers.find((entry) => entry.userId === pass.userId)!;
        if (result.basis === 'ALL_TEACHERS') {
          expect({ seed, ramLeft: pass.ramLeft }).toEqual({ seed, ramLeft: null });
          return;
        }
        const left = leftByDate(pass.gap, person, [...all.engagements, ...result.passes.slice(0, index).map(asPass)]);
        const length = pass.gap.end - pass.gap.start;
        expect({ seed, fits: enough(left, length), said: pass.ramLeft }).toEqual({ seed, fits: true, said: Math.min(...left) });
      });
      const after = [...all.engagements, ...result.passes.map(asPass)];
      if (result.basis === 'UPPDRAG') expect({ seed, over: weeksOver(all, after, result.passes) }).toEqual({ seed, over: [] });
      for (const left of result.unfilled) {
        const could = all.teachers.filter(
          (entry) =>
            (result.basis === 'ALL_TEACHERS' || (entry.ram !== null && enough(leftByDate(left.gap, entry, after), left.gap.end - left.gap.start))) &&
            may(left.gap, entry.userId, after, all),
        );
        expect({ seed, area: left.gap.areaId, could: could.map((entry) => entry.userId) }).toEqual({ seed, area: left.gap.areaId, could: [] });
      }
      // Every place missing is either proposed or said.
      for (const wanted of all.gaps) {
        const filled = result.passes.filter((pass) => pass.gap === wanted).length;
        const said = result.unfilled.find((entry) => entry.gap === wanted)?.missing ?? 0;
        expect({ seed, places: filled + said }).toEqual({ seed, places: wanted.missing });
      }
      proposed += result.passes.length;
      unfilled += result.unfilled.length;
      outOfTime += result.unfilled.filter((entry) => entry.reasons.RAM).length;
    }
    // The schools must reach both answers, or the agreement says nothing; and the uppdrag's time must be what stops some.
    expect(proposed).toBeGreaterThan(1500);
    expect(unfilled).toBeGreaterThan(200);
    expect(outOfTime).toBeGreaterThan(100);
    expect(cut).toBeGreaterThan(200);
  });
});
