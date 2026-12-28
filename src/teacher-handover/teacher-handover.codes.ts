import { STAFF_WITHOUT_FIGURES } from '../staffing/staffing-checks';

/*
 * The codes a handover's run keeps on its row, and the sentence that goes with each. A row holds a code and flat values, NEVER a sentence somebody else wrote: a refusal
 * of a judge or of the gateway names teachers and classes, and the database's own error text quotes rows. `app.teacher_handover_sweep()` writes ABANDONED itself.
 * The codes a request is refused with are in common/problems.ts.
 */

export const TEACHER_HANDOVER_ABANDONED = 'TEACHER_HANDOVER_ABANDONED';
export const TEACHER_HANDOVER_INTERRUPTED = 'TEACHER_HANDOVER_INTERRUPTED';
export const TEACHER_HANDOVER_FAILED = 'TEACHER_HANDOVER_FAILED';

export const TEACHER_HANDOVER_ERRORS: Readonly<Record<string, string>> = {
  [TEACHER_HANDOVER_ABANDONED]: 'The run stopped before it finished: the service that ran it was restarted or lost.',
  [TEACHER_HANDOVER_INTERRUPTED]: 'The service restarted while the run was going. What was handed over stands; continue the run for the rest.',
  [TEACHER_HANDOVER_FAILED]: 'The run ended on an error. What was handed over stands.',
};

/** The flat values a row may carry beside its code: what a refusal said, and the post it was met at. */
export type RowParams = Record<string, string | number>;

/**
 * The only values a row keeps: the post a step was met at (class and subject), and what the sentences of the codes need that is nobody's: which of a lesson's two teachers
 * the refusal is about (`role`), which of the run's two is gone (`who`), what holds the schedule (`by`), the post's subject and years, and the school's own tolerance. A
 * list of what may be kept and not of what may not: every administrator of the school reads the row, and a figure of a teacher's tjänst is for those who may read it.
 */
export const ROW_PARAMS: ReadonlySet<string> = new Set(['atGroup', 'atSubject', 'role', 'who', 'by', 'subject', 'grades', 'tolerance']);

export interface RowFailure {
  errorCode: string;
  error: string;
  errorParams: RowParams | null;
}

/**
 * What a row keeps of a failure: a code that is a name, else the general one, without the figures a reader may not see; the sentence that goes with it, and the values of
 * ROW_PARAMS. Never the failure's own words.
 */
export function rowFailureOf(code: string | null, params: Record<string, unknown> | null = null): RowFailure {
  const named = code !== null && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : TEACHER_HANDOVER_FAILED;
  const errorCode = STAFF_WITHOUT_FIGURES[named] ?? named;
  const flat = Object.entries(params ?? {}).filter(
    (entry): entry is [string, string | number] => ROW_PARAMS.has(entry[0]) && (typeof entry[1] === 'string' || typeof entry[1] === 'number'),
  );
  return {
    errorCode,
    error: TEACHER_HANDOVER_ERRORS[errorCode] ?? TEACHER_HANDOVER_ERRORS[TEACHER_HANDOVER_FAILED]!,
    errorParams: flat.length === 0 ? null : Object.fromEntries(flat),
  };
}
