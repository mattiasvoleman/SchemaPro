import { Module } from '@nestjs/common';
import { CalendarModule } from '../calendar/calendar.module';
import { TeacherHandoverController } from './teacher-handover.controller';
import { TeacherHandoverService } from './teacher-handover.service';
import { TeacherHandoverSweep } from './teacher-handover.sweep';

/** En ny lärare tar över (V2a: pröva, V2b: the list and the sweep). The clash rule is the grundschema's own service. */
@Module({
  imports: [CalendarModule],
  controllers: [TeacherHandoverController],
  providers: [TeacherHandoverService, TeacherHandoverSweep],
})
export class TeacherHandoverModule {}
