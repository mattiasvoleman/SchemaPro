import { coTeacherOf, rowsAfter, teacherFollow, type LessonTeachers, type TeacherRow } from '../calendar/lesson-teacher-rows';
import type { RemovedTeacher } from './cover-decisions';

/**
 * "ÅNGRA" ON A PASS THAT KEPT ITS LESSON'S TEACHERS (publication/held-passes.ts).
 *
 * THE RULE: with every decision undone and the pass reinstated, it has the teachers a pass without decisions would have had: its lesson's of now.
 * So the place of a lead or a co-teacher of a lesson of the grundschema is nobody's for having been taken: it is whoever has that role of the lesson now, and who was taken off gets
 * the role the lesson gives them now, if it gives any. Nothing gives one day alone a lead or a co-teacher by hand: a pass that has one the lesson does not name has a rest of
 * something undone. The same whether the pass stays locked or is released.
 *
 * ONE EXCEPTION: a handover that stands (teacher-handover/handover-holds.ts) writes the passes by their own date, and the lesson may have the other of the two: it ended before the
 * date, or changed whole, and an occasion was moved across it. Where the handover gives the pass to who was taken off, they come back (cover.service.ts asks), and what the pass keeps
 * for their part is the lesson as it is now: it may have kept them, from before the handover, and a release would move them on to the lesson's teacher.
 *
 * A released pass, neither cancelled nor with a vikarie, then follows the lesson from what it kept (teacherFollow), which takes off who the lesson has lost since and puts on who it
 * has now; on one that stays locked, what it keeps for a role is whoever this gave it to. A pass that has begun or has a register follows nothing and gets back exactly whom the
 * decision took off. A pass that kept nothing is undone by unkept-undo.ts.
 */
export interface HeldUndoInput {
  /** The pass's teachers as the undo finds them. */
  teachers: ReadonlyArray<TeacherRow>;
  /** The vikarie this decision put in, when they leave with it. */
  substituteOut: string | null;
  removed: ReadonlyArray<RemovedTeacher>;
  absentTeacherId: string;
  /** Whom the lesson's other decisions keep off the pass. */
  awayElsewhere: ReadonlySet<string>;
  /** What the lesson's teachers were when the pass stopped following it, and what they are now (null: no lesson of the grundschema's any more). */
  kept: LessonTeachers;
  now: LessonTeachers | null;
  /** Stays cancelled, by something else than this decision. */
  staysCancelled: boolean;
  /** Of those removed, who is a person no more. */
  gone: ReadonlySet<string>;
  /** The pass has begun or has a register: released or not, it follows nothing (as followReleasedPasses). */
  held?: boolean;
  /** Of those removed, who a handover that stands gives this pass by its own date (handover-holds.ts). */
  stillTheirs?: ReadonlySet<string>;
  /** The decision left the day to the co-teacher or to nobody (CO_TEACHER, SUPERVISED_STUDY). */
  heldByCo?: boolean;
  /** Another decision on the lesson still holds a lead off it. */
  leadHeldOff?: boolean;
}

export interface HeldUndo {
  /** Whose row on the pass goes. */
  off: string[];
  /** The rows to make. */
  on: RemovedTeacher[];
  /** Those the decision took off who are on the pass again: refused if they teach elsewhere then. */
  restoring: string[];
  /** The pass's teachers once it is done. */
  after: TeacherRow[];
  released: boolean;
  /** The day went to whoever has the lesson now, not to the absent teacher. */
  reassigned: boolean;
  /** What a pass that stays locked keeps from here on, where a role went to the lesson's teacher of now, or a handover kept one from it. Null: what it kept stands. */
  kept: LessonTeachers | null;
}

const key = (row: TeacherRow) => `${row.teacherId}:${row.role}`;

/** The part of a lesson's teachers a row's role is; none for a vikarie's. */
const partOf = (role: string) => (role === 'LEAD' ? 'teacherId' : role === 'ASSISTANT' ? 'coTeacherId' : null);

export function planHeldUndo(input: HeldUndoInput): HeldUndo {
  const current = input.teachers;
  let staying: TeacherRow[] = current.filter((row) => !(row.role === 'SUBSTITUTE' && row.teacherId === input.substituteOut));
  const comesBack = (teacherId: string) => !input.gone.has(teacherId) && !input.awayElsewhere.has(teacherId);
  /** The lesson as it is now, where this gives a place itself: a pass that has begun or has a register gets back exactly whom the decision took off. */
  const lesson = !input.held && input.now ? { teacherId: input.now.teacherId, coTeacherId: coTeacherOf(input.now) ?? null } : null;
  let kept: LessonTeachers | null = null;
  const put = (teacherId: string, role: string): boolean => {
    if (!comesBack(teacherId) || staying.some((other) => other.teacherId === teacherId)) return false;
    // An exam's or an activity's pass may hold several co-teachers; a lesson of the grundschema has one.
    const oneOnly = role === 'LEAD' || (role === 'ASSISTANT' && input.now !== null);
    if (oneOnly && staying.some((other) => other.role === role)) return false;
    staying.push({ teacherId, role });
    return true;
  };
  for (const row of input.removed) {
    const part = partOf(row.role);
    const theirs = input.stillTheirs?.has(row.teacherId) === true;
    if (lesson && part && !theirs) {
      const has = lesson[part];
      // An ordinary place of the lesson's is the lesson's teacher's of now.
      if (has !== row.teacherId) {
        // Kept off by another decision: the place is left empty, and what is kept stands, so that the release decides.
        if (has !== null && input.awayElsewhere.has(has)) continue;
        if (has === null) {
          // Somebody else who stands in the role keeps it, and so what is kept for it.
          if (!staying.some((other) => other.role === row.role)) kept = { ...(kept ?? input.kept), [part]: null };
          continue;
        }
        // Who takes over as lead and stands beside is listed once, as the lead.
        if (row.role === 'LEAD' && !staying.some((other) => other.role === 'LEAD')) {
          staying = staying.filter((other) => !(other.teacherId === has && other.role === 'ASSISTANT'));
        }
        // Given a place: kept from here on. Not given one (they stand in as vikarie, or another has the place), what is kept stands.
        if (put(has, row.role)) kept = { ...(kept ?? input.kept), [part]: has };
        continue;
      }
    }
    put(row.teacherId, row.role);
    // The handover's: no release moves them from it.
    if (theirs && lesson && part && (kept ?? input.kept)[part] !== lesson[part] && staying.some((other) => other.teacherId === row.teacherId && other.role === row.role)) {
      kept = { ...(kept ?? input.kept), [part]: lesson[part] };
    }
  }
  // Whose place goes by the lesson: whoever was taken off an ordinary place.
  const placed = input.removed.filter((row) => partOf(row.role)).map((row) => row.teacherId);
  // Somebody whose place this gives away, and the absent teacher, may have the lesson in the other role since (the two swapped): that place, if nobody holds it, is theirs.
  if (lesson) {
    // The absent teacher also where the decision took nobody off (a cancellation): it is the decision that has kept the lesson's later changes from putting them there. And the vikarie
    // who leaves may be the lesson's own by now.
    for (const teacherId of [...placed, input.absentTeacherId, input.substituteOut]) {
      if (teacherId === null) continue;
      const other = lesson.teacherId === teacherId ? 'LEAD' : lesson.coTeacherId === teacherId ? 'ASSISTANT' : null;
      if (!other || !put(teacherId, other)) continue;
      const next: LessonTeachers = { ...(kept ?? input.kept), [partOf(other)!]: teacherId };
      // They stand in one role: the other place is not kept as theirs.
      const left = partOf(other) === 'teacherId' ? 'coTeacherId' : 'teacherId';
      kept = next[left] === teacherId ? { ...next, [left]: null } : next;
    }
  }
  // A co-teacher who was dropped from the lesson while they held the day stayed on it (teacherFollow). They leave it when the holding they were kept for is undone and the day has a
  // lead again, or the lesson names none to wait for (as unkept-undo.ts); and when this undo gives a day that had no lead one, unless they are the one the pass kept as beside, whom a
  // release takes off itself.
  const led = staying.some((row) => row.role === 'LEAD');
  const held = input.heldByCo === true && input.removed.some((row) => row.role === 'LEAD') && (led || lesson?.teacherId === null);
  const ledAgain = led && !current.some((row) => row.role === 'LEAD');
  if (lesson && !input.leadHeldOff && (held || ledAgain)) {
    const beside = input.kept.coTeacherId ?? null;
    const left = new Set(staying.filter((row) => row.role === 'ASSISTANT' && row.teacherId !== lesson.coTeacherId && (held || row.teacherId !== beside)).map((row) => row.teacherId));
    staying = staying.filter((row) => row.role !== 'ASSISTANT' || !left.has(row.teacherId));
    // Who leaves is not kept as beside: the lesson may name them again before a release.
    const from: LessonTeachers = kept ?? input.kept;
    if (from.coTeacherId != null && left.has(from.coTeacherId)) kept = { ...from, coTeacherId: null };
  }
  // Somebody this undo concerns who is kept for a role that is left empty is not on the pass: kept for nobody, so that a release still gives them the lesson's place.
  if (lesson) {
    for (const teacherId of [...placed, input.absentTeacherId, input.substituteOut]) {
      if (teacherId === null || input.awayElsewhere.has(teacherId)) continue;
      for (const [part, role] of [['teacherId', 'LEAD'], ['coTeacherId', 'ASSISTANT']] as const) {
        const from: LessonTeachers = kept ?? input.kept;
        if (from[part] === teacherId && !staying.some((row) => row.role === role)) kept = { ...from, [part]: null };
      }
    }
  }
  const released = !input.staysCancelled && !staying.some((row) => row.role === 'SUBSTITUTE');
  const after = released && input.now && !input.held ? rowsAfter(staying, teacherFollow(staying, kept ?? input.kept, input.now, input.awayElsewhere)) : staying;

  const had = new Set(current.map(key));
  const has = new Set(after.map(key));
  const off = current.filter((row) => !has.has(key(row))).map((row) => row.teacherId);
  const on = after.filter((row) => !had.has(key(row))).map((row) => ({ teacherId: row.teacherId, role: row.role as RemovedTeacher['role'] }));
  const onBefore = new Set(current.map((row) => row.teacherId));
  const restoring = input.removed
    .map((row) => row.teacherId)
    .filter((teacherId) => !onBefore.has(teacherId) && after.some((row) => row.teacherId === teacherId));
  const absent = input.removed.find((row) => row.teacherId === input.absentTeacherId);
  const reassigned = absent !== undefined && !after.some((row) => row.teacherId === absent.teacherId) && after.some((row) => row.role === absent.role);
  return { off, on, restoring, after, released, reassigned, kept };
}
