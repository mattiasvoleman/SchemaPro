import type { PrismaClient } from '@prisma/client';
import {
  addFollow,
  appendWrites,
  coTeacherChanged,
  followsNothing,
  teacherFollow,
  withoutRows,
  writeCollectedTeachers,
  writeTeachersOfEdit,
  type TeacherRow,
  type TeacherWrites,
} from './lesson-teacher-rows';

const lead = (teacherId: string): TeacherRow => ({ teacherId, role: 'LEAD' });
const co = (teacherId: string): TeacherRow => ({ teacherId, role: 'ASSISTANT' });
const sub = (teacherId: string): TeacherRow => ({ teacherId, role: 'SUBSTITUTE' });
const of = (teacherId: string | null, coTeacherId: string | null = null) => ({ teacherId, coTeacherId });

/** The row after what the publication would write on it: removals first, as writeCollectedTeachers orders them. */
const applied = (row: TeacherRow[], follow: ReturnType<typeof teacherFollow>): string[] =>
  [
    ...row.filter((t) => !(t.role === 'LEAD' && follow.dropLead) && !(t.role === 'ASSISTANT' && follow.unassist.includes(t.teacherId))),
    ...(follow.lead ? [lead(follow.lead)] : []),
    ...(follow.assist ? [co(follow.assist)] : []),
  ]
    .map((t) => `${t.teacherId}:${t.role}`)
    .sort();

describe('coTeacherChanged', () => {
  it('asks only when both sides say who teaches beside', () => {
    expect(coTeacherChanged(of('a', 'b'), of('a', 'c'))).toBe(true);
    expect(coTeacherChanged(of('a', null), of('a', 'c'))).toBe(true);
    expect(coTeacherChanged(of('a', 'b'), of('a', 'b'))).toBe(false);
    expect(coTeacherChanged({ teacherId: 'a' }, of('a', 'c'))).toBe(false);
    expect(coTeacherChanged(of('a', 'b'), { teacherId: 'a' })).toBe(false);
  });
});

describe('teacherFollow: what a publication changes among one row\'s teachers', () => {
  const cases: Array<[string, TeacherRow[], ReturnType<typeof of>, ReturnType<typeof of>, string[]]> = [
    ['a co-teacher changed', [lead('a'), co('b')], of('a', 'b'), of('a', 'c'), ['a:LEAD', 'c:ASSISTANT']],
    ['a co-teacher added', [lead('a')], of('a'), of('a', 'c'), ['a:LEAD', 'c:ASSISTANT']],
    ['a co-teacher removed', [lead('a'), co('b')], of('a', 'b'), of('a'), ['a:LEAD']],
    ['the two changed places', [lead('a'), co('b')], of('a', 'b'), of('b', 'a'), ['a:ASSISTANT', 'b:LEAD']],
    ['the co-teacher takes over as lead', [lead('a'), co('b')], of('a', 'b'), of('b'), ['b:LEAD']],
    ['only the lead changed', [lead('a'), co('b')], of('a', 'b'), of('c', 'b'), ['b:ASSISTANT', 'c:LEAD']],
    ['a lesson that had no teacher gets both', [], of(null), of('a', 'c'), ['a:LEAD', 'c:ASSISTANT']],
    ['the co-teacher was taken off the row for its day: it stays so', [lead('a')], of('a', 'b'), of('a', 'c'), ['a:LEAD']],
    ['the row was given another co-teacher for its day: it keeps them', [lead('a'), co('x')], of('a', 'b'), of('a', 'c'), ['a:LEAD', 'x:ASSISTANT']],
    ['a lesson without a co-teacher leaves a row that has one as it is', [lead('a'), co('x')], of('a'), of('a', 'c'), ['a:LEAD', 'x:ASSISTANT']],
    ['the row was given another lead for its day: it keeps them, and the co-teacher follows', [lead('x'), co('b')], of('a', 'b'), of('c', 'd'), ['d:ASSISTANT', 'x:LEAD']],
    ['the new co-teacher already leads the row for its day: not listed twice', [lead('c'), co('b')], of('a', 'b'), of('a', 'c'), ['c:LEAD']],
    ['a vikarie for the co-teacher', [lead('a'), sub('v')], of('a', 'b'), of('c', 'd'), ['a:LEAD', 'v:SUBSTITUTE']],
    ['a vikarie for the lead', [co('b'), sub('v')], of('a', 'b'), of('a', 'c'), ['b:ASSISTANT', 'v:SUBSTITUTE']],
    // One person named for both stands on the row as lead only (the web's Byt lärare says the teacher alone, so a lesson can come to name them twice).
    ['the lead moves on from a lesson that named them for both: the co-teacher is put back', [lead('b')], of('b', 'b'), of('a', 'b'), ['a:LEAD', 'b:ASSISTANT']],
    ['and to somebody else', [lead('b')], of('b', 'b'), of('c', 'b'), ['b:ASSISTANT', 'c:LEAD']],
    ['a new co-teacher beside one who was named for both', [lead('c')], of('c', 'c'), of('c', 'd'), ['c:LEAD', 'd:ASSISTANT']],
    ['the lead becomes the co-teacher too: the co-teacher is not listed twice', [lead('a'), co('b')], of('a', 'b'), of('b', 'b'), ['b:LEAD']],
  ];

  it.each(cases)('%s', (_label, row, before, after, expected) => {
    expect(applied(row, teacherFollow(row, before, after))).toEqual(expected);
  });

  it('says nothing follows where nothing does', () => {
    expect(followsNothing(teacherFollow([lead('a'), co('b')], of('a', 'b'), of('a', 'b')))).toBe(true);
    expect(followsNothing(teacherFollow([sub('v')], of('a', 'b'), of('c', 'd')))).toBe(true);
    expect(followsNothing(teacherFollow([lead('a'), co('b')], of('a', 'b'), of('a', 'c')))).toBe(false);
    expect(followsNothing(teacherFollow([lead('a')], of('a'), of(null)))).toBe(false);
  });
});

describe('the writes of many rows', () => {
  const collected = (): TeacherWrites => {
    const writes: TeacherWrites = { rewrite: [], create: [] };
    addFollow(writes, 'r1', teacherFollow([lead('a'), co('b')], of('a', 'b'), of('b', 'a')));
    addFollow(writes, 'r2', teacherFollow([lead('a'), co('b')], of('a', 'b'), of('a', 'c')));
    return writes;
  };

  it('collects the removals and the arrivals by row and person', () => {
    expect(collected()).toEqual({
      rewrite: ['r1'],
      create: [{ id: 'r1', teacherId: 'b' }],
      unassist: [{ id: 'r1', teacherId: 'b' }, { id: 'r2', teacherId: 'b' }],
      assist: [{ id: 'r1', teacherId: 'a' }, { id: 'r2', teacherId: 'c' }],
    });
  });

  it('adds one lesson\'s to the list of many, and leaves out the rows that are gone', () => {
    const all: TeacherWrites = { rewrite: [], create: [] };
    appendWrites(all, collected());
    appendWrites(all, { rewrite: ['r3'], create: [] });
    expect(all.rewrite).toEqual(['r1', 'r3']);
    expect(withoutRows(all, new Set(['r1']))).toEqual({ rewrite: ['r3'], create: [], unassist: [{ id: 'r2', teacherId: 'b' }], assist: [{ id: 'r2', teacherId: 'c' }] });
    expect(withoutRows({ rewrite: ['r1'], create: [] }, new Set())).toEqual({ rewrite: ['r1'], create: [] });
  });

  const sentBy = (tx: { $executeRaw: jest.Mock }) => tx.$executeRaw.mock.calls.map(([query]) => (query as { strings: string[]; values: unknown[] }));

  it('writes the removals before the arrivals: a person is never on a row twice', async () => {
    const tx = { $executeRaw: jest.fn() };
    await writeCollectedTeachers(tx as unknown as PrismaClient, 'school', collected());
    expect(sentBy(tx).map((query) => query.strings.join('?').trim().split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'DELETE FROM "CalendarLessonTeachers"',
      'DELETE FROM "CalendarLessonTeachers"',
      'INSERT INTO "CalendarLessonTeachers"',
      'INSERT INTO "CalendarLessonTeachers"',
    ]);
    expect(sentBy(tx)[0]!.strings.join('?')).toContain(`'ASSISTANT'`);
    expect(sentBy(tx)[3]!.values).toEqual(['school', ['r1', 'r2'], ['a', 'c']]);
  });

  it('sends nothing for nothing', async () => {
    const tx = { $executeRaw: jest.fn() };
    await writeCollectedTeachers(tx as unknown as PrismaClient, 'school', { rewrite: [], create: [] });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  describe('writeTeachersOfEdit: Direkt', () => {
    const tx = () => ({ $executeRaw: jest.fn(), $queryRaw: jest.fn().mockResolvedValue([]) });

    it('writes the co-teacher alone in two statements, past every row a vikarie holds, and answers the rows that changed', async () => {
      const client = tx();
      client.$queryRaw.mockResolvedValueOnce([{ id: 'r1' }]).mockResolvedValueOnce([{ id: 'r1' }, { id: 'r2' }]);
      const changed = await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1', 'r2'], null, { to: 'c' });
      expect([...changed].sort()).toEqual(['r1', 'r2']);
      expect(client.$executeRaw).not.toHaveBeenCalled();
      expect(client.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('takes the co-teacher off without putting one there', async () => {
      const client = tx();
      await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1'], null, { to: null });
      expect(client.$queryRaw).toHaveBeenCalledTimes(1);
      expect(client.$executeRaw).not.toHaveBeenCalled();
    });

    it('takes the lead off without putting one there, and names nobody to take beside', async () => {
      const client = tx();
      await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1'], { to: null }, null);
      expect(sentBy(client)).toHaveLength(1);
      expect(sentBy(client)[0]!.strings.join('?')).not.toContain(`'ASSISTANT'`);
      expect(client.$queryRaw).not.toHaveBeenCalled();
    });
  });
});
