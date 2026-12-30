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
  const others = args.decisions.filter((row) => row.id !== decision.id);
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
    removed: decision.removedTeachers,
    absentTeacherId: decision.absentTeacherId,
    substituteOut,
    heldByCo: decision.decision === 'CO_TEACHER' || decision.decision === 'SUPERVISED_STUDY',
    leadHeldOff: others.some((row) => row.removedTeachers.some((taken) => taken.role === 'LEAD')),
    lastDecision: others.length === 0,
  };
  return {
    substituteOut,
    /** The pass's teachers once that vikarie is gone. */
    staying,
    held: { ...shared, teachers, awayElsewhere: new Set(others.map((row) => row.absentTeacherId)) },
    // Somebody another decision keeps off the day is not given it by this one's undo (teacherFollow's rule: nothing that follows the grundschema puts them on it).
    unkept: { ...shared, staying, awayElsewhere: new Set(others.filter((row) => !onLesson.has(row.absentTeacherId)).map((row) => row.absentTeacherId)) },
  };
}
