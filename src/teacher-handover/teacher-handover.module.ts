import { Module } from '@nestjs/common';
import { CalendarModule } from '../calendar/calendar.module';
import { TeacherHandoverController } from './teacher-handover.controller';
import { TeacherHandoverService } from './teacher-handover.service';

/** En ny lärare tar över (V2a: pröva). The clash rule is the grundschema's own service. */
@Module({
  imports: [CalendarModule],
  controllers: [TeacherHandoverController],
  providers: [TeacherHandoverService],
})
export class TeacherHandoverModule {}
