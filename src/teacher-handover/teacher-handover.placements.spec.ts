import { Prisma, type PrismaClient } from '@prisma/client';
import { putBackPlacements, refusesThePlacement, type TakenPlacements } from './teacher-handover.placements';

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
  teacherId: null,
};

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

const items = [{ lessonId: 'l1', taken: { fp: true as const, pl: [ROW] }, whole: true, generated: true }];

describe('what a förläggning may be refused for (V2b2, granskningen H3)', () => {
  it.each(REFUSALS)('is the database saying no to the row: %s', (_name, error) => {
    expect(refusesThePlacement(error)).toBe(true);
  });

  it.each(NOT_REFUSALS)('says nothing about the row: %s', (_name, error) => {
    expect(refusesThePlacement(error)).toBe(false);
  });

  it('leaves a refused förläggning away, says its lesson, and takes the lesson off it, with the rest of the step standing', async () => {
    const { tx, run, updateMany } = txThatFails(statementError('P2039', 'FP409'));
    await expect(putBackPlacements(tx, 's1', items)).resolves.toEqual(['l1']);
    expect(run).toEqual(['SAVEPOINT handover_placement', 'ROLLBACK TO']);
    expect(updateMany).toHaveBeenLastCalledWith({ where: { id: { in: ['l1'] } }, data: { fromPlacement: false, isGenerated: false } });
  });

  it.each(NOT_REFUSALS)('throws on what is not a refusal, so that the step is tried again and the förläggning is not lost: %s', async (_name, error) => {
    const { tx, run } = txThatFails(error);
    await expect(putBackPlacements(tx, 's1', items)).rejects.toBe(error);
    expect(run).toEqual(['SAVEPOINT handover_placement']);
  });
});
