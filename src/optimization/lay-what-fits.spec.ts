import { HttpException, Logger } from '@nestjs/common';
import {
  LAY_WHAT_FITS_PATH,
  LAY_WHAT_FITS_SEARCH,
  LAY_WHAT_FITS_WAIT_MS,
  askLayWhatFits,
  layWhatFitsRequest,
  type AiEngineLayResponse,
} from './lay-what-fits';
import type { OptimizationProxyService, PreparedSchedule } from './optimization-proxy.service';
import { ENGINE_UNAVAILABLE_CODE } from './run-failure';

// The school's ids, and the ids a request names them by: the anonymous ones sort the other way round.
const REQUIREMENTS = new Map([['post-a', 'anon-9'], ['post-b', 'anon-5'], ['post-c', 'anon-1']]);
const ROOMS = new Map([['room-a', 'anon-r2'], ['room-b', 'anon-r1']]);

const prepared = (overrides: Record<string, unknown> = {}): PreparedSchedule =>
  ({
    ready: true,
    requestId: 'r-1',
    academicYearId: 'year-1',
    payload: {
      requestId: 'r-1',
      academicYearId: 'year-1',
      requirements: [{ id: 'anon-1', lessonsPerWeek: 1 }, { id: 'anon-5', lessonsPerWeek: 2 }, { id: 'anon-9', lessonsPerWeek: 1 }],
      rooms: [{ id: 'anon-r1' }, { id: 'anon-r2' }],
      fixedLessons: [{ id: 'anon-fixed' }],
    },
    storedRules: null,
    anonMaps: { requirementAnonMap: REQUIREMENTS, roomAnonMap: ROOMS },
    idMaps: [REQUIREMENTS, ROOMS],
    splitLessons: { requirementIds: new Set(), realTeacher: new Map(), soleTeacher: new Map() },
    mirrors: [],
    ...overrides,
  }) as unknown as PreparedSchedule;

const lesson = (requirementId: string, roomId: string | null = 'anon-r1') => ({
  requirementId,
  roomId,
  dayOfWeek: 1 as const,
  startTime: '08:00:00',
  endTime: '09:00:00',
});

const answer = (overrides: Partial<AiEngineLayResponse> = {}): AiEngineLayResponse => ({
  requestId: 'r-1',
  approved: true,
  lessons: [lesson('anon-9'), lesson('anon-1', 'anon-r2')],
  leftOut: [{ requirementId: 'anon-5', lessons: 2 }],
  codes: [],
  rounds: 41,
  phases: 1,
  ended: 'ROUNDS',
  elapsedMs: 100,
  ...overrides,
});

const proxyThatAnswers = (response: unknown = answer()) => ({ callAiEngine: jest.fn(async () => response) });
const asProxy = (proxy: { callAiEngine: jest.Mock }) => proxy as unknown as Pick<OptimizationProxyService, 'callAiEngine'>;

describe('lay what fits', () => {
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('the request', () => {
    it("sends the posts and the rooms in the order of the school's own ids, whatever the request names them", () => {
      const request = layWhatFitsRequest(prepared());

      expect(request.requirements.map((row) => row.id)).toEqual(['anon-9', 'anon-5', 'anon-1']);
      expect(request.rooms.map((row) => row.id)).toEqual(['anon-r2', 'anon-r1']);
    });

    it('is the prepared week as it was, with how the engine is to search and how long this call waits', () => {
      const week = prepared();
      const request = layWhatFitsRequest(week);

      expect(request).toMatchObject({ requestId: 'r-1', academicYearId: 'year-1', fixedLessons: [{ id: 'anon-fixed' }] });
      expect(request.search).toEqual({ maxSeconds: 240, workers: 4, seed: 0 });
      expect(request.deadlineSeconds).toBe(LAY_WHAT_FITS_WAIT_MS / 1000);
      expect(request).not.toHaveProperty('rules');
      // The prepared week is not changed: another reader of it sends what it sent.
      expect(week.payload.requirements.map((row) => row.id)).toEqual(['anon-1', 'anon-5', 'anon-9']);
      expect(week.payload.rooms.map((row) => row.id)).toEqual(['anon-r1', 'anon-r2']);
    });

    it('is the same request for the same week, whatever its rows are named and in whatever order they were read', () => {
      /** A week of three groups and two rooms: `name` mints the request's ids, `read` is the order the database gave the rows in. */
      const week = (name: (id: string) => string, read: <T>(rows: T[]) => T[]) => {
        const map = new Map(['post-a', 'post-b', 'room-a', 'room-b', 'group-1', 'group-2', 'group-3', 'subject-1', 'constraint-1', 'constraint-2', 'lock-1', 'lock-2'].map((id) => [id, name(id)]));
        const id = (real: string) => map.get(real)!;
        return prepared({
          idMaps: [map],
          payload: {
            requirements: read([{ id: id('post-a'), lessonsPerWeek: 1, studentGroupId: id('group-1'), periods: [true, false] }, { id: id('post-b'), lessonsPerWeek: 2, studentGroupId: id('group-2') }]),
            rooms: read([{ id: id('room-a') }, { id: id('room-b') }]),
            groups: read([{ id: id('group-1'), lunchHeadcount: 20 }, { id: id('group-2'), lunchHeadcount: 20 }, { id: id('group-3'), lunchHeadcount: 0 }]),
            fixedLessons: read([
              { id: id('lock-1'), studentGroupId: id('group-3'), dayOfWeek: 1, startTime: '08:00:00', extraGroupIds: read([id('group-1'), id('group-2')]) },
              { id: id('lock-2'), studentGroupId: id('group-1'), dayOfWeek: 2, startTime: '08:00:00' },
            ]),
            constraints: read([{ id: id('constraint-1'), resourceId: id('room-a'), dayOfWeek: null }, { id: id('constraint-2'), resourceId: id('room-b'), dayOfWeek: 3 }]),
            frameTimes: read([{ minGradeLevel: 1, maxGradeLevel: 3, startTime: '08:00:00' }, { minGradeLevel: 4, maxGradeLevel: 9, startTime: '08:00:00' }]),
            groupConflicts: read([read([id('group-1'), id('group-3')]), read([id('group-2'), id('group-3')])]),
            roomPreferences: [{ id: id('constraint-1'), subjectId: id('subject-1'), roomIds: read([id('room-a'), id('room-b')]) }],
          },
          anonMaps: { requirementAnonMap: map, roomAnonMap: map },
        });
      };
      /** The request with every id turned back to the school's. */
      const named = (request: unknown, name: (id: string) => string) => {
        const ids = ['post-a', 'post-b', 'room-a', 'room-b', 'group-1', 'group-2', 'group-3', 'subject-1', 'constraint-1', 'constraint-2', 'lock-1', 'lock-2'];
        return ids.reduce((text, real) => text.split(JSON.stringify(name(real))).join(JSON.stringify(real)), JSON.stringify(request));
      };
      const inOrder = (id: string) => `first-${id}`;
      const backwards = (id: string) => `${String.fromCharCode(...[...id].map((letter) => 255 - letter.charCodeAt(0)))}-second`;

      const first = layWhatFitsRequest(week(inOrder, (rows) => rows));
      const second = layWhatFitsRequest(week(backwards, (rows) => [...rows].reverse()));

      expect(named(second, backwards)).toBe(named(first, inOrder));
      // A list whose places mean something keeps them.
      expect(first.requirements[0]!.periods).toEqual([true, false]);
    });

    it("carries the school's saved rules", () => {
      const rules = { lunchStartTime: '11:00:00', lunchEndTime: '13:00:00', lunchMinutes: 30 };

      expect(layWhatFitsRequest(prepared({ storedRules: rules })).rules).toBe(rules);
    });

    it('waits longer than the engine may take for the clock it is given', () => {
      // The engine's ceiling for the run is its clock and 30 s around it (app/api/v1/lay_what_fits.py, route_limits).
      expect(LAY_WHAT_FITS_WAIT_MS).toBeGreaterThan((LAY_WHAT_FITS_SEARCH.maxSeconds + 30) * 1000);
    });
  });

  describe('the call', () => {
    it("asks the engine's route with its own wait, and hands on the signal that stops it", async () => {
      const proxy = proxyThatAnswers();
      const week = prepared();
      const stop = new AbortController();

      await askLayWhatFits(asProxy(proxy), week, { signal: stop.signal });

      expect(proxy.callAiEngine).toHaveBeenCalledWith(LAY_WHAT_FITS_PATH, layWhatFitsRequest(week), week.anonMaps, {
        timeoutMs: LAY_WHAT_FITS_WAIT_MS,
        signal: stop.signal,
      });
    });

    it('does not call the engine for a week with nothing to lay', async () => {
      const proxy = proxyThatAnswers();
      const week = prepared({ payload: { requirements: [], rooms: [] } });

      await expect(askLayWhatFits(asProxy(proxy), week)).resolves.toEqual({ approved: true, lessons: [], leftOut: [], ended: 'ALL_LAID', steps: 0 });
      expect(proxy.callAiEngine).not.toHaveBeenCalled();
    });

    it('passes on what the call throws', async () => {
      const gone = new HttpException('gone', 499);
      const proxy = { callAiEngine: jest.fn(async () => Promise.reject(gone)) };

      await expect(askLayWhatFits(asProxy(proxy), prepared())).rejects.toBe(gone);
    });
  });

  describe('the answer', () => {
    it("is in the school's ids, with the steps it took and why it ended", async () => {
      await expect(askLayWhatFits(asProxy(proxyThatAnswers()), prepared())).resolves.toEqual({
        approved: true,
        lessons: [
          { requirementId: 'post-a', roomId: 'room-b', dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00' },
          { requirementId: 'post-c', roomId: 'room-a', dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00' },
        ],
        leftOut: [{ requirementId: 'post-b', lessons: 2 }],
        ended: 'ROUNDS',
        steps: 41,
      });
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/^Lay what fits answered \[requestId=r-1, approved=true, steps=41, ended=ROUNDS, lessons=2, ms=\d+\]$/));
    });

    it('writes the sole lead of a post on its lessons, as Generera does', async () => {
      const week = prepared({ splitLessons: { requirementIds: new Set(), realTeacher: new Map(), soleTeacher: new Map([['anon-9', 'teacher-1']]) } });

      const got = await askLayWhatFits(asProxy(proxyThatAnswers()), week);

      expect(got.approved && got.lessons.map((row) => (row as { teacherId?: string }).teacherId)).toEqual(['teacher-1', undefined]);
    });

    it('writes the lessons of a post on another post’s times beside them', async () => {
      const week = prepared({ mirrors: [{ leaderId: 'post-a', followerId: 'post-b' }] });

      const got = await askLayWhatFits(asProxy(proxyThatAnswers()), week);

      expect(got.approved && got.lessons.map((row) => row.requirementId).sort()).toEqual(['post-a', 'post-b', 'post-c']);
    });

    it('leaves out the lessons of a post on another post’s times with its leader’s', async () => {
      const week = prepared({ mirrors: [{ leaderId: 'post-b', followerId: 'post-d' }] });

      const got = await askLayWhatFits(asProxy(proxyThatAnswers()), week);

      expect(got.approved && got.leftOut).toEqual([{ requirementId: 'post-b', lessons: 2 }, { requirementId: 'post-d', lessons: 2 }]);
    });

    it('that the engine did not accept has no lessons and no word of how its search ended', async () => {
      const proxy = proxyThatAnswers(answer({ approved: false, lessons: [], codes: ['UNPLACED_BLOCK_HALF'], ended: 'ALL_LAID' }));

      await expect(askLayWhatFits(asProxy(proxy), prepared())).resolves.toEqual({ approved: false, codes: ['UNPLACED_BLOCK_HALF'], steps: 41 });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('approved=false, steps=41, codes=UNPLACED_BLOCK_HALF, '));
    });

    it.each([
      ['has no verdict', { approved: undefined }, 'approved'],
      ['ends for a reason this gateway does not know', { ended: 'SOMETHING' }, 'ended'],
      ['has no lessons list', { lessons: undefined }, 'lessons'],
      ['names a post that was not sent', { lessons: [lesson('anon-9'), lesson('anon-1'), lesson('anon-unknown')] }, 'a post that was not sent'],
      ['has a lesson without a room', { lessons: [lesson('anon-9', null), lesson('anon-1', 'anon-r2')] }, 'a lesson of no post or no room'],
      ['has a room that was not sent', { lessons: [lesson('anon-9', 'anon-unknown'), lesson('anon-1', 'anon-r2')] }, ''],
      ['leaves out a post that was not sent', { leftOut: [{ requirementId: 'anon-5', lessons: 2 }, { requirementId: 'anon-unknown', lessons: 1 }] }, 'a post that was not sent'],
      ['lays one lesson twice', { lessons: [lesson('anon-9'), lesson('anon-1'), lesson('anon-5'), lesson('anon-5')], leftOut: [] }, 'one lesson twice'],
      ['names a post twice among what was left out', { leftOut: [{ requirementId: 'anon-5', lessons: 1 }, { requirementId: 'anon-5', lessons: 1 }] }, 'a count of what was left out'],
      [
        'counts what was left out below nothing',
        { lessons: [lesson('anon-9'), lesson('anon-1'), lesson('anon-5'), { ...lesson('anon-5'), dayOfWeek: 2 }, { ...lesson('anon-5'), dayOfWeek: 3 }], leftOut: [{ requirementId: 'anon-5', lessons: -1 }] },
        'a count of what was left out',
      ],
      ['says nothing of a post it laid none of', { leftOut: [] }, 'not the lessons that were asked for'],
      ['accounts for more than was asked for', { leftOut: [{ requirementId: 'anon-5', lessons: 3 }] }, 'not the lessons that were asked for'],
    ])('that %s is the engine failing', async (_what, broken, why) => {
      const proxy = proxyThatAnswers({ ...answer(), ...broken });

      await expect(askLayWhatFits(asProxy(proxy), prepared())).rejects.toMatchObject({ status: 502, response: { code: ENGINE_UNAVAILABLE_CODE } });
      if (why !== '') expect(error).toHaveBeenCalledWith(`Lay what fits: the engine's answer is not one to this week (${why}).`);
    });
  });
});
