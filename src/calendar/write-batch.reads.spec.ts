import type { PrismaClient } from '@prisma/client';
import { reapplyActiveBatches } from '../publication/cancellation-batches.service';
import { DIRECT_REACH_UNANSWERED, requireDirectReachAnswered } from '../publication/direct-reach';
import { lessonMayHaveBlock } from './block-lessons';
import { gradeNumberingOf } from './lesson-judge';
import { beginBatch, endBatch } from './write-batch';

const YEAR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SCHOOL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/*
 * The reads a Ta in asks for every lesson it writes and the database answers the same each time (write-batch.ts): asked once for the transaction of a Ta in, and as always for a hand edit,
 * which has no batch. Each is held here at the statement: how many times it is sent.
 */
describe('what a Ta in asks once and a hand edit asks every time', () => {
  describe('the school`s answer about reaching families (requireDirectReachAnswered)', () => {
    const unanswered = [{ publishedAt: new Date('2096-08-01T10:00:00Z'), validFrom: new Date('2096-08-13T00:00:00Z'), validTo: new Date('2096-09-06T00:00:00Z'), acknowledgedAt: null, answered: false }];
    const ask = (tx: object) => requireDirectReachAnswered(tx as PrismaClient, { academicYearId: YEAR, mode: 'DIRECT', reached: 3 });

    it('asks the database once in a Ta in, and refuses every lesson that reaches a row while the school has not answered', async () => {
      const tx = { $queryRaw: jest.fn().mockResolvedValue(unanswered) };
      beginBatch(tx, { exclusive: true });
      await expect(ask(tx)).rejects.toMatchObject({ response: { code: DIRECT_REACH_UNANSWERED } });
      await expect(ask(tx)).rejects.toMatchObject({ response: { code: DIRECT_REACH_UNANSWERED } });
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      endBatch(tx);
    });

    it('asks every time in a hand edit', async () => {
      const tx = { $queryRaw: jest.fn().mockResolvedValue(unanswered) };
      await expect(ask(tx)).rejects.toBeDefined();
      await expect(ask(tx)).rejects.toBeDefined();
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('lets a lesson that reaches nothing, or a school in utkast, through without a statement', async () => {
      const tx = { $queryRaw: jest.fn().mockResolvedValue(unanswered) };
      beginBatch(tx, { exclusive: true });
      await requireDirectReachAnswered(tx as unknown as PrismaClient, { academicYearId: YEAR, mode: 'DIRECT', reached: 0 });
      await requireDirectReachAnswered(tx as unknown as PrismaClient, { academicYearId: YEAR, mode: 'DRAFT', reached: 5 });
      expect(tx.$queryRaw).not.toHaveBeenCalled();
      endBatch(tx);
    });
  });

  describe('the batches of cancelled lessons a propagation applies again (reapplyActiveBatches)', () => {
    const reapply = (tx: object) => reapplyActiveBatches(tx as PrismaClient, SCHOOL, YEAR, '2096-08-13', '2096-08-20', 'Europe/Stockholm');

    it('asks once whether the year has any, and not for the batches of each lesson, when it has none', async () => {
      const tx = { cancellationBatch: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) } };
      beginBatch(tx, { exclusive: true });
      expect(await reapply(tx)).toEqual([]);
      expect(await reapply(tx)).toEqual([]);
      expect(tx.cancellationBatch.count).toHaveBeenCalledTimes(1);
      expect(tx.cancellationBatch.findMany).not.toHaveBeenCalled();
      endBatch(tx);
    });

    it('reads the batches of the days as always when the year has one', async () => {
      const tx = { cancellationBatch: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([]) } };
      beginBatch(tx, { exclusive: true });
      await reapply(tx);
      await reapply(tx);
      expect(tx.cancellationBatch.count).toHaveBeenCalledTimes(1);
      expect(tx.cancellationBatch.findMany).toHaveBeenCalledTimes(2);
      endBatch(tx);
    });

    it('does not ask whether there are any in a hand edit: it reads the batches of the days', async () => {
      const tx = { cancellationBatch: { count: jest.fn(), findMany: jest.fn().mockResolvedValue([]) } };
      await reapply(tx);
      expect(tx.cancellationBatch.count).not.toHaveBeenCalled();
      expect(tx.cancellationBatch.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('whether a post can be in a block (lessonMayHaveBlock)', () => {
    const lesson = (group: string, subject: string) => ({ academicYearId: YEAR, studentGroupId: group, subjectId: subject });

    it('reads the posts of the year that are in a block once, and says no for a post that is in none', async () => {
      const tx = { teachingRequirement: { findMany: jest.fn().mockResolvedValue([{ studentGroupId: 'g1', subjectId: 's1' }]) } };
      beginBatch(tx, { exclusive: true });
      expect(await lessonMayHaveBlock(tx as unknown as PrismaClient, lesson('g1', 's1'))).toBe(true);
      expect(await lessonMayHaveBlock(tx as unknown as PrismaClient, lesson('g1', 's2'))).toBe(false);
      expect(await lessonMayHaveBlock(tx as unknown as PrismaClient, lesson('g2', 's1'))).toBe(false);
      expect(tx.teachingRequirement.findMany).toHaveBeenCalledTimes(1);
      expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { academicYearId: YEAR, blockId: { not: null } } }));
      endBatch(tx);
    });

    it('says yes in a hand edit, whatever the post, so that the block is read as always', async () => {
      const tx = { teachingRequirement: { findMany: jest.fn() } };
      expect(await lessonMayHaveBlock(tx as unknown as PrismaClient, lesson('g9', 's9'))).toBe(true);
      expect(tx.teachingRequirement.findMany).not.toHaveBeenCalled();
    });
  });

  describe('the year`s numbering of its grades (gradeNumberingOf)', () => {
    it('asks once in a Ta in, and answers NIOARIG for a year that says nothing', async () => {
      const tx = { academicYear: { findUnique: jest.fn().mockResolvedValue({ gradeNumbering: 'TIOARIG' }) } };
      beginBatch(tx, { exclusive: true });
      expect(await gradeNumberingOf(tx as unknown as PrismaClient, YEAR)).toBe('TIOARIG');
      expect(await gradeNumberingOf(tx as unknown as PrismaClient, YEAR)).toBe('TIOARIG');
      expect(tx.academicYear.findUnique).toHaveBeenCalledTimes(1);
      endBatch(tx);
      const silent = { academicYear: { findUnique: jest.fn().mockResolvedValue(null) } };
      beginBatch(silent, { exclusive: true });
      expect(await gradeNumberingOf(silent as unknown as PrismaClient, YEAR)).toBe('NIOARIG');
      endBatch(silent);
    });

    it('asks every time in a hand edit', async () => {
      const tx = { academicYear: { findUnique: jest.fn().mockResolvedValue({ gradeNumbering: 'NIOARIG' }) } };
      await gradeNumberingOf(tx as unknown as PrismaClient, YEAR);
      await gradeNumberingOf(tx as unknown as PrismaClient, YEAR);
      expect(tx.academicYear.findUnique).toHaveBeenCalledTimes(2);
    });
  });
});
