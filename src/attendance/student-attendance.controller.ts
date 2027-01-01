import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { OwnAttendanceYearQueryDto } from './dto/own-attendance-year.dto';
import { OwnAttendance, OwnAttendanceYear, StudentAttendanceService } from './student-attendance.service';

/** The pupil's own attendance. A controller of its own: the staff's routes beside it are a teacher's and the school's. */
@Controller('api/v1/attendance')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.STUDENT)
export class StudentAttendanceController {
  constructor(private readonly attendance: StudentAttendanceService) {}

  /** `GET /api/v1/attendance/mine/year`: a läsår of the signed-in pupil's, by months. The query names the läsår and never a person. */
  @Get('mine/year')
  mineOfYear(@Query() query: OwnAttendanceYearQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<OwnAttendanceYear> {
    return this.attendance.year(user, query.yearId);
  }

  /** `GET /api/v1/attendance/mine`: the signed-in pupil's marks. It takes nothing: whose they are is the token's to say. */
  @Get('mine')
  mine(@CurrentUser() user: AuthenticatedUser): Promise<OwnAttendance> {
    return this.attendance.own(user);
  }
}
