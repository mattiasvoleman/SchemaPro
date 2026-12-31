import { Module } from '@nestjs/common';
import { GuardianAttendanceController } from './guardian-attendance.controller';
import { GuardianAttendanceService } from './guardian-attendance.service';

@Module({
  controllers: [GuardianAttendanceController],
  providers: [GuardianAttendanceService],
})
export class GuardianAttendanceModule {}
