import { Prisma, type PrismaClient } from '@prisma/client';
import { putBackPlacements, refusesThePlacement, takePlacements, type TakenPlacements } from './teacher-handover.placements';

/** An error as @prisma/adapter-pg hands a statement's over: the SQLSTATE under meta.driverAdapterError.cause. */
const statementError = (code: string, state: string): Prisma.PrismaClientKnownRequestError =>
  new Prisma.PrismaClientKnownRequestError(`Code: \`${state}\``, { code, clientVersion: '7', meta: { driverAdapterError: { cause: { originalCode: state } } } });

const REFUSALS: [string, unknown][] = [
  ['the placement trigger (FP409)', statementError('P2039', 'FP409')],
  ['the block placement trigger (BP409)', statementError('P2039', 'BP409')],
  ['a unique key', new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: '7' })],
  ['a foreign key', new Prisma.PrismaClientKnownRequestError('gone', { code: 'P2003', clientVersion: '7' })],
  ['a check of the row', statementError('P2039', '23514')],
  ['a raw unique key', statementError('P2010', '23505')],
];

const NOT_REFUSALS: [string, unknown][] = [
  ['a lock it did not get', statementError('P2010', '55P03')],
  ['a deadlock', new Prisma.PrismaClientKnownRequestError('deadlock', { code: 'P2034', clientVersion: '7' })],
  ['a deadlock the driver names', statementError('P2039', '40P01')],
  ['a statement out of time', statementError('P2010', '57014')],
  ['a transaction out of time', new Prisma.PrismaClientKnownRequestError('expired', { code: 'P2028', clientVersion: '7' })],
  ['a lost connection', new Prisma.PrismaClientKnownRequestError('gone', { code: 'P1017', clientVersion: '7' })],
  ['row security', statementError('P2039', '42501')],
  ['anything else', new Error('unexpected')],
];

const ROW: NonNullable<TakenPlacements['pl']>[number] = {
  id: 'p1',
  requirementId: 'r1',
  dayOfWeek: 1,
  startTime: '08:00',
  minutes: 60,
  roomId: null,
  recurrence: 'ALL_WEEKS',
  teacher: null,
};

const RUN = { schoolId: 's1', fromId: 'leaving', toId: 'successor' };

/** A transaction whose förläggning write fails with what it is given. */
const txThatFails = (error: unknown) => {
  const run: string[] = [];
  const tx = {
    $executeRaw: jest.fn(async (strings: TemplateStringsArray) => {
      run.push(strings.join('?').split(' ').slice(0, 2).join(' '));
      return 0;
    }),
    masterLesson: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    teachingRequirement: { findMany: jest.fn().mockResolvedValue([]) },
    teachingRequirementPlacement: { create: jest.fn().mockRejectedValue(error) },
  } as unknown as PrismaClient;
  return { tx, run, updateMany: (tx as unknown as { masterLesson: { updateMany: jest.Mock } }).masterLesson.updateMany };
};

const items = [{ lessonId: 'l1', taken: { fp: true as const, pl: [ROW] }, whole: true, generated: true, leadId: 'own' }];

describe('what a förläggning may be refused for (V2b2, granskningen H3)', () => {
  it.each(REFUSALS)('is the database saying no to the row: %s', (_name, error) => {
    expect(refusesThePlacement(error)).toBe(true);
  });

  it.each(NOT_REFUSALS)('says nothing about the row: %s', (_name, error) => {
    expect(refusesThePlacement(error)).toBe(false);
  });

  it('leaves a refused förläggning away, says its lesson, and takes the lesson off it, with the rest of the step standing', async () => {
    const { tx, run, updateMany } = txThatFails(statementError('P2039', 'FP409'));
    await expect(putBackPlacements(tx, RUN, items)).resolves.toEqual(['l1']);
    expect(run).toEqual(['SAVEPOINT handover_placement', 'ROLLBACK TO']);
    expect(updateMany).toHaveBeenLastCalledWith({ where: { id: { in: ['l1'] } }, data: { fromPlacement: false, isGenerated: false } });
  });

  it.each<[NonNullable<TakenPlacements['pl']>[number]['teacher'], string | null]>([
    ['FROM', 'leaving'],
    ['TO', 'successor'],
    ['LEAD', 'own'],
    [null, null],
  ])('lays the row back for the teacher its mark names: %s', async (teacher, teacherId) => {
    const { tx } = txThatFails(new Error('unused'));
    const create = (tx as unknown as { teachingRequirementPlacement: { create: jest.Mock } }).teachingRequirementPlacement.create.mockResolvedValue({ id: 'p1' });
    (tx as unknown as { teachingRequirement: { findMany: jest.Mock } }).teachingRequirement.findMany.mockResolvedValue([{ id: 'r1', teacherId, coTeacherId: null, shares: [] }]);
    (tx as unknown as { $queryRaw: jest.Mock }).$queryRaw = jest.fn().mockResolvedValue([]);
    await expect(putBackPlacements(tx, RUN, [{ ...items[0]!, taken: { fp: true, pl: [{ ...ROW, teacher }] } }])).resolves.toEqual([]);
    expect(create).toHaveBeenCalledWith({ data: { id: 'p1', requirementId: 'r1', dayOfWeek: 1, startTime: new Date('1970-01-01T08:00:00.000Z'), minutes: 60, roomId: null, recurrence: 'ALL_WEEKS', teacherId, schoolId: 's1' }, select: { id: true } });
  });

  it.each(NOT_REFUSALS)('throws on what is not a refusal, so that the step is tried again and the förläggning is not lost: %s', async (_name, error) => {
    const { tx, run } = txThatFails(error);
    await expect(putBackPlacements(tx, RUN, items)).rejects.toBe(error);
    expect(run).toEqual(['SAVEPOINT handover_placement']);
  });
});

describe('which förläggning a cut takes (V2b2, granskningen L5)', () => {
  const lesson = { id: 'l1', studentGroupId: 'g1', subjectId: 's1', dayOfWeek: 1, startTime: new Date('1970-01-01T08:00:00.000Z'), endTime: new Date('1970-01-01T09:00:00.000Z'), recurrence: 'ALL_WEEKS' as const, roomId: 'room-a', teacherId: 'leaving', fromPlacement: true };
  const taking = async (rows: Array<{ id: string; roomId: string | null; teacherId: string | null }>) => {
    const tx = {
      teachingRequirement: { findMany: jest.fn().mockResolvedValue([{ id: 'r1', studentGroupId: 'g1', subjectId: 's1', blockId: null }]) },
      teachingRequirementPlacement: {
        findMany: jest.fn().mockResolvedValue(rows.map((row) => ({ requirementId: 'r1', dayOfWeek: 1, startTime: lesson.startTime, minutes: 60, recurrence: 'ALL_WEEKS', ...row }))),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      masterLesson: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    } as unknown as PrismaClient;
    return (await takePlacements(tx, { academicYearId: 'y1', fromId: 'leaving', toId: 'successor' }, [lesson])).get('l1')!.pl?.map((row) => [row.id, row.teacher]);
  };

  it('takes the row of the lesson\'s room, or one that names no room, and never one of another room', async () => {
    await expect(taking([{ id: 'other-room', roomId: 'room-b', teacherId: null }, { id: 'own', roomId: 'room-a', teacherId: null }])).resolves.toEqual([['own', null]]);
    await expect(taking([{ id: 'no-room', roomId: null, teacherId: null }])).resolves.toEqual([['no-room', null]]);
    await expect(taking([{ id: 'other-room', roomId: 'room-b', teacherId: null }])).resolves.toBeUndefined();
  });

  it('takes no row of a third teacher, and keeps of a shared post\'s row whose it was, the leaving teacher\'s also after the post has moved', async () => {
    await expect(taking([{ id: 'third', roomId: 'room-a', teacherId: 'somebody' }])).resolves.toBeUndefined();
    await expect(taking([{ id: 'moved', roomId: 'room-a', teacherId: 'successor' }])).resolves.toEqual([['moved', 'FROM']]);
    await expect(taking([{ id: 'still', roomId: 'room-a', teacherId: 'leaving' }])).resolves.toEqual([['still', 'FROM']]);
  });
});

describe('a shared post\'s förläggning at Ångra allt (V2b2, granskningen L5)', () => {
  it('stays away when its teacher is no longer on the post, and its lesson is said', async () => {
    const { tx } = txThatFails(new Error('unused'));
    const create = (tx as unknown as { teachingRequirementPlacement: { create: jest.Mock } }).teachingRequirementPlacement.create;
    (tx as unknown as { teachingRequirement: { findMany: jest.Mock } }).teachingRequirement.findMany.mockResolvedValue([{ id: 'r1', teacherId: 'somebody', coTeacherId: null, shares: [] }]);
    await expect(putBackPlacements(tx, RUN, [{ ...items[0]!, taken: { fp: true, pl: [{ ...ROW, teacher: 'FROM' }] } }])).resolves.toEqual(['l1']);
    expect(create).not.toHaveBeenCalled();
  });
});
