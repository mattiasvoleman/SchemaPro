import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Area } from '../auth/decorators/area.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import {
  AttendanceService,
  AttendanceReportResult,
  AttendanceSummaryResult,
  GroupAttendanceResult,
  LessonAttendanceResult,
  LessonRosterResult,
  PupilDayResult,
  ReportedAbsencesResult,
} from './attendance.service';
import { ReportAttendanceDto } from './dto/report-attendance.dto';
import { AttendanceSummaryQueryDto, GroupAttendanceQueryDto, MissingAttendanceQueryDto, PupilDayQueryDto } from './dto/attendance-reads.dto';

/**
 * High-performance attendance ingestion endpoint.
 *
 * ## Rate limiting
 *
 * During morning peak hours every teacher's device may submit simultaneously.
 * The global limit counts per login (CallerThrottlerGuard), so they do not use
 * it up for each other, and this endpoint has one of its own: 60 a minute. A
 * lesson is one request, and so is each lesson of a pupil's day that the
 * expedition excuses, and the app sends what it has kept while offline in a
 * row.
 *
 * The counters live in this process (WindowedThrottlerStorage), which is right
 * for a single instance. A multi-instance deployment needs a shared store:
 * AppModule sketches the Redis path, but it is not wired — setting REDIS_URL on
 * its own changes nothing.
 */
@Controller('api/v1/attendance')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.TEACHER, Role.SCHOOL_ADMIN)
@Area('DRIFT')
export class AttendanceController {
  constructor(private readonly attendanceService: AttendanceService) {}

  /**
   * `POST /api/v1/attendance/report`
   *
   * Accepts a batch of attendance records for a single calendar lesson.
   * Idempotent — safe to retry from the mobile offline queue.
   */
  @Post('report')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async report(
    @Body() dto: ReportAttendanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AttendanceReportResult> {
    return this.attendanceService.reportAttendance(dto, user);
  }

  /**
   * `GET /api/v1/attendance/lessons/:lessonId/reported-absences`
   *
   * The pupils of the lesson whose absence was reported before it, for the
   * list to open with them as Anmäld frånvaro. Ids only: a teacher reads no
   * absence report, and with it no note and no type (20261015120000).
   */
  @Get('lessons/:lessonId/reported-absences')
  async reportedAbsences(
    @Param('lessonId', new ParseUUIDPipe({ version: '4' })) lessonId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ReportedAbsencesResult> {
    return this.attendanceService.reportedAbsences(lessonId, user);
  }

  /**
   * `GET /api/v1/attendance/lessons/:lessonId/roster`
   *
   * The pupils the register lists, by name: the lesson's active pupils, as
   * the one roster reader answers it for the broadcast and the notices too.
   */
  @Get('lessons/:lessonId/roster')
  async roster(
    @Param('lessonId', new ParseUUIDPipe({ version: '4' })) lessonId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<LessonRosterResult> {
    return this.attendanceService.lessonRoster(lessonId, user);
  }

  /**
   * `GET /api/v1/attendance/lessons/:lessonId/records`
   *
   * The marks already recorded for the lesson, as the register opens with
   * them. The same door as the roster.
   */
  @Get('lessons/:lessonId/records')
  async lessonRecords(
    @Param('lessonId', new ParseUUIDPipe({ version: '4' })) lessonId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<LessonAttendanceResult> {
    return this.attendanceService.lessonRecords(lessonId, user);
  }

  /**
   * `GET /api/v1/attendance/groups/:groupId/records?from&to`
   *
   * A class's marks over a period, for the administrator's attendance report.
   */
  @Get('groups/:groupId/records')
  @Roles(Role.SCHOOL_ADMIN)
  async groupRecords(
    @Param('groupId', new ParseUUIDPipe({ version: '4' })) groupId: string,
    @Query() query: GroupAttendanceQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<GroupAttendanceResult> {
    return this.attendanceService.groupRecords(groupId, query.from, query.to, user);
  }

  /** `GET /api/v1/attendance/pupils/:studentId?date`: one pupil's lessons that day, with what the register holds about them. */
  @Get('pupils/:studentId')
  @Roles(Role.SCHOOL_ADMIN)
  async pupilDay(
    @Param('studentId', new ParseUUIDPipe({ version: '4' })) studentId: string,
    @Query() query: PupilDayQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<PupilDayResult> {
    return this.attendanceService.pupilDay(studentId, query.date, user);
  }

  /** `GET /api/v1/attendance/missing?date`: the ids of the date's lessons that have ended without a saved register. */
  @Get('missing')
  @Roles(Role.SCHOOL_ADMIN)
  async missing(
    @Query() query: MissingAttendanceQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ lessonIds: string[] }> {
    return this.attendanceService.missing(query.date, user);
  }

  /** `GET /api/v1/attendance/summary?since`: the dashboard's figure, counts only. */
  @Get('summary')
  @Roles(Role.SCHOOL_ADMIN)
  async summary(
    @Query() query: AttendanceSummaryQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AttendanceSummaryResult> {
    return this.attendanceService.summary(query.since, user);
  }
}
