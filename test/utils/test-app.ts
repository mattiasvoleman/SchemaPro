import 'reflect-metadata';
import {
  CanActivate,
  ClassSerializerInterceptor,
  ExecutionContext,
  Global,
  Injectable,
  Module,
  UnauthorizedException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import {
  APP_FILTER,
  APP_GUARD,
  APP_INTERCEPTOR,
  APP_PIPE,
  Reflector,
} from '@nestjs/core';
import { DiscoveryModule } from '@nestjs/core';
import { HttpService } from '@nestjs/axios';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureHttpEdge } from '../../src/common/http-defaults';
import { NulFreeTextPipe } from '../../src/common/nul-free-text.pipe';
import { ThrottlerModule } from '@nestjs/throttler';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { of } from 'rxjs';
import type { Request } from 'express';
import { AppConfigModule } from '../../src/config/config.module';
import { DatabaseModule } from '../../src/database/database.module';
import { HttpExceptionFilter } from '../../src/common/filters/http-exception.filter';
import { AddressThrottlerGuard } from '../../src/common/address-throttler.guard';
import { WindowedThrottlerStorage } from '../../src/common/windowed-throttler-storage';
import { RolesGuard } from '../../src/auth/roles.guard';
import { HuvudmanGuard } from '../../src/auth/huvudman.guard';
import { IS_PUBLIC_KEY } from '../../src/auth/decorators/public.decorator';
import { OUTBOUND_STORE } from '../../src/notifications/notification-queue';
import { NotificationsModule } from '../../src/notifications/notifications.module';
import { MemoryOutbound } from './outbound-memory';
import { AttendanceModule } from '../../src/attendance/attendance.module';
import { ResourcesModule } from '../../src/resources/resources.module';
import { BoardTrayModule } from '../../src/board-tray/board-tray.module';
import { BoardFillModule } from '../../src/board-fill/board-fill.module';
import { RequirementPlacementsModule } from '../../src/requirement-placements/requirement-placements.module';
import { CalendarModule } from '../../src/calendar/calendar.module';
import { SwapsModule } from '../../src/swaps/swaps.module';
import { FirstScheduleModule } from '../../src/first-schedule/first-schedule.module';
import { TeacherHandoverModule } from '../../src/teacher-handover/teacher-handover.module';
import { UsersModule } from '../../src/users/users.module';
import { PupilChangesModule } from '../../src/pupil-changes/pupil-changes.module';
import { ImportModule } from '../../src/import/import.module';
import { ImportTemplatesModule } from '../../src/import-templates/import-templates.module';
import { ScheduleExchangeModule } from '../../src/schedule-exchange/exchange.module';
import { OptimizationModule } from '../../src/optimization/optimization.module';
import { IntegrationModule } from '../../src/integration/integration.module';
import { FamilyModule } from '../../src/family/family.module';
import { RoomBookingsModule } from '../../src/room-bookings/room-bookings.module';
import { LocalModule } from '../../src/local/local.module';
import { HealthModule } from '../../src/health/health.module';
import { StaffingModule } from '../../src/staffing/staffing.module';
import { TimplanModule } from '../../src/timplan/timplan.module';
import { YearRolloverModule } from '../../src/year-rollover/year-rollover.module';
import { PublicationModule } from '../../src/publication/publication.module';
import { CoverModule } from '../../src/cover/cover.module';
import { CrisisModule } from '../../src/crisis/crisis.module';
import { CallHomeModule } from '../../src/call-home/call-home.module';
import { TodayModule } from '../../src/today/today.module';
import { SignInModule } from '../../src/sign-in/sign-in.module';
import { SchoolUnitsModule } from '../../src/school-units/school-units.module';
import { SitesModule } from '../../src/sites/sites.module';
import { SharingModule } from '../../src/sharing/sharing.module';
import { LessonLogModule } from '../../src/lesson-log/lesson-log.module';
import { ComingModule } from '../../src/coming/coming.module';
import { GuardianAttendanceModule } from '../../src/guardian-attendance/guardian-attendance.module';
import { SupervisionModule } from '../../src/supervision/supervision.module';
import { AbsenceWatchModule } from '../../src/absence-watch/absence-watch.module';
import { MealCountsModule } from '../../src/meal-counts/meal-counts.module';
import { IntakeModule } from '../../src/intake/intake.module';
import { SearchModule } from '../../src/search/search.module';
import { ReportingRateModule } from '../../src/reporting-rate/reporting-rate.module';
import { AbsenceStatsModule } from '../../src/absence-stats/absence-stats.module';
import { AckModule } from '../../src/ack/ack.module';
import { LessonMovesModule } from '../../src/lesson-moves/lesson-moves.module';
import { ChecklistsModule } from '../../src/checklists/checklists.module';
import { SchoolContactModule } from '../../src/school-contact/school-contact.module';
import { SchoolMenuModule } from '../../src/school-menu/school-menu.module';
import { SchoolDayModule } from '../../src/school-day/school-day.module';
import { ExamsModule } from '../../src/exams/exams.module';
import { ClassTeacherModule } from '../../src/class-teacher/class-teacher.module';
import { AnalysisModule } from '../../src/analysis/analysis.module';
import { GallringModule } from '../../src/gallring/gallring.module';
import { SchoolExportModule } from '../../src/school-export/school-export.module';
import { CalendarFeedModule } from '../../src/calendar-feed/calendar-feed.module';
import { HuvudmanModule } from '../../src/huvudman/huvudman.module';
import { AccessLogModule } from '../../src/access-log/access-log.module';
import { OpenApiModule } from '../../src/openapi/openapi.module';
import { JwtAuthGuard } from '../../src/auth/jwt-auth.guard';
import { PrismaService } from '../../src/database/prisma.service';
import { RealtimeService } from '../../src/realtime/realtime.service';
import { SupabaseAdminService } from '../../src/users/supabase-admin.service';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { createPrismaMock, createTxMock, type TxMock } from './prisma-mock';

export type { TxMock };

/**
 * E2E harness: boots every production feature module with the real routing
 * table, validation pipe, RFC-7807 exception filter, RBAC guard and response
 * serializer. What a unit spec cannot see — a route that does not resolve, a
 * DTO that rejects the payload the browser actually sends, a missing @Roles —
 * fails here.
 *
 * Substitutions keep the suite hermetic; each replaces an out-of-process
 * dependency, never the code under test:
 *
 *  - `PrismaService` → in-memory mock, so no database is required. `withRls`
 *    still funnels every data access through a single entry point, mirroring
 *    production call shapes.
 *  - JWT verification → a header-driven fake: tests pass the principal as JSON
 *    in the `x-test-user` header. RolesGuard runs for real.
 *  - `HttpService` → the solver call the optimization proxy would make.
 *  - `SupabaseAdminService` → the identity invites a people import fans out.
 *
 * The throttler is OFF by default: its counters are process-wide, so a shared
 * limiter would make unrelated specs fail each other depending on order. Boot
 * with `{ throttle: true }` in a spec that asserts a limit, and give that spec
 * its own app.
 */

@Injectable()
class HeaderAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // Mirrors JwtAuthGuard: @Public() routes (health probes, the SS12000
    // endpoints behind their own key guard) carry no principal at all, and a
    // harness that demanded one would make them untestable here.
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers['x-test-user'];
    if (typeof header !== 'string' || header.length === 0) {
      throw new UnauthorizedException('Missing test principal.');
    }
    request.user = JSON.parse(header) as AuthenticatedUser;
    return true;
  }
}

/**
 * Stands in for the production (global) RealtimeModule so no Socket.IO
 * server is created in tests. Broadcasts become no-op jest mocks.
 */
@Global()
@Module({
  providers: [
    {
      provide: RealtimeService,
      // Derived from the class rather than hand-listed: a broadcast method
      // added later is stubbed the moment it exists, instead of surfacing as
      // "notifyX is not a function" in whichever spec happens to hit it.
      useValue: Object.fromEntries(
        Object.getOwnPropertyNames(RealtimeService.prototype)
          .filter((name) => name !== 'constructor')
          .map((name) => [name, jest.fn()]),
      ),
    },
  ],
  exports: [RealtimeService],
})
class TestRealtimeModule {}

/** The one origin the harness's CORS allows, as production allows the web's (CORS_ORIGINS). */
export const TEST_ORIGIN = 'http://localhost:3000';

/** The feature modules, in the order AppModule declares them. */
export const FEATURE_MODULES = [
  // Test-only, and behaviour-free: it exposes the routing table so
  // route-guards.e2e-spec.ts can assert over every route rather than the
  // handful somebody remembered to write a spec for.
  DiscoveryModule,
  AppConfigModule,
  DatabaseModule,
  TestRealtimeModule,
  // @Global in production; feature services inject it directly, so the test
  // graph needs it imported explicitly or their constructors cannot resolve.
  NotificationsModule,
  HealthModule,
  FamilyModule,
  ImportModule,
  ImportTemplatesModule,
  ScheduleExchangeModule,
  IntegrationModule,
  OptimizationModule,
  AttendanceModule,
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
  StaffingModule,
  TimplanModule,
  YearRolloverModule,
  PublicationModule,
  CalendarFeedModule,
  CoverModule,
  TodayModule,
  CrisisModule,
  CallHomeModule,
  SchoolUnitsModule,
  SitesModule,
  SharingModule,
  LessonLogModule,
  ComingModule,
  GuardianAttendanceModule,
  SupervisionModule,
  // Without JobsModule: GallringJob takes the runner as @Optional and
  // registers nothing, so the controller is routed and no timer starts.
  GallringModule,
  // Hela skolans data: its job is @Optional on the runner and the setup turns it off, as the gallring's.
  SchoolExportModule,
  // Frånvarobevakning's job is @Optional on the runner too, and the setup turns it off.
  AbsenceWatchModule,
  MealCountsModule,
  // Rapporteringsgrad's job is @Optional on the runner too, and the setup turns it off.
  IntakeModule,
  SearchModule,
  ReportingRateModule,
  // Frånvarostatistik's job likewise.
  AbsenceStatsModule,
  AckModule,
  // Elevens lektion för dagen: moves a pupil to a parallel lesson for a day; no timer.
  LessonMovesModule,
  ChecklistsModule,
  SchoolContactModule,
  SchoolMenuModule,
  SchoolDayModule,
  ExamsModule,
  ClassTeacherModule,
  AnalysisModule,
  SignInModule,
  HuvudmanModule,
  AccessLogModule,
  OpenApiModule,
];

/** Everything global AppModule applies, minus the throttler (see below). */
export const GLOBAL_PROVIDERS = [
  { provide: APP_GUARD, useClass: HeaderAuthGuard },
  { provide: APP_GUARD, useClass: HuvudmanGuard },
  { provide: APP_GUARD, useClass: RolesGuard },
  {
    provide: APP_PIPE,
    useValue: new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  },
  // P4, g433 L-3: the same second pipe as AppModule's, after the ValidationPipe (src/common/nul-free-text.pipe.ts).
  { provide: APP_PIPE, useClass: NulFreeTextPipe },
  { provide: APP_FILTER, useClass: HttpExceptionFilter },
  { provide: APP_INTERCEPTOR, useClass: ClassSerializerInterceptor },
];

@Module({ imports: FEATURE_MODULES, providers: GLOBAL_PROVIDERS })
class TestAppModule {}

/**
 * Same graph plus the global limit per address, the class AppModule provides (AddressThrottlerGuard), configured from the environment
 * exactly as AppModule does. Only a spec that asserts a rate limit boots this.
 */
@Module({
  imports: [
    ...FEATURE_MODULES,
    ThrottlerModule.forRoot({
      throttlers: [
        {
          ttl: Number(process.env['THROTTLE_TTL_SECONDS'] ?? 60) * 1000,
          limit: Number(process.env['THROTTLE_LIMIT'] ?? 1000),
        },
      ],
      // The store AppModule uses, so a 429 asserted here is production's.
      storage: new WindowedThrottlerStorage(),
    }),
  ],
  providers: [
    ...GLOBAL_PROVIDERS,
    { provide: APP_GUARD, useClass: AddressThrottlerGuard },
  ],
})
class ThrottledTestAppModule {}

/** Stand-in for the identity provider a people import invites through. */
export interface SupabaseAdminMock {
  /**
   * True by default, so the harness takes the production path. Left false,
   * UsersService quietly falls back to a placeholder authId — a development
   * convenience that would make every invite assertion pass vacuously.
   */
  isConfigured: boolean;
  inviteUser: jest.Mock;
  resendInvitation: jest.Mock;
  changeUserEmail: jest.Mock;
  deleteUser: jest.Mock;
  deleteOwnedUser: jest.Mock;
  /** Huvudman: the mark on a member's login (SupabaseAdminService.markHuvudman). */
  markHuvudman: jest.Mock;
}

/** Stand-in for the outbound call to the CP-SAT service. */
export interface HttpServiceMock {
  post: jest.Mock;
  get: jest.Mock;
}

export interface TestHarness {
  app: INestApplication;
  tx: TxMock;
  /** The PrismaService stand-in, for a spec that asks which principal a read took. */
  prisma: ReturnType<typeof createPrismaMock>;
  http: HttpServiceMock;
  supabase: SupabaseAdminMock;
  /**
   * The outgoing queue (OutboundNotices), in memory: what the delivery writes after a commit and takes up again. A spec that wants a
   * mail says who has an address (`outbound.directory.set(userId, address)`), as the database says it when a row is planned.
   */
  outbound: MemoryOutbound;
  close: () => Promise<void>;
}

export interface TestAppOptions {
  /**
   * Boot with the production rate limiter. Off by default — the limiter keeps
   * process-wide counters, so sharing one across specs makes them fail each
   * other by execution order rather than by behaviour.
   */
  throttle?: boolean;
  /**
   * Further substitutions on the module before it compiles — for a spec
   * whose out-of-process dependency is its own (the SS12000 sync's outbound
   * trust: the local mock provider's test CA). Never the code under test.
   */
  configure?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
}

export function asUser(user: Partial<AuthenticatedUser>): string {
  // An administrator is a full one unless the spec says otherwise, as every
  // administrator became on the day profiles arrived (20261110090000).
  const administrator = (user.role ?? 'SCHOOL_ADMIN') === 'SCHOOL_ADMIN';
  return JSON.stringify({
    authId: '11111111-1111-4111-8111-111111111111',
    role: 'SCHOOL_ADMIN',
    userId: '22222222-2222-4222-8222-222222222222',
    schoolId: '33333333-3333-4333-8333-333333333333',
    ...(administrator ? { adminProfile: 'FULL', hrRead: false } : {}),
    ...user,
  });
}

export async function createTestApp(
  options: TestAppOptions = {},
): Promise<TestHarness> {
  // Environment defaults live in test/setup-env.ts (jest setupFiles) because
  // ConfigModule validates the environment at import time.
  const txProxy = createTxMock();
  const prismaMock = createPrismaMock(txProxy);

  // Default to a shape the optimization proxy can consume, so a spec that only
  // cares about routing and RBAC needs no stubbing of its own.
  const http: HttpServiceMock = {
    post: jest.fn(() => of({ data: { status: 'OPTIMAL', lessons: [] } })),
    get: jest.fn(() => of({ data: {} })),
  };
  const supabase: SupabaseAdminMock = {
    isConfigured: true,
    inviteUser: jest.fn(async () => ({
      authId: '11111111-1111-4111-8111-111111111111',
      emailSent: true,
    })),
    resendInvitation: jest.fn(async () => undefined),
    changeUserEmail: jest.fn(async () => ({ outcome: 'unchanged', confirmed: true })),
    deleteUser: jest.fn(async () => undefined),
    deleteOwnedUser: jest.fn(async () => 'deleted'),
    markHuvudman: jest.fn(async () => undefined),
  };

  const outbound = new MemoryOutbound();
  const builder: TestingModuleBuilder = Test.createTestingModule({
    imports: [options.throttle ? ThrottledTestAppModule : TestAppModule],
  })
    .overrideProvider(OUTBOUND_STORE)
    .useValue(outbound)
    .overrideProvider(PrismaService)
    .useValue(prismaMock)
    .overrideProvider(HttpService)
    .useValue(http)
    .overrideProvider(SupabaseAdminService)
    .useValue(supabase)
    // Controllers also reference JwtAuthGuard directly via @UseGuards.
    .overrideGuard(JwtAuthGuard)
    .useClass(HeaderAuthGuard);

  const moduleRef = await (options.configure ? options.configure(builder) : builder).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  // Production's CORS and body limits, applied the same way main.ts applies them: a
  // harness with different limits cannot see a payload the real API rejects, nor an answer a browser would not be shown.
  configureHttpEdge(app, [TEST_ORIGIN]);
  await app.init();
  // LISTENING, ON THE LOOPBACK ADDRESS, ONCE. Given a server that is not listening, supertest starts it for each request with
  // `listen(0)`, which binds the wildcard address, and asks it at 127.0.0.1:<port>. On macOS a request to 127.0.0.1:<port> goes to
  // whichever process holds that very port on 127.0.0.1 before a wildcard bind on it: other servers on this machine's loopback
  // (the desktop app's own, other sessions' dev servers and stubs) answer a request meant for this app, and answer 404 "not found"
  // (text/plain, no Express headers), or hang up. Measured on this Mac (omgång 12, B9): 8 to 14 requests of 20 000 on a fresh
  // `listen(0)` were answered by another process, always on the port of one of the listeners on 127.0.0.1 and with the same
  // body; none of 9 000 on `listen(0, '127.0.0.1')`. A route sweep of 400 requests meets one in about a fifth of its runs, which
  // is the "404 undefined" and "socket hang up" of the e2e suites under load (memory e2e-socket-hang-up-flake): never the code.
  // `unref`: a spec that forgets `close()` must not keep the worker alive.
  await app.listen(0, '127.0.0.1');
  (app.getHttpServer() as { unref?: () => void }).unref?.();

  return {
    app,
    tx: txProxy,
    prisma: prismaMock,
    http,
    supabase,
    outbound,
    close: async () => {
      await app.close();
    },
  };
}
