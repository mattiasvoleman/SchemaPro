import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { HandoverPreviewDto } from './dto/handover-preview.dto';
import { UpcomingHandoversQuery } from './dto/upcoming-handovers.query.dto';
import type { HandoverPostView } from '../optimization/interfaces/week-check.interface';
import { TeacherHandoverService, type HandoverPreview } from './teacher-handover.service';

/**
 * En ny lärare tar över (V2). The handover touches the tjänstefördelning (planering) and the grundschema (schemaläggning), so both areas are asked: the same person could not do the
 * work by hand with one of them.
 */
@Controller('api/v1/teacher-handovers')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('PLANERING', 'SCHEMALAGGNING')
export class TeacherHandoverController {
  constructor(private readonly handovers: TeacherHandoverService) {}

  /**
   * `GET /api/v1/teacher-handovers/upcoming?academicYearId=` — the year's posts that change teacher ahead, by name: what a run that lays the whole year is asked
   * about before it starts (the question before Förslag; the check before Generera carries the same list).
   */
  @Get('upcoming')
  upcoming(@Query() query: UpcomingHandoversQuery, @CurrentUser() user: AuthenticatedUser): Promise<{ posts: HandoverPostView[] }> {
    return this.handovers.upcoming(query.academicYearId, user);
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
}
