import { createTxMock } from '../../test/utils/prisma-mock';
import type { PrismaClient } from '@prisma/client';
import { applyPupilChange, type PlannedChange, type PupilRow } from './apply';

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const PUPIL = '44444444-4444-4444-8444-444444444444';
const CLASS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW_CLASS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const YEAR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const NEXT_YEAR = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

const pupil: PupilRow = { role: 'STUDENT', isActive: true, studentGroupId: NOW_CLASS };
const move: PlannedChange = { studentId: PUPIL, kind: 'MOVE', studentGroupId: CLASS };

function world(group: { kind: string; academicYearId: string } | null = { kind: 'CLASS', academicYearId: YEAR }) {
  const tx = createTxMock();
  tx.studentGroup!.findUnique!.mockResolvedValue(group);
  tx.academicYear!.findMany!.mockResolvedValue([
    { id: YEAR, startDate: new Date('2026-08-17'), isActive: true, predecessorId: null },
    { id: NEXT_YEAR, startDate: new Date('2027-08-16'), isActive: false, predecessorId: YEAR },
  ]);
  const apply = (change: PlannedChange, row: PupilRow | null = pupil) =>
    applyPupilChange(tx as unknown as PrismaClient, SCHOOL, change, row);
  return { tx, apply };
}

describe('applyPupilChange', () => {
  it.each([
    ['no row', null],
    ['not a pupil', { ...pupil, role: 'TEACHER' }],
    ['not active', { ...pupil, isActive: false }],
  ])('refuses and writes nothing for %s', async (_, row) => {
    const { tx, apply } = world();
    await expect(apply(move, row)).resolves.toEqual({ refused: 'PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL' });
    expect(tx.user!.update).not.toHaveBeenCalled();
  });

  it('ends a pupil by deactivating, and touches nothing else', async () => {
    const { tx, apply } = world();
    await expect(apply({ studentId: PUPIL, kind: 'END', studentGroupId: null })).resolves.toEqual({ refused: null });
    expect(tx.user!.update!.mock.calls).toEqual([[{ where: { id: PUPIL }, data: { isActive: false } }]]);
    expect(tx.studentGroup!.findUnique).not.toHaveBeenCalled();
  });

  it('refuses a plan whose class was deleted, without asking for one', async () => {
    const { tx, apply } = world();
    await expect(apply({ ...move, studentGroupId: null })).resolves.toEqual({ refused: 'PUPIL_CHANGE_CLASS_GONE' });
    expect(tx.studentGroup!.findUnique).not.toHaveBeenCalled();
    expect(tx.user!.update).not.toHaveBeenCalled();
  });

  it.each([
    ['is gone', null],
    ['is no class', { kind: 'TEACHING_GROUP', academicYearId: YEAR }],
  ])('refuses a class that %s', async (_, group) => {
    const { tx, apply } = world(group);
    await expect(apply(move)).resolves.toEqual({ refused: 'PUPIL_CHANGE_CLASS_GONE' });
    expect(tx.user!.update).not.toHaveBeenCalled();
  });

  it('refuses a class of another läsår than the active one', async () => {
    const { tx, apply } = world({ kind: 'CLASS', academicYearId: NEXT_YEAR });
    await expect(apply(move)).resolves.toEqual({ refused: 'PUPIL_CHANGE_CLASS_NOT_THIS_YEAR' });
    expect(tx.user!.update).not.toHaveBeenCalled();
  });

  it('refuses the class the pupil is already in', async () => {
    const { tx, apply } = world();
    await expect(apply(move, { ...pupil, studentGroupId: CLASS })).resolves.toEqual({ refused: 'PUPIL_CHANGE_ALREADY_IN_CLASS' });
    expect(tx.user!.update).not.toHaveBeenCalled();
  });

  // A start is for a pupil in no class: one given a class by hand since (next year's keeps a plan) is not moved back.
  it('refuses a start for a pupil who has a class', async () => {
    const { tx, apply } = world();
    await expect(apply({ ...move, kind: 'START' })).resolves.toEqual({ refused: 'PUPIL_CHANGE_START_HAS_A_CLASS' });
    expect(tx.user!.update).not.toHaveBeenCalled();
  });

  it.each([
    ['a move', 'MOVE' as const, pupil],
    ['a start', 'START' as const, { ...pupil, studentGroupId: null }],
  ])('makes %s by the write a hand change makes', async (_, kind, row) => {
    const { tx, apply } = world();
    await expect(apply({ studentId: PUPIL, kind, studentGroupId: CLASS }, row)).resolves.toEqual({ refused: null });
    expect(tx.user!.update!.mock.calls).toEqual([[{ where: { id: PUPIL }, data: { studentGroupId: CLASS } }]]);
  });
});
