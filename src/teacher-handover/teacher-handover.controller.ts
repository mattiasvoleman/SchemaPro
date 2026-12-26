import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { HandoverPreviewDto } from './dto/handover-preview.dto';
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
   * `POST /api/v1/teacher-handovers/preview` — try a handover: what would change hands, what clashes, what the successor's tjänst becomes, and what happens to the dated lessons. It
   * writes nothing (a POST because it takes a selection).
   */
  @Post('preview')
  @HttpCode(200)
  preview(@Body() dto: HandoverPreviewDto, @CurrentUser() user: AuthenticatedUser): Promise<HandoverPreview> {
    return this.handovers.preview(dto, user);
  }
}
