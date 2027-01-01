import { getPendingAttendanceRecords } from './database/localDatabase';
import { queuedLessonIds } from './queuedRegisters';
import type { PendingAttendanceRecord } from '../types';

jest.mock('./database/localDatabase', () => ({ getPendingAttendanceRecords: jest.fn() }));

const queue = jest.mocked(getPendingAttendanceRecords);
const record = (lessonId: string, retryCount: number) => ({ id: `${lessonId}-${retryCount}`, lessonId, retryCount }) as PendingAttendanceRecord;

it('names the lessons waiting to be sent, the teacher’s own, and not a refused one', async () => {
  queue.mockResolvedValue([record('l-1', 0), record('l-1', 0), record('l-2', 4), record('l-3', 5)]);

  await expect(queuedLessonIds('t1')).resolves.toEqual(new Set(['l-1', 'l-2']));
  expect(queue).toHaveBeenCalledWith('t1');
});

it('names none where nobody is signed in or the queue cannot be read', async () => {
  await expect(queuedLessonIds(null)).resolves.toEqual(new Set());
  expect(queue).not.toHaveBeenCalled();

  queue.mockRejectedValue(new Error('locked'));
  await expect(queuedLessonIds('t1')).resolves.toEqual(new Set());
});
