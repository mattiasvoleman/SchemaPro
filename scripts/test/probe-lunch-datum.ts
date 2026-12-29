/**
 * Klassens lunchrast och lektioner med datum (E7a, lunchdomaren och datum): domaren, världen i minnet och motorn, vecka för vecka, på slumpade skolor i Postgres.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   ENGINE_PYTHON=<optimization-engine/.venv/bin/python> JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test PROBE_SCHOOLS=250 PROBE_FIRST=1 PROBE_SHARD=a \
 *   node_modules/.bin/ts-node --transpile-only scripts/test/probe-lunch-datum.ts
 *
 * En skola har två eller tre klasser, ett lunchfönster och en rastlängd av eget slag, lektioner som hålls som lås på två veckodagar (var och en med sina veckor: hela läsåret, ett fönster av datum,
 * udda eller jämna veckor, eller båda), ibland en lektion i två halvor som läsårets veckor delar mitt itu, ibland en måltid skolan lagt för sig i en del av läsåret, och ibland ett lov.
 * Förläggningar på posterna (g568 M-5), var och en i ett av dessa lägen: inte inskriven, inskriven som lektion, flyttad efter inskrivningen (lektionen står kvar), parkerad lektion, borttagen
 * (lektionen står kvar) och utan sal (en fäst lektion, inget lås), och två där lektionen skrivits ur raden och sedan tagits över av skolan: överlämnad (isGenerated false) och med en andra klass.
 * Båda är lås för sig, bredvid sin rad (placement-locks.ts), och står på en egen plats där ingenting annat av klassen ligger. PROBE_PLACEMENTS=off ger skolor utan förläggningar.
 *
 * Tre läsare frågas om samma skola. Domaren läser databasen en veckodag i taget (calendar/lunch-break-reads.ts), världen i minnet läser hela skolan på en gång (swaps/swap-snapshot.ts, Möjliga tider,
 * Byt plats, Gör plats, Ta in), och motorn får samma förfrågan som Generera skickar (prepareSchedule) och verifierar lunchen i processen (optimization-engine/benchmarks/lunch_datum_verdicts.py,
 * `_verify_lunch` per period som `_validate_request` frågar den). Motorn svarar med en vägran i taget: här tas klassens dag ur och motorn frågas igen, tills den inte har mer att säga.
 *
 * Det som jämförs är VECKOR, inte perioder: gatewayen klipper läsåret i perioder av alla dagars lås, domaren av en veckodags, och en vecka är den enda enhet som är densamma. En (klass, veckodag, vecka)
 * är utan rast på ett sätt (NO_BREAK, MEAL_ON_LOCK), och de tre läsarna ska säga samma sak om den: i skolan som den står, och efter varje ändring av den.
 *
 * Ändringarna: en ny lektion, en lektion som flyttas, en ren delning i två eller tre (samma tid, samma lärare: lunchen får inte ändras av den, utom där motorn själv ändrar den), en sammanslagning av
 * två halvor. Domaren frågar landningarna, motorn skolan efter ändringen; det ändringen för in är det som motorn säger efter och inte sa före, vecka för vecka ("låt stå").
 *
 * STÄNGDA TIMMAR OCH RAMTID (E7a PR 3, PROBE_HOURS=off tar bort dem): en skola har också klassens egna reservationer (en rad som täcker en del av fönstret eller hela, med och utan veckodag, daterad, för en
 * årskurs, för en lärare eller en sal: bara en odaterad rad av en klass läses av motorn för lunchen), och ramar som skär fönstret (en årskurs, en veckodag eller alla). Motorn fick samma frågor som förut, och det
 * som jämförs är det gatewayen svarar för: en klass utan rast för att låsen tog den (NO_BREAK, MEAL_ON_LOCK), med motorns eget `causes` när klassens timmar är med. En klass som de egna timmarna ensamma lämnar utan
 * start (`alone`: motorns svar på samma fråga utan lås och måltider) nekas vad som än läggs, och skylls på ingen landning ("låt stå").
 * Läsåret är 2082 (2026:s kalender: varje måndag är en måndag), så att inget datum i provet har passerat.
 *
 * Skriver en rad per skola och en sammanfattning sist; utgångskoden är 1 om någon av de tre är oense med en annan.
 */
import { strict as assert } from 'node:assert';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import 'reflect-metadata';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { plant, type World } from './probe-domaren';
import { withoutTheBookingRule } from './booking-rule';

const SHARD = process.env['PROBE_SHARD'] ?? 'a';
const SLUG = `probe-lunch-datum-${SHARD}`;
const SCHOOLS = Number(process.env['PROBE_SCHOOLS'] ?? 20);
const FIRST = Number(process.env['PROBE_FIRST'] ?? 1);
const NEW_LESSONS = Number(process.env['PROBE_NEW'] ?? 2);
const PYTHON = process.env['ENGINE_PYTHON'] ?? 'python3';

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const DAY_MS = 86_400_000;
/**
 * The läsår of the probe: 2082, which has the calendar of 2026 (the 28-year cycle: every Monday is a Monday), so that no date of it is past however late the probe is run (g642). The week of its
 * first day (Saturday 2082-08-15) starts on this Monday.
 */
const YEAR = { from: '2082-08-15', to: '2083-06-11' };
const FIRST_MONDAY = Date.UTC(2082, 7, 10);
const LAST_WEEK = 43;
const YEAR_LAST = YEAR.to;
const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const endOf = (ms: number): string => (dateOf(ms) > YEAR_LAST ? YEAR_LAST : dateOf(ms));
const mondayOf = (week: number): number => FIRST_MONDAY + week * 7 * DAY_MS;
const weekOf = (date: string): number => Math.floor((Date.parse(`${date}T00:00:00Z`) - FIRST_MONDAY) / (7 * DAY_MS));

type Recurrence = 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS';
interface Weeks {
  startDate: string | null;
  endDate: string | null;
  recurrence: Recurrence;
}
interface LessonSpec {
  key: string;
  klass: string;
  day: number;
  start: number;
  minutes: number;
  weeks: Weeks;
  /** The other half of a lesson that was cut in two, when this is one of them (the merge's pair). */
  pair?: string;
}
interface MealSpec {
  klass: string;
  day: number;
  start: number;
  weeks: Weeks;
}
interface PostSpec {
  klass: string;
  weeks: Weeks;
  /** The length of the post's lessons, which a förläggning of it has too. */
  minutes: number;
}
/** How a förläggning stands beside the lesson the school wrote from it. */
type RowState = 'unwritten' | 'written' | 'moved' | 'parked' | 'orphan' | 'pin' | 'handed' | 'extra';
interface RowSpec {
  /** The post it places, by its place in `posts`. */
  post: number;
  /** The rows of one lesson of the post: a pair of the odd and the even weeks is two rows of one. */
  lesson: number;
  day: number;
  start: number;
  recurrence: Recurrence;
  state: RowState;
  /** Where the lesson written from the row stands when it is not where the row is (moved), and the row's own place for the others. */
  lessonDay: number;
  lessonStart: number;
}
/** A reservation of the school (AvailabilityConstraints): of a class, of a year range, of a teacher or of a room; of one weekday or of every day, of a date or of the weeks. */
interface ReservationSpec {
  kind: 'class' | 'grade' | 'teacher' | 'room';
  klass?: string;
  grades?: [number, number];
  day: number;
  everyDay: boolean;
  start: number;
  end: number;
  date?: string;
}
/** A lunchsittning (LunchServings): when a stage eats. */
interface ServingSpec {
  grades: [number, number];
  day?: number;
  start: number;
  end: number;
}
/** A ramtid (FrameTimes) beyond the school's own 08:00-16:00 for the years 7-9. */
interface FrameSpec {
  grades: [number, number];
  day?: number;
  start: number;
  end: number;
}
interface SchoolSpec {
  classes: string[];
  /** The school's own hours: what narrows where a class's break may start beside the locks. */
  hours: { reservations: ReservationSpec[]; frames: FrameSpec[]; servings: ServingSpec[] };
  /** The posts to place, each in a subject of its own: a dated post cuts the läsår as a lock does. */
  posts: PostSpec[];
  /** The förläggningar of the posts (TeachingRequirementPlacements). */
  rows: RowSpec[];
  window: [number, number];
  minutes: number;
  lessons: LessonSpec[];
  meals: MealSpec[];
  breaks: Array<[string, string]>;
  /** The weeks the breaks close (a lov of whole school weeks). */
  lov: number[];
}
/**
 * Whether every week a window holds in is a week with no school: an entry that lies only in a lov keeps those weeks in the cut ("lovskola", year-periods.ts), which the probe leaves out of its
 * worlds and says in the handbook instead: the engine and the gateway do not say which weeks such an entry keeps in a way the three readers can be held to week by week.
 */
const onlyInLov = (weeks: Pick<Weeks, 'startDate' | 'endDate'>, lov: readonly number[]): boolean => {
  if (weeks.startDate === null && weeks.endDate === null) return false;
  const first = weeks.startDate === null ? 0 : weekOf(weeks.startDate);
  const last = weeks.endDate === null ? LAST_WEEK : weekOf(weeks.endDate);
  for (let week = first; week <= last; week += 1) if (!lov.includes(week)) return false;
  return true;
};

const WINDOWS: ReadonlyArray<readonly [number, number]> = [[660, 750], [660, 735], [630, 735], [690, 780], [660, 780], [645, 735]];

function generate(number: number): { spec: SchoolSpec; next: () => number } {
  const next = random(number * 104729 + 11);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const window = pick(WINDOWS);
  const minutes = pick([20, 30, 30, 45]);
  const classes = pick([['7A', '7B'], ['7A', '7B', '8A']]);
  const breaks: Array<[string, string]> = [];
  for (let n = 0; n < (next() < 0.4 ? 1 + Math.floor(next() * 2) : 0); n += 1) {
    const a = 4 + Math.floor(next() * 30);
    breaks.push([dateOf(mondayOf(a)), endOf(mondayOf(a + Math.floor(next() * 2)) + 4 * DAY_MS)]);
  }
  const lov = breaks.flatMap(([from, to]) => Array.from({ length: weekOf(to) - weekOf(from) + 1 }, (_, n) => weekOf(from) + n));
  const anyWeeks = (): Weeks => {
    const roll = next();
    if (roll < 0.4) return { startDate: null, endDate: null, recurrence: 'ALL_WEEKS' };
    const dated = (): Pick<Weeks, 'startDate' | 'endDate'> => {
      const a = 1 + Math.floor(next() * 38);
      const b = Math.min(LAST_WEEK, a + Math.floor(next() * 9));
      const early = next() < 0.2 ? Math.floor(next() * 5) : 0;
      const late = next() < 0.2 ? Math.floor(next() * 5) : 0;
      const startDate = next() < 0.12 ? null : dateOf(mondayOf(a) + early * DAY_MS);
      const end = next() < 0.12 ? null : endOf(mondayOf(b) + (6 - late) * DAY_MS);
      // A window ends on or after the day it starts (the database holds it to that).
      const endDate = end !== null && startDate !== null && end < startDate ? startDate : end;
      return { startDate, endDate };
    };
    if (roll < 0.75) return { ...dated(), recurrence: 'ALL_WEEKS' };
    return { ...(next() < 0.5 ? dated() : { startDate: null, endDate: null }), recurrence: pick(['ODD_WEEKS', 'EVEN_WEEKS'] as const) };
  };
  const weeks = (): Weeks => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const found = anyWeeks();
      if (!onlyInLov(found, lov)) return found;
    }
    return { startDate: null, endDate: null, recurrence: 'ALL_WEEKS' };
  };
  const startIn = (): number => Math.floor((window[0] - 40 + next() * (window[1] - window[0] + 20)) / 5) * 5;
  const lessons: LessonSpec[] = [];
  for (const klass of classes) {
    const count = 3 + Math.floor(next() * 4);
    for (let n = 0; n < count; n += 1) {
      const day = 1 + Math.floor(next() * 2);
      const start = startIn();
      const length = pick([20, 25, 30, 35, 40, 45]);
      const own = weeks();
      // A lesson cut in two by a date: the halves share the slot and the teacher, and their weeks follow each other.
      const span = own.recurrence === 'ALL_WEEKS' && own.startDate !== null && own.endDate !== null ? [weekOf(own.startDate), weekOf(own.endDate)] : null;
      const cut = span !== null && span[1] - span[0] >= 3 && next() < 0.5 ? span[0] + 1 + Math.floor(next() * (span[1] - span[0] - 1)) : null;
      const first: Weeks | null = cut === null ? null : { ...own, endDate: dateOf(mondayOf(cut) - DAY_MS) };
      const second: Weeks | null = cut === null ? null : { ...own, startDate: dateOf(mondayOf(cut)) };
      if (first !== null && second !== null && !onlyInLov(first, lov) && !onlyInLov(second, lov)) {
        const a = `${klass}${lessons.length}a`;
        const b = `${klass}${lessons.length}b`;
        lessons.push({ key: a, klass, day, start, minutes: length, weeks: first, pair: b });
        lessons.push({ key: b, klass, day, start, minutes: length, weeks: second, pair: a });
      } else {
        lessons.push({ key: `${klass}${lessons.length}`, klass, day, start, minutes: length, weeks: own });
      }
    }
  }
  const meals: MealSpec[] = [];
  // A meal the school placed is sent to the engine for the whole läsår whatever its dates (the proxy's lunchPlacements), so the probe's are of the whole läsår.
  if (next() < 0.25) meals.push({ klass: pick(classes), day: 1 + Math.floor(next() * 2), start: Math.floor((window[0] + next() * (window[1] - window[0] - minutes)) / 5) * 5, weeks: { startDate: null, endDate: null, recurrence: 'ALL_WEEKS' } });
  const posts: PostSpec[] = classes.flatMap((klass) => Array.from({ length: 1 + (next() < 0.5 ? 1 : 0) }, (): PostSpec => ({ klass, weeks: { ...weeks(), recurrence: 'ALL_WEEKS' }, minutes: pick([20, 30, 40, 45]) })));
  const hours: SchoolSpec['hours'] = { reservations: [], frames: [], servings: [] };
  if (process.env['PROBE_HOURS'] !== 'off') {
    const wobble = (minutes: number, chance: number): number => (next() < chance ? minutes + 1 + Math.floor(next() * 4) : minutes);
    for (let n = pick([0, 1, 1, 2, 3]); n > 0; n -= 1) {
      const kind = pick(['class', 'class', 'class', 'class', 'class', 'grade', 'teacher', 'room'] as const);
      let start: number;
      let end: number;
      if (next() < 0.15) {
        // Covers the whole window: the class is not here that day.
        start = wobble(window[0] - pick([0, 0, 5, 20, 60]), 0.12);
        end = window[1] + pick([0, 0, 5, 40, 300]) - (next() < 0.12 ? 1 + Math.floor(next() * 4) : 0);
      } else {
        start = wobble(Math.floor((window[0] - 45 + next() * (window[1] - window[0] + 60)) / 5) * 5, 0.15);
        end = wobble(start + pick([10, 15, 20, 30, 45, 60, 90]), 0.15);
      }
      end = Math.min(Math.max(end, start + 1), 1430);
      hours.reservations.push({
        kind,
        ...(kind === 'class' ? { klass: pick(classes) } : {}),
        ...(kind === 'grade' ? { grades: pick([[7, 7], [8, 8], [7, 9]] as const) as [number, number] } : {}),
        day: 1 + Math.floor(next() * 2),
        everyDay: next() < 0.12,
        start,
        end,
        ...(next() < 0.1 ? { date: dateOf(mondayOf(5 + Math.floor(next() * 20))) } : {}),
      });
    }
    for (let n = pick([0, 1, 1, 2]); n > 0; n -= 1) {
      const open = next() < 0.6 ? 480 : wobble(Math.floor((window[0] - 20 + next() * 40) / 5) * 5, 0.12);
      const close = next() < 0.8 ? wobble(Math.floor((window[0] + minutes + next() * (window[1] - window[0] - minutes + 60)) / 5) * 5, 0.12) : Math.floor((window[0] - 30 + next() * (window[1] - window[0] + 120)) / 5) * 5;
      const grades = pick([[7, 7], [7, 7], [8, 8], [7, 9], [8, 9]] as const) as [number, number];
      const day = next() < 0.3 ? 1 + Math.floor(next() * 2) : undefined;
      // One frame to a (years, weekday) (the database holds it to that), and the school's own 7-9 every day is there already.
      if ((grades[0] === 7 && grades[1] === 9 && day === undefined) || hours.frames.some((one) => one.grades[0] === grades[0] && one.grades[1] === grades[1] && one.day === day)) continue;
      hours.frames.push({ grades, ...(day === undefined ? {} : { day }), start: open, end: Math.max(close, open + 5) });
    }
    // The sittings (E7a PR 4): when a stage eats. A sitting that cannot hold the break is made on purpose now and then (it contributes nothing, and a class with no other has nowhere to eat).
    for (let n = pick([0, 1, 1, 2]); n > 0; n -= 1) {
      const grades = pick([[7, 7], [7, 7], [8, 8], [7, 9], [8, 9]] as const) as [number, number];
      const day = next() < 0.3 ? 1 + Math.floor(next() * 2) : undefined;
      const begin = wobble(Math.floor((window[0] - 40 + next() * (window[1] - window[0] + 30)) / 5) * 5, 0.12);
      const length = next() < 0.12 ? 5 + Math.floor(next() * Math.max(1, minutes - 10)) : pick([minutes, minutes + 5, 30, 45, 60, 90]);
      hours.servings.push({ grades, ...(day === undefined ? {} : { day }), start: begin, end: Math.min(wobble(begin + length, 0.12), 1430) });
    }
  }
  // A förläggning stands where no lesson and no other förläggning of its class does (the judge of a förläggning refuses the week then, and no engine is asked), whatever the weeks: a pair of the odd and the
  // even weeks counts as one lesson of the post, and takes the two places it is made of.
  const rows: RowSpec[] = [];
  if (process.env['PROBE_PLACEMENTS'] !== 'off') {
    const taken: Array<{ klass: string; day: number; start: number; end: number }> = lessons.map((lesson) => ({ klass: lesson.klass, day: lesson.day, start: lesson.start, end: lesson.start + lesson.minutes }));
    for (const meal of meals) taken.push({ klass: meal.klass, day: meal.day, start: meal.start, end: meal.start + minutes });
    // Nor on a reservation of the class, of its years or of every day, nor outside a ramtid of its years: the judge of a förläggning refuses the week for those too, and no engine is asked then.
    const gradeOf = (klass: string): number => (klass.startsWith('7') ? 7 : 8);
    const closedFor = (klass: string, day: number, start: number, end: number): boolean =>
      hours.reservations.some(
        (one) => ((one.kind === 'class' && one.klass === klass) || (one.kind === 'grade' && one.grades![0] <= gradeOf(klass) && gradeOf(klass) <= one.grades![1])) && (one.everyDay || one.day === day) && !(end <= one.start || start >= one.end),
      );
    const framed = (klass: string, day: number, start: number, end: number): boolean =>
      [{ grades: [7, 9] as [number, number], day: undefined as number | undefined, start: 480, end: 960 }, ...hours.frames]
        .filter((one) => one.grades[0] <= gradeOf(klass) && gradeOf(klass) <= one.grades[1] && (one.day === undefined || one.day === day))
        .every((one) => start >= one.start && end <= one.end);
    const free = (klass: string, day: number, start: number, end: number): boolean =>
      taken.every((one) => one.klass !== klass || one.day !== day || end <= one.start || start >= one.end) && !closedFor(klass, day, start, end) && framed(klass, day, start, end);
    for (const [n, post] of posts.entries()) {
      const wanted = next() < 0.6 ? 1 + (next() < 0.3 ? 1 : 0) : 0;
      for (let k = 0; k < wanted; k += 1) {
        const pair = next() < 0.15;
        const recurrences: Recurrence[] = pair ? ['ODD_WEEKS', 'EVEN_WEEKS'] : ['ALL_WEEKS'];
        const placed: Array<{ day: number; start: number }> = [];
        for (const _ of recurrences) {
          for (let attempt = 0; attempt < 12; attempt += 1) {
            const day = 1 + Math.floor(next() * 2);
            const start = Math.max(480, startIn());
            if (!free(post.klass, day, start, start + post.minutes)) continue;
            taken.push({ klass: post.klass, day, start, end: start + post.minutes });
            placed.push({ day, start });
            break;
          }
        }
        if (placed.length !== recurrences.length) continue;
        const drawn = pick(['unwritten', 'unwritten', 'written', 'moved', 'parked', 'orphan', 'pin', 'handed', 'extra'] as const);
        // A pair is two locks, and a lock has a room: a pair that leaves the room to the engine is refused (PAIR_ROOM), so none is made.
        const state: RowState = pair && drawn === 'pin' ? 'unwritten' : drawn;
        for (const [i, at] of placed.entries()) {
          let lessonAt = { day: at.day, start: at.start };
          if (state === 'moved') lessonAt = { day: 1 + Math.floor(next() * 2), start: Math.max(480, startIn()) };
          // A lesson the school has taken over stands beside its row, and where nothing else of its class does (a lesson kept by hand, which the judge of the förläggningar would otherwise refuse the week for).
          let rowState: RowState = state;
          if (state === 'handed' || state === 'extra') {
            rowState = 'unwritten';
            for (let attempt = 0; attempt < 12; attempt += 1) {
              const day = 1 + Math.floor(next() * 2);
              const start = Math.max(480, startIn());
              if (!free(post.klass, day, start, start + post.minutes)) continue;
              taken.push({ klass: post.klass, day, start, end: start + post.minutes });
              lessonAt = { day, start };
              rowState = state;
              break;
            }
          }
          rows.push({ post: n, lesson: k, day: at.day, start: at.start, recurrence: recurrences[i]!, state: rowState, lessonDay: lessonAt.day, lessonStart: lessonAt.start });
        }
      }
    }
  }
  return { spec: { classes, hours, posts, rows, window: [window[0], window[1]], minutes, lessons, meals, breaks, lov }, next };
}

// ---------------------------------------------------------------------------------------------------------------------
// The engine, asked in a process of its own: the verdicts of the class's lunch break (lunch_datum_verdicts.py).
// ---------------------------------------------------------------------------------------------------------------------

interface EngineAnswer {
  id: string;
  periods?: number | null;
  /** [group, weekday, period, code, detail]: what `_verify_lunch` raises, per period; `detail` is `what` of a meal that cannot stand and `causes` of a break the locks and the school's own hours leave no start. */
  refusals?: Array<[string | null, number | null, number | null, string, string]>;
  /** [group, weekday, code]: what it says of the same request with no locked lesson and no placed meal, the cells the school's own hours leave nowhere to eat. */
  alone?: Array<[string, number, string]>;
  /** The cells where the engine still refuses a placed meal with no locked lesson in the world (a meal on the class's own reservation): a meal on a lock there is no landing's (g662 L-3). */
  mealsAlone?: Array<[string, number, number | null]>;
  error?: string;
}

class EngineClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<string, (answer: EngineAnswer) => void>();
  constructor() {
    const cwd = join(__dirname, '../../optimization-engine');
    // The engine's settings want a key of 32 characters or more, though nothing here is asked over HTTP.
    this.child = spawn(PYTHON, ['benchmarks/lunch_datum_verdicts.py'], { cwd, env: { ...process.env, PYTHONPATH: cwd, API_KEY: process.env['API_KEY'] ?? 'k'.repeat(40) } });
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      const answer = JSON.parse(line) as EngineAnswer;
      this.waiting.get(answer.id)?.(answer);
      this.waiting.delete(answer.id);
    });
    this.child.stderr.on('data', (chunk: Buffer) => process.stderr.write(chunk));
    // A verifier that is gone answers nobody: the questions it was asked fail, and the probe stops instead of waiting for ever.
    const gone = (why: string): void => {
      for (const [id, answer] of this.waiting) answer({ id, error: `the verifier is gone: ${why}` });
      this.waiting.clear();
      this.dead = why;
    };
    this.child.on('error', (error) => gone(String(error)));
    this.child.on('exit', (code) => gone(`exit ${String(code)}`));
  }
  private dead: string | null = null;
  ask(request: unknown): Promise<EngineAnswer> {
    const id = randomUUID();
    return new Promise((resolve) => {
      if (this.dead !== null) return resolve({ id, error: `the verifier is gone: ${this.dead}` });
      this.waiting.set(id, resolve);
      this.child.stdin.write(`${JSON.stringify({ id, request })}\n`);
    });
  }
  close(): void {
    this.child.stdin.end();
  }
}

/** The refusals of a lunch this probe models: the locks and meals', and the school's own hours' (the engine says them in the order `_verify_lunch` asks). */
const MODELLED = new Set(['LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK', 'LUNCH_PLACEMENT_COLLIDES', 'LUNCH_AVAILABILITY_LEAVES_NO_BREAK', 'LUNCH_CAUSES_LEAVE_NO_BREAK', 'LUNCH_NO_SERVING_FOR_GROUP']);
/**
 * What the gateway answers for, read off one of the engine's refusals of a (class, weekday, period) and what it says of the cell without any lock: a verdict when the engine refuses the cell FOR A LOCK and
 * the school's own hours leave room in it (`alone` does not name it); nothing when they leave none (the engine refuses whatever lands, "låt stå"), nor for a meal on a reservation or on a day the class is not
 * here (the school's own). The value is the kind, and after a colon the engine's own `causes` when the hours take part.
 */
function verdictOfRefusal(code: string, detail: string, alone: boolean, mealRefusedWithoutLocks = false): string | null {
  if (code === 'LUNCH_PLACEMENT_COLLIDES') return detail === 'locked' && !mealRefusedWithoutLocks ? 'MEAL_ON_LOCK' : null;
  if (alone) return null;
  if (code === 'LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK') return 'NO_BREAK';
  if (code === 'LUNCH_CAUSES_LEAVE_NO_BREAK' && detail.startsWith('locked')) return detail === 'locked' ? 'NO_BREAK' : `NO_BREAK:${detail}`;
  return null;
}
/** What the last question to the engine found of the school's own hours (engineSays): the cells they leave nowhere to eat alone, and of those the ones the locks also refused. */
let lastAlone = 0;
let lastSilenced = 0;
/** The kind of a value of `Says`, without the causes the school's own hours add to it. */
const kindOfSays = (value: string | undefined): string | undefined => value?.split(':')[0];

// ---------------------------------------------------------------------------------------------------------------------
// What each reader says, as the same thing: (class, weekday, week) -> kind.
// ---------------------------------------------------------------------------------------------------------------------

type Says = Map<string, string>;
const keyOf = (klass: string, day: number, week: number): string => `${klass}|${day}|${week}`;
/** The weeks of each (class, weekday, kind) as runs: 7A|1|NO_BREAK:3-9,12. */
const show = (says: Says): string => {
  const runs = new Map<string, number[]>();
  for (const [key, kind] of says) {
    const [klass, day, week] = key.split('|');
    const id = `${klass}|${day}|${kind}`;
    runs.set(id, [...(runs.get(id) ?? []), Number(week)]);
  }
  return (
    [...runs]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, weeks]) => {
        const sorted = [...weeks].sort((a, b) => a - b);
        const spans: string[] = [];
        for (let at = 0; at < sorted.length; ) {
          let end = at;
          while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end += 1;
          spans.push(end === at ? `${sorted[at]}` : `${sorted[at]}-${sorted[end]}`);
          at = end + 1;
        }
        return `${id}:${spans.join(',')}`;
      })
      .join(' ') || 'nothing'
  );
};
const weeksText = (weeks: Weeks): string => `${weeks.startDate === null ? '' : `${weekOf(weeks.startDate)}`}..${weeks.endDate === null ? '' : `${weekOf(weeks.endDate)}`}${weeks.recurrence === 'ALL_WEEKS' ? '' : weeks.recurrence === 'ODD_WEEKS' ? ' odd' : ' even'}`;
/** A school in a few lines: its window and break, its lessons (class, day, clock, weeks counted from the week of the läsår's first day), its meals and its lov. */
const describe = (spec: SchoolSpec): string =>
  [
    `window ${clock(spec.window[0])}-${clock(spec.window[1])}, break ${spec.minutes}, lov ${spec.breaks.map(([from, to]) => `${weekOf(from)}-${weekOf(to)}`).join(',') || 'none'}`,
    ...spec.lessons.map((lesson) => `  ${lesson.key} ${lesson.klass} d${lesson.day} ${clock(lesson.start)}+${lesson.minutes} weeks ${weeksText(lesson.weeks)}`),
    ...spec.meals.map((meal) => `  meal ${meal.klass} d${meal.day} ${clock(meal.start)}`),
    ...spec.hours.reservations.map((one) => `  reservation ${one.kind} ${one.klass ?? one.grades?.join('-') ?? ''} ${one.everyDay ? 'every day' : `d${one.day}`} ${clock(one.start)}-${clock(one.end)}${one.date === undefined ? '' : ` on ${one.date}`}`),
    ...spec.hours.frames.map((one) => `  frame years ${one.grades.join('-')} ${one.day === undefined ? 'every day' : `d${one.day}`} ${clock(one.start)}-${clock(one.end)}`),
    ...spec.hours.servings.map((one) => `  serving years ${one.grades.join('-')} ${one.day === undefined ? 'every day' : `d${one.day}`} ${clock(one.start)}-${clock(one.end)}`),
    ...spec.posts.map((post, n) => `  post#${n} ${post.klass} weeks ${weeksText(post.weeks)} lessons of ${post.minutes}`),
    ...spec.rows.map((row) => `  row post#${row.post} d${row.day} ${clock(row.start)} ${row.recurrence} ${row.state}${row.state === 'moved' || row.state === 'handed' || row.state === 'extra' ? ` (lesson d${row.lessonDay} ${clock(row.lessonStart)})` : ''}`),
  ].join('\n');
/** What `a` says and `b` does not, as the same thing. */
const only = (a: Says, b: Says): Says => new Map([...a].filter(([key, kind]) => b.get(key) !== kind));

interface Verdict {
  classId: string;
  dayOfWeek: number;
  kind: string;
  causes?: string;
  weeks?: number[];
}
function saysOf(verdicts: readonly Verdict[], classOf: (id: string) => string, schoolWeeks: readonly number[]): Says {
  const says: Says = new Map();
  for (const verdict of verdicts) for (const week of verdict.weeks ?? schoolWeeks) says.set(keyOf(classOf(verdict.classId), verdict.dayOfWeek, week), verdict.causes === undefined ? verdict.kind : `${verdict.kind}:${verdict.causes}`);
  return says;
}

/** What the change brings in: the weeks of the engine's answer after that the answer before did not give as the same kind ("låt stå"). */
function introducedOf(after: Says, before: Says): Says {
  const found: Says = new Map();
  // A cell that had no break in the same kind before is not the change's, whatever took part in it then and now ("låt stå"): the kind is compared, and the engine's `causes` rides with the value.
  for (const [key, kind] of after) if (kindOfSays(before.get(key)) !== kindOfSays(kind)) found.set(key, kind);
  return found;
}
const same = (a: Says, b: Says): boolean => a.size === b.size && [...a].every(([key, kind]) => b.get(key) === kind);

// ---------------------------------------------------------------------------------------------------------------------
// The changes.
// ---------------------------------------------------------------------------------------------------------------------

type Op =
  | { op: 'update'; id: string; set: Partial<{ dayOfWeek: number; startTime: string; endTime: string; startDate: string | null; endDate: string | null; recurrence: Recurrence }> }
  | { op: 'insert'; like: string; row: { dayOfWeek: number; startTime: string; endTime: string; startDate: string | null; endDate: string | null; recurrence: Recurrence } }
  | { op: 'delete'; id: string };

interface Landing {
  id: string | null;
  klass: string;
  day: number;
  start: number;
  end: number;
  weeks: Weeks;
}
interface Scenario {
  name: string;
  kind: 'new' | 'move' | 'split2' | 'split3' | 'splitx' | 'merge';
  ops: Op[];
  landings: Landing[];
  leaving: string[];
  /** A cut or a merge that moves nothing. */
  pure: boolean;
}

const windowOfWeeks = (weeks: Weeks): { startDate: string | null; endDate: string | null; recurrence: Recurrence } | undefined =>
  weeks.startDate !== null || weeks.endDate !== null || weeks.recurrence !== 'ALL_WEEKS' ? { startDate: weeks.startDate, endDate: weeks.endDate, recurrence: weeks.recurrence } : undefined;

interface Row {
  school: number;
  window: string;
  minutes: number;
  lessons: number;
  standing: { engine: number; judge: number; world: number };
  /**
   * What the school's own hours do in the school as it stands: the cells (class, weekday, week) where the engine's refusal has the hours taking part (`narrowed`), the (class, weekday) cells they leave nowhere
   * to eat on their own (`alone`: the engine refuses whatever lands), the cells of those it also refused for a lock and that no verdict is given for (`silenced`), and the changes that bring in a verdict with the hours
   * in it (`introducedNarrowed`).
   */
  hours: { narrowed: number; alone: number; silenced: number; introducedNarrowed: number };
  /** The förläggningar of the school by how they stand beside their lesson, and the changes the engine could not be asked about (a förläggning that no longer stands). */
  placements: Partial<Record<RowState, number>>;
  unasked: number;
  scenarios: Array<{ name: string; kind: Scenario['kind']; engine: number; judge: number; world: number; agree: boolean }>;
  agree: boolean;
  skipped?: string;
}

async function main(): Promise<void> {
  if (!process.env['PROBE_OWNER_URL']) throw new Error('PROBE_OWNER_URL names the owner connection of the throwaway database');
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const engine = new EngineClient();
  const rows: Row[] = [];
  const failures: string[] = [];
  const crossWeekday: string[] = [];
  try {
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]);
    process.env['NODE_ENV'] ??= 'test';
    process.env['JWT_SECRET'] ??= 'probe-secret-not-used-by-anything-here';
    process.env['JWT_ISSUER'] ??= 'https://probe.invalid/auth/v1';
    const { EnvironmentVariables } = await import('../../src/config/env.validation');
    for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) process.env[name] = 'off';
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../../src/app.module');
    const { PrismaService } = await import('../../src/database/prisma.service');
    const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
    const { ConflictReads } = await import('../../src/calendar/conflict-reads');
    const { readLunchBreakRule } = await import('../../src/calendar/lunch-break-reads');
    const { readYearSchoolDays } = await import('../../src/calendar/school-weeks');
    const { weeksWithSchool } = await import('../../src/optimization/year-periods');
    const { readSwapData } = await import('../../src/swaps/swap-snapshot');
    const { lunchBreakRuleOfData } = await import('../../src/swaps/lunch-break');
    const { rostersOfYear } = await import('../../src/year-rollover/projected-rosters');

    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      const api = app.get(PrismaService, { strict: false });
      const proxy = app.get(OptimizationProxyService, { strict: false }) as unknown as {
        prepareSchedule: (tx: unknown, yearId: string, user: AuthenticatedUser) => Promise<{ ready: boolean; payload?: Record<string, unknown>; storedRules?: unknown; anonMaps?: { groupAnonMap: Map<string, string> }; periodStretches?: Array<Array<{ from: string; to: string }>> | null; refusalCode?: string }>;
      };
      const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

      for (let index = 0; index < SCHOOLS; index += 1) {
        const number = FIRST + index;
        const { spec, next } = generate(number);
        const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
        const teachers = ['T0', ...spec.lessons.map((_, n) => `T${n + 1}`), ...spec.posts.map((_, n) => `P${n}`)];
        const world: World = {
          classes: spec.classes.map((key) => ({ key, grade: key.startsWith('7') ? 7 : 8 })),
          teachers,
          // The engine's request wants a room, though no lesson here is in one; a förläggning with a room names one of its own lesson's, so that two lessons never meet in it.
          rooms: ['R1', ...spec.rows.map((_, n) => `P${n}`)],
          subjects: ['Ma', ...spec.posts.map((_, n) => `Z${n}`)],
          lessons: spec.lessons.map((lesson, n) => ({
            key: lesson.key,
            class: lesson.klass,
            subject: 'Ma',
            teacher: `T${n + 1}`,
            day: lesson.day,
            start: clock(lesson.start),
            minutes: lesson.minutes,
            ...(lesson.weeks.recurrence === 'ALL_WEEKS' ? {} : { recurrence: lesson.weeks.recurrence }),
            ...(lesson.weeks.startDate === null ? {} : { startDate: lesson.weeks.startDate }),
            ...(lesson.weeks.endDate === null ? {} : { endDate: lesson.weeks.endDate }),
          })),
          year: YEAR,
          unavailable: spec.hours.reservations.map((one) => ({
            kind: one.kind,
            ...(one.kind === 'class' ? { key: one.klass! } : {}),
            ...(one.kind === 'grade' ? { grades: one.grades! } : {}),
            ...(one.kind === 'teacher' ? { key: 'T0' } : {}),
            ...(one.kind === 'room' ? { key: 'R1' } : {}),
            day: one.day,
            ...(one.everyDay ? { everyDay: true as const } : {}),
            start: clock(one.start),
            end: clock(one.end),
            ...(one.date === undefined ? {} : { date: one.date }),
          })),
          frames: [{ grades: [7, 9], start: '08:00', end: '16:00' }, ...spec.hours.frames.map((one) => ({ grades: one.grades, start: clock(one.start), end: clock(one.end), ...(one.day === undefined ? {} : { day: one.day }) }))],
          servings: spec.hours.servings.map((one) => ({ grades: one.grades, start: clock(one.start), end: clock(one.end), ...(one.day === undefined ? {} : { day: one.day }) })),
          meals: spec.meals.map((meal) => ({
            class: meal.klass,
            day: meal.day,
            start: clock(meal.start),
            end: clock(meal.start + spec.minutes),
          })),
        };
        const row: Row = { school: number, window: `${clock(spec.window[0])}-${clock(spec.window[1])}`, minutes: spec.minutes, lessons: spec.lessons.length, standing: { engine: 0, judge: 0, world: 0 }, hours: { narrowed: 0, alone: 0, silenced: 0, introducedNarrowed: 0 }, placements: {}, unasked: 0, scenarios: [], agree: true };
        for (const placed of spec.rows) row.placements[placed.state] = (row.placements[placed.state] ?? 0) + 1;
        const planted = await plant(owner, SLUG, world);
        try {
          const admin = planted.caller;
          await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true, "isGenerated" = false WHERE "schoolId" = $1`, [planted.school]);
          // The posts: each class has one or two to place, in subjects nobody holds a lock in, so that the class is one the engine plans a meal for. A dated post cuts the läsår.
          const postId: string[] = [];
          for (const [n, post] of spec.posts.entries()) {
            postId.push(
              (
                await q<{ id: string }>(
                  `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "startDate", "endDate", "updatedAt")
                   VALUES ($1, $2, $3, $4, $5, 4, $8, 'ALL_WEEKS'::"LessonRecurrence", $6::date, $7::date, now()) RETURNING id`,
                  [planted.school, planted.year, planted.subjectId.get(`Z${n}`), planted.classId.get(post.klass), planted.teacherId.get(`P${n}`), post.weeks.startDate, post.weeks.endDate, post.minutes],
                )
              )[0]!.id,
            );
          }
          // The förläggningar: the row (unless it was taken away), and the lesson written from it as the state says. A pair's two rows are written in one statement, which is when the trigger counts them.
          // A förläggning's lesson may stand on another lesson's hour, which the booking rule (D1) refuses: these worlds are states of the tables, and `plant` turned the rule on again when it was done.
          await withoutTheBookingRule((statement) => owner.query(statement), async () => {
            for (const placed of spec.rows) {
              const post = spec.posts[placed.post]!;
              // The two rows of a pair name one room (the judge refuses a pair of two): that of the pair's first row.
              const roomOf = (one: RowSpec) => planted.roomId.get(`P${spec.rows.findIndex((other) => other.post === one.post && other.lesson === one.lesson)}`);
              const room = placed.state === 'pin' ? null : roomOf(placed);
              if (placed.state !== 'orphan' && placed.recurrence !== 'EVEN_WEEKS') {
                const together = spec.rows.filter((other) => other.post === placed.post && other.lesson === placed.lesson);
                const values = together.map((one) => [planted.school, postId[one.post], one.day, clock(one.start), spec.posts[one.post]!.minutes, one.state === 'pin' ? null : roomOf(one), one.recurrence]);
                await owner.query(
                  `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", recurrence, "updatedAt")
                   VALUES ${values.map((_, i) => `($${i * 7 + 1}, $${i * 7 + 2}, $${i * 7 + 3}, $${i * 7 + 4}, $${i * 7 + 5}, $${i * 7 + 6}, $${i * 7 + 7}::"LessonRecurrence", now())`).join(', ')}`,
                  values.flat(),
                );
              }
              if (placed.state === 'unwritten') continue;
              const writtenId = (
                await q<{ id: string }>(
                  `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "fromPlacement", "isParked", recurrence, "startDate", "endDate", "updatedAt")
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8::time, $9::time, true, $14, true, $10, $11::"LessonRecurrence", $12::date, $13::date, now()) RETURNING id`,
                  [planted.school, planted.year, planted.subjectId.get(`Z${placed.post}`), planted.classId.get(post.klass), planted.teacherId.get(`P${placed.post}`), room ?? roomOf(placed), placed.lessonDay, clock(placed.lessonStart), clock(placed.lessonStart + post.minutes), placed.state === 'parked', placed.recurrence, post.weeks.startDate, post.weeks.endDate, placed.state !== 'handed'],
                )
              )[0]!.id;
              if (placed.state === 'extra') {
                const other = spec.classes.find((key) => key !== post.klass)!;
                await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [planted.school, writtenId, planted.classId.get(other)]);
              }
            }
          });
          await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, $2, $3, $4, now())`, [planted.school, clock(spec.window[0]), clock(spec.window[1]), spec.minutes]);
          for (const [from, to] of spec.breaks) {
            await owner.query(`INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "updatedAt") VALUES ($1, $2, 'Lov', $3, $4, now())`, [planted.school, planted.year, from, to]);
          }

          const classOfId = new Map([...planted.classId].map(([key, id]) => [id, key]));
          const classOf = (id: string): string => classOfId.get(id) ?? id;
          const schoolWeeks = await api.withRls(admin, async (tx) => {
            const year = await readYearSchoolDays(tx as never, planted.year);
            assert.ok(year, 'the läsår');
            return weeksWithSchool(year.span, year.schoolDays).flatMap((held, week) => (held ? [week] : []));
          });

          // --- The engine's say: the request Generera sends, and every class, day and period the engine refuses.
          const engineSays = async (): Promise<Says | null> => {
            const prepared = await api.withRls(admin, (tx) => proxy.prepareSchedule(tx, planted.year, admin));
            if (!prepared.ready) {
              row.skipped = `prepare: ${prepared.refusalCode ?? 'refused'}`;
              if (process.env['PROBE_DEBUG'] === '1') console.log(`DEBUG refused ${JSON.stringify((prepared as { refusal?: { conflicts?: { conflicts?: Array<{ code: string; params?: unknown }> } } }).refusal?.conflicts?.conflicts?.map((one) => [one.code, one.params]))}\n${describe(spec)}`);
              return null;
            }
            const request = { ...prepared.payload, requestId: randomUUID(), ...(prepared.storedRules ? { rules: prepared.storedRules } : {}) };
            if (process.env['PROBE_DEBUG'] === '1') {
              const runs = (prepared.periodStretches ?? []).map((stretches) => stretches.map((stretch) => `${weekOf(stretch.from)}-${weekOf(stretch.to)}`).join('+'));
              console.log(`DEBUG engine periods ${JSON.stringify(runs)} weeks ${JSON.stringify((prepared.payload as { periodWeeks?: number[] }).periodWeeks)} odd ${JSON.stringify((prepared.payload as { periodOddWeeks?: number[] }).periodOddWeeks)}`);
            }
            const answer = await engine.ask(request);
            if (answer.error !== undefined) {
              row.skipped = `engine: ${answer.error}`;
              return null;
            }
            const anon = new Map<string, string>();
            for (const [a, b] of prepared.anonMaps!.groupAnonMap) {
              if (classOfId.has(a)) anon.set(b, a);
              else if (classOfId.has(b)) anon.set(a, b);
            }
            const says: Says = new Map();
            const aloneCells = new Set((answer.alone ?? []).map(([group, day]) => `${classOf(anon.get(group) ?? group)}|${day}`));
            const mealCells = new Set((answer.mealsAlone ?? []).map(([group, day, period]) => `${classOf(anon.get(group) ?? group)}|${day}|${period}`));
            lastAlone = aloneCells.size;
            lastSilenced = new Set(answer.refusals!.filter(([group, day, , code, detail]) => group !== null && day !== null && aloneCells.has(`${classOf(anon.get(group) ?? group)}|${day}`) && (code === 'LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK' || (code === 'LUNCH_CAUSES_LEAVE_NO_BREAK' && detail.startsWith('locked')))).map(([group, day]) => `${group}|${day}`)).size;
            for (const [group, day, period, code, detail] of answer.refusals!) {
              if (group === null || day === null) {
                row.skipped = `the engine refuses the rule itself: ${code}`;
                return null;
              }
              const klass = classOf(anon.get(group) ?? group);
              if (!MODELLED.has(code)) {
                row.skipped = `a lunch refusal this probe does not model: ${code}`;
                return null;
              }
              const kind = verdictOfRefusal(code, detail, aloneCells.has(`${klass}|${day}`), mealCells.has(`${klass}|${day}|${period}`));
              if (kind === null) continue;
              const weeks =
                period === null || prepared.periodStretches == null
                  ? schoolWeeks
                  : prepared.periodStretches[period]!.flatMap((stretch) => Array.from({ length: weekOf(stretch.to) - weekOf(stretch.from) + 1 }, (_, n) => weekOf(stretch.from) + n)).filter((week) => schoolWeeks.includes(week));
              for (const week of weeks) says.set(keyOf(klass, day, week), kind);
            }
            return says;
          };

          // --- The judge's say (a weekday at a time, from the database) and the world in memory's (the whole school at once).
          const days = [1, 2];
          const judgeStanding = async (): Promise<Verdict[]> =>
            api.withRls(admin, async (tx) => {
              const basis = await rostersOfYear(tx as never, admin, planted.year);
              const found: Verdict[] = [];
              for (const weekday of days) {
                const rule = await readLunchBreakRule(tx as never, { academicYearId: planted.year, schoolId: planted.school, basis, weekday, groupIds: [...planted.classId.values()] }, new ConflictReads(), false);
                if (rule !== null) found.push(...rule.standing().filter((entry) => entry.dayOfWeek === weekday));
              }
              return found;
            });
          const worldRule = async () =>
            api.withRls(admin, async (tx) => {
              const data = await readSwapData(tx as never, admin, planted.year);
              return lunchBreakRuleOfData(data);
            });
          const judgeIntroduced = async (scenario: Scenario): Promise<Verdict[]> =>
            api.withRls(admin, async (tx) => {
              const basis = await rostersOfYear(tx as never, admin, planted.year);
              const weekday = scenario.landings[0]!.day;
              const landings = scenario.landings.map((landing) => ({ id: landing.id, groupIds: [planted.classId.get(landing.klass)!], slot: { dayOfWeek: landing.day, startMinutes: landing.start, endMinutes: landing.end }, ...(windowOfWeeks(landing.weeks) ? { window: windowOfWeeks(landing.weeks)! } : {}) }));
              const rule = await readLunchBreakRule(
                tx as never,
                {
                  academicYearId: planted.year,
                  schoolId: planted.school,
                  basis,
                  weekday,
                  groupIds: landings.flatMap((landing) => landing.groupIds),
                  landings: landings.map((landing) => ({ startMinutes: landing.slot.startMinutes, endMinutes: landing.slot.endMinutes })),
                  ...(landings.some((landing) => landing.window !== undefined) ? { datedLanding: true } : {}),
                  // A move keeps the weeks the lesson has and moves no period; a new lesson with weeks, a cut and a merge do (lesson-judge.ts, lunchRefusalOf and lunchRefusalOfLandings).
                  ...(scenario.kind !== 'move' && landings.some((landing) => landing.window !== undefined) ? { cutMoves: true } : {}),
                },
                new ConflictReads(),
                false,
              );
              return rule === null ? [] : rule.introducedBy(landings, new Set(scenario.leaving));
            });
          const worldIntroduced = async (scenario: Scenario): Promise<Verdict[]> => {
            const rule = await worldRule();
            if (rule === null) return [];
            const landings = scenario.landings.map((landing) => ({ id: landing.id, groupIds: [planted.classId.get(landing.klass)!], slot: { dayOfWeek: landing.day, startMinutes: landing.start, endMinutes: landing.end }, ...(windowOfWeeks(landing.weeks) ? { window: windowOfWeeks(landing.weeks)! } : {}) }));
            return rule.introducedBy(landings, new Set(scenario.leaving));
          };

          // --- The school as it stands: the three readers say the same.
          const engineBefore = await engineSays();
          if (engineBefore === null) {
            rows.push(row);
            console.log(JSON.stringify(row));
            continue;
          }
          const judgeBefore = saysOf(await judgeStanding(), classOf, schoolWeeks);
          const rule = await worldRule();
          const worldBefore = saysOf(rule === null ? [] : rule.standing(), classOf, schoolWeeks);
          row.standing = { engine: engineBefore.size, judge: judgeBefore.size, world: worldBefore.size };
          row.hours.alone = lastAlone;
          row.hours.silenced = lastSilenced;
          row.hours.narrowed = [...engineBefore.values()].filter((value) => value.includes(':')).length;
          const fail = (what: string, detail: string): void => {
            row.agree = false;
            failures.push(`school ${number} ${what}: ${detail}\n${describe(spec)}`);
          };
          if (!same(judgeBefore, engineBefore)) fail('standing, judge vs engine', `judge only ${show(only(judgeBefore, engineBefore))} | engine only ${show(only(engineBefore, judgeBefore))}`);
          if (!same(worldBefore, engineBefore)) fail('standing, world vs engine', `world only ${show(only(worldBefore, engineBefore))} | engine only ${show(only(engineBefore, worldBefore))}`);

          // --- The changes.
          const idOf = (key: string): string => planted.lessonId.get(key)!;
          const scenarios: Scenario[] = [];
          const lessonOf = (key: string): LessonSpec => spec.lessons.find((lesson) => lesson.key === key)!;
          const landingOf = (lesson: LessonSpec, id: string | null, weeks: Weeks): Landing => ({ id, klass: lesson.klass, day: lesson.day, start: lesson.start, end: lesson.start + lesson.minutes, weeks });
          const rowOf = (lesson: LessonSpec, weeks: Weeks) => ({ dayOfWeek: lesson.day, startTime: clock(lesson.start), endTime: clock(lesson.start + lesson.minutes), startDate: weeks.startDate, endDate: weeks.endDate, recurrence: weeks.recurrence });
          const weeksNow = (): Weeks => {
            for (let attempt = 0; attempt < 8; attempt += 1) {
              const found = anyWeeksNow();
              if (!onlyInLov(found, spec.lov)) return found;
            }
            return { startDate: null, endDate: null, recurrence: 'ALL_WEEKS' };
          };
          const anyWeeksNow = (): Weeks => {
            const roll = next();
            if (roll < 0.4) return { startDate: null, endDate: null, recurrence: 'ALL_WEEKS' };
            const a = 1 + Math.floor(next() * 38);
            const b = Math.min(LAST_WEEK, a + Math.floor(next() * 9));
            if (roll < 0.8) return { startDate: dateOf(mondayOf(a)), endDate: endOf(mondayOf(b) + 6 * DAY_MS), recurrence: 'ALL_WEEKS' };
            return { startDate: null, endDate: null, recurrence: pick(['ODD_WEEKS', 'EVEN_WEEKS'] as const) };
          };
          for (let n = 0; n < NEW_LESSONS; n += 1) {
            const klass = pick(spec.classes);
            const day = 1 + Math.floor(next() * 2);
            const start = Math.floor((spec.window[0] - 40 + next() * (spec.window[1] - spec.window[0] + 10)) / 5) * 5;
            const minutes = pick([20, 30, 35, 45]);
            const weeks = weeksNow();
            const like = spec.lessons.find((lesson) => lesson.klass === klass)!;
            const probe: LessonSpec = { key: `new${n}`, klass, day, start, minutes, weeks };
            scenarios.push({ name: `new ${klass} day ${day} ${clock(start)}+${minutes}`, kind: 'new', ops: [{ op: 'insert', like: like.key, row: rowOf(probe, weeks) }], landings: [landingOf(probe, null, weeks)], leaving: [], pure: false });
          }
          {
            const lesson = pick(spec.lessons);
            const day = 1 + Math.floor(next() * 2);
            const start = Math.floor((spec.window[0] - 40 + next() * (spec.window[1] - spec.window[0] + 10)) / 5) * 5;
            const moved: LessonSpec = { ...lesson, day, start };
            scenarios.push({ name: `move ${lesson.key} to day ${day} ${clock(start)}`, kind: 'move', ops: [{ op: 'update', id: idOf(lesson.key), set: { dayOfWeek: day, startTime: clock(start), endTime: clock(start + lesson.minutes) } }], landings: [landingOf(moved, idOf(lesson.key), lesson.weeks)], leaving: [idOf(lesson.key)], pure: false });
          }
          // A pure cut of a lesson at a week: two halves, or three. A lesson with no dates is cut at a Monday of the läsår as well.
          {
            const candidates = spec.lessons.filter((lesson) => lesson.pair === undefined);
            const lesson = pick(candidates.length > 0 ? candidates : spec.lessons);
            const first = lesson.weeks.startDate === null ? 1 : weekOf(lesson.weeks.startDate);
            const last = lesson.weeks.endDate === null ? LAST_WEEK : weekOf(lesson.weeks.endDate);
            if (last - first >= 2) {
              const three = last - first >= 4 && next() < 0.5;
              const cut1 = first + 1 + Math.floor(next() * (last - first - (three ? 2 : 1)));
              const cut2 = three ? cut1 + 1 + Math.floor(next() * (last - cut1 - 1)) : null;
              const halves: Weeks[] = [
                { ...lesson.weeks, endDate: dateOf(mondayOf(cut1) - DAY_MS) },
                { ...lesson.weeks, startDate: dateOf(mondayOf(cut1)), ...(cut2 === null ? {} : { endDate: dateOf(mondayOf(cut2) - DAY_MS) }) },
                ...(cut2 === null ? [] : [{ ...lesson.weeks, startDate: dateOf(mondayOf(cut2)) }]),
              ];
              if (halves.every((half) => !onlyInLov(half, spec.lov))) {
                scenarios.push({
                  name: `${three ? 'cut in three' : 'cut in two'} ${lesson.key}`,
                  kind: three ? 'split3' : 'split2',
                  ops: [{ op: 'update', id: idOf(lesson.key), set: { startDate: halves[0]!.startDate, endDate: halves[0]!.endDate } }, ...halves.slice(1).map((weeks): Op => ({ op: 'insert', like: lesson.key, row: rowOf(lesson, weeks) }))],
                  landings: halves.map((weeks) => landingOf(lesson, null, weeks)),
                  leaving: [idOf(lesson.key)],
                  pure: true,
                });
                // The same cut with the last half longer than the lesson (a cut that is no longer pure: it takes ten minutes more of the window in the weeks of the last half).
                const shorter: LessonSpec = { ...lesson, minutes: lesson.minutes + 10 };
                scenarios.push({
                  name: `cut ${lesson.key} with a longer last half`,
                  kind: 'splitx',
                  ops: [
                    { op: 'update', id: idOf(lesson.key), set: { startDate: halves[0]!.startDate, endDate: halves[0]!.endDate } },
                    ...halves.slice(1).map((weeks, at): Op => ({ op: 'insert', like: lesson.key, row: rowOf(at === halves.length - 2 ? shorter : lesson, weeks) })),
                  ],
                  landings: halves.map((weeks, at) => landingOf(at === halves.length - 1 ? shorter : lesson, null, weeks)),
                  leaving: [idOf(lesson.key)],
                  pure: false,
                });
              }
            }
          }
          {
            const pair = spec.lessons.find((lesson) => lesson.pair !== undefined && lesson.key < lesson.pair);
            if (pair !== undefined) {
              const other = lessonOf(pair.pair!);
              const joined: Weeks = { ...pair.weeks, startDate: pair.weeks.startDate, endDate: other.weeks.endDate };
              scenarios.push({
                name: `merge ${pair.key} and ${other.key}`,
                kind: 'merge',
                ops: [{ op: 'update', id: idOf(pair.key), set: { startDate: joined.startDate, endDate: joined.endDate } }, { op: 'delete', id: idOf(other.key) }],
                landings: [landingOf(pair, null, joined)],
                leaving: [idOf(pair.key), idOf(other.key)],
                pure: true,
              });
            }
          }

          // The changes put lessons of one class or teacher on one hour too, and the undo puts them back.
          await withoutTheBookingRule((statement) => owner.query(statement), async () => {
            for (const scenario of scenarios) {
              const undo: Array<() => Promise<void>> = [];
              for (const op of scenario.ops) {
                if (op.op === 'update') {
                  const before = (await q<{ row: object }>(`SELECT to_jsonb(l) AS row FROM "MasterLessons" l WHERE id = $1`, [op.id]))[0]!.row;
                  const columns = Object.keys(op.set);
                  await owner.query(`UPDATE "MasterLessons" SET ${columns.map((column, at) => `"${column}" = $${at + 2}${column === 'recurrence' ? '::"LessonRecurrence"' : column.endsWith('Time') ? '::time' : column.endsWith('Date') ? '::date' : ''}`).join(', ')} WHERE id = $1`, [op.id, ...columns.map((column) => (op.set as Record<string, unknown>)[column])]);
                  undo.push(async () => void (await owner.query(`UPDATE "MasterLessons" SET ${columns.map((column, at) => `"${column}" = $${at + 2}${column === 'recurrence' ? '::"LessonRecurrence"' : column.endsWith('Time') ? '::time' : column.endsWith('Date') ? '::date' : ''}`).join(', ')} WHERE id = $1`, [op.id, ...columns.map((column) => (before as Record<string, unknown>)[column])])));
                } else if (op.op === 'insert') {
                  const made = (
                    await q<{ id: string }>(
                      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", recurrence, "startDate", "endDate", "updatedAt")
                       SELECT "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", $2, $3::time, $4::time, true, false, $5::"LessonRecurrence", $6::date, $7::date, now() FROM "MasterLessons" WHERE id = $1 RETURNING id`,
                      [idOf(op.like), op.row.dayOfWeek, op.row.startTime, op.row.endTime, op.row.recurrence, op.row.startDate, op.row.endDate],
                    )
                  )[0]!.id;
                  undo.push(async () => void (await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [made])));
                } else {
                  const before = (await q<{ row: object }>(`SELECT to_jsonb(l) AS row FROM "MasterLessons" l WHERE id = $1`, [op.id]))[0]!.row;
                  await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [op.id]);
                  undo.push(async () => void (await owner.query(`INSERT INTO "MasterLessons" SELECT * FROM jsonb_populate_record(null::"MasterLessons", $1::jsonb)`, [before])));
                }
              }
              let after: Says | null;
              const skippedBefore = row.skipped;
              try {
                after = await engineSays();
              } finally {
                // The undo, last first.
                for (const step of undo.reverse()) await step();
              }
              if (after === null) {
                // A change that leaves a förläggning unable to stand (a lesson laid on it) is refused by Generera before the engine, with its own sentence: no lunch answer to compare with.
                if (row.skipped !== undefined && row.skipped.startsWith('prepare:')) {
                  row.unasked += 1;
                  if (skippedBefore === undefined) delete row.skipped;
                }
                continue;
              }
              const engineAll = introducedOf(after, engineBefore);
              if ([...engineAll.values()].some((value) => value.includes(':'))) row.hours.introducedNarrowed += 1;
              // A change of the weeks of a lesson on one weekday can move the periods, and the engine takes a lock of the odd or the even weeks out of a period that has no week of its parity on every weekday at
              // once: a class can lose its break on ANOTHER weekday than the one the lesson is on. The judge asks the weekday of the landing (its locks are the ones it holds and reads); what the engine says of the
              // others is counted and said, and not asked of it.
              const landingDays = new Set(scenario.landings.map((landing) => landing.day));
              const engineIntroduced: Says = new Map([...engineAll].filter(([key]) => landingDays.has(Number(key.split('|')[1]))));
              const elsewhere = engineAll.size - engineIntroduced.size;
              if (elsewhere > 0) {
                crossWeekday.push(`school ${number} "${scenario.name}": the engine takes the break on another weekday too: ${show(new Map([...engineAll].filter(([key]) => !landingDays.has(Number(key.split('|')[1])))))}`);
              }
              const judgeVerdicts = await judgeIntroduced(scenario);
              if (process.env['PROBE_DEBUG'] === '1') console.log(`DEBUG judge ${scenario.name}: ${JSON.stringify(judgeVerdicts)}`);
              const judge = saysOf(judgeVerdicts, classOf, schoolWeeks);
              const worldSays = saysOf(await worldIntroduced(scenario), classOf, schoolWeeks);
              const agree = same(judge, engineIntroduced) && same(worldSays, engineIntroduced);
              row.scenarios.push({ name: scenario.name, kind: scenario.kind, engine: engineIntroduced.size, judge: judge.size, world: worldSays.size, agree });
              if (!agree) {
                fail(
                  `change "${scenario.name}" (${scenario.kind})`,
                  `${same(judge, engineIntroduced) ? '' : `judge only ${show(only(judge, engineIntroduced))}, engine only ${show(only(engineIntroduced, judge))} | `}${same(worldSays, engineIntroduced) ? '' : `world only ${show(only(worldSays, engineIntroduced))}, engine only ${show(only(engineIntroduced, worldSays))} | `}(engine says ${show(engineIntroduced)})\n  landings ${JSON.stringify(scenario.landings)}`,
                );
              }
            }
          });
        } finally {
          await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error: unknown) => console.error('sweep:', error));
        }
        rows.push(row);
        console.log(JSON.stringify(row));
      }
    } finally {
      await app.close();
    }
  } finally {
    engine.close();
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]).catch((error: unknown) => console.error('sweep:', error));
    await owner.end();
  }

  const answered = rows.filter((row) => row.skipped === undefined);
  const byKind = new Map<string, { asked: number; engineSaysNo: number; disagree: number }>();
  for (const row of answered) {
    for (const scenario of row.scenarios) {
      const kind = scenario.kind;
      const entry = byKind.get(kind) ?? { asked: 0, engineSaysNo: 0, disagree: 0 };
      entry.asked += 1;
      if (scenario.engine > 0) entry.engineSaysNo += 1;
      if (!scenario.agree) entry.disagree += 1;
      byKind.set(kind, entry);
    }
  }
  console.log(
    JSON.stringify({
      summary: true,
      schools: rows.length,
      answered: answered.length,
      skipped: rows.filter((row) => row.skipped !== undefined).map((row) => ({ school: row.school, why: row.skipped })).slice(0, 10),
      skippedCount: rows.length - answered.length,
      standingNo: answered.filter((row) => row.standing.engine > 0).length,
      changes: answered.reduce((sum, row) => sum + row.scenarios.length, 0),
      unasked: answered.reduce((sum, row) => sum + row.unasked, 0),
      schoolsWithPlacements: answered.filter((row) => Object.keys(row.placements).length > 0).length,
      placements: answered.reduce<Record<string, number>>((all, row) => {
        for (const [state, count] of Object.entries(row.placements)) all[state] = (all[state] ?? 0) + (count ?? 0);
        return all;
      }, {}),
      byKind: Object.fromEntries(byKind),
      hours: {
        schoolsWithNarrowedCells: answered.filter((row) => row.hours.narrowed > 0).length,
        schoolsWithAlone: answered.filter((row) => row.hours.alone > 0).length,
        aloneCells: answered.reduce((sum, row) => sum + row.hours.alone, 0),
        silencedCells: answered.reduce((sum, row) => sum + row.hours.silenced, 0),
        changesIntroducingNarrowed: answered.reduce((sum, row) => sum + row.hours.introducedNarrowed, 0),
      },
      disagree: failures.length,
      crossWeekday: crossWeekday.length,
    }),
  );
  for (const line of crossWeekday.slice(0, 20)) console.log(line);
  for (const failure of failures.slice(0, 20)) console.error(failure);
  // A probe that skips its schools proves nothing: nearly every school must have been asked of all three.
  assert.ok(answered.length >= rows.length * 0.9, `only ${answered.length} of ${rows.length} schools were answered (${rows.find((row) => row.skipped !== undefined)?.skipped ?? ''})`);
  assert.equal(failures.length, 0, `${failures.length} places where the judge, the world in memory and the engine do not say the same of the lunch`);
  console.log('lunch-datum probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
