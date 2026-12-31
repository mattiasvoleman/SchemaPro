/**
 * "FÅR PUBLICERAS": the named checks an admin sees before a publish.
 *
 * Each check reports what it found as a GateFinding; the school's policy
 * (PublicationSettings, migration 20261011090000) decides whether a finding
 * WARNs or REFUSEs. Every column defaults to WARN, and a WARN refuses
 * nothing — it asks for a deliberate "Publicera ändå" (acknowledgeWarnings) —
 * so a school that never opens the settings is refused nothing it can do
 * today. Some checks never follow the policy: PUB_CALENDAR_REFUSED is a
 * refusal the database already made in the dry run (fixed REFUSE),
 * PUB_EXTRA_LESSONS asks for the deliberate "Publicera ändå" and has no
 * column (fixed WARN), and the INFO findings (nothing to publish, a range that replaces another cleanly,
 * a parallel block split by hand) are information and ask for nothing.
 *
 * PURE. The service collects the findings; this file settles them.
 */

export const GATE_CODES = [
  'PUB_CALENDAR_REFUSED',
  'PUB_CLASHES',
  // Förläggningar that meet a lesson Generera keeps (L2e): Generera refuses while one stands. Information: no column, and nothing is asked.
  'PUB_PLACEMENT_CLASHES',
  // A lesson parked by hand keeps the rows it was published with, and the judge, the database's rule and the materialising read placed lessons only: what is laid on their time is a
  // second row in the calendar (parked-clashes.ts). Read on the rows as the publication would leave them.
  'PUB_PARKED_CLASHES',
  // A pass moved for its day stays where it was put while the grundschema goes on: what the publication lays, or has been laid since, on its time (moved-clashes.ts). Read on the rows as the
  // publication would leave them.
  'PUB_MOVED_CLASHES',
  'PUB_OTHER_SCHOOL',
  'PUB_PARKED',
  'PUB_UNPLACED',
  'PUB_UNSTAFFED',
  'PUB_NO_TEACHER',
  'PUB_NO_ROOM',
  'PUB_STAFFING_REFUSE',
  'PUB_TIMPLAN',
  'PUB_EXTRA_LESSONS',
  'PUB_SHARED_OVER',
  'PUB_BLOCK_SPLIT',
  'PUB_EXEMPTIONS',
  'PUB_EMPTY_HALF',
  'PUB_DEVIATIONS',
  'PUB_LUNCH_BREAK',
  'PUB_RAST',
  'PUB_DAY_CAP',
  'PUB_RAST_BEFORE',
  'PUB_DISTRIBUTION',
  'PUB_TEACHER_DAY',
  'PUB_RANGE_OVERLAP',
  'PUB_RANGE_GAP',
  'PUB_WEEK_SPLIT',
  'PUB_DAY_OPS_LOST',
  'PUB_ROWS_KEPT',
  'PUB_FROM_IN_PAST',
  'PUB_LUNCH_NOT_SET',
  'PUB_NOTHING_TO_PUBLISH',
] as const;
export type GateCode = (typeof GATE_CODES)[number];

export type GateMode = 'WARN' | 'REFUSE';
export type GateSeverity = 'INFO' | 'WARN' | 'REFUSE';

/** The policy columns, as PublicationSettings names them. */
export interface GatePolicy {
  gateClashes: GateMode;
  gateParked: GateMode;
  gateUnplaced: GateMode;
  gateUnstaffed: GateMode;
  gateMissingTeacher: GateMode;
  gateMissingRoom: GateMode;
  gateStaffing: GateMode;
  gateTimplan: GateMode;
  gateOverlap: GateMode;
  gatePast: GateMode;
  gateLunch: GateMode;
  gateWeekSplit: GateMode;
  gateGap: GateMode;
  gateDayOpsLost: GateMode;
  gateEmptyHalf: GateMode;
  gateOtherSchool: GateMode;
  gateDeviations: GateMode;
  gateLunchBreak: GateMode;
}

export const GATE_POLICY_KEYS = [
  'gateClashes',
  'gateParked',
  'gateUnplaced',
  'gateUnstaffed',
  'gateMissingTeacher',
  'gateMissingRoom',
  'gateStaffing',
  'gateTimplan',
  'gateOverlap',
  'gatePast',
  'gateLunch',
  'gateWeekSplit',
  'gateGap',
  'gateDayOpsLost',
  'gateEmptyHalf',
  'gateOtherSchool',
  'gateDeviations',
  'gateLunchBreak',
] as const satisfies readonly (keyof GatePolicy)[];

/** No row: every check WARNs. */
export const DEFAULT_GATE_POLICY: GatePolicy = Object.fromEntries(
  GATE_POLICY_KEYS.map((key) => [key, 'WARN']),
) as unknown as GatePolicy;

/** Which policy column a check follows; null = never the policy's to decide. */
export const GATE_COLUMN: Record<GateCode, keyof GatePolicy | null> = {
  PUB_CALENDAR_REFUSED: null,
  PUB_CLASHES: 'gateClashes',
  PUB_PLACEMENT_CLASHES: null,
  // A double booking like any other, though only the calendar holds it: it follows the school's choice for clashes.
  PUB_PARKED_CLASHES: 'gateClashes',
  PUB_MOVED_CLASHES: 'gateClashes',
  // Delade lokaler och lärare: a lesson that meets another school of the
  // huvudman. A column of its own: the school may stop on its own clashes
  // and only be warned about a timetable it cannot change itself.
  PUB_OTHER_SCHOOL: 'gateOtherSchool',
  PUB_PARKED: 'gateParked',
  PUB_UNPLACED: 'gateUnplaced',
  PUB_UNSTAFFED: 'gateUnstaffed',
  PUB_NO_TEACHER: 'gateMissingTeacher',
  PUB_NO_ROOM: 'gateMissingRoom',
  PUB_STAFFING_REFUSE: 'gateStaffing',
  PUB_TIMPLAN: 'gateTimplan',
  // A post with more lessons in some week than it gives, beside a lesson that runs other weeks than the post: warned always, stopped never. A column to stop on it would be a migration.
  PUB_EXTRA_LESSONS: null,
  // A class with more lessons than its post gives through a lesson it shares with another class (samläsning): said, never asked about, as the check before a run says it.
  PUB_SHARED_OVER: null,
  // A parallel block the school split by hand (Block i schemat): named, never
  // asked about — the board warned when it was split.
  PUB_BLOCK_SPLIT: null,
  // Undantag med flit: lessons an administrator let stand outside the ramtid or over the class's meal, by name. Said with their number, never asked about:
  // the question was put to the administrator when each was given.
  PUB_EXEMPTIONS: null,
  // A half of a class with lessons and no pupils (Halvklasser): its lessons
  // would reach nobody's week.
  PUB_EMPTY_HALF: 'gateEmptyHalf',
  // Bästa möjliga schema: the timetable the grundschema holds was applied from
  // a candidate whose rules gave way, accepted by an administrator, and no
  // publication has followed. A column of its own: a school may stop a publish
  // on a clash and only be reminded of a deviation it accepted itself, or the
  // other way round.
  PUB_DEVIATIONS: 'gateDeviations',
  // A class with no lunch break on a weekday in the week that is published, every lesson counted: not only the ones Generera keeps (lunch-break.ts). Its own column, beside gateLunch,
  // which asks whether the school has a lunch rule at all.
  PUB_LUNCH_BREAK: 'gateLunchBreak',
  // Lessons on a rast, days over Max lektioner per dag, and days with no lesson before a rast that asks for one: they follow the lunch break's choice, being the other things the school's day
  // must hold (no column of their own).
  PUB_RAST: 'gateLunchBreak',
  PUB_DAY_CAP: 'gateLunchBreak',
  PUB_RAST_BEFORE: 'gateLunchBreak',
  // Ämnesfördelningen and lärarens dag (L2d): Generera holds them, all but the stretch in a row, which it only tries to keep and only where the run asks it to; a hand edit is warned.
  // So a publication names what stands against them. Information: no column, and nothing is asked.
  PUB_DISTRIBUTION: null,
  PUB_TEACHER_DAY: null,
  PUB_RANGE_OVERLAP: 'gateOverlap',
  PUB_RANGE_GAP: 'gateGap',
  PUB_WEEK_SPLIT: 'gateWeekSplit',
  PUB_DAY_OPS_LOST: 'gateDayOpsLost',
  // A row that may not be taken (cancelled, begun, with attendance) stays with its participants on the time of a lesson made again: said, never asked about.
  PUB_ROWS_KEPT: null,
  PUB_FROM_IN_PAST: 'gatePast',
  PUB_LUNCH_NOT_SET: 'gateLunch',
  PUB_NOTHING_TO_PUBLISH: null,
};

/** The checks with no column that are not information. */
const FIXED_SEVERITY: Partial<Record<GateCode, GateSeverity>> = { PUB_CALENDAR_REFUSED: 'REFUSE', PUB_EXTRA_LESSONS: 'WARN' };

/** One thing a check names: a lesson, a requirement, a teacher, a date range. */
export interface GateEntry {
  /** What the admin reads: "Matematik · 7B, mån 08:00", never a pupil. */
  label: string;
  masterLessonId?: string;
  /** The class or group the entry is about: the page links it to that group's week on the board. */
  groupId?: string;
  requirementId?: string;
  teacherId?: string;
  /** The entry is read from the teacher's post (TeacherEmployments, HR): showing it is a read of theirs, recorded as EMPLOYMENT. */
  post?: true;
  /** An entry read from the post, said without the teacher: what a reader without HR-läs is given (gatesFor). Stored with the publication, and never handed out. */
  unnamed?: string;
  calendarLessonId?: string;
  from?: string;
  to?: string;
}

export interface GateFinding {
  code: GateCode;
  count: number;
  entries?: GateEntry[];
  params?: Record<string, string | number>;
  /** Information only: shown, never asked about. */
  info?: boolean;
}

export interface GateItem {
  code: GateCode;
  severity: GateSeverity;
  count: number;
  /** At most MAX_GATE_ENTRIES; `count` says how many there were. */
  items: GateEntry[];
  params: Record<string, string | number>;
}

export const MAX_GATE_ENTRIES = 20;

const ORDER = new Map<GateCode, number>(GATE_CODES.map((code, index) => [code, index]));
const SEVERITY_ORDER: Record<GateSeverity, number> = { REFUSE: 0, WARN: 1, INFO: 2 };

/**
 * The findings, settled by the policy: REFUSE first, then WARN, then INFO,
 * each in GATE_CODES order. A finding with nothing in it (count 0) is
 * dropped — a check that found nothing has nothing to say.
 */
export function settleGates(findings: readonly GateFinding[], policy: GatePolicy): GateItem[] {
  const items: GateItem[] = [];
  for (const finding of findings) {
    if (finding.count <= 0) continue;
    const column = GATE_COLUMN[finding.code];
    const severity: GateSeverity = finding.info ? 'INFO' : column === null ? (FIXED_SEVERITY[finding.code] ?? 'INFO') : policy[column];
    items.push({
      code: finding.code,
      severity,
      count: finding.count,
      items: (finding.entries ?? []).slice(0, MAX_GATE_ENTRIES),
      params: finding.params ?? {},
    });
  }
  return items.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      (ORDER.get(a.code) ?? 0) - (ORDER.get(b.code) ?? 0),
  );
}

/**
 * The list as this reader is given it. A line read from a teacher's post says that the teacher has a limit on their days or on teaching in a row, so it names the teacher only to a
 * reader with HR-läs (hr-visibility.ts readsHr); the others get the sentence without name, id or weekday, as the generator's notes are given (work-days.ts), after the named lines so
 * that the place in the list says nothing of whose it is. The names are kept in the publication's row, so this is asked at every answer: a preview, a publication and the history.
 */
export function gatesFor(gates: readonly GateItem[], showsHr: boolean): GateItem[] {
  return gates.map((gate) => {
    const items = gate.items.map(({ unnamed, ...entry }): GateEntry => (showsHr || !entry.post ? entry : { label: unnamed ?? '', post: true }));
    return { ...gate, items: showsHr ? items : [...items.filter((entry) => !entry.post), ...items.filter((entry) => entry.post)] };
  });
}

export interface GateVerdict {
  refused: boolean;
  /** At least one WARN: publishing needs acknowledgeWarnings. */
  needsAcknowledgement: boolean;
}

export function gateVerdict(items: readonly GateItem[]): GateVerdict {
  return {
    refused: items.some((item) => item.severity === 'REFUSE'),
    needsAcknowledgement: items.some((item) => item.severity === 'WARN'),
  };
}

/** Whether the school has set any check to REFUSE: the legacy publish asks only then. */
export function refusesAnything(policy: GatePolicy): boolean {
  return GATE_POLICY_KEYS.some((key) => policy[key] === 'REFUSE');
}
