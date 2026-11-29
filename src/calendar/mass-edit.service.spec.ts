import { BadRequestException, ConflictException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { MassEditService } from './mass-edit.service';
import type { MassEditDto } from './dto/mass-edit.dto';

/**
 * E5b: what the service does around the loop (mass-edit-plan.ts holds the loop against every small world, and scripts/test/probe-mangd.ts holds the whole of it against a
 * real database and the real judge): a refused lesson is rolled back to its savepoint and said, a request that is not a refusal ends whole, the question in Direkt is
 * kept by a question and ends a request, the lessons that cannot go are set aside only when they are clashes, and the undo is the request that puts back what each
 * lesson held, in the reverse order.
 */

const YEAR = '11111111-1111-4111-8111-111111111111';
const user = { userId: 'u1', schoolId: 's1', authId: 'a1' } as unknown as AuthenticatedUser;
const clock = (hour: number) => new Date(Date.UTC(1970, 0, 1, hour, 0));

const row = (id: string, hour: number, over: Record<string, unknown> = {}) => ({
  id,
  academicYearId: YEAR,
  dayOfWeek: 2,
  startTime: clock(hour),
  endTime: clock(hour + 1),
  roomId: 'r1',
  teacherId: 't1',
  coTeacherId: null,
  isLocked: false,
  isParked: false,
  ...over,
});

const refused = (reasons = 'TEACHER', code = 'MASTER_LESSON_REFUSED') => new ConflictException({ message: 'Krock.', code, params: { reason: reasons.split(',')[0], reasons } });
const asked = () => new ConflictException({ message: 'Fråga.', code: 'DIRECT_REACH_UNANSWERED', params: {} });

function build(rows: ReturnType<typeof row>[], updateIn: jest.Mock) {
  const statements: string[] = [];
  const calls: string[] = [];
  const tx = {
    $executeRawUnsafe: jest.fn(async (sql: string) => {
      statements.push(sql);
      return 0;
    }),
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async () => [{ mode: 'DIRECT' }]),
    masterLesson: { findMany: jest.fn(async () => rows) },
  };
  const prisma = { withRls: jest.fn(async (_user: unknown, work: (t: unknown) => Promise<unknown>) => work(tx)) };
  const versions = {
    snapshotInTransaction: jest.fn(async () => {
      calls.push('version');
      return { id: 'v-1' };
    }),
  };
  const masters = {
    updateIn: jest.fn(async (...args: unknown[]) => {
      calls.push('write');
      return updateIn(...args);
    }),
  };
  const service = new MassEditService(prisma as never, masters as never, versions as never);
  return { service, statements, calls, versions, masters, tx };
}

/** A hand edit that answers what each lesson's patch is told to: a result, or a thrown refusal. */
const writes = (by: Record<string, unknown | (() => never)>) =>
  jest.fn(async (_tx: unknown, id: string, patch: Record<string, unknown>) => {
    const answer = by[id];
    // Setting a lesson aside is never a clash (it occupies nothing), whatever the lesson was refused for.
    if (typeof answer === 'function' && patch['isParked'] !== true) return (answer as () => never)();
    return answer ?? { id, dayOfWeek: patch['dayOfWeek'] ?? 2, startTime: patch['startTime'] ?? '08:00', endTime: patch['endTime'] ?? '09:00', roomId: 'r1', teacherId: patch['teacherId'] ?? 't1', coTeacherId: null, isLocked: patch['isLocked'] ?? false, isParked: false };
  });

const L1 = '00000000-0000-4000-8000-000000000001';
const L2 = '00000000-0000-4000-8000-000000000002';
const L3 = '00000000-0000-4000-8000-000000000003';
const dto = (items: Array<{ lessonId: string; patch: Record<string, unknown> }>, over: Partial<MassEditDto> = {}): MassEditDto => ({ items, ...over }) as MassEditDto;

describe('MassEditService', () => {
  it('saves the safety version before the first write, and writes each lesson in a savepoint it releases', async () => {
    const { service, calls, statements } = build([row(L1, 8)], writes({}));
    const result = await service.edit(dto([{ lessonId: L1, patch: { teacherId: 't2' } }]), user);
    expect(calls).toEqual(['version', 'write']);
    expect(statements).toEqual(['SAVEPOINT mass_edit_1', 'RELEASE SAVEPOINT mass_edit_1']);
    expect(result).toMatchObject({ going: 1, clashing: 0, versionId: 'v-1', dryRun: false });
  });

  it('rolls a lesson the judge refuses back to its savepoint and says why, and cancels by default with the two numbers (nothing is kept: the error rolls the transaction back)', async () => {
    const { service, statements } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: () => { throw refused('TEACHER,ROOM'); } }));
    const error = await service.edit(dto([{ lessonId: L1, patch: { teacherId: 't2' } }, { lessonId: L2, patch: { teacherId: 't2' } }]), user).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'MASS_EDIT_HAS_CLASHES', params: { going: 1, clashing: 1 } });
    // The refused lesson's savepoint was rolled back (the second pass tries it once more) and released.
    expect(statements.filter((sql) => sql.startsWith('ROLLBACK TO SAVEPOINT')).length).toBeGreaterThanOrEqual(1);
  });

  it('says the reasons the judge named, lesson by lesson, in the order the request gave them, in a dry run that writes no version and keeps nothing', async () => {
    const { service, versions } = build([row(L1, 8), row(L2, 9), row(L3, 10)], writes({ [L1]: () => { throw refused('TEACHER,ROOM'); }, [L3]: () => { throw refused('FRAME', 'MASTER_LESSON_REFUSED'); } }));
    const result = await service.edit(dto([L1, L2, L3].map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } })), { dryRun: true, onClash: 'PARK' }), user);
    expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    expect(result).toMatchObject({ dryRun: true, going: 1, clashing: 2, parked: 0, versionId: null, undo: [] });
    expect(result.lessons).toEqual([
      { lessonId: L1, status: 'REFUSED', code: 'MASTER_LESSON_REFUSED', message: 'Krock.', reasons: ['TEACHER', 'ROOM'] },
      { lessonId: L2, status: 'APPLIED' },
      { lessonId: L3, status: 'REFUSED', code: 'MASTER_LESSON_REFUSED', message: 'Krock.', reasons: ['FRAME'] },
    ]);
  });

  it('sets aside what clashes, and only that: a lesson somebody else has changed, or a lesson from a förläggning, is said and left as it is', async () => {
    const { service, masters } = build(
      [row(L1, 8), row(L2, 9), row(L3, 10)],
      writes({ [L1]: () => { throw refused('TEACHER'); }, [L2]: () => { throw refused('', 'LESSON_CHANGED'); }, [L3]: () => { throw refused('', 'LESSON_IS_PLACED'); } }),
    );
    const result = await service.edit(dto([L1, L2, L3].map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } })), { onClash: 'PARK' }), user);
    const parkings = masters.updateIn.mock.calls.filter((call) => (call[2] as Record<string, unknown>)['isParked'] === true).map((call) => call[1]);
    expect(parkings).toEqual([L1]);
    expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.code])).toEqual([
      [L1, 'PARKED', 'MASTER_LESSON_REFUSED'],
      [L2, 'REFUSED', 'LESSON_CHANGED'],
      [L3, 'REFUSED', 'LESSON_IS_PLACED'],
    ]);
    expect(result).toMatchObject({ going: 0, clashing: 3, parked: 1 });
    // The one that was parked is the one thing written, and its undo puts it back where it stood.
    expect(result.undo).toEqual([{ lessonId: L1, patch: { isParked: false, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', expected: { isParked: true } } }]);
  });

  it('ends the request for anything that is not a refusal, after the savepoint is rolled back, and for the question in Direkt in a write', async () => {
    const boom = build([row(L1, 8)], writes({ [L1]: () => { throw new Error('boom'); } }));
    await expect(boom.service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }]), user)).rejects.toThrow('boom');
    expect(boom.statements).toEqual(['SAVEPOINT mass_edit_1', 'ROLLBACK TO SAVEPOINT mass_edit_1', 'RELEASE SAVEPOINT mass_edit_1']);
    const question = build([row(L1, 8)], writes({ [L1]: () => { throw asked(); } }));
    await expect(question.service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }]), user)).rejects.toMatchObject({ response: { code: 'DIRECT_REACH_UNANSWERED' } });
  });

  it("ends the request with the year's own 409 (R6, ROLLOVER_NOT_ACTIVATED) in a write and in a dry run: it is not a clash to be counted, set aside or cancelled with the two numbers", async () => {
    const notActivated = () => new ConflictException({ message: 'Aktivera föregående år först.', code: 'ROLLOVER_NOT_ACTIVATED', params: {} });
    for (const over of [{}, { dryRun: true }, { onClash: 'PARK' as const }]) {
      const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: () => { throw notActivated(); } }));
      await expect(service.edit(dto([L1, L2].map((lessonId) => ({ lessonId, patch: { isLocked: true } })), over), user)).rejects.toMatchObject({ response: { code: 'ROLLOVER_NOT_ACTIVATED' } });
      // Nothing after the first lesson was tried: the request ended there.
      expect(masters.updateIn).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the write a question is thrown after, in a dry run, so that the lessons after it are judged with it there', async () => {
    const { service, statements } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: () => { throw asked(); } }));
    const result = await service.edit(dto([L1, L2].map((lessonId) => ({ lessonId, patch: { isLocked: true } })), { dryRun: true }), user);
    expect(result).toMatchObject({ going: 2, clashing: 0 });
    // Released and not rolled back: its write stands (until the whole is rolled back).
    expect(statements.filter((sql) => sql.startsWith('ROLLBACK TO SAVEPOINT'))).toEqual([]);
  });

  it('makes the undo the request that puts back what each lesson held, in the reverse order, expecting what the change gave, and takes off the lock a move put on', async () => {
    const { service } = build(
      [row(L1, 8), row(L2, 9)],
      writes({
        // L2's write locked it as it moved it: the answer says so.
        [L2]: { id: L2, dayOfWeek: 3, startTime: '09:00', endTime: '10:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: true, isParked: false },
      }),
    );
    const result = await service.edit(
      dto([
        { lessonId: L1, patch: { teacherId: 't2', propagate: false } },
        { lessonId: L2, patch: { dayOfWeek: 3 } },
      ]),
      user,
    );
    // Written in the order made (L1 then L2, nothing waits for anything), undone in the reverse.
    expect(result.undo).toEqual([
      { lessonId: L2, patch: { dayOfWeek: 2, isLocked: false, expected: { dayOfWeek: 3, isLocked: true } } },
      { lessonId: L1, patch: { teacherId: 't1', propagate: false, expected: { teacherId: 't2' } } },
    ]);
  });

  it('refuses a lesson named twice before it reads anything, and a lesson that is not found with 404', async () => {
    const twice = build([row(L1, 8)], writes({}));
    await expect(twice.service.edit(dto([{ lessonId: L1, patch: {} }, { lessonId: L1, patch: {} }]), user)).rejects.toBeInstanceOf(BadRequestException);
    expect(twice.tx.masterLesson.findMany).not.toHaveBeenCalled();
    const missing = build([row(L1, 8)], writes({}));
    await expect(missing.service.edit(dto([{ lessonId: L1, patch: {} }, { lessonId: L2, patch: {} }]), user)).rejects.toMatchObject({ status: 404 });
    expect(missing.versions.snapshotInTransaction).not.toHaveBeenCalled();
  });

  it('writes nothing, and keeps no version, when every lesson is refused and none can be set aside', async () => {
    const { service } = build([row(L1, 8)], writes({ [L1]: () => { throw refused('', 'LESSON_CHANGED'); } }));
    const result = await service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }], { onClash: 'PARK' }), user);
    expect(result).toMatchObject({ going: 0, clashing: 1, parked: 0, versionId: null });
  });
});
