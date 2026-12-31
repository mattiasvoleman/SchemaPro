import type { CoverDecisionKind, Prisma, PrismaClient } from '@prisma/client';
import {
  addFollow,
  appendWrites,
  coTeacherChanged,
  followsFrom,
  followsNothing,
  NOBODY_AWAY,
  putsSomebody,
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
    ['the co-teacher was taken off the row for its day, and the lesson gets another: the new one takes the day, as Direkt writes it', [lead('a')], of('a', 'b'), of('a', 'c'), ['a:LEAD', 'c:ASSISTANT']],
    ['the lead was taken off the row for its day, and the lesson gets another: the new one takes the day', [co('b')], of('a', 'b'), of('c', 'b'), ['b:ASSISTANT', 'c:LEAD']],
    ['taken off, and the lesson keeps its teacher: the day stays without', [co('b')], of('a', 'b'), of('a', 'c'), ['c:ASSISTANT']],
    ['the co-teacher holds a day without its lead and is dropped with nobody in their place: they stay', [co('b')], of('a', 'b'), of('a'), ['b:ASSISTANT']],
    ['and also when the lesson names its lead for both', [co('b')], of('a', 'b'), of('a', 'a'), ['b:ASSISTANT']],
    ['the one so held gives way when the lesson names a co-teacher again', [co('b')], of('a'), of('a', 'c'), ['c:ASSISTANT']],
    ['and when the lesson has named its lead for both in between', [co('b')], of('a', 'a'), of('a', 'c'), ['c:ASSISTANT']],
    ['but not when the lesson has a new lead, who takes the day', [co('b')], of('a', 'b'), of('c'), ['c:LEAD']],
    ['nor when the lesson has no lead any more', [co('b')], of('a', 'b'), of(null), []],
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
    ['the co-teacher takes over on a day whose lead a decision took off: they are put there as lead', [co('b')], of('a', 'b'), of('b'), ['b:LEAD']],
    ['the two change places on such a day: the one who had it keeps it, as lead', [co('b')], of('a', 'b'), of('b', 'a'), ['a:ASSISTANT', 'b:LEAD']],
    ['the lead becomes the co-teacher too: the co-teacher is not listed twice', [lead('a'), co('b')], of('a', 'b'), of('b', 'b'), ['b:LEAD']],
  ];

  it.each(cases)('%s', (_label, row, before, after, expected) => {
    expect(applied(row, teacherFollow(row, before, after, NOBODY_AWAY))).toEqual(expected);
  });

  // Somebody a day's decision took off the row for their own absence (the decision's `absentTeacherId`) is not put back on it, in any role.
  const kept: Array<[string, TeacherRow[], ReturnType<typeof of>, ReturnType<typeof of>, string, string[]]> = [
    ['the new lead is kept off: the old one goes as usual and the day is left without', [lead('a')], of('a'), of('b'), 'b', []],
    ['and the co-teacher of the lesson still follows it', [lead('a'), co('c')], of('a', 'c'), of('b', 'd'), 'b', ['d:ASSISTANT']],
    ['the new co-teacher is kept off: the one the lesson leaves goes, and nobody comes', [lead('a'), co('c')], of('a', 'c'), of('a', 'b'), 'b', ['a:LEAD']],
    ['and on a day without its lead the co-teacher who holds it stays, for the new one cannot come', [co('c')], of('a', 'c'), of('a', 'b'), 'b', ['c:ASSISTANT']],
    ['also when it is the new lead that cannot come', [co('c')], of('a', 'c'), of('b'), 'b', ['c:ASSISTANT']],
    ['the new lead kept off while the lesson drops the co-teacher of a led day: nobody is left', [lead('a'), co('c')], of('a', 'c'), of('b'), 'b', []],
    ['a swap where the one coming in as lead was removed: the old lead is the co-teacher and nobody leads', [lead('a')], of('a', 'b'), of('b', 'a'), 'b', ['a:ASSISTANT']],
    ['one who is on the row all the same moves between its roles like anybody else', [lead('a'), co('b')], of('a', 'b'), of('b', 'a'), 'b', ['a:ASSISTANT', 'b:LEAD']],
    ['somebody else away changes nothing', [lead('a')], of('a'), of('c'), 'b', ['c:LEAD']],
    ['an unchanged lesson puts nobody back', [co('c')], of('b', 'c'), of('b', 'c'), 'b', ['c:ASSISTANT']],
    ['and an unchanged co-teacher who was taken off stays off', [lead('a')], of('a', 'b'), of('a', 'b'), 'b', ['a:LEAD']],
  ];

  it.each(kept)('%s', (_label, row, before, after, away, expected) => {
    expect(applied(row, teacherFollow(row, before, after, new Set([away])))).toEqual(expected);
  });

  it('asks who is kept off only where a change can put somebody on a row', () => {
    expect(putsSomebody(of('a', 'b'), of('a', 'b'))).toBe(false);
    expect(putsSomebody(of('a'), of('c'))).toBe(true);
    expect(putsSomebody(of('a', 'b'), of('a', 'c'))).toBe(true);
    expect(putsSomebody({ teacherId: 'a' }, { teacherId: 'a' })).toBe(false);
  });

  it('says nothing follows where nothing does', () => {
    expect(followsNothing(teacherFollow([lead('a'), co('b')], of('a', 'b'), of('a', 'b'), NOBODY_AWAY))).toBe(true);
    expect(followsNothing(teacherFollow([sub('v')], of('a', 'b'), of('c', 'd'), NOBODY_AWAY))).toBe(true);
    expect(followsNothing(teacherFollow([lead('a'), co('b')], of('a', 'b'), of('a', 'c'), NOBODY_AWAY))).toBe(false);
    expect(followsNothing(teacherFollow([lead('a')], of('a'), of(null), NOBODY_AWAY))).toBe(false);
    // A row that has nobody in a role the lesson drops is not counted as changed.
    expect(followsNothing(teacherFollow([co('b')], of('a', 'b'), of(null, 'b'), NOBODY_AWAY))).toBe(true);
    expect(followsNothing(teacherFollow([co('b')], of('a', 'b'), of('a'), NOBODY_AWAY))).toBe(true);
    expect(followsNothing(teacherFollow([lead('a')], of('a', 'b'), of('a'), NOBODY_AWAY))).toBe(true);
  });
});

describe('the writes of many rows', () => {
  const collected = (): TeacherWrites => {
    const writes: TeacherWrites = { rewrite: [], create: [] };
    addFollow(writes, 'r1', teacherFollow([lead('a'), co('b')], of('a', 'b'), of('b', 'a'), NOBODY_AWAY));
    addFollow(writes, 'r2', teacherFollow([lead('a'), co('b')], of('a', 'b'), of('a', 'c'), NOBODY_AWAY));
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
    const nobody = new Map<string, Map<string, { decision: CoverDecisionKind; staffed: boolean }>>();
    const keptOn = (row: string, teacherId: string, decision: CoverDecisionKind = 'CO_TEACHER', staffed = true) => new Map([[row, new Map([[teacherId, { decision, staffed }]])]]);

    it('writes the co-teacher alone in two statements, past every row a vikarie holds, and answers the rows that changed', async () => {
      const client = tx();
      client.$queryRaw.mockResolvedValueOnce([{ id: 'r1' }]).mockResolvedValueOnce([{ id: 'r1' }, { id: 'r2' }]);
      const written = await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1', 'r2'], null, { to: 'c' }, true, nobody);
      expect([...written.coChanged].sort()).toEqual(['r1', 'r2']);
      expect(written.leftOpen).toBe(0);
      expect(client.$executeRaw).not.toHaveBeenCalled();
      expect(client.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('takes the co-teacher off without putting one there', async () => {
      const client = tx();
      await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1'], null, { to: null }, true, nobody);
      expect(client.$queryRaw).toHaveBeenCalledTimes(1);
      expect(client.$executeRaw).not.toHaveBeenCalled();
    });

    it('asks in every statement that writes for a register saved since the rows were read, and for a vikarie', async () => {
      const client = tx();
      await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1'], { to: 'd' }, { to: 'c' }, true, nobody);
      const written = [...client.$queryRaw.mock.calls, ...client.$executeRaw.mock.calls].map(([statement]) => (statement as Prisma.Sql).strings.join('?'));
      expect(written).toHaveLength(4);
      for (const statement of written) {
        expect(statement).toContain('NOT EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = ');
        expect(statement).toContain(`'SUBSTITUTE'`);
      }
    });

    it('keeps the co-teacher on a day without its lead, only when they are dropped with nobody in their place and the lesson keeps its lead', async () => {
      const statement = async (lead: { to: string | null } | null, co: { to: string | null }, lessonHasLead: boolean): Promise<string> => {
        const client = tx();
        await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1'], lead, co, lessonHasLead, nobody);
        return (client.$queryRaw.mock.calls[0]![0] as Prisma.Sql).strings.join('?');
      };
      const onlyWhereLed = /AND EXISTS \(SELECT 1 FROM "CalendarLessonTeachers" l WHERE l\."calendarLessonId" = t\."calendarLessonId" AND l\."role" = 'LEAD'\)/;
      expect(await statement(null, { to: null }, true)).toMatch(onlyWhereLed);
      expect(await statement(null, { to: 'c' }, true)).not.toMatch(onlyWhereLed);
      expect(await statement({ to: 'd' }, { to: null }, true)).not.toMatch(onlyWhereLed);
      expect(await statement(null, { to: null }, false)).not.toMatch(onlyWhereLed);
    });

    it('takes the lead off without putting one there, and names nobody to take beside', async () => {
      const client = tx();
      await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1'], { to: null }, null, false, nobody);
      expect(sentBy(client)).toHaveLength(1);
      expect(sentBy(client)[0]!.strings.join('?')).not.toContain(`'ASSISTANT'`);
      expect(client.$queryRaw).not.toHaveBeenCalled();
    });

    it('puts nobody who is kept off a row on it, and counts the rows that are left with nobody', async () => {
      const client = tx();
      client.$queryRaw.mockResolvedValueOnce([{ open: 1 }]);
      const written = await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1', 'r2'], { to: 'b' }, null, true, keptOn('r1', 'b'));
      const [removal, arrival] = sentBy(client);
      expect(removal!.values).toContainEqual(['r1', 'r2']);
      expect(arrival!.values).toContainEqual(['r2']);
      expect(written.leftOpen).toBe(1);
      expect((client.$queryRaw.mock.calls[0]![0] as Prisma.Sql).values).toEqual([['r1']]);
    });

    it('does not count a row nobody should teach, nor one that had nobody before', async () => {
      for (const keptOff of [keptOn('r1', 'b', 'SUPERVISED_STUDY'), keptOn('r1', 'b', 'CO_TEACHER', false)]) {
        const client = tx();
        const written = await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1'], { to: 'b' }, null, true, keptOff);
        expect(client.$queryRaw).not.toHaveBeenCalled();
        expect(written.leftOpen).toBe(0);
      }
    });

    it('lets the co-teacher hold a day without its lead when the new one is kept off it', async () => {
      const client = tx();
      await writeTeachersOfEdit(client as unknown as PrismaClient, 'school', ['r1'], null, { to: 'c' }, true, keptOn('r1', 'c'));
      const [removal] = client.$queryRaw.mock.calls;
      expect((removal![0] as Prisma.Sql).strings.join('?')).toMatch(/AND \(EXISTS .*'LEAD'\) OR NOT \(t\."calendarLessonId" = ANY\(\?::uuid\[\]\)\)\)/s);
    });
  });
});

describe('followsFrom (F9): a pass left with the teachers of the day it was moved from', () => {
  it('follows the one beside from that day too, not only the lead', () => {
    expect(followsFrom([lead('a'), co('b')], of('c', 'd'), of('a', 'b'))).toEqual(of('a', 'b'));
  });

  it('is asked of each by itself: a lead given for the day keeps the standing lesson, and the one beside still follows from that day', () => {
    expect(followsFrom([lead('x'), co('b')], of('c', 'd'), of('a', 'b'))).toEqual(of('c', 'b'));
  });
});
