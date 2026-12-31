import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { FamilyComingQueryDto } from '../coming/dto/coming.dto';
import { FamilyComingService, type FamilyComing } from './family-coming.service';

/**
 * A pupil's coming tests, hand-ins, homework and laid exams as the school shows them to the family: a guardian their children's, a pupil their own, an administrator any pupil's. The staff's
 * door is GET coming (coming/coming.controller.ts).
 */
@Controller('api/v1/family/coming')
@UseGuards(JwtAuthGuard, RolesGuard)
export class FamilyComingController {
  constructor(private readonly coming: FamilyComingService) {}

  @Get()
  @Roles(Role.GUARDIAN, Role.SCHOOL_ADMIN, Role.STUDENT)
  childComing(@Query() query: FamilyComingQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<FamilyComing> {
    return this.coming.coming(query, user);
  }
}
