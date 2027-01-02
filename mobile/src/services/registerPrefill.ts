import { withinTime } from './answerLimit';
import { apiRequest } from './api';
import { getPendingAttendanceRecords } from './database/localDatabase';
import { MAX_RETRIES } from './sync/retries';
import type { AttendanceStatus, PendingAttendanceRecord } from '../types';

/**
 * What the app's register opens with: the marks the lesson already holds, and
 * anmäld frånvaro as the web's register opens with it: the pupils whose absence
 * was reported before the lesson are marked Giltig, and the teacher sees who
 * and why.
 *
 * The saved marks are the gateway's and, over them, the ones waiting in this
 * phone's queue that will still be sent; of two for one pupil the later one, as
 * the gateway itself decides it. The screen shows them and sends none of them
 * again: a mark nobody here changed is never written over what was saved since.
 * Where the gateway or the queue cannot be read, that is said, so the screen
 * never shows an unread register as an empty one.
 *
 * The gateway says which pupils are reported (ids only: a teacher reads no
 * absence report). NOTHING IS FILLED IN for a lesson somebody has already
 * registered, on the gateway or waiting in this phone's queue, and nothing is
 * filled in when that cannot be known: a mark made up by the app would then
 * stand beside, or be sent over, one a teacher made.
 */

export interface Prefill {
  /** The pupils with a reported absence covering the lesson: marked as such in the list, registered or not. */
  readonly reported: ReadonlySet<string>;
  /** Of them, the ones to mark Giltig: none for a lesson already registered. */
  readonly fill: readonly string[];
  /** The marks already saved, as far as they could be read. */
  readonly stored: ReadonlyMap<string, AttendanceStatus>;
  /** The saved marks could not all be read: what is not shown may still be saved. */
  readonly storedUnread: boolean;
  /** The gateway could not be read, and what `stored` holds waits in this phone's queue. */
  readonly onlyQueued: boolean;
  /** One of the reads failed, so that the reported absences may not be filled in: the register says so. */
  readonly unread: boolean;
}

/** One mark the gateway holds; UNKNOWN is no mark. */
interface RecordedMark {
  readonly studentId: string;
  readonly status: 'PRESENT' | 'ABSENT' | 'LATE' | 'EXCUSED' | 'UNKNOWN';
  readonly recordedAt: string | null;
}

const STATUS_FROM_API: Record<Exclude<RecordedMark['status'], 'UNKNOWN'>, AttendanceStatus> = {
  PRESENT: 'present',
  ABSENT: 'absent',
  LATE: 'late',
  EXCUSED: 'excused',
};

/* Each read has a time limit: one that is not answered counts as failed, and the register says so. */

function fetchReportedAbsences(lessonId: string): Promise<string[]> {
  return withinTime((signal) =>
    apiRequest<{ studentIds: string[] }>(`/api/v1/attendance/lessons/${encodeURIComponent(lessonId)}/reported-absences`, {
      noStore: true,
      signal,
    }),
  ).then((answer) => answer.studentIds);
}

function fetchRecords(lessonId: string): Promise<RecordedMark[]> {
  return withinTime((signal) =>
    apiRequest<{ records: RecordedMark[] }>(`/api/v1/attendance/lessons/${encodeURIComponent(lessonId)}/records`, {
      noStore: true,
      signal,
    }),
  ).then((answer) => answer.records ?? Promise.reject(new Error('The answer holds no records.')));
}

/** Marks of this lesson that the teacher has saved and the phone has not yet sent, oldest first. */
async function queuedHere(lessonId: string, teacherId: string): Promise<PendingAttendanceRecord[]> {
  return (await getPendingAttendanceRecords(teacherId)).filter((record) => record.lessonId === lessonId);
}

function storedMarks(records: readonly RecordedMark[], queued: readonly PendingAttendanceRecord[]): Map<string, AttendanceStatus> {
  const marks = new Map<string, { status: AttendanceStatus; at: number }>();
  for (const record of records) {
    // UNKNOWN is no mark (a pupil moved off the lesson, or a mark taken back): the gateway counts such a lesson as open.
    if (record.status === 'UNKNOWN') continue;
    const at = record.recordedAt === null ? 0 : Date.parse(record.recordedAt);
    marks.set(record.studentId, { status: STATUS_FROM_API[record.status], at });
  }
  for (const record of queued) {
    // One the gateway has refused for good will never be saved.
    if (record.retryCount >= MAX_RETRIES) continue;
    const at = Date.parse(record.timestamp);
    const held = marks.get(record.studentId);
    if (held === undefined || held.at <= at) marks.set(record.studentId, { status: record.status, at });
  }
  return new Map([...marks].map(([studentId, mark]) => [studentId, mark.status]));
}

export async function fetchPrefill(lessonId: string, teacherId: string): Promise<Prefill> {
  const [reported, records, queued] = await Promise.allSettled([
    fetchReportedAbsences(lessonId),
    fetchRecords(lessonId),
    queuedHere(lessonId, teacherId),
  ]);
  const ids = reported.status === 'fulfilled' ? reported.value : [];
  const held = records.status === 'fulfilled' ? records.value : [];
  const waiting = queued.status === 'fulfilled' ? queued.value : [];
  const storedUnread = records.status === 'rejected' || queued.status === 'rejected';
  const nobodyHas = !storedUnread && waiting.length === 0 && !held.some((record) => record.status !== 'UNKNOWN');
  const stored = storedMarks(held, waiting);
  return {
    reported: new Set(ids),
    fill: nobodyHas ? ids : [],
    stored,
    storedUnread,
    onlyQueued: records.status === 'rejected' && stored.size > 0,
    unread: reported.status === 'rejected' || storedUnread,
  };
}
