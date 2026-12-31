import type { TeacherRow } from '../calendar/lesson-teacher-rows';
import type { RemovedTeacher } from './cover-decisions';

export interface UndoneDecision {
  id: string;
  decision: string;
  absentTeacherId: string;
  substituteId: string | null;
  removedTeachers: ReadonlyArray<RemovedTeacher>;
}

/**
 * What the two planners of "Ångra" (held-undo.ts, unkept-undo.ts) are told of the decision being undone and of the others on the pass. The service and the twin test
 * (held-undo.twin.spec.ts) both ask here, so that what is tried is what is called.
 */
export function undoInputs(args: {
  decision: UndoneDecision;
  /** Every decision on the pass, this one among them. */
  decisions: ReadonlyArray<UndoneDecision>;
  teachers: ReadonlyArray<TeacherRow>;
}) {
  const { decision, teachers } = args;
  // A VIKARIE WHO WAS THEMSELF REPLACED: their own decision has noted the decisions that named them when they left the pass. Undone as the one that brought the new
  // vikarie in, those name them again. And they come back to the pass only when some decision names them: not when what they stood in for has been taken back since.
  const took = decision.removedTeachers.find((row) => row.teacherId === decision.absentTeacherId)?.took ?? [];
  // Both name nobody once the new vikarie's account is removed: the replaced one still gets back what was theirs.
  const movedBack =
    decision.decision === 'SUBSTITUTE'
      ? args.decisions.filter((row) => row.id !== decision.id && row.decision === 'SUBSTITUTE' && took.includes(row.id) && row.substituteId === decision.substituteId).map((row) => row.id)
      : [];
  const others = args.decisions.filter((row) => row.id !== decision.id).map((row) => (movedBack.includes(row.id) ? { ...row, substituteId: decision.absentTeacherId } : row));
  const removed = took.length > 0 ? decision.removedTeachers.filter((row) => row.role !== 'SUBSTITUTE' || others.some((other) => other.substituteId === row.teacherId)) : decision.removedTeachers;
  // The vikarie this decision put in leaves, unless another decision on the lesson still names them (one vikarie for two absent co-teachers).
  const substituteOut =
    decision.decision === 'SUBSTITUTE' &&
    decision.substituteId !== null &&
    teachers.some((row) => row.teacherId === decision.substituteId && row.role === 'SUBSTITUTE') &&
    !others.some((row) => row.substituteId === decision.substituteId)
      ? decision.substituteId
      : null;
  const staying = teachers.filter((row) => row.teacherId !== substituteOut);
  const onLesson = new Set(staying.map((row) => row.teacherId));
  const shared = {
    removed,
    absentTeacherId: decision.absentTeacherId,
    substituteOut,
    heldByCo: decision.decision === 'CO_TEACHER' || decision.decision === 'SUPERVISED_STUDY',
    leadHeldOff: others.some((row) => row.removedTeachers.some((taken) => taken.role === 'LEAD')),
    lastDecision: others.length === 0,
  };
  return {
    substituteOut,
    /** The decisions that name the undone decision's absent teacher again, a vikarie who was replaced: to be written with the undo. */
    movedBack,
    /** The pass's teachers once that vikarie is gone. */
    staying,
    held: { ...shared, teachers, awayElsewhere: new Set(others.map((row) => row.absentTeacherId)) },
    // Somebody another decision keeps off the day is not given it by this one's undo (teacherFollow's rule: nothing that follows the grundschema puts them on it).
    unkept: { ...shared, staying, awayElsewhere: new Set(others.filter((row) => !onLesson.has(row.absentTeacherId)).map((row) => row.absentTeacherId)) },
  };
}
