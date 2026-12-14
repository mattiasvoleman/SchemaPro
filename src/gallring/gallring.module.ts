import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { FixedCleaningsNoticeJob } from './fixed-cleanings-notice.job';
import { GallringController } from './gallring.controller';
import { GallringJob } from './gallring.job';
import { GallringService } from './gallring.service';

/**
 * Gallring: the school's retention decisions (/admin/dataskydd) and the
 * nightly job that applies them. Imports UsersModule for the auth
 * provider's admin API, which deletes a departed person's login before they
 * are pseudonymised. The job registers with the global JobRunner. A second, small job tells the administrators of a school that has not decided
 * that the fixed cleanings are paused from 2027-01-01 (FixedCleaningsNoticeJob, P4); it hands its notices to the global NotificationsService.
 */
@Module({
  imports: [UsersModule],
  controllers: [GallringController],
  providers: [GallringService, GallringJob, FixedCleaningsNoticeJob],
})
export class GallringModule {}
