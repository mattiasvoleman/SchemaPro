import { rowsAfter, teacherFollow, type LessonTeachers, type TeacherRow } from '../calendar/lesson-teacher-rows';
import type { RemovedTeacher } from './cover-decisions';

/**
 * "ÅNGRA" ON A PASS THAT KEPT ITS LESSON'S TEACHERS (publication/held-passes.ts). Those the decision took off come back as they were, so that somebody given for that day alone
 * is not replaced by the lesson's teacher; and when the pass is released, neither cancelled nor with a vikarie, it follows the lesson from what it kept (teacherFollow), which is what
 * takes off who the lesson has lost since and puts on who it has now. A pass that kept nothing (locked before the column, or no lesson's) is undone as before (cover.service.ts).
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
}

const key = (row: TeacherRow) => `${row.teacherId}:${row.role}`;

export function planHeldUndo(input: HeldUndoInput): HeldUndo {
  const current = input.teachers;
  const staying: TeacherRow[] = current.filter((row) => !(row.role === 'SUBSTITUTE' && row.teacherId === input.substituteOut));
  for (const row of input.removed) {
    if (input.gone.has(row.teacherId) || input.awayElsewhere.has(row.teacherId) || staying.some((other) => other.teacherId === row.teacherId)) continue;
    // An exam's or an activity's pass may hold several co-teachers; a lesson of the grundschema has one.
    const oneOnly = row.role === 'LEAD' || (row.role === 'ASSISTANT' && input.now !== null);
    if (oneOnly && staying.some((other) => other.role === row.role)) continue;
    staying.push({ teacherId: row.teacherId, role: row.role });
  }
  const released = !input.staysCancelled && !staying.some((row) => row.role === 'SUBSTITUTE');
  const after = released && input.now ? rowsAfter(staying, teacherFollow(staying, input.kept, input.now, input.awayElsewhere)) : staying;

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
  return { off, on, restoring, after, released, reassigned };
}
