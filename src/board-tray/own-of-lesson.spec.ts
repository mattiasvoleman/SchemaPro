import type { PrismaClient } from '@prisma/client';
import { attendanceOf, readOwnOfLessons, type OwnOfLesson } from './own-of-lesson';

/*
 * K3b (skiva 12, 2026-12-14): det en parkerad lektion har som dess post inte säger, och vad ett rum får veta om den. Modulen hade 67 % i nattens mutationsmått: frågan
 * (vilka kolumner som läses) och ordningen på klasserna och eleverna prövades inte. En klass som tappas ur frågan gör ett rum för strängt eller för milt vid *Ta in*.
 */

const own = (over: Partial<OwnOfLesson> = {}): OwnOfLesson => ({
  id: 'm1',
  coTeacherId: null,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  extraGroups: [],
  participants: [],
  ...over,
});

describe('readOwnOfLessons', () => {
  it('reads nothing, and asks nothing, for no lesson', async () => {
    const findMany = jest.fn();

    const read = await readOwnOfLessons({ masterLesson: { findMany } } as unknown as PrismaClient, []);

    expect(read.size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('asks once for the lessons by id, with their co-teacher, weeks, dates, classes and pupils and nothing else, and keys the answer by id', async () => {
    const rows = [own({ id: 'a', coTeacherId: 't-1' }), own({ id: 'b', extraGroups: [{ studentGroupId: 'g-9' }] })];
    const findMany = jest.fn().mockResolvedValue(rows);

    const read = await readOwnOfLessons({ masterLesson: { findMany } } as unknown as PrismaClient, ['a', 'b']);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: ['a', 'b'] } },
      select: {
        id: true,
        coTeacherId: true,
        recurrence: true,
        startDate: true,
        endDate: true,
        extraGroups: { select: { studentGroupId: true } },
        participants: { select: { studentId: true } },
      },
    });
    expect([...read.keys()]).toEqual(['a', 'b']);
    expect(read.get('a')).toBe(rows[0]);
  });
});

describe('attendanceOf', () => {
  it('is nobody for a lesson with no parts of its own', () => {
    expect(attendanceOf('g-main', undefined)).toEqual({ extraGroupIds: [], studentIds: [] });
  });

  it('gives the classes besides the lesson’s own, and the pupils named on it, each list in id order', () => {
    const lesson = own({
      extraGroups: [{ studentGroupId: 'g-c' }, { studentGroupId: 'g-main' }, { studentGroupId: 'g-a' }],
      participants: [{ studentId: 's-3' }, { studentId: 's-1' }, { studentId: 's-2' }],
    });

    expect(attendanceOf('g-main', lesson)).toEqual({ extraGroupIds: ['g-a', 'g-c'], studentIds: ['s-1', 's-2', 's-3'] });
  });

  it('keeps a class that is not the lesson’s own even when its id is the same as another’s in length, and drops only the main class', () => {
    const lesson = own({ extraGroups: [{ studentGroupId: 'g-1' }, { studentGroupId: 'g-10' }] });

    expect(attendanceOf('g-1', lesson).extraGroupIds).toEqual(['g-10']);
    expect(attendanceOf('g-other', lesson).extraGroupIds).toEqual(['g-1', 'g-10']);
  });
});
