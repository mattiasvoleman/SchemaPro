import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { BulkResult } from '../common/bulk';
import { BulkPlanMoveDto, PlanPupilChangeDto } from './dto/pupil-change.dto';
import { PupilChangesService, type PlannedMovesConsequences, type PupilChangeView } from './pupil-changes.service';

const uuid = new ParseUUIDPipe({ version: '4' });

/** What the waiting changes say about the classes, for the classes page, and the change planned for many pupils at once. */
@Controller('api/v1/pupil-changes')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
export class PupilChangeCountsController {
  constructor(private readonly changes: PupilChangesService) {}

  @Get('arrivals')
  arrivals(@CurrentUser() user: AuthenticatedUser): Promise<{ byClass: Record<string, number> }> {
    return this.changes.arrivals(user);
  }

  /** Massflytt from a day, all or nothing; with dryRun what would be planned and what would not, and why. */
  @Post('bulk')
  @HttpCode(HttpStatus.OK)
  @Area('PERSONAL')
  planMoves(@Body() dto: BulkPlanMoveDto, @CurrentUser() user: AuthenticatedUser): Promise<BulkResult<PlannedMovesConsequences>> {
    return this.changes.planMoves(dto, user);
  }
}

/** A pupil's waiting class change and end, on the person's row (Kommande ändringar). */
@Controller('api/v1/users/:id/changes')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('PERSONAL')
export class PupilChangesController {
  constructor(private readonly changes: PupilChangesService) {}

  @Get()
  list(@Param('id', uuid) id: string, @CurrentUser() user: AuthenticatedUser): Promise<PupilChangeView[]> {
    return this.changes.list(id, user);
  }

  /** Plans a class change or an end, in place of a waiting one of the same sort. */
  @Put()
  plan(
    @Param('id', uuid) id: string,
    @Body() dto: PlanPupilChangeDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<PupilChangeView[]> {
    return this.changes.plan(id, dto, user);
  }

  @Delete(':changeId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @Param('id', uuid) id: string,
    @Param('changeId', uuid) changeId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    return this.changes.remove(id, changeId, user);
  }

  /** "Gör nu": the change is made today. */
  @Post(':changeId/apply')
  @HttpCode(HttpStatus.OK)
  applyNow(
    @Param('id', uuid) id: string,
    @Param('changeId', uuid) changeId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<PupilChangeView[]> {
    return this.changes.applyNow(id, changeId, user);
  }
}
