import 'reflect-metadata';
import { HttpStatus, RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AREA_KEY } from '../auth/decorators/area.decorator';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { testUser } from '../../test/utils/prisma-mock';
import type { TriggerOptimizationDto } from './dto/trigger-optimization.dto';
import type { AiEngineScheduleResponse } from './interfaces/ai-engine-payload.interface';
import { OptimizationController } from './optimization.controller';
import type { OptimizationJobsService } from './optimization-jobs.service';
import type { OptimizationProxyService } from './optimization-proxy.service';
import type { RoomOptimizationService } from './room-optimization.service';
import type { StaffingProposalService } from './staffing-proposal.service';
import type { ScheduleCandidatesService } from './schedule-candidates.service';

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const JOB_ID = '66666666-6666-4666-8666-666666666666';

describe('OptimizationController', () => {
  let proxy: { triggerScheduling: jest.Mock };
  let jobs: { start: jest.Mock; get: jest.Mock; list: jest.Mock; refusalForReader: jest.Mock; requireDirectReachFor: jest.Mock };
  let rooms: { propose: jest.Mock; apply: jest.Mock };
  let staffing: { propose: jest.Mock; apply: jest.Mock };
  let candidates: {
    start: jest.Mock;
    overview: jest.Mock;
    check: jest.Mock;
    lessons: jest.Mock;
    apply: jest.Mock;
    applyKeptAnswer: jest.Mock;
    discard: jest.Mock;
  };
  let controller: OptimizationController;

  const dto = (
    overrides: Partial<TriggerOptimizationDto> = {},
  ): TriggerOptimizationDto =>
    ({ academicYearId: YEAR_ID, ...overrides }) as TriggerOptimizationDto;

  beforeEach(() => {
    proxy = { triggerScheduling: jest.fn() };
    jobs = {
      start: jest.fn(),
      get: jest.fn(),
      list: jest.fn(),
      // As the service answers every error but a days refusal: the error itself.
      refusalForReader: jest.fn(async (error: unknown) => error),
      requireDirectReachFor: jest.fn(),
    };
    rooms = { propose: jest.fn(), apply: jest.fn() };
    staffing = { propose: jest.fn(), apply: jest.fn() };
    candidates = {
      start: jest.fn(),
      overview: jest.fn(),
      check: jest.fn(),
      lessons: jest.fn(),
      apply: jest.fn(),
      applyKeptAnswer: jest.fn(),
      discard: jest.fn(),
    };
    controller = new OptimizationController(
      proxy as unknown as OptimizationProxyService,
      jobs as unknown as OptimizationJobsService,
      rooms as unknown as RoomOptimizationService,
      staffing as unknown as StaffingProposalService,
      candidates as unknown as ScheduleCandidatesService,
    );
  });

  describe('startJob', () => {
    it('starts a job for the DTO year with the caller as principal', async () => {
      jobs.start.mockResolvedValue({ jobId: JOB_ID });
      const user = testUser();
      const body = dto({
        weights: { spread: 3 },
        rules: { lunchMinutes: 30 },
      });

      await expect(controller.startJob(body, user)).resolves.toEqual({
        jobId: JOB_ID,
      });
      expect(jobs.start).toHaveBeenCalledWith(
        YEAR_ID,
        user,
        { spread: 3 },
        { lunchMinutes: 30 },
      );
    });

    it('hands the schedule to start from to the job as the fifth argument (M9)', async () => {
      jobs.start.mockResolvedValue({ jobId: JOB_ID });
      const user = testUser();

      await controller.startJob(dto({ startFrom: { source: 'PREVIOUS_YEAR' } }), user);

      expect(jobs.start).toHaveBeenCalledWith(YEAR_ID, user, undefined, undefined, { source: 'PREVIOUS_YEAR' });
    });

    it('passes undefined tuning through when the body omits it', async () => {
      jobs.start.mockResolvedValue({ jobId: JOB_ID });
      const user = testUser();

      await controller.startJob(dto(), user);

      expect(jobs.start).toHaveBeenCalledWith(
        YEAR_ID,
        user,
        undefined,
        undefined,
      );
    });
  });

  describe('listJobs', () => {
    it('returns the run history for the queried year and caller', async () => {
      const history = [{ id: JOB_ID, status: 'SUCCEEDED' }];
      jobs.list.mockResolvedValue(history);
      const user = testUser();

      await expect(controller.listJobs(YEAR_ID, user)).resolves.toBe(history);
      expect(jobs.list).toHaveBeenCalledWith(YEAR_ID, user);
    });
  });

  describe('getJob', () => {
    it('returns the job view for the path id and caller', async () => {
      const view = { id: JOB_ID, status: 'RUNNING' };
      jobs.get.mockResolvedValue(view);
      const user = testUser();

      await expect(controller.getJob(JOB_ID, user)).resolves.toBe(view);
      expect(jobs.get).toHaveBeenCalledWith(JOB_ID, user);
    });
  });

  describe('trigger', () => {
    const engineResponse = (
      overrides: Partial<AiEngineScheduleResponse> = {},
    ): AiEngineScheduleResponse => ({
      requestId: 'req-1',
      status: 'OPTIMAL',
      lessons: [],
      conflicts: null,
      ...overrides,
    });

    it('asks the school the Direkt question first, and does not wake the engine for a school that has not answered it (g502 L-7)', async () => {
      const refusal = new Error('DIRECT_REACH_UNANSWERED');
      jobs.requireDirectReachFor.mockRejectedValue(refusal);
      const user = testUser();

      await expect(controller.trigger(dto({ startFrom: { source: 'CURRENT' } }), user)).rejects.toBe(refusal);

      expect(jobs.requireDirectReachFor).toHaveBeenCalledWith(YEAR_ID, user, { source: 'CURRENT' });
      expect(proxy.triggerScheduling).not.toHaveBeenCalled();
    });

    it('returns only the solver verdict and the lesson count', async () => {
      proxy.triggerScheduling.mockResolvedValue(
        engineResponse({
          status: 'OPTIMAL',
          lessons: [
            {
              requirementId: 'anon-1',
              roomId: null,
              dayOfWeek: 1,
              startTime: '08:00:00',
              endTime: '09:00:00',
            },
            {
              requirementId: 'anon-2',
              roomId: null,
              dayOfWeek: 2,
              startTime: '10:00:00',
              endTime: '11:00:00',
            },
          ],
          conflicts: { summary: 'internal detail', summaryCode: 'CONFLICT_CORE_SUMMARY', summaryParams: {}, conflicts: [] },
        }),
      );

      // Anonymous lesson placements and conflict analysis stay server-side;
      // the sync endpoint's contract is just { status, lessonsGenerated }.
      await expect(controller.trigger(dto(), testUser())).resolves.toEqual({
        status: 'OPTIMAL',
        lessonsGenerated: 2,
      });
    });

    it('forwards the weights and rules from the body to the solver', async () => {
      // TriggerOptimizationDto accepts tuning on both POST /jobs and
      // POST /trigger. The sync endpoint used to forward only the
      // academicYearId, so a scripted run was silently solved under the
      // school's stored rules instead of the ones it sent.
      proxy.triggerScheduling.mockResolvedValue(engineResponse());
      const user = testUser();

      await controller.trigger(
        dto({ weights: { spread: 9 }, rules: { lunchMinutes: 45 } }),
        user,
      );

      expect(proxy.triggerScheduling).toHaveBeenCalledWith(
        YEAR_ID,
        user,
        { spread: 9 },
        { lunchMinutes: 45 },
      );
    });

    it('hands the schedule to start from to the solver as the fifth argument, on the synchronous route too (M9)', async () => {
      proxy.triggerScheduling.mockResolvedValue(engineResponse());
      const user = testUser();

      await controller.trigger(dto({ startFrom: { source: 'VERSION', versionId: '66666666-6666-4666-8666-666666666666' } }), user);

      expect(proxy.triggerScheduling).toHaveBeenCalledWith(YEAR_ID, user, null, null, {
        source: 'VERSION',
        versionId: '66666666-6666-4666-8666-666666666666',
      });
    });

    it('normalises omitted tuning to null so the proxy falls back to stored rules', async () => {
      proxy.triggerScheduling.mockResolvedValue(engineResponse());
      const user = testUser();

      await controller.trigger(dto(), user);

      expect(proxy.triggerScheduling).toHaveBeenCalledWith(
        YEAR_ID,
        user,
        null,
        null,
      );
    });

    it('propagates a solver failure to the caller', async () => {
      proxy.triggerScheduling.mockRejectedValue(
        new Error('AI engine unavailable.'),
      );

      await expect(controller.trigger(dto(), testUser())).rejects.toThrow(
        'AI engine unavailable.',
      );
    });

    it('throws a refusal as the job service words it for this caller', async () => {
      // A refusal about a post's days is HR wording, and this route answers the
      // caller directly: it goes through the same reader-aware wording a
      // stored run does (OptimizationJobsService.refusalForReader).
      const refusal = new Error('the engine’s');
      const worded = new Error('worded for the reader');
      proxy.triggerScheduling.mockRejectedValue(refusal);
      jobs.refusalForReader.mockResolvedValue(worded);
      const user = testUser();

      await expect(controller.trigger(dto(), user)).rejects.toBe(worded);
      expect(jobs.refusalForReader).toHaveBeenCalledWith(refusal, YEAR_ID, user);
    });

    it('asks nothing of the job service when the run succeeds', async () => {
      proxy.triggerScheduling.mockResolvedValue(engineResponse());

      await controller.trigger(dto(), testUser());

      expect(jobs.refusalForReader).not.toHaveBeenCalled();
    });
  });

  describe('rooms', () => {
    const BASIS = 'a'.repeat(64);

    it('hands a proposal request to the room service with the caller', async () => {
      const proposal = { status: 'OPTIMAL', changes: [] };
      rooms.propose.mockResolvedValue(proposal);
      const user = testUser();
      const body = { academicYearId: YEAR_ID, walkers: 'GROUPS' as const };

      await expect(controller.proposeRooms(body, user)).resolves.toBe(proposal);
      expect(rooms.propose).toHaveBeenCalledWith(body, user);
    });

    it('hands an apply to the room service with the caller', async () => {
      const result = { updated: 1, basis: BASIS, versionId: JOB_ID };
      rooms.apply.mockResolvedValue(result);
      const user = testUser();
      const body = {
        academicYearId: YEAR_ID,
        basis: BASIS,
        changes: [{ lessonId: JOB_ID, fromRoomId: YEAR_ID, toRoomId: JOB_ID }],
      };

      await expect(controller.applyRooms(body, user)).resolves.toBe(result);
      expect(rooms.apply).toHaveBeenCalledWith(body, user);
    });

    it.each([
      ['proposeRooms', 'rooms/proposal'],
      ['applyRooms', 'rooms/apply'],
    ] as const)('serves %s as POST %s, answering 200', (handler, path) => {
      // The web calls these exact paths; a proposal writes nothing and an
      // apply creates no resource, so neither is a 201.
      const method = OptimizationController.prototype[handler];
      expect(Reflect.getMetadata(PATH_METADATA, method)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, method)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, method)).toBe(HttpStatus.OK);
    });
  });

  describe('staffing', () => {
    const BASIS = 'b'.repeat(64);

    it('hands a proposal request to the staffing service with the caller', async () => {
      const proposal = { status: 'OPTIMAL', assignments: [] };
      staffing.propose.mockResolvedValue(proposal);
      const user = testUser();
      const body = { academicYearId: YEAR_ID, onlyUnstaffed: true, respectQualifications: false };

      await expect(controller.proposeStaffing(body, user)).resolves.toBe(proposal);
      expect(staffing.propose).toHaveBeenCalledWith(body, user);
      expect(rooms.propose).not.toHaveBeenCalled();
    });

    it('hands an apply (and an undo) to the staffing service with the caller', async () => {
      const result = { updated: 1, basisSha256: BASIS, warnings: [], logId: JOB_ID };
      staffing.apply.mockResolvedValue(result);
      const user = testUser();
      const body = {
        academicYearId: YEAR_ID,
        basisSha256: BASIS,
        undo: true,
        changes: [{ requirementId: JOB_ID, fromTeacherId: YEAR_ID, toTeacherId: null }],
      };

      await expect(controller.applyStaffing(body, user)).resolves.toBe(result);
      expect(staffing.apply).toHaveBeenCalledWith(body, user);
    });

    it.each([
      ['proposeStaffing', 'staffing/proposal', 5],
      ['applyStaffing', 'staffing/apply', 10],
    ] as const)('serves %s as POST %s, answering 200, at %i a minute', (handler, path, limit) => {
      const method = OptimizationController.prototype[handler];
      expect(Reflect.getMetadata(PATH_METADATA, method)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, method)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, method)).toBe(HttpStatus.OK);
      // The room routes' limits: a proposal wakes the solver, an apply only the database.
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', method)).toBe(limit);
    });
  });

  describe('schemaförslag', () => {
    const RUN_ID = '77777777-7777-4777-8777-777777777777';

    it('hands a start, a list, a check, the lessons, an apply and a discard to the candidate service with the caller', async () => {
      const user = testUser();
      const body = { academicYearId: YEAR_ID, count: 2 };
      candidates.start.mockResolvedValue({ runId: RUN_ID });
      await expect(controller.startCandidates(body, user)).resolves.toEqual({ runId: RUN_ID });
      expect(candidates.start).toHaveBeenCalledWith(body, user);

      candidates.overview.mockResolvedValue({ latest: null, batch: null, unplaced: null });
      await controller.listCandidates(YEAR_ID, user);
      expect(candidates.overview).toHaveBeenCalledWith(YEAR_ID, user);

      await controller.checkCandidates(RUN_ID, user);
      expect(candidates.check).toHaveBeenCalledWith(RUN_ID, user);

      await controller.candidateLessons(JOB_ID, user);
      expect(candidates.lessons).toHaveBeenCalledWith(JOB_ID, user);

      candidates.apply.mockResolvedValue({ lessonsCreated: 3, versionId: RUN_ID });
      await expect(controller.applyCandidate(JOB_ID, { expectedMode: 'DIRECT' }, user)).resolves.toEqual({
        lessonsCreated: 3,
        versionId: RUN_ID,
      });
      expect(candidates.apply).toHaveBeenCalledWith(JOB_ID, 'DIRECT', user, undefined);

      // Bästa möjliga schema: the digest the administrator accepted goes on to the service as it came.
      await controller.applyCandidate(JOB_ID, { expectedMode: 'DRAFT', acceptedDeviations: 'd'.repeat(64) }, user);
      expect(candidates.apply).toHaveBeenLastCalledWith(JOB_ID, 'DRAFT', user, 'd'.repeat(64));

      await controller.discardCandidates(YEAR_ID, user);
      expect(candidates.discard).toHaveBeenCalledWith(YEAR_ID, user);
    });

    it.each([
      ['startCandidates', 'candidates', RequestMethod.POST, HttpStatus.ACCEPTED, 3],
      ['listCandidates', 'candidates', RequestMethod.GET, undefined, undefined],
      ['checkCandidates', 'candidates/runs/:runId/check', RequestMethod.GET, undefined, 10],
      ['candidateLessons', 'candidates/:id/lessons', RequestMethod.GET, undefined, undefined],
      ['applyCandidate', 'candidates/:id/apply', RequestMethod.POST, HttpStatus.OK, 10],
      ['discardCandidates', 'candidates', RequestMethod.DELETE, HttpStatus.NO_CONTENT, undefined],
    ] as const)('serves %s at %s, answering %s, at %s a minute', (handler, path, verb, code, limit) => {
      const method = OptimizationController.prototype[handler];
      expect(Reflect.getMetadata(PATH_METADATA, method)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, method)).toBe(verb);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, method)).toBe(code);
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', method)).toBe(limit);
    });

    it('holds the start and the discard to SCHEMALAGGNING, and the apply to the class\'s SCHEMALAGGNING and DRIFT', () => {
      // An apply in DIRECT takes the replaced lessons off the calendar, as
      // Generera does, so it needs DRIFT too; a run and a discard write only
      // the candidate tables.
      const areaOf = (handler: keyof OptimizationController) =>
        Reflect.getMetadata(AREA_KEY, OptimizationController.prototype[handler]) ??
        Reflect.getMetadata(AREA_KEY, OptimizationController);
      expect(areaOf('startCandidates')).toEqual({ kind: 'area', areas: ['SCHEMALAGGNING'] });
      expect(areaOf('discardCandidates')).toEqual({ kind: 'area', areas: ['SCHEMALAGGNING'] });
      expect(areaOf('applyCandidate')).toEqual({ kind: 'area', areas: ['SCHEMALAGGNING', 'DRIFT'] });
    });
  });

  describe('"Skriv in det": the engine\'s answer a run kept (E9)', () => {
    it('hands the run to the candidate service with the caller, and answers what the apply of a candidate answers', async () => {
      const user = testUser();
      candidates.applyKeptAnswer.mockResolvedValue({ lessonsCreated: 9, versionId: JOB_ID });
      await expect(controller.applyKeptAnswer(JOB_ID, user)).resolves.toEqual({ lessonsCreated: 9, versionId: JOB_ID });
      expect(candidates.applyKeptAnswer).toHaveBeenCalledWith(JOB_ID, user);
    });

    it('is POST jobs/:id/answer/apply, answering 200, at 10 a minute (no solver call: the apply\'s limit), for a school admin with the class\'s areas SCHEMALAGGNING and DRIFT', () => {
      const method = OptimizationController.prototype.applyKeptAnswer;
      expect(Reflect.getMetadata(PATH_METADATA, method)).toBe('jobs/:id/answer/apply');
      expect(Reflect.getMetadata(METHOD_METADATA, method)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, method)).toBe(HttpStatus.OK);
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', method)).toBe(10);
      // No area of its own: the class's, as the apply of a candidate has (the write takes the replaced lessons off the calendar in DIRECT).
      expect(Reflect.getMetadata(AREA_KEY, method)).toBeUndefined();
      expect(Reflect.getMetadata(AREA_KEY, OptimizationController)).toEqual({ kind: 'area', areas: ['SCHEMALAGGNING', 'DRIFT'] });
      expect(Reflect.getMetadata(ROLES_KEY, OptimizationController)).toEqual([Role.SCHOOL_ADMIN]);
    });
  });

  describe('access control metadata', () => {
    it('restricts the whole controller to school admins only', () => {
      // The Roles decorator is the RBAC boundary for every optimization route;
      // RolesGuard reads exactly this metadata.
      //
      // SYSTEM_ADMIN must stay off this list. The platform role has no `Users`
      // row by design, and every RLS policy these routes depend on requires a
      // SCHOOL_ADMIN row in the caller's tenant, so admitting it advertises an
      // access that reads and writes nothing.
      expect(Reflect.getMetadata(ROLES_KEY, OptimizationController)).toEqual([
        Role.SCHOOL_ADMIN,
      ]);
    });
  });
});
