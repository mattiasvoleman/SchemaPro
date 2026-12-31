import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { Decides } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { ChildAttendanceQueryDto, GuardianAttendanceSettingsDto } from './dto/guardian-attendance.dto';
import {
  GuardianAttendanceService,
  type ChildAttendance,
  type GuardianAttendanceSettingsView,
} from './guardian-attendance.service';

/**
 * The child's attendance for the guardian, and the school's switch for it
 * (N1). Turning it is a decision: every administrator reads it, rektor or a
 * full administrator sets it, and the database's arm asks the same.
 */
@Controller('api/v1')
@UseGuards(JwtAuthGuard, RolesGuard)
export class GuardianAttendanceController {
  constructor(private readonly attendance: GuardianAttendanceService) {}

  @Get('family/attendance')
  @Roles(Role.GUARDIAN)
  child(@Query() query: ChildAttendanceQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<ChildAttendance> {
    return this.attendance.child(query.studentId, user);
  }

  @Get('guardian-attendance/settings')
  @Roles(Role.SCHOOL_ADMIN)
  settings(@CurrentUser() user: AuthenticatedUser): Promise<GuardianAttendanceSettingsView> {
    return this.attendance.settings(user);
  }

  @Put('guardian-attendance/settings')
  @Roles(Role.SCHOOL_ADMIN)
  @Decides()
  saveSettings(
    @Body() dto: GuardianAttendanceSettingsDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<GuardianAttendanceSettingsView> {
    return this.attendance.saveSettings(dto.shares, user);
  }
}
