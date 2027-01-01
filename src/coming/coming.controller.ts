import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Area, Decides } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ComingService, type ComingSettingsAnswer, type ComingTaskAnswer, type ComingWarningAnswer, type StaffComing } from './coming.service';
import {
  ComingListQueryDto,
  ComingWarningQueryDto,
  CreateComingTaskDto,
  PutComingSettingsDto,
  UpdateComingTaskDto,
} from './dto/coming.dto';

/**
 * Kommande prov och inlämningar (20270419090000), staff.
 *
 *   GET    coming                 tasks, dated homework and laid exams of a range
 *   GET    coming/warning         what a task would be told, before it is saved
 *   POST   coming/tasks           a test or a hand-in
 *   PUT    coming/tasks/:id       changed, moved or called off
 *   DELETE coming/tasks/:id       removed, the day it was made
 *   GET    coming/settings        the school's weekly limit and whether the daily summary is on
 *   PUT    coming/settings        rektor's or a full administrator's
 *
 * A pupil and a guardian read theirs at GET family/coming. An administrator's write of a task is DRIFT's, as a lesson log's; one who teaches writes DRIFT too (only LASARE does not, and does
 * not teach). Who writes which task is the database's (app.writes_coming_task).
 */
@Controller('api/v1/coming')
@UseGuards(JwtAuthGuard, RolesGuard)
@Area('DRIFT')
export class ComingController {
  constructor(private readonly coming: ComingService) {}

  @Get()
  @Roles(Role.TEACHER, Role.SCHOOL_ADMIN)
  list(@Query() query: ComingListQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<StaffComing> {
    return this.coming.list(query, user);
  }

  @Get('warning')
  @Roles(Role.TEACHER, Role.SCHOOL_ADMIN)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  warning(@Query() query: ComingWarningQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<ComingWarningAnswer> {
    return this.coming.advise(query, user);
  }

  @Post('tasks')
  @Roles(Role.TEACHER, Role.SCHOOL_ADMIN)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  create(@Body() dto: CreateComingTaskDto, @CurrentUser() user: AuthenticatedUser): Promise<ComingTaskAnswer> {
    return this.coming.create(dto, user);
  }

  @Put('tasks/:id')
  @Roles(Role.TEACHER, Role.SCHOOL_ADMIN)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  update(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateComingTaskDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ComingTaskAnswer> {
    return this.coming.update(id, dto, user);
  }

  @Delete('tasks/:id')
  @HttpCode(204)
  @Roles(Role.TEACHER, Role.SCHOOL_ADMIN)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  remove(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @CurrentUser() user: AuthenticatedUser): Promise<void> {
    return this.coming.remove(id, user);
  }

  @Get('settings')
  @Roles(Role.TEACHER, Role.SCHOOL_ADMIN)
  settings(@CurrentUser() user: AuthenticatedUser): Promise<ComingSettingsAnswer> {
    return this.coming.settings(user);
  }

  @Put('settings')
  @Roles(Role.SCHOOL_ADMIN)
  @Decides()
  saveSettings(@Body() dto: PutComingSettingsDto, @CurrentUser() user: AuthenticatedUser): Promise<ComingSettingsAnswer> {
    return this.coming.saveSettings(dto, user);
  }
}
