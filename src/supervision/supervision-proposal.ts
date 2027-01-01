/**
 * FÖRESLÅ RASTVAKTER (G4): who could take each pass the schedule is short of.
 *
 * A PROPOSAL WRITES NOTHING. The page shows it, the administrator unticks what
 * they do not want, and the batch writes the rest through the same checks as a
 * pass by hand.
 *
 * NEVER a teacher who teaches then, has another pass (their own or a vikarie's),
 * is at another school of the huvudman, has closed the time, is away for more
 * than half of the days the pass still has, would lose the last whole lunch in the school's window, would work more
 * than five hours without half an hour's rast, or cannot walk there from the
 * lesson before or to the lesson after.
 *
 * A DAY IS JUDGED ONE WEEK AT A TIME. Lessons of two periods, or of odd and
 * even weeks, are never in the same day, so lunch, the rast and the walk are
 * asked of each stretch of dates and each parity on its own. Overlap is asked of
 * any week: a pass runs every week.
 *
 * THE UPPDRAG RASTVAKT'S OWN FIXED TIME is set aside for this: it is work, but a
 * pass that fits within it is not stopped by it, and it takes no lunch from it.
 *
 * THE UPPDRAG'S TIME IS A CEILING, IN EVERY WEEK. Where somebody has the uppdrag
 * Rastvakt, only they are asked, and the proposal gives nobody more minutes in
 * any week than it says: `ramLeftFor` is the least left on any of the gap's
 * dates, never the year's average, and the one with the most left goes first. A
 * gap is cut where the uppdrag change (`cutGap`), so that the autumn's teachers
 * can take the autumn's pass and the spring's the spring's. A pass there is no
 * time for stays without a proposal. A school with no such uppdrag: every
 * teacher, the fewest rastvakt minutes for their tjänstgöringsgrad first, and
 * no ceiling. Equal teachers are split by name, never by id. A gap nobody can
 * take is said, with how many were stopped by what.
 *
 * TWO PARTS ARE SAID AS ONE where they follow on each other and say the same
 * thing (`inRuns`): the same teacher, or nobody for the same reasons. Never
 * across a week that no part has.
 *
 * PURE. The service reads the rows and hands them in.
 */

export const RAST_MINUTES = 30;
/** Arbetstidslagen 15 §: rasts are placed so that nobody works more than five hours in a row. */
export const STRETCH_LIMIT_MINUTES = 5 * 60;

export type Weeks = 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS';

/** Minutes of one weekday a teacher is somewhere, between two dates (both included). */
export interface Engagement {
  teacherId: string;
  /**
   * All but CLOSED, a closed time with no uppdrag behind it, are work. RASTVAKT is the uppdrag Rastvakt's fixed time; ELSEWHERE a shared teacher's time at
   * another school of the huvudman, the walk there and back included.
   */
  kind: 'LESSON' | 'PASS' | 'ELSEWHERE' | 'DUTY' | 'RASTVAKT' | 'CLOSED';
  dayOfWeek: number;
  start: number;
  end: number;
  from: string;
  to: string;
  weeks: Weeks;
  siteId: string | null;
}

/** A pass somebody takes as vikarie on one date (the vikarietavla). */
export interface CoverBooking {
  teacherId: string;
  date: string;
  start: number;
  end: number;
}

/** A teacher away on one date, [start, end) of that day. */
export interface AwaySpan {
  teacherId: string;
  date: string;
  start: number;
  end: number;
}

/** Minutes a week one uppdrag Rastvakt gives, between two dates (both included). */
export interface RamSpan {
  minutes: number;
  from: string;
  to: string;
}

export interface ProposalTeacher {
  userId: string;
  /** "Efternamn Förnamn": what splits two equal teachers. */
  name: string;
  /** Tjänstgöringsgrad in percent; null when the school has not said, read as 100. */
  percent: number | null;
  /** The uppdrag Rastvakt that run now or are to come; null with none. */
  ram: readonly RamSpan[] | null;
  /** Rastvakt minutes a week they already hold. */
  minutes: number;
}

/** One stretch of a break short of rastvakter, as the coverage says it, with the dates a new pass would run. */
export interface ProposalGap {
  areaId: string;
  areaName: string;
  siteId: string | null;
  dayOfWeek: number;
  start: number;
  end: number;
  /** The first and the last date the new pass would run on. */
  from: string;
  to: string;
  /** The dates of the weekday in [from, to] still ahead and not closed: what an absence is measured against. */
  days: readonly string[];
  /** Guards missing. */
  missing: number;
}

export interface LunchWindow {
  start: number;
  end: number;
  minutes: number;
}

export type Refusal = 'LESSON' | 'PASS' | 'OTHER_SCHOOL' | 'CLOSED' | 'AWAY' | 'LUNCH' | 'RAST' | 'TRAVEL' | 'RAM';

export interface ProposedPass<G extends ProposalGap = ProposalGap> {
  gap: G;
  userId: string;
  /** Rastvakt minutes a week the teacher held before this pass, proposals counted. */
  minutesBefore: number;
  /** What was left of the uppdrag's time a week before this pass (`ramLeftFor`); null where no uppdrag sets a limit. */
  ramLeft: number | null;
}

export interface Unfilled<G extends ProposalGap = ProposalGap> {
  gap: G;
  missing: number;
  /** How many of the teachers asked were stopped by what, each counted once. */
  reasons: Partial<Record<Refusal, number>>;
}

export interface Proposal<G extends ProposalGap = ProposalGap> {
  /** UPPDRAG: only teachers with the uppdrag Rastvakt were asked. */
  basis: 'UPPDRAG' | 'ALL_TEACHERS';
  passes: ProposedPass<G>[];
  unfilled: Unfilled<G>[];
}

export interface ProposalInput<G extends ProposalGap = ProposalGap> {
  gaps: readonly G[];
  teachers: readonly ProposalTeacher[];
  engagements: readonly Engagement[];
  covers: readonly CoverBooking[];
  away: readonly AwaySpan[];
  lunch: LunchWindow | null;
  /** A teacher's own lunch rule (arbetstidsregler), which stands instead of the school's for them. */
  ownLunch?: ReadonlyMap<string, LunchWindow>;
  /** Minutes between two sites, by `pairKey`. */
  travel: ReadonlyMap<string, number>;
}

export function sitePair(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
const isoWeekday = (day: string) => new Date(`${day}T00:00:00.000Z`).getUTCDay() || 7;
/** The first date of the ISO weekday on or after `day`. */
const onOrAfter = (day: string, weekday: number) => addDays(day, (weekday - isoWeekday(day) + 7) % 7);

const meets = (aStart: number, aEnd: number, bStart: number, bEnd: number) => aStart < bEnd && aEnd > bStart;

interface Stop {
  start: number;
  end: number;
  work: boolean;
  blocks: boolean;
  siteId: string | null;
}

/** Whether a whole lunch still fits in the window beside everything the day holds. */
function lunchLeft(day: readonly Stop[], lunch: LunchWindow): boolean {
  let at = lunch.start;
  for (const stop of [...day].filter((entry) => entry.blocks).sort((a, b) => a.start - b.start)) {
    // The opening before it ends where the window does: what comes after the window leaves no more to eat in.
    if (Math.min(stop.start, lunch.end) - at >= lunch.minutes) return true;
    at = Math.max(at, stop.end);
    if (at >= lunch.end) return false;
  }
  return lunch.end - at >= lunch.minutes;
}

/** The length of the stretch of work, no opening of half an hour in it, that holds [start, end). */
function stretchAround(day: readonly Stop[], start: number, end: number): number {
  const work = day.filter((entry) => entry.work).sort((a, b) => a.start - b.start || a.end - b.end);
  let from = work[0]!.start;
  let to = work[0]!.end;
  for (const next of work.slice(1)) {
    if (next.start - to >= RAST_MINUTES) {
      if (from <= start && to >= end) break;
      from = next.start;
      to = next.end;
    } else {
      to = Math.max(to, next.end);
    }
  }
  return to - from;
}

/** Whether the teacher can walk from the nearest place before the pass and to the nearest after it. */
function canWalk(day: readonly Stop[], gap: ProposalGap, travel: ReadonlyMap<string, number>): boolean {
  if (gap.siteId === null) return true;
  const placed = day.filter((entry) => entry.siteId !== null);
  const before = placed.filter((entry) => entry.end <= gap.start);
  const after = placed.filter((entry) => entry.start >= gap.end);
  const nearestBefore = Math.max(...before.map((entry) => entry.end));
  const nearestAfter = Math.min(...after.map((entry) => entry.start));
  const reaches = (other: string, free: number) => {
    if (other === gap.siteId) return true;
    const minutes = travel.get(sitePair(other, gap.siteId!));
    // No figure for the pair: the walk is unknown, so the same site is required.
    return minutes !== undefined && minutes <= free;
  };
  return (
    before.filter((entry) => entry.end === nearestBefore).every((entry) => reaches(entry.siteId!, gap.start - entry.end)) &&
    after.filter((entry) => entry.start === nearestAfter).every((entry) => reaches(entry.siteId!, entry.start - gap.end))
  );
}

/** Whether the entry is there on some date the pass would run: both are on the gap's weekday. */
function meetsAPassDate(gap: ProposalGap, entry: Engagement): boolean {
  // `gap.from` is itself a pass date, and most entries are there on it: no date is worked out for them.
  if (entry.from <= gap.from && entry.to >= gap.from) return true;
  const first = onOrAfter(entry.from > gap.from ? entry.from : gap.from, gap.dayOfWeek);
  return first <= gap.to && first <= entry.to;
}

/** The pass's dates where the teacher's day changes, the first included. */
function changes(gap: ProposalGap, engagements: readonly Engagement[]): string[] {
  const days = new Set([onOrAfter(gap.from, gap.dayOfWeek)]);
  for (const entry of engagements) {
    if (entry.from <= gap.from && entry.to >= gap.to) continue;
    for (const edge of [entry.from, addDays(entry.to, 1)]) {
      const day = onOrAfter(edge, gap.dayOfWeek);
      if (day > gap.from && day <= gap.to) days.add(day);
    }
  }
  return [...days];
}

const indexes = new WeakMap<readonly { teacherId: string }[], Map<string, unknown[]>>();

/** One teacher's rows of a list, sorted out once for the list: an absence of a term is a row a day. */
function rowsOf<T extends { teacherId: string }>(rows: readonly T[], teacherId: string): readonly T[] {
  let index = indexes.get(rows) as Map<string, T[]> | undefined;
  if (!index) {
    index = new Map();
    for (const row of rows) {
      const own = index.get(row.teacherId);
      if (own) own.push(row);
      else index.set(row.teacherId, [row]);
    }
    indexes.set(rows, index);
  }
  return index.get(teacherId) ?? [];
}

/** Why the teacher cannot take the gap, or null when they can. `held` is what they have that weekday. */
export function refusalOf(
  gap: ProposalGap,
  teacherId: string,
  held: readonly Engagement[],
  input: Pick<ProposalInput, 'covers' | 'away' | 'lunch' | 'ownLunch' | 'travel'>,
): Refusal | null {
  const running = held.filter((entry) => meetsAPassDate(gap, entry));
  // The uppdrag Rastvakt's time that the pass fits within: where the pass sits, not something in its way.
  const setAside = (entry: Engagement) => entry.kind === 'RASTVAKT' && entry.start <= gap.start && entry.end >= gap.end;
  const overlapping = running.filter((entry) => !setAside(entry) && meets(entry.start, entry.end, gap.start, gap.end));
  for (const [kind, refusal] of [
    ['LESSON', 'LESSON'],
    ['PASS', 'PASS'],
    ['ELSEWHERE', 'OTHER_SCHOOL'],
    ['DUTY', 'CLOSED'],
    ['RASTVAKT', 'CLOSED'],
    ['CLOSED', 'CLOSED'],
  ] as const) {
    if (overlapping.some((entry) => entry.kind === kind)) return refusal;
  }
  const booked = rowsOf(input.covers, teacherId).some(
    (cover) => gap.days.includes(cover.date) && meets(cover.start, cover.end, gap.start, gap.end),
  );
  if (booked) return 'PASS';
  const absences = rowsOf(input.away, teacherId);
  if (absences.length > 0) {
    const gone = new Set(absences.filter((away) => meets(away.start, away.end, gap.start, gap.end)).map((away) => away.date));
    if (gap.days.filter((date) => gone.has(date)).length * 2 > gap.days.length) return 'AWAY';
  }

  const lunch = input.ownLunch?.get(teacherId) ?? input.lunch;
  const inLunch = lunch !== null && lunch.minutes > 0 && meets(gap.start, gap.end, lunch.start, lunch.end);
  const pass: Stop = { start: gap.start, end: gap.end, work: true, blocks: true, siteId: gap.siteId };
  // With nothing of odd or even weeks alone, the two parities are one day.
  const parities = running.some((entry) => entry.weeks !== 'ALL_WEEKS') ? (['ODD_WEEKS', 'EVEN_WEEKS'] as const) : (['ODD_WEEKS'] as const);
  for (const date of changes(gap, running)) {
    for (const parity of parities) {
      const day: Stop[] = running
        .filter((entry) => entry.from <= date && entry.to >= date && (entry.weeks === 'ALL_WEEKS' || entry.weeks === parity))
        .map((entry) => ({ start: entry.start, end: entry.end, work: entry.kind !== 'CLOSED', blocks: !setAside(entry), siteId: entry.siteId }));
      if (inLunch && !lunchLeft([...day, pass], lunch!)) return 'LUNCH';
      if (stretchAround([...day, pass], gap.start, gap.end) > STRETCH_LIMIT_MINUTES) return 'RAST';
      if (!canWalk(day, gap, input.travel)) return 'TRAVEL';
    }
  }
  return null;
}

/**
 * The dates after `today` where the uppdrag Rastvakt change: one starts, or it is the day after one ends. None where nobody has the uppdrag, or where every one of
 * them runs from before today to the läsår's end.
 */
export function uppdragCuts(teachers: readonly Pick<ProposalTeacher, 'ram'>[], today: string, yearEnd: string): string[] {
  const cuts = new Set<string>();
  for (const teacher of teachers) {
    for (const span of teacher.ram ?? []) {
      for (const day of [span.from, addDays(span.to, 1)]) if (day > today && day <= yearEnd) cuts.add(day);
    }
  }
  return [...cuts].sort();
}

/**
 * A gap in the parts the cuts make of it, each with the dates of the weekday it runs on: the same uppdrag run all through a part. A part with no date to run on
 * (a lov, or two cuts in one week) is no part.
 */
export function cutGap(gap: Pick<ProposalGap, 'dayOfWeek' | 'from' | 'to' | 'days'>, cuts: readonly string[]): { from: string; to: string; days: string[] }[] {
  const starts = [...new Set([gap.from, ...cuts.map((cut) => onOrAfter(cut, gap.dayOfWeek)).filter((day) => day > gap.from && day <= gap.to)])];
  return starts
    .map((from, index) => {
      const to = index + 1 < starts.length ? addDays(starts[index + 1]!, -7) : gap.to;
      return { from, to, days: gap.days.filter((day) => day >= from && day <= to) };
    })
    .filter((part) => part.days.length > 0);
}

/** A part of a gap: which gap it is of, before the cutting, and the first and the last of its dates. */
export interface PartOfGap {
  whole: number;
  from: string;
  to: string;
}

/** Whether `next` is the part that follows on `part`: the same gap, and no week between them. */
export const followsOn = (part: PartOfGap, next: PartOfGap): boolean => next.whole === part.whole && next.from === addDays(part.to, 7);

/** The items in runs: those of parts that follow on each other and answer the same to `same` are one run, by date. A run stands where its first item stood. */
export function inRuns<T>(items: readonly T[], partOf: (item: T) => PartOfGap, same: (item: T) => string): T[][] {
  const alike = new Map<string, { item: T; at: number }[]>();
  items.forEach((item, at) => {
    const key = `${partOf(item).whole}|${same(item)}`;
    const list = alike.get(key);
    if (list) list.push({ item, at });
    else alike.set(key, [{ item, at }]);
  });
  const runs: { items: T[]; at: number }[] = [];
  for (const list of alike.values()) {
    list.sort((a, b) => partOf(a.item).from.localeCompare(partOf(b.item).from));
    let run: (typeof runs)[number] | null = null;
    for (const { item, at } of list) {
      if (run && followsOn(partOf(run.items[run.items.length - 1]!), partOf(item))) {
        run.items.push(item);
        run.at = Math.min(run.at, at);
      } else {
        run = { items: [item], at };
        runs.push(run);
      }
    }
  }
  return runs.sort((a, b) => a.at - b.at).map((run) => run.items);
}

const mondays = new WeakMap<ProposalGap, string[]>();

/** The Monday of each of the gap's dates, worked out once for the gap. */
function mondaysOf(gap: ProposalGap): string[] {
  let list = mondays.get(gap);
  if (!list) {
    list = gap.days.map((date) => addDays(date, 1 - isoWeekday(date)));
    mondays.set(gap, list);
  }
  return list;
}

/**
 * What is left of the uppdrag Rastvakt's minutes a week for a pass in the gap.
 * On each of the gap's dates: the uppdrag that run that day, less every pass
 * the teacher has in that week, on any weekday. The figure is the LEAST left
 * on any of the dates: the pass is there every week. `held` is all the teacher
 * has; only passes count.
 */
export function ramLeftFor(gap: ProposalGap, ram: readonly RamSpan[], held: readonly Engagement[]): number {
  // A pass is there in a week when its weekday's date of that week is within its dates: the week's Monday, against the dates moved back to Monday.
  const passes = held
    .filter((entry) => entry.kind === 'PASS')
    .map((entry) => ({ from: addDays(entry.from, 1 - entry.dayOfWeek), to: addDays(entry.to, 1 - entry.dayOfWeek), minutes: entry.end - entry.start }));
  const weeks = mondaysOf(gap);
  const left = gap.days.map((date, index) => {
    let minutes = 0;
    for (const span of ram) if (span.from <= date && span.to >= date) minutes += span.minutes;
    for (const pass of passes) if (pass.from <= weeks[index]! && pass.to >= weeks[index]!) minutes -= pass.minutes;
    return minutes;
  });
  return left.length === 0 ? 0 : Math.min(...left);
}

/** 'RAM' when what is left of the uppdrag's time is shorter than the pass. */
export const ramRefusal = (gap: ProposalGap, left: number): 'RAM' | null => (left < gap.end - gap.start ? 'RAM' : null);

/** UPPDRAG as soon as one teacher has an uppdrag Rastvakt: then only they are asked, and its time is the limit. */
export const basisOf = (teachers: readonly ProposalTeacher[]): 'UPPDRAG' | 'ALL_TEACHERS' =>
  teachers.some((teacher) => teacher.ram !== null) ? 'UPPDRAG' : 'ALL_TEACHERS';

const byName = (a: ProposalTeacher, b: ProposalTeacher) => a.name.localeCompare(b.name, 'sv') || (a.userId < b.userId ? -1 : 1);

/**
 * The proposal one gap at a time: it yields after each, so that the service can let other requests in between
 * (a large school asks some tens of thousands of teacher-and-gap questions).
 */
export function* proposalSteps<G extends ProposalGap>(input: ProposalInput<G>): Generator<void, Proposal<G>> {
  const basis = basisOf(input.teachers);
  const asked = input.teachers.filter((teacher) => basis === 'ALL_TEACHERS' || teacher.ram !== null);
  const held = new Map<string, Engagement[]>();
  /** Each teacher's passes, whatever the weekday: the uppdrag's time is a week's. */
  const theirs = new Map<string, Engagement[]>();
  const add = (map: Map<string, Engagement[]>, key: string, entry: Engagement) => {
    const list = map.get(key);
    if (list) list.push(entry);
    else map.set(key, [entry]);
  };
  const keep = (entry: Engagement) => {
    add(held, `${entry.teacherId}|${entry.dayOfWeek}`, entry);
    if (entry.kind === 'PASS') add(theirs, entry.teacherId, entry);
  };
  for (const entry of input.engagements) keep(entry);
  const minutes = new Map(asked.map((teacher) => [teacher.userId, teacher.minutes]));

  // What is left of a teacher's uppdrag for each gap, until they get another pass; nothing is worked out where no uppdrag sets a limit.
  const remaining = new Map<string, Map<G, number>>(asked.map((teacher) => [teacher.userId, new Map()]));
  const leftOf = (gap: G, teacher: ProposalTeacher): number => {
    const answers = remaining.get(teacher.userId)!;
    let answer = answers.get(gap);
    if (answer === undefined) {
      answer = ramLeftFor(gap, teacher.ram!, theirs.get(teacher.userId) ?? []);
      answers.set(gap, answer);
    }
    return answer;
  };

  // One answer per gap and teacher, until that teacher's weekday changes.
  const known = new Map<G, Map<string, Refusal | null>>(input.gaps.map((gap) => [gap, new Map()]));
  const ask = (gap: G, teacher: ProposalTeacher): Refusal | null => {
    const answers = known.get(gap)!;
    let answer = answers.get(teacher.userId);
    if (answer === undefined) {
      answer = refusalOf(gap, teacher.userId, held.get(`${teacher.userId}|${gap.dayOfWeek}`) ?? [], input);
      answers.set(teacher.userId, answer);
    }
    // The uppdrag's time last: somebody busy then is said to be busy.
    return answer ?? (basis === 'UPPDRAG' ? ramRefusal(gap, leftOf(gap, teacher)) : null);
  };

  // The hardest first: the gap the fewest can take, then as the schedule reads.
  const able = new Map<G, number>();
  for (const gap of input.gaps) {
    able.set(gap, asked.filter((teacher) => ask(gap, teacher) === null).length);
    yield;
  }
  const gaps = [...input.gaps].sort(
    (a, b) =>
      able.get(a)! - able.get(b)! ||
      a.areaName.localeCompare(b.areaName, 'sv') ||
      a.dayOfWeek - b.dayOfWeek ||
      a.start - b.start ||
      a.from.localeCompare(b.from),
  );

  const passes: ProposedPass<G>[] = [];
  const unfilled: Unfilled<G>[] = [];
  // The smallest goes first: the most left of the uppdrag, or the fewest minutes for the tjänstgöringsgrad.
  const load = (gap: G, teacher: ProposalTeacher) => (basis === 'UPPDRAG' ? -leftOf(gap, teacher) : minutes.get(teacher.userId)! / (teacher.percent || 100));

  for (const gap of gaps) {
    for (let place = 0; place < gap.missing; place += 1) {
      const reasons: Partial<Record<Refusal, number>> = {};
      const free: ProposalTeacher[] = [];
      for (const teacher of asked) {
        const refusal = ask(gap, teacher);
        if (refusal === null) free.push(teacher);
        else reasons[refusal] = (reasons[refusal] ?? 0) + 1;
      }
      const chosen = free.sort((a, b) => load(gap, a) - load(gap, b) || byName(a, b))[0];
      if (!chosen) {
        unfilled.push({ gap, missing: gap.missing - place, reasons });
        break;
      }
      const before = minutes.get(chosen.userId)!;
      passes.push({ gap, userId: chosen.userId, minutesBefore: before, ramLeft: basis === 'UPPDRAG' ? leftOf(gap, chosen) : null });
      minutes.set(chosen.userId, before + (gap.end - gap.start));
      keep({
        teacherId: chosen.userId,
        kind: 'PASS',
        dayOfWeek: gap.dayOfWeek,
        start: gap.start,
        end: gap.end,
        from: gap.from,
        to: gap.to,
        weeks: 'ALL_WEEKS',
        siteId: gap.siteId,
      });
      for (const other of input.gaps) if (other.dayOfWeek === gap.dayOfWeek) known.get(other)!.delete(chosen.userId);
      remaining.get(chosen.userId)!.clear();
    }
    yield;
  }
  return { basis, passes, unfilled };
}

export function proposeShifts<G extends ProposalGap>(input: ProposalInput<G>): Proposal<G> {
  const steps = proposalSteps(input);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}
