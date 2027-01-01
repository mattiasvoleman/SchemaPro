import { Controller, Get, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { AnyAdministrator } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { IntakePupilsQuery } from './dto/intake-pupils.query.dto';
import type { IntakeGapPupils, IntakeView } from './intake';
import { IntakeService } from './intake.service';

/**
 * Vad kom in (/admin/intake): what the school's base data holds and what is missing from it, counted against what
 * Generera and the steps after it ask for. The two routes here only read, and they read the active läsår, or the one that follows it
 * when `academicYearId` names that: its classes and pupils as the activation would leave them (prepared-year.ts). No other year.
 *
 * Every administrator reads, whatever the profile: the läsare and the huvudman's reader included. A teacher, a pupil and
 * a guardian have no route: the class guard stops them before the service. The page's answer is counts and the names of
 * classes, subjects and årskurser; it names no person, and holds no percentage of a post and no signature. The pupils of
 * the two gaps about pupils are a route of their own, asked for when somebody wants to see them, and that read is written
 * in the läslogg.
 */
@Controller('api/v1/intake')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@AnyAdministrator('Reads only: the route writes nothing.')
export class IntakeController {
  constructor(private readonly intake: IntakeService) {}

  @Get()
  read(
    @CurrentUser() user: AuthenticatedUser,
    @Query('academicYearId', new ParseUUIDPipe({ version: '4', optional: true })) academicYearId?: string,
  ): Promise<IntakeView> {
    return this.intake.read(user, academicYearId);
  }

  /** Every pupil of one of the two gaps about pupils, by class and name. */
  @Get('pupils')
  pupils(@CurrentUser() user: AuthenticatedUser, @Query() query: IntakePupilsQuery): Promise<IntakeGapPupils> {
    return this.intake.pupils(user, query.gap, query.academicYearId);
  }
}
