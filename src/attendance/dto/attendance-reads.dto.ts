import { IsISO8601, Matches } from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** GET /api/v1/attendance/groups/:groupId/records: the lessons dated from..to, both included. */
export class GroupAttendanceQueryDto {
  @Matches(DATE, { message: 'from must be YYYY-MM-DD.' })
  from!: string;

  @Matches(DATE, { message: 'to must be YYYY-MM-DD.' })
  to!: string;
}

/** GET /api/v1/attendance/missing: the lessons of this day that have ended without a saved register. */
export class MissingAttendanceQueryDto {
  @Matches(DATE, { message: 'date must be YYYY-MM-DD.' })
  @IsISO8601({ strict: true }, { message: 'date must be a date that exists.' })
  date!: string;
}

/** GET /api/v1/attendance/pupils/:studentId: the pupil's lessons of this day. */
export class PupilDayQueryDto {
  @Matches(DATE, { message: 'date must be YYYY-MM-DD.' })
  @IsISO8601({ strict: true }, { message: 'date must be a date that exists.' })
  date!: string;
}

/** GET /api/v1/attendance/summary: records made on or after this day (00:00 UTC). */
export class AttendanceSummaryQueryDto {
  @Matches(DATE, { message: 'since must be YYYY-MM-DD.' })
  since!: string;
}
