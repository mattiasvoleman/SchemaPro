import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { TodayService, type TodayView } from './today.service';

/** *I dag* on the start page: reads only, open to every administrator profile (an area decides who writes, and nothing here does). */
@Controller('api/v1/today')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
export class TodayController {
  constructor(private readonly today: TodayService) {}

  /** What waits today, in counts that name nobody. */
  @Get()
  overview(@CurrentUser() user: AuthenticatedUser): Promise<TodayView> {
    return this.today.overview(user);
  }
}
