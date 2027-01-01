import { Module } from '@nestjs/common';
import { PupilChangeCountsController, PupilChangesController } from './pupil-changes.controller';
import { PupilChangesJob } from './pupil-changes.job';
import { PupilChangesService } from './pupil-changes.service';

/** Classes and ends from a date (E3a). NotificationsService and JobRunner are global. */
@Module({
  controllers: [PupilChangeCountsController, PupilChangesController],
  providers: [PupilChangesService, PupilChangesJob],
})
export class PupilChangesModule {}
