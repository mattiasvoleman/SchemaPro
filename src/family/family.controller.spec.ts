import 'reflect-metadata';
import { testUser } from '../../test/utils/prisma-mock';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { FamilyController } from './family.controller';
import type { FamilyService } from './family.service';
import type { FamilyScheduleService } from './family-schedule.service';
import type { FamilyReadsService } from './family-reads.service';
import type { LeaveService } from './leave.service';
import type {
  CreateAbsenceReportDto,
  CreateGuardianLinkDto,
  CreateLeaveRequestDto,
  DecideLeaveRequestDto,
  RecordLeaveDelegationDto,
} from './dto/family.dto';

const LINK_ID = '66666666-6666-4666-8666-666666666666';
const REPORT_ID = '77777777-7777-4777-8777-777777777777';
const REQUEST_ID = '88888888-8888-4888-8888-888888888888';

describe('FamilyController', () => {
  let family: {
    createLink: jest.Mock;
    removeLink: jest.Mock;
    createAbsenceReport: jest.Mock;
    removeAbsenceReport: jest.Mock;
  };
  let leave: {
    listLeaveRequests: jest.Mock;
    createLeaveRequest: jest.Mock;
    decideLeaveRequest: jest.Mock;
    referLeaveRequest: jest.Mock;
    getDelegation: jest.Mock;
    recordDelegation: jest.Mock;
  };
  let schedule: { week: jest.Mock };
  let controller: FamilyController;
  const user = testUser();

  beforeEach(() => {
    family = {
      createLink: jest.fn().mockResolvedValue({ id: LINK_ID }),
      removeLink: jest.fn().mockResolvedValue({ id: LINK_ID }),
      createAbsenceReport: jest.fn().mockResolvedValue({ id: REPORT_ID }),
      removeAbsenceReport: jest.fn().mockResolvedValue({ id: REPORT_ID }),
    };
    leave = {
      listLeaveRequests: jest.fn().mockResolvedValue([]),
      createLeaveRequest: jest.fn().mockResolvedValue({ id: REQUEST_ID }),
      decideLeaveRequest: jest
        .fn()
        .mockResolvedValue({ id: REQUEST_ID, status: 'APPROVED', decidedAs: 'ADMIN', absenceDays: 2 }),
      referLeaveRequest: jest.fn().mockResolvedValue({ id: REQUEST_ID, referred: true }),
      getDelegation: jest.fn().mockResolvedValue({ current: null, history: [] }),
      recordDelegation: jest.fn().mockResolvedValue({ mentorMaxSchoolDays: 3 }),
    };
    schedule = { week: jest.fn().mockResolvedValue({ lessons: [] }) };
    controller = new FamilyController(
      family as unknown as FamilyService,
      schedule as unknown as FamilyScheduleService,
      {} as unknown as FamilyReadsService,
      leave as unknown as LeaveService,
    );
  });

  describe('delegation', () => {
    it('createLink passes the DTO and the principal through unchanged', async () => {
      const dto: CreateGuardianLinkDto = {
        guardianId: '44444444-4444-4444-8444-444444444444',
        studentId: '55555555-5555-4555-8555-555555555555',
      };

      await expect(controller.createLink(dto, user)).resolves.toEqual({
        id: LINK_ID,
      });
      expect(family.createLink).toHaveBeenCalledWith(dto, user);
    });

    it('removeLink passes the path id and the principal', async () => {
      await expect(controller.removeLink(LINK_ID, user)).resolves.toEqual({
        id: LINK_ID,
      });
      expect(family.removeLink).toHaveBeenCalledWith(LINK_ID, user);
    });

    it('createAbsenceReport passes the DTO and the principal', async () => {
      const dto: CreateAbsenceReportDto = {
        studentId: '55555555-5555-4555-8555-555555555555',
        date: '2026-08-07',
        type: 'SICK',
      };

      await expect(controller.createAbsenceReport(dto, user)).resolves.toEqual({
        id: REPORT_ID,
      });
      expect(family.createAbsenceReport).toHaveBeenCalledWith(dto, user);
    });

    it('removeAbsenceReport passes the path id and the principal', async () => {
      await expect(
        controller.removeAbsenceReport(REPORT_ID, user),
      ).resolves.toEqual({ id: REPORT_ID });
      expect(family.removeAbsenceReport).toHaveBeenCalledWith(REPORT_ID, user);
    });

    it('createLeaveRequest passes the DTO and the principal', async () => {
      const dto: CreateLeaveRequestDto = {
        studentId: '55555555-5555-4555-8555-555555555555',
        startDate: '2026-08-10',
        endDate: '2026-08-12',
        reason: 'Family trip',
      };

      await expect(controller.createLeaveRequest(dto, user)).resolves.toEqual({
        id: REQUEST_ID,
      });
      expect(leave.createLeaveRequest).toHaveBeenCalledWith(dto, user);
    });

    it('decideLeaveRequest passes id, DTO and principal in order', async () => {
      const dto: DecideLeaveRequestDto = { status: 'APPROVED', note: 'Ok' };

      await expect(
        controller.decideLeaveRequest(REQUEST_ID, dto, user),
      ).resolves.toEqual({ id: REQUEST_ID, status: 'APPROVED', decidedAs: 'ADMIN', absenceDays: 2 });
      expect(leave.decideLeaveRequest).toHaveBeenCalledWith(
        REQUEST_ID,
        dto,
        user,
      );
    });

    it('the inbox, the referral and the delegation reach LeaveService unchanged', async () => {
      const query = { status: 'PENDING' as const };
      await expect(controller.listLeaveRequests(query, user)).resolves.toEqual([]);
      expect(leave.listLeaveRequests).toHaveBeenCalledWith(query, user);
      await expect(controller.referLeaveRequest(REQUEST_ID, user)).resolves.toEqual({ id: REQUEST_ID, referred: true });
      expect(leave.referLeaveRequest).toHaveBeenCalledWith(REQUEST_ID, user);
      await expect(controller.getLeaveDelegation(user)).resolves.toEqual({ current: null, history: [] });
      expect(leave.getDelegation).toHaveBeenCalledWith(user);
      const dto: RecordLeaveDelegationDto = { mentorMaxSchoolDays: 3, reference: 'Dnr 12' };
      await controller.recordLeaveDelegation(dto, user);
      expect(leave.recordDelegation).toHaveBeenCalledWith(dto, user);
    });

    it('propagates service failures instead of swallowing them', async () => {
      const boom = new Error('boom');
      family.removeLink.mockRejectedValue(boom);

      await expect(controller.removeLink(LINK_ID, user)).rejects.toBe(boom);
    });
  });

  // The @Roles metadata IS the authorization model for these routes —
  // RolesGuard reads it at runtime. A handler losing its decorator would
  // silently open the route to every authenticated role.
  describe('route authorization metadata', () => {
    const rolesOf = (handler: (...args: never[]) => unknown): Role[] =>
      Reflect.getMetadata(ROLES_KEY, handler) as Role[];

    it('guards the whole controller with JwtAuthGuard + RolesGuard', () => {
      // '__guards__' is Nest's GUARDS_METADATA constant.
      const guards = Reflect.getMetadata('__guards__', FamilyController) as
        | unknown[]
        | undefined;
      expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
    });

    it('restricts guardian-link management to school admins', () => {
      expect(rolesOf(FamilyController.prototype.createLink)).toEqual([
        Role.SCHOOL_ADMIN,
      ]);
      expect(rolesOf(FamilyController.prototype.removeLink)).toEqual([
        Role.SCHOOL_ADMIN,
      ]);
    });

    it('lets school admins alone ask who a pupil’s siblings are', () => {
      expect(rolesOf(FamilyController.prototype.siblings)).toEqual([Role.SCHOOL_ADMIN]);
    });

    it('opens absence reporting to guardians, students and admins only', () => {
      expect(rolesOf(FamilyController.prototype.createAbsenceReport)).toEqual([
        Role.GUARDIAN,
        Role.STUDENT,
        Role.SCHOOL_ADMIN,
      ]);
      expect(rolesOf(FamilyController.prototype.removeAbsenceReport)).toEqual([
        Role.GUARDIAN,
        Role.STUDENT,
        Role.SCHOOL_ADMIN,
      ]);
    });

    it('opens leave requests to guardians, students and admins only', () => {
      expect(rolesOf(FamilyController.prototype.createLeaveRequest)).toEqual([
        Role.GUARDIAN,
        Role.STUDENT,
        Role.SCHOOL_ADMIN,
      ]);
    });

    it('lets rektor and the mentor decide: no family member, and never a pupil', () => {
      // A TEACHER passes the guard; RLS then finds them only a request that
      // is theirs to decide (leave_requests_mentor_update, 20261023091000).
      expect(rolesOf(FamilyController.prototype.decideLeaveRequest)).toEqual([
        Role.SCHOOL_ADMIN,
        Role.TEACHER,
      ]);
    });

    it('reads leave requests through one route for the family, rektor and the mentor', () => {
      // LeaveService answers each role its own: the family their own, rektor
      // the school's, the mentor what is theirs to decide (and log it so).
      expect(rolesOf(FamilyController.prototype.listLeaveRequests)).toEqual([
        Role.GUARDIAN,
        Role.STUDENT,
        Role.SCHOOL_ADMIN,
        Role.TEACHER,
      ]);
    });

    it('lets only a mentor pass a request on to rektor', () => {
      expect(rolesOf(FamilyController.prototype.referLeaveRequest)).toEqual([Role.TEACHER]);
    });

    it('lets the school’s staff read rektor’s delegation and only rektor record one', () => {
      expect(rolesOf(FamilyController.prototype.getLeaveDelegation)).toEqual([
        Role.SCHOOL_ADMIN,
        Role.TEACHER,
      ]);
      expect(rolesOf(FamilyController.prototype.recordLeaveDelegation)).toEqual([Role.SCHOOL_ADMIN]);
    });

    it('opens the published week to guardians, admins and pupils, not teachers', () => {
      expect(rolesOf(FamilyController.prototype.childSchedule)).toEqual([
        Role.GUARDIAN,
        Role.SCHOOL_ADMIN,
        Role.STUDENT,
      ]);
    });
  });

  it('childSchedule passes the query and the principal', async () => {
    const query = { studentId: '55555555-5555-4555-8555-555555555555', week: '2026-10-13' };
    await expect(controller.childSchedule(query, user)).resolves.toEqual({ lessons: [] });
    expect(schedule.week).toHaveBeenCalledWith(query, user);
  });
});
