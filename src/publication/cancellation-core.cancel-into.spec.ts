import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { cancelInto } from './cancellation-core';

/**
 * The plans of the keys (E9, L-1, g580): a bulk avbokning writes a row of its batch for each lesson it cancels, each checked against its lesson by key, and a connection that kept
 * a sequential plan for that key from tables of a page or two reads the whole table for each (plan-hygiene.ts, DEPLOYMENT.md §47). The plans are thrown away right before the
 * rows are written when they are 200 or more, with bitmap scans off around the write.
 */
describe('cancelInto: the plans of the keys', () => {
  let tx: TxMock;
  const SCHOOL = '33333333-3333-4333-8333-333333333333';
  const BATCH = '44444444-4444-4444-8444-444444444444';
  const selection = { cause: 'MANUAL', name: 'Provdag' } as never;
  const lessons = (n: number) => Array.from({ length: n }, (_, index) => ({ id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, note: null }) as never);
  /** What was sent, in order: the helper's statements (tagged templates) and the writes of the batch, as one short word each. */
  const order = (): string[] => {
    const entries = [
      ...(tx.$executeRaw.mock.calls as unknown[][]).map((call, index) => ({ at: tx.$executeRaw.mock.invocationCallOrder[index]!, text: (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : String(call[0])).trim() })),
      ...tx.cancellationBatchLesson.createMany.mock.invocationCallOrder.map((at) => ({ at, text: 'createMany' })),
      ...tx.calendarLesson.updateMany.mock.invocationCallOrder.map((at) => ({ at, text: 'updateMany' })),
    ];
    return entries.sort((a, b) => a.at - b.at).map((entry) => entry.text).filter((text) => !text.startsWith('SET LOCAL'));
  };
  beforeEach(() => {
    tx = createTxMock();
    tx.$executeRaw.mockResolvedValue(0);
    tx.cancellationBatchLesson.createMany.mockResolvedValue({ count: 0 });
  });

  it('throws the plans away right before the rows of the batch at 200 lessons', async () => {
    tx.calendarLesson.updateMany.mockResolvedValue({ count: 200 });
    await cancelInto(tx as never, SCHOOL, BATCH, selection, lessons(200));
    expect(order()).toEqual(['SELECT app.analyze_lesson_parents()', 'SELECT app.analyze_lesson_children()', 'DISCARD PLANS', 'createMany', 'updateMany']);
  });

  it('sends nothing of the kind for 199 lessons', async () => {
    tx.calendarLesson.updateMany.mockResolvedValue({ count: 199 });
    await cancelInto(tx as never, SCHOOL, BATCH, selection, lessons(199));
    expect(order()).toEqual(['createMany', 'updateMany']);
  });

  it('writes a month of a school’s lessons in pieces of 250 (docs/DEPLOYMENT.md §5.5), each once, before they are cancelled', async () => {
    tx.calendarLesson.updateMany.mockResolvedValue({ count: 260 });
    await cancelInto(tx as never, SCHOOL, BATCH, selection, lessons(260));
    const pieces = tx.cancellationBatchLesson.createMany.mock.calls.map((call) => (call[0] as { data: { calendarLessonId: string }[] }).data);
    expect(pieces.map((piece) => piece.length)).toEqual([250, 10]);
    expect(new Set(pieces.flat().map((row) => row.calendarLessonId)).size).toBe(260);
    expect(order().slice(-3)).toEqual(['createMany', 'createMany', 'updateMany']);
  });
});
