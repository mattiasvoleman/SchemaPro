import { coTeacherOf, rowsAfter, rowsOfLesson, teacherFollow, type LessonTeachers, type TeacherRow } from '../calendar/lesson-teacher-rows';
import type { RemovedTeacher } from './cover-decisions';

/**
 * "ÅNGRA" ON A PASS THAT KEPT ITS LESSON'S TEACHERS (publication/held-passes.ts).
 *
 * THE RULE: with the last decision on a pass undone, its lead and its co-teacher are the two its lesson has now, whoever stood there before and whoever the decision took off. Only the
 * grundschema's own paths, the handover and the class teacher's cut write a lead or a co-teacher on a pass (the handling of one pass writes vikaries alone), so somebody in such a place
 * whom the lesson does not name is a rest of something undone. The same whether the pass stays cancelled or is released: what it keeps is then the lesson's too.
 * The rule holds on a lesson of the grundschema's, on a pass that follows its lesson still (not begun, no register, on a date the lesson runs on), where no vikarie is left.
 *
 * While other decisions remain, the undo gives back its own decision's places: the place of a lead or a co-teacher goes to whoever has that role of the lesson now, and who was taken
 * off gets the role the lesson gives them now, if it gives any. A pass that follows nothing gets back exactly whom the decision took off: in the role the lesson gives them now when
 * somebody else stands in their own, and without a co-teacher the lesson has dropped who only held the day. A pass that kept nothing is undone by unkept-undo.ts.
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
  /** The pass has begun, has a register or lies on a date its lesson does not run on: released or not, it follows nothing (as followReleasedPasses). */
  held: boolean;
  /** The decision left the day to the co-teacher or to nobody (CO_TEACHER, SUPERVISED_STUDY). */
  heldByCo: boolean;
  /** Another decision on the lesson still holds a lead off it. */
  leadHeldOff: boolean;
  /** No other decision is left on the pass. */
  lastDecision: boolean;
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
  /** The pass stays locked and a role went to the lesson's teacher of now: what it keeps from here on. Null: what it kept stands. */
  kept: LessonTeachers | null;
}

const key = (row: TeacherRow) => `${row.teacherId}:${row.role}`;

/** The part of a lesson's teachers a row's role is; none for a vikarie's. */
const partOf = (role: string) => (role === 'LEAD' ? 'teacherId' : role === 'ASSISTANT' ? 'coTeacherId' : null);

export function planHeldUndo(input: HeldUndoInput): HeldUndo {
  const current = input.teachers;
  let staying: TeacherRow[] = current.filter((row) => !(row.role === 'SUBSTITUTE' && row.teacherId === input.substituteOut));
  const comesBack = (teacherId: string) => !input.gone.has(teacherId) && !input.awayElsewhere.has(teacherId);
  /** The lesson as it is now; `lesson` where the lesson decides the places: a pass that follows nothing gets back whom the decision took off. */
  const named = input.now ? { teacherId: input.now.teacherId, coTeacherId: coTeacherOf(input.now) ?? null } : null;
  const lesson = input.held ? null : named;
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
    if (lesson && part) {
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
  }
  // Whose place goes by the lesson: whoever was taken off an ordinary place.
  const placed = input.removed.filter((row) => partOf(row.role)).map((row) => row.teacherId);
  // A pass that follows nothing keeps its places, but not a co-teacher the lesson has dropped, who stayed only to hold the day (as unkept-undo.ts).
  if (input.held && named && input.heldByCo && !input.leadHeldOff && input.removed.some((row) => row.role === 'LEAD') && staying.some((row) => row.role === 'LEAD')) {
    staying = staying.filter((row) => row.role !== 'ASSISTANT' || row.teacherId === named.coTeacherId);
  }
  // Somebody whose place this gives away, and the absent teacher, may have the lesson in the other role since (the two swapped): that place, if nobody holds it, is theirs.
  if (named) {
    // The absent teacher also where the decision took nobody off (a cancellation): it is the decision that has kept the lesson's later changes from putting them there. And the vikarie
    // who leaves may be the lesson's own by now. A pass that follows nothing does this for whom the decision took off alone.
    for (const teacherId of lesson ? [...placed, input.absentTeacherId, input.substituteOut] : placed) {
      if (teacherId === null) continue;
      const other = named.teacherId === teacherId ? 'LEAD' : named.coTeacherId === teacherId ? 'ASSISTANT' : null;
      if (!other || !put(teacherId, other) || !lesson) continue;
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
  // THE RULE: the lesson's two, whatever stood on the pass and whatever was kept of it.
  if (lesson && input.lastDecision && !staying.some((row) => row.role === 'SUBSTITUTE')) {
    staying = rowsOfLesson(lesson);
    kept = lesson.teacherId === input.kept.teacherId && lesson.coTeacherId === (coTeacherOf(input.kept) ?? null) ? null : lesson;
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
