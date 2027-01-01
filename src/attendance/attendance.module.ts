import { Module } from '@nestjs/common';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';
import { StudentAttendanceController } from './student-attendance.controller';
import { StudentAttendanceService } from './student-attendance.service';

@Module({
  controllers: [AttendanceController, StudentAttendanceController],
  providers: [AttendanceService, StudentAttendanceService],
})
export class AttendanceModule {}
