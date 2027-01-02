import { Module } from '@nestjs/common';
import { LessonMovesModule } from '../lesson-moves/lesson-moves.module';
import { CalendarService } from './calendar.service';
import { CalendarLessonsController } from './calendar-lessons.controller';
import { CalendarLessonsService } from './calendar-lessons.service';
import { DayMoveService } from './day-move.service';
import { ExtraLessonService } from './extra-lesson.service';
import { MasterLessonsController } from './master-lessons.controller';
import { MasterLessonsService } from './master-lessons.service';
import { MassEditController } from './mass-edit.controller';
import { LessonSplitController } from './lesson-split.controller';
import { BlockCardSplitService } from './block-card-split.service';
import { LessonSplitService } from './lesson-split.service';
import { MassEditService } from './mass-edit.service';
import { PossibleTimesService } from './possible-times.service';
import { WhatFitsService } from './what-fits.service';
import { ScheduleVersionAnnouncer } from './schedule-version-announcer';
import { ScheduleVersionCheckService } from './schedule-version-check.service';
import { ScheduleVersionNamesService } from './schedule-version-names.service';
import { ScheduleVersionsController } from './schedule-versions.controller';
import { ScheduleVersionsService } from './schedule-versions.service';

@Module({
  imports: [LessonMovesModule],
  controllers: [
    // CalendarController (POST /calendar/publish) is registered by
    // PublicationModule, which logs and gates it.
    CalendarLessonsController,
    MasterLessonsController,
    LessonSplitController,
    MassEditController,
    ScheduleVersionsController,
  ],
  providers: [
    CalendarService,
    CalendarLessonsService,
    DayMoveService,
    ExtraLessonService,
    MasterLessonsService,
    LessonSplitService,
    BlockCardSplitService,
    MassEditService,
    PossibleTimesService,
    ScheduleVersionAnnouncer,
    ScheduleVersionCheckService,
    ScheduleVersionNamesService,
    ScheduleVersionsService,
    WhatFitsService,
  ],
  // The room optimisation snapshots the year inside its own apply transaction;
  // the cover board builds on the day operations (CoverModule).
  // The timetable import holds a file's lessons to the hand edit's clash rule.
  // Lägg det som går (board-fill) asks E3's question brick by brick and builds its world with the service's own reads.
  exports: [ScheduleVersionsService, CalendarService, CalendarLessonsService, MasterLessonsService, LessonSplitService, PossibleTimesService, WhatFitsService],
})
export class CalendarModule {}
