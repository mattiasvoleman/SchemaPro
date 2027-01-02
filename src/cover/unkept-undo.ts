import { coTeacherOf, rowsOfLesson, type LessonTeachers, type TeacherRow } from '../calendar/lesson-teacher-rows';
import type { RemovedTeacher } from './cover-decisions';

/**
 * "ÅNGRA" ON A PASS THAT KEPT NOTHING: one that follows its lesson (självstudier or the co-teacher's day), one locked before the column, and an exam's or an activity's. With the last
 * decision undone on a lesson of the grundschema's, the rule of held-undo.ts: the lead and the co-teacher are the lesson's two. While other decisions remain, and on a pass that
 * follows nothing, a lesson's role comes back to whoever has it now, and a vikarie's row as it was. A pass that kept its lesson's teachers: held-undo.ts.
 */
export interface UnkeptUndoInput {
  /** The pass's teachers once a vikarie who leaves with the decision is gone. */
  staying: ReadonlyArray<TeacherRow>;
  removed: ReadonlyArray<RemovedTeacher>;
  absentTeacherId: string;
  /** Whom the lesson's other decisions keep off the pass. */
  awayElsewhere: ReadonlySet<string>;
  /** Those of the removed who are no longer in the school: there is no row to make of them (held-undo.ts has the same). */
  gone: ReadonlySet<string>;
  /** Who the grundschema says has the lesson now, as published for the date; null: no lesson of the grundschema's. */
  now: LessonTeachers | null;
  /** The vikarie who leaves with the decision, if anybody: they may be the lesson's own by now. */
  substituteOut: string | null;
  /** The decision left the day to the co-teacher or to nobody (CO_TEACHER, SUPERVISED_STUDY). */
  heldByCo: boolean;
  /** Another decision on the lesson still holds a lead off it. */
  leadHeldOff: boolean;
  /** No other decision is left on the pass. */
  lastDecision: boolean;
  /** The pass has begun, has a register or lies on a date its lesson does not run on. */
  held: boolean;
}

export interface UnkeptUndo {
  /** The rows to make: those put back, and those of who has the lesson now instead. */
  put: RemovedTeacher[];
  /** Those the decision took off who are put back: refused if they teach elsewhere then. */
  restore: RemovedTeacher[];
  /** Lead and co-teacher assignments to take off: moved, left from holding the day, or not the lesson's. */
  leaving: string[];
  /** Whether the day went to whoever has the lesson now, not to somebody the decision took off. */
  reassigned: boolean;
}

export function planUnkeptUndo(input: UnkeptUndoInput): UnkeptUndo {
  const { staying, removed, awayElsewhere, gone } = input;
  // A lesson that names one person for both has nobody beside them, which is how its rows are laid.
  const now = input.now ? { teacherId: input.now.teacherId, coTeacherId: coTeacherOf(input.now) ?? null } : null;
  // THE RULE (held-undo.ts): the lesson's two, whatever stood on the pass. A vikarie who stays, or comes back, keeps the pass out of it.
  if (input.lastDecision && !input.held && now !== null && ![...staying, ...removed.filter((row) => !gone.has(row.teacherId))].some((row) => row.role === 'SUBSTITUTE')) {
    const wanted = rowsOfLesson(now);
    const stands = (row: TeacherRow, on: ReadonlyArray<TeacherRow>) => on.some((other) => other.teacherId === row.teacherId && other.role === row.role);
    const put = wanted.filter((row) => !stands(row, staying)) as RemovedTeacher[];
    const before = new Set(staying.map((row) => row.teacherId));
    return {
      put,
      restore: put.filter((row) => !before.has(row.teacherId) && removed.some((taken) => taken.teacherId === row.teacherId)),
      leaving: staying.filter((row) => !stands(row, wanted)).map((row) => row.teacherId),
      reassigned: removed.some((taken) => wanted.some((row) => row.role === taken.role && row.teacherId !== taken.teacherId)),
    };
  }
  const onLesson = new Set(staying.map((row) => row.teacherId));
  const taken = new Set(staying.map((row) => row.role));
  const put: RemovedTeacher[] = [];
  const restore: RemovedTeacher[] = [];
  /** Whoever has the lesson now and already stands on the day as co-teacher is moved up to lead, so that the day is not left without one. */
  const promoted: string[] = [];
  let reassigned = false;
  for (const row of removed) {
    // A vikarie's row is no role of the lesson's: it comes back as it was.
    const lessonRole = row.role === 'LEAD' || row.role === 'ASSISTANT';
    const has = now && lessonRole ? (row.role === 'LEAD' ? now.teacherId : now.coTeacherId) : row.teacherId;
    const current = has !== null && (awayElsewhere.has(has) || gone.has(has)) ? null : has;
    // An exam's or an activity's lesson may hold several co-teachers; a lesson of the grundschema has one.
    const roleTaken = (row.role === 'LEAD' || (row.role === 'ASSISTANT' && now !== null)) && taken.has(row.role);
    // Said only when somebody has the day: a lesson that has no teacher any more gives it to nobody (`untaught`).
    if ((current !== row.teacherId || (roleTaken && !onLesson.has(row.teacherId))) && (current !== null || roleTaken)) reassigned = true;
    if (row.role === 'LEAD' && current !== null && !taken.has('LEAD') && staying.some((t) => t.teacherId === current && t.role === 'ASSISTANT')) {
      promoted.push(current);
      put.push({ teacherId: current, role: 'LEAD' });
      taken.add('LEAD');
      continue;
    }
    if (current === null || onLesson.has(current) || roleTaken) continue;
    put.push({ teacherId: current, role: row.role });
    if (current === row.teacherId) restore.push(row);
    onLesson.add(current);
    taken.add(row.role);
  }
  // The absent teacher may have another role on the lesson than the one they were taken out of (the teachers swapped since), or have lost their place to a change while the decision stood:
  // nothing that followed the grundschema put them there then (teacherFollow), so undoing it does.
  const absentId = input.absentTeacherId;
  const tookThem = removed.some((row) => row.teacherId === absentId);
  const otherRole = now === null || onLesson.has(absentId) ? null : now.teacherId === absentId ? ('LEAD' as const) : now.coTeacherId === absentId ? ('ASSISTANT' as const) : null;
  const putOtherRole = (role: 'LEAD' | 'ASSISTANT', leaving: readonly string[] = []) => {
    if (put.some((row) => row.role === role) || staying.some((t) => t.role === role && !leaving.includes(t.teacherId))) return;
    put.push({ teacherId: absentId, role });
    // Refused when they teach elsewhere then only if the decision took them off; otherwise they are put there as the lesson's and it is said.
    if (tookThem) restore.push({ teacherId: absentId, role });
    onLesson.add(absentId);
  };
  if (otherRole === 'LEAD') putOtherRole('LEAD');
  // A co-teacher who was dropped from the lesson while they held the day stayed on it (teacherFollow); they leave it when the decision that took its lead off is undone and the day
  // has one (put back now, or the lesson's new one since), unless another decision still holds a lead off it.
  const ledAgain =
    removed.some((row) => row.role === 'LEAD') && (staying.some((t) => t.role === 'LEAD') || put.some((row) => row.role === 'LEAD')) && !input.leadHeldOff;
  const stale = input.heldByCo && now !== null && ledAgain ? staying.filter((t) => t.role === 'ASSISTANT' && t.teacherId !== now.coTeacherId).map((t) => t.teacherId) : [];
  const leaving = [...new Set([...promoted, ...stale])];
  if (otherRole === 'ASSISTANT') putOtherRole('ASSISTANT', leaving);
  const out = input.substituteOut;
  if (now && out !== null && !put.some((row) => row.teacherId === out) && !awayElsewhere.has(out)) {
    const role = now.teacherId === out ? ('LEAD' as const) : now.coTeacherId === out ? ('ASSISTANT' as const) : null;
    if (role && !put.some((row) => row.role === role) && !staying.some((t) => t.role === role && !leaving.includes(t.teacherId))) put.push({ teacherId: out, role });
  }
  return { put, restore, leaving, reassigned };
}
