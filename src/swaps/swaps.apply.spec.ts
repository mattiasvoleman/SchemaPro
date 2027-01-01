import { BadRequestException, ConflictException } from '@nestjs/common';
import * as accessLog from '../access-log/access-log';
import { BoardTrayService } from '../board-tray/board-tray.service';
import * as layRoom from '../board-tray/lay-room';
import * as lessonJudge from '../calendar/lesson-judge';
import * as roomLocks from '../calendar/room-locks';
import { MasterLessonsService } from '../calendar/master-lessons.service';
import { PossibleTimesService } from '../calendar/possible-times.service';
import { holdLunchDays } from '../calendar/lunch-break-reads';
import { propagateTemplateChange } from '../calendar/propagate-template';
import * as parkedClashes from '../publication/parked-clashes';
import { fakeTx, makeWorld, rowOf, SCHOOL, YEAR, type World } from './__fixtures__/swap-world';
import { SwapContext, type WeekRuleBreach } from './swap-context';
import { isSwapOfTwo, movesOfUnit } from './swap-make-room';
import { readSwapData } from './swap-snapshot';
import type { SwapLesson, SwapMove } from './swap-types';
import { SWAP_BREAKS_BOARD_RULE, SWAP_LOCKED, SWAP_SPLITS_PARALLEL, SWAP_STALE, SwapsService } from './swaps.service';
import * as weekRules from './week-rules-of-a-write';
import * as teacherNotices from '../calendar/teacher-notices';

jest.mock('./swap-snapshot', () => ({ readSwapData: jest.fn() }));
jest.mock('../calendar/grundschema-state', () => ({ grundschemaState: jest.fn(async () => 'f'.repeat(32)) }));
jest.mock('../calendar/lunch-break-reads', () => ({ ...jest.requireActual('../calendar/lunch-break-reads'), holdLunchDays: jest.fn(async () => undefined) }));
jest.mock('../calendar/propagate-template', () => ({
  ...jest.requireActual('../calendar/propagate-template'),
  propagateTemplateChange: jest.fn(async () => ({ moved: 1, removed: 0, lostDayOperations: [] })),
}));

const user = { userId: 'u1', role: 'SCHOOL_ADMIN', schoolId: SCHOOL } as never;

/** What app.direct_reach_facts answers (P5): no publication of the year holds, as it is for a school that has published nothing. */
const directReach: { facts: unknown[] } = { facts: [] };
const publicationHolds = (answered: boolean) => [
  {
    publishedAt: new Date('2026-08-01T10:00:00Z'),
    validFrom: new Date('2026-08-01T00:00:00Z'),
    validTo: new Date('2027-06-11T00:00:00Z'),
    acknowledgedAt: answered ? new Date('2026-08-02T10:00:00Z') : null,
    answered,
  },
];

const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** The tx of an apply: the clash reads of the world, the row locks, the writes recorded. */
function applyTx(
  world: World,
  lessons: () => SwapLesson[] = () => world.data.lessons,
  parked: ReadonlySet<string> = new Set(),
  exempt: ReadonlyMap<string, string[]> = new Map(),
  /** The change log's latest rows of a lesson (newest first; one row or several), as the write path reads them to see whether a request takes the last move back. */
  lastLog: (lessonId: string) => Record<string, unknown> | Array<Record<string, unknown>> | null = () => null,
) {
  const base = fakeTx(world, lessons);
  const written: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];
  const changeLog: Array<Record<string, unknown>> = [];
  const calls: string[] = [];
  const tx = {
    ...base,
    $queryRaw: jest.fn(async (query?: { sql?: string }) => (/direct_reach_facts/.test(query?.sql ?? '') ? directReach.facts : [{ mode: 'DIRECT' }])),
    masterLesson: {
      ...base.masterLesson,
      findMany: jest.fn(async (args: { where: Record<string, unknown> }) => {
        const ids = (args.where['id'] as { in?: string[] } | undefined)?.in;
        if (ids && !('dayOfWeek' in args.where)) {
          calls.push('read-rows');
          return lessons()
            .filter((lesson) => ids.includes(lesson.id))
            .map((lesson) => ({
              ...rowOf(lesson),
              isLocked: lesson.isLocked,
              isParked: parked.has(lesson.id),
              exemptFrom: exempt.get(lesson.id) ?? [],
              school: { id: SCHOOL, timezone: 'Europe/Stockholm', _count: { masterLessons: parked.size } },
            }))
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        }
        return base.masterLesson.findMany(args as never);
      }),
      updateMany: jest.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        calls.push('write');
        written.push(args);
        return { count: 1 };
      }),
    },
    scheduleChangeLog: {
      create: jest.fn(async (args: { data: Record<string, unknown> }) => changeLog.push(args.data)),
      findMany: jest.fn(async (args: { where: { masterLessonId: string | { in: string[] } }; take?: number }) => {
        const ids = typeof args.where.masterLessonId === 'string' ? [args.where.masterLessonId] : args.where.masterLessonId.in;
        const rows = ids.flatMap((id) => {
          const logged = lastLog(id);
          return (logged === null ? [] : Array.isArray(logged) ? logged : [logged]).map((row) => ({ masterLessonId: id, ...row }));
        });
        return args.take === undefined ? rows : rows.slice(0, args.take);
      }),
    },
  };
  return { tx, written, changeLog, calls };
}

/**
 * PrismaService as far as a swap uses it: `withRls` runs the work and then, only if it did not throw, the hooks `onCommit` was given, as the
 * real one runs them once the transaction has COMMITTED; a rolled-back run drops them unrun. `heard` is what a hook did and when.
 */
function committing() {
  const hooks: Array<() => Promise<void>> = [];
  const seen: { committed: boolean; hooksRegistered: number; sentAfterCommit?: boolean } = { committed: false, hooksRegistered: 0 };
  const prisma = {
    withRls: async (_user: unknown, run: (tx: unknown) => unknown, ..._rest: unknown[]) => {
      hooks.length = 0;
      seen.committed = false;
      const result = await run(txOf.current);
      seen.committed = true;
      for (const hook of hooks.splice(0)) await hook();
      return result;
    },
    onCommit: (_tx: unknown, hook: () => Promise<void>) => {
      hooks.push(hook);
      seen.hooksRegistered += 1;
      return true;
    },
  };
  return { prisma, seen };
}
/** The transaction the next `withRls` hands its work: one at a time, as the specs run one request at a time. */
const txOf: { current: unknown } = { current: null };

function build(world: World, tx: unknown) {
  (readSwapData as jest.Mock).mockResolvedValue(world.data);
  const snapshot = jest.fn(async () => ({ id: 'version-1' }));
  const { prisma, seen } = committing();
  txOf.current = tx;
  // What the hook sees of the commit: said while the transaction is still open, it would say "false".
  const realtime = {
    notifyMasterTimetableChanged: jest.fn((..._args: unknown[]) => {
      seen.sentAfterCommit = seen.committed;
    }),
  };
  const notifications = { recipientsForLessons: jest.fn(async () => ['pupil-1']), notifyUsers: jest.fn(), childrenToName: jest.fn().mockResolvedValue(new Map()) };
  const swaps = new SwapsService(
    prisma as never,
    new MasterLessonsService({} as never, {} as never, {} as never),
    { snapshotInTransaction: snapshot } as never,
    realtime as never,
    notifications as never,
  );
  return { swaps, snapshot, realtime, notifications, seen };
}

const body = (world: World, pairs: Array<[SwapLesson, SwapLesson]>, over: Record<string, unknown> = {}) => ({
  lessonId: pairs[0]![0].id,
  moves: pairs.flatMap(([from, to]) => [
    {
      lessonId: from.id,
      from: { dayOfWeek: from.dayOfWeek, startTime: clockOf(from.startMinutes), endTime: clockOf(from.endMinutes) },
      to: { dayOfWeek: to.dayOfWeek, startTime: clockOf(to.startMinutes), endTime: clockOf(to.endMinutes) },
    },
  ]),
  ...over,
});

/** A pair whose swap leaves nothing double-booked: found by asking the service. */
async function aGoodSwap(world: World) {
  const tx = applyTx(world).tx;
  const { swaps } = build(world, tx);
  for (const lesson of world.data.lessons) {
    const offered = await swaps.suggest({ lessonId: lesson.id, limit: 50 }, user);
    const swap = offered.proposals.find((proposal) => proposal.kind === 'SWAP');
    if (swap) return { lesson, swap };
  }
  throw new Error('the world has no swap');
}

describe('SwapsService.apply', () => {
  const world = makeWorld({ seed: 7 });

  beforeEach(() => {
    (propagateTemplateChange as jest.Mock).mockClear();
    directReach.facts = [];
  });

  it('in a run (F1), offers no swap that moves a lesson frozen for it', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const other = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
    const { swaps } = build(world, applyTx(world).tx);
    const movesOther = async (run?: { frozen: ReadonlySet<string> }) =>
      (await swaps.suggest({ lessonId: lesson.id, limit: 50 }, user, run)).proposals.filter((proposal) => proposal.moves.some((move) => move.lessonId === other)).length;
    expect(await movesOther()).toBeGreaterThan(0);
    expect(await movesOther({ frozen: new Set([other]) })).toBe(0);
  });

  it('writes a proposal as one move: a safety version first, then every lesson, the calendar following, a log row each', async () => {
    const teachers = jest.spyOn(teacherNotices, 'tellTeachers');
    const { lesson, swap } = await aGoodSwap(world);
    const { tx, written, changeLog, calls } = applyTx(world);
    const { swaps, snapshot, realtime, notifications, seen } = build(world, tx);
    snapshot.mockImplementation(async () => {
      calls.push('snapshot');
      return { id: 'version-1' };
    });
    const children = new Map([['guardian-1', [{ id: 'pupil-1', name: 'Ada' }]]]);
    notifications.childrenToName.mockResolvedValue(children);

    const result = await swaps.apply(
      {
        lessonId: lesson.id,
        moves: swap.moves.map((move) => ({
          lessonId: move.lessonId,
          from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
          to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
        })),
        versionName: 'Före byte av 7A matematik',
      },
      user,
    );

    expect(calls.indexOf('snapshot')).toBeLessThan(calls.indexOf('write'));
    expect(snapshot).toHaveBeenCalledWith(tx, YEAR, 'Före byte av 7A matematik', user);
    expect(written).toHaveLength(2);
    for (const move of swap.moves) {
      const row = written.find((entry) => entry.where['id'] === move.lessonId)!;
      expect(row.data['dayOfWeek']).toBe(move.to.dayOfWeek);
      // The write is held to where the lesson stood.
      expect(row.where['isParked']).toBe(false);
    }
    expect(changeLog).toHaveLength(2);
    expect(changeLog[0]).toMatchObject({ action: 'UPDATE', schoolId: SCHOOL, academicYearId: YEAR });
    expect(propagateTemplateChange).toHaveBeenCalledTimes(2);
    // g465 L-3: said once the transaction has committed, and with the lessons that moved, so that a collaborator's page reads those and not the year.
    expect(seen.sentAfterCommit).toBe(true);
    expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
    expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL, { lessonIds: swap.moves.map((move) => move.lessonId).sort() });
    expect(notifications.notifyUsers).toHaveBeenCalledTimes(2);
    // The lessons' teachers are told once for the swap, and not the one who makes it (teacher-notices.ts).
    expect(teachers).toHaveBeenCalledTimes(1);
    expect(teachers).toHaveBeenCalledWith(tx, notifications, expect.objectContaining({ schoolId: SCHOOL, actorId: 'u1' }));
    expect(teachers.mock.calls[0]![2].changes.map((change) => change.lessonId).sort()).toEqual(swap.moves.map((move) => move.lessonId).sort());
    teachers.mockRestore();
    // Each lesson's notice names a guardian's children (N3).
    expect(notifications.childrenToName).toHaveBeenCalledWith(tx, ['pupil-1']);
    expect(notifications.notifyUsers.mock.calls.map(([, options]) => (options as { children?: unknown }).children)).toEqual([children, children]);
    expect(result.versionId).toBe('version-1');
    expect(result.propagatedLessons).toBe(2);
    // The undo is the same moves reversed.
    expect(result.undo).toEqual(swap.moves.map((move) => ({ lessonId: move.lessonId, from: move.to, to: move.from })));
  });

  it('says how many of the rows a swap took carried what the school had put on the day, summed over its lessons (removedWithDayWork), and none when none did', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const { tx } = applyTx(world);
    const { swaps } = build(world, tx);
    const request = {
      lessonId: lesson.id,
      moves: swap.moves.map((move) => ({
        lessonId: move.lessonId,
        from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
        to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
      })),
    };
    const carried = (id: string) => ({ calendarLessonId: id, date: '2026-10-14', substitute: true, roomChanged: false, note: false, lessonLog: false, pupilMove: false, absenceCover: false, coverRequest: false, dayMoved: false });
    (propagateTemplateChange as jest.Mock)
      .mockResolvedValueOnce({ moved: 1, removed: 2, lostDayOperations: [carried('a'), carried('b')] })
      .mockResolvedValueOnce({ moved: 0, removed: 3, lostDayOperations: [carried('c')] });
    const result = await swaps.apply(request, user);
    expect([result.removedCalendarLessons, result.removedWithDayWork]).toEqual([5, 3]);
    const plain = await swaps.apply(request, user);
    expect([plain.removedCalendarLessons, plain.removedWithDayWork]).toEqual([0, 0]);
  });

  it('holds the weekday lunch locks of the days the lessons land on after the rows are held and before the world is read, so that two applies, or an apply and a hand edit, cannot take a class\'s one break together (g568)', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const { tx, calls } = applyTx(world);
    const { swaps } = build(world, tx);
    (holdLunchDays as jest.Mock).mockClear().mockImplementation(async () => void calls.push('lunch'));
    (readSwapData as jest.Mock).mockImplementation(async () => (calls.push('world'), world.data));

    await swaps.apply(
      {
        lessonId: lesson.id,
        moves: swap.moves.map((move) => ({
          lessonId: move.lessonId,
          from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
          to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
        })),
      },
      user,
    );

    expect(holdLunchDays).toHaveBeenCalledTimes(1);
    expect(holdLunchDays).toHaveBeenCalledWith(tx, { academicYearId: YEAR, schoolId: SCHOOL }, swap.moves.map((move) => move.to.dayOfWeek));
    expect(calls.indexOf('read-rows')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('read-rows')).toBeLessThan(calls.indexOf('lunch'));
    expect(calls.indexOf('lunch')).toBeLessThan(calls.indexOf('world'));
    expect(calls.indexOf('world')).toBeLessThan(calls.indexOf('write'));
  });

  it('says what a swap took away: the picked lesson stood outside its ramtid on purpose, and the answer and the log name the exemption it lost (Undantag med flit)', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const { tx, changeLog } = applyTx(world, undefined, undefined, new Map([[lesson.id, ['FRAME']]]));
    const { swaps } = build(world, tx);
    const result = await swaps.apply(
      {
        lessonId: lesson.id,
        moves: swap.moves.map((move) => ({
          lessonId: move.lessonId,
          from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
          to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
        })),
      },
      user,
    );
    expect(result.exemptionsEnded).toEqual([{ lessonId: lesson.id, rules: 'FRAME' }]);
    const log = changeLog.find((row) => row['masterLessonId'] === lesson.id) as { before: Record<string, unknown>; after: Record<string, unknown> };
    expect(log.before['exemptFrom']).toEqual(['FRAME']);
    expect('exemptFrom' in log.after).toBe(false);
    expect(result.lessons.every((moved) => !('exemptFrom' in moved))).toBe(true);
    // A swap of lessons that have none says nothing of the kind.
    const plain = applyTx(world);
    const again = await build(world, plain.tx).swaps.apply(
      {
        lessonId: lesson.id,
        moves: swap.moves.map((move) => ({
          lessonId: move.lessonId,
          from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
          to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
        })),
      },
      user,
    );
    expect(again.exemptionsEnded).toEqual([]);
  });

  it('leaves the published calendar alone when asked to, and in a draft', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const request = {
      lessonId: lesson.id,
      propagate: false,
      moves: swap.moves.map((move) => ({
        lessonId: move.lessonId,
        from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
        to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
      })),
    };
    const { tx } = applyTx(world);
    const { swaps, notifications } = build(world, tx);
    await swaps.apply(request, user);
    expect(propagateTemplateChange).not.toHaveBeenCalled();
    expect(notifications.notifyUsers).not.toHaveBeenCalled();

    const drafted = applyTx(world);
    drafted.tx.$queryRaw.mockResolvedValue([{ mode: 'DRAFT' }]);
    const draft = build(world, drafted.tx);
    await draft.swaps.apply({ ...request, propagate: undefined }, user);
    expect(propagateTemplateChange).not.toHaveBeenCalled();
    expect(draft.realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL, { draft: true, lessonIds: swap.moves.map((move) => move.lessonId).sort() });
  });

  it('asks, after the moves of a swap in Direkt, whether their rows now stand on a parked lesson’s; not without a parked lesson, without published rows written or in a run', async () => {
    const warning = { code: 'PARKED_ROWS_MET' as const, params: { kind: 'GROUP' as const, lesson: 'Idrott · 7A', count: 3, date: '2026-08-17', explain: 'yes' as const } };
    const asked = jest.spyOn(parkedClashes, 'parkedRowsWarnings').mockResolvedValue([warning]);
    try {
      const { lesson, swap } = await aGoodSwap(world);
      const request = {
        lessonId: lesson.id,
        moves: swap.moves.map((move) => ({
          lessonId: move.lessonId,
          from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
          to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
        })),
      };
      // A lesson the swap does not move, parked by hand.
      const parkedOne = new Set([world.data.lessons.find((other) => !swap.moves.some((move) => move.lessonId === other.id))!.id]);
      const applied = await build(world, applyTx(world, undefined, parkedOne).tx).swaps.apply(request, user);
      expect(applied.warnings).toContainEqual(warning);
      expect(asked.mock.calls.map((call: unknown[]) => call[2])).toEqual([{ academicYearId: YEAR, movedLessonIds: swap.moves.map((move) => move.lessonId) }]);

      asked.mockClear();
      await build(world, applyTx(world).tx).swaps.apply(request, user);
      await build(world, applyTx(world, undefined, parkedOne).tx).swaps.apply({ ...request, propagate: false }, user);
      await build(world, applyTx(world, undefined, parkedOne).tx).swaps.apply(request, user, { frozen: new Set(), versionId: 'version-of-the-run', record: jest.fn(async () => undefined) });
      expect(asked).not.toHaveBeenCalled();
    } finally {
      asked.mockRestore();
    }
  });

  it('P5: refuses a swap that moved published lessons before the school has answered the question about Direkt, and tells nobody', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const request = {
      lessonId: lesson.id,
      moves: swap.moves.map((move) => ({
        lessonId: move.lessonId,
        from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
        to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
      })),
    };
    directReach.facts = publicationHolds(false);
    const refused = build(world, applyTx(world).tx);
    await expect(refused.swaps.apply(request, user)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DIRECT_REACH_UNANSWERED', params: { validFrom: '2026-08-01', validTo: '2027-06-11' } }),
    });
    // The throw is inside the transaction that wrote the version and the moves, so they go with it; nothing is announced or sent.
    expect(refused.notifications.notifyUsers).not.toHaveBeenCalled();
    expect(refused.realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();

    directReach.facts = publicationHolds(true);
    const answered = build(world, applyTx(world).tx);
    await expect(answered.swaps.apply(request, user)).resolves.toMatchObject({ propagatedLessons: 2 });
    expect(answered.notifications.notifyUsers).toHaveBeenCalledTimes(2);

    // A swap that leaves the calendar alone reached nobody, so it asks nothing, answered or not.
    directReach.facts = publicationHolds(false);
    const quiet = build(world, applyTx(world).tx);
    await expect(quiet.swaps.apply({ ...request, propagate: false }, user)).resolves.toMatchObject({ propagatedLessons: 0 });
  });

  it('is a 409 SWAP_STALE when a lesson no longer stands where the page saw it, and writes nothing', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const moved = world.data.lessons.map((l) => (l.id === swap.moves[1]!.lessonId ? { ...l, startMinutes: l.startMinutes + 60, endMinutes: l.endMinutes + 60 } : l));
    const { tx, written } = applyTx(world, () => moved);
    const { swaps, snapshot } = build(world, tx);
    await expect(
      swaps.apply(
        {
          lessonId: lesson.id,
          moves: swap.moves.map((move) => ({
            lessonId: move.lessonId,
            from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
            to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
          })),
        },
        user,
      ),
    ).rejects.toMatchObject({ response: { code: SWAP_STALE } });
    expect(written).toHaveLength(0);
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('refuses a double booking as a hand edit’s refusal is told, MASTER_LESSON_REFUSED, naming the other lesson, and writes nothing', async () => {
    // Two lessons of one teacher whose swap leaves someone else's lesson in the way.
    let found: [SwapLesson, SwapLesson] | null = null;
    const probe = applyTx(world);
    const { swaps: prober } = build(world, probe.tx);
    for (const a of world.data.lessons) {
      const offered = await prober.suggest({ lessonId: a.id, limit: 100000 }, user);
      const ids = new Set(offered.proposals.filter((p) => p.kind === 'SWAP').map((p) => p.moves[1]!.lessonId));
      const refused = world.data.lessons.find(
        (b) => b.id !== a.id && !ids.has(b.id) && b.dayOfWeek !== a.dayOfWeek && b.endMinutes - b.startMinutes === a.endMinutes - a.startMinutes,
      );
      if (refused) {
        found = [a, refused];
        break;
      }
    }
    expect(found).not.toBeNull();
    const [a, b] = found!;
    const { tx, written } = applyTx(world);
    const { swaps } = build(world, tx);
    const error = await swaps.apply(body(world, [[a, b], [b, a]]), user).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    // The code and the flat params a hand edit's refusal carries (lesson-refusal.ts), not a bare sentence: the reason, and the lesson in
    // the way by class, subject, day and clock.
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'MASTER_LESSON_REFUSED',
      params: {
        reason: expect.stringMatching(/^(TEACHER|ROOM|GROUP|PUPILS|AVAILABILITY)$/),
        requirement: expect.any(String),
      },
    });
    const params = ((error as ConflictException).getResponse() as { params: Record<string, unknown> }).params;
    if (params['reason'] !== 'AVAILABILITY') {
      expect(params).toMatchObject({ otherKind: 'LESSON', className: expect.any(String), subjectName: expect.any(String), day: expect.any(Number), start: expect.stringMatching(/^\d\d:\d\d$/), end: expect.stringMatching(/^\d\d:\d\d$/) });
    }
    expect((error as ConflictException).message).toEqual(expect.stringContaining(String(params['requirement'])));
    expect(written).toHaveLength(0);
  });

  /*
   * THE VERSION CHECK. A proposal is about the timetable the page saw. Each of
   * the four things that can have moved since — the day, the start, the end,
   * the tray — is a condition of its own, and each has a test of its own: with
   * the start and the end moved together (a lesson an hour later) they cover
   * for one another, and the day and the tray were not asked at all.
   */
  describe('is a 409 SWAP_STALE for a lesson that has moved since the proposal, whichever way', () => {
    const stale = async (changed: (lesson: SwapLesson) => SwapLesson, parked = false) => {
      const { lesson, swap } = await aGoodSwap(world);
      const victim = swap.moves[1]!.lessonId;
      const lessons = world.data.lessons.map((l) => (l.id === victim ? changed(l) : l));
      const { tx, written } = applyTx(world, () => lessons, parked ? new Set([victim]) : undefined);
      const { swaps, snapshot } = build(world, tx);
      await expect(
        swaps.apply(
          {
            lessonId: lesson.id,
            moves: swap.moves.map((move) => ({
              lessonId: move.lessonId,
              from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
              to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
            })),
          },
          user,
        ),
      ).rejects.toMatchObject({ response: { code: SWAP_STALE } });
      expect(written).toHaveLength(0);
      expect(snapshot).not.toHaveBeenCalled();
    };

    it('on another day at the same clock', () => stale((l) => ({ ...l, dayOfWeek: l.dayOfWeek === 5 ? 4 : l.dayOfWeek + 1 })));
    it('from the same start to another end', () => stale((l) => ({ ...l, endMinutes: l.endMinutes + 30 })));
    it('to the same end from another start', () => stale((l) => ({ ...l, startMinutes: l.startMinutes + 30 })));
    it('onto the tray since the proposal', () => stale((l) => l, true));
  });

  /*
   * A CLOCK THE DTO'S PATTERN WOULD HAVE STOPPED, for the caller that does not
   * pass through it. parseTimeString wraps an hour past 23 into the next day, so
   * "34:00" is stored as 10:00; judged by the string it was minute 2040, where
   * nothing stands, and a teacher was booked twice. The clock is read from the
   * parsed time, and what does not survive the parse is a 400 before anything
   * is judged or written.
   */
  describe('a clock past the end of the day', () => {
    /** A lesson, another lesson of its teacher on another day, and a third lesson that moves nowhere. */
    function aTeacherWhoseOtherLessonStandsThere() {
      for (const a of world.data.lessons) {
        const b = world.data.lessons.find(
          (l) => l.id !== a.id && l.teacherId === a.teacherId && l.dayOfWeek !== a.dayOfWeek && l.endMinutes - l.startMinutes === a.endMinutes - a.startMinutes,
        );
        const c = world.data.lessons.find((l) => l.teacherId !== a.teacherId && l.studentGroupId !== a.studentGroupId && l.id !== b?.id);
        if (b && c) return { a, b, c };
      }
      throw new Error('the world has no such teacher');
    }

    const request = (a: SwapLesson, c: SwapLesson, to: { dayOfWeek: number; startTime: string; endTime: string }) => ({
      lessonId: a.id,
      moves: [
        { lessonId: a.id, from: { dayOfWeek: a.dayOfWeek, startTime: clockOf(a.startMinutes), endTime: clockOf(a.endMinutes) }, to },
        // An unrelated lesson that stays where it is: the second unit a swap must have.
        { lessonId: c.id, from: { dayOfWeek: c.dayOfWeek, startTime: clockOf(c.startMinutes), endTime: clockOf(c.endMinutes) }, to: { dayOfWeek: c.dayOfWeek, startTime: clockOf(c.startMinutes), endTime: clockOf(c.endMinutes) } },
      ],
    });

    it('is a 400 that writes nothing, not a double booking: 34:00 lands where the teacher’s other lesson stands', async () => {
      const { a, b, c } = aTeacherWhoseOtherLessonStandsThere();
      // 34:00 is 10:00 once the day has wrapped — b's own clock, plus 24 hours.
      const wrapped = { dayOfWeek: b.dayOfWeek, startTime: clockOf(b.startMinutes + 24 * 60), endTime: clockOf(b.endMinutes + 24 * 60) };
      expect(Number(wrapped.startTime.slice(0, 2))).toBeGreaterThan(23);
      const { tx, written } = applyTx(world);
      const { swaps, snapshot } = build(world, tx);
      await expect(swaps.apply(request(a, c, wrapped), user)).rejects.toBeInstanceOf(BadRequestException);
      expect(written).toHaveLength(0);
      expect(snapshot).not.toHaveBeenCalled();
    });

    // Hours of an hour's length, so that only the clock is wrong and the length rule is not what refuses them.
    it.each([
      ['24:00', '25:00'],
      ['32:30', '33:30'],
      ['12:60', '13:60'],
      ['08:75', '09:75'],
    ])('is a 400 for %s–%s, which wraps to an hour where nothing stands', async (startTime, endTime) => {
      const { a, c } = aTeacherWhoseOtherLessonStandsThere();
      expect(a.endMinutes - a.startMinutes).toBe(60);
      const { tx, written } = applyTx(world);
      const { swaps } = build(world, tx);
      await expect(swaps.apply(request(a, c, { dayOfWeek: 1, startTime, endTime }), user)).rejects.toBeInstanceOf(BadRequestException);
      expect(written).toHaveLength(0);
    });

    it('reads the clock it judges from the clock it writes: a good request is judged and written on the same minutes', async () => {
      const { lesson, swap } = await aGoodSwap(world);
      const { tx, written } = applyTx(world);
      const { swaps } = build(world, tx);
      await swaps.apply(
        {
          lessonId: lesson.id,
          moves: swap.moves.map((move) => ({
            lessonId: move.lessonId,
            from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
            to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
          })),
        },
        user,
      );
      for (const move of swap.moves) {
        const row = written.find((entry) => entry.where['id'] === move.lessonId)!;
        const stored = row.data['startTime'] as Date;
        expect(stored.getUTCHours() * 60 + stored.getUTCMinutes()).toBe(move.to.startMinutes);
      }
    });
  });

  it('refuses a lesson named twice, a picked lesson outside the moves and a single unit', async () => {
    const [a, b] = world.data.lessons as [SwapLesson, SwapLesson];
    const { swaps } = build(world, applyTx(world).tx);
    await expect(swaps.apply(body(world, [[a, b], [a, b]]), user)).rejects.toBeInstanceOf(BadRequestException);
    await expect(swaps.apply({ ...body(world, [[a, b], [b, a]]), lessonId: world.data.lessons[5]!.id }, user)).rejects.toBeInstanceOf(BadRequestException);
    await expect(swaps.apply(body(world, [[a, a]], { moves: [] }), user)).rejects.toBeDefined();
  });

  it('refuses to change a lesson’s length', async () => {
    const [a, b] = world.data.lessons as [SwapLesson, SwapLesson];
    const request = body(world, [[a, b], [b, a]]);
    request.moves[0]!.to.endTime = clockOf(b.endMinutes + 30);
    const { swaps } = build(world, applyTx(world).tx);
    await expect(swaps.apply(request, user)).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('a unit goes whole, or not at all', () => {
    // Two lessons of one block standing in one slot, and a third lesson elsewhere.
    const blocked = makeWorld({ seed: 7 });
    const [first] = blocked.data.lessons;
    const second = blocked.data.lessons.find(
      (l) => l.id !== first!.id && l.dayOfWeek === first!.dayOfWeek && l.startMinutes === first!.startMinutes,
    )!;
    const elsewhere = blocked.data.lessons.find((l) => l.dayOfWeek !== first!.dayOfWeek && l.studentGroupId !== first!.studentGroupId)!;
    blocked.data.posts = [first!, second].map((l) => ({
      studentGroupId: l.studentGroupId,
      subjectId: l.subjectId,
      blockId: 'block-1',
      minutesBefore: 0,
      minutesAfter: 0,
      distribution: { maxLessonsPerDay: null, minDaysBetween: null },
    }));
    blocked.data.blocks = [{ id: 'block-1', sameTimesAsBlockId: null }];

    it('has two lessons laid together', () => {
      expect(second).toBeDefined();
    });

    it('is the same 409 whichever member of the card is left out, the first by id included', async () => {
      const { tx, written } = applyTx(blocked);
      const { swaps } = build(blocked, tx);
      // Name only the SECOND member of the card: the first one is left behind.
      const error = await swaps.apply(body(blocked, [[second, elsewhere], [elsewhere, second]], { lessonId: second.id }), user).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: SWAP_SPLITS_PARALLEL, lessonIds: [first!.id] });
      expect(written).toHaveLength(0);
    });

    it('is a 409 SWAP_SPLITS_PARALLEL when the moves would part the block, naming the lessons left behind', async () => {
      const { tx, written } = applyTx(blocked);
      const { swaps } = build(blocked, tx);
      const error = await swaps.apply(body(blocked, [[first!, elsewhere], [elsewhere, first!]]), user).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: SWAP_SPLITS_PARALLEL, lessonIds: [second.id] });
      expect(written).toHaveLength(0);
    });
  });

  it('is a 409 SWAP_LOCKED for a locked lesson that was not the picked one, and lets the picked one be locked', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
    const request = {
      lessonId: lesson.id,
      moves: swap.moves.map((move) => ({
        lessonId: move.lessonId,
        from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
        to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
      })),
    };
    const lockedPartner = makeWorld({ seed: 7 });
    lockedPartner.data.lessons = lockedPartner.data.lessons.map((l) => (l.id === partnerId ? { ...l, isLocked: true } : l));
    const partner = applyTx(lockedPartner);
    await expect(build(lockedPartner, partner.tx).swaps.apply(request, user)).rejects.toMatchObject({ response: { code: SWAP_LOCKED } });
    expect(partner.written).toHaveLength(0);

    const lockedPicked = makeWorld({ seed: 7 });
    lockedPicked.data.lessons = lockedPicked.data.lessons.map((l) => (l.id === lesson.id ? { ...l, isLocked: true } : l));
    const picked = applyTx(lockedPicked);
    await expect(build(lockedPicked, picked.tx).swaps.apply(request, user)).resolves.toMatchObject({ versionId: 'version-1' });
    expect(picked.written).toHaveLength(2);
  });

  it('is a 409 SWAP_BREAKS_BOARD_RULE when a lesson would land outside its stage’s ramtid', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const framed = makeWorld({ seed: 7 });
    // Nothing is taught after 08:00 + 1 h for years 7: any swap puts one outside.
    framed.data.frames = [{ min: 7, max: 9, day: null, start: 480, end: 540 }];
    const request = {
      lessonId: lesson.id,
      moves: swap.moves.map((move) => ({
        lessonId: move.lessonId,
        from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
        to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
      })),
    };
    const { tx, written } = applyTx(framed);
    const outside = swap.moves.some((move) => move.to.startMinutes !== 480);
    expect(outside).toBe(true);
    await expect(build(framed, tx).swaps.apply(request, user)).rejects.toMatchObject({ response: { code: SWAP_BREAKS_BOARD_RULE, rule: 'FRAME', params: { rule: 'FRAME' } } });
    expect(written).toHaveLength(0);
  });
});

// L2e: a förläggning is held at an apply as the preview and the search hold it. A proposal they offered in a room the school shares, or over a lov, goes through.
describe('SwapsService.apply and the förläggningar (L2e): the week is read as the search reads it', () => {
  beforeEach(() => (propagateTemplateChange as jest.Mock).mockClear());
  afterEach(() => jest.restoreAllMocks());

  /** A proposed swap of a lesson in a room, and a förläggning that stands where the move lands: in its room, or with its teacher. */
  async function besideARow(shares: 'ROOM' | 'TEACHER') {
    const world = makeWorld({ seed: 7 });
    const { lesson, swap } = await aGoodSwap(world);
    const move = swap.moves.find((entry) => entry.lessonId === lesson.id)!;
    const roomId = move.room?.to ?? lesson.roomId!;
    expect(shares === 'ROOM' ? roomId : lesson.teacherId).toBeTruthy();
    world.data.placementLocks = [
      {
        id: 'row:post:0',
        dayOfWeek: move.to.dayOfWeek,
        startMinutes: move.to.startMinutes,
        endMinutes: move.to.endMinutes,
        groupIds: ['another-class'],
        subjectId: 'another-subject',
        subjectName: 'Idrott',
        groupName: 'C9',
        postId: 'post',
        ...(shares === 'ROOM' ? { roomId } : { teacherId: lesson.teacherId! }),
      },
    ];
    const request = {
      lessonId: lesson.id,
      moves: swap.moves.map((entry) => ({
        lessonId: entry.lessonId,
        from: { dayOfWeek: entry.from.dayOfWeek, startTime: clockOf(entry.from.startMinutes), endTime: clockOf(entry.from.endMinutes) },
        to: { dayOfWeek: entry.to.dayOfWeek, startTime: clockOf(entry.to.startMinutes), endTime: clockOf(entry.to.endMinutes) },
        ...(entry.room ? { room: { from: entry.room.from, to: entry.room.to } } : {}),
      })),
    };
    return { world, request, roomId };
  }

  const facts = (over: { sharedRooms?: ReadonlySet<string>; closedWeeks?: { from: string; to: string; mondays: ReadonlySet<string> } } = {}) =>
    jest.spyOn(PossibleTimesService.prototype, 'worldFactsOf').mockResolvedValue({ closedWeeks: over.closedWeeks ?? null, sharedRooms: over.sharedRooms ?? new Set<string>() });

  it('lets a proposal through into a room the school shares, though a förläggning is there: the seats are not the prune’s to count', async () => {
    const { world, request, roomId } = await besideARow('ROOM');
    const read = facts({ sharedRooms: new Set([roomId]) });
    await expect(build(world, applyTx(world).tx).swaps.apply(request, user)).resolves.toMatchObject({ versionId: 'version-1' });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('refuses the same move where the room is one lesson’s at a time', async () => {
    const { world, request } = await besideARow('ROOM');
    facts();
    await expect(build(world, applyTx(world).tx).swaps.apply(request, user)).rejects.toMatchObject({ response: { code: SWAP_BREAKS_BOARD_RULE, rule: 'PLACEMENT' } });
  });

  it('lets a proposal through onto a förläggning it meets only in a week of lov, and refuses it in a week with school', async () => {
    const { world, request } = await besideARow('TEACHER');
    facts({ closedWeeks: { from: '2095-08-15', to: '2095-08-19', mondays: new Set(['2095-08-15']) } });
    await expect(build(world, applyTx(world).tx).swaps.apply(request, user)).resolves.toMatchObject({ versionId: 'version-1' });
    jest.restoreAllMocks();
    facts();
    await expect(build(world, applyTx(world).tx).swaps.apply(request, user)).rejects.toMatchObject({ response: { code: SWAP_BREAKS_BOARD_RULE, rule: 'PLACEMENT' } });
  });

  it('tells a Byt plats of the shared room a förläggning fills, as the judge says it, and asks the judge only where a move lands in one', async () => {
    const { world, request, roomId } = await besideARow('ROOM');
    const own = { ...request, alsoPicked: request.moves.map((move) => move.lessonId).filter((id) => id !== request.lessonId) };
    const said = { code: 'LESSON_ON_PLACEMENT', params: { resource: 'ROOM', postId: 'post', day: 1, start: '08:00' } };
    const judge = jest.spyOn(lessonJudge, 'judgeLessons').mockImplementation(async (_tx, _masters, _world, items) => items.map(() => ({ refusals: [], exempted: [], lunchByDay: [], dayRules: [said] })) as never);
    facts({ sharedRooms: new Set([roomId]) });
    const shared = await build(world, applyTx(world).tx).swaps.apply(own, user);
    expect(shared.warnings?.filter((warning) => warning.code === 'LESSON_ON_PLACEMENT')).toEqual([said]);
    expect(judge).toHaveBeenCalledTimes(1);

    // The same pair where no room is shared: the board's own reading says the row, and the judge is not asked.
    judge.mockClear();
    jest.spyOn(PossibleTimesService.prototype, 'worldFactsOf').mockResolvedValue({ closedWeeks: null, sharedRooms: new Set<string>() });
    const plain = await build(world, applyTx(world).tx).swaps.apply(own, user);
    expect(plain.warnings?.filter((warning) => warning.code === 'LESSON_ON_PLACEMENT')).toHaveLength(1);
    expect(judge).not.toHaveBeenCalled();
  });

  it('reads nothing beside the snapshot for a year with no förläggning', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, swap } = await aGoodSwap(world);
    const read = facts();
    await build(world, applyTx(world).tx).swaps.apply(
      {
        lessonId: lesson.id,
        moves: swap.moves.map((entry) => ({
          lessonId: entry.lessonId,
          from: { dayOfWeek: entry.from.dayOfWeek, startTime: clockOf(entry.from.startMinutes), endTime: clockOf(entry.from.endMinutes) },
          to: { dayOfWeek: entry.to.dayOfWeek, startTime: clockOf(entry.to.startMinutes), endTime: clockOf(entry.to.endMinutes) },
          ...(entry.room ? { room: { from: entry.room.from, to: entry.room.to } } : {}),
        })),
      },
      user,
    );
    expect(read).not.toHaveBeenCalled();
  });
});

describe('SwapsService.apply locks what it moves (E4, låset vid flytt)', () => {
  const clock = (lesson: Pick<SwapLesson, 'startMinutes' | 'endMinutes'>) => ({ startTime: clockOf(lesson.startMinutes), endTime: clockOf(lesson.endMinutes) });
  const requestOf = (lessonId: string, moves: ReadonlyArray<{ lessonId: string; from: SwapLesson | { dayOfWeek: number; startMinutes: number; endMinutes: number }; to: { dayOfWeek: number; startMinutes: number; endMinutes: number } }>) => ({
    lessonId,
    moves: moves.map((move) => ({
      lessonId: move.lessonId,
      from: { dayOfWeek: move.from.dayOfWeek, ...clock(move.from) },
      to: { dayOfWeek: move.to.dayOfWeek, ...clock(move.to) },
    })),
  });

  beforeEach(() => (propagateTemplateChange as jest.Mock).mockClear());

  it('locks every lesson the swap moves, in the same write, and says so in the answer and the log: next Generera keeps the pair where the hand put it', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, swap } = await aGoodSwap(world);
    const { tx, written, changeLog } = applyTx(world);
    const result = await build(world, tx).swaps.apply(requestOf(lesson.id, swap.moves), user);
    expect(written).toHaveLength(2);
    for (const entry of written) expect(entry.data).toMatchObject({ isLocked: true });
    expect(result.lockedByMove).toBe(true);
    expect([...result.lockedLessonIds].sort()).toEqual(swap.moves.map((move) => move.lessonId).sort());
    expect(result.lessons.every((moved) => moved.isLocked)).toBe(true);
    // The log is read once for the moved lessons, whether or not anything of them is locked (a lock taken back, a lock lifted by hand): one statement, not one for each lesson.
    expect(tx.scheduleChangeLog.findMany).toHaveBeenCalledTimes(1);
    for (const row of changeLog) {
      expect((row['before'] as Record<string, unknown>)['isLocked']).toBe(false);
      expect((row['after'] as Record<string, unknown>)['isLocked']).toBe(true);
    }
  });

  it('does not call a lock the lesson already had the move\'s: a locked picked lesson stays locked and is left out of lockedLessonIds', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, swap } = await aGoodSwap(world);
    const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
    world.data.lessons = world.data.lessons.map((l) => (l.id === lesson.id ? { ...l, isLocked: true } : l));
    const { tx, written } = applyTx(world);
    const result = await build(world, tx).swaps.apply(requestOf(lesson.id, swap.moves), user);
    expect(result.lockedLessonIds).toEqual([partnerId]);
    expect(result.lockedByMove).toBe(true);
    expect(written.find((entry) => entry.where['id'] === lesson.id)!.data).not.toHaveProperty('isLocked');
    expect(written.find((entry) => entry.where['id'] === partnerId)!.data).toMatchObject({ isLocked: true });
  });

  describe('Ångra: the same moves reversed take the lock off what the swap locked', () => {
    /** The world as the swap left it: the moved lessons where they went, and locked. */
    async function afterTheSwap() {
      const world = makeWorld({ seed: 7 });
      const { lesson, swap } = await aGoodSwap(world);
      const original = makeWorld({ seed: 7 });
      const moved = new Map(swap.moves.map((move) => [move.lessonId, move]));
      const now = original.data.lessons.map((l) => {
        const move = moved.get(l.id);
        return move ? { ...l, dayOfWeek: move.to.dayOfWeek, startMinutes: move.to.startMinutes, endMinutes: move.to.endMinutes, isLocked: true } : l;
      });
      const logOf = (lessonId: string): Record<string, unknown> | null => {
        const move = moved.get(lessonId);
        if (!move) return null;
        const at = (slot: { dayOfWeek: number; startMinutes: number; endMinutes: number }, isLocked: boolean) => ({ dayOfWeek: slot.dayOfWeek, ...clock(slot), isLocked });
        return { action: 'UPDATE', before: at(move.from, false), after: at(move.to, true) };
      };
      return { world: original, now, swap, lesson, logOf, moved };
    }

    it('moves the locked partner back and unlocks it, and the picked lesson too: nothing is refused as SWAP_LOCKED', async () => {
      const { world, now, swap, lesson, logOf } = await afterTheSwap();
      world.data.lessons = now;
      const { tx, written } = applyTx(world, () => now, new Set(), new Map(), logOf);
      const undo = swap.moves.map((move) => ({ lessonId: move.lessonId, from: move.to, to: move.from }));
      const result = await build(world, tx).swaps.apply(requestOf(lesson.id, undo), user);
      expect(written).toHaveLength(2);
      for (const entry of written) expect(entry.data).toMatchObject({ isLocked: false });
      // The lessons' own latest rows, newest first, are what is asked for: in one statement for both.
      expect(tx.scheduleChangeLog.findMany).toHaveBeenCalledTimes(1);
      expect(tx.scheduleChangeLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { masterLessonId: { in: swap.moves.map((move) => move.lessonId) } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
      );
      expect(result.lockedLessonIds).toEqual([]);
      expect(result).not.toHaveProperty('lockedByMove');
      expect(result.lessons.every((moved) => !moved.isLocked)).toBe(true);
    });

    it('takes the lock off a partner whose room was edited after the swap: a change that keeps the lock and the place does not hide the swap behind it (g505 L-2)', async () => {
      const { world, now, swap, lesson, logOf } = await afterTheSwap();
      world.data.lessons = now;
      const undo = swap.moves.map((move) => ({ lessonId: move.lessonId, from: move.to, to: move.from }));
      const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
      const lastLog = (lessonId: string) => {
        const row = logOf(lessonId);
        // The partner's latest change is a new room: locked before and after, at the hours the swap put it at.
        return row && lessonId === partnerId ? [{ action: 'UPDATE', before: row['after'], after: row['after'] }, row] : row;
      };
      const { tx, written } = applyTx(world, () => now, new Set(), new Map(), lastLog);
      const result = await build(world, tx).swaps.apply(requestOf(lesson.id, undo), user);
      expect(written).toHaveLength(2);
      for (const entry of written) expect(entry.data).toMatchObject({ isLocked: false });
      expect(result.lockedLessonIds).toEqual([]);
    });

    it('finds the swap of a partner whose log the busiest lesson of the request has not used up: the statement is cut off at the rows of all the lessons together, and a lesson with fewer rows is read on its own', async () => {
      const { world, now, swap, lesson, logOf } = await afterTheSwap();
      world.data.lessons = now;
      const undo = swap.moves.map((move) => ({ lessonId: move.lessonId, from: move.to, to: move.from }));
      const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
      // The picked lesson has been edited more often than the walk reads, and the room only: its own undo is let through only for the lock, so it is the one unlocked by hand.
      const lastLog = (lessonId: string) => {
        const row = logOf(lessonId);
        if (row && lessonId === lesson.id) return [...Array.from({ length: 30 }, () => ({ action: 'UPDATE', before: row['after'], after: row['after'] })), row];
        return row;
      };
      const { tx, written } = applyTx(world, () => now, new Set(), new Map(), lastLog);
      await build(world, tx).swaps.apply(requestOf(lesson.id, undo), user);
      expect(written.find((entry) => entry.where['id'] === partnerId)!.data).toMatchObject({ isLocked: false });
      // One statement for both lessons, cut off, and one more for the lesson it left with fewer rows than the walk reads.
      expect(tx.scheduleChangeLog.findMany).toHaveBeenCalledTimes(2);
    });

    describe('a partner that was unlocked by hand after the swap (g505 L-1)', () => {
      it('stays unlocked when the swap is taken back: moving a lesson locks it, and the undo must not undo the hand\'s decision', async () => {
        const { world, now, swap, lesson, logOf } = await afterTheSwap();
        const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
        const stands = now.map((l) => (l.id === partnerId ? { ...l, isLocked: false } : l));
        world.data.lessons = stands;
        const undo = swap.moves.map((move) => ({ lessonId: move.lessonId, from: move.to, to: move.from }));
        const lastLog = (lessonId: string) => {
          const row = logOf(lessonId);
          // The partner's latest change unlocks it where the swap put it.
          return row && lessonId === partnerId ? [{ action: 'UPDATE', before: row['after'], after: { ...(row['after'] as object), isLocked: false } }, row] : row;
        };
        const { tx, written } = applyTx(world, () => stands, new Set(), new Map(), lastLog);
        const result = await build(world, tx).swaps.apply(requestOf(lesson.id, undo), user);
        expect(written).toHaveLength(2);
        expect(written.find((entry) => entry.where['id'] === partnerId)!.data).not.toHaveProperty('isLocked');
        expect(written.find((entry) => entry.where['id'] === lesson.id)!.data).toMatchObject({ isLocked: false });
        expect(result.lockedLessonIds).toEqual([]);
        expect(result).not.toHaveProperty('lockedByMove');
      });

      it('is locked as any lesson a move is moved is when the log shows no swap lock before the hand\'s unlock', async () => {
        const { world, now, swap, lesson, logOf } = await afterTheSwap();
        const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
        const stands = now.map((l) => (l.id === partnerId ? { ...l, isLocked: false } : l));
        world.data.lessons = stands;
        const undo = swap.moves.map((move) => ({ lessonId: move.lessonId, from: move.to, to: move.from }));
        // The partner's log holds the unlock alone: nothing says that a swap locked it first.
        const lastLog = (lessonId: string) => {
          const row = logOf(lessonId);
          return row && lessonId === partnerId ? [{ action: 'UPDATE', before: row['after'], after: { ...(row['after'] as object), isLocked: false } }] : row;
        };
        const { tx, written } = applyTx(world, () => stands, new Set(), new Map(), lastLog);
        const result = await build(world, tx).swaps.apply(requestOf(lesson.id, undo), user);
        expect(written.find((entry) => entry.where['id'] === partnerId)!.data).toMatchObject({ isLocked: true });
        expect(result.lockedLessonIds).toEqual([partnerId]);
      });
    });

    it('does not take a lock off when the last thing done to the lesson was not the move that locked it (a hand lock later, or none logged): the partner is still SWAP_LOCKED', async () => {
      const { world, now, swap, lesson, logOf } = await afterTheSwap();
      world.data.lessons = now;
      const undo = swap.moves.map((move) => ({ lessonId: move.lessonId, from: move.to, to: move.from }));
      const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
      for (const lastLog of [
        () => null,
        // Locked by hand after the move: the log's last row was already locked before it.
        (lessonId: string) => {
          const row = logOf(lessonId);
          return row ? { ...row, before: { ...(row['before'] as object), isLocked: true } } : null;
        },
        // The last row left the lesson somewhere else than where this request finds it.
        (lessonId: string) => {
          const row = logOf(lessonId);
          return row ? { ...row, before: { ...(row['before'] as object), startTime: '23:00', endTime: '23:45' } } : null;
        },
        // The last row put the lesson somewhere else than where it stands now: it has been moved since.
        (lessonId: string) => {
          const row = logOf(lessonId);
          return row ? { ...row, after: { ...(row['after'] as object), startTime: '23:00', endTime: '23:45' } } : null;
        },
        // The last row left the lesson unlocked (it was locked by something the log does not show).
        (lessonId: string) => {
          const row = logOf(lessonId);
          return row ? { ...row, after: { ...(row['after'] as object), isLocked: false } } : null;
        },
        // The last row is not an update of the lesson's lock and place at all.
        (lessonId: string) => {
          const row = logOf(lessonId);
          return row ? { ...row, action: 'DELETE' } : null;
        },
        // The last row says nothing of whether the lesson was locked before.
        (lessonId: string) => {
          const row = logOf(lessonId);
          return row ? { ...row, before: { dayOfWeek: (row['before'] as { dayOfWeek: number }).dayOfWeek } } : null;
        },
      ]) {
        const { tx, written } = applyTx(world, () => now, new Set(), new Map(), lastLog);
        await expect(build(world, tx).swaps.apply(requestOf(lesson.id, undo), user)).rejects.toMatchObject({ response: { code: SWAP_LOCKED, lessonIds: [partnerId] } });
        expect(written).toHaveLength(0);
      }
    });
  });
});

describe('SwapsService.apply does not lock one card of a parallel block (g505, M-1)', () => {
  beforeEach(() => (propagateTemplateChange as jest.Mock).mockClear());

  const lessonAt = (n: number, group: string, subject: string, teacher: string, room: string, day: number, startMinutes: number): SwapLesson => ({
    id: `00000000-0000-4000-8000-${String(900 + n).padStart(12, '0')}`,
    subjectId: subject,
    subjectName: `Ämne ${subject}`,
    studentGroupId: group,
    groupName: group.toUpperCase(),
    teacherId: teacher,
    coTeacherId: null,
    roomId: room,
    dayOfWeek: day,
    startMinutes,
    endMinutes: startMinutes + 60,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isLocked: false,
    isGenerated: true,
    extraGroupIds: [],
    studentIds: [],
  });
  const post = (lesson: SwapLesson, blockId: string | null) => ({
    studentGroupId: lesson.studentGroupId,
    subjectId: lesson.subjectId,
    blockId,
    minutesBefore: 0,
    minutesAfter: 0,
    distribution: { maxLessonsPerDay: null, minDaysBetween: null },
  });

  /** A block of two members with a card on Monday 08:00 (first, second) and, when asked, a second card on Wednesday 10:00; a plain lesson on Tuesday 08:00 to change places with. */
  function blockedWorld(otherCard: boolean) {
    const world = makeWorld({ seed: 7 });
    const first = lessonAt(1, 'c1', 's1', 't1', 'r1', 1, 480);
    const second = lessonAt(2, 'c2', 's2', 't2', 'r2', 1, 480);
    const plain = lessonAt(3, 'c3', 's3', 't3', 'r3', 2, 480);
    const first2 = lessonAt(4, 'c1', 's1', 't1', 'r1', 3, 600);
    const second2 = lessonAt(5, 'c2', 's2', 't2', 'r2', 3, 600);
    world.data.lessons = otherCard ? [first, second, plain, first2, second2] : [first, second, plain];
    world.data.posts = [post(first, 'block-1'), post(second, 'block-1'), post(plain, null)];
    world.data.blocks = [{ id: 'block-1', sameTimesAsBlockId: null }];
    return { world, first, second, plain };
  }

  const requestOf = (lessonId: string, moves: Array<{ lessonId: string; from: SwapLesson; to: SwapLesson }>) => ({
    lessonId,
    moves: moves.map((move) => ({
      lessonId: move.lessonId,
      from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
      to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
    })),
  });
  const swapOf = (first: SwapLesson, second: SwapLesson, plain: SwapLesson) =>
    requestOf(first.id, [
      { lessonId: first.id, from: first, to: plain },
      { lessonId: second.id, from: second, to: plain },
      { lessonId: plain.id, from: plain, to: first },
    ]);

  it('moves the card and leaves its lessons unlocked when the block has another card that stays: Generera would refuse a partly locked block', async () => {
    const { world, first, second, plain } = blockedWorld(true);
    const { tx, written } = applyTx(world);
    const result = await build(world, tx).swaps.apply(swapOf(first, second, plain), user);
    const ofCard = written.filter((entry) => [first.id, second.id].includes(entry.where['id'] as string));
    expect(ofCard).toHaveLength(2);
    for (const entry of ofCard) expect(entry.data).not.toHaveProperty('isLocked');
    expect(result.lockedLessonIds).toEqual([plain.id]);
    // What is not the block's is locked as before.
    expect(written.find((entry) => entry.where['id'] === plain.id)!.data).toMatchObject({ isLocked: true });
  });

  it('locks the card when it is all the block has', async () => {
    const { world, first, second, plain } = blockedWorld(false);
    const { tx, written } = applyTx(world);
    const result = await build(world, tx).swaps.apply(swapOf(first, second, plain), user);
    expect(written).toHaveLength(3);
    for (const entry of written) expect(entry.data).toMatchObject({ isLocked: true });
    expect([...result.lockedLessonIds].sort()).toEqual([first.id, second.id, plain.id].sort());
  });
});

describe('SwapsService.apply: the staff room is told after the commit, with the lessons that moved (g465 L-3)', () => {
  const world = makeWorld({ seed: 7 });
  const requestOf = (lessonId: string, moves: readonly SwapMove[]) => ({
    lessonId,
    moves: moves.map((move) => ({
      lessonId: move.lessonId,
      from: { dayOfWeek: move.from.dayOfWeek, startTime: clockOf(move.from.startMinutes), endTime: clockOf(move.from.endMinutes) },
      to: { dayOfWeek: move.to.dayOfWeek, startTime: clockOf(move.to.startMinutes), endTime: clockOf(move.to.endMinutes) },
    })),
  });

  beforeEach(() => {
    (propagateTemplateChange as jest.Mock).mockClear();
    directReach.facts = [];
  });

  it('says it once, when the transaction has committed, and says which lessons', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const { swaps, realtime, seen } = build(world, applyTx(world).tx);
    await swaps.apply(requestOf(lesson.id, swap.moves), user);
    expect(seen.hooksRegistered).toBe(1);
    expect(seen.sentAfterCommit).toBe(true);
    expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
    expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL, { lessonIds: swap.moves.map((move) => move.lessonId).sort() });
  });

  it('says nothing for a swap that rolled back after the point where it used to be said', async () => {
    // The notice to the class comes after the old announcement: a failing one rolled the swap back, and the page had been told it moved.
    const { lesson, swap } = await aGoodSwap(world);
    const { swaps, realtime, notifications } = build(world, applyTx(world).tx);
    notifications.notifyUsers.mockRejectedValueOnce(new Error('the notice failed'));
    await expect(swaps.apply(requestOf(lesson.id, swap.moves), user)).rejects.toThrow('the notice failed');
    expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
  });

  it('says it to the admins alone, and with the lessons, for a draft', async () => {
    const { lesson, swap } = await aGoodSwap(world);
    const drafted = applyTx(world);
    drafted.tx.$queryRaw.mockResolvedValue([{ mode: 'DRAFT' }]);
    const { swaps, realtime } = build(world, drafted.tx);
    await swaps.apply(requestOf(lesson.id, swap.moves), user);
    expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL, { draft: true, lessonIds: swap.moves.map((move) => move.lessonId).sort() });
  });
});

describe('SwapsService.apply: a swap of two marked lessons, and the moves that make room for a lesson that stands nowhere (E5a)', () => {
  const clock = (slot: { startMinutes: number; endMinutes: number }) => ({ startTime: clockOf(slot.startMinutes), endTime: clockOf(slot.endMinutes) });
  const moveOf = (lesson: SwapLesson, to: { dayOfWeek: number; startMinutes: number; endMinutes: number }) => ({
    lessonId: lesson.id,
    from: { dayOfWeek: lesson.dayOfWeek, ...clock(lesson) },
    to: { dayOfWeek: to.dayOfWeek, ...clock(to) },
  });
  beforeEach(() => {
    (propagateTemplateChange as jest.Mock).mockClear();
    directReach.facts = [];
  });

  it('lets two lessons the schemaläggare marked be locked, which only the picked one may be on a swap that was found for them', async () => {
    const lockedBoth = makeWorld({ seed: 7 });
    const { lesson, swap } = await aGoodSwap(makeWorld({ seed: 7 }));
    const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
    lockedBoth.data.lessons = lockedBoth.data.lessons.map((l) => (l.id === partnerId || l.id === lesson.id ? { ...l, isLocked: true } : l));
    const request = {
      lessonId: lesson.id,
      moves: swap.moves.map((move) => ({
        lessonId: move.lessonId,
        from: { dayOfWeek: move.from.dayOfWeek, ...clock(move.from) },
        to: { dayOfWeek: move.to.dayOfWeek, ...clock(move.to) },
      })),
    };
    // Without the other named, the locked partner is an automat's move: refused.
    await expect(build(lockedBoth, applyTx(lockedBoth).tx).swaps.apply(request, user)).rejects.toMatchObject({ response: { code: SWAP_LOCKED } });
    // Named, it is the person's own, as a PATCH of it would be.
    const { tx, written } = applyTx(lockedBoth);
    const result = await build(lockedBoth, tx).swaps.apply({ ...request, alsoPicked: [partnerId] }, user);
    expect(written.map((entry) => entry.where['id']).sort()).toEqual([lesson.id, partnerId].sort());
    expect(result.undo).toHaveLength(2);
  });

  it('asks the lunch rule as of the person’s own change only for a pair of marked lessons, and as of a proposal otherwise (L1)', async () => {
    const { lesson, swap } = await aGoodSwap(makeWorld({ seed: 7 }));
    const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
    const request = {
      lessonId: lesson.id,
      moves: swap.moves.map((move) => ({ lessonId: move.lessonId, from: { dayOfWeek: move.from.dayOfWeek, ...clock(move.from) }, to: { dayOfWeek: move.to.dayOfWeek, ...clock(move.to) } })),
    };
    const asked = jest.spyOn(SwapContext.prototype, 'boardVerdict');
    try {
      const world = makeWorld({ seed: 7 });
      await build(world, applyTx(world).tx).swaps.apply({ ...request, alsoPicked: [partnerId] }, user);
      expect(asked.mock.calls.map((call) => call[1])).toEqual([true]);
      asked.mockClear();
      await build(world, applyTx(world).tx).swaps.apply(request, user);
      expect(asked.mock.calls.map((call) => call[1])).toEqual([false]);
      // Naming a second lesson is not enough (g784 LÅG 7): the partner goes somewhere else than to the picked one's start, so the set is no swap of the two and is judged as a proposal.
      asked.mockClear();
      const elsewhere = {
        ...request,
        moves: request.moves.map((move) => (move.lessonId === partnerId ? { ...move, to: { dayOfWeek: move.to.dayOfWeek === 5 ? 4 : 5, startTime: move.to.startTime, endTime: move.to.endTime } } : move)),
      };
      await build(world, applyTx(world).tx)
        .swaps.apply({ ...elsewhere, alsoPicked: [partnerId] }, user)
        .catch(() => undefined);
      expect(asked.mock.calls.map((call) => call[1])).toEqual([false]);
      // The moves that make room for a brick are the machine's, whatever a request says was picked (g784 LÅG 10, W03).
      asked.mockClear();
      await build(world, applyTx(world).tx)
        .swaps.apply({ ...request, alsoPicked: [partnerId], forBrick: true }, user)
        .catch(() => undefined);
      expect(asked.mock.calls.map((call) => call[1])).toEqual([false]);
    } finally {
      asked.mockRestore();
    }
  });

  it('is a swap of two only as each takes the other’s start, with no third lesson and no other room', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, swap } = await aGoodSwap(world);
    const partnerId = swap.moves.find((move) => move.lessonId !== lesson.id)!.lessonId;
    const { unitOf } = new SwapContext(world.data);
    const moves = [...movesOfUnit(unitOf.get(lesson.id)!, unitOf.get(partnerId)!.slot), ...movesOfUnit(unitOf.get(partnerId)!, unitOf.get(lesson.id)!.slot)];
    expect(isSwapOfTwo(unitOf, moves, lesson.id, partnerId)).toBe(true);
    expect(isSwapOfTwo(unitOf, moves, partnerId, lesson.id)).toBe(true);
    const third = world.data.lessons.find((l) => l.id !== lesson.id && l.id !== partnerId)!;
    const stays = { dayOfWeek: third.dayOfWeek, startMinutes: third.startMinutes, endMinutes: third.endMinutes };
    expect(isSwapOfTwo(unitOf, [...moves, { lessonId: third.id, from: stays, to: stays }], lesson.id, partnerId)).toBe(false);
    expect(isSwapOfTwo(unitOf, moves.slice(1), lesson.id, partnerId)).toBe(false);
    expect(isSwapOfTwo(unitOf, moves.map((move) => (move.lessonId === partnerId ? { ...move, room: { from: 'a', to: 'b' } } : move)), lesson.id, partnerId)).toBe(false);
    expect(isSwapOfTwo(unitOf, moves.map((move) => (move.lessonId === partnerId ? { ...move, to: { ...move.to, startMinutes: move.to.startMinutes + 5 } } : move)), lesson.id, partnerId)).toBe(false);
    expect(isSwapOfTwo(unitOf, moves, lesson.id, lesson.id)).toBe(false);
    expect(isSwapOfTwo(unitOf, moves, lesson.id, 'no-such-lesson')).toBe(false);
  });

  it('refuses a named lesson that is not among the moves, before anything is read', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, swap } = await aGoodSwap(world);
    const { tx } = applyTx(world);
    const request = {
      lessonId: lesson.id,
      alsoPicked: [world.data.lessons.find((l) => !swap.moves.some((move) => move.lessonId === l.id))!.id],
      moves: swap.moves.map((move) => ({ lessonId: move.lessonId, from: { dayOfWeek: move.from.dayOfWeek, ...clock(move.from) }, to: { dayOfWeek: move.to.dayOfWeek, ...clock(move.to) } })),
    };
    await expect(build(world, tx).swaps.apply(request, user)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
  });

  it('takes one move as a proposal: for a lesson that stands nowhere (forBrick), and for the picked lesson alone, which needs no one else to go (g514 L-4)', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const to = { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 };
    const { tx, written } = applyTx(world);
    const single = { forBrick: true, moves: [moveOf(mover, to)] };
    const result = await build(world, tx).swaps.apply(single as never, user);
    expect(written).toHaveLength(1);
    expect(result.lockedLessonIds).toEqual([mover.id]);
    // The picked lesson alone, named: the answer a free time gets from Gör plats (one unit, nothing in the way) can be laid by this route too, and a
    // lesson that is locked may be moved so, because the person picked it.
    const alone = applyTx(world);
    const moved = await build(world, alone.tx).swaps.apply({ lessonId: mover.id, moves: single.moves } as never, user);
    expect(alone.written).toHaveLength(1);
    expect(moved.undo).toEqual([{ lessonId: mover.id, from: to, to: { dayOfWeek: mover.dayOfWeek, startMinutes: mover.startMinutes, endMinutes: mover.endMinutes } }]);
    // A request that names no lesson and is not for a brick is the page's mistake, said before anything is read.
    const nameless = applyTx(world);
    await expect(build(world, nameless.tx).swaps.apply({ moves: single.moves } as never, user)).rejects.toBeInstanceOf(BadRequestException);
    expect(nameless.tx.masterLesson.findMany).not.toHaveBeenCalled();
    // And a lesson that is not the picked one is not let off the lock: the lessonId must be among the moves.
    const other = world.data.lessons[1]!;
    await expect(build(world, applyTx(world).tx).swaps.apply({ lessonId: other.id, moves: single.moves } as never, user)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('moves no locked lesson to make room: nobody chose it', async () => {
    const world = makeWorld({ seed: 7 });
    const locked = world.data.lessons[0]!;
    world.data.lessons = world.data.lessons.map((l) => (l.id === locked.id ? { ...l, isLocked: true } : l));
    const { tx, written } = applyTx(world);
    const request = { forBrick: true, moves: [moveOf(locked, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] };
    await expect(build(world, tx).swaps.apply(request as never, user)).rejects.toMatchObject({ response: { code: SWAP_LOCKED, lessonIds: [locked.id] } });
    expect(written).toHaveLength(0);
  });
});

describe('SwapsService.apply: a lesson is moved to a school day and no other (g514)', () => {
  const clock = (slot: { startMinutes: number; endMinutes: number }) => ({ startTime: clockOf(slot.startMinutes), endTime: clockOf(slot.endMinutes) });

  it.each([6, 7])('refuses a move to day %i, for one move that makes room for a brick and for a swap, and writes nothing', async (day) => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const move = {
      lessonId: mover.id,
      from: { dayOfWeek: mover.dayOfWeek, ...clock(mover) },
      to: { dayOfWeek: day, startTime: '09:00', endTime: '10:00' },
    };
    const brick = applyTx(world);
    await expect(build(world, brick.tx).swaps.apply({ forBrick: true, moves: [move] } as never, user)).rejects.toBeInstanceOf(BadRequestException);
    expect(brick.written).toHaveLength(0);
    const { lesson, swap } = await aGoodSwap(world);
    const request = {
      lessonId: lesson.id,
      moves: swap.moves.map((m, index) => ({
        lessonId: m.lessonId,
        from: { dayOfWeek: m.from.dayOfWeek, ...clock(m.from) },
        to: index === 0 ? { dayOfWeek: day, ...clock(m.to) } : { dayOfWeek: m.to.dayOfWeek, ...clock(m.to) },
      })),
    };
    const pair = applyTx(world);
    await expect(build(world, pair.tx).swaps.apply(request as never, user)).rejects.toBeInstanceOf(BadRequestException);
    expect(pair.written).toHaveLength(0);
  });

  it('still takes Friday', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const { tx, written } = applyTx(world);
    const move = { lessonId: mover.id, from: { dayOfWeek: mover.dayOfWeek, ...clock(mover) }, to: { dayOfWeek: 5, startTime: '19:00', endTime: '20:00' } };
    await build(world, tx).swaps.apply({ forBrick: true, moves: [move] } as never, user);
    expect(written).toHaveLength(1);
  });
});

describe('SwapsService.apply: a lesson that moves also changes room (E5a, Annan ledig sal)', () => {
  const clock = (slot: { startMinutes: number; endMinutes: number }) => ({ startTime: clockOf(slot.startMinutes), endTime: clockOf(slot.endMinutes) });
  /** The school's rooms: the world's five, and r6, which nothing stands in. */
  const ROOM_IDS = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];
  // A room a move gives is asked of `layRoomRefusal` (its own spec and the database probe say what a room is refused for); here it is let through unless a test says no.
  let refusal: jest.SpyInstance;
  beforeEach(() => {
    (propagateTemplateChange as jest.Mock).mockClear();
    directReach.facts = [];
    refusal = jest.spyOn(layRoom, 'layRoomRefusal').mockResolvedValue(null);
    jest.spyOn(roomLocks, 'roomLockRulesOf').mockResolvedValue([]);
  });
  afterEach(() => jest.restoreAllMocks());

  /** The tx of an apply that knows the school's rooms: the check that a room a move gives exists reads them. */
  function withRooms(world: World, lessons: () => SwapLesson[] = () => world.data.lessons, known: readonly string[] = ROOM_IDS) {
    const made = applyTx(world, lessons);
    (made.tx as { room: unknown }).room = {
      findMany: jest.fn(async ({ where }: { where: { id?: { in: string[] } } }) => (where.id ? where.id.in.filter((id) => known.includes(id)).map((id) => ({ id })) : [])),
    };
    return made;
  }

  /** A swap of two in which the picked lesson also goes into a room nothing stands in (r6): the shape of a Gör plats proposal with a room change. */
  async function aRoomChange(world: World) {
    const { lesson, swap } = await aGoodSwap(world);
    const moves = swap.moves.map((move): SwapMove => (move.lessonId === lesson.id ? { ...move, room: { from: lesson.roomId!, to: 'r6' } } : move));
    return { lesson, moves };
  }

  const requestOf = (lessonId: string, moves: readonly SwapMove[], over: Record<string, unknown> = {}) => ({
    lessonId,
    moves: moves.map((move) => ({
      lessonId: move.lessonId,
      from: { dayOfWeek: move.from.dayOfWeek, ...clock(move.from) },
      to: { dayOfWeek: move.to.dayOfWeek, ...clock(move.to) },
      ...(move.room ? { room: { from: move.room.from, to: move.room.to } } : {}),
    })),
    ...over,
  });

  it('writes the room with the day and the clock, in the same row, held to the room the page saw, and the log and the calendar follow it', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    const { tx, written, changeLog } = withRooms(world);
    const result = await build(world, tx).swaps.apply(requestOf(lesson.id, moves) as never, user);

    for (const move of moves) {
      const row = written.find((entry) => entry.where['id'] === move.lessonId)!;
      if (move.room) {
        expect(row.data['roomId']).toBe(move.room.to);
        // A lesson that has been given another room since the page saw it is not moved over it.
        expect(row.where['roomId']).toBe(move.room.from);
      } else {
        // A lesson that keeps its room is written as it always was: no room in the data, none in the guard.
        expect('roomId' in row.data).toBe(false);
        expect('roomId' in row.where).toBe(false);
      }
    }
    const changed = moves.filter((move) => move.room);
    expect(changed).toHaveLength(1);
    for (const move of changed) {
      const log = changeLog.find((entry) => entry['masterLessonId'] === move.lessonId) as { before: { roomId: string }; after: { roomId: string } };
      expect(log.before.roomId).toBe(move.room!.from);
      expect(log.after.roomId).toBe(move.room!.to);
      expect(result.lessons.find((moved) => moved.id === move.lessonId)!.roomId).toBe(move.room!.to);
      // The published calendar follows the lesson into its new room, as it follows a PATCH.
      const call = (propagateTemplateChange as jest.Mock).mock.calls.find(([, before]) => (before as { id: string }).id === move.lessonId)!;
      expect((call[1] as { roomId: string }).roomId).toBe(move.room!.from);
      expect((call[2] as { roomId: string }).roomId).toBe(move.room!.to);
    }
  });

  it('gives the undo back as the same moves reversed, the rooms too, and the undo goes through the same route and puts the room back', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    const { tx } = withRooms(world);
    const result = await build(world, tx).swaps.apply(requestOf(lesson.id, moves) as never, user);
    expect(result.undo).toEqual(moves.map((move) => ({ lessonId: move.lessonId, from: move.to, to: move.from, ...(move.room ? { room: { from: move.room.to, to: move.room.from } } : {}) })));

    // The school after the swap: the lessons where the moves put them, in the rooms they were given.
    const moved = new Map(moves.map((move) => [move.lessonId, move]));
    const later = world.data.lessons.map((l) => {
      const move = moved.get(l.id);
      return move ? { ...l, ...move.to, roomId: move.room?.to ?? l.roomId } : l;
    });
    const undone = withRooms({ ...world, data: { ...world.data, lessons: later } } as World, () => later);
    await build({ ...world, data: { ...world.data, lessons: later } } as World, undone.tx).swaps.apply(requestOf(lesson.id, result.undo) as never, user);
    for (const move of moves) {
      const row = undone.written.find((entry) => entry.where['id'] === move.lessonId)!;
      expect(row.data['dayOfWeek']).toBe(move.from.dayOfWeek);
      if (move.room) {
        expect(row.data['roomId']).toBe(move.room.from);
        expect(row.where['roomId']).toBe(move.room.to);
      }
    }
  });

  it('is SWAP_STALE when the lesson stands in another room than the page saw, and writes nothing', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    const elsewhere = world.data.lessons.map((l) => (l.id === lesson.id ? { ...l, roomId: 'r5' === l.roomId ? 'r4' : 'r5' } : l));
    const { tx, written } = withRooms(world, () => elsewhere);
    await expect(build(world, tx).swaps.apply(requestOf(lesson.id, moves) as never, user)).rejects.toMatchObject({ response: { code: SWAP_STALE } });
    expect(written).toHaveLength(0);
  });

  it('is a 400 for a room that is not the school’s, and for a change to the room the lesson is in, and writes nothing', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    const unknown = withRooms(world, undefined, ROOM_IDS.filter((id) => id !== 'r6'));
    await expect(build(world, unknown.tx).swaps.apply(requestOf(lesson.id, moves) as never, user)).rejects.toBeInstanceOf(BadRequestException);
    expect(unknown.tx.masterLesson.updateMany).not.toHaveBeenCalled();
    const same = withRooms(world);
    const nothing = moves.map((move) => (move.room ? { ...move, room: { from: move.room.from, to: move.room.from } } : move));
    await expect(build(world, same.tx).swaps.apply(requestOf(lesson.id, nothing) as never, user)).rejects.toBeInstanceOf(BadRequestException);
    expect(same.written).toHaveLength(0);
  });

  it('refuses a room the generator would not put the lesson in, 400 BOARD_ROOM_NOT_ALLOWED with the room, the reason and the lesson, before anything is written (g771 L3)', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    refusal.mockResolvedValue('YEARS');
    const refused = withRooms(world);
    await expect(build(world, refused.tx).swaps.apply(requestOf(lesson.id, moves) as never, user)).rejects.toMatchObject({
      status: 400,
      response: { code: 'BOARD_ROOM_NOT_ALLOWED', params: { roomId: 'r6', reason: 'YEARS', lessonId: lesson.id } },
    });
    expect(refused.written).toHaveLength(0);
    expect(refusal).toHaveBeenCalledWith(expect.anything(), user, expect.objectContaining({ roomId: 'r6', subjectId: lesson.subjectId, studentGroupId: lesson.studentGroupId }), []);
  });

  it('asks the room what the lesson is for: its other classes and the pupils named on it, so that a room that holds the class alone is not enough (g771b F4)', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    // A class of the school that has no lesson at the time, and a pupil: the lesson stands in a room for two classes and one more.
    const other = world.data.lessons.find((entry) => entry.studentGroupId !== lesson.studentGroupId)!.studentGroupId;
    const mutated = { ...lesson, extraGroupIds: [other], studentIds: ['pupil-1', 'pupil-2'] };
    const changed = { ...world, data: { ...world.data, lessons: world.data.lessons.map((entry) => (entry.id === lesson.id ? mutated : entry)) } } as World;
    refusal.mockResolvedValue(null);
    const fine = withRooms(changed);
    await build(changed, fine.tx).swaps.apply(requestOf(lesson.id, moves) as never, user).catch(() => undefined);
    expect(refusal).toHaveBeenCalledWith(
      expect.anything(),
      user,
      expect.objectContaining({ roomId: 'r6', studentGroupId: lesson.studentGroupId, extraGroupIds: [other], studentIds: ['pupil-1', 'pupil-2'] }),
      [],
    );
  });

  it('asks the room of a move that changes it and no other: a swap that gives no room asks nothing of one', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, swap } = await aGoodSwap(world);
    const plain = withRooms(world);
    await build(world, plain.tx).swaps.apply(requestOf(lesson.id, swap.moves) as never, user);
    expect(refusal).not.toHaveBeenCalled();
  });

  it('holds the lesson to the board’s rules in the room it is given: a room another school holds then is SWAP_BREAKS_BOARD_RULE, and the room it left is no matter', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    const given = moves.find((move) => move.room)!;
    const hold = (resourceId: string) => ({
      holdId: `h-${resourceId}`,
      kind: 'ROOM_LENT' as const,
      resourceKind: 'ROOM' as const,
      resourceId,
      dayOfWeek: given.to.dayOfWeek,
      startTime: `${clockOf(given.to.startMinutes)}:00`,
      endTime: `${clockOf(given.to.endMinutes)}:00`,
      schools: ['Södra skolan'],
    });
    const heldNew = { ...world, data: { ...world.data, holds: [hold(given.room!.to)] } } as World;
    const refused = withRooms(heldNew);
    await expect(build(heldNew, refused.tx).swaps.apply(requestOf(lesson.id, moves) as never, user)).rejects.toMatchObject({ response: { code: SWAP_BREAKS_BOARD_RULE, rule: 'OTHER_SCHOOL' } });
    expect(refused.written).toHaveLength(0);
    // The room the lesson left is held then, and it does not matter: the lesson is not there.
    const heldOld = { ...world, data: { ...world.data, holds: [hold(given.room!.from)] } } as World;
    const fine = withRooms(heldOld);
    await build(heldOld, fine.tx).swaps.apply(requestOf(lesson.id, moves) as never, user);
    expect(fine.written).toHaveLength(2);
  });

  it('holds the lesson to the clash rule in the room it is given: a room another lesson stands in then is a double booking, refused with the clash named', async () => {
    const world = makeWorld({ seed: 7 });
    const lessons = world.data.lessons;
    const overlapping = (a: SwapLesson, b: { dayOfWeek: number; startMinutes: number; endMinutes: number }) => a.dayOfWeek === b.dayOfWeek && a.startMinutes < b.endMinutes && b.startMinutes < a.endMinutes;
    // A lesson that is free on another lesson's day and clock (its teacher and class), and that other lesson's room.
    let pick: { mover: SwapLesson; inRoom: SwapLesson } | null = null;
    for (const mover of lessons) {
      for (const inRoom of lessons) {
        if (inRoom.id === mover.id || inRoom.roomId === mover.roomId || inRoom.dayOfWeek === mover.dayOfWeek) continue;
        const free = !lessons.some((other) => other.id !== mover.id && overlapping(other, inRoom) && (other.studentGroupId === mover.studentGroupId || (other.teacherId !== null && other.teacherId === mover.teacherId)));
        const ownRoomFree = !lessons.some((other) => other.id !== mover.id && other.roomId === mover.roomId && overlapping(other, inRoom));
        if (free && ownRoomFree) {
          pick = { mover, inRoom };
          break;
        }
      }
      if (pick) break;
    }
    expect(pick).not.toBeNull();
    const { mover, inRoom } = pick!;
    const move = { lessonId: mover.id, from: { dayOfWeek: mover.dayOfWeek, ...clock(mover) }, to: { dayOfWeek: inRoom.dayOfWeek, ...clock(inRoom) } };
    const refused = withRooms(world);
    await expect(build(world, refused.tx).swaps.apply({ forBrick: true, moves: [{ ...move, room: { from: mover.roomId!, to: inRoom.roomId! } }] } as never, user)).rejects.toMatchObject({
      response: { code: 'MASTER_LESSON_REFUSED' },
    });
    expect(refused.written).toHaveLength(0);
    // The same move with its own room, which is free there, goes: the room is what was refused.
    const kept = withRooms(world);
    await build(world, kept.tx).swaps.apply({ forBrick: true, moves: [move] } as never, user);
    expect(kept.written).toHaveLength(1);
  });

  it('holds the room it gives to COMMIT before it locks any row of the apply, and an apply that gives no room holds none (g524 L-2)', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    const given = withRooms(world);
    await build(world, given.tx).swaps.apply(requestOf(lesson.id, moves) as never, user);
    // A raw call is a tagged template (its strings are an array) or a Prisma.sql object.
    const textOf = (call: unknown[]) => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : String((call[0] as { sql?: string })?.sql ?? ''));
    const execs = (given.tx.$executeRaw as jest.Mock).mock;
    const lockAt = execs.calls.findIndex((call: unknown[]) => textOf(call).includes('pg_advisory_xact_lock') && call[1] === 'r6');
    expect(lockAt).toBeGreaterThanOrEqual(0);
    // Before the rows: the SELECT … FOR NO KEY UPDATE of the moved lessons is the first raw read after the year's lock.
    const rowLock = (given.tx.$queryRaw as jest.Mock).mock.calls.findIndex((call: unknown[]) => textOf(call).includes('FOR NO KEY UPDATE'));
    expect(rowLock).toBeGreaterThanOrEqual(0);
    expect(execs.invocationCallOrder[lockAt]!).toBeLessThan((given.tx.$queryRaw as jest.Mock).mock.invocationCallOrder[rowLock]!);

    // The same swap with every lesson in its own room: no lock on a room.
    const kept = withRooms(world);
    await build(world, kept.tx).swaps.apply(requestOf(lesson.id, moves.map(({ room: _room, ...rest }) => rest)) as never, user);
    const held = (kept.tx.$executeRaw as jest.Mock).mock.calls.filter((call: unknown[]) => textOf(call).includes("hashtext('swap-room')"));
    expect(held).toHaveLength(0);
  });

  it('holds the room a laid brick is put in as well, with the rooms the moves give, once each and in id order', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const made = withRooms(world);
    const layIn = jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: { id: 'laid-1' }, noRoom: false } as never);
    const move = { lessonId: mover.id, from: { dayOfWeek: mover.dayOfWeek, ...clock(mover) }, to: { dayOfWeek: 5, startTime: '19:00', endTime: '20:00' }, room: { from: mover.roomId!, to: 'r6' } };
    const lay = { academicYearId: YEAR, postId: '11111111-1111-4111-8111-111111111111', minutes: 60, teacherId: null, partKey: 'abcdef0123456789', dayOfWeek: 3, startTime: '10:00', roomId: 'r5' };
    await build(world, made.tx).swaps.apply({ forBrick: true, lay, moves: [move] } as never, user);
    const taken = (made.tx.$executeRaw as jest.Mock).mock.calls
      .filter((call: unknown[]) => (call[0] as string[]).join('?').includes("hashtext('swap-room')"))
      .map((call: unknown[]) => call[1]);
    expect(taken).toEqual(['r5', 'r6']);
    layIn.mockRestore();
  });

  it('holds the room a moved lesson stands in and keeps as well as the rooms given, asked of the lessons the apply moves (g526 L-1)', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    // The moves as the proposal made them, less the room change: every lesson keeps the room it stands in, and the database says which (the world's rooms, in id order).
    const standing = [...new Set(world.data.lessons.flatMap((l) => (moves.some((move) => move.lessonId === l.id) && l.roomId ? [l.roomId] : [])))].sort();
    expect(standing.length).toBeGreaterThan(0);
    const kept = withRooms(world);
    const queryRaw = kept.tx.$queryRaw as jest.Mock;
    const before = queryRaw.getMockImplementation()!;
    const asked: unknown[][] = [];
    queryRaw.mockImplementation(async (query?: { sql?: string; values?: unknown[] }) => {
      if (/current_setting/.test(query?.sql ?? '')) {
        asked.push(query?.values ?? []);
        return [{ previous: '0', standing }];
      }
      return before(query);
    });
    await build(world, kept.tx).swaps.apply(requestOf(lesson.id, moves.map(({ room: _room, ...rest }) => rest)) as never, user);
    const taken = (kept.tx.$executeRaw as jest.Mock).mock.calls
      .filter((call: unknown[]) => (call[0] as string[]).join('?').includes("hashtext('swap-room')"))
      .map((call: unknown[]) => call[1]);
    expect(taken).toEqual(standing);
    // The lessons it asks about are the ones the apply moves, in the order the apply names them (sorted).
    expect(asked).toEqual([[[...new Set(moves.map((move) => move.lessonId))].sort()]]);
  });

  it('is SWAP_STALE, and writes nothing, when a lesson stands in a room that was not held: another writer gave it the room between the read of the rooms and the row lock (g532)', async () => {
    const world = makeWorld({ seed: 7 });
    const { lesson, moves } = await aRoomChange(world);
    const kept = moves.map(({ room: _room, ...rest }) => rest);
    // The rooms were read as the world has them, and the rows are read after another writer gave the picked lesson another room.
    const given = world.data.lessons.map((l) => (l.id === lesson.id ? { ...l, roomId: l.roomId === 'r6' ? 'r5' : 'r6' } : l));
    const late = withRooms(world, () => given);
    const queryRaw = late.tx.$queryRaw as jest.Mock;
    const before = queryRaw.getMockImplementation()!;
    queryRaw.mockImplementation(async (query?: { sql?: string; values?: unknown[] }) =>
      /current_setting/.test(query?.sql ?? '')
        ? [{ previous: '0', standing: [...new Set(world.data.lessons.flatMap((l) => (query!.values![0] as string[]).includes(l.id) && l.roomId ? [l.roomId] : []))] }]
        : before(query),
    );
    await expect(build(world, late.tx).swaps.apply(requestOf(lesson.id, kept) as never, user)).rejects.toMatchObject({ response: { code: SWAP_STALE } });
    expect(late.written).toHaveLength(0);
    // The same request when the rooms were read as they are: it goes.
    const same = withRooms(world);
    await build(world, same.tx).swaps.apply(requestOf(lesson.id, kept) as never, user);
    expect(same.written.length).toBeGreaterThan(0);
  });
});

describe('SwapsService.apply: the brick the moves made room for is laid in the same transaction (E5a, g514 L-7)', () => {
  const clock = (slot: { startMinutes: number; endMinutes: number }) => ({ startTime: clockOf(slot.startMinutes), endTime: clockOf(slot.endMinutes) });
  const POST = '11111111-1111-4111-8111-111111111111';
  const lay = { academicYearId: YEAR, postId: POST, minutes: 60, teacherId: null, partKey: 'abcdef0123456789', dayOfWeek: 3, startTime: '10:00' };
  const moveOf = (lesson: SwapLesson, to: { dayOfWeek: number; startMinutes: number; endMinutes: number }) => ({
    lessonId: lesson.id,
    from: { dayOfWeek: lesson.dayOfWeek, ...clock(lesson) },
    to: { dayOfWeek: to.dayOfWeek, ...clock(to) },
  });
  const laidLesson = { id: 'laid-1' } as never;

  it('asks of the laid lesson too, when the moves made room for one', async () => {
    const asked = jest.spyOn(parkedClashes, 'parkedRowsWarnings').mockResolvedValue([]);
    const laying = jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: laidLesson, noRoom: false });
    try {
      const world = makeWorld({ seed: 7 });
      const [mover] = world.data.lessons as [SwapLesson];
      const parkedOne = new Set([world.data.lessons[1]!.id]);
      const request = { forBrick: true, lay, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] };
      await build(world, applyTx(world, undefined, parkedOne).tx).swaps.apply(request as never, user);
      expect(asked.mock.calls.map((call: unknown[]) => call[2])).toEqual([{ academicYearId: YEAR, movedLessonIds: [mover.id, 'laid-1'] }]);
    } finally {
      asked.mockRestore();
      laying.mockRestore();
    }
  });

  it('tells each teacher once of the moves and the laid lesson together', async () => {
    const teachers = jest.spyOn(teacherNotices, 'tellTeachers').mockResolvedValue(undefined);
    const asked = jest.spyOn(parkedClashes, 'parkedRowsWarnings').mockResolvedValue([]);
    const ofLay = { lessonId: 'laid-1', teacherIds: ['t-laid'], subjectId: 's', dayOfWeek: 3, startTime: '10:00', endTime: '11:00' };
    const laying = jest.spyOn(BoardTrayService.prototype, 'layIn').mockImplementation(async (_tx, _dto, _user, _proposal, taught) => {
      taught?.push(ofLay);
      return { lesson: laidLesson, noRoom: false };
    });
    try {
      const world = makeWorld({ seed: 7 });
      const [mover] = world.data.lessons as [SwapLesson];
      const request = { forBrick: true, lay, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] };
      await build(world, applyTx(world).tx).swaps.apply(request as never, user);
      expect(teachers).toHaveBeenCalledTimes(1);
      expect(teachers.mock.calls[0]![2].changes.map((change) => change.lessonId)).toEqual([mover.id, 'laid-1']);
    } finally {
      teachers.mockRestore();
      asked.mockRestore();
      laying.mockRestore();
    }
  });

  it('asks nothing in Utkast, where nothing is written to the calendar and the publication asks', async () => {
    const asked = jest.spyOn(parkedClashes, 'parkedRowsWarnings').mockResolvedValue([]);
    const laying = jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: laidLesson, noRoom: false });
    try {
      const world = makeWorld({ seed: 7 });
      const [mover] = world.data.lessons as [SwapLesson];
      const drafted = applyTx(world, undefined, new Set([world.data.lessons[1]!.id]));
      drafted.tx.$queryRaw.mockResolvedValue([{ mode: 'DRAFT' }]);
      const request = { forBrick: true, lay, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] };
      await build(world, drafted.tx).swaps.apply(request as never, user);
      expect(laying).toHaveBeenCalled();
      expect(asked).not.toHaveBeenCalled();
    } finally {
      asked.mockRestore();
      laying.mockRestore();
    }
  });

  it('asks for a lesson put back even when the moves themselves wrote no published row', async () => {
    const asked = jest.spyOn(parkedClashes, 'parkedRowsWarnings').mockResolvedValue([]);
    const laying = jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: laidLesson, noRoom: false });
    try {
      const world = makeWorld({ seed: 7 });
      const [mover] = world.data.lessons as [SwapLesson];
      const parkedOne = new Set([world.data.lessons[1]!.id]);
      const request = { forBrick: true, lay, propagate: false, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] };
      await build(world, applyTx(world, undefined, parkedOne).tx).swaps.apply(request as never, user);
      expect(asked).toHaveBeenCalledTimes(1);
    } finally {
      asked.mockRestore();
      laying.mockRestore();
    }
  });

  beforeEach(() => {
    (propagateTemplateChange as jest.Mock).mockClear();
    directReach.facts = [];
  });
  afterEach(() => jest.restoreAllMocks());

  it('answers what the year holds after a lay, which is what its Ångra asks the restore with; not for moves alone, and not in a run', async () => {
    jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: laidLesson, noRoom: false });
    const apply = async (withLay: boolean, run?: never) => {
      const world = makeWorld({ seed: 7 });
      const [mover] = world.data.lessons as [SwapLesson];
      const moves = [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })];
      const request = withLay ? { forBrick: true, lay, moves } : { lessonId: mover.id, moves };
      return build(world, applyTx(world).tx).swaps.apply(request as never, user, run);
    };
    await expect(apply(true)).resolves.toMatchObject({ after: 'f'.repeat(32) });
    await expect(apply(false)).resolves.not.toHaveProperty('after');
    await expect(apply(true, { frozen: new Set(), versionId: 'version-of-the-run', record: jest.fn(async () => undefined) } as never)).resolves.not.toHaveProperty('after');
  });

  it('in a run (F1) saves no version of its own, answers with the run’s, and records the moved lessons and the laid brick after the lay, in the same transaction', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const { tx, calls } = applyTx(world);
    jest.spyOn(BoardTrayService.prototype, 'layIn').mockImplementation(async () => {
      calls.push('lay');
      return { lesson: laidLesson, noRoom: false };
    });
    const record = jest.fn(async () => void calls.push('record'));
    const { swaps, snapshot } = build(world, tx);
    const request = { forBrick: true, lay, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] };
    const result = await swaps.apply(request as never, user, { frozen: new Set(), versionId: 'version-of-the-run', record });
    expect(snapshot).not.toHaveBeenCalled();
    expect(result.versionId).toBe('version-of-the-run');
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(tx, { laid: ['laid-1'], moved: [mover.id] });
    expect(calls.indexOf('lay')).toBeLessThan(calls.indexOf('record'));
  });

  it('in a run (F1), records a write of moves alone too, and fails as a whole when the record fails', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const request = { lessonId: mover.id, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] };
    const record = jest.fn(async () => undefined);
    const first = applyTx(world);
    await build(world, first.tx).swaps.apply(request as never, user, { frozen: new Set(), versionId: 'version-of-the-run', record });
    expect(record).toHaveBeenCalledWith(first.tx, { laid: [], moved: [mover.id] });
    const failure = new Error('the run could not record');
    const again = makeWorld({ seed: 7 });
    const failing = jest.fn(async () => Promise.reject(failure));
    await expect(build(again, applyTx(again).tx).swaps.apply(request as never, user, { frozen: new Set(), versionId: 'version-of-the-run', record: failing })).rejects.toBe(failure);
  });

  it('in a run, is SWAP_STALE for a move of a lesson frozen for it, and writes, lays and records nothing', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const { tx, written } = applyTx(world);
    const layIn = jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: laidLesson, noRoom: false });
    const record = jest.fn(async () => undefined);
    const request = { forBrick: true, lay, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] };
    await expect(build(world, tx).swaps.apply(request as never, user, { frozen: new Set([mover.id]), versionId: 'version-of-the-run', record })).rejects.toMatchObject({ response: { code: SWAP_STALE } });
    expect(written).toHaveLength(0);
    expect(layIn).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('in a run, enters before it writes, and what the run refuses there writes, lays and records nothing', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const { tx, written } = applyTx(world);
    const layIn = jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: laidLesson, noRoom: false });
    const record = jest.fn(async () => undefined);
    const refusal = new Error('Generera goes');
    const enter = jest.fn(async () => Promise.reject(refusal));
    const request = { forBrick: true, lay, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] };
    await expect(build(world, tx).swaps.apply(request as never, user, { frozen: new Set(), versionId: 'version-of-the-run', enter, record })).rejects.toBe(refusal);
    expect(enter).toHaveBeenCalledWith(tx);
    expect(written).toHaveLength(0);
    expect(layIn).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('writes the moves, then lays the brick through Att lägga’s own checks in the SAME transaction, and answers what was laid', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const { tx, written, calls } = applyTx(world);
    const layIn = jest.spyOn(BoardTrayService.prototype, 'layIn').mockImplementation(async (seen) => {
      calls.push('lay');
      expect(seen).toBe(tx);
      return { lesson: laidLesson, noRoom: false };
    });
    const result = await build(world, tx).swaps.apply({ forBrick: true, lay, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] } as never, user);
    expect(layIn).toHaveBeenCalledTimes(1);
    expect(layIn).toHaveBeenCalledWith(tx, lay, user, true, []);
    // After the move it made room with, so that the hand edit's judge reads the room that was made.
    expect(calls.indexOf('write')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('write')).toBeLessThan(calls.indexOf('lay'));
    expect(written).toHaveLength(1);
    expect(result.laid).toEqual({ lesson: laidLesson, noRoom: false });
    // The post is locked before the lessons' rows, the order Att lägga takes them in.
    const sql = (tx.$queryRaw.mock.calls as unknown as Array<[ReadonlyArray<string> | { sql?: string }]>).map((call) => (Array.isArray(call[0]) ? call[0].join('?') : ((call[0] as { sql?: string })?.sql ?? '')));
    expect(sql.findIndex((text) => /TeachingRequirements/.test(text))).toBeGreaterThanOrEqual(0);
    expect(sql.findIndex((text) => /TeachingRequirements/.test(text))).toBeLessThan(sql.findIndex((text) => /MasterLessons/.test(text)));
  });

  it('holds the lesson on the tray that the lay puts back with the moves’ rows, in ONE statement in id order, before the weekday’s lunch lock: the lay writes it after that lock, and a hand edit of it holds its row before it asks for the lock (g568b)', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const parked = '00000000-0000-4000-8000-0000000000f0';
    const { tx, calls } = applyTx(world);
    jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: laidLesson, noRoom: false });
    (holdLunchDays as jest.Mock).mockClear().mockImplementation(async () => void calls.push('lunch'));
    await build(world, tx).swaps.apply({ forBrick: true, lay: { ...lay, lessonId: parked }, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] } as never, user);
    const textOf = (call: unknown[]) => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : String((call[0] as { sql?: string })?.sql ?? ''));
    const holds = (tx.$queryRaw as jest.Mock).mock.calls.filter((call: unknown[]) => textOf(call).includes('FOR NO KEY UPDATE') && textOf(call).includes('"MasterLessons"'));
    expect(holds).toHaveLength(1);
    expect(holds[0]!.slice(1)).toEqual([[mover.id, parked].sort()]);
    // the lay's own weekday is held with the moves' (it is written after them, and a weekday taken later would be taken out of order)
    expect(holdLunchDays).toHaveBeenCalledWith(tx, expect.anything(), [5, lay.dayOfWeek]);
    expect(textOf(holds[0]!)).toMatch(/ORDER BY "id" FOR NO KEY UPDATE/);
    // A lay of a brick that is no lesson yet names none, and holds the moves' rows alone.
    const bare = applyTx(world);
    jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: laidLesson, noRoom: false });
    await build(world, bare.tx).swaps.apply({ forBrick: true, lay, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] } as never, user);
    const bareHolds = (bare.tx.$queryRaw as jest.Mock).mock.calls.filter((call: unknown[]) => textOf(call).includes('FOR NO KEY UPDATE') && textOf(call).includes('"MasterLessons"'));
    expect(bareHolds[0]!.slice(1)).toEqual([[mover.id]]);
  });

  it('is one transaction: a lay that is refused takes the moves back, and nothing is said of them', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const { tx } = applyTx(world);
    jest.spyOn(BoardTrayService.prototype, 'layIn').mockRejectedValue(new ConflictException({ code: 'REQUIREMENT_PLACEMENTS_STALE' }));
    const built = build(world, tx);
    await expect(built.swaps.apply({ forBrick: true, lay, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] } as never, user)).rejects.toMatchObject({ response: { code: 'REQUIREMENT_PLACEMENTS_STALE' } });
    // The refusal is thrown out of the transaction that wrote the moves (withRls rolls the whole of it back), so the announcement that waits for the commit is never made.
    expect(built.seen.committed).toBe(false);
    expect(built.realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
  });

  it('is the swap’s alone without lay (the page lays the brick itself), and lays nothing for a request that is not for a brick', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const layIn = jest.spyOn(BoardTrayService.prototype, 'layIn');
    const to = { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 };
    const plain = await build(world, applyTx(world).tx).swaps.apply({ forBrick: true, moves: [moveOf(mover, to)] } as never, user);
    expect(plain.laid).toBeUndefined();
    expect(layIn).not.toHaveBeenCalled();
    const refused = applyTx(world);
    await expect(build(world, refused.tx).swaps.apply({ lessonId: mover.id, lay, moves: [moveOf(mover, to)] } as never, user)).rejects.toBeInstanceOf(BadRequestException);
    expect(refused.tx.masterLesson.findMany).not.toHaveBeenCalled();
    expect(layIn).not.toHaveBeenCalled();
  });

  it('refuses a lay of another läsår than the moves’, before anything is written', async () => {
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const layIn = jest.spyOn(BoardTrayService.prototype, 'layIn');
    const { tx, written } = applyTx(world);
    await expect(
      build(world, tx).swaps.apply({ forBrick: true, lay: { ...lay, academicYearId: '99999999-9999-4999-8999-999999999999' }, moves: [moveOf(mover, { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 })] } as never, user),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(written).toHaveLength(0);
    expect(layIn).not.toHaveBeenCalled();
  });

  const DAYS: WeekRuleBreach = { code: 'TEACHER_DAYS', teacherId: 't-shut', worse: { kind: 'WORK_DAYS', days: 4, max: 3 } };
  const MINUTES: WeekRuleBreach = { code: 'TEACHER_DAY_MINUTES', teacherId: 't-shut', worse: { kind: 'DAILY_CAP', dayOfWeek: 5, minutes: 300, cap: 240 } };
  const SPREAD: WeekRuleBreach = { code: 'DISTRIBUTION', groupId: 'c1', subjectId: 's1', worse: { kind: 'PER_DAY', dayOfWeek: 5, count: 2, max: 1 } };
  const farAway = { dayOfWeek: 5, startMinutes: 19 * 60, endMinutes: 20 * 60 };
  /** The teachers each read of a post named. */
  const reads = (recorded: jest.SpyInstance) => recorded.mock.calls.map((call) => [call[1], [...(call[2] as Iterable<string>)]]);

  it.each([DAYS, MINUTES, SPREAD])('asks the week of the moves and the brick as one, and takes the whole write back when it was made worse ($code)', async (breach) => {
    jest.spyOn(BoardTrayService.prototype, 'layIn').mockResolvedValue({ lesson: laidLesson, noRoom: false });
    const asked = jest.spyOn(weekRules, 'weekRulesBroughtByWrite').mockResolvedValue(breach);
    const recorded = jest.spyOn(accessLog, 'recordRead').mockResolvedValue();
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const built = build(world, applyTx(world).tx);
    await expect(built.swaps.apply({ forBrick: true, lay, moves: [moveOf(mover, farAway)] } as never, user)).rejects.toMatchObject({ response: { code: SWAP_BREAKS_BOARD_RULE, params: { rule: breach.code } } });
    expect(asked.mock.calls[0]![3].map((written) => written.id)).toEqual([mover.id, 'laid-1']);
    expect([...asked.mock.calls[0]![4].keys()]).toEqual([mover.id]);
    // The number of days is the post's (HR data): a no that names it is a read, recorded beside the write that was taken back. Nothing else of the three is.
    expect(reads(recorded)).toEqual(breach.code === 'TEACHER_DAYS' ? [['EMPLOYMENT', ['t-shut']]] : []);
  });

  /** The board's count refusing everything as `breach` would: what a school whose limit a move passes answers. */
  const boardRefuses = (breach: WeekRuleBreach) =>
    jest.spyOn(SwapContext.prototype, 'weekRulesPassedBy').mockImplementation(function (this: SwapContext) {
      if (breach.code === 'TEACHER_DAYS') this.shutByDays.add(breach.teacherId);
      return breach;
    });

  it.each([DAYS, MINUTES])('records the read when the board refuses the move itself at a teacher’s days, and only at the days ($code)', async (breach) => {
    boardRefuses(breach);
    const recorded = jest.spyOn(accessLog, 'recordRead').mockResolvedValue();
    const world = makeWorld({ seed: 7 });
    const [mover] = world.data.lessons as [SwapLesson];
    const { tx, written } = applyTx(world);
    await expect(build(world, tx).swaps.apply({ forBrick: true, moves: [moveOf(mover, farAway)] } as never, user)).rejects.toMatchObject({ response: { params: { rule: breach.code } } });
    expect(written).toHaveLength(0);
    expect(reads(recorded)).toEqual(breach.code === 'TEACHER_DAYS' ? [['EMPLOYMENT', ['t-shut']]] : []);
  });

  it.each([
    ['a swap', {}],
    ['room made', { makeRoom: { dayOfWeek: 2, startTime: '08:00' } }],
  ])('records the read when the search for %s found nothing because a teacher’s days shut it', async (_what, ask) => {
    boardRefuses(DAYS);
    const recorded = jest.spyOn(accessLog, 'recordRead').mockResolvedValue();
    const world = makeWorld({ seed: 7 });
    const { tx } = applyTx(world);
    // Gör plats reads the lesson with its names, which the apply's own reads do not.
    Object.assign(tx.masterLesson, {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        const lesson = world.data.lessons.find((found) => found.id === where.id)!;
        return { ...rowOf(lesson), isLocked: false, isParked: false, fromPlacement: false, subject: { name: lesson.subjectName }, studentGroup: { name: lesson.groupName }, extraGroups: [], participants: [] };
      }),
    });
    const { swaps } = build(world, tx);
    const found: unknown[] = [];
    for (const lesson of world.data.lessons.slice(0, 6)) found.push(...(await swaps.suggest({ lessonId: lesson.id, ...ask } as never, user)).proposals);
    expect(found).toEqual([]);
    expect(reads(recorded)).toContainEqual(['EMPLOYMENT', ['t-shut']]);
  });
});


/*
 * Ångra of a proposed swap, where the week lacked a lunch break before the swap (g784). 7A's Monday window is 11:00-12:30 and the break 30 minutes. A lesson the generation laid and nobody has
 * taken over (G) fills 11:00-12:00, so the break of the week as it stands hangs on 12:00-12:30, and Generera, which would lay G again, still has one.
 */
describe('SwapsService.apply: taking a swap back is the person\'s own change, and only that (L1)', () => {
  const half = (startMinutes: number) => ({ dayOfWeek: 1, startMinutes, endMinutes: startMinutes + 30 });
  const EIGHT = half(480);
  const NINE = half(540);
  const NOON = half(720);
  const TWO = half(840);
  const lessonAt = (id: string, slot: { dayOfWeek: number; startMinutes: number; endMinutes: number }, over: Partial<SwapLesson> = {}): SwapLesson => ({
    id,
    subjectId: 's1',
    subjectName: 'Matematik',
    studentGroupId: '7A',
    groupName: '7A',
    teacherId: `t-${id}`,
    coTeacherId: null,
    roomId: null,
    ...slot,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isLocked: false,
    isGenerated: true,
    extraGroupIds: [],
    studentIds: [],
    ...over,
  });
  const logged = (slot: { startMinutes: number; endMinutes: number }, isLocked: boolean) => ({ dayOfWeek: 1, startTime: clockOf(slot.startMinutes), endTime: clockOf(slot.endMinutes), isLocked });
  const moveOf = (lessonId: string, from: { dayOfWeek: number; startMinutes: number; endMinutes: number }, to: { dayOfWeek: number; startMinutes: number; endMinutes: number }) => ({
    lessonId,
    from: { dayOfWeek: from.dayOfWeek, startTime: clockOf(from.startMinutes), endTime: clockOf(from.endMinutes) },
    to: { dayOfWeek: to.dayOfWeek, startTime: clockOf(to.startMinutes), endTime: clockOf(to.endMinutes) },
  });

  /** L stands at 08:00 where a swap put it and locked it; its log says where the swap found it. M stands at 14:00 and has no log. */
  function afterTheSwap(found: { startMinutes: number; endMinutes: number }, lockedBefore = false) {
    const lessons = [lessonAt('g', { dayOfWeek: 1, startMinutes: 660, endMinutes: 720 }), lessonAt('l', EIGHT, { isLocked: true }), lessonAt('m', TWO)];
    const world = makeWorld({ seed: 3, classes: 0, perClass: 0, teachers: 1, rooms: 1, subjects: 1 });
    world.data = {
      ...world.data,
      lessons,
      posts: [],
      blocks: [],
      frames: [],
      sittings: [],
      constraints: [],
      holds: [],
      groups: [{ id: '7A', name: '7A', kind: 'CLASS', halfOfId: null, replacesSubjectId: null, gradeLevel: 7 }],
      rosters: {
        membersByGroup: new Map([['7A', new Set(['p1'])]]),
        groupsByStudent: new Map([['p1', new Set(['7A'])]]),
        homeMembers: [{ id: 'p1', studentGroupId: '7A' }],
        homeClassOf: new Map([['p1', '7A']]),
        gradeOfGroup: new Map([['7A', 7]]),
        halfPairs: [],
        unplacedShare: new Map(),
      },
      lunch: { start: 660, end: 750, minutes: 30 },
    };
    const log = (lessonId: string) => (lessonId === 'l' ? { action: 'UPDATE', before: logged(found, lockedBefore), after: logged(EIGHT, true) } : null);
    return { world, ...applyTx(world, () => lessons, new Set(), new Map(), log) };
  }

  const lunchRefusal = { response: { code: SWAP_BREAKS_BOARD_RULE, params: { rule: 'LUNCH' } } };

  it.each([
    ['unlocked before the swap', false],
    ['locked before the swap', true],
  ])('lets a lesson go back to where the swap found it, though the week lacked the break then: %s', async (_name, lockedBefore) => {
    const { world, tx, written } = afterTheSwap(NOON, lockedBefore);
    await build(world, tx).swaps.apply({ lessonId: 'l', moves: [moveOf('l', EIGHT, NOON)] }, user);
    expect(written).toHaveLength(1);
  });

  it('refuses the same move as LUNCH when the log does not say it is the way back', async () => {
    // The swap found L at 09:00, so 12:00 is a new place for it.
    const { world, tx, written } = afterTheSwap(NINE);
    await expect(build(world, tx).swaps.apply({ lessonId: 'l', moves: [moveOf('l', EIGHT, NOON)] }, user)).rejects.toMatchObject(lunchRefusal);
    expect(written).toHaveLength(0);
  });

  it('refuses, as LUNCH, one lesson taken back beside another moved into the window: the set is a proposal', async () => {
    const { world, tx, written } = afterTheSwap(NINE);
    const moves = [moveOf('l', EIGHT, NINE), moveOf('m', TWO, NOON)];
    await expect(build(world, tx).swaps.apply({ lessonId: 'l', moves }, user)).rejects.toMatchObject(lunchRefusal);
    expect(written).toHaveLength(0);
  });
});

