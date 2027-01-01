import { Module } from '@nestjs/common';
import { InvitationChannelService } from './invitation-channel';
import { InvitationThrottlerGuard } from './invitation-throttler.guard';
import { MeController } from './me.controller';
import { MySchoolsService } from './my-schools.service';
import { PerLoginThrottlerGuard } from './per-login-throttler.guard';
import { PersonProtectionsController } from './person-protections.controller';
import { PersonProtectionsService } from './person-protections';
import { PupilOnboardingController } from './pupil-onboarding.controller';
import { PupilOnboardingService } from './pupil-onboarding.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { SupabaseAdminService } from './supabase-admin.service';

/**
 * Admin-only user management. Combines Supabase identity lifecycle (invite /
 * delete via the service-role key) with the tenant `Users` catalog row that
 * drives RLS role + school resolution. Exports SupabaseAdminService for
 * gallring, which deletes a departed person's login before pseudonymising
 * them. And the signed-in person's own schools, for the school switcher
 * (MeController, Flera skolor per inloggning). And the marks of a protected
 * identity (PersonProtectionsController, 20270107090000). And what is left to
 * do for one pupil (PupilOnboardingController, Ny elev).
 */
@Module({
  controllers: [UsersController, MeController, PersonProtectionsController, PupilOnboardingController],
  exports: [UsersService, SupabaseAdminService, PersonProtectionsService],
  providers: [
    UsersService,
    SupabaseAdminService,
    InvitationChannelService,
    InvitationThrottlerGuard,
    MySchoolsService,
    PerLoginThrottlerGuard,
    PersonProtectionsService,
    PupilOnboardingService,
  ],
})
export class UsersModule {}
