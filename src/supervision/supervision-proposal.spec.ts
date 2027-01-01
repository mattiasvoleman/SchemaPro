import {
  proposeShifts,
  refusalOf,
  sitePair,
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
  ramMinutes: null,
  minutes: 0,
  ...over,
});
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

  it('asks only those with the uppdrag Rastvakt when somebody has it, and takes the most left of the ram', () => {
    const teachers = [teacher('none'), teacher('little', { ramMinutes: 60, minutes: 50 }), teacher('much', { ramMinutes: 60, minutes: 10 })];
    const result = proposeShifts(input({ gaps: [gap('10:00', '10:20')], teachers }));
    expect(result.basis).toBe('UPPDRAG');
    expect(result.passes).toEqual([expect.objectContaining({ userId: 'much', minutesBefore: 10, ramLeft: 50 })]);
  });

  it('does not turn to the others when nobody with the uppdrag can', () => {
    const teachers = [teacher('none'), teacher('ram', { ramMinutes: 60 })];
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
  return {
    teachers: ids.map((id) => teacher(id, { percent: pick([null, 40, 100]), ramMinutes: withRam && next() < 0.7 ? 60 : null, minutes: pick([0, 20, 60]) })),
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
}

describe('proposeShifts against the oracle', () => {
  it('proposes nobody the oracle refuses, and leaves no gap somebody could have taken, over 1 500 seeded schools', () => {
    let proposed = 0;
    let unfilled = 0;
    for (let seed = 1; seed <= 1500; seed += 1) {
      const all = school(seed);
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
      const after = [...all.engagements, ...result.passes.map(asPass)];
      for (const left of result.unfilled) {
        const could = all.teachers.filter((entry) => (result.basis === 'ALL_TEACHERS' || entry.ramMinutes !== null) && may(left.gap, entry.userId, after, all));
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
    }
    // The schools must reach both answers, or the agreement says nothing.
    expect(proposed).toBeGreaterThan(1500);
    expect(unfilled).toBeGreaterThan(200);
  });
});
