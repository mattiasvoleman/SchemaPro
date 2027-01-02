import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { AddressCeiling } from '../common/caller-throttler.guard';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { RestoreResult } from '../calendar/schedule-versions.service';
import { FirstScheduleThrottlerGuard, PER_ADDRESS_RUN_READS } from './first-schedule-throttler.guard';
import { FirstScheduleLatestQuery, FirstScheduleStartDto, FirstScheduleUndoDto } from './first-schedule.dto';
import { FirstScheduleService, type FirstScheduleView } from './first-schedule.service';

/** Lägg ett första schema (F1b). Schemaläggning's alone: the run writes a row of its own, which row-level security gives to that area (20270411090000). */
@Controller('api/v1/first-schedule')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('SCHEMALAGGNING')
export class FirstScheduleController {
  constructor(private readonly runs: FirstScheduleService) {}

  /**
   * `POST /api/v1/first-schedule` — start a run for the year: the board's own way through an empty week, as a job. 202 with the run's id once the row is written; the run goes
   * on after the answer. 409 FIRST_SCHEDULE_ALREADY_RUNNING, FIRST_SCHEDULE_GENERATE_RUNNING or FIRST_SCHEDULE_NOTHING_TO_LAY.
   */
  @Post()
  @HttpCode(202)
  start(@Body() dto: FirstScheduleStartDto, @CurrentUser() user: AuthenticatedUser): Promise<{ runId: string }> {
    return this.runs.start(dto, user);
  }

  /** `GET /api/v1/first-schedule?academicYearId=` — the year's latest run, or `{ run: null }`: what the panel polls, so it has a limit of its own per login. */
  @Get()
  @AddressCeiling(PER_ADDRESS_RUN_READS)
  @UseGuards(FirstScheduleThrottlerGuard)
  latest(@Query() query: FirstScheduleLatestQuery, @CurrentUser() user: AuthenticatedUser): Promise<{ run: FirstScheduleView | null }> {
    return this.runs.latest(query.academicYearId, user);
  }

  /** `POST /api/v1/first-schedule/:id/stop` — *Stoppa*: the step that is writing finishes, what is laid stays. 204. */
  @Post(':id/stop')
  @HttpCode(204)
  stop(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser): Promise<void> {
    return this.runs.stop(id, user);
  }

  /** `POST /api/v1/first-schedule/:id/continue` — *Fortsätt*: a stopped or failed run goes on from the tray as it stands. 202. */
  @Post(':id/continue')
  @HttpCode(202)
  continueRun(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser): Promise<{ runId: string }> {
    return this.runs.continueRun(id, user);
  }

  /** `POST /api/v1/first-schedule/:id/undo` — *Ångra allt*: the version saved before the run's first write restored, while the year holds what the run left. */
  @Post(':id/undo')
  @HttpCode(200)
  undo(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FirstScheduleUndoDto, @CurrentUser() user: AuthenticatedUser): Promise<RestoreResult> {
    return this.runs.undo(id, dto, user);
  }
}
