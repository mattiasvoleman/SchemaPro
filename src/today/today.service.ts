import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { UserRole } from '@prisma/client';
import { profileWrites } from '../auth/admin-areas';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { schoolDayOf } from '../calendar/moved-from';
import { errorTagOf } from '../class-teacher/class-teacher-publish';
import { requireSchoolId } from '../common/utils/request-context';
import { CoverService, type OpenOnDate } from '../cover/cover.service';
import { PrismaService } from '../database/prisma.service';

/** What waits in the school, in counts. A part that could not be read is null, never 0. */
export interface TodayView {
  /** The school's own date today. */
  date: string;
  /** Lessons and passes without a decision, as the board counts each date: today, and the next date the school has lessons (null: none is laid). */
  cover: { today: OpenOnDate; next: (OpenOnDate & { date: string }) | null } | null;
  /** Leave requests waiting, by who decides each now. */
  leave: { admin: number; mentor: number } | null;
  /** Bookings waiting for an administrator's answer. */
  bookings: { rooms: number; resources: number } | null;
  /** Active people with an address and no invitation yet. Left out for a profile that does not invite. */
  invitations?: { staff: number; guardians: number; students: number } | null;
}

/**
 * *I dag*: what the administrators' start page says waits (GET /api/v1/today).
 *
 * COUNTS ONLY. Nothing here names a person, so nothing is written in the read log (access-log.ts: counts and summaries that name nobody).
 *
 * EACH ROW BY ITSELF. Every part is read in a transaction of its own: a statement that fails ends its transaction, and then that part alone is null and the page says so.
 */
@Injectable()
export class TodayService {
  private readonly logger = new Logger(TodayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cover: CoverService,
  ) {}

  async overview(user: AuthenticatedUser): Promise<TodayView> {
    const schoolId = requireSchoolId(user);
    const date = await this.prisma.withRls(user, (tx) => schoolDayOf(tx));
    // One after the other: a start page should not hold several connections of the pool at once.
    return {
      date,
      cover: await this.part('cover', () => this.cover.openCounts(date, user)),
      leave: await this.part('leave', () => this.pendingLeave(schoolId, user)),
      bookings: await this.part('bookings', () => this.pendingBookings(schoolId, user)),
      // Who has not been invited is said to those who can invite them (Personal).
      ...(profileWrites(user.adminProfile, 'PERSONAL') ? { invitations: await this.part('invitations', () => this.uninvited(schoolId, user)) } : {}),
    };
  }

  private async part<T>(name: string, read: () => Promise<T>): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      // The code or the name, never the text: a database error's text can carry values from the statement.
      this.logger.warn(`A part of today could not be read [part=${name}, error=${errorTagOf(error)}]`);
      return null;
    }
  }

  private pendingLeave(schoolId: string, user: AuthenticatedUser): Promise<{ admin: number; mentor: number }> {
    return this.prisma.withRls(user, async (tx) => {
      const rows = await tx.leaveRequest.findMany({ where: { schoolId, status: 'PENDING' }, select: { id: true } });
      if (rows.length === 0) return { admin: 0, mentor: 0 };
      // Who decides each now, as /admin/leave asks it (leave.service.ts listLeaveRequests).
      const facts = await tx.$queryRaw<Array<{ decidingMentorIds: string[] }>>(
        Prisma.sql`SELECT "decidingMentorIds" FROM app.leave_request_facts(${rows.map((row) => row.id)}::uuid[])`,
      );
      const mentor = facts.filter((fact) => fact.decidingMentorIds.length > 0).length;
      return { admin: facts.length - mentor, mentor };
    });
  }

  private pendingBookings(schoolId: string, user: AuthenticatedUser): Promise<{ rooms: number; resources: number }> {
    return this.prisma.withRls(user, async (tx) => ({
      rooms: await tx.roomBooking.count({ where: { schoolId, status: 'PENDING' } }),
      // A day of an external series is not decided on the bookings page.
      resources: await tx.resourceBooking.count({ where: { schoolId, status: 'PENDING', externalBookingId: null } }),
    }));
  }

  /** The people /admin/people offers to invite: active, with an address, never invited. */
  private async uninvited(schoolId: string, user: AuthenticatedUser): Promise<{ staff: number; guardians: number; students: number }> {
    const groups = await this.prisma.queryWithRls(user, (db) =>
      db.user.groupBy({ by: ['role'], where: { schoolId, isActive: true, invitedAt: null, email: { not: null } }, _count: { _all: true } }),
    );
    const of = (...roles: UserRole[]): number => groups.filter((group) => roles.includes(group.role)).reduce((sum, group) => sum + group._count._all, 0);
    return { staff: of('TEACHER', 'SCHOOL_ADMIN'), guardians: of('GUARDIAN'), students: of('STUDENT') };
  }
}
