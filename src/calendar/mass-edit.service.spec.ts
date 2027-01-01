import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, ConflictException, NotFoundException, type ArgumentsHost } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { GENERERA_WAITS_FOR_THE_YEAR_MS, MASS_EDIT_MAX_HOLD_MS, MASS_EDIT_RING_SENTENCE, MassEditService, massEditTimeoutMs } from './mass-edit.service';
import { MASS_EDIT_FROM_CAP, MASS_EDIT_FROM_CO_CAP, MASS_EDIT_MAX_LOCK_ITEMS, type MassEditDto } from './dto/mass-edit.dto';
import * as lunchReads from './lunch-break-reads';
import * as weekRulesOfAWrite from '../swaps/week-rules-of-a-write';
import * as parkedClashes from '../publication/parked-clashes';
import { holdsTheYearExclusively } from '../optimization/regeneration-lock';

/**
 * E5b: what the service does around the loop (mass-edit-plan.ts holds the loop against every small world, and scripts/test/probe-mangd.ts holds the whole of it against a
 * real database and the real judge): a refused lesson is rolled back to its savepoint and said, a request that is not a refusal ends whole, the question in Direkt is
 * kept by a question and ends a request, the lessons that cannot go are set aside only when they are clashes, and the undo is the request that puts back what each
 * lesson held, in the reverse order.
 */

const YEAR = '11111111-1111-4111-8111-111111111111';
const VERSION = '99999999-9999-4999-8999-999999999999';
const user = { userId: 'u1', schoolId: 's1', authId: 'a1' } as unknown as AuthenticatedUser;
const clock = (hour: number) => new Date(Date.UTC(1970, 0, 1, hour, 0));

const row = (id: string, hour: number, over: Record<string, unknown> = {}) => ({
  id,
  academicYearId: YEAR,
  studentGroupId: `group-${id}`,
  subjectId: 'subject-1',
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  exemptFrom: [] as string[],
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

/** What a block card in the selection needs of the database and of the hand edit's own services (g535 L-7); left out, nothing is in a block. */
interface CardFixtures {
  /** The posts of the lessons' classes and subjects, with the block each is in. */
  posts?: Array<{ studentGroupId: string; subjectId: string; blockId: string | null }>;
  /** The block's other lessons, as readLessonBlock reads them (one row for each lesson, with the block and the other post it belongs to). */
  siblings?: Array<Record<string, unknown>>;
  move?: jest.Mock;
  lock?: jest.Mock;
  /** The block's times: the block it takes the times of, or the blocks that take its (a card of one lesson is a post alone in a block on another's times). */
  linked?: { sameTimesAsBlockId: string | null; sameTimes: Array<{ id: string }> };
  /** The lessons as the card's check of what the page saw reads them (the rows, when left out). */
  stored?: Array<Record<string, unknown>>;
  /** The lessons of the block that have been set aside since the move, as the refusal of a card's undo reads them to name them (g545 L-6). */
  away?: Array<{ id: string; subject: { name: string }; studentGroup: { name: string } }>;
  /** The names of the lessons that clash now and were not in the question, as the 409 of a write whose answer changed reads them (g553). */
  names?: Array<{ id: string; dayOfWeek: number; startTime: Date; subject: { name: string }; studentGroup: { name: string } }>;
}

function build(rows: ReturnType<typeof row>[], updateIn: jest.Mock, card: CardFixtures = {}) {
  const statements: string[] = [];
  const calls: string[] = [];
  const tx = {
    $executeRawUnsafe: jest.fn(async (sql: string) => {
      statements.push(sql);
      return 0;
    }),
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async () => card.siblings ?? [{ mode: 'DIRECT' }]),
    // The order a selection is written in asks the school's ramtider for their changeover (changeover.ts): this school writes none.
    frameTime: { findMany: jest.fn(async () => []) },
    // A school with no lunch rule, unless a case gives it one: nothing is asked of a class's break then.
    lunchSetting: { findUnique: jest.fn(async () => null) },
    masterLesson: {
      findMany: jest.fn(async (args?: { where?: { isParked?: boolean }; select?: { extraGroups?: unknown; subject?: unknown } }) =>
        args?.where?.isParked === true ? (card.away ?? []) : args?.select?.extraGroups ? (card.stored ?? rows) : args?.select?.subject ? (card.names ?? []) : rows,
      ),
    },
    teachingRequirement: { findMany: jest.fn(async () => card.posts ?? []) },
    // The calendar rows Ta bort i mängd notes in its version (none, unless a test says).
    calendarLesson: { findMany: jest.fn(async () => [] as Array<{ id: string; masterLessonId: string }>) },
    teachingBlock: { findUnique: jest.fn(async () => card.linked ?? { sameTimesAsBlockId: null, sameTimes: [] }) },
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
    tellOnce: jest.fn(async (_tx: unknown, _school: string, lessons: readonly unknown[], _actorId?: string) => lessons.length * 10),
    moveBlockCardIn: card.move ?? jest.fn(),
    lockBlockIn: card.lock ?? jest.fn(async () => ({ lessonIds: [] as string[] })),
  };
  const splits = {
    splitIn: jest.fn(async (_tx: unknown, id: string, _body: unknown, _user: unknown) => {
      calls.push('cut');
      return { before: { id } as { id: string } | null, middle: { id: `${id.slice(0, -1)}9` }, after: null };
    }),
    mergeIn: jest.fn(async (_tx: unknown, _pair: unknown, _user: unknown) => {
      calls.push('merge');
      return {};
    }),
    announce: jest.fn((_tx: unknown, _schoolId: string, _ids: readonly string[]) => {
      calls.push('announce');
    }),
    // As the split service writes the part: the change with the lock, through the hand edit's own write.
    changePart: jest.fn(async (tx: unknown, id: string, patch: object, _wasLocked: boolean, user: unknown, told?: unknown) => masters.updateIn(tx, id, { ...patch, isLocked: true }, user, told)),
  };
  const service = new MassEditService(prisma as never, masters as never, versions as never, splits as never);
  return { service, statements, calls, versions, masters, splits, tx, prisma };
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

  it('asks once for the request whether the published lessons it moved now stand on a parked lesson’s, and says each on the lesson that stands there (PARKED_ROWS_MET)', async () => {
    const warning = (lesson: string) => ({ code: 'PARKED_ROWS_MET' as const, params: { kind: 'GROUP' as const, lesson, count: 1, date: '2026-08-10', explain: 'yes' as const } });
    const asked = jest.spyOn(parkedClashes, 'parkedRowsMet').mockResolvedValue([
      { movedLessonId: L2, warning: warning('Idrott · 7A') },
      { movedLessonId: 'a part no outcome names', warning: warning('Slöjd · 7A') },
    ]);
    try {
      // A hand edit that moved published lessons puts the lesson on the list the request tells the classes from.
      const moving = jest.fn(async (...args: unknown[]) => {
        (args[4] as Array<{ id: string }>).push({ id: args[1] as string });
        return writes({})(args[0], args[1] as string, args[2] as Record<string, unknown>);
      });
      const items = [L1, L2].map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } }));
      const result = await build([row(L1, 8), row(L2, 9)], moving).service.edit(dto(items), user);
      expect(asked.mock.calls.map((call: unknown[]) => call[2])).toEqual([{ academicYearId: YEAR, movedLessonIds: [L1, L2], rowOf: expect.any(Function) }]);
      // The row of the answer a moved lesson's warning is said in, the first for a lesson no row wrote.
      const { rowOf } = asked.mock.calls[0]![2] as { rowOf: (id: string) => number };
      expect([L1, L2, 'a part no outcome names'].map(rowOf)).toEqual([0, 1, 0]);
      expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.warnings ?? []])).toEqual([
        [L1, [warning('Slöjd · 7A')]],
        [L2, [warning('Idrott · 7A')]],
      ]);

      asked.mockClear();
      // No published lesson moved: nothing to ask. In Utkast the publication asks.
      await build([row(L1, 8)], writes({})).service.edit(dto([items[0]!]), user);
      const drafted = build([row(L1, 8)], moving);
      drafted.tx.$queryRaw.mockResolvedValue([{ mode: 'DRAFT' }]);
      await drafted.service.edit(dto([items[0]!]), user);
      expect(asked).not.toHaveBeenCalled();
    } finally {
      asked.mockRestore();
    }
  });

  it('asks of the finished week whether a class is left with no lesson before a rast that asks for one: once, of every lesson written and where each stood (L2c)', async () => {
    const warning = { code: 'NO_LESSON_BEFORE_RAST' as const, params: { className: '7A', day: 4, rast: 'Rasten' } };
    const spy = jest.spyOn(weekRulesOfAWrite, 'rastBeforeWarnings').mockResolvedValue([warning]);
    try {
      const { service, masters } = build([row(L1, 8), row(L2, 9, { isParked: true })], writes({}));
      const result = await service.edit(dto([{ lessonId: L1, patch: { startTime: '13:00', endTime: '14:00' } }, { lessonId: L2, patch: { isParked: false, dayOfWeek: 4 } }]), user);
      // No lesson's own write asks: the week between two of them says nothing of the finished one.
      expect(masters.updateIn.mock.calls.map((call) => call[5])).toEqual([{ rastByCaller: true, parkedByCaller: true }, { rastByCaller: true, parkedByCaller: true }]);
      expect(spy).toHaveBeenCalledTimes(1);
      const [, , yearId, written, stood] = spy.mock.calls[0]!;
      expect(yearId).toBe(YEAR);
      expect(written.map((lesson) => lesson.id).sort()).toEqual([L1, L2]);
      // The lesson lifted off the tray stood nowhere.
      expect(stood).toEqual(new Map([[L1, { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 }]]));
      // Said once, on the lesson that lands on the day it names.
      expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.warnings ?? []]).sort()).toEqual([
        [L1, []],
        [L2, [warning]],
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('asks the rast of what PARK set aside too, with where it stood, and says it on the set-aside lesson when no lesson landed (L2c)', async () => {
    const warning = { code: 'NO_LESSON_BEFORE_RAST' as const, params: { className: '7A', day: 2, rast: 'Rasten' } };
    const spy = jest.spyOn(weekRulesOfAWrite, 'rastBeforeWarnings').mockResolvedValue([warning]);
    try {
      const away = { id: L1, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: false, isParked: true };
      // The change is refused and the parking is not.
      const updateIn = jest.fn(async (_tx: unknown, _id: string, patch: Record<string, unknown>) => {
        if (patch['isParked'] !== true) throw refused('TEACHER');
        return away;
      });
      const { service, masters } = build([row(L1, 8)], updateIn);
      const result = await service.edit(dto([{ lessonId: L1, patch: { teacherId: 't2' } }], { onClash: 'PARK' }), user);
      // The parking's own write asks nothing: the request asks once, of the finished week.
      expect(masters.updateIn.mock.calls[1]![5]).toEqual({ rastByCaller: true });
      const [, , , written, stood] = spy.mock.calls[0]!;
      expect(written).toEqual([away]);
      expect(stood).toEqual(new Map([[L1, { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 }]]));
      expect(result.lessons).toEqual([expect.objectContaining({ lessonId: L1, status: 'PARKED', warnings: [warning] })]);
    } finally {
      spy.mockRestore();
    }
  });

  describe('the plans of the keys (E9, L-1, g580)', () => {
    const lessonIds = (n: number) => Array.from({ length: n }, (_, index) => `00000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`);
    const discards = (tx: { $executeRaw: jest.Mock }) =>
      tx.$executeRaw.mock.calls.filter((call) => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : String(call[0])).trim() === 'DISCARD PLANS');
    const edit = async (n: number) => {
      const ids = lessonIds(n);
      const built = build(ids.map((id, index) => row(id, 8 + index)), writes({}));
      await built.service.edit(dto(ids.map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } }))), user);
      return built;
    };

    it('throws the plans away once, before the first lesson is written, when the lessons are 200 dated rows or more (five lessons, forty-three rows each)', async () => {
      const { tx, masters } = await edit(5);
      expect(discards(tx)).toHaveLength(1);
      const discardAt = tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.indexOf(discards(tx)[0]!)]!;
      expect(discardAt).toBeLessThan(masters.updateIn.mock.invocationCallOrder[0]!);
    });

    it('sends nothing of the kind for four lessons (172 rows)', async () => {
      const { tx } = await edit(4);
      expect(discards(tx)).toHaveLength(0);
    });
  });

  it('rolls a lesson the judge refuses back to its savepoint and says why, and cancels by default with the two numbers (nothing is kept: the error rolls the transaction back)', async () => {
    const { service, statements } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: () => { throw refused('TEACHER,ROOM'); } }));
    const error = await service.edit(dto([{ lessonId: L1, patch: { teacherId: 't2' } }, { lessonId: L2, patch: { teacherId: 't2' } }]), user).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'MASS_EDIT_HAS_CLASHES', params: { going: 1, clashing: 1 } });
    // The refused lesson's savepoint was rolled back (the second pass tries it once more) and released.
    expect(statements.filter((sql) => sql.startsWith('ROLLBACK TO SAVEPOINT')).length).toBeGreaterThanOrEqual(1);
  });

  it('does not pay for a refusal twice when nothing that went through could have made room for it, and not at all for a refusal another lesson cannot change (g535 M-6)', async () => {
    // One lesson goes (a lock asks nothing of the judge); the others are all refused for a teacher that is busy at their own time, and one is a lesson somebody else has changed.
    const clash = (id: string) => (id === L1 ? undefined : id === L3 ? refused('', 'LESSON_CHANGED') : refused('TEACHER'));
    const updateIn = jest.fn(async (_tx: unknown, id: string) => {
      const error = clash(id);
      if (error) throw error;
      return { id, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: true, isParked: false };
    });
    const { service, masters } = build([row(L1, 8), row(L2, 9), row(L3, 10)], updateIn);
    const result = await service.edit(dto([L1, L2, L3].map((lessonId) => ({ lessonId, patch: lessonId === L1 ? { isLocked: true } : { teacherId: 't2' } })), { dryRun: true }), user);
    expect(result).toMatchObject({ going: 1, clashing: 2 });
    // L1 was written at 08:00 and L2 asks for 09:00 and L3 for 10:00: nothing stood where they ask, so each was tried once.
    expect(masters.updateIn.mock.calls.map((call) => call[1]).sort()).toEqual([L1, L2, L3].sort());
  });

  it('keeps the numbers of a refusal\'s params on its row as well as the strings, and leaves a row with no flat param without the member (CHANGEOVER names its minutes and the day)', async () => {
    const changeover = () => new ConflictException({ message: 'Krock.', code: 'MASTER_LESSON_REFUSED', params: { reason: 'CHANGEOVER', reasons: 'CHANGEOVER', resource: 'TEACHER', minutes: 10, day: 2, start: '08:00', end: '09:00' } });
    const bare = () => new ConflictException({ message: 'Utan.', code: 'LESSON_IS_PLACED' });
    const { service } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: () => { throw changeover(); }, [L2]: () => { throw bare(); } }));
    const result = await service.edit(dto([L1, L2].map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } })), { dryRun: true, onClash: 'PARK' }), user);
    expect(result.lessons).toEqual([
      { lessonId: L1, status: 'REFUSED', code: 'MASTER_LESSON_REFUSED', message: 'Krock.', reasons: ['CHANGEOVER'], params: { reason: 'CHANGEOVER', reasons: 'CHANGEOVER', resource: 'TEACHER', minutes: 10, day: 2, start: '08:00', end: '09:00' } },
      { lessonId: L2, status: 'REFUSED', code: 'LESSON_IS_PLACED', message: 'Utan.', reasons: [] },
    ]);
  });

  it('says the reasons the judge named, lesson by lesson, in the order the request gave them, in a dry run that writes no version and keeps nothing', async () => {
    const { service, versions } = build([row(L1, 8), row(L2, 9), row(L3, 10)], writes({ [L1]: () => { throw refused('TEACHER,ROOM'); }, [L3]: () => { throw refused('FRAME', 'MASTER_LESSON_REFUSED'); } }));
    const result = await service.edit(dto([L1, L2, L3].map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } })), { dryRun: true, onClash: 'PARK' }), user);
    expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    expect(result).toMatchObject({ dryRun: true, going: 1, clashing: 2, parked: 0, versionId: null, undo: [] });
    expect(result.lessons).toEqual([
      // Each row carries its refusal's own params, which the web writes the sentence of the code from in the reader's language.
      { lessonId: L1, status: 'REFUSED', code: 'MASTER_LESSON_REFUSED', message: 'Krock.', reasons: ['TEACHER', 'ROOM'], params: { reason: 'TEACHER', reasons: 'TEACHER,ROOM' } },
      { lessonId: L2, status: 'APPLIED' },
      { lessonId: L3, status: 'REFUSED', code: 'MASTER_LESSON_REFUSED', message: 'Krock.', reasons: ['FRAME'], params: { reason: 'FRAME', reasons: 'FRAME' } },
    ]);
  });

  it('holds the name the school gives the safety version to what a named version is, before it takes a connection: no NUL, a name you can see (g535 L-2)', async () => {
    for (const versionName of ['a\u0000b', '\u200b\u200b']) {
      const { service, tx } = build([row(L1, 8)], writes({}));
      await expect(service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }], { versionName }), user)).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
    }
    // A name that is blank is the default, as before, and a name is kept as it is written.
    const { service, versions } = build([row(L1, 8)], writes({}));
    await service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }], { versionName: '   ' }), user);
    await service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }], { versionName: ' Före bytet ' }), user);
    expect(versions.snapshotInTransaction.mock.calls.map((call) => (call as unknown[])[2])).toEqual(['Före mängdändring', 'Före bytet']);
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
    expect(result.undo).toEqual([{ lessonId: L1, patch: { isParked: false, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', isLocked: false, expected: { isParked: true, isLocked: false } } }]);
  });

  it('says the lock a lesson had in the undo of what PARK set aside, so that a lesson lifted off the tray is put back as it stood: unlocked stays unlocked, locked stays locked, and a lock a colleague has changed since is not written over (g553, g554 M-2)', async () => {
    const clash = () => { throw refused('TEACHER'); };
    const { service } = build([row(L1, 8), row(L2, 9, { isLocked: true })], writes({ [L1]: clash, [L2]: clash }));
    const result = await service.edit(dto([L1, L2].map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } })), { onClash: 'PARK' }), user);
    expect(result.parked).toBe(2);
    // The undo is in the reverse order of the writes: L2 (locked) then L1 (not).
    expect(result.undo.map((step) => [step.lessonId, step.patch.isLocked, (step.patch.expected as Record<string, unknown>)['isLocked']])).toEqual([
      [L2, true, true],
      [L1, false, false],
    ]);
  });

  it('puts a lesson that a plain step set aside back as one is lifted off the tray: where it stood, in its room and with the lock it had, each expecting what it holds (g553)', async () => {
    const away = (id: string, over: Record<string, unknown>) => ({ id, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: false, isParked: true, ...over });
    const { service } = build([row(L1, 8), row(L2, 9, { roomId: 'r2', isLocked: true, dayOfWeek: 4 })], writes({ [L1]: away(L1, {}), [L2]: away(L2, { startTime: '09:00', endTime: '10:00', roomId: 'r2', isLocked: true, dayOfWeek: 4 }) }));
    const result = await service.edit(dto([{ lessonId: L1, patch: { isParked: true } }, { lessonId: L2, patch: { isParked: true } }]), user);
    expect(result).toMatchObject({ going: 2, clashing: 0 });
    // Undone in the reverse order of the writes, each as it stood: L1 unlocked and L2 locked, and a lock the parking did not touch is said and waited for all the same.
    expect(result.undo).toEqual([
      { lessonId: L2, patch: { dayOfWeek: 4, startTime: '09:00', endTime: '10:00', roomId: 'r2', isLocked: true, isParked: false, expected: { dayOfWeek: 4, startTime: '09:00', endTime: '10:00', roomId: 'r2', isLocked: true, isParked: true } } },
      { lessonId: L1, patch: { dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', isLocked: false, isParked: false, expected: { dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', isLocked: false, isParked: true } } },
    ]);
  });

  it('says no more of a lesson than the step changed, when the step does not set it aside (a lesson put back from the tray, a new room): the place is for putting a parked lesson back', async () => {
    const { service } = build([row(L1, 8, { isParked: true })], writes({}));
    const back = await service.edit(dto([{ lessonId: L1, patch: { isParked: false } }]), user);
    expect(back.undo[0]!.patch).not.toHaveProperty('dayOfWeek');
    expect(back.undo[0]!.patch).not.toHaveProperty('roomId');
    // Set aside again while it already stands on the tray is no setting aside either.
    const again = build([row(L1, 8, { isParked: true })], writes({ [L1]: { id: L1, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: false, isParked: true } }));
    const result = await again.service.edit(dto([{ lessonId: L1, patch: { isParked: true } }]), user);
    // Nothing to write, so nothing to put back (g563 L-1).
    expect(result.undo).toEqual([]);
  });

  it('says what a PATCH of the lesson alone says beside the saved lesson (the warnings, and the lock a move put on), lesson by lesson, and nothing for a lesson that has none (g535 M-5)', async () => {
    const warned = { id: L1, dayOfWeek: 3, startTime: '08:00', endTime: '09:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: true, isParked: false, warnings: [{ code: 'BLOCK_SPLIT', params: { block: 'Språkval åk 7' } }], lockedByMove: true };
    const plain = { id: L2, dayOfWeek: 2, startTime: '09:00', endTime: '10:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: false, isParked: false, warnings: [] };
    const { service } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: warned, [L2]: plain }));
    const result = await service.edit(dto([{ lessonId: L1, patch: { dayOfWeek: 3 } }, { lessonId: L2, patch: { roomId: 'r2' } }]), user);
    expect(result.lessons).toEqual([
      { lessonId: L1, status: 'APPLIED', warnings: [{ code: 'BLOCK_SPLIT', params: { block: 'Språkval åk 7' } }], lockedByMove: true },
      { lessonId: L2, status: 'APPLIED' },
    ]);
  });

  it('ends the request for anything that is not a refusal, after the savepoint is rolled back, and for the question in Direkt in a write', async () => {
    const boom = build([row(L1, 8)], writes({ [L1]: () => { throw new Error('boom'); } }));
    await expect(boom.service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }]), user)).rejects.toThrow('boom');
    expect(boom.statements).toEqual(['SAVEPOINT mass_edit_1', 'ROLLBACK TO SAVEPOINT mass_edit_1', 'RELEASE SAVEPOINT mass_edit_1']);
    const question = build([row(L1, 8)], writes({ [L1]: () => { throw asked(); } }));
    await expect(question.service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }]), user)).rejects.toMatchObject({ response: { code: 'DIRECT_REACH_UNANSWERED' } });
  });

  it('tells the classes once for the whole request, after the writes, and a question tells nobody (g535 M-4)', async () => {
    // updateIn puts the lesson on the list it is given when published lessons moved: here the first and the third did.
    const reaching = new Set([L1, L3]);
    const updateIn = jest.fn(async (_tx: unknown, id: string, patch: Record<string, unknown>, _user: unknown, told?: unknown[]) => {
      const after = { id, dayOfWeek: 2, startTime: patch['startTime'] ?? '08:00', endTime: '09:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: false, isParked: false };
      if (reaching.has(id)) told?.push(after);
      return after;
    });
    const items = [L1, L2, L3].map((lessonId) => ({ lessonId, patch: { isLocked: true } }));
    const write = build([row(L1, 8), row(L2, 9), row(L3, 10)], updateIn);
    const result = await write.service.edit(dto(items), user);
    expect(write.masters.tellOnce).toHaveBeenCalledTimes(1);
    expect((write.masters.tellOnce.mock.calls[0]![2] as Array<{ id: string }>).map((lesson) => lesson.id)).toEqual([L1, L3]);
    // Whoever made the change is said, so that their own lessons tell them nothing (teacher-notices.ts).
    expect(write.masters.tellOnce.mock.calls[0]![3]).toBe(user.userId);
    expect(result.told).toBe(20);
    // The same list reaches every write (a lesson set aside too), and not a one of them tells by itself.
    expect(updateIn.mock.calls.every((call) => Array.isArray(call[4]))).toBe(true);
    const question = build([row(L1, 8), row(L2, 9), row(L3, 10)], updateIn);
    expect((await question.service.edit(dto(items, { dryRun: true }), user)).told).toBe(0);
    expect(question.masters.tellOnce).not.toHaveBeenCalled();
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

  it('reads the lessons again after the exclusive lock of a write: the undo puts back what they held when the lock was got, and not what a colleague had since written (g535 M-3)', async () => {
    const events: string[] = [];
    const answer = { id: L1, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r3', teacherId: 't1', coTeacherId: null, isLocked: false, isParked: false };
    const { service, tx } = build([row(L1, 8)], writes({ [L1]: answer }));
    // The first reading is of the lesson in room r1; a hand edit under way commits while the request waits for the lock, and the second reading finds it in r2.
    (tx.masterLesson.findMany as jest.Mock).mockImplementation(async (args: { select: Record<string, boolean> }) => {
      // The reading this is about is of the lessons' own columns; another read of them (the exemptions, say) is not it.
      if (!('dayOfWeek' in args.select)) return [row(L1, 8)];
      events.push('read');
      return [row(L1, 8, { roomId: events.filter((event) => event === 'read').length === 1 ? 'r1' : 'r2' })];
    });
    tx.$executeRaw.mockImplementation(async () => {
      events.push('lock');
      return 0;
    });
    const result = await service.edit(dto([{ lessonId: L1, patch: { roomId: 'r3' } }]), user);
    expect(events).toEqual(['read', 'lock', 'lock', 'read']);
    expect(result.undo).toEqual([{ lessonId: L1, patch: { roomId: 'r2', expected: { roomId: 'r3' } } }]);
    // A question takes no exclusive lock and so reads once.
    events.length = 0;
    await service.edit(dto([{ lessonId: L1, patch: { roomId: 'r3' } }], { dryRun: true }), user);
    expect(events.filter((event) => event === 'read')).toHaveLength(1);
  });

  it('keeps the write a question is thrown after, in a dry run, so that the lessons after it are judged with it there', async () => {
    const { service, statements } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: () => { throw asked(); } }));
    const result = await service.edit(dto([L1, L2].map((lessonId) => ({ lessonId, patch: { isLocked: true } })), { dryRun: true }), user);
    expect(result).toMatchObject({ going: 2, clashing: 0 });
    // Released and not rolled back: its write stands (until the whole is rolled back).
    expect(statements.filter((sql) => sql.startsWith('ROLLBACK TO SAVEPOINT'))).toEqual([]);
  });

  it('says the exemption a move ended again in the undo (the undo is judged as the lesson was), and takes back one that the request gave (g535 M-2)', async () => {
    const answer = (over: Record<string, unknown>) => ({ id: L1, dayOfWeek: 2, startTime: '10:00', endTime: '11:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: true, isParked: false, ...over });
    // A lesson at 15:00, outside the frame on purpose, is moved into it: the judge ends the exemption, so the answer carries none.
    const moved = build([row(L1, 15, { isLocked: true, exemptFrom: ['FRAME'] })], writes({ [L1]: answer({}) }));
    const result = await moved.service.edit(dto([{ lessonId: L1, patch: { startTime: '10:00', endTime: '11:00' } }]), user);
    expect(result.undo).toEqual([{ lessonId: L1, patch: { startTime: '15:00', endTime: '16:00', exempt: ['FRAME'], expected: { startTime: '10:00', endTime: '11:00', exempt: [] } } }]);
    // A request that gives one is undone by taking it back.
    const given = build([row(L1, 8)], writes({ [L1]: answer({ startTime: '15:00', endTime: '16:00', exemptFrom: ['FRAME'] }) }));
    const asked = await given.service.edit(dto([{ lessonId: L1, patch: { startTime: '15:00', endTime: '16:00', exempt: ['FRAME'] } }]), user);
    expect(asked.undo[0]!.patch).toMatchObject({ exempt: [], expected: { exempt: ['FRAME'] } });
    // A lesson with no exemption before or after says nothing of one.
    const plain = build([row(L1, 8)], writes({ [L1]: answer({ startTime: '09:00', endTime: '10:00' }) }));
    expect((await plain.service.edit(dto([{ lessonId: L1, patch: { startTime: '09:00', endTime: '10:00' } }]), user)).undo[0]!.patch).not.toHaveProperty('exempt');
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

  it('writes a row of rooms whole from the worst order of the list: each lesson takes the next one\'s room, so each is tried after the lesson that lets it go (one try each)', async () => {
    // The judge over a timetable of three lessons at one time, a room each: a room another lesson holds is refused (ROOM).
    const held = new Map([[L1, 'r1'], [L2, 'r2'], [L3, 'r3']]);
    const updateIn = jest.fn(async (_tx: unknown, id: string, patch: Record<string, unknown>) => {
      const room = patch['roomId'] as string;
      if ([...held].some(([other, now]) => other !== id && now === room)) throw refused('ROOM');
      held.set(id, room);
      return { id, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: room, teacherId: 't1', coTeacherId: null, isLocked: false, isParked: false };
    });
    const { service, masters } = build([row(L1, 8, { roomId: 'r1' }), row(L2, 8, { roomId: 'r2' }), row(L3, 8, { roomId: 'r3' })], updateIn);
    const result = await service.edit(dto([{ lessonId: L1, patch: { roomId: 'r2' } }, { lessonId: L2, patch: { roomId: 'r3' } }, { lessonId: L3, patch: { roomId: 'r4' } }]), user);
    expect(result).toMatchObject({ going: 3, clashing: 0 });
    expect(masters.updateIn.mock.calls.map((call) => call[1])).toEqual([L3, L2, L1]);
  });

  it('refuses a lesson named twice before it reads anything, and a lesson that is not found with 404', async () => {
    const twice = build([row(L1, 8)], writes({}));
    await expect(twice.service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }, { lessonId: L1, patch: { isLocked: true } }]), user)).rejects.toBeInstanceOf(BadRequestException);
    expect(twice.tx.masterLesson.findMany).not.toHaveBeenCalled();
    const missing = build([row(L1, 8)], writes({}));
    await expect(missing.service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }, { lessonId: L2, patch: { isLocked: true } }]), user)).rejects.toMatchObject({ status: 404 });
    expect(missing.versions.snapshotInTransaction).not.toHaveBeenCalled();
  });

  it('writes nothing, and keeps no version, when every lesson is refused and none can be set aside', async () => {
    const { service } = build([row(L1, 8)], writes({ [L1]: () => { throw refused('', 'LESSON_CHANGED'); } }));
    const result = await service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }], { onClash: 'PARK' }), user);
    expect(result).toMatchObject({ going: 0, clashing: 1, parked: 0, versionId: null });
  });

  it('marks the transaction of a question (dryRun) as one, for the judge, and marks no transaction that writes: a question takes no weekday lunch lock, and a write is under the exclusive year lock (g568b)', async () => {
    for (const dryRun of [false, true]) {
      const marked = jest.spyOn(lunchReads, 'markAsQuestion');
      try {
        const { service, masters, tx } = build([row(L1, 8)], writes({}));
        await service.edit(dto([{ lessonId: L1, patch: { teacherId: 't2' } }], { dryRun }), user);
        expect(marked.mock.calls.map((call) => call[0])).toEqual(dryRun ? [tx] : []);
        // the transaction the lesson is written in is the one marked
        expect((masters.updateIn.mock.calls[0] as unknown[])[0]).toBe(tx);
      } finally {
        marked.mockRestore();
      }
    }
  });

  it('holds the year for no longer than Generera waits for it and ten seconds more, whatever the number of lessons (g535 L-5), and answers a transaction that ran out with its own 409 and nothing written', async () => {
    expect(massEditTimeoutMs()).toBe(MASS_EDIT_MAX_HOLD_MS);
    // And it is the time the transaction is given, for a write and for a question alike (a question holds the share an exclusive waiter queues behind).
    for (const dryRun of [false, true]) {
      const { service, prisma } = build([row(L1, 8)], writes({}));
      await service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }], { dryRun }), user);
      expect((prisma.withRls.mock.calls[0] as unknown[])[2]).toEqual({ timeoutMs: MASS_EDIT_MAX_HOLD_MS });
    }
    expect(MASS_EDIT_MAX_HOLD_MS).toBe(GENERERA_WAITS_FOR_THE_YEAR_MS + 10_000);
    // The wait the bound is made from is the wait Generera's save has: read from where it is set, so that a change of that wait is a change of this bound too.
    const lock = readFileSync(join(__dirname, '..', 'optimization', 'regeneration-lock.ts'), 'utf8');
    const waited = /export async function lockYearForRegeneration[\s\S]*?SET LOCAL lock_timeout = '(\d+)s'/.exec(lock);
    expect(Number(waited?.[1]) * 1000).toBe(GENERERA_WAITS_FOR_THE_YEAR_MS);
    const out = (error: unknown) => new MassEditService({ withRls: jest.fn(async () => { throw error; }) } as never, {} as never, {} as never, {} as never);
    const ranOut = new Prisma.PrismaClientKnownRequestError('Transaction already closed: A query cannot be executed on an expired transaction.', { code: 'P2028', clientVersion: 'test' });
    await expect(out(ranOut).edit(dto([{ lessonId: L1, patch: { isLocked: true } }]), user)).rejects.toMatchObject({ response: { code: 'MASS_EDIT_TIMED_OUT', params: { lessons: 1, seconds: 15 } } });
    // A deadlock the database broke, or a serialization failure, is the 409 every writer answers it with.
    const deadlock = new Prisma.PrismaClientKnownRequestError('Transaction failed due to a write conflict or a deadlock.', { code: 'P2034', clientVersion: 'test' });
    await expect(out(deadlock).edit(dto([{ lessonId: L1, patch: { isLocked: true } }]), user)).rejects.toMatchObject({ response: { code: 'WRITE_CONFLICT' } });
  });

  it('refuses lessons of two läsår with a 400 before the year is locked and before a version is saved (g535 L-4)', async () => {
    const { service, versions, tx } = build([row(L1, 8), row(L2, 9, { academicYearId: '22222222-2222-4222-8222-222222222222' })], writes({}));
    await expect(service.edit(dto([L1, L2].map((lessonId) => ({ lessonId, patch: { isLocked: true } }))), user)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
  });

  it('keeps what is set aside when every lesson clashes and the request says park: nothing went, and the lessons that were set aside are the whole of the change (g535 M-7)', async () => {
    const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: () => { throw refused('TEACHER'); }, [L2]: () => { throw refused('ROOM'); } }));
    const result = await service.edit(dto([L1, L2].map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } })), { onClash: 'PARK' }), user);
    expect(result).toMatchObject({ going: 0, clashing: 2, parked: 2, versionId: 'v-1' });
    expect(masters.updateIn.mock.calls.filter((call) => (call[2] as Record<string, unknown>)['isParked'] === true).map((call) => call[1])).toEqual([L1, L2]);
  });

  it('refuses a lesson that is changed to nothing with a 400 before it reads anything: it would be counted as a lesson that goes, and a request of those would keep a version of nothing (g535 L-8)', async () => {
    for (const patch of [{}, { propagate: false }, { expected: { isLocked: false } }]) {
      const { service, tx, versions, masters } = build([row(L1, 8), row(L2, 9)], writes({}));
      await expect(service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }, { lessonId: L2, patch }]), user)).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
      expect(masters.updateIn).not.toHaveBeenCalled();
    }
    // Every field that changes a lesson counts, each ALONE (`null`, a room taken away, and `false`, a lock taken off, among them): a field left out of the list is a 400 for a request that is fine (g544).
    for (const patch of [{ dayOfWeek: 3 }, { startTime: '09:00' }, { endTime: '10:00' }, { roomId: null }, { teacherId: 't2' }, { coTeacherId: 't3' }, { isLocked: false }, { isParked: true }, { exempt: [] }]) {
      const { service } = build([row(L1, 8)], writes({}));
      await expect(service.edit(dto([{ lessonId: L1, patch }]), user)).resolves.toMatchObject({ going: 1 });
    }
  });

  it('refuses a day, a time, a lock or a parking that is null: null names no change there, and it clears a room or a teacher only (g563 L-5)', async () => {
    for (const patch of [{ dayOfWeek: null }, { startTime: null }, { endTime: null }, { isLocked: null }, { isParked: null }]) {
      const { service, versions } = build([row(L1, 8)], writes({}));
      const error = await service.edit(dto([{ lessonId: L1, patch }]), user).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).message).toBe('items: varje lektion säger vad den ändras till (en dag, en tid, en sal, en lärare, ett lås, en lektion som ställs undan eller ett undantag).');
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    }
    // A null beside something that is a change does not make it none.
    await expect(build([row(L1, 8)], writes({})).service.edit(dto([{ lessonId: L1, patch: { dayOfWeek: null, isLocked: true } }]), user)).resolves.toMatchObject({ going: 1 });
  });

  it('says a lesson that a colleague has taken away with a code and the ids, in Swedish, and writes nothing (g563 L-4)', async () => {
    const { service, versions } = build([row(L1, 8)], writes({}));
    const error = await service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }, { lessonId: L2, patch: { isLocked: true } }]), user).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toEqual({
      message: 'En av lektionerna finns inte längre: den har tagits bort, eller så är en ändring från en vecka redan ångrad. Ingenting ändrades. Markera lektionerna igen.',
      code: 'MASS_EDIT_LESSON_GONE',
      params: { count: 1, lessonIds: L2 },
    });
    expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    // Two gone: the count says it and both ids are there, in the order of the request.
    const two = await build([row(L1, 8)], writes({})).service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }, { lessonId: L2, patch: { isLocked: true } }, { lessonId: L3, patch: { isLocked: true } }]), user).catch((e: unknown) => e);
    expect((two as NotFoundException).getResponse()).toMatchObject({ message: '2 av lektionerna finns inte längre: de har tagits bort, eller så är en ändring från en vecka redan ångrad. Ingenting ändrades. Markera lektionerna igen.', params: { count: 2, lessonIds: `${L2},${L3}` } });
  });

  it('writes nothing and keeps no version when every lesson that goes already stands as asked, and says no undo: the same Ångra sent a second time (g563 L-1)', async () => {
    // L1 stands where the request says (a room, a time) and L2 is not locked: both are the state the request asks for.
    const { service } = build([row(L1, 8), row(L2, 9)], writes({}));
    const twice = await service.edit(dto([{ lessonId: L1, patch: { startTime: '08:00', endTime: '09:00', roomId: 'r1' } }, { lessonId: L2, patch: { isLocked: false } }]), user);
    expect(twice).toMatchObject({ going: 2, clashing: 0, parked: 0, versionId: null, undo: [] });
    // One lesson that does not stand as asked is a write: the version is kept and the undo says what it put back.
    const mixed = await build([row(L1, 8), row(L2, 9)], writes({})).service.edit(dto([{ lessonId: L1, patch: { roomId: 'r1' } }, { lessonId: L2, patch: { roomId: 'r2' } }]), user);
    expect(mixed.versionId).toBe('v-1');
    expect(mixed.undo.length).toBeGreaterThan(0);
    // An exemption that is held as said, and one that is not.
    const held = await build([row(L1, 8, { exemptFrom: ['FRAME'] })], writes({})).service.edit(dto([{ lessonId: L1, patch: { exempt: ['FRAME'] } }]), user);
    expect(held).toMatchObject({ versionId: null, undo: [] });
    const gone = await build([row(L1, 8, { exemptFrom: ['FRAME'] })], writes({})).service.edit(dto([{ lessonId: L1, patch: { exempt: [] } }]), user);
    expect(gone.versionId).toBe('v-1');
  });

  it('says more lessons than any request takes in Swedish, with every number, as the message of the 400 and not only under errors (g563 L-3)', async () => {
    const list = Array.from({ length: 26 }, (_, index) => `00000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`);
    const { service, versions } = build(list.map((id) => row(id, 8)), writes({}));
    const error = await service.edit(dto(list.map((lessonId) => ({ lessonId, patch: { isLocked: true } }))), user).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).message).toBe('items: högst 15 lektioner åt gången (12 för en flytt, 15 för ett byte av sal, 14 för ett byte av lärare, 14 för en parkering), och högst 22 när bara låset ändras (26 är för många).');
    expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    // The lists that say what the question said are held to the same number, in Swedish.
    const long = await build([row(L1, 8)], writes({})).service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }], { expectedClashing: list }), user).catch((e: unknown) => e);
    expect((long as BadRequestException).message).toBe('expectedClashing: högst 22 lektioner, som frågan sa (26 är för många).');
    const parked = await build([row(L1, 8)], writes({})).service.edit(dto([{ lessonId: L1, patch: { isParked: true } }], { onClash: 'PARK', expectedParked: list }), user).catch((e: unknown) => e);
    expect((parked as BadRequestException).message).toBe('expectedParked: högst 22 lektioner, som frågan sa (26 är för många).');
  });

  it('tells a lock the sentence of a class with no lunch break without the answer a lock cannot give, and tells a move the whole of it (g563 L-8)', async () => {
    const lunch = () => new ConflictException({
      message: 'Klass 7A får ingen lunchrast på tisdag: lektionen lämnar inte 30 minuter ledigt mellan 11:00 och 13:00. Generera nekar veckan så länge det är så, också med Lägg ändå.',
      code: 'MASTER_LESSON_REFUSED',
      params: { reason: 'LUNCH', reasons: 'LUNCH' },
    });
    const lock = await build([row(L1, 8)], writes({ [L1]: () => { throw lunch(); } })).service.edit(dto([{ lessonId: L1, patch: { isLocked: true, propagate: false } }], { dryRun: true }), user);
    expect(lock.lessons[0]!.message).toBe('Klass 7A får ingen lunchrast på tisdag: lektionen lämnar inte 30 minuter ledigt mellan 11:00 och 13:00. Generera nekar veckan så länge det är så.');
    const lockError = await build([row(L1, 8)], writes({ [L1]: () => { throw lunch(); } })).service.edit(dto([{ lessonId: L1, patch: { isLocked: true } }]), user).catch((e: unknown) => e);
    expect(((lockError as ConflictException).getResponse() as { message: string }).message).toContain('Generera nekar veckan så länge det är så.');
    expect(((lockError as ConflictException).getResponse() as { message: string }).message).not.toContain('Lägg ändå');
    const move = await build([row(L1, 8)], writes({ [L1]: () => { throw lunch(); } })).service.edit(dto([{ lessonId: L1, patch: { startTime: '11:00', endTime: '12:00' } }], { dryRun: true }), user);
    expect(move.lessons[0]!.message).toContain(', också med Lägg ändå.');
  });

  describe('a ring (g535 L-6)', () => {
    // Two lessons that swap teachers at the same time (7A has t1 and 8B has t2): each is refused because the other still has the teacher it asks for.
    const swapTeachers = () => [row(L1, 8, { teacherId: 't1', roomId: 'r1' }), row(L2, 8, { teacherId: 't2', roomId: 'r2' })];
    const swap = [
      { lessonId: L1, patch: { teacherId: 't2' } },
      { lessonId: L2, patch: { teacherId: 't1' } },
    ];
    const bothRefused = () => writes({ [L1]: () => { throw refused('TEACHER'); }, [L2]: () => { throw refused('TEACHER'); } });

    it('says that it is a ring, after the judge\'s own sentence, in a question, and counts them in the 409 of a request told to cancel', async () => {
      const asked = build(swapTeachers(), bothRefused());
      const answer = await asked.service.edit(dto(swap, { dryRun: true }), user);
      expect(answer.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.ring])).toEqual([[L1, 'REFUSED', true], [L2, 'REFUSED', true]]);
      expect(answer.lessons[0]!.message).toBe(`Krock. ${MASS_EDIT_RING_SENTENCE}`);

      const cancelled = build(swapTeachers(), bothRefused());
      const error = (await cancelled.service.edit(dto(swap), user).catch((e: unknown) => e)) as ConflictException;
      expect(error.getResponse()).toMatchObject({ code: 'MASS_EDIT_HAS_CLASHES', params: { going: 0, clashing: 2, ring: 2 } });
      expect((error.getResponse() as { message: string }).message).toContain('2 av dem är en ring');
    });

    it('does not set a ring aside when told to park: they clash with each other and with nothing else, and the swap is possible as one; a lesson that clashes alone is set aside as before', async () => {
      const { service, masters } = build(
        [...swapTeachers(), row(L3, 10, { teacherId: 't1', roomId: 'r3' })],
        writes({ [L1]: () => { throw refused('TEACHER'); }, [L2]: () => { throw refused('TEACHER'); }, [L3]: () => { throw refused('TEACHER'); } }),
      );
      const result = await service.edit(dto([...swap, { lessonId: L3, patch: { teacherId: 't9' } }], { onClash: 'PARK' }), user);
      const parkings = masters.updateIn.mock.calls.filter((call) => (call[2] as Record<string, unknown>)['isParked'] === true).map((call) => call[1]);
      expect(parkings).toEqual([L3]);
      expect(result).toMatchObject({ going: 0, clashing: 3, parked: 1 });
      expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.ring])).toEqual([[L1, 'REFUSED', true], [L2, 'REFUSED', true], [L3, 'PARKED', undefined]]);
    });

    it('is no ring when two lessons stand over each other\'s places and are refused for the lessons beside them, and PARK sets both aside as it did (g544)', async () => {
      // L1 (7A, t1, r1) an hour on and L2 (8B, t2, r2) an hour back: each asks for the other's place, and each is refused for a lesson that is not in the request.
      const rows = [row(L1, 8, { teacherId: 't1', roomId: 'r1' }), row(L2, 9, { teacherId: 't2', roomId: 'r2' })];
      const over = [{ lessonId: L1, patch: { startTime: '09:00', endTime: '10:00' } }, { lessonId: L2, patch: { startTime: '08:00', endTime: '09:00' } }];
      const both = () => writes({ [L1]: () => { throw refused('TEACHER'); }, [L2]: () => { throw refused('ROOM'); } });
      const asked = await build(rows, both()).service.edit(dto(over, { dryRun: true }), user);
      expect(asked.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.ring])).toEqual([[L1, 'REFUSED', undefined], [L2, 'REFUSED', undefined]]);
      expect(asked.lessons.every((lesson) => !(lesson.message ?? '').includes(MASS_EDIT_RING_SENTENCE))).toBe(true);
      const { service, masters } = build(rows, both());
      const result = await service.edit(dto(over, { onClash: 'PARK' }), user);
      expect(masters.updateIn.mock.calls.filter((call) => (call[2] as Record<string, unknown>)['isParked'] === true).map((call) => call[1])).toEqual([L1, L2]);
      expect(result).toMatchObject({ going: 0, clashing: 2, parked: 2 });
    });

    it('is no ring when two lessons of one class are moved to overlap each other, and is one when they exchange times (g544)', async () => {
      const rows = [row(L1, 8, { studentGroupId: 'g7a' }), row(L2, 9, { studentGroupId: 'g7a' })];
      const both = () => writes({ [L1]: () => { throw refused('GROUP'); }, [L2]: () => { throw refused('GROUP'); } });
      const overlapping = [{ lessonId: L1, patch: { startTime: '08:30', endTime: '09:30' } }, { lessonId: L2, patch: { startTime: '08:15', endTime: '09:15' } }];
      const swapped = [{ lessonId: L1, patch: { startTime: '09:00', endTime: '10:00' } }, { lessonId: L2, patch: { startTime: '08:00', endTime: '09:00' } }];
      const ring = async (items: typeof swapped) => (await build(rows, both()).service.edit(dto(items, { dryRun: true }), user)).lessons.map((lesson) => lesson.ring);
      expect(await ring(overlapping)).toEqual([undefined, undefined]);
      expect(await ring(swapped)).toEqual([true, true]);
    });

    it('is not a ring when only one of them is refused, or when what they take is not what the other holds', async () => {
      // L2 goes (nothing holds t3), so L1 is refused for a lesson that is not in the request's ring: a lesson that waits for one that went through is no ring.
      const one = build(swapTeachers(), writes({ [L1]: () => { throw refused('TEACHER'); } }));
      const answer = await one.service.edit(dto([{ lessonId: L1, patch: { teacherId: 't2' } }, { lessonId: L2, patch: { teacherId: 't3' } }], { dryRun: true }), user);
      expect(answer.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.ring])).toEqual([[L1, 'REFUSED', undefined], [L2, 'APPLIED', undefined]]);
    });
  });

  describe('a swap where one of the two was changed by somebody else (g544)', () => {
    it('is no ring: that lesson is refused for what somebody did, and the other is refused for a lesson that cannot go, which no swap mends', async () => {
      const rows = [row(L1, 8, { teacherId: 't1', roomId: 'r1' }), row(L2, 8, { teacherId: 't2', roomId: 'r2' })];
      const { service } = build(rows, writes({ [L1]: () => { throw refused('TEACHER'); }, [L2]: () => { throw refused('', 'LESSON_CHANGED'); } }));
      const answer = await service.edit(dto([{ lessonId: L1, patch: { teacherId: 't2' } }, { lessonId: L2, patch: { teacherId: 't1' } }], { dryRun: true }), user);
      expect(answer.lessons.map((lesson) => [lesson.lessonId, lesson.code, lesson.ring])).toEqual([[L1, 'MASTER_LESSON_REFUSED', undefined], [L2, 'LESSON_CHANGED', undefined]]);
      expect(answer.lessons[0]!.message).toBe('Krock.');
    });
  });

  describe('the 409 of a request told to cancel says which lessons and why (g535 L-9)', () => {
    const codes = { [L1]: () => { throw refused('TEACHER,ROOM'); }, [L2]: () => { throw refused('', 'LESSON_CHANGED'); }, [L3]: () => { throw refused('', 'LESSON_IS_PLACED'); } };

    it('carries the lessons in the order of the request, the rules once each, and how many were changed by somebody else, are a förläggning\'s and are in a ring', async () => {
      const { service } = build([row(L1, 8), row(L2, 9), row(L3, 10)], writes(codes));
      const error = (await service.edit(dto([L3, L2, L1].map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } }))), user).catch((e: unknown) => e)) as ConflictException;
      expect((error.getResponse() as { params: unknown }).params).toMatchObject({ going: 0, clashing: 3, changed: 1, placed: 1, ring: 0, parkable: 1, lessonIds: `${L3},${L2},${L1}`, reasons: 'TEACHER,ROOM' });
      // The first of them, as the judge said it, is in the sentence: the undo of the toast is sent without a question before it.
      expect((error.getResponse() as { message: string }).message).toContain('Först i listan:');
    });

    describe('offers what PARK does, and not what it does not (g544 L-5)', () => {
      const sentenceOf = async (codesOf: Record<string, () => never>, lessons: string[]) => {
        const { service } = build(lessons.map((id, index) => row(id, 8 + index)), writes(codesOf));
        const error = (await service.edit(dto(lessons.map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } }))), user).catch((e: unknown) => e)) as ConflictException;
        const body = error.getResponse() as { message: string; params: { parkable: number; choices: string } };
        // The explanation is the message and the choices are a field of their own (g553 L-10): a refused undo shows the one and the dialog adds the other.
        expect(body.message).not.toContain('Välj att');
        expect(body.message).not.toContain('Parkera ställer inte undan');
        expect(body.params.choices.length).toBeLessThanOrEqual(200);
        return { sentence: body.params.choices, parkable: body.params.parkable };
      };
      const changed = () => { throw refused('TEACHER', 'LESSON_CHANGED'); };
      const clash = () => { throw refused('TEACHER'); };

      it('offers to park the rest when the rest is all lessons the judge refused for a clash', async () => {
        const answer = await sentenceOf({ [L1]: clash, [L2]: clash }, [L1, L2]);
        expect(answer.parkable).toBe(2);
        expect(answer.sentence).toContain('Välj att ändra de som går och parkera resten, att ändra de som går och låta resten stå kvar, eller att avbryta.');
      });

      it('says how many can be parked, and that the others stay as they are, when only some of them can', async () => {
        const answer = await sentenceOf({ [L1]: clash, [L2]: changed }, [L1, L2]);
        expect(answer.parkable).toBe(1);
        expect(answer.sentence).toContain('parkera de 1 som går att parkera (de andra 1 står kvar), att ändra de som går och låta alla 2 stå kvar, eller att avbryta.');
        expect(answer.sentence).not.toContain('parkera resten');
      });

      it('does not offer to park what PARK does not set aside, and says what goes instead', async () => {
        const answer = await sentenceOf({ [L2]: changed, [L3]: changed }, [L1, L2, L3]);
        expect(answer.parkable).toBe(0);
        expect(answer.sentence).toContain('Parkera ställer inte undan någon av dem. Välj att ändra de 1 som går och låta de 2 stå kvar som de är, eller avbryt.');
        expect(answer.sentence).not.toContain('parkera resten');
      });

      it('says there is nothing to change when nothing goes and nothing can be parked', async () => {
        const answer = await sentenceOf({ [L1]: changed, [L2]: changed }, [L1, L2]);
        expect(answer.sentence).toContain('Parkera ställer inte undan någon av dem, och ingen lektion går, så det finns inget att ändra nu.');
      });

      it('does not offer to park a ring (two lessons that take each other\'s teacher: no order lets one through)', async () => {
        const { service } = build([row(L1, 8, { teacherId: 't1' }), row(L2, 8, { teacherId: 't2', roomId: 'r2' })], writes({ [L1]: clash, [L2]: clash }));
        const swap = (lessonId: string, teacherId: string) => ({ lessonId, patch: { teacherId } });
        const error = (await service.edit(dto([swap(L1, 't2'), swap(L2, 't1')]), user).catch((e: unknown) => e)) as ConflictException;
        const body = error.getResponse() as { message: string; params: { ring: number; parkable: number; choices: string } };
        expect(body.params).toMatchObject({ ring: 2, parkable: 0 });
        expect(body.message).toContain('2 av dem är en ring.');
        expect(body.params.choices).toContain('Parkera ställer inte undan någon av dem');
        expect(body.params.choices).not.toContain('parkera resten');
      });
    });

    it('names them in the order of the request when the order of the writes is not that order (a lesson that moves into the place of another is written after it)', async () => {
      // L1 08:00 -> 09:00 moves into the place L2 leaves (09:00 -> 10:00), so L2 is tried first; both are refused.
      const { service } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: () => { throw refused('ROOM'); }, [L2]: () => { throw refused('TEACHER'); } }));
      const hour = (lessonId: string, from: string) => ({ lessonId, patch: { startTime: from, endTime: `${String(Number(from.slice(0, 2)) + 1).padStart(2, '0')}:00` } });
      const error = (await service.edit(dto([hour(L1, '09:00'), hour(L2, '10:00')]), user).catch((e: unknown) => e)) as ConflictException;
      expect((error.getResponse() as { params: { lessonIds: string; reasons: string } }).params).toMatchObject({ lessonIds: `${L1},${L2}`, reasons: 'ROOM,TEACHER' });
    });

    it('names in the sentence the first lesson of the request, as the judge said it, and not the first that was written (g544)', async () => {
      // L1 08:00 -> 09:00 moves into the place L2 leaves, so L2 is written (and refused) first; the first of the request is L1.
      const said = (message: string) => () => { throw new ConflictException({ message, code: 'MASTER_LESSON_REFUSED', params: { reason: 'ROOM', reasons: 'ROOM' } }); };
      const { service } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: said('Krock med sjuan.'), [L2]: said('Krock med åttan.') }));
      const hour = (lessonId: string, from: string) => ({ lessonId, patch: { startTime: from, endTime: `${String(Number(from.slice(0, 2)) + 1).padStart(2, '0')}:00` } });
      const error = (await service.edit(dto([hour(L1, '09:00'), hour(L2, '10:00')]), user).catch((e: unknown) => e)) as ConflictException;
      const message = (error.getResponse() as { message: string }).message;
      expect(message).toContain('Först i listan: Krock med sjuan.');
      expect(message).not.toContain('Krock med åttan.');
    });

    it('names five lessons at most and the rules in under 200 characters, so that what the problem forwards (flat params, strings of 200 at most) is all of it', async () => {
      const ids = Array.from({ length: 8 }, (_, index) => `00000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`);
      const rules = Array.from({ length: 40 }, (_, index) => `RULE_NUMBER_${index}`);
      const { service } = build(ids.map((id, index) => row(id, 8, { dayOfWeek: 1 + (index % 5) })), writes(Object.fromEntries(ids.map((id, index) => [id, () => { throw refused(rules.slice(index * 5, index * 5 + 5).join(',')); }]))));
      const error = (await service.edit(dto(ids.map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } }))), user).catch((e: unknown) => e)) as ConflictException;
      const params = (error.getResponse() as { params: { lessonIds: string; reasons: string } }).params;
      expect(params.lessonIds.split(',')).toEqual(ids.slice(0, 5));
      expect(params.reasons.length).toBeLessThanOrEqual(200);
      expect(params.reasons.split(',').every((rule) => rules.includes(rule))).toBe(true);

      // Through the filter every answer goes through: what it keeps is the whole of the params (at most 20 keys, finite numbers and strings of 200 at most).
      const response = { status: jest.fn().mockReturnThis(), setHeader: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
      const filter = new HttpExceptionFilter();
      Object.assign(filter, { logger: { warn: jest.fn(), error: jest.fn() } });
      filter.catch(error, { switchToHttp: () => ({ getRequest: () => ({ method: 'POST', url: '/api/v1/master-lessons/bulk' }), getResponse: () => response }) } as unknown as ArgumentsHost);
      const sent = response.json.mock.calls[0][0] as { code: string; params: Record<string, unknown> };
      expect(sent.code).toBe('MASS_EDIT_HAS_CLASHES');
      expect(sent.params).toEqual(expect.objectContaining({ going: 0, clashing: 8, changed: 0, placed: 0, ring: 0, parkable: 8, lessonIds: params.lessonIds, reasons: params.reasons }));
    });
  });

  describe('a block card in the selection (g535 L-7)', () => {
    const BLOCK = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const OTHER = '00000000-0000-4000-8000-000000000999';
    const JOINED = '00000000-0000-4000-8000-000000000777';
    const FOLLOWED = '00000000-0000-4000-8000-000000000888';
    /** Two lessons of a språkval's two posts, standing together on Tuesday 08:00. */
    const pair = () => [row(L1, 8), row(L2, 8)];
    const posts = [{ studentGroupId: `group-${L1}`, subjectId: 'subject-1', blockId: BLOCK }, { studentGroupId: `group-${L2}`, subjectId: 'subject-1', blockId: BLOCK }];
    /** The block's other lessons as the leader reads them: the other post's lesson, standing in the leader's slot. */
    const sibling = (id: string, over: Record<string, unknown> = {}) => ({
      blockId: BLOCK, name: 'Språkval', otherPostId: `post-${id}`, id, studentGroupId: `group-${id}`, subjectId: 'subject-1', dayOfWeek: 2, startTime: '08:00', endTime: '09:00',
      recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isGenerated: true, isLocked: false, ...over,
    });
    const moved = (over: Record<string, unknown> = {}) => ({
      lessons: [L1, L2].map((id) => ({ id, dayOfWeek: 2, startTime: '09:00', endTime: '10:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: true, isParked: false, exemptFrom: [] })),
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      warnings: [] as unknown[],
      joined: [] as unknown[],
      followed: [] as string[],
      lockedLessonIds: [L1, L2],
      lockedByMove: true,
      ...over,
    });
    const hour = (lessonId: string, over: Record<string, unknown> = {}) => ({ lessonId, patch: { startTime: '09:00', endTime: '10:00', ...over } });
    const cardWorld = (move: jest.Mock, over: Partial<CardFixtures> = {}) => build(pair(), writes({}), { posts, siblings: [sibling(L2)], move, ...over });

    it('moves a whole card as the card it is, in the transaction, and answers each lesson of it, the lock on the block and what the card took along', async () => {
      const move = jest.fn(async () => moved({ warnings: [{ code: 'BLOCK_SPLIT' }], followed: [FOLLOWED], lockedLessonIds: [L1, L2, OTHER] }));
      const { service, masters, versions } = cardWorld(move);
      const result = await service.edit(dto([hour(L1), hour(L2)]), user);
      expect(masters.updateIn).not.toHaveBeenCalled();
      expect(move).toHaveBeenCalledTimes(1);
      expect(move.mock.calls[0]!.slice(1, 3)).toEqual([{ lessonIds: [L1, L2], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' }, user]);
      // The classes are told once by the request, so the move is given the list and does not tell them itself.
      expect(Array.isArray((move.mock.calls[0] as unknown[])[3])).toBe(true);
      expect(versions.snapshotInTransaction).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ going: 2, clashing: 0, parked: 0 });
      expect(result.lessons).toEqual([
        { lessonId: L1, status: 'APPLIED', card: true, warnings: [{ code: 'BLOCK_SPLIT' }], lockedByMove: true, lockedLessonIds: [L1, L2, OTHER], followedLessonIds: [FOLLOWED] },
        { lessonId: L2, status: 'APPLIED', card: true, lockedByMove: true },
      ]);
    });

    it('says a parked clash of a card’s lesson on the card’s own row, also when another row was written first', async () => {
      const warning = (lesson: string) => ({ code: 'PARKED_ROWS_MET' as const, params: { kind: 'GROUP' as const, lesson, count: 1, date: '2026-08-10', explain: 'yes' as const } });
      const asked = jest.spyOn(parkedClashes, 'parkedRowsMet').mockResolvedValue([{ movedLessonId: L2, warning: warning('Idrott · 7A') }]);
      try {
        const move = jest.fn(async (...args: unknown[]) => {
          (args[3] as Array<{ id: string }>).push({ id: L1 }, { id: L2 });
          return moved();
        });
        const updating = jest.fn(async (...args: unknown[]) => {
          (args[4] as Array<{ id: string }>).push({ id: args[1] as string });
          return writes({})(args[0], args[1] as string, args[2] as Record<string, unknown>);
        });
        const { service } = build([row(L3, 12), ...pair()], updating, { posts, siblings: [sibling(L2)], move });
        const result = await service.edit(dto([{ lessonId: L3, patch: { teacherId: 't2' } }, hour(L1), hour(L2)]), user);
        expect(result.lessons.map((lesson) => [lesson.lessonId, (lesson.warnings ?? []).length])).toEqual([
          [L3, 0],
          [L1, 1],
          [L2, 0],
        ]);
      } finally {
        asked.mockRestore();
      }
    });

    it('leaves the rast’s question to the request: the card’s move is told not to ask, and its lessons stood on the card’s one time (L2c)', async () => {
      const spy = jest.spyOn(weekRulesOfAWrite, 'rastBeforeWarnings').mockResolvedValue([]);
      try {
        const move = jest.fn(async () => moved());
        const { service } = cardWorld(move);
        await service.edit(dto([hour(L1), hour(L2)]), user);
        expect((move.mock.calls[0] as unknown[])[5]).toEqual({ rastByCaller: true, parkedByCaller: true });
        const stood = { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 };
        expect(spy.mock.calls.map((call) => [call[3].map((lesson) => lesson.id), call[4]])).toEqual([
          [
            [L1, L2],
            new Map([
              [L1, stood],
              [L2, stood],
            ]),
          ],
        ]);
      } finally {
        spy.mockRestore();
      }
    });

    it('puts a card back as a card: the lessons\' own patches, expecting what the move gave, and what it took along, let join and locked said on the first (the undo goes through the same road)', async () => {
      const move = jest.fn(async () => moved({ joined: [{ id: JOINED, isGenerated: true }], followed: [FOLLOWED], lockedLessonIds: [L1, L2, OTHER] }));
      const { service } = cardWorld(move);
      const result = await service.edit(dto([hour(L1, { propagate: false }), hour(L2, { propagate: false })]), user);
      expect(result.undo).toEqual([
        { lessonId: L2, patch: { dayOfWeek: 2, startTime: '08:00', endTime: '09:00', propagate: false, expected: { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } } },
        {
          lessonId: L1,
          patch: { dayOfWeek: 2, startTime: '08:00', endTime: '09:00', propagate: false, expected: { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } },
          card: { follow: [FOLLOWED], leave: [{ id: JOINED, isGenerated: true }], unlock: [L1, L2, OTHER] },
        },
      ]);

      // Sent as the next request, with the lessons standing where the move left them (and the lesson that joined them standing there too): the card is found again, moved back with
      // `follow` and `leave`, and the lock taken off the lessons the move had put it on.
      const standing = [row(L1, 9), row(L2, 9)];
      const back = build(standing, writes({}), { stored: standing.map((entry) => ({ ...entry, extraGroups: [], participants: [] })), posts, siblings: [sibling(L2, { startTime: '09:00', endTime: '10:00' }), sibling(JOINED, { startTime: '09:00', endTime: '10:00', otherPostId: 'post-j' })], move: jest.fn(async () => moved()), lock: jest.fn(async () => ({ lessonIds: [L1, L2, OTHER] })) });
      const undone = await back.service.edit(dto(result.undo.map((step) => ({ ...step })) as never), user);
      expect(back.masters.updateIn).not.toHaveBeenCalled();
      expect(back.masters.moveBlockCardIn.mock.calls[0]![1]).toEqual({ lessonIds: [L2, L1], dayOfWeek: 2, startTime: '08:00', endTime: '09:00', propagate: false, follow: [FOLLOWED], leave: [{ id: JOINED, isGenerated: true }] });
      expect(back.masters.lockBlockIn.mock.calls[0]![1]).toEqual({ blockId: BLOCK, isLocked: false, lessonIds: [L1, L2, OTHER] });
      expect(undone).toMatchObject({ going: 2, clashing: 0 });
    });

    it('is not a card when a lesson of the block stands there that the selection does not name, and then the lessons are written one by one as a hand edit writes them', async () => {
      const move = jest.fn();
      const { service, masters } = cardWorld(move, { siblings: [sibling(L2), sibling(L3)] });
      await service.edit(dto([hour(L1), hour(L2)]), user);
      expect(move).not.toHaveBeenCalled();
      expect(masters.updateIn.mock.calls.map((call) => call[1]).sort()).toEqual([L1, L2]);
    });

    it('is not a card when the lessons are changed in anything but time, when they are not changed alike, when one is set aside or stands against a rule on purpose, or when they are not in a block', async () => {
      const cases: Array<[string, Array<{ lessonId: string; patch: Record<string, unknown> }>, { rows?: ReturnType<typeof row>[]; posts?: CardFixtures['posts'] }]> = [
        ['a room besides the time', [hour(L1, { roomId: 'r2' }), hour(L2, { roomId: 'r2' })], {}],
        ['not alike', [hour(L1), { lessonId: L2, patch: { startTime: '10:00', endTime: '11:00' } }], {}],
        ['an exemption', [hour(L1), hour(L2)], { rows: [row(L1, 8, { exemptFrom: ['FRAME'] }), row(L2, 8)] }],
        ['no block', [hour(L1), hour(L2)], { posts: [] }],
      ];
      for (const [label, items, over] of cases) {
        const move = jest.fn();
        const { service, masters } = build(over.rows ?? pair(), writes({}), { posts: over.posts ?? posts, siblings: [sibling(L2)], move });
        await service.edit(dto(items), user);
        expect([label, move.mock.calls.length]).toEqual([label, 0]);
        expect(masters.updateIn).toHaveBeenCalled();
      }
    });

    it('finds no card among lessons of which one is set aside, one stands where it is put, two are one post\'s, or the weeks and the time are not one slot, and writes them as a hand edit does (g545)', async () => {
      // Each case has the block's other lessons as the leader reads them (a card would form of the lessons named, were it not for the one thing the case says).
      const cases: Array<[string, Array<{ lessonId: string; patch: Record<string, unknown> }>, ReturnType<typeof row>[], CardFixtures['posts'], Array<Record<string, unknown>>]> = [
        ['one is on the tray', [hour(L1), hour(L2)], [row(L1, 8, { isParked: true }), row(L2, 8)], posts, [sibling(L2)]],
        ['one is put where it stands', [hour(L1, { startTime: '08:00', endTime: '09:00' }), hour(L2, { startTime: '08:00', endTime: '09:00' })], pair(), posts, [sibling(L2)]],
        ['two of one post', [hour(L1), hour(L2), hour(L3)], [row(L1, 8, { studentGroupId: 'group-x' }), row(L2, 8, { studentGroupId: 'group-x' }), row(L3, 8)], [{ studentGroupId: 'group-x', subjectId: 'subject-1', blockId: BLOCK }, { studentGroupId: `group-${L3}`, subjectId: 'subject-1', blockId: BLOCK }], [sibling(L3)]],
        // Two lessons of a block on different days that are sent to one place are two moves, and no card: they do not stand together.
        ['two days to one place', [hour(L1, { dayOfWeek: 5 }), hour(L2, { dayOfWeek: 5 })], [row(L1, 8), row(L2, 8, { dayOfWeek: 3 })], posts, [sibling(L2)]],
      ];
      for (const [label, items, rows, blockPosts, siblings] of cases) {
        const move = jest.fn(async () => moved());
        const { service, masters } = build(rows, writes({}), { posts: blockPosts, siblings, move });
        await service.edit(dto(items), user);
        expect([label, move.mock.calls.length]).toEqual([label, 0]);
        expect([label, masters.updateIn.mock.calls.length]).toEqual([label, items.length]);
      }
    });

    it('tries a lesson that takes a room or a teacher a card\'s second lesson holds after the card, and not before it (the card holds what every one of its lessons holds) (g545)', async () => {
      const move = jest.fn(async () => moved());
      // L3 stands at the card\'s time and takes room r2, which the card\'s second lesson (L2) holds and lets go of by moving.
      const rows = [row(L1, 8), row(L2, 8, { roomId: 'r2', teacherId: 't2' }), row(L3, 8, { roomId: 'r3', teacherId: 't3' })];
      const { service, masters } = build(rows, writes({}), { posts, siblings: [sibling(L2)], move });
      await service.edit(dto([{ lessonId: L3, patch: { roomId: 'r2' } }, hour(L1), hour(L2)]), user);
      expect(move.mock.invocationCallOrder[0]!).toBeLessThan(masters.updateIn.mock.invocationCallOrder[0]!);
    });

    it('says in the 409 how many lessons go, a card counted by the lessons it has (g545)', async () => {
      const move = jest.fn(async () => moved());
      const { service } = build([row(L1, 8), row(L2, 8), row(L3, 9)], writes({ [L3]: () => { throw refused('TEACHER'); } }), { posts, siblings: [sibling(L2)], move });
      const error = (await service.edit(dto([hour(L1), hour(L2), { lessonId: L3, patch: { startTime: '10:00', endTime: '11:00' } }]), user).catch((e: unknown) => e)) as ConflictException;
      expect((error.getResponse() as { params: unknown }).params).toMatchObject({ going: 2, clashing: 1, lessonIds: L3 });
    });

    it('answers every lesson of a card the judge refuses, counts them as lessons, and does not set the card aside when told to park', async () => {
      const move = jest.fn(async () => { throw refused('TEACHER'); });
      const { service, masters } = cardWorld(move);
      const answered = await service.edit(dto([hour(L1), hour(L2)], { onClash: 'PARK' }), user);
      expect(answered).toMatchObject({ going: 0, clashing: 2, parked: 0, versionId: null });
      expect(answered.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.card])).toEqual([[L1, 'REFUSED', true], [L2, 'REFUSED', true]]);
      expect(masters.updateIn).not.toHaveBeenCalled();
      const cancelled = build(pair(), writes({}), { posts, siblings: [sibling(L2)], move });
      const error = (await cancelled.service.edit(dto([hour(L1), hour(L2)]), user).catch((e: unknown) => e)) as ConflictException;
      expect((error.getResponse() as { params: unknown }).params).toMatchObject({ going: 0, clashing: 2, lessonIds: `${L1},${L2}`, reasons: 'TEACHER' });
    });

    it('does not hold a card to expectedParked, since a card is never set aside: the answer that sets nothing aside of it is the answer the write gives (g564 L-2)', async () => {
      const move = jest.fn(async () => { throw refused('TEACHER'); });
      const { service, masters } = cardWorld(move);

      // The question said both lessons of the card clash and that none is set aside; a write that finds the card refused again is no surprise, and is no ANSWER_CHANGED.
      const answered = await service.edit(dto([hour(L1), hour(L2)], { onClash: 'PARK', expectedClashing: [L1, L2], expectedParked: [] }), user);

      expect(answered).toMatchObject({ going: 0, clashing: 2, parked: 0 });
      expect(masters.updateIn).not.toHaveBeenCalled();
    });

    it('says a card that does not stand together any more as the refusal it is, and a card that is none (400) too, and neither ends the request', async () => {
      for (const failure of [
        new ConflictException({ message: 'Blockets lektioner står inte längre tillsammans i den tiden.', code: 'BLOCK_CARD_STALE' }),
        new BadRequestException({ message: 'lessonIds: lektionerna är inte ett parallellt blocks lektioner i samma tid.', code: 'NOT_A_BLOCK_CARD' }),
      ]) {
        const { service } = cardWorld(jest.fn(async () => { throw failure; }));
        const answered = await service.edit(dto([hour(L1), hour(L2)], { dryRun: true }), user);
        expect(answered.lessons.map((lesson) => [lesson.status, lesson.code])).toEqual([['REFUSED', (failure.getResponse() as { code: string }).code], ['REFUSED', (failure.getResponse() as { code: string }).code]]);
      }
    });

    it('holds a card to what the page saw of its lessons before it moves it: a lesson somebody has moved since is LESSON_CHANGED, and the card does not move', async () => {
      const move = jest.fn(async () => moved());
      const stored = [row(L1, 8), row(L2, 10)].map((entry) => ({ ...entry, extraGroups: [], participants: [] }));
      const { service } = cardWorld(move, { stored });
      const answered = await service.edit(dto([hour(L1, { expected: { startTime: '08:00' } }), hour(L2, { expected: { startTime: '08:00' } })], { dryRun: true }), user);
      expect(move).not.toHaveBeenCalled();
      expect(answered.lessons.map((lesson) => [lesson.status, lesson.code])).toEqual([['REFUSED', 'LESSON_CHANGED'], ['REFUSED', 'LESSON_CHANGED']]);
    });

    it('finds a card of one lesson when its post is alone in its block and the block is on another\'s times, and no card in a lesson of a block that is on nobody\'s times', async () => {
      const alone = [{ blockId: BLOCK, name: 'Hemkunskap', otherPostId: null, id: null }];
      const own = [{ studentGroupId: `group-${L1}`, subjectId: 'subject-1', blockId: BLOCK }];
      const linkedWorld = build([row(L1, 8)], writes({}), { posts: own, siblings: alone, move: jest.fn(async () => moved({ lessons: [moved().lessons[0]], lockedLessonIds: [L1] })), linked: { sameTimesAsBlockId: null, sameTimes: [{ id: 'spring' }] } });
      const found = await linkedWorld.service.edit(dto([hour(L1)]), user);
      expect(linkedWorld.masters.moveBlockCardIn.mock.calls[0]![1]).toMatchObject({ lessonIds: [L1] });
      expect(found.lessons[0]).toMatchObject({ card: true });
      // A lesson of a block that has other posts is no card of one, whoever's times the block is on (the card move says NOT_A_BLOCK_CARD for it).
      const withOthers = build([row(L1, 8)], writes({}), { posts: own, siblings: [sibling(L3, { dayOfWeek: 3 })], move: jest.fn(), linked: { sameTimesAsBlockId: null, sameTimes: [{ id: 'spring' }] } });
      await withOthers.service.edit(dto([hour(L1)]), user);
      expect(withOthers.masters.moveBlockCardIn).not.toHaveBeenCalled();
      expect(withOthers.masters.updateIn).toHaveBeenCalled();
      const nobodys = build([row(L1, 8)], writes({}), { posts: own, siblings: alone, move: jest.fn(), linked: { sameTimesAsBlockId: null, sameTimes: [] } });
      await nobodys.service.edit(dto([hour(L1)]), user);
      expect(nobodys.masters.moveBlockCardIn).not.toHaveBeenCalled();
      expect(nobodys.masters.updateIn).toHaveBeenCalled();
    });

    it('takes the block on its times along, and does not when the selection names that block\'s lessons too: each half is then moved as the selection says and the card takes nothing (g545)', async () => {
      const LINKED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      const OTHERS = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const withLinked = (blockId: string) => [...posts, { studentGroupId: `group-${L3}`, subjectId: 'subject-1', blockId }];
      const linked = { sameTimesAsBlockId: null, sameTimes: [{ id: LINKED }] };
      // The autumn's card to Tuesday 09:00 and the spring's lesson (standing at its times) to Friday: a card that took the spring along would put it at Tuesday, or be put back by it.
      const friday = { lessonId: L3, patch: { dayOfWeek: 5, startTime: '09:00', endTime: '10:00' } };
      const run = async (blockOfL3: string, over: Record<string, unknown> = {}, items = [hour(L1), hour(L2), friday]) => {
        const world = build([row(L1, 8), row(L2, 8), row(L3, 8, over)], writes({}), { posts: withLinked(blockOfL3), siblings: [sibling(L2)], move: jest.fn(async () => moved()), linked });
        await world.service.edit(dto(items), user);
        return world;
      };
      const named = await run(LINKED);
      expect(named.masters.moveBlockCardIn.mock.calls[0]![1]).toMatchObject({ lessonIds: [L1, L2], follow: [] });
      expect(named.masters.updateIn.mock.calls.map((call) => call[1])).toEqual([L3]);
      // Not the card's linked block (another block that stands at the same time), a lesson that does not stand at the card's day, or one that is on the tray: the card takes the block along as before.
      for (const [label, world] of [
        ['another block', await run(OTHERS)],
        ['another day', await run(LINKED, { dayOfWeek: 3 })],
        ['on the tray', await run(LINKED, { isParked: true })],
      ] as const) {
        expect([label, world.masters.moveBlockCardIn.mock.calls[0]![1]]).toEqual([label, expect.not.objectContaining({ follow: expect.anything() })]);
      }
      // Not named: the card takes it along as the card route does (no `follow` said at all), and the block is not looked up for nothing.
      const unnamed = build([row(L1, 8), row(L2, 8)], writes({}), { posts: withLinked(LINKED), siblings: [sibling(L2)], move: jest.fn(async () => moved()), linked });
      await unnamed.service.edit(dto([hour(L1), hour(L2)]), user);
      expect(unnamed.masters.moveBlockCardIn.mock.calls[0]![1]).not.toHaveProperty('follow');
      expect(unnamed.tx.teachingBlock.findUnique).not.toHaveBeenCalled();
      // An undo that says what the move took along is held to it, whoever else is named.
      const undoing = build([row(L1, 8), row(L2, 8), row(L3, 8)], writes({}), { posts: withLinked(LINKED), siblings: [sibling(L2)], move: jest.fn(async () => moved()), linked });
      await undoing.service.edit(dto([{ ...hour(L1), card: { follow: [FOLLOWED] } }, hour(L2), friday] as never), user);
      expect(undoing.masters.moveBlockCardIn.mock.calls[0]![1]).toMatchObject({ follow: [FOLLOWED] });
    });

    it('says a card whose lock cannot be taken off any more (a lesson of it has been set aside since) as a lesson changed by somebody else, and ends the request for any other failure of the lock', async () => {
      const undo = { ...hour(L1), card: { unlock: [L1, L2] } };
      const stored = pair().map((entry) => ({ ...entry, extraGroups: [], participants: [] }));
      const refusedLock = build(pair(), writes({}), { posts, siblings: [sibling(L2)], move: jest.fn(async () => moved()), lock: jest.fn(async () => { throw new BadRequestException('lessonIds: varje lektion måste höra till blockets poster.'); }), stored });
      const answered = await refusedLock.service.edit(dto([undo, hour(L2)] as never, { dryRun: true }), user);
      expect(answered.lessons.map((lesson) => [lesson.status, lesson.code])).toEqual([['REFUSED', 'LESSON_CHANGED'], ['REFUSED', 'LESSON_CHANGED']]);
      // A lesson that is not one of the block's at all (a forged id) is not "set aside": the same refusal, and no lesson is named.
      expect(answered.lessons[0]!.message).not.toContain('ställd undan');
      const broken = build(pair(), writes({}), { posts, siblings: [sibling(L2)], move: jest.fn(async () => moved()), lock: jest.fn(async () => { throw new Error('lock failed'); }), stored });
      await expect(broken.service.edit(dto([undo, hour(L2)] as never), user)).rejects.toThrow('lock failed');
    });

    it('says WHICH lesson is missing when a card\'s undo cannot take the lock off because a colleague has set a lesson of the block aside (g545 L-6), and that the lesson is to be put back from Parkering', async () => {
      const undo = { ...hour(L1), card: { unlock: [L1, L2, OTHER] } };
      const lock = jest.fn(async () => { throw new BadRequestException('lessonIds: varje lektion måste höra till blockets poster.'); });
      const away = [{ id: OTHER, subject: { name: 'Spanska' }, studentGroup: { name: '7C' } }];
      const { service } = build(pair(), writes({}), { posts, siblings: [sibling(L2)], move: jest.fn(async () => moved()), lock, away });
      const answered = await service.edit(dto([undo, hour(L2)] as never, { dryRun: true }), user);
      for (const lesson of answered.lessons) {
        expect([lesson.status, lesson.code]).toEqual(['REFUSED', 'BLOCK_CARD_STALE']);
        expect(lesson.message).toContain('Blockets kort är inte längre helt: Spanska 7C är ställd undan');
        expect(lesson.message).toContain('Lägg tillbaka lektionen från Parkering och ångra igen');
      }
      // Two missing lessons are said in the plural, and the 409 of a request told to cancel carries the sentence, with the lessons it is about in its params.
      const two = [...away, { id: JOINED, subject: { name: 'Franska' }, studentGroup: { name: '7D' } }];
      const cancelled = build(pair(), writes({}), { posts, siblings: [sibling(L2)], move: jest.fn(async () => moved()), lock, away: two });
      const error = (await cancelled.service.edit(dto([undo, hour(L2)] as never), user).catch((e: unknown) => e)) as ConflictException;
      const body = error.getResponse() as { code: string; message: string; params: { clashing: number; changed: number; missingLessonIds?: string } };
      expect(body.code).toBe('MASS_EDIT_HAS_CLASHES');
      // The lessons that are missing are in the params as ids, once each: the sentence names them and a client has them (g553: the refusal's own params were dropped on the way).
      expect(body.params.missingLessonIds).toBe(`${OTHER},${JOINED}`);
      expect(body.message).toContain('Spanska 7C, Franska 7D är ställda undan');
      expect(body.message).toContain('Lägg tillbaka lektionerna från Parkering');
      // It is not a change by somebody else, and a card is never set aside by PARK: nothing of it is counted as either.
      expect(body.params).toMatchObject({ clashing: 2, changed: 0, parkable: 0 });
    });

    it('tells nobody of a card that was refused after its move had told (an undo whose lock cannot be taken off): what the write put on the list is taken off it with the write (g545)', async () => {
      const undo = { ...hour(L1), card: { unlock: [L1, L2] } };
      const move = jest.fn(async (_tx: unknown, _dto: unknown, _user: unknown, told: Array<{ id: string }>) => {
        told.push({ id: L1 }, { id: L2 });
        return moved();
      });
      const lock = jest.fn(async () => { throw new BadRequestException('lessonIds: varje lektion måste höra till blockets poster.'); });
      const { service, masters } = build(pair(), writes({}), { posts, siblings: [sibling(L2)], move, lock });
      const answered = await service.edit(dto([undo, hour(L2)] as never, { onClash: 'PARK' }), user);
      expect(answered.lessons.map((lesson) => [lesson.status, lesson.code])).toEqual([['REFUSED', 'LESSON_CHANGED'], ['REFUSED', 'LESSON_CHANGED']]);
      expect(move).toHaveBeenCalledTimes(1);
      expect([...(masters.tellOnce.mock.calls[0]![2] as unknown[])]).toEqual([]);
    });

    it('refuses a card that two of its lessons say how to undo, before the year\'s lock and the safety version are taken (g545 L-7), for a question as for a write', async () => {
      const move = jest.fn(async () => moved());
      const request = [{ ...hour(L1), card: { unlock: [L1] } }, { ...hour(L2), card: { unlock: [L2] } }] as never;
      for (const dryRun of [false, true]) {
        const { service, tx, versions, masters } = cardWorld(move);
        await expect(service.edit(dto(request, { dryRun }), user)).rejects.toBeInstanceOf(BadRequestException);
        // The lock is two statements of `$executeRaw` (SET LOCAL lock_timeout, the advisory lock); the request reached neither them, nor the version, nor a write.
        expect(tx.$executeRaw).not.toHaveBeenCalled();
        expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
        expect(masters.updateIn).not.toHaveBeenCalled();
      }
      expect(move).not.toHaveBeenCalled();
    });

    it('does not offer to park a card the judge refused: PARK never sets a card aside (g544 L-5, g535 L-7), and the 409 says it counts none of its lessons as parkable', async () => {
      const move = jest.fn(async () => { throw refused('TEACHER'); });
      const { service } = cardWorld(move);
      const error = (await service.edit(dto([hour(L1), hour(L2)]), user).catch((e: unknown) => e)) as ConflictException;
      const body = error.getResponse() as { message: string; params: Record<string, unknown> };
      expect(body.params).toMatchObject({ going: 0, clashing: 2, ring: 0, parkable: 0 });
      expect(body.params['choices']).toContain('Parkera ställer inte undan någon av dem');
    });

    it('says that a lesson of a parallel block that is set aside leaves the block, before the write (a question says it) and after: as a block that is split is said, and once for the lesson (g553)', async () => {
      const parkedBy = (id: string) => ({ id, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: false, isParked: true });
      const park = [L1, L2].map((lessonId) => ({ lessonId, patch: { isParked: true } }));
      const { service } = build(pair(), writes({ [L1]: parkedBy(L1), [L2]: parkedBy(L2) }), { posts, siblings: [sibling(L2)] });
      for (const dryRun of [true, false]) {
        const result = await service.edit(dto(park, { dryRun }), user);
        expect(result.lessons.map((lesson) => lesson.warnings)).toEqual([[{ code: 'BLOCK_SPLIT', params: { block: 'Språkval' } }], [{ code: 'BLOCK_SPLIT', params: { block: 'Språkval' } }]]);
      }
      // A lesson that is no block's, a lesson that is a block's only one and a lesson that goes to another time have nothing to say of it.
      const alone = build([row(L1, 8)], writes({ [L1]: parkedBy(L1) }), { posts: [] });
      expect((await alone.service.edit(dto([park[0]!]), user)).lessons[0]).not.toHaveProperty('warnings');
      // A post that is alone in its block leaves nobody standing without it, and a lesson that is on the tray already leaves nothing.
      const sole = build([row(L1, 8)], writes({ [L1]: parkedBy(L1) }), { posts: [posts[0]!], siblings: [{ ...sibling(L1), otherPostId: null, id: null, studentGroupId: null, subjectId: null, dayOfWeek: null, startTime: null, endTime: null, recurrence: null, isGenerated: null, isLocked: null }] });
      expect((await sole.service.edit(dto([park[0]!]), user)).lessons[0]).not.toHaveProperty('warnings');
      const already = build([row(L1, 8, { isParked: true })], writes({ [L1]: parkedBy(L1) }), { posts, siblings: [sibling(L2)] });
      expect((await already.service.edit(dto([park[0]!]), user)).lessons[0]).not.toHaveProperty('warnings');
      const moving = build([row(L1, 8)], writes({}), { posts, siblings: [sibling(L2)] });
      expect((await moving.service.edit(dto([hour(L1)] as never), user)).lessons.every((lesson) => lesson.warnings === undefined)).toBe(true);
    });

    it('does not look for a card before the lock when no more than one lesson says how a card is undone (the look is a few reads, and only an undo of two cards needs it)', async () => {
      const { service, tx } = cardWorld(jest.fn(async () => moved()));
      await service.edit(dto([{ ...hour(L1), card: { unlock: [L1] } }, hour(L2)] as never, { dryRun: true }), user);
      // One look, after the lessons are read: the one the loop makes. A second look is made only for two sayers.
      expect(tx.teachingRequirement.findMany).toHaveBeenCalledTimes(1);
    });

    it('answers two cards\' undo, each saying how, as two cards (the two sayers are in two cards)', async () => {
      const third = '00000000-0000-4000-8000-000000000003';
      const fourth = '00000000-0000-4000-8000-000000000004';
      const other = [row(third, 8, { dayOfWeek: 3 }), row(fourth, 8, { dayOfWeek: 3 })];
      const otherPosts = [{ studentGroupId: `group-${third}`, subjectId: 'subject-1', blockId: BLOCK }, { studentGroupId: `group-${fourth}`, subjectId: 'subject-1', blockId: BLOCK }];
      const wednesday = (id: string) => ({ lessonId: id, patch: { startTime: '09:00', endTime: '10:00' } });
      const move = jest.fn(async () => moved());
      const { service } = build([...pair(), ...other], writes({}), { posts: [...posts, ...otherPosts], siblings: [sibling(L2), sibling(third, { dayOfWeek: 3 }), sibling(fourth, { dayOfWeek: 3 })], move });
      const result = await service.edit(dto([{ ...hour(L1), card: { unlock: [L1] } }, hour(L2), { ...wednesday(third), card: { unlock: [third] } }, wednesday(fourth)] as never, { dryRun: true }), user);
      expect(result.lessons.every((lesson) => lesson.card === true)).toBe(true);
    });
  });

  describe('a lesson that stands on the tray already is not set aside again (g563)', () => {
    const clash = () => { throw refused('TEACHER'); };
    const parkings = (masters: { updateIn: jest.Mock }) => masters.updateIn.mock.calls.filter((call) => (call[2] as Record<string, unknown>)['isParked'] === true);
    // The request puts L2 back where it stood and L1 on another teacher; L2 clashes where it is put (or a colleague has set it aside since the question and its move is refused).
    const items = [{ lessonId: L1, patch: { teacherId: 't2' } }, { lessonId: L2, patch: { isParked: false, dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } }];

    it('PARK leaves it as it is and says it is refused: nobody is set aside, and the undo has no step that would lift it off the tray', async () => {
      const { service, masters } = build([row(L1, 8), row(L2, 9, { isParked: true })], writes({ [L2]: clash }));
      const result = await service.edit(dto(items, { onClash: 'PARK' }), user);
      expect(parkings(masters)).toEqual([]);
      expect(result).toMatchObject({ going: 1, clashing: 1, parked: 0 });
      expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.status])).toEqual([[L1, 'APPLIED'], [L2, 'REFUSED']]);
      expect(result.undo.map((step) => step.lessonId)).toEqual([L1]);
    });

    it('does not count it as a lesson PARK would set aside in the 409 of a request told to cancel', async () => {
      const { service } = build([row(L1, 8), row(L2, 9, { isParked: true })], writes({ [L2]: clash }));
      const error = await service.edit(dto(items), user).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'MASS_EDIT_HAS_CLASHES', params: { going: 1, clashing: 1, parkable: 0 } });
    });

    it('still sets aside a lesson that stands on the timetable and clashes', async () => {
      const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: clash }));
      const result = await service.edit(dto([items[0]!, { lessonId: L2, patch: { startTime: '10:00', endTime: '11:00' } }], { onClash: 'PARK' }), user);
      expect(parkings(masters).map((call) => call[1])).toEqual([L2]);
      expect(result).toMatchObject({ going: 1, clashing: 1, parked: 1 });
    });
  });

  describe('a lock that is refused is no lesson to set aside (g563)', () => {
    // The judge asks the class's break of a lock on a lesson Generera laid (main since #557): the lock is refused for LUNCH, and parking the lesson for it is taking it off the timetable for a lock.
    const noBreak = () => { throw refused('LUNCH'); };
    const lock = (lessonId: string) => ({ lessonId, patch: { isLocked: true, propagate: false } });
    const parkings = (masters: { updateIn: jest.Mock }) => masters.updateIn.mock.calls.filter((call) => (call[2] as Record<string, unknown>)['isParked'] === true);

    it('PARK leaves the lesson that cannot be locked where it stands, unlocked, and says it is refused', async () => {
      const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: noBreak }));
      const result = await service.edit(dto([lock(L1), lock(L2)], { onClash: 'PARK' }), user);
      expect(parkings(masters)).toEqual([]);
      expect(result).toMatchObject({ going: 1, clashing: 1, parked: 0 });
      expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.status])).toEqual([[L1, 'APPLIED'], [L2, 'REFUSED']]);
      expect(result.undo.map((step) => step.lessonId)).toEqual([L1]);
    });

    it('does not offer to set it aside in the 409 of a request told to cancel: nothing is parkable, and the sentence says that Parkera sets none of them aside', async () => {
      const { service } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: noBreak }));
      const error = await service.edit(dto([lock(L1), lock(L2)]), user).catch((e: unknown) => e);
      const body = (error as ConflictException).getResponse() as { code: string; params: Record<string, unknown> };
      expect(body).toMatchObject({ code: 'MASS_EDIT_HAS_CLASHES', params: { going: 1, clashing: 1, parkable: 0 } });
      expect(String(body.params['choices'])).toContain('Parkera ställer inte undan någon av dem');
    });

    it('still sets a lesson aside that is moved and clashes', async () => {
      const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: noBreak }));
      const result = await service.edit(dto([lock(L1), { lessonId: L2, patch: { startTime: '10:00', endTime: '11:00' } }], { onClash: 'PARK' }), user);
      expect(parkings(masters).map((call) => call[1])).toEqual([L2]);
      expect(result).toMatchObject({ going: 1, clashing: 1, parked: 1 });
    });
  });

  describe('KEEP: what clashes stands where it stands (g553)', () => {
    const clash = () => { throw refused('TEACHER'); };
    const one = (lessonId: string) => ({ lessonId, patch: { teacherId: 't2' } });
    const parkings = (masters: { updateIn: jest.Mock }) => masters.updateIn.mock.calls.filter((call) => (call[2] as Record<string, unknown>)['isParked'] === true);

    it('writes the lessons that go and leaves the others as they are: nobody is set aside, no 409, the answer says which stayed, and the undo is the lessons that went', async () => {
      const { service, masters, versions } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: clash }));
      const result = await service.edit(dto([one(L1), one(L2)], { onClash: 'KEEP' }), user);
      expect(parkings(masters)).toEqual([]);
      expect(result).toMatchObject({ onClash: 'KEEP', going: 1, clashing: 1, parked: 0, versionId: 'v-1' });
      expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.status])).toEqual([[L1, 'APPLIED'], [L2, 'REFUSED']]);
      expect(result.undo.map((step) => step.lessonId)).toEqual([L1]);
      expect(versions.snapshotInTransaction).toHaveBeenCalledTimes(1);
    });

    it('leaves a lesson that is a card, a ring or changed by somebody else where it is as well, and says each, as PARK does not set them aside', async () => {
      const changed = () => { throw refused('', 'LESSON_CHANGED'); };
      const { service, masters } = build([row(L1, 8), row(L2, 9), row(L3, 10)], writes({ [L1]: clash, [L2]: changed }));
      const result = await service.edit(dto([one(L1), one(L2), one(L3)], { onClash: 'KEEP' }), user);
      expect(parkings(masters)).toEqual([]);
      expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.code])).toEqual([[L1, 'REFUSED', 'MASTER_LESSON_REFUSED'], [L2, 'REFUSED', 'LESSON_CHANGED'], [L3, 'APPLIED', undefined]]);
    });

    it('keeps no version and answers without a 409 when nothing goes: a request that changed no lesson is nothing', async () => {
      const { service } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: clash, [L2]: clash }));
      const result = await service.edit(dto([one(L1), one(L2)], { onClash: 'KEEP' }), user);
      expect(result).toMatchObject({ going: 0, clashing: 2, parked: 0, versionId: null, onClash: 'KEEP' });
    });

    it('is a question like the others: a dry run says what KEEP would do, and writes nothing that stays', async () => {
      const { service, versions } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: clash }));
      const result = await service.edit(dto([one(L1), one(L2)], { onClash: 'KEEP', dryRun: true }), user);
      expect(result).toMatchObject({ dryRun: true, going: 1, clashing: 1, parked: 0, versionId: null, undo: [] });
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    });
  });

  describe('the write is held to the answer it was sent for (g553)', () => {
    const clash = () => { throw refused('TEACHER'); };
    const one = (lessonId: string) => ({ lessonId, patch: { teacherId: 't2' } });
    const names = [{ id: L2, dayOfWeek: 2, startTime: clock(9), subject: { name: 'Svenska' }, studentGroup: { name: '7B' } }, { id: L3, dayOfWeek: 2, startTime: clock(10), subject: { name: 'Bild' }, studentGroup: { name: '8A' } }];
    const body = (error: unknown) => (error as ConflictException).getResponse() as { code: string; message: string; params: Record<string, unknown> };
    const parkings = (masters: { updateIn: jest.Mock }) => masters.updateIn.mock.calls.filter((call) => (call[2] as Record<string, unknown>)['isParked'] === true);

    it.each(['PARK', 'KEEP'] as const)('%s: writes nothing when a lesson the question said goes clashes now, and says the new numbers and the lesson by name (MASS_EDIT_ANSWER_CHANGED)', async (onClash) => {
      const { service, masters } = build([row(L1, 8), row(L2, 9), row(L3, 10)], writes({ [L1]: clash, [L2]: clash }), { names });
      const error = await service.edit(dto([one(L1), one(L2), one(L3)], { onClash, expectedClashing: [L1] }), user).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(body(error)).toMatchObject({ code: 'MASS_EDIT_ANSWER_CHANGED', params: { going: 1, clashing: 2, newClashing: 1, lessonIds: L2, names: 'Svenska 7B tisdag 09:00' } });
      expect(body(error).message).toContain('1 av 3 lektioner går nu och 2 krockar');
      expect(body(error).message).toContain('Svenska 7B');
      expect(body(error).message).toContain('Ingenting ändrades. Pröva igen.');
      // Nobody was set aside for it: the check is before the setting aside.
      expect(parkings(masters)).toEqual([]);
    });

    it('names the new lessons in the order of the request, five at most, and keeps the param under 200 characters', async () => {
      const ids = Array.from({ length: 7 }, (_, index) => `00000000-0000-4000-8000-0000000000${String(10 + index)}`);
      const many = ids.map((id) => ({ id, dayOfWeek: 2, startTime: clock(8 + ids.indexOf(id)), subject: { name: 'Matematik' }, studentGroup: { name: `9${String.fromCharCode(65 + ids.indexOf(id))}` } }));
      const { service } = build(ids.map((id, index) => row(id, 8 + index)), writes(Object.fromEntries(ids.map((id) => [id, clash]))), { names: many });
      const error = await service.edit(dto(ids.map(one), { onClash: 'KEEP', expectedClashing: [] }), user).catch((e: unknown) => e);
      expect(body(error).params).toMatchObject({ going: 0, clashing: 7, newClashing: 7, lessonIds: ids.slice(0, 5).join(',') });
      expect(body(error).params['names']).toBe('Matematik 9A tisdag 08:00, Matematik 9B tisdag 09:00, Matematik 9C tisdag 10:00, Matematik 9D tisdag 11:00, Matematik 9E tisdag 12:00');
      expect(String(body(error).params['lessonIds']).length).toBeLessThanOrEqual(200);
    });

    it('goes through when the lessons that clash now are the lessons the question said clash, and sets those aside as before', async () => {
      const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: clash }));
      const result = await service.edit(dto([one(L1), one(L2)], { onClash: 'PARK', expectedClashing: [L2] }), user);
      expect(parkings(masters).map((call) => call[1])).toEqual([L2]);
      expect(result).toMatchObject({ going: 1, clashing: 1, parked: 1, noLongerClashing: [] });
    });

    it('goes through when fewer clash than the question said, writes the lesson that goes now, and says which of them it was', async () => {
      const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: clash }));
      const result = await service.edit(dto([one(L1), one(L2)], { onClash: 'PARK', expectedClashing: [L1, L2] }), user);
      expect(result).toMatchObject({ going: 1, clashing: 1, parked: 1, noLongerClashing: [L1] });
      expect(parkings(masters).map((call) => call[1])).toEqual([L2]);
    });

    it('ignores ids that are not among the lessons of the request, and says nothing of them', async () => {
      const { service } = build([row(L1, 8)], writes({}));
      const result = await service.edit(dto([one(L1)], { onClash: 'KEEP', expectedClashing: [L3] }), user);
      expect(result.noLongerClashing).toEqual([]);
    });

    it('is only for what the caller says: without expectedClashing the answer says nothing of it and the rule is as it was (a lesson that clashes now is set aside)', async () => {
      const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: clash, [L2]: clash }));
      const result = await service.edit(dto([one(L1), one(L2)], { onClash: 'PARK' }), user);
      expect(result).not.toHaveProperty('noLongerClashing');
      expect(parkings(masters)).toHaveLength(2);
    });

    it('is not asked of CANCEL, whose own 409 says how many clash, and not of a question, which is the answer', async () => {
      const cancelled = build([row(L1, 8), row(L2, 9)], writes({ [L2]: clash }));
      const error = await cancelled.service.edit(dto([one(L1), one(L2)], { expectedClashing: [L1] }), user).catch((e: unknown) => e);
      expect(body(error).code).toBe('MASS_EDIT_HAS_CLASHES');
      const asking = build([row(L1, 8), row(L2, 9)], writes({ [L2]: clash }));
      const result = await asking.service.edit(dto([one(L1), one(L2)], { dryRun: true, onClash: 'PARK', expectedClashing: [L1] }), user);
      expect(result).toMatchObject({ dryRun: true, going: 1, clashing: 1 });
    });

    it('holds a lesson somebody changed since to the answer too: a lesson the question said goes and is refused as changed now is no lesson the answer was for', async () => {
      const changed = () => { throw refused('', 'LESSON_CHANGED'); };
      const { service } = build([row(L1, 8), row(L2, 9)], writes({ [L2]: changed }), { names });
      const error = await service.edit(dto([one(L1), one(L2)], { onClash: 'KEEP', expectedClashing: [] }), user).catch((e: unknown) => e);
      expect(body(error)).toMatchObject({ code: 'MASS_EDIT_ANSWER_CHANGED', params: { going: 1, clashing: 1, newClashing: 1, lessonIds: L2 } });
    });

    describe('PARK is held to the lessons the question said it sets aside (expectedParked, g563)', () => {
      it('writes nothing when a lesson would be set aside now that the question said stays: it was in the list of the lessons that clash, and not in the list of those set aside', async () => {
        const { service, masters } = build([row(L1, 8), row(L2, 9), row(L3, 10)], writes({ [L1]: clash, [L2]: clash }), { names });
        const error = await service.edit(dto([one(L1), one(L2), one(L3)], { onClash: 'PARK', expectedClashing: [L1, L2], expectedParked: [L1] }), user).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ConflictException);
        expect(body(error)).toMatchObject({ code: 'MASS_EDIT_ANSWER_CHANGED', params: { going: 1, clashing: 2, newClashing: 1, lessonIds: L2, names: 'Svenska 7B tisdag 09:00' } });
        expect(body(error).message).toContain('En lektion som skulle stå kvar skulle nu ställas undan: Svenska 7B');
        expect(body(error).message).toContain('Ingenting ändrades. Pröva igen.');
        expect(parkings(masters)).toEqual([]);
      });

      it('sets aside what the question said it sets aside, and no other lesson', async () => {
        const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: clash, [L2]: clash }));
        const result = await service.edit(dto([one(L1), one(L2)], { onClash: 'PARK', expectedClashing: [L1, L2], expectedParked: [L1, L2] }), user);
        expect(parkings(masters).map((call) => call[1])).toEqual([L1, L2]);
        expect(result).toMatchObject({ going: 0, clashing: 2, parked: 2 });
      });

      it('lets a lesson that the question said stays stay: a lesson somebody changed is refused as before and is no lesson to set aside', async () => {
        const changed = () => { throw refused('', 'LESSON_CHANGED'); };
        const { service, masters } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: clash, [L2]: changed }));
        const result = await service.edit(dto([one(L1), one(L2)], { onClash: 'PARK', expectedClashing: [L1, L2], expectedParked: [L1] }), user);
        expect(parkings(masters).map((call) => call[1])).toEqual([L1]);
        expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.status])).toEqual([[L1, 'PARKED'], [L2, 'REFUSED']]);
      });

      it('says nothing of it when the field is left out (the rule is as it was), and is not asked of KEEP, which sets nobody aside, nor of a question', async () => {
        const left = build([row(L1, 8), row(L2, 9)], writes({ [L1]: clash, [L2]: clash }));
        expect((await left.service.edit(dto([one(L1), one(L2)], { onClash: 'PARK', expectedClashing: [L1, L2] }), user)).parked).toBe(2);
        const keeping = build([row(L1, 8), row(L2, 9)], writes({ [L1]: clash, [L2]: clash }));
        expect((await keeping.service.edit(dto([one(L1), one(L2)], { onClash: 'KEEP', expectedClashing: [L1, L2], expectedParked: [] }), user)).parked).toBe(0);
        const question = build([row(L1, 8), row(L2, 9)], writes({ [L1]: clash, [L2]: clash }));
        expect(await question.service.edit(dto([one(L1), one(L2)], { onClash: 'PARK', dryRun: true, expectedParked: [] }), user)).toMatchObject({ dryRun: true, clashing: 2, parked: 0 });
      });
    });
  });

  describe('a request that changes the lock alone may hold more than one that is judged (g553)', () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `00000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`);
    const locks = (list: string[], isLocked = true) => list.map((lessonId) => ({ lessonId, patch: { isLocked, propagate: false } }));

    it('takes 22 lessons in one transaction, never divided', async () => {
      const list = ids(22);
      const { service, versions, prisma } = build(list.map((id) => row(id, 8)), writes({}));
      const result = await service.edit(dto(locks(list)), user);
      expect(result).toMatchObject({ going: 22, clashing: 0 });
      expect(versions.snapshotInTransaction).toHaveBeenCalledTimes(1);
      expect(prisma.withRls).toHaveBeenCalledTimes(1);
    });

    // What a lesson costs by what it changes (33 to 156 statements, with 43 published lessons: mass-edit.dto.ts), and so how many a request of its kind takes, in Swedish with the numbers.
    it.each([
      ['a flytt', { startTime: '09:00', endTime: '10:00' }, 12, 'en flytt'],
      ['a change of room', { roomId: 'r9' }, 15, 'ett byte av sal'],
      ['a change of teacher', { teacherId: 't9' }, 14, 'ett byte av lärare'],
      ['a parking', { isParked: true }, 14, 'en parkering'],
      ['a teacher and a room in one patch (g771b F6)', { teacherId: 't9', roomId: 'r9' }, 11, 'flera ändringar av samma lektion (lärare, tid, sal eller parkering tillsammans)'],
    ])('takes as many lessons of %s as its cap says and not one more, and says the cap and the kind in a 400', async (_name, patch, cap, words) => {
      const rowsOf = (count: number) => ids(count).map((id) => row(id, 8));
      const itemsOf = (count: number) => ids(count).map((lessonId) => ({ lessonId, patch }));
      await expect(build(rowsOf(cap), writes({})).service.edit(dto(itemsOf(cap)), user)).resolves.toMatchObject({ going: cap });
      const error = await build(rowsOf(cap + 1), writes({})).service.edit(dto(itemsOf(cap + 1)), user).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).message).toBe(`items: högst ${cap} lektioner åt gången för ${words} (${cap + 1} är för många). En ändring som bara gäller låset får vara fler, högst 22.`);
    });

    it('holds a request of two kinds to the cap of the dearer one: fifteen lessons of which one changes teacher is a 400 for a change of teacher, and fourteen is not', async () => {
      const mixed = (count: number) => ids(count).map((lessonId, index) => ({ lessonId, patch: index === 0 ? { teacherId: 't9' } : { roomId: 'r9' } }));
      await expect(build(ids(14).map((id) => row(id, 8)), writes({})).service.edit(dto(mixed(14)), user)).resolves.toMatchObject({ going: 14 });
      const error = await build(ids(15).map((id) => row(id, 8)), writes({})).service.edit(dto(mixed(15)), user).catch((e: unknown) => e);
      expect((error as BadRequestException).message).toContain('högst 14 lektioner åt gången för ett byte av lärare (15 är för många)');
    });

    it('takes the undo of fourteen parked lessons: it says where each stood, which is no shift, and costs as the putting back it is (14, the cap of a parking)', async () => {
      const undo = ids(14).map((lessonId) => ({ lessonId, patch: { isParked: false, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: 'r1', isLocked: false, expected: { isParked: true, isLocked: false } } }));
      await expect(build(ids(14).map((id) => row(id, 8, { isParked: true })), writes({})).service.edit(dto(undo as never), user)).resolves.toMatchObject({ going: 14 });
    });

    it('holds a lock that is said together with a room to the cap of a room: it is judged as one', async () => {
      const mixed = ids(20).map((lessonId) => ({ lessonId, patch: { isLocked: true, roomId: null } }));
      const error = await build(ids(20).map((id) => row(id, 8)), writes({})).service.edit(dto(mixed as never), user).catch((e: unknown) => e);
      expect((error as BadRequestException).message).toContain('högst 15 lektioner åt gången för ett byte av sal');
    });

    it('counts a lesson with an exemption as two, which an unlock ends and its undo says again (a judged write, 28 statements against 13): 11 of them fill the 22 units, and 12 are a 400 before the lock of the year', async () => {
      const list = ids(12);
      const exempt = (id: string) => row(id, 8, { exemptFrom: ['FRAME'] });
      const fits = build(list.slice(0, 11).map(exempt), writes({}));
      await expect(fits.service.edit(dto(locks(list.slice(0, 11), false)), user)).resolves.toMatchObject({ going: 11 });
      const tooMany = build(list.map(exempt), writes({}));
      const error = await tooMany.service.edit(dto(locks(list, false)), user).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).message).toContain('12 lektioner räknas som 24');
      expect((error as BadRequestException).message).toContain('högst 22');
      // Before the lock of the year and the version: nothing was held for a request that was wrong.
      expect(tooMany.versions.snapshotInTransaction).not.toHaveBeenCalled();
      // Locking the same lessons takes no exemption away, and counts one each.
      await expect(build(list.map(exempt), writes({})).service.edit(dto(locks(list, true)), user)).resolves.toMatchObject({ going: 12 });
    });

    it('counts the exemption an undo says again: a lock that restates an exemption is two, as the unlock it undoes was', async () => {
      const list = ids(12);
      const restating = list.map((lessonId) => ({ lessonId, patch: { isLocked: true, propagate: false, exempt: ['FRAME'] } }));
      const error = await build(list.map((id) => row(id, 8)), writes({})).service.edit(dto(restating as never), user).catch((e: unknown) => e);
      expect((error as BadRequestException).message).toContain('12 lektioner räknas som 24');
    });
  });

  // What the first review of the write held to the answer left to hand mutants (g563): a card is the lessons it has, the names are in the order of the request and under 200 characters.
  describe('the answer is held to every lesson of a card, and its 409 names the lessons as the request gave them (g563)', () => {
    const BLOCK = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const refusedAt = () => { throw refused('TEACHER'); };
    const body = (error: unknown) => (error as ConflictException).getResponse() as { code: string; message: string; params: Record<string, unknown> };

    it('counts both lessons of a card that is refused now and was not in the list: two lessons the question said go', async () => {
      const posts = [{ studentGroupId: `group-${L1}`, subjectId: 'subject-1', blockId: BLOCK }, { studentGroupId: `group-${L2}`, subjectId: 'subject-1', blockId: BLOCK }];
      const sibling = { blockId: BLOCK, name: 'Språkval', otherPostId: `post-${L2}`, id: L2, studentGroupId: `group-${L2}`, subjectId: 'subject-1', dayOfWeek: 2, startTime: '08:00', endTime: '09:00', recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isGenerated: true, isLocked: false };
      const names = [{ id: L1, dayOfWeek: 2, startTime: clock(8), subject: { name: 'Språk' }, studentGroup: { name: '7A' } }, { id: L2, dayOfWeek: 2, startTime: clock(8), subject: { name: 'Språk' }, studentGroup: { name: '8B' } }];
      const hour = (lessonId: string) => ({ lessonId, patch: { startTime: '09:00', endTime: '10:00' } });
      const { service } = build([row(L1, 8), row(L2, 8)], writes({}), { posts, siblings: [sibling], move: jest.fn(async () => refusedAt()), names });
      const error = await service.edit(dto([hour(L1), hour(L2)], { onClash: 'KEEP', expectedClashing: [L1] }), user).catch((e: unknown) => e);
      expect(body(error)).toMatchObject({ code: 'MASS_EDIT_ANSWER_CHANGED', params: { going: 0, clashing: 2, newClashing: 1, lessonIds: L2 } });
      const none = await service.edit(dto([hour(L1), hour(L2)], { onClash: 'KEEP', expectedClashing: [] }), user).catch((e: unknown) => e);
      expect(body(none).params).toMatchObject({ newClashing: 2, lessonIds: `${L1},${L2}` });
    });

    it('names the lessons in the order of the request when the order they are written in is another (L1 moves into the place L2 leaves, so L2 is tried first)', async () => {
      const names = [{ id: L1, dayOfWeek: 2, startTime: clock(8), subject: { name: 'Matematik' }, studentGroup: { name: '7A' } }, { id: L2, dayOfWeek: 3, startTime: clock(9), subject: { name: 'Svenska' }, studentGroup: { name: '7B' } }];
      const { service } = build([row(L1, 8), row(L2, 9)], writes({ [L1]: refusedAt, [L2]: refusedAt }), { names });
      const error = await service
        .edit(dto([{ lessonId: L1, patch: { startTime: '09:00', endTime: '10:00' } }, { lessonId: L2, patch: { startTime: '10:00', endTime: '11:00' } }], { onClash: 'KEEP', expectedClashing: [] }), user)
        .catch((e: unknown) => e);
      expect(body(error).params).toMatchObject({ newClashing: 2, lessonIds: `${L1},${L2}`, names: 'Matematik 7A tisdag 08:00, Svenska 7B onsdag 09:00' });
    });

    it('keeps the names under 200 characters whatever the lessons are called, cutting the list before the lesson that would not fit (the problem drops every param over 200)', async () => {
      const ids = Array.from({ length: 6 }, (_, index) => `00000000-0000-4000-8000-0000000000${String(20 + index)}`);
      const long = ids.map((id, index) => ({ id, dayOfWeek: 2, startTime: clock(8), subject: { name: 'Matematik och naturvetenskap' }, studentGroup: { name: `Årskurs 9 klass ${String.fromCharCode(65 + index)}` } }));
      const { service } = build(ids.map((id, index) => row(id, 8 + index)), writes(Object.fromEntries(ids.map((id) => [id, refusedAt]))), { names: long });
      const error = await service.edit(dto(ids.map((lessonId) => ({ lessonId, patch: { teacherId: 't2' } })), { onClash: 'KEEP', expectedClashing: [] }), user).catch((e: unknown) => e);
      const names = String(body(error).params['names']);
      expect(names.length).toBeLessThanOrEqual(190);
      expect(names.split(', ').length).toBeLessThan(5);
      expect(Object.values(body(error).params).every((value) => typeof value === 'number' || String(value).length <= 200)).toBe(true);
    });
  });
});

describe('MassEditService: what the other tests leave open (g564, mutants that survived)', () => {
  const lone = (patch: Record<string, unknown>) => ({ lessonId: L1, patch });

  it('writes a request whose lesson stands as asked in no field the request names but one: the day, a cleared room, an exemption of the same size and another rule', async () => {
    // A day that is another day (nothing else is said, so a stands-as-asked that ignored the day would drop the version).
    const day = await build([row(L1, 8)], writes({})).service.edit(dto([lone({ dayOfWeek: 3 })]), user);
    expect(day.versionId).toBe('v-1');
    // `null` on a room clears it, and a lesson with a room is not as asked.
    const room = await build([row(L1, 8)], writes({})).service.edit(dto([lone({ roomId: null })]), user);
    expect(room.versionId).toBe('v-1');
    // An exemption of the same size that says another rule is not the one the lesson holds (the undo of an unlock says it again).
    const rule = await build([row(L1, 8, { exemptFrom: ['FRAME'] })], writes({})).service.edit(dto([lone({ exempt: ['LUNCH'] })]), user);
    expect(rule.versionId).toBe('v-1');
  });

  it('says every lesson a colleague has taken away in the count, and the first five by id: seven gone are 7 and five ids', async () => {
    const ids = Array.from({ length: 8 }, (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
    const { service } = build([row(ids[0]!, 8)], writes({}));
    const error = await service.edit(dto(ids.map((lessonId) => ({ lessonId, patch: { isLocked: true } }))), user).catch((e: unknown) => e);
    const response = (error as NotFoundException).getResponse() as { message: string; params: { count: number; lessonIds: string } };
    expect(response.message).toBe('7 av lektionerna finns inte längre: de har tagits bort, eller så är en ändring från en vecka redan ångrad. Ingenting ändrades. Markera lektionerna igen.');
    expect(response.params.count).toBe(7);
    expect(response.params.lessonIds).toBe(ids.slice(1, 6).join(','));
  });

  it('takes a list of the most a request holds (MASS_EDIT_MAX_LOCK_ITEMS) for what the question said, and one more is a 400', async () => {
    const list = Array.from({ length: MASS_EDIT_MAX_LOCK_ITEMS + 1 }, (_, index) => `00000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`);
    for (const field of ['expectedClashing', 'expectedParked'] as const) {
      const fits = await build([row(L1, 8)], writes({})).service.edit(dto([lone({ isLocked: true })], { onClash: 'PARK', [field]: list.slice(0, MASS_EDIT_MAX_LOCK_ITEMS) }), user);
      expect(fits.going).toBe(1);
      const over = await build([row(L1, 8)], writes({})).service.edit(dto([lone({ isLocked: true })], { onClash: 'PARK', [field]: list }), user).catch((e: unknown) => e);
      expect(over).toBeInstanceOf(BadRequestException);
    }
  });

  it('does not take a lesson that stands on the tray for one the question said stays when PARK is held to expectedParked: it was refused and is not set aside, and the question never listed it as set aside', async () => {
    const clash = () => { throw refused('TEACHER'); };
    // L1 stands on the tray and is put back where it clashes; L2 is a plain clash. The question said both clash and only L2 is set aside.
    const { service, masters } = build([row(L1, 8, { isParked: true }), row(L2, 9)], writes({ [L1]: clash, [L2]: clash }));
    const result = await service.edit(dto([lone({ isParked: false, dayOfWeek: 2, startTime: '08:00', endTime: '09:00' }), { lessonId: L2, patch: { teacherId: 't2' } }], { onClash: 'PARK', expectedClashing: [L1, L2], expectedParked: [L2] }), user);
    expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.status])).toEqual([[L1, 'REFUSED'], [L2, 'PARKED']]);
    expect(masters.updateIn.mock.calls.filter((call) => (call[2] as Record<string, unknown>)['isParked'] === true).map((call) => call[1])).toEqual([L2]);
  });
});

describe('MassEditService: Ta bort i mängd and its Ångra (g683 F2)', () => {
  const doomed = (ids: string[], remove: jest.Mock) => {
    const built = build(ids.map((id, index) => row(id, 8 + index)), writes({}));
    const masters = built.masters as unknown as { remove: jest.Mock };
    masters.remove = remove;
    return { ...built, masters };
  };
  const removal = (calls: string[]) =>
    jest.fn(async (id: string) => {
      calls.push(`remove ${id.slice(-1)}`);
      return { id, removedCalendarLessons: 3 };
    });

  it('saves one version, then removes each lesson as its own removal does, all in the one transaction it was given', async () => {
    const calls: string[] = [];
    const built = doomed([L1, L2], removal(calls));
    built.versions.snapshotInTransaction.mockImplementation(async () => {
      calls.push('version');
      return { id: 'v-9' };
    });
    await expect(built.service.removeMany({ lessonIds: [L1, L2] }, user)).resolves.toEqual({ deleted: 2, removedCalendarLessons: 6, versionId: 'v-9' });
    expect(calls).toEqual(['version', 'remove 1', 'remove 2']);
    expect(built.prisma.withRls).toHaveBeenCalledTimes(1);
    expect(built.masters.remove).toHaveBeenCalledWith(L1, user, built.tx);
    expect((built.versions.snapshotInTransaction.mock.calls[0] as unknown[])[2]).toBe('Före borttagning');
  });

  it('marks in the version each lesson it removes with the calendar rows it had, read before the first removal (g683c F1, F4)', async () => {
    const calls: string[] = [];
    const built = doomed([L1, L2], removal(calls));
    (built.tx as unknown as { calendarLesson: { findMany: jest.Mock } }).calendarLesson.findMany.mockImplementation(async () => {
      calls.push('rows');
      return [{ id: 'c1', masterLessonId: L2 }, { id: 'c2', masterLessonId: L2 }];
    });
    await built.service.removeMany({ lessonIds: [L1, L2] }, user);
    expect(calls).toEqual(['rows', 'remove 1', 'remove 2']);
    expect([...((built.versions.snapshotInTransaction.mock.calls[0] as unknown[])[4] as Map<string, string[]>)]).toEqual([
      [L1, []],
      [L2, ['c1', 'c2']],
    ]);
  });

  it('ends the whole request when one removal throws (the question in Direkt among them)', async () => {
    const built = doomed([L1, L2], jest.fn(async () => {
      throw asked();
    }));
    await expect(built.service.removeMany({ lessonIds: [L1, L2] }, user)).rejects.toMatchObject({ response: { code: 'DIRECT_REACH_UNANSWERED' } });
    expect(built.masters.remove).toHaveBeenCalledTimes(1);
  });

  it('takes as many as Parkera and no more, before it opens a transaction', async () => {
    const ids = Array.from({ length: 15 }, (_, index) => `00000000-0000-4000-8000-0000000002${String(index).padStart(2, '0')}`);
    const built = doomed([], jest.fn());
    await expect(built.service.removeMany({ lessonIds: ids }, user)).rejects.toThrow('Högst 14 lektioner åt gången tas bort (15 är för många).');
    await expect(built.service.createMany({ versionId: VERSION, lessonIds: ids }, user)).rejects.toThrow('Högst 14 lektioner åt gången läggs tillbaka (15 är för många).');
    expect(built.prisma.withRls).not.toHaveBeenCalled();
  });

  it('takes the year exclusively, before the version and the first removal (g683b)', async () => {
    const calls: string[] = [];
    const built = doomed([L1, L2], removal(calls));
    built.versions.snapshotInTransaction.mockImplementation(async () => {
      calls.push(holdsTheYearExclusively(built.tx) ? 'version under the lock' : 'version WITHOUT the lock');
      return { id: 'v-9' };
    });
    await built.service.removeMany({ lessonIds: [L1, L2] }, user);
    expect(calls).toEqual(['version under the lock', 'remove 1', 'remove 2']);
  });

  it('refuses lessons of two läsår before it takes the lock, and writes nothing (g683b)', async () => {
    const built = doomed([L1], jest.fn());
    built.tx.masterLesson.findMany.mockResolvedValueOnce([row(L1, 8), row(L2, 9, { academicYearId: '22222222-2222-4222-8222-222222222222' })]);
    await expect(built.service.removeMany({ lessonIds: [L1, L2] }, user)).rejects.toThrow('lessons of one läsår');
    expect(holdsTheYearExclusively(built.tx)).toBe(false);
    expect(built.versions.snapshotInTransaction).not.toHaveBeenCalled();
    expect(built.masters.remove).not.toHaveBeenCalled();
  });

  it('reads the lessons again after the lock: a lesson a colleague took away while it waited is MASS_EDIT_LESSON_GONE, and nothing is written (g683b)', async () => {
    const built = doomed([L1, L2], jest.fn());
    built.tx.masterLesson.findMany.mockResolvedValueOnce([row(L1, 8), row(L2, 9)]).mockResolvedValueOnce([{ id: L1 }]);
    await expect(built.service.removeMany({ lessonIds: [L1, L2] }, user)).rejects.toMatchObject({ response: { code: 'MASS_EDIT_LESSON_GONE', params: { count: 1, lessonIds: L2 } } });
    expect(built.versions.snapshotInTransaction).not.toHaveBeenCalled();
    expect(built.masters.remove).not.toHaveBeenCalled();
  });

  it('takes one lesson in two spellings for a lesson named twice (g683b)', async () => {
    const id = '0000000a-0000-4000-8000-00000000000a';
    const built = doomed([], jest.fn());
    await expect(built.service.removeMany({ lessonIds: [id, id.toUpperCase()] }, user)).rejects.toThrow(BadRequestException);
    expect(built.prisma.withRls).not.toHaveBeenCalled();
  });

  it('refuses a lesson named twice', async () => {
    const built = doomed([L1], jest.fn());
    await expect(built.service.removeMany({ lessonIds: [L1, L1] }, user)).rejects.toThrow(BadRequestException);
    expect(built.prisma.withRls).not.toHaveBeenCalled();
  });

  it('says which are gone and writes nothing when a colleague has removed one', async () => {
    const built = doomed([L1], jest.fn());
    await expect(built.service.removeMany({ lessonIds: [L1, L2] }, user)).rejects.toMatchObject({ response: { code: 'MASS_EDIT_LESSON_GONE', params: { count: 1, lessonIds: L2 } } });
    expect(built.versions.snapshotInTransaction).not.toHaveBeenCalled();
    expect(built.masters.remove).not.toHaveBeenCalled();
  });
});

describe('MassEditService: the Ångra of Ta bort i mängd, from the version saved before it (g683b F1)', () => {
  const savedAt = new Date('2026-12-10T09:00:00.000Z');
  const world = (over: { standing?: string[]; log?: Array<{ masterLessonId: string; action: string }>; version?: object | null; held?: boolean } = {}) => {
    const built = build([], writes({}));
    const version = over.version === undefined ? { schoolId: 's1', academicYearId: YEAR, createdAt: savedAt, lessons: [] } : over.version;
    const tx = built.tx as unknown as Record<string, Record<string, jest.Mock>>;
    tx['masterLesson']!['findMany'] = jest.fn(async () => (over.standing ?? []).map((id) => ({ id })));
    tx['scheduleVersion'] = { findUnique: jest.fn(async () => version) };
    tx['scheduleChangeLog'] = { findMany: jest.fn(async () => over.log ?? [{ masterLessonId: L1, action: 'DELETE' }, { masterLessonId: L2, action: 'DELETE' }]) };
    const versions = built.versions as unknown as { putBackInTransaction: jest.Mock };
    versions.putBackInTransaction = jest.fn(async () => over.held ?? true);
    const masters = built.masters as unknown as { recreatedIn: jest.Mock };
    masters.recreatedIn = jest.fn(async () => undefined);
    return { ...built, versions, masters };
  };
  type Built = ReturnType<typeof world>;
  const ask = (built: Built, ids = [L1, L2]) => built.service.createMany({ versionId: VERSION, lessonIds: ids }, user);
  const nothingPutBack = (built: Built) => expect(built.masters.recreatedIn).not.toHaveBeenCalled();
  const mocksOf = (built: Built, model: string) => (built.tx as unknown as Record<string, Record<string, jest.Mock>>)[model]!;

  it('puts the lessons back from the version, in one transaction, under the year it holds, and logs them', async () => {
    const built = world();
    await expect(ask(built)).resolves.toEqual({ lessonIds: [L1, L2] });
    expect(built.prisma.withRls).toHaveBeenCalledTimes(1);
    expect(holdsTheYearExclusively(built.tx)).toBe(true);
    // The year that is locked is the version's, the one the lessons are written into, and not any year.
    expect((built.tx.$executeRaw.mock.calls as unknown[][]).some(([strings, year]) => Array.isArray(strings) && (strings as string[]).join('?').includes('pg_advisory_xact_lock') && year === YEAR)).toBe(true);
    expect(built.versions.putBackInTransaction).toHaveBeenCalledWith(built.tx, expect.objectContaining({ academicYearId: YEAR }), [L1, L2]);
    expect(built.masters.recreatedIn).toHaveBeenCalledWith(built.tx, 's1', [L1, L2], user, 'DIRECT');
    expect(mocksOf(built, 'scheduleChangeLog')['findMany']).toHaveBeenCalledWith(expect.objectContaining({ where: { masterLessonId: { in: [L1, L2] }, createdAt: { gte: savedAt } } }));
  });

  it('says which class-days the put-back took the break of, by the week after against the week before, and none that lacked it already (L1b)', async () => {
    const lessons = [{ id: L1, dayOfWeek: 2 }, { id: L2, dayOfWeek: 4 }, { id: 'another', dayOfWeek: 5 }];
    const built = world({ version: { schoolId: 's1', academicYearId: YEAR, createdAt: savedAt, lessons } });
    mocksOf(built, 'lunchSetting')['findUnique']!.mockResolvedValue({ lunchEnabled: true, lunchStartTime: clock(11), lunchEndTime: clock(13), lunchMinutes: 30 });
    (built.tx as unknown as Record<string, unknown>)['academicYear'] = { findUnique: jest.fn(async () => ({ isActive: true, predecessorId: null })) };
    const lacking = (day: number, className: string) => ({ classId: className, className, dayOfWeek: day, kind: 'NO_BREAK' as const });
    let putBack = false;
    built.masters.recreatedIn.mockImplementation(async () => {
      putBack = true;
    });
    const read = jest.spyOn(lunchReads, 'readLunchBreakRule').mockImplementation(async (_tx, input) =>
      // 7B lacked its break on the Tuesday before the lessons were back, 7A lacks it on the Thursday once they are.
      ({ rule: { startMinutes: 660, endMinutes: 780, minutes: 30 }, standingOnBoard: () => (input.weekday === 2 ? [lacking(2, '7B')] : input.weekday === 4 && putBack ? [lacking(4, '7A')] : []) }) as never,
    );
    try {
      const answer = await built.service.createMany({ versionId: VERSION, lessonIds: [L1, L2] }, { ...user, role: 'SCHOOL_ADMIN' } as AuthenticatedUser);
      expect(answer.warnings).toEqual([{ code: 'LUNCH_BREAK_TAKEN', params: expect.objectContaining({ className: '7A', day: 4 }) }]);
      // The weekdays of the lessons put back, and no others: each asked of the week before and of the week after.
      expect(read.mock.calls.map((call) => call[1].weekday)).toEqual([2, 4, 2, 4]);
    } finally {
      read.mockRestore();
    }
  });

  it('refuses when one of them stands already', async () => {
    const built = world({ standing: [L2] });
    await expect(ask(built)).rejects.toMatchObject({ response: { code: 'RESTORE_ALREADY_BACK' } });
    expect(built.versions.putBackInTransaction).not.toHaveBeenCalled();
    nothingPutBack(built);
  });

  it.each([
    ['one was changed between the version and its removal', [{ masterLessonId: L1, action: 'UPDATE' }, { masterLessonId: L1, action: 'DELETE' }, { masterLessonId: L2, action: 'DELETE' }]],
    ['one was put back and removed again since', [{ masterLessonId: L1, action: 'DELETE' }, { masterLessonId: L1, action: 'CREATE' }, { masterLessonId: L1, action: 'DELETE' }, { masterLessonId: L2, action: 'DELETE' }]],
    ['the version is later than the removal of one', [{ masterLessonId: L1, action: 'DELETE' }]],
    ['the only thing that has happened to one since the version is a change (it was taken away by a writer that logs no removal)', [{ masterLessonId: L1, action: 'UPDATE' }, { masterLessonId: L2, action: 'DELETE' }]],
  ])('refuses a version that is not the latest for them: %s', async (_name, log) => {
    const built = world({ log });
    await expect(ask(built)).rejects.toMatchObject({ response: { code: 'RESTORE_VERSION_OUTDATED' } });
    expect(built.versions.putBackInTransaction).not.toHaveBeenCalled();
    nothingPutBack(built);
  });

  it('refuses a version that does not hold them all', async () => {
    const built = world({ held: false });
    await expect(ask(built)).rejects.toMatchObject({ response: { code: 'RESTORE_VERSION_OUTDATED' } });
    nothingPutBack(built);
  });

  it('answers 404 with a code of its own to a version that is not there (it has been removed)', async () => {
    const built = world({ version: null });
    await expect(ask(built)).rejects.toMatchObject({ response: { code: 'RESTORE_VERSION_GONE' } });
    await expect(ask(built)).rejects.toThrow(NotFoundException);
    nothingPutBack(built);
  });

  it('says a time that is taken, which D1 answers when the transaction is to be confirmed, with its own code', async () => {
    const built = world();
    built.prisma.withRls.mockImplementationOnce(async () => {
      throw Object.assign(new Error('exclusion'), { name: 'DriverAdapterError', cause: { originalCode: 'ML409', originalMessage: 'x', detail: `kind=GROUP lessonId=${L1} otherLessonId=${L2}` } });
    });
    await expect(ask(built)).rejects.toMatchObject({ response: { code: 'RESTORE_SLOT_TAKEN' } });
  });

  it('says a room, a teacher or a class that has been removed since with its own code', async () => {
    const built = world();
    built.versions.putBackInTransaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2010', clientVersion: 'x', meta: { driverAdapterError: { cause: { originalCode: '23503' } } } }));
    await expect(ask(built)).rejects.toMatchObject({ response: { code: 'RESTORE_REFERENCE_GONE' } });
    nothingPutBack(built);
  });

  it('refuses a lesson named twice, in two spellings too', async () => {
    const id = '0000000a-0000-4000-8000-00000000000a';
    const built = world();
    await expect(ask(built, [id, id.toUpperCase()])).rejects.toThrow('named twice');
    expect(built.prisma.withRls).not.toHaveBeenCalled();
  });
});

// The break is told from the finished week against the week before, not from what the judge said of one lesson at a time (MEDEL 3, g789): read only when the request puts hours where a lesson did not have them.
describe('MassEditService: the lunch warnings are the finished week\'s against the week before (L1b)', () => {
  const judged = { code: 'LUNCH_BREAK_TAKEN', params: { noBreak: 1, className: '7A', day: 2 } };
  const told = (patch: Record<string, unknown>, over: Record<string, unknown>) => ({ id: L1, dayOfWeek: 2, startTime: '11:00', endTime: '12:00', roomId: 'r1', teacherId: 't1', coTeacherId: null, isLocked: false, isParked: false, warnings: [judged], ...over, ...patch });
  const lacking = (className: string, day: number) => ({ classId: className, className, dayOfWeek: day, kind: 'NO_BREAK' as const });
  /** The classes that lack the break on the board on a weekday, before the lesson is written (`before`) and after. */
  const board = (built: ReturnType<typeof build>, before: string[], after: string[]) => {
    const tx = built.tx as unknown as Record<string, Record<string, jest.Mock>>;
    tx['lunchSetting'] = { findUnique: jest.fn(async () => ({ lunchEnabled: true, lunchStartTime: clock(11), lunchEndTime: clock(13), lunchMinutes: 30 })) };
    tx['academicYear'] = { findUnique: jest.fn(async () => ({ isActive: true, predecessorId: null })) };
    let written = false;
    built.masters.updateIn.mockImplementation(async (...args: unknown[]) => {
      written = true;
      return told({ id: args[1], ...(args[2] as Record<string, unknown>) }, {}) as never;
    });
    return jest.spyOn(lunchReads, 'readLunchBreakRule').mockImplementation(
      async (_tx, input) => ({ rule: { startMinutes: 660, endMinutes: 780, minutes: 30 }, standingOnBoard: () => (written ? after : before).map((name) => lacking(name, input.weekday)) }) as never,
    );
  };
  const edit = async (rowOver: Record<string, unknown>, patch: Record<string, unknown>, before: string[], after: string[], mergeInto?: string) => {
    // The lesson a part is put together with is read beside it.
    const built = build([row(L1, 8, rowOver), ...(mergeInto ? [row(mergeInto, 9)] : [])], writes({}));
    const read = board(built, before, after);
    try {
      const answer = await built.service.edit(dto([{ lessonId: L1, patch, ...(mergeInto ? { mergeInto } : {}) } as never]), { ...user, role: 'SCHOOL_ADMIN' } as AuthenticatedUser);
      return { days: read.mock.calls.map((call) => call[1].weekday), warnings: answer.lessons.flatMap((lesson) => lesson.warnings ?? []) };
    } finally {
      read.mockRestore();
    }
  };
  const classesOf = (warnings: ReadonlyArray<{ params?: Record<string, unknown> }>) => warnings.map((warning) => warning.params?.['className']);

  it.each([
    ['another hour', {}, { startTime: '13:00', endTime: '14:00' }, [2]],
    ['a longer lesson (the end alone)', {}, { endTime: '12:30' }, [2]],
    ['an earlier start (the start alone)', {}, { startTime: '07:00' }, [2]],
    ['another day, read where it lands', {}, { dayOfWeek: 4 }, [4]],
  ])('tells every class that lost its break by the change, though the judge named one (%s)', async (_name, rowOver, patch, days) => {
    const answer = await edit(rowOver, patch, [], ['7A', '8C']);
    expect(classesOf(answer.warnings)).toEqual(['7A', '8C']);
    // Before and after, each day once.
    expect(answer.days).toEqual([...days, ...days]);
  });

  // Nothing moves out of the way of a lesson that is lifted off the tray, so what the judge said of it (every class it takes) holds of the finished week, and the undo of a park stays within its statements.
  it('keeps what the judge said of a request that only lifts lessons off the tray, and reads no board', async () => {
    const answer = await edit({ isParked: true }, { isParked: false }, [], ['7A', '8C']);
    expect(classesOf(answer.warnings)).toEqual(['7A']);
    expect(answer.days).toEqual([]);
  });

  it('reads the board for the lifted lesson\'s day too when another lesson of the request moves', async () => {
    const built = build([row(L1, 8, { isParked: true }), row(L2, 9, { dayOfWeek: 3 })], writes({}));
    const read = board(built, [], ['7A']);
    try {
      const items = [{ lessonId: L1, patch: { isParked: false } }, { lessonId: L2, patch: { startTime: '13:00', endTime: '14:00' } }];
      await built.service.edit(dto(items), { ...user, role: 'SCHOOL_ADMIN' } as AuthenticatedUser);
      expect(read.mock.calls.map((call) => call[1].weekday)).toEqual([2, 3, 2, 3]);
    } finally {
      read.mockRestore();
    }
  });

  it('lets go of the lessons it read before it wrote them, so that the reading after is of what was written', async () => {
    const forgot = jest.spyOn(lunchReads, 'forgetWrittenLessons');
    const built = build([row(L1, 8)], writes({}));
    const read = board(built, [], ['7A']);
    try {
      await built.service.edit(dto([{ lessonId: L1, patch: { startTime: '13:00', endTime: '14:00' } }]), { ...user, role: 'SCHOOL_ADMIN' } as AuthenticatedUser);
      expect(forgot).toHaveBeenCalledTimes(1);
      // Between the two readings: after the write, before the reading of it.
      const [before, after] = read.mock.invocationCallOrder as [number, number];
      expect(forgot.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(before, built.masters.updateIn.mock.invocationCallOrder[0]!));
      expect(forgot.mock.invocationCallOrder[0]).toBeLessThan(after);
    } finally {
      forgot.mockRestore();
      read.mockRestore();
    }
  });

  // A dated lesson parked on another day joins parts of the läsår, and a day nothing was written on would be told of it beside a move that was refused (g789, the reviewer's probe, seed 7).
  it('reads no day after that only a refused change would have put hours on', async () => {
    const built = build([row(L1, 8), row(L2, 9, { dayOfWeek: 3 })], writes({}));
    const read = board(built, [], ['7A']);
    built.masters.updateIn.mockImplementation(async (...args: unknown[]) => {
      if (args[1] === L1) throw refused();
      return told({ id: args[1] }, { warnings: [] }) as never;
    });
    try {
      const items = [{ lessonId: L1, patch: { startTime: '13:00', endTime: '14:00' } }, { lessonId: L2, patch: { startTime: '14:00', endTime: '15:00' } }];
      const answer = await built.service.edit(dto(items, { onClash: 'KEEP' }), { ...user, role: 'SCHOOL_ADMIN' } as AuthenticatedUser);
      expect(answer.going).toBe(1);
      // Before for both days, after for the day that was written alone.
      expect(read.mock.calls.map((call) => call[1].weekday)).toEqual([2, 3, 3]);
    } finally {
      read.mockRestore();
    }
  });

  // The part put back together runs in the weeks of both, so it can take a break in weeks neither took alone.
  it('reads the days of two parts put together, whose hours the request does not name', async () => {
    const answer = await edit({}, { teacherId: 't1' }, [], ['7A'], L2);
    expect(answer.days).toEqual([2, 2]);
    expect(classesOf(answer.warnings)).toEqual(['7A']);
  });

  it('says nothing of a class that lacked the break before, and nothing of the judge\'s statement the finished week does not bear out', async () => {
    expect(classesOf((await edit({}, { startTime: '13:00', endTime: '14:00' }, ['8C'], ['8C'])).warnings)).toEqual([]);
    expect(classesOf((await edit({}, { startTime: '13:00', endTime: '14:00' }, ['8C'], ['8C', '7A'])).warnings)).toEqual(['7A']);
  });

  it.each([
    ['a room or a teacher', {}, { teacherId: 't2' }],
    ['the day and the hours it stands on', {}, { dayOfWeek: 2, startTime: '08:00', endTime: '09:00' }],
    ['setting it aside', {}, { isParked: true }],
    ['setting it aside and naming where it stood', {}, { isParked: true, dayOfWeek: 3, startTime: '10:00', endTime: '11:00' }],
    ['a lesson that stays on the tray', { isParked: true }, { teacherId: 't2' }],
  ])('reads nothing for %s, which takes no break, and leaves what the judge said', async (_name, rowOver, patch) => {
    const answer = await edit(rowOver, patch, [], ['7A']);
    expect(answer.days).toEqual([]);
    expect(answer.warnings).toEqual([judged]);
  });
});

describe('MassEditService: Byt lärare from a week, and its Ångra (E6-4)', () => {
  const FROM = '2026-11-02';
  const changed = (lessonId: string) => ({ lessonId, patch: { teacherId: 't2', expected: { teacherId: 't1' } } });
  const partOf = (id: string) => `${id.slice(0, -1)}9`;

  it('cuts each lesson at the week and writes the change on the part from it, and answers an undo that puts the teacher back on the part and the two together', async () => {
    const built = build([row(L1, 8), row(L2, 9)], writes({}));
    const result = await built.service.edit(dto([changed(L1), changed(L2)], { from: FROM }), user);
    expect(built.splits.splitIn.mock.calls.map((call) => [call[1], call[2]])).toEqual([[L1, { from: FROM }], [L2, { from: FROM }]]);
    expect(built.calls).toEqual(['version', 'cut', 'write', 'announce', 'cut', 'write', 'announce']);
    expect(built.masters.updateIn.mock.calls.map((call) => call[1])).toEqual([partOf(L1), partOf(L2)]);
    // Locked, as a change from a week is (g684 F3): the undo takes the lock off again.
    expect(result.undo).toEqual([
      { lessonId: partOf(L2), patch: { teacherId: 't1', isLocked: false, expected: { teacherId: 't2', isLocked: true } }, mergeInto: L2 },
      { lessonId: partOf(L1), patch: { teacherId: 't1', isLocked: false, expected: { teacherId: 't2', isLocked: true } }, mergeInto: L1 },
    ]);
  });

  it('writes the lesson itself, with a plain undo, when nothing stood before the week', async () => {
    const built = build([row(L1, 8)], writes({}));
    built.splits.splitIn.mockResolvedValueOnce({ before: null, middle: { id: L1 }, after: null });
    const result = await built.service.edit(dto([changed(L1)], { from: FROM }), user);
    expect(result.undo).toEqual([{ lessonId: L1, patch: { teacherId: 't1', isLocked: false, expected: { teacherId: 't2', isLocked: true } } }]);
  });

  it('cuts nothing for a lesson that has the teacher already', async () => {
    const built = build([row(L1, 8)], writes({}));
    await built.service.edit(dto([{ lessonId: L1, patch: { teacherId: 't1' } }], { from: FROM }), user);
    expect(built.splits.splitIn).not.toHaveBeenCalled();
  });

  it('writes the teacher back on the part and then puts it together with the lesson it was cut from', async () => {
    const built = build([row(L1, 8), row(L2, 9)], writes({}));
    await built.service.edit(dto([{ lessonId: L2, patch: { teacherId: 't1' }, mergeInto: L1 } as never]), user);
    expect(built.calls).toEqual(['version', 'write', 'merge']);
    expect(built.splits.mergeIn).toHaveBeenCalledWith(built.tx, { firstId: L1, secondId: L2 }, user);
  });

  it.each([
    ['SPLIT_BLOCK', 409],
    ['SPLIT_PARKED', 409],
    ['SPLIT_NOTHING_FROM', 400],
  ])('says %s as that lesson\'s no, and writes the others', async (code, status) => {
    const built = build([row(L1, 8), row(L2, 9)], writes({}));
    built.splits.splitIn.mockRejectedValueOnce(status === 409 ? new ConflictException({ message: 'Nej.', code }) : new BadRequestException({ message: 'Nej.', code }));
    const result = await built.service.edit(dto([changed(L1), changed(L2)], { from: FROM, onClash: 'KEEP' }), user);
    expect(result.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.code])).toEqual([[L1, 'REFUSED', code], [L2, 'APPLIED', undefined]]);
  });

  it('says a merge that cannot be made as that lesson\'s no', async () => {
    const built = build([row(L1, 8), row(L2, 9)], writes({}));
    built.splits.mergeIn.mockRejectedValueOnce(new ConflictException({ message: 'Nej.', code: 'MERGE_NOT_THE_SAME' }));
    await expect(built.service.edit(dto([{ lessonId: L2, patch: { teacherId: 't1' }, mergeInto: L1 } as never]), user)).rejects.toMatchObject({ response: { code: 'MASS_EDIT_HAS_CLASHES' } });
  });

  it('takes the undo that unlocks the part before it puts it together', async () => {
    const built = build([row(L1, 8), row(L2, 9, { isLocked: true })], writes({}));
    await built.service.edit(dto([{ lessonId: L2, patch: { teacherId: 't1', isLocked: false }, mergeInto: L1 } as never]), user);
    expect(built.splits.mergeIn).toHaveBeenCalled();
  });

  it('takes the undo of a request where one lesson was cut and one was changed whole: both unlock', async () => {
    const built = build([row(L1, 8, { isLocked: true }), row(L2, 9, { isLocked: true }), row(L3, 10)], writes({}));
    await built.service.edit(dto([{ lessonId: L1, patch: { teacherId: 't1', isLocked: false } }, { lessonId: L2, patch: { teacherId: 't1', isLocked: false }, mergeInto: L3 } as never]), user);
    expect(built.splits.mergeIn).toHaveBeenCalledTimes(1);
  });

  it('says the original of an undo that has been deleted since as any gone lesson, and writes nothing (g685 F4)', async () => {
    const built = build([row(L2, 9, { isLocked: true })], writes({}));
    const error = await built.service.edit(dto([{ lessonId: L2, patch: { teacherId: 't1', isLocked: false }, mergeInto: L1 } as never]), user).catch((e: unknown) => e);
    expect((error as NotFoundException).getResponse()).toMatchObject({ code: 'MASS_EDIT_LESSON_GONE', params: { count: 1, lessonIds: L1 } });
    expect(built.masters.updateIn).not.toHaveBeenCalled();
    expect(built.splits.mergeIn).not.toHaveBeenCalled();
  });

  it('tells the board of a cut when the change on it stands, and not of one that is rolled back (g685 F5)', async () => {
    // A part of its own for each lesson (the mock's usual part is the same id for L1 and L2).
    const part = (id: string) => `9${id.slice(1)}`;
    const refused = () => {
      throw new ConflictException({ message: 'nej', code: 'MASTER_LESSON_REFUSED', params: { reasons: 'TEACHER' } });
    };
    const built = build([row(L1, 8), row(L2, 9)], writes({ [part(L2)]: refused }));
    built.splits.splitIn.mockImplementation(async (_tx: unknown, id: string) => ({ before: { id }, middle: { id: part(id) }, after: null }));
    await built.service.edit(dto([{ lessonId: L1, patch: { teacherId: 't2' } }, { lessonId: L2, patch: { teacherId: 't2' } }], { from: '2026-10-05', onClash: 'KEEP' }), user);
    expect(built.splits.splitIn).toHaveBeenCalledWith(expect.anything(), L1, { from: '2026-10-05' }, user, true);
    expect(built.splits.announce.mock.calls.map((call) => call[2])).toEqual([[L1, part(L1)]]);
  });

  it.each([
    ['a lock in a change from a week', { items: [{ lessonId: L1, patch: { teacherId: 't2', isLocked: true } }], from: FROM }],
    ['another change than a teacher', { items: [{ lessonId: L1, patch: { teacherId: 't2', roomId: 'r2' } }], from: FROM }],
    ['a lock', { items: [{ lessonId: L1, patch: { isLocked: true } }], from: FROM }],
    ['a merge in a request from a week', { items: [{ lessonId: L1, patch: { teacherId: 't2' }, mergeInto: L2 }], from: FROM }],
    ['a merge with another change', { items: [{ lessonId: L1, patch: { dayOfWeek: 3 }, mergeInto: L2 }] }],
  ])('refuses %s before it opens a transaction', async (_name, request) => {
    const built = build([row(L1, 8)], writes({}));
    await expect(built.service.edit(request as never, user)).rejects.toThrow('bara ett byte av lärare');
    expect(built.prisma.withRls).not.toHaveBeenCalled();
  });

  it('does not set a lesson aside for a change from a week: the tray has no weeks, and the undo of it would be refused by the rule above', async () => {
    const built = build([row(L1, 8)], writes({}));
    await expect(built.service.edit(dto([changed(L1)], { from: FROM, onClash: 'PARK' }), user)).rejects.toThrow('ställer inte undan någon lektion');
    expect(built.prisma.withRls).not.toHaveBeenCalled();
  });

  it(`takes ${MASS_EDIT_FROM_CAP} lessons from a week and no more`, async () => {
    const ids = Array.from({ length: MASS_EDIT_FROM_CAP + 1 }, (_, index) => `00000000-0000-4000-8000-0000000003${String(index).padStart(2, '0')}`);
    const built = build([], writes({}));
    await expect(built.service.edit(dto(ids.map(changed), { from: FROM }), user)).rejects.toThrow(`högst ${MASS_EDIT_FROM_CAP} lektioner`);
    expect(built.prisma.withRls).not.toHaveBeenCalled();
  });

  it(`takes ${MASS_EDIT_FROM_CO_CAP} from a week when a co-teacher is changed too`, async () => {
    const ids = Array.from({ length: MASS_EDIT_FROM_CO_CAP + 1 }, (_, index) => `00000000-0000-4000-8000-0000000003${String(index).padStart(2, '0')}`);
    const built = build([], writes({}));
    const items = ids.map((id) => ({ ...changed(id), patch: { ...changed(id).patch, coTeacherId: 'a4000000-0000-4000-8000-000000000001' } }));
    await expect(built.service.edit(dto(items, { from: FROM }), user)).rejects.toThrow(`högst ${MASS_EDIT_FROM_CO_CAP} lektioner`);
    expect(built.prisma.withRls).not.toHaveBeenCalled();
    // One co-teacher among the changes is enough for the lower cap.
    const oneOfThem = ids.map((id, index) => (index === 0 ? items[0]! : changed(id)));
    await expect(built.service.edit(dto(oneOfThem, { from: FROM }), user)).rejects.toThrow(`högst ${MASS_EDIT_FROM_CO_CAP} lektioner`);
    expect(built.prisma.withRls).not.toHaveBeenCalled();
  });
});

// The 5 s lock_timeout of the year's lock holds to the COMMIT, where the rule against a double booking takes the year's lesson lock (ML409): the error is the transaction's, thrown by withRls after the body
// has returned, and no catch inside the body sees it (g675 I-3, U18). Held against the database by the probe of this service.
describe('MassEditService (Flera på en gång), a lock that is not given before the COMMIT', () => {
  const lockTimeout = () =>
    new Prisma.PrismaClientKnownRequestError('canceling statement due to lock timeout', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: '55P03' } } } });
  const failing = (error: unknown) => ({ withRls: jest.fn(async () => { throw error; }) }) as never;

  it('is 409 SCHEDULE_BUSY, not a 500, and another failure goes on as it is', async () => {
    const busy = new MassEditService(failing(lockTimeout()), {} as never, {} as never, {} as never);
    await expect(busy.edit({ items: [{ lessonId: 'l', patch: { isLocked: true } }] } as never, user)).rejects.toMatchObject({ status: 409, response: { code: 'SCHEDULE_BUSY', params: { by: 'OTHER' } } });
    const broken = new Error('connection terminated');
    const other = new MassEditService(failing(broken), {} as never, {} as never, {} as never);
    await expect(other.edit({ items: [{ lessonId: 'l', patch: { isLocked: true } }] } as never, user)).rejects.toBe(broken);
  });

  // Ta bort (removeMany) and its Ångra (createMany) go through the same transaction helper, but only the edit was held: a probe of the database holds the edit and the Ångra, and a removal asks the rule nothing at COMMIT.
  it('Ta bort i mängd and its Ångra are 409 SCHEDULE_BUSY too, and another failure goes on as it is', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const busy = new MassEditService(failing(lockTimeout()), {} as never, {} as never, {} as never);
    await expect(busy.removeMany({ lessonIds: [id] } as never, user)).rejects.toMatchObject({ status: 409, response: { code: 'SCHEDULE_BUSY', params: { by: 'OTHER' } } });
    await expect(busy.createMany({ lessonIds: [id], versionId: 'v' } as never, user)).rejects.toMatchObject({ status: 409, response: { code: 'SCHEDULE_BUSY', params: { by: 'OTHER' } } });
    const broken = new Error('connection terminated');
    const other = new MassEditService(failing(broken), {} as never, {} as never, {} as never);
    await expect(other.removeMany({ lessonIds: [id] } as never, user)).rejects.toBe(broken);
  });
});
