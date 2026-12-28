import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { HandoverHistoryQuery } from './dto/handover-history.query.dto';
import { HandoverPreviewDto, HandoverRunQuery, HandoverStartDto } from './dto/handover-preview.dto';
import { UpcomingHandoversQuery } from './dto/upcoming-handovers.query.dto';
import type { HandoverPostView } from '../optimization/interfaces/week-check.interface';
import { TeacherHandoverJobService, type HandoverRunView, type Staying } from './teacher-handover.job';
import { TeacherHandoverService, type HandoverChange, type HandoverPreview } from './teacher-handover.service';

/**
 * En ny lärare tar över (V2). The handover touches the tjänstefördelning (planering) and the grundschema (schemaläggning), so both areas are asked: the same person could not do the
 * work by hand with one of them.
 */
@Controller('api/v1/teacher-handovers')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('PLANERING', 'SCHEMALAGGNING')
export class TeacherHandoverController {
  constructor(
    private readonly handovers: TeacherHandoverService,
    private readonly runs: TeacherHandoverJobService,
  ) {}

  /**
   * `GET /api/v1/teacher-handovers/upcoming?academicYearId=` — the year's posts that change teacher ahead, by name: what a run that lays the whole year is asked
   * about before it starts (the question before Förslag; the check before Generera carries the same list).
   */
  @Get('upcoming')
  upcoming(@Query() query: UpcomingHandoversQuery, @CurrentUser() user: AuthenticatedUser): Promise<{ posts: HandoverPostView[] }> {
    return this.handovers.upcoming(query.academicYearId, user);
  }

  /** `GET /api/v1/teacher-handovers/history?requirementId=` — the post's changes of teacher by a date: what the dialog that splits it into halves says. */
  @Get('history')
  history(@Query() query: HandoverHistoryQuery, @CurrentUser() user: AuthenticatedUser): Promise<{ changes: HandoverChange[] }> {
    return this.handovers.postHistory(query.requirementId, user);
  }

  /**
   * `POST /api/v1/teacher-handovers/preview` — try a handover: what would change hands, what clashes, what the successor's tjänst becomes, and what happens to the dated lessons. It
   * writes nothing (a POST because it takes a selection).
   */
  @Post('preview')
  @HttpCode(200)
  preview(@Body() dto: HandoverPreviewDto, @CurrentUser() user: AuthenticatedUser): Promise<HandoverPreview> {
    return this.handovers.preview(dto, user);
  }

  /**
   * `POST /api/v1/teacher-handovers` — start the handover that was tried (`hash` of the preview's answer), as a job. 202 with the run's id and what of the leaving
   * teacher's stays theirs; the run goes on after the answer. 409 TEACHER_HANDOVER_CHANGED, _CANNOT_RUN, _ACTIVE, _GENERATE_RUNNING or FIRST_SCHEDULE_RUNNING.
   */
  @Post()
  @HttpCode(202)
  start(@Body() dto: HandoverStartDto, @CurrentUser() user: AuthenticatedUser): Promise<{ runId: string; staying: Staying }> {
    return this.runs.start(dto, user);
  }

  /** `GET /api/v1/teacher-handovers?academicYearId=` — the year's latest run, or `{ run: null }`: what is written, what was left, and whether it can be continued or undone. */
  @Get()
  latest(@Query() query: HandoverRunQuery, @CurrentUser() user: AuthenticatedUser): Promise<{ run: HandoverRunView | null }> {
    return this.runs.latest(query.academicYearId, user);
  }

  /** `POST /api/v1/teacher-handovers/:id/stop` — *Stoppa*: the step that is writing finishes, what is handed over stays. 204. */
  @Post(':id/stop')
  @HttpCode(204)
  stop(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser): Promise<void> {
    return this.runs.stop(id, user);
  }

  /** `POST /api/v1/teacher-handovers/:id/continue` — *Fortsätt*: a stopped or failed run goes on. 202. */
  @Post(':id/continue')
  @HttpCode(202)
  continueRun(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser): Promise<{ runId: string }> {
    return this.runs.continueRun(id, user);
  }

  /** `POST /api/v1/teacher-handovers/:id/undo` — *Ångra allt*: what the run wrote put back, step by step, as a job. 202. */
  @Post(':id/undo')
  @HttpCode(202)
  undo(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser): Promise<{ runId: string }> {
    return this.runs.undo(id, user);
  }
}
