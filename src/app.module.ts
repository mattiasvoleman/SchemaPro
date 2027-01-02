import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import {
  ThrottlerModule,
  ThrottlerModuleOptions,
} from '@nestjs/throttler';
import {
  ClassSerializerInterceptor,
  ValidationPipe,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';

import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './auth/auth.module';
import { HealthModule } from './health/health.module';
import { JobsModule } from './jobs/jobs.module';
import { FamilyModule } from './family/family.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ImportModule } from './import/import.module';
import { ImportTemplatesModule } from './import-templates/import-templates.module';
import { ScheduleExchangeModule } from './schedule-exchange/exchange.module';
import { IntegrationModule } from './integration/integration.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { HuvudmanGuard } from './auth/huvudman.guard';
import { CallerThrottlerGuard, SWEEP_ABOVE } from './common/caller-throttler.guard';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { NulFreeTextPipe } from './common/nul-free-text.pipe';
import { LessonExclusionInterceptor } from './calendar/lesson-exclusion';
import { WindowedThrottlerStorage } from './common/windowed-throttler-storage';
import { OptimizationModule } from './optimization/optimization.module';
import { AttendanceModule } from './attendance/attendance.module';
import { LessonMovesModule } from './lesson-moves/lesson-moves.module';
import { ResourcesModule } from './resources/resources.module';
import { BoardTrayModule } from './board-tray/board-tray.module';
import { BoardFillModule } from './board-fill/board-fill.module';
import { RequirementPlacementsModule } from './requirement-placements/requirement-placements.module';
import { PupilChangesModule } from './pupil-changes/pupil-changes.module';
import { UsersModule } from './users/users.module';
import { CalendarModule } from './calendar/calendar.module';
import { SwapsModule } from './swaps/swaps.module';
import { FirstScheduleModule } from './first-schedule/first-schedule.module';
import { TeacherHandoverModule } from './teacher-handover/teacher-handover.module';
import { RoomBookingsModule } from './room-bookings/room-bookings.module';
import { LocalModule } from './local/local.module';
import { RealtimeModule } from './realtime/realtime.module';
import { StaffingModule } from './staffing/staffing.module';
import { TimplanModule } from './timplan/timplan.module';
import { PublicationModule } from './publication/publication.module';
import { YearRolloverModule } from './year-rollover/year-rollover.module';
import { CoverModule } from './cover/cover.module';
import { TodayModule } from './today/today.module';
import { CrisisModule } from './crisis/crisis.module';
import { CallHomeModule } from './call-home/call-home.module';
import { AbsenceWatchModule } from './absence-watch/absence-watch.module';
import { MealCountsModule } from './meal-counts/meal-counts.module';
import { IntakeModule } from './intake/intake.module';
import { SearchModule } from './search/search.module';
import { ReportingRateModule } from './reporting-rate/reporting-rate.module';
import { AbsenceStatsModule } from './absence-stats/absence-stats.module';
import { AckModule } from './ack/ack.module';
import { ClassTeacherModule } from './class-teacher/class-teacher.module';
import { ChecklistsModule } from './checklists/checklists.module';
import { SchoolDayModule } from './school-day/school-day.module';
import { ExamsModule } from './exams/exams.module';
import { AnalysisModule } from './analysis/analysis.module';
import { GallringModule } from './gallring/gallring.module';
import { SchoolExportModule } from './school-export/school-export.module';
import { AccessLogModule } from './access-log/access-log.module';
import { OpenApiModule } from './openapi/openapi.module';
import { SchoolUnitsModule } from './school-units/school-units.module';
import { HuvudmanModule } from './huvudman/huvudman.module';
import { SitesModule } from './sites/sites.module';
import { SharingModule } from './sharing/sharing.module';
import { LessonLogModule } from './lesson-log/lesson-log.module';
import { ComingModule } from './coming/coming.module';
import { GuardianAttendanceModule } from './guardian-attendance/guardian-attendance.module';
import { SchoolContactModule } from './school-contact/school-contact.module';
import { SchoolMenuModule } from './school-menu/school-menu.module';
import { SupervisionModule } from './supervision/supervision.module';
import { SignInModule } from './sign-in/sign-in.module';
import { CalendarFeedModule } from './calendar-feed/calendar-feed.module';
import type { ThrottleConfig } from './config/configuration';

/**
 * Root application module.
 *
 * ## Wiring summary
 *
 * | Concern                  | Provider                                     | Scope  |
 * |--------------------------|----------------------------------------------|--------|
 * | Config & env validation  | `AppConfigModule` (global, via ConfigModule)  | Global |
 * | Database + RLS           | `DatabaseModule` (global PrismaService)       | Global |
 * | Background jobs          | `JobsModule` (global JobRunner)               | Global |
 * | JWT authentication       | `AuthModule` (JwtStrategy + PassportModule)   | Global |
 * | Authentication guard     | `JwtAuthGuard` via APP_GUARD                  | Global |
 * | Huvudman's member guard  | `HuvudmanGuard` via APP_GUARD                 | Global |
 * | RBAC guard               | `RolesGuard` via APP_GUARD                    | Global |
 * | Rate limiting            | `ThrottlerModule` + `CallerThrottlerGuard`    | Global |
 * | Input validation         | `ValidationPipe` via APP_PIPE                 | Global |
 * | Error responses          | `HttpExceptionFilter` via APP_FILTER          | Global |
 * | Response serialization   | `ClassSerializerInterceptor` via APP_INTERCEPTOR | Global |
 *
 * ## Rate limiter — Redis upgrade path
 *
 * By default `ThrottlerModule` uses an in-memory store, which is correct for
 * a single-instance deployment. For horizontal scaling set `REDIS_URL` in the
 * environment. To activate the Redis store, install `@nestjs/throttler-storage-redis`
 * and swap the `storage` option below — no other code changes are required.
 *
 * ```ts
 * import { ThrottlerStorageRedisService } from '@nestjs/throttler-storage-redis';
 *
 * // inside useFactory:
 * storage: new ThrottlerStorageRedisService(config.redisUrl),
 * ```
 */
@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    JobsModule,
    AuthModule,
    HealthModule,
    FamilyModule,
    NotificationsModule,
    ImportModule,
    ImportTemplatesModule,
    ScheduleExchangeModule,
    IntegrationModule,

    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService): ThrottlerModuleOptions => {
        const throttle =
          configService.getOrThrow<ThrottleConfig>('throttle');

        // ---------------------------------------------------------------------------
        // Redis upgrade path (uncomment when REDIS_URL is configured):
        //
        // import { ThrottlerStorageRedisService } from '@nestjs/throttler-storage-redis';
        //
        // if (throttle.redisUrl) {
        //   return {
        //     throttlers: [{ ttl: throttle.ttlSeconds * 1000, limit: throttle.limit }],
        //     storage: new ThrottlerStorageRedisService(throttle.redisUrl),
        //   };
        // }
        // ---------------------------------------------------------------------------

        return {
          throttlers: [
            { ttl: throttle.ttlSeconds * 1000, limit: throttle.limit },
          ],
          // Not the library's in-memory store, which schedules a timer per
          // request and turns every burst's expiry into seconds of event-loop
          // work — see WindowedThrottlerStorage. A key is a login and a route, so
          // the idle ones are swept away.
          storage: new WindowedThrottlerStorage(Date.now, { sweepAbove: SWEEP_ABOVE }),
        };
      },
    }),

    OptimizationModule,
    AttendanceModule,
    LessonMovesModule,
    ResourcesModule,
    RequirementPlacementsModule,
    BoardTrayModule,
    BoardFillModule,
    UsersModule,
    PupilChangesModule,
    CalendarModule,
    SwapsModule,
    FirstScheduleModule,
    TeacherHandoverModule,
    RoomBookingsModule,
    LocalModule,
    RealtimeModule,
    StaffingModule,
    TimplanModule,
    YearRolloverModule,
    PublicationModule,
    CoverModule,
    TodayModule,
    CrisisModule,
    CallHomeModule,
    GallringModule,
    SchoolExportModule,
    AbsenceWatchModule,
    MealCountsModule,
    IntakeModule,
    SearchModule,
    ReportingRateModule,
    AbsenceStatsModule,
    AckModule,
    ChecklistsModule,
    SchoolDayModule,
    ExamsModule,
    ClassTeacherModule,
    AnalysisModule,
    AccessLogModule,
    OpenApiModule,
    SchoolUnitsModule,
    HuvudmanModule,
    SitesModule,
    SharingModule,
    LessonLogModule,
    ComingModule,
    GuardianAttendanceModule,
    SchoolContactModule,
    SchoolMenuModule,
    SupervisionModule,
    SignInModule,
    CalendarFeedModule,
  ],

  providers: [
    // Global guards are applied in order: authentication → roles → throttle.
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    // Huvudman: a member with no school named reaches the huvudman's own
    // routes and /me, and nothing else, before RolesGuard.
    {
      provide: APP_GUARD,
      useClass: HuvudmanGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: CallerThrottlerGuard,
    },
    // Strict validation for all incoming payloads.
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: false },
      }),
    },
    // P4, g433 L-3: after the ValidationPipe (which has a sentence of its own for the fields that have one), a NUL character (U+0000) in any text of the body, the query or the
    // path is a 400 TEXT_HAS_NUL_CHARACTER on every route: the database cannot store it, and a request that reached it was a 500 (src/common/nul-free-text.pipe.ts).
    {
      provide: APP_PIPE,
      useClass: NulFreeTextPipe,
    },
    // RFC-7807 error shape for all exceptions.
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
    // Strips properties decorated with @Exclude() from responses.
    {
      provide: APP_INTERCEPTOR,
      useClass: ClassSerializerInterceptor,
    },
    // D1: the database's refusal of a double booking (ML409, at the end of whichever write was running) is told as the hand edit tells a clash, with the other
    // lesson named, on every route (src/calendar/lesson-exclusion.ts).
    {
      provide: APP_INTERCEPTOR,
      useClass: LessonExclusionInterceptor,
    },
  ],
})
export class AppModule {}
