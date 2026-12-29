import { Module } from '@nestjs/common';
import { CalendarModule } from '../calendar/calendar.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TeacherHandoverController } from './teacher-handover.controller';
import { TeacherHandoverJobService } from './teacher-handover.job';
import { TeacherHandoverService } from './teacher-handover.service';
import { TeacherHandoverSweep } from './teacher-handover.sweep';

/** En ny lärare tar över (V2a: pröva, V2b: the job, the list and the sweep). The clash rule and the writers of lessons are the grundschema's own services. */
@Module({
  imports: [CalendarModule, NotificationsModule],
  controllers: [TeacherHandoverController],
  providers: [TeacherHandoverService, TeacherHandoverSweep, TeacherHandoverJobService],
})
export class TeacherHandoverModule {}
