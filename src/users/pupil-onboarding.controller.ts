import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { AnyAdministrator } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { PupilOnboarding } from './pupil-onboarding';
import { PupilOnboardingService } from './pupil-onboarding.service';

/** Ny elev: what is left to do for one pupil. Every administrator reads it; each change goes through the route that owns it. */
@Controller('api/v1/pupil-onboarding')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@AnyAdministrator('Reads only: the route writes nothing.')
export class PupilOnboardingController {
  constructor(private readonly onboarding: PupilOnboardingService) {}

  @Get(':studentId')
  read(
    @Param('studentId', new ParseUUIDPipe({ version: '4' })) studentId: string,
    @CurrentUser() user: AuthenticatedUser,
    /** The läsår of the halves and groups: the active one or the one that follows it. Without it, the class's own. */
    @Query('academicYearId', new ParseUUIDPipe({ version: '4', optional: true })) academicYearId?: string,
  ): Promise<PupilOnboarding> {
    return this.onboarding.read(studentId, user, academicYearId);
  }
}
