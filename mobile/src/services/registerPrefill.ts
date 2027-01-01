import { withinTime } from './answerLimit';
import { apiRequest } from './api';
import { getPendingAttendanceRecords } from './database/localDatabase';

/**
 * Anmäld frånvaro in the app's register, as the web's register opens with it:
 * the pupils whose absence was reported before the lesson are marked Giltig,
 * and the teacher sees who and why.
 *
 * The gateway says which pupils (ids only: a teacher reads no absence report)
 * and what has been recorded for the lesson. NOTHING IS FILLED IN for a lesson
 * somebody has already registered, on the gateway or waiting in this phone's
 * queue, and nothing is filled in when that cannot be known: a mark made up by
 * the app would then stand beside, or be sent over, one a teacher made.
 */

export interface Prefill {
  /** The pupils with a reported absence covering the lesson: marked as such in the list, registered or not. */
  readonly reported: ReadonlySet<string>;
  /** Of them, the ones to mark Giltig: none for a lesson already registered. */
  readonly fill: readonly string[];
  /** One of the reads failed: the register says so. */
  readonly unread: boolean;
}

/* Each read has a time limit: one that is not answered counts as failed, and the register says so. */

function fetchReportedAbsences(lessonId: string): Promise<string[]> {
  return withinTime((signal) =>
    apiRequest<{ studentIds: string[] }>(`/api/v1/attendance/lessons/${encodeURIComponent(lessonId)}/reported-absences`, {
      noStore: true,
      signal,
    }),
  ).then((answer) => answer.studentIds);
}

function fetchRegistered(lessonId: string): Promise<boolean> {
  return withinTime((signal) =>
    apiRequest<{ records: { status: string }[] }>(`/api/v1/attendance/lessons/${encodeURIComponent(lessonId)}/records`, {
      noStore: true,
      signal,
    }),
    // UNKNOWN is no mark (a pupil moved off the lesson, or a mark taken back): the gateway counts such a lesson as open.
  ).then((answer) => answer.records.some((record) => record.status !== 'UNKNOWN'));
}

/** Marks of this lesson that the teacher has saved and the phone has not yet sent. */
async function queuedHere(lessonId: string, teacherId: string): Promise<boolean> {
  return (await getPendingAttendanceRecords(teacherId)).some((record) => record.lessonId === lessonId);
}

export async function fetchPrefill(lessonId: string, teacherId: string): Promise<Prefill> {
  const [reported, registered, queued] = await Promise.allSettled([
    fetchReportedAbsences(lessonId),
    fetchRegistered(lessonId),
    queuedHere(lessonId, teacherId),
  ]);
  const ids = reported.status === 'fulfilled' ? reported.value : [];
  const nobodyHas = registered.status === 'fulfilled' && !registered.value && queued.status === 'fulfilled' && !queued.value;
  return {
    reported: new Set(ids),
    fill: nobodyHas ? ids : [],
    unread: reported.status === 'rejected' || registered.status === 'rejected' || queued.status === 'rejected',
  };
}
