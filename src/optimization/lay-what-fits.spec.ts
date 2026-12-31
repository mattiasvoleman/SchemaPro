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
      requirements: [{ id: 'anon-1' }, { id: 'anon-5' }, { id: 'anon-9' }],
      rooms: [{ id: 'anon-r1' }, { id: 'anon-r2' }],
      fixedLessons: [{ id: 'anon-fixed' }],
    },
    storedRules: null,
    anonMaps: { requirementAnonMap: REQUIREMENTS, roomAnonMap: ROOMS },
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

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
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
      expect(request.search).toEqual({ maxSeconds: 180, workers: 8, seed: 0 });
      expect(request.deadlineSeconds).toBe(LAY_WHAT_FITS_WAIT_MS / 1000);
      expect(request).not.toHaveProperty('rules');
      // The prepared week is not changed: another reader of it sends what it sent.
      expect(week.payload.requirements.map((row) => row.id)).toEqual(['anon-1', 'anon-5', 'anon-9']);
      expect(week.payload.rooms.map((row) => row.id)).toEqual(['anon-r1', 'anon-r2']);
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

    it('writes the lessons of a post on another post’s times beside them', async () => {
      const week = prepared({ mirrors: [{ leaderId: 'post-a', followerId: 'post-b' }] });

      const got = await askLayWhatFits(asProxy(proxyThatAnswers()), week);

      expect(got.approved && got.lessons.map((row) => row.requirementId).sort()).toEqual(['post-a', 'post-b', 'post-c']);
    });

    it('that the engine did not accept has no lessons and no word of how its search ended', async () => {
      const proxy = proxyThatAnswers(answer({ approved: false, lessons: [], codes: ['UNPLACED_BLOCK_HALF'], ended: 'ALL_LAID' }));

      await expect(askLayWhatFits(asProxy(proxy), prepared())).resolves.toEqual({ approved: false, codes: ['UNPLACED_BLOCK_HALF'], steps: 41 });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('approved=false, steps=41, codes=UNPLACED_BLOCK_HALF, '));
    });

    it.each([
      ['has no verdict', { approved: undefined }],
      ['ends for a reason this gateway does not know', { ended: 'SOMETHING' }],
      ['has no lessons list', { lessons: undefined }],
      ['names a post that was not sent', { lessons: [lesson('anon-unknown')] }],
      ['has a lesson without a room', { lessons: [lesson('anon-9', null)] }],
      ['has a room that was not sent', { lessons: [lesson('anon-9', 'anon-unknown')] }],
      ['leaves out a post that was not sent', { leftOut: [{ requirementId: 'anon-unknown', lessons: 1 }] }],
    ])('that %s is the engine failing', async (_what, broken) => {
      const proxy = proxyThatAnswers({ ...answer(), ...broken });

      await expect(askLayWhatFits(asProxy(proxy), prepared())).rejects.toMatchObject({ status: 502, response: { code: ENGINE_UNAVAILABLE_CODE } });
    });
  });
});
