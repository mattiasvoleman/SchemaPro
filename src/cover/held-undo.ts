import { coTeacherOf, rowsAfter, teacherFollow, type LessonTeachers, type TeacherRow } from '../calendar/lesson-teacher-rows';
import type { RemovedTeacher } from './cover-decisions';

/**
 * "ÅNGRA" ON A PASS THAT KEPT ITS LESSON'S TEACHERS (publication/held-passes.ts). Somebody the decision took off gets their place back only if the lesson still has them; otherwise
 * the place is whoever has the lesson now, whether the pass stays locked or is released. Somebody given for that day alone comes back as they were. A released pass, neither cancelled
 * nor with a vikarie, follows the lesson from what it kept (teacherFollow), which is what takes off who the lesson has lost since and puts on who it has now; on one that stays locked
 * the place is given here, and what it keeps for the role is that one from then on. A pass that has begun or has a register follows nothing and gets back exactly whom the decision
 * took off. A pass that kept nothing (locked before the column, or no lesson's) is undone as before (cover.service.ts).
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
  // Still locked once this is done: cancelled by something else, or with a vikarie who stays or comes back.
  const locked =
    input.staysCancelled || staying.some((row) => row.role === 'SUBSTITUTE') || input.removed.some((row) => row.role === 'SUBSTITUTE' && comesBack(row.teacherId));
  /** The lesson as it is now, where this has to give a place itself: a released pass follows it below, and a held one follows nothing. */
  const lesson = locked && !input.held && input.now ? { teacherId: input.now.teacherId, coTeacherId: coTeacherOf(input.now) ?? null } : null;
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
      const saved = input.kept[part] ?? null;
      const has = lesson[part];
      // Whom the pass kept for the role (nobody, once a deleted person is taken out of it) and the lesson has there no more: the place is the lesson's teacher now.
      if ((saved === row.teacherId || (saved === null && input.gone.has(row.teacherId))) && has !== row.teacherId) {
        // Kept off by another decision: the place is left empty, and what is kept stands, so that the release decides.
        if (has !== null && input.awayElsewhere.has(has)) continue;
        if (has === null) {
          kept = { ...(kept ?? input.kept), [part]: null };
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
  // The absent teacher may have the lesson in the other role since (the two swapped): that place, if nobody holds it, is theirs.
  if (lesson && input.removed.some((row) => row.teacherId === input.absentTeacherId)) {
    const other = lesson.teacherId === input.absentTeacherId ? 'LEAD' : lesson.coTeacherId === input.absentTeacherId ? 'ASSISTANT' : null;
    if (other && put(input.absentTeacherId, other)) kept = { ...(kept ?? input.kept), [partOf(other)!]: input.absentTeacherId };
  }
  const released = !input.staysCancelled && !staying.some((row) => row.role === 'SUBSTITUTE');
  const after = released && input.now && !input.held ? rowsAfter(staying, teacherFollow(staying, input.kept, input.now, input.awayElsewhere)) : staying;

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
