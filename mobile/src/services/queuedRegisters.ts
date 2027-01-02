import { getPendingAttendanceRecords } from './database/localDatabase';
import { MAX_RETRIES } from './sync/retries';

/**
 * The lessons whose register is saved on this phone and still to be sent: the list of open lessons says so and does not
 * open them, and the schedule does not count them. A refused register is not among them: the banner names it, and its
 * lesson is as open as any. None where the queue cannot be read.
 */
export async function queuedLessonIds(teacherId: string | null): Promise<ReadonlySet<string>> {
  if (!teacherId) return new Set();
  try {
    const records = await getPendingAttendanceRecords(teacherId);
    return new Set(records.filter((record) => record.retryCount < MAX_RETRIES).map((record) => record.lessonId));
  } catch {
    return new Set();
  }
}
