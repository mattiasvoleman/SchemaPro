import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Area } from '../auth/decorators/area.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import {
  ScheduleVersionsService,
  type RestoreResult,
  type ScheduleVersionSummary,
  type VersionLesson,
} from './schedule-versions.service';
import { CreateScheduleVersionDto, RestoreScheduleVersionDto } from './dto/schedule-version.dto';

@Controller('api/v1/schedule-versions')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('SCHEMALAGGNING')
export class ScheduleVersionsController {
  constructor(private readonly versions: ScheduleVersionsService) {}

  /** `GET /api/v1/schedule-versions?academicYearId=…` — list saved snapshots. */
  @Get()
  list(
    @Query('academicYearId', new ParseUUIDPipe({ version: '4' }))
    academicYearId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ScheduleVersionSummary[]> {
    return this.versions.list(academicYearId, user);
  }

  /** `POST /api/v1/schedule-versions` — snapshot the current timetable. */
  @Post()
  create(
    @Body() dto: CreateScheduleVersionDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ScheduleVersionSummary> {
    return this.versions.create(dto.academicYearId, dto.name, user);
  }

  /** `GET /api/v1/schedule-versions/:id` — snapshot content (for diffs). */
  @Get(':id')
  get(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ScheduleVersionSummary & { lessons: VersionLesson[] }> {
    return this.versions.get(id, user);
  }

  /**
   * `POST /api/v1/schedule-versions/:id/restore` — replace the live timetable
   * with the snapshot. An automatic safety snapshot of the current state is
   * taken first, so a restore can always be reverted. In Direkt the restore is carried to the published lessons in the same transaction, and a
   * restore that would take lessons somebody had worked on is refused (409 RESTORE_LOSES_HAND_WORK) until the body says how many it knows of.
   */
  @Post(':id/restore')
  restore(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto?: RestoreScheduleVersionDto,
  ): Promise<RestoreResult> {
    return this.versions.restore(id, user, { confirmHandChanged: dto?.confirmHandChanged });
  }

  /** `DELETE /api/v1/schedule-versions/:id` — remove a snapshot. */
  @Delete(':id')
  remove(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ id: string }> {
    return this.versions.remove(id, user);
  }
}
