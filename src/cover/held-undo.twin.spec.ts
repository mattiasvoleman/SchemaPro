import { coTeacherOf, rowsAfter, rowsOfLesson as rowsOf, teacherFollow, type LessonTeachers, type TeacherRow } from '../calendar/lesson-teacher-rows';
import { mergeRemoved, parseRemoved, staleVikarie, vikarieLeaving, withNamers, type RemovedTeacher } from './cover-decisions';
import { planHeldUndo } from './held-undo';
import { undoInputs, type UndoneDecision } from './undo-inputs';
import { planUnkeptUndo } from './unkept-undo';

/**
 * A PASS AND ITS TWIN. The twin gets no decisions: it follows its lesson as a publication writes it. The pass goes through the same changes of the lesson while it is given decisions,
 * cancelled, reinstated and undone in a random order. With everything undone and reinstated at the end, the two have the same teachers. A vikarie who falls ill and is replaced,
 * or whose pair is decided as something else, is one of the steps.
 *
 * A PASS THAT BEGINS is measured against the rules from before passes kept their teachers (mainUndo below, and nothing kept), taken through the same steps.
 *
 * What the services do around the pure parts (decideInTransaction, assignInTransaction, the avbokning, the undo) is played here, without a database.
 */

type Kind = 'SUBSTITUTE' | 'CANCELLED' | 'SUPERVISED_STUDY' | 'CO_TEACHER';
type Lesson = { teacherId: string | null; coTeacherId: string | null };
let serial = 0;
interface Decision {
  id: string;
  absent: string;
  kind: Kind;
  /** As the column holds it. */
  removed: RemovedTeacher[];
  substitute: string | null;
  at: number;
}
interface Pass {
  /** 'before': no teachers kept, nothing followed at a release, and the undo as it was. */
  rules: 'now' | 'before';
  lesson: Lesson;
  rows: TeacherRow[];
  cancelled: 'TEACHER' | 'MANUAL' | null;
  kept: Lesson | null;
  decisions: Decision[];
  clock: number;
  /** A vikarie has been replaced, and the pair of one who is away decided as something else: counted, so that the sequences keep taking those steps. */
  chain: boolean;
  redecided?: boolean;
  /** The pass has begun or has a register: no publication and no release writes it. */
  held?: boolean;
  /** Its lesson has once changed while the pass did not follow. */
  missed?: boolean;
}

/** One thing done to a pass, the same whoever it is done to. */
type Step =
  | { do: 'teach'; lesson: Lesson }
  /** `from`: whose row the vikarie takes, every row (the old page), or none: the pair is open and nobody stands in its stead any more. `away`: who else is absent. */
  | { do: 'substitute'; absent: string; standIn: string; from: string | 'all' | 'none'; away: string[] }
  | { do: 'leftTo'; absent: string; kind: 'SUPERVISED_STUDY' | 'CO_TEACHER' }
  | { do: 'cancelFor'; absent: string }
  /** The pair of a vikarie who is away, decided as something else than a new vikarie. */
  | { do: 'redecide'; absent: string; kind: 'SUPERVISED_STUDY' | 'CO_TEACHER' | 'CANCELLED' }
  | { do: 'cancel'; away: string[] }
  | { do: 'reinstate' }
  | { do: 'undo' };

const PEOPLE = ['A', 'B', 'C', 'D', 'V', 'W'];

function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    below: (n: number) => Math.floor(next() * n),
    of: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}
type Random = ReturnType<typeof random>;

const follows = (pass: Pass) => pass.cancelled === null && !pass.rows.some((row) => row.role === 'SUBSTITUTE');
const onRows = (pass: Pass, teacherId: string) => pass.rows.some((row) => row.teacherId === teacherId);
/** A vikarie's pair is open again with nobody on the pass in the absent teacher's stead: the decision's vikarie has left it, and no other vikarie who is there stands on it. */
const emptied = (pass: Pass, decision: Decision) =>
  decision.kind === 'SUBSTITUTE' &&
  !onRows(pass, decision.absent) &&
  !pass.rows.some((row) => row.role === 'SUBSTITUTE' && (row.teacherId === decision.substitute || !pass.decisions.some((other) => other.absent === row.teacherId)));
const keptOff = (pass: Pass) => new Set(pass.decisions.filter((d) => !onRows(pass, d.absent)).map((d) => d.absent));
const asKept = (lesson: LessonTeachers) => ({ teacherId: lesson.teacherId, coTeacherId: coTeacherOf(lesson) ?? null });
const shown = (rows: readonly TeacherRow[]) => rows.map((row) => `${row.teacherId}:${row.role[0]}`).sort().join(' ') || '-';
const entry = (row: TeacherRow): RemovedTeacher => ({ teacherId: row.teacherId, role: row.role as RemovedTeacher['role'] });

function passOf(lesson: Lesson, rules: Pass['rules']): Pass {
  return { rules, lesson, rows: rowsOf(lesson), cancelled: null, kept: null, decisions: [], clock: 0, chain: false };
}

/** A following written on the pass. */
function follow(pass: Pass, before: LessonTeachers, after: LessonTeachers) {
  pass.rows = rowsAfter(pass.rows, teacherFollow(pass.rows, before, after, keptOff(pass)));
}

/** rememberLessonTeachers: asked before the pass is locked. */
function remember(pass: Pass) {
  if (pass.rules === 'now' && follows(pass)) pass.kept = asKept(pass.lesson);
}

/** followReleasedPasses. */
function release(pass: Pass) {
  if (!follows(pass) || !pass.kept) return;
  // A pass that has begun keeps its teachers; what it kept is forgotten all the same.
  if (!pass.held) follow(pass, pass.kept, pass.lesson);
  pass.kept = null;
}

/** writeDecision: a decision of the same absence is replaced in place, keeping what it already removed. */
function decide(pass: Pass, absent: string, kind: Kind, removed: RemovedTeacher[], substitute: string | null) {
  const existing = pass.decisions.find((d) => d.absent === absent);
  const merged = mergeRemoved(existing?.removed ?? [], removed);
  const row: Decision = { id: existing?.id ?? `d${++serial}`, absent, kind, removed: parseRemoved(JSON.parse(JSON.stringify(merged))), substitute, at: ++pass.clock };
  if (existing) pass.decisions[pass.decisions.indexOf(existing)] = row;
  else pass.decisions.push(row);
}

/** The decisions as the services read them, before they write any. */
const namers = (pass: Pass) => pass.decisions.map((d) => ({ id: d.id, substituteId: d.substitute }));
const asRead = (d: Decision) => ({ id: d.id, decision: d.kind, substituteId: d.substitute });

/** assignInTransaction and recordAssignment. */
function giveSubstitute(pass: Pass, absent: string, substitute: string, leaving: TeacherRow[], alsoAway: readonly string[]) {
  if (leaving.some((row) => row.role === 'SUBSTITUTE')) pass.chain = true;
  remember(pass);
  pass.rows = [...pass.rows.filter((row) => !leaving.includes(row)), { teacherId: substitute, role: 'SUBSTITUTE' }];
  const read = namers(pass);
  const away = new Set([absent, ...alsoAway]);
  const leavers = leaving.filter((row) => away.has(row.teacherId)).map((row) => row.teacherId).sort();
  if (!leavers.includes(absent)) leavers.unshift(absent);
  for (const absentTeacher of leavers) {
    const own = leaving.filter((row) => row.teacherId === absentTeacher).map((row) => withNamers(entry(row), read));
    const attributed = absentTeacher === leavers[0] ? leaving.filter((row) => !away.has(row.teacherId) && row.role !== 'SUBSTITUTE') : [];
    decide(pass, absentTeacher, 'SUBSTITUTE', mergeRemoved(own, attributed.map(entry)), substitute);
  }
  for (const gone of leaving.filter((row) => row.role === 'SUBSTITUTE')) {
    for (const d of pass.decisions) if (d.substitute === gone.teacherId && !leavers.includes(d.absent)) d.substitute = substitute;
  }
}

/** Whom the undo of a pass put on and took off before teachers were kept: the decisions of undoInTransaction on 56fd7e47e, its notices and clashes left out. */
function mainUndo(staying: readonly TeacherRow[], decision: Decision, others: readonly Decision[], nowTeach: Lesson): { put: RemovedTeacher[]; leaving: string[] } {
  const onLesson = new Set(staying.map((t) => t.teacherId));
  const taken = new Set(staying.map((t) => t.role));
  const put: RemovedTeacher[] = [];
  const promoted: string[] = [];
  const awayElsewhere = new Set(others.filter((d) => !onLesson.has(d.absent)).map((d) => d.absent));
  for (const row of decision.removed) {
    const lessonRole = row.role === 'LEAD' || row.role === 'ASSISTANT';
    const has = lessonRole ? (row.role === 'LEAD' ? nowTeach.teacherId : nowTeach.coTeacherId) : row.teacherId;
    const current = has !== null && awayElsewhere.has(has) ? null : has;
    const roleTaken = (row.role === 'LEAD' || row.role === 'ASSISTANT') && taken.has(row.role);
    if (row.role === 'LEAD' && current !== null && !taken.has('LEAD') && staying.some((t) => t.teacherId === current && t.role === 'ASSISTANT')) {
      promoted.push(current);
      put.push({ teacherId: current, role: 'LEAD' });
      taken.add('LEAD');
      continue;
    }
    if (current === null || onLesson.has(current) || roleTaken) continue;
    put.push({ teacherId: current, role: row.role });
    onLesson.add(current);
    taken.add(row.role);
  }
  const absentId = decision.absent;
  const otherRole =
    onLesson.has(absentId) || !decision.removed.some((row) => row.teacherId === absentId)
      ? null
      : nowTeach.teacherId === absentId
        ? ('LEAD' as const)
        : nowTeach.coTeacherId === absentId
          ? ('ASSISTANT' as const)
          : null;
  const putOtherRole = (role: 'LEAD' | 'ASSISTANT', leaving: readonly string[] = []) => {
    if (put.some((row) => row.role === role) || staying.some((t) => t.role === role && !leaving.includes(t.teacherId))) return;
    put.push({ teacherId: absentId, role });
    onLesson.add(absentId);
  };
  if (otherRole === 'LEAD') putOtherRole('LEAD');
  const coHolds = decision.kind === 'CO_TEACHER' || decision.kind === 'SUPERVISED_STUDY';
  const ledAgain =
    decision.removed.some((row) => row.role === 'LEAD') &&
    (staying.some((t) => t.role === 'LEAD') || put.some((row) => row.role === 'LEAD')) &&
    !others.some((d) => d.removed.some((row) => row.role === 'LEAD'));
  const stale = coHolds && ledAgain ? staying.filter((t) => t.role === 'ASSISTANT' && t.teacherId !== nowTeach.coTeacherId).map((t) => t.teacherId) : [];
  const leaving = [...new Set([...promoted, ...stale])];
  if (otherRole === 'ASSISTANT') putOtherRole('ASSISTANT', leaving);
  return { put, leaving };
}

/** "Ångra" of the newest decision: by what the pass kept (held-undo.ts), or else as a pass that keeps nothing (unkept-undo.ts, or before: mainUndo). */
function undoNewest(pass: Pass) {
  const decision = [...pass.decisions].sort((a, b) => b.at - a.at)[0]!;
  const others = pass.decisions.filter((d) => d !== decision);
  // The rules from before noted nothing on a vikarie's row.
  const stored = (d: Decision): UndoneDecision => ({
    id: d.id,
    decision: d.kind,
    absentTeacherId: d.absent,
    substituteId: d.substitute,
    removedTeachers: pass.rules === 'now' ? d.removed : d.removed.map(({ teacherId, role }) => ({ teacherId, role })),
  });
  const inputs = undoInputs({ decision: stored(decision), decisions: pass.decisions.map(stored), teachers: pass.rows });
  for (const d of others) if (inputs.movedBack.includes(d.id)) d.substitute = decision.absent;
  const reinstates = decision.kind === 'CANCELLED' && pass.cancelled === 'TEACHER';
  if (pass.kept) {
    const plan = planHeldUndo({ ...inputs.held, kept: pass.kept, now: pass.lesson, staysCancelled: pass.cancelled !== null && !reinstates, gone: new Set(), held: pass.held === true });
    if (reinstates) pass.cancelled = null;
    pass.rows = [...pass.rows.filter((row) => !plan.off.includes(row.teacherId)), ...plan.on];
    if (plan.released) pass.kept = null;
    else if (plan.kept) pass.kept = asKept(plan.kept);
  } else {
    const staying = [...inputs.staying];
    const plan = pass.rules === 'before' ? mainUndo(staying, decision, others, pass.lesson) : planUnkeptUndo({ ...inputs.unkept, gone: new Set(), now: pass.lesson, held: inputs.unkept.lastDecision && pass.held === true });
    const hadSubstitute = pass.rows.some((row) => row.role === 'SUBSTITUTE');
    if (reinstates) pass.cancelled = null;
    pass.rows = staying;
    if (plan.put.some((row) => row.role === 'SUBSTITUTE') && !hadSubstitute) remember(pass);
    // mainUndo takes off co-teachers alone, the rules of now whoever they name.
    pass.rows = [...pass.rows.filter((row) => !((pass.rules === 'now' || row.role === 'ASSISTANT') && plan.leaving.includes(row.teacherId))), ...plan.put];
  }
  pass.decisions = others;
}

/** The pairs a decision can be taken on: on the pass with no decision, or with one whose cancellation has been reinstated. */
const openRow = (pass: Pass, teacherId: string) =>
  pass.cancelled === null ? pass.rows.find((row) => row.teacherId === teacherId && !pass.decisions.some((d) => d.absent === teacherId && d.kind !== 'CANCELLED')) : undefined;

/** One step taken on a pass; false when this pass cannot take it (the two no longer look alike). */
function take(pass: Pass, step: Step): boolean {
  switch (step.do) {
    case 'teach': {
      const before = pass.lesson;
      pass.lesson = step.lesson;
      // A publication writes a pass that follows, never a locked one, and nothing that has begun.
      if (follows(pass) && !pass.held) follow(pass, before, step.lesson);
      else pass.missed = true;
      return true;
    }
    case 'substitute': {
      const leaving = step.from === 'all' ? [...pass.rows] : pass.rows.filter((row) => row.teacherId === step.from);
      const open = step.from === 'none' ? pass.decisions.some((d) => d.absent === step.absent && emptied(pass, d)) : leaving.length > 0;
      if (pass.cancelled !== null || !open || onRows(pass, step.standIn)) return false;
      giveSubstitute(pass, step.absent, step.standIn, leaving, step.away);
      return true;
    }
    case 'leftTo': {
      const row = openRow(pass, step.absent);
      if (!row || (step.kind === 'CO_TEACHER' && pass.rows.length < 2)) return false;
      pass.rows = pass.rows.filter((x) => x !== row);
      decide(pass, step.absent, step.kind, [withNamers(entry(row), namers(pass))], null);
      if (row.role === 'SUBSTITUTE') release(pass);
      return true;
    }
    case 'redecide': {
      const gave = pass.decisions.find((d) => d.absent === step.absent && d.kind === 'SUBSTITUTE');
      const open = gave && (staleVikarie(asRead(gave), pass.rows, step.absent) !== null || emptied(pass, gave));
      // A medlärare holds the day only when somebody else is on the pass.
      if (!gave || !open || pass.cancelled !== null || (step.kind === 'CO_TEACHER' && pass.rows.every((row) => row.teacherId === gave.substitute))) return false;
      const leaving = vikarieLeaving(asRead(gave), namers(pass), pass.rows, step.absent);
      if (step.kind === 'CANCELLED') {
        remember(pass);
        pass.cancelled = 'TEACHER';
      }
      pass.rows = pass.rows.filter((row) => !(row.teacherId === leaving && row.role === 'SUBSTITUTE'));
      decide(pass, step.absent, step.kind, [], null);
      pass.redecided = true;
      if (leaving !== null && step.kind !== 'CANCELLED') release(pass);
      return true;
    }
    case 'cancelFor': {
      if (!openRow(pass, step.absent)) return false;
      remember(pass);
      pass.cancelled = 'TEACHER';
      decide(pass, step.absent, 'CANCELLED', [], null);
      return true;
    }
    case 'cancel': {
      if (pass.cancelled !== null) return false;
      remember(pass);
      pass.cancelled = 'MANUAL';
      for (const teacherId of step.away) if (onRows(pass, teacherId)) decide(pass, teacherId, 'CANCELLED', [], null);
      return true;
    }
    case 'reinstate': {
      if (pass.cancelled === null) return false;
      pass.cancelled = null;
      release(pass);
      return true;
    }
    case 'undo': {
      if (pass.decisions.length === 0) return false;
      undoNewest(pass);
      return true;
    }
  }
}

/** A step this pass can take now, drawn; null when the draw was not possible. */
function draw(pass: Pass, r: Random): Step | null {
  // Whom a decision names as absent is not asked to stand in.
  const free = PEOPLE.filter((teacherId) => !onRows(pass, teacherId) && !pass.decisions.some((d) => d.absent === teacherId));
  const open = pass.rows.filter((row) => openRow(pass, row.teacherId));
  const vikarie = (absent: string, from: string | 'all' | 'none', away: string[]): Step | null => {
    const able = free.filter((teacherId) => teacherId !== absent);
    return able.length === 0 ? null : { do: 'substitute', absent, standIn: r.of(able), from, away };
  };
  switch (r.below(10)) {
    case 9: {
      const stale = pass.decisions.filter((d) => d.kind === 'SUBSTITUTE' && !onRows(pass, d.absent) && (emptied(pass, d) || pass.rows.some((row) => row.teacherId === d.substitute && row.role === 'SUBSTITUTE')));
      if (pass.cancelled !== null || stale.length === 0) return null;
      const d = r.of(stale);
      const beside = pass.rows.some((row) => row.teacherId !== d.substitute);
      return { do: 'redecide', absent: d.absent, kind: r.of(beside ? (['SUPERVISED_STUDY', 'CO_TEACHER', 'CANCELLED'] as const) : (['SUPERVISED_STUDY', 'CANCELLED'] as const)) };
    }
    case 0: {
      if (open.length === 0) return null;
      const { teacherId } = r.of(open);
      return vikarie(teacherId, teacherId, []);
    }
    case 1: {
      // The vikarie is away themself, so the first pair is open again: the new one takes their row.
      const stale = pass.decisions.filter((d) => d.kind === 'SUBSTITUTE' && !onRows(pass, d.absent) && pass.rows.some((row) => row.teacherId === d.substitute && row.role === 'SUBSTITUTE'));
      // Or the vikarie has left the pass altogether, and the pair is given a new one.
      const left = pass.decisions.filter((d) => emptied(pass, d));
      if (pass.cancelled !== null || stale.length + left.length === 0) return null;
      if (left.length > 0 && (stale.length === 0 || r.chance(0.5))) return vikarie(r.of(left).absent, 'none', []);
      const d = r.of(stale);
      return vikarie(d.absent, d.substitute!, [d.substitute!]);
    }
    case 2: {
      if (open.length === 0 || !r.chance(0.4)) return null;
      const { teacherId } = r.of(open);
      // The old page puts one vikarie for everybody; whoever has a decision on the pass is away, and so gets their own of it.
      return vikarie(teacherId, 'all', pass.decisions.map((d) => d.absent));
    }
    case 3:
      return open.length === 0 ? null : { do: 'cancelFor', absent: r.of(open).teacherId };
    case 4: {
      if (open.length === 0) return null;
      const { teacherId } = r.of(open);
      return { do: 'leftTo', absent: teacherId, kind: pass.rows.length > 1 && r.chance(0.5) ? 'CO_TEACHER' : 'SUPERVISED_STUDY' };
    }
    case 5:
      return pass.cancelled !== null ? null : { do: 'cancel', away: pass.rows.filter(() => r.chance(0.3)).map((row) => row.teacherId) };
    case 6:
      return pass.cancelled === null ? null : { do: 'reinstate' };
    default:
      return pass.decisions.length === 0 ? null : { do: 'undo' };
  }
}

function changeOfLesson(r: Random, lesson: Lesson): Lesson {
  const someone = () => r.of(PEOPLE.slice(0, 4));
  if (r.chance(0.2) && lesson.coTeacherId !== null) return { teacherId: lesson.coTeacherId, coTeacherId: lesson.teacherId };
  if (r.chance(0.4)) return { ...lesson, teacherId: r.chance(0.08) ? null : someone() };
  return { ...lesson, coTeacherId: r.chance(0.4) ? null : someone() };
}

const said = (step: Step): string => {
  switch (step.do) {
    case 'teach':
      return `lektionen ${shown(rowsOf(step.lesson))}`;
    case 'substitute':
      return `vikarie ${step.standIn} för ${step.absent}${step.from === 'all' ? ' (alla går)' : step.from === step.absent || step.from === 'none' ? '' : ` (tar ${step.from}s plats)`}`;
    case 'leftTo':
      return `${step.kind === 'CO_TEACHER' ? 'medläraren håller' : 'självstudier'} för ${step.absent}`;
    case 'cancelFor':
      return `ställs in för ${step.absent}`;
    case 'redecide':
      return `${step.kind} för ${step.absent} medan vikarien är borta`;
    case 'cancel':
      return `avbokas${step.away.length ? ` (${step.away.join(', ')} borta)` : ''}`;
    case 'reinstate':
      return 'återställs';
    case 'undo':
      return 'ångra';
  }
};

interface Played {
  /** The pass and its twin once everything is undone and reinstated. */
  now: string;
  twin: string;
  /** A vikarie has been replaced; the pair of an away vikarie has been decided as something else. */
  chain: boolean;
  redecided: boolean;
  log: string;
}

function play(seed: number): Played {
  const r = random(seed);
  const lesson: Lesson = { teacherId: r.of(PEOPLE.slice(0, 4)), coTeacherId: r.chance(0.5) ? r.of(PEOPLE.slice(0, 4)) : null };
  if (coTeacherOf(lesson) === null) lesson.coTeacherId = null;
  const pass = passOf(lesson, 'now');
  let twin = rowsOf(lesson);
  const log = [`  lektionen ${shown(pass.rows)}`];
  const step = (next: Step) => {
    if (next.do === 'teach') twin = rowsAfter(twin, teacherFollow(twin, pass.lesson, next.lesson, new Set<string>()));
    expect(take(pass, next)).toBe(true);
    log.push(`  ${said(next)} -> ${shown(pass.rows)}${pass.cancelled ? ' (inställt)' : ''}`);
  };
  const steps = 2 + r.below(9);
  for (let done = 0; done < steps; done++) {
    if (r.chance(0.3)) step({ do: 'teach', lesson: changeOfLesson(r, pass.lesson) });
    else {
      const next = draw(pass, r);
      if (next) step(next);
    }
  }
  while (pass.decisions.length > 0) {
    step({ do: 'undo' });
    if (r.chance(0.2)) step({ do: 'teach', lesson: changeOfLesson(r, pass.lesson) });
  }
  if (pass.cancelled !== null) step({ do: 'reinstate' });
  return { now: shown(pass.rows), twin: shown(twin), chain: pass.chain, redecided: pass.redecided === true, log: log.join('\n') };
}

const EVERY_LESSON: Lesson[] = ['A', 'B', 'C', null].flatMap((teacherId) => ['A', 'B', 'C', null].map((coTeacherId) => ({ teacherId, coTeacherId })));

/** Every step a pass can take. One vikarie for a place is enough beside the lesson's three. */
function steps(pass: Pass): Step[] {
  const free = ['A', 'B', 'C', 'V'].filter((teacherId) => !onRows(pass, teacherId) && !pass.decisions.some((d) => d.absent === teacherId));
  const open = pass.rows.filter((row) => openRow(pass, row.teacherId)).map((row) => row.teacherId);
  const away = pass.decisions.map((d) => d.absent);
  const out: Step[] = EVERY_LESSON.filter((lesson) => lesson.teacherId !== pass.lesson.teacherId || lesson.coTeacherId !== pass.lesson.coTeacherId).map((lesson) => ({ do: 'teach', lesson }));
  for (const absent of open) {
    for (const standIn of free.filter((teacherId) => teacherId !== absent)) {
      out.push({ do: 'substitute', absent, standIn, from: absent, away: [] }, { do: 'substitute', absent, standIn, from: 'all', away });
    }
    out.push({ do: 'cancelFor', absent }, { do: 'leftTo', absent, kind: 'SUPERVISED_STUDY' });
    if (pass.rows.length > 1) out.push({ do: 'leftTo', absent, kind: 'CO_TEACHER' });
  }
  if (pass.cancelled === null) {
    for (const d of pass.decisions) {
      if (d.kind !== 'SUBSTITUTE' || onRows(pass, d.absent)) continue;
      const stand = pass.rows.find((row) => row.role === 'SUBSTITUTE' && row.teacherId === d.substitute);
      if (!stand && !emptied(pass, d)) continue;
      for (const standIn of free.filter((teacherId) => teacherId !== d.absent)) {
        out.push(stand ? { do: 'substitute', absent: d.absent, standIn, from: stand.teacherId, away: [stand.teacherId] } : { do: 'substitute', absent: d.absent, standIn, from: 'none', away: [] });
      }
      out.push({ do: 'redecide', absent: d.absent, kind: 'SUPERVISED_STUDY' }, { do: 'redecide', absent: d.absent, kind: 'CANCELLED' });
      if (pass.rows.some((row) => row.teacherId !== d.substitute)) out.push({ do: 'redecide', absent: d.absent, kind: 'CO_TEACHER' });
    }
    const on = pass.rows.map((row) => row.teacherId);
    for (let mask = 0; mask < 1 << on.length; mask++) out.push({ do: 'cancel', away: on.filter((_, index) => mask & (1 << index)) });
  } else out.push({ do: 'reinstate' });
  if (pass.decisions.length > 0) out.push({ do: 'undo' });
  return out;
}

/**
 * The pass begins here (or gets a register) and follows nothing any more, and every decision is undone: what it then has, where that is worse than under the rules from before. Asked only
 * where its lesson has never changed while it was locked: after that a release here puts teachers on the pass that the rules from before never did, and a pass that begins keeps whoever
 * stands on it, so the two are not measured alike. Two things are not worse: the rules from before end wrong too (they are played through the same steps), and somebody a decision took off is
 * given back although the lesson has lost them since, which is the rule for a pass that follows nothing.
 */
function worseWhenBegun(after: Pass, start: Lesson, path: readonly Step[], copy: (pass: Pass) => Pass): string | null {
  const begun = copy(after);
  begun.held = true;
  while (begun.decisions.length > 0) take(begun, { do: 'undo' });
  const wanted = rowsOf(begun.lesson);
  if (shown(begun.rows) === shown(wanted)) return null;
  // The ordinary places the decisions took somebody out of; a vikarie's row is no place of the lesson's.
  const removed = after.decisions.flatMap((d) => d.removed).filter((row) => row.role !== 'SUBSTITUTE');
  const taken = new Set(removed.map((row) => row.teacherId));
  const stands = (row: TeacherRow, on: readonly TeacherRow[]) => on.some((other) => other.teacherId === row.teacherId && other.role === row.role);
  const extra = begun.rows.filter((row) => !stands(row, wanted));
  const missing = wanted.filter((row) => !stands(row, begun.rows));
  // Missing by the same rule: whoever a decision took off is on it, unless another of them has that place back; somebody new in a role a decision took somebody off does not come.
  const explained = (l: TeacherRow) =>
    taken.has(l.teacherId) ? onRows(begun, l.teacherId) || begun.rows.some((row) => row.role === l.role && taken.has(row.teacherId)) : removed.some((row) => row.role === l.role);
  if (extra.every((row) => taken.has(row.teacherId)) && missing.every(explained)) return null;
  const before = passOf(start, 'before');
  if (!path.every((step) => take(before, step))) return null;
  before.held = true;
  while (before.decisions.length > 0) take(before, { do: 'undo' });
  return shown(before.rows) === shown(wanted) ? shown(begun.rows) : null;
}

/**
 * The begun pass is asked for after sequences of this many steps. After longer ones it can be worse than under the rules from before in ways that come of undoing one decision at a time on a
 * pass that follows nothing: several decisions stand, the lesson changes between them, and a place given back exactly is in the way of the next, then goes. A known limit.
 */
const BEGUN_UP_TO = 4;

/** Breadth first over the states a pass can be in, each tried once: undone and reinstated from there, it has its lesson's two. */
function enumerate(depth: number): { states: number; differ: string[] } {
  const copy = (pass: Pass): Pass => ({
    ...pass,
    rows: pass.rows.map((row) => ({ ...row })),
    decisions: pass.decisions.map((d) => ({ ...d })),
  });
  /** The decisions a vikarie's row has noted, by their place in time: their ids differ between two states that are the same. */
  const noted = (removed: readonly RemovedTeacher[], order: readonly string[]) => removed.map((row) => (row.took ? { ...row, took: row.took.map((id) => order.indexOf(id)).sort() } : row));
  const stateOf = (pass: Pass) => {
    const inTime = [...pass.decisions].sort((a, b) => a.at - b.at);
    const order = inTime.map((d) => d.id);
    return JSON.stringify([pass.lesson, shown(pass.rows), pass.cancelled, pass.kept, pass.missed === true, inTime.map((d) => [d.absent, d.kind, noted(d.removed, order), d.substitute])]);
  };
  const seen = new Set<string>();
  const differ: string[] = [];
  const starts: Lesson[] = [{ teacherId: 'A', coTeacherId: 'B' }, { teacherId: 'A', coTeacherId: null }, { teacherId: null, coTeacherId: 'B' }];
  let edge = starts.map((lesson) => ({ pass: passOf(lesson, 'now'), start: lesson, path: [] as Step[], log: `lektionen ${shown(rowsOf(lesson))}` }));
  for (let length = 1; length <= depth; length++) {
    const next: typeof edge = [];
    for (const { pass, start, path, log } of edge) {
      for (const step of steps(pass)) {
        const after = copy(pass);
        if (!take(after, step)) continue;
        const key = stateOf(after);
        if (seen.has(key)) continue;
        seen.add(key);
        const trail = `${log} | ${said(step)} -> ${shown(after.rows)}`;
        const undone = copy(after);
        while (undone.decisions.length > 0) take(undone, { do: 'undo' });
        if (undone.cancelled !== null) take(undone, { do: 'reinstate' });
        if (shown(undone.rows) !== shown(rowsOf(undone.lesson))) differ.push(`${trail} | allt ångrat -> ${shown(undone.rows)}`);
        const worse = length <= BEGUN_UP_TO && after.decisions.length > 0 && !after.missed ? worseWhenBegun(after, start, [...path, step], copy) : null;
        if (worse !== null) differ.push(`${trail} | passet börjar, allt ångrat -> ${worse}`);
        if (length < depth) next.push({ pass: after, start, path: [...path, step], log: trail });
      }
    }
    edge = next;
  }
  return { states: seen.size, differ };
}

const shortest = (found: Array<Played & { seed: number }>) =>
  found
    .sort((a, b) => a.log.length - b.log.length)
    .slice(0, 3)
    .map((d) => `seed ${d.seed}: passet ${d.now}, tvillingen ${d.twin}\n${d.log}`);

const SEQUENCES = 20_000;
/** The share of the sequences that replace a vikarie, and that decide the pair of an away one as something else: were they to fall, the sequences would say less about those steps. */
const REPLACED_AT_LEAST = 0.05;
const REDECIDED_AT_LEAST = 0.02;

describe('a pass with decisions and its twin without (held-undo.ts, unkept-undo.ts)', () => {
  it('have the same teachers once every decision is undone and the pass reinstated, whatever the order', () => {
    const differ: Array<Played & { seed: number }> = [];
    let replaced = 0;
    let redecided = 0;
    for (let seed = 1; seed <= SEQUENCES; seed++) {
      const played = play(seed);
      if (played.chain) replaced++;
      if (played.redecided) redecided++;
      if (played.now !== played.twin) differ.push({ seed, ...played });
    }
    expect({ differ: differ.length, shortest: shortest(differ) }).toEqual({ differ: 0, shortest: [] });
    expect(replaced / SEQUENCES).toBeGreaterThanOrEqual(REPLACED_AT_LEAST);
    expect(redecided / SEQUENCES).toBeGreaterThanOrEqual(REDECIDED_AT_LEAST);
    console.log(`Replaced a vikarie in ${replaced} of ${SEQUENCES} sequences, decided an away vikarie's pair as something else in ${redecided}.`);
  });
  /**
   * The same, with no draw left out: every step a pass can take, in every order, to a length. The sequences above are longer and see more; these are all of the short ones. The length is
   * UNDO_DEPTH when that is set (7 takes some minutes), for a change of the planners.
   */
  it('have the same teachers after every sequence of steps up to a length', () => {
    const depth = Number(process.env.UNDO_DEPTH ?? 3);
    const { states, differ } = enumerate(depth);
    console.log(`Every sequence up to ${depth} steps: ${states} states, ${differ.length} where the pass and the twin differ.`);
    expect(differ.slice(0, 3)).toEqual([]);
  });

  /** The pass of a lesson, and what is done to it. */
  function start(teacherId: string, coTeacherId: string | null) {
    const pass = passOf({ teacherId, coTeacherId }, 'now');
    const done = (step: Step) => expect(take(pass, step)).toBe(true);
    return {
      substitute: (absent: string, standIn: string) => done({ do: 'substitute', absent, standIn, from: absent, away: [] }),
      /** `sick`, the vikarie of `absent`'s pair, is replaced there; `everybody` as the old page replaces them. */
      replace: (absent: string, sick: string, standIn: string, everybody = false) => done({ do: 'substitute', absent, standIn, from: everybody ? 'all' : sick, away: [sick] }),
      /** The pair of `absent`, whose vikarie has left the pass, is given `standIn`. */
      refill: (absent: string, standIn: string) => done({ do: 'substitute', absent, standIn, from: 'none', away: [] }),
      /** The old page: one vikarie in everybody's place, for two absent teachers. */
      everybody: (absent: string, alsoAway: string, standIn: string) => done({ do: 'substitute', absent, standIn, from: 'all', away: [alsoAway] }),
      redecide: (absent: string, kind: 'SUPERVISED_STUDY' | 'CO_TEACHER' | 'CANCELLED') => done({ do: 'redecide', absent, kind }),
      undoAll: () => {
        while (pass.decisions.length > 0) done({ do: 'undo' });
        if (pass.cancelled !== null) done({ do: 'reinstate' });
        return shown(pass.rows);
      },
      leftTo: (absent: string, kind: 'SUPERVISED_STUDY' | 'CO_TEACHER') => done({ do: 'leftTo', absent, kind }),
      teach: (change: Partial<Lesson>) => done({ do: 'teach', lesson: { ...pass.lesson, ...change } }),
      cancel: () => done({ do: 'cancel', away: [] }),
      reinstate: () => done({ do: 'reinstate' }),
      undo: () => done({ do: 'undo' }),
      now: () => shown(pass.rows),
    };
  }

  it('gives a co-teacher whose vikarie fell ill their place as the lesson has them, however the lesson changed (the second review, T7–T7d)', () => {
    const cases: Array<[string, 'SUPERVISED_STUDY' | 'CO_TEACHER', Partial<Lesson>, string]> = [
      ['the lesson becomes A alone', 'SUPERVISED_STUDY', { teacherId: 'A', coTeacherId: null }, 'A:L'],
      ['the two swap', 'SUPERVISED_STUDY', { teacherId: 'A', coTeacherId: 'B' }, 'A:L B:A'],
      ['A leaves the lesson', 'SUPERVISED_STUDY', { coTeacherId: null }, 'B:L'],
      ['the co-teacher holds the day', 'CO_TEACHER', { teacherId: 'A', coTeacherId: null }, 'A:L'],
    ];
    const got = cases.map(([name, kind, change]) => {
      const s = start('B', 'A');
      s.substitute('A', 'V');
      s.leftTo('V', kind);
      s.teach(change);
      s.undo();
      s.undo();
      return [name, s.now()];
    });
    expect(got).toEqual(cases.map(([name, , , expected]) => [name, expected]));
  });

  it('takes a replaced vikarie off with the decisions that named them, whoever replaced them and whatever their pair was decided as (A)', () => {
    type Start = ReturnType<typeof start>;
    const cases: Array<[string, string | null, (s: Start) => void, string, string]> = [
      ['W on the first pair', null, (s) => s.replace('A', 'V', 'W'), 'W:S', 'A:L'],
      ['W on the vikarie’s own pair', null, (s) => s.substitute('V', 'W'), 'W:S', 'A:L'],
      ['three in a row on the first pair', null, (s) => (s.replace('A', 'V', 'W'), s.replace('A', 'W', 'E')), 'E:S', 'A:L'],
      ['three in a row on the vikaries’ pairs', null, (s) => (s.substitute('V', 'W'), s.substitute('W', 'E')), 'E:S', 'A:L'],
      ['self-study on the first pair', null, (s) => s.redecide('A', 'SUPERVISED_STUDY'), '-', 'A:L'],
      ['cancelled on the first pair', null, (s) => s.redecide('A', 'CANCELLED'), '-', 'A:L'],
      ['the co-teacher holds the first pair', 'C', (s) => s.redecide('A', 'CO_TEACHER'), 'C:A', 'A:L C:A'],
      ['the old page replaces everybody', null, (s) => s.replace('A', 'V', 'W', true), 'W:S', 'A:L'],
      ['self-study on the vikarie’s pair, then W for A', null, (s) => (s.leftTo('V', 'SUPERVISED_STUDY'), s.refill('A', 'W')), 'W:S', 'A:L'],
      ['self-study on the vikarie’s pair, then on the first', null, (s) => (s.leftTo('V', 'SUPERVISED_STUDY'), s.redecide('A', 'SUPERVISED_STUDY')), '-', 'A:L'],
    ];
    const got = cases.map(([name, co, then]) => {
      const s = start('A', co);
      s.substitute('A', 'V');
      then(s);
      const before = s.now();
      return [name, before, s.undoAll()];
    });
    expect(got).toEqual(cases.map(([name, , , before, after]) => [name, before, after]));
  });

  it('gives the replaced vikarie the pass again at the first Ångra, and the absent teacher it at the next (A)', () => {
    type Start = ReturnType<typeof start>;
    const cases: Array<[string, (s: Start) => void, string[]]> = [
      ['W on the first pair', (s) => s.replace('A', 'V', 'W'), ['W:S', 'V:S', 'A:L']],
      ['W on the vikarie’s own pair', (s) => s.substitute('V', 'W'), ['W:S', 'V:S', 'A:L']],
      // A's pair was written again with E, after V's decision, so it is the next to be undone: W stays for V's decision until that one is undone too.
      ['three in a row on the first pair', (s) => (s.replace('A', 'V', 'W'), s.replace('A', 'W', 'E')), ['E:S', 'W:S', 'A:L W:S', 'A:L']],
      ['three in a row on the vikaries’ pairs', (s) => (s.substitute('V', 'W'), s.substitute('W', 'E')), ['E:S', 'W:S', 'V:S', 'A:L']],
      ['the old page replaces everybody', (s) => s.replace('A', 'V', 'W', true), ['W:S', 'V:S', 'A:L']],
    ];
    const got = cases.map(([name, then, expected]) => {
      const s = start('A', null);
      s.substitute('A', 'V');
      then(s);
      const seen = [s.now()];
      for (let undone = 1; undone < expected.length; undone++) {
        s.undo();
        seen.push(s.now());
      }
      return [name, seen];
    });
    expect(got).toEqual(cases.map(([name, , expected]) => [name, expected]));
  });

  it('keeps an away vikarie who stands for two absent teachers when one of the pairs is decided as something else', () => {
    const s = start('A', 'C');
    s.everybody('A', 'C', 'V');
    const both = s.now();
    s.redecide('A', 'SUPERVISED_STUDY');
    const one = s.now();
    s.redecide('C', 'SUPERVISED_STUDY');
    expect([both, one, s.now(), s.undoAll()]).toEqual(['V:S', 'V:S', '-', 'A:L C:A']);
  });

  it('does so also when the pass is cancelled after the release (T8)', () => {
    const s = start('B', 'A');
    s.substitute('A', 'V');
    s.leftTo('V', 'SUPERVISED_STUDY');
    s.teach({ teacherId: 'A', coTeacherId: null });
    s.cancel();
    s.undo();
    s.undo();
    s.reinstate();
    expect(s.now()).toBe('A:L');
  });

  it('gives nobody back a place the lesson has taken them out of (T5–T5c)', () => {
    const got = (['self-study', 'vikarie', 'another co-teacher'] as const).map((of) => {
      const s = start('A', 'D');
      if (of === 'vikarie') s.substitute('A', 'V');
      else s.leftTo('A', 'SUPERVISED_STUDY');
      s.substitute('D', 'W');
      s.teach({ coTeacherId: of === 'another co-teacher' ? 'C' : null });
      s.undo();
      const first = s.now();
      s.undo();
      return [of, first, s.now()];
    });
    expect(got).toEqual([
      ['self-study', '-', 'A:L'],
      ['vikarie', 'V:S', 'A:L'],
      ['another co-teacher', 'C:A', 'A:L C:A'],
    ]);
  });
});
