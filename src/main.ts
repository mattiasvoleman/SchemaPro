import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { configureHttpEdge } from './common/http-defaults';
import { watchLoopStalls } from './common/loop-stall';
import { StartupLogger } from './config/startup-logger';
import { PrismaService } from './database/prisma.service';
import { logRoundTrip, ROUND_TRIP_DELAY_MS } from './database/round-trip';
import { CorsIoAdapter } from './realtime/cors-io.adapter';
import type { AppConfig } from './config/configuration';

async function bootstrap(): Promise<void> {
  // `error`, `warn` and `log` (structured logging of requests is the exception
  // filter's and the services' own Logger calls), with Nest's line per route and
  // module counted rather than written: Railway keeps 500 lines a second and
  // dropped some of every start (config/startup-logger.ts).
  const startup = new StartupLogger();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: startup });

  const configService = app.get(ConfigService);
  const appConfig = configService.getOrThrow<AppConfig>('app');

  // CORS (only the origins configured in the environment) and the body limits, in that order and shared with the e2e harness so
  // both run identically: see configureHttpEdge.
  configureHttpEdge(app, appConfig.corsOrigins);

  // Trust the first proxy hop when running behind a load balancer or API
  // gateway, so that `req.ip` reflects the real client IP (used by throttler).
  app.set('trust proxy', 1);

  // Global prefix is handled per-route (api/v1/*) for explicit versioning.

  // Apply the HTTP CORS allowlist to the Socket.IO gateway as well.
  app.useWebSocketAdapter(new CorsIoAdapter(app));

  // SIGTERM (a redeploy) runs the modules' shutdown hooks before the process
  // goes. Without it Nest never calls them outside app.close(): a
  // schemaförslag run in flight was left RUNNING until its lease ran out
  // instead of being marked CANDIDATE_RUN_INTERRUPTED at once. In order: the
  // destroy hooks (that mark, and the jobs stopping their timers), then the
  // HTTP server closes and waits for the requests in flight, then
  // PrismaService disconnects (onApplicationShutdown). The platform must leave
  // a few seconds between SIGTERM and SIGKILL for this to land (docs/DEPLOYMENT.md).
  app.enableShutdownHooks();

  const port = appConfig.port;
  await app.listen(port);

  const logger = new Logger('Bootstrap');
  logger.log(`Rastra API running on port ${port} [${appConfig.nodeEnv}]`);
  logger.log(startup.startupSummary());

  // A stall of the one process's event loop, more than a second, is one line, at most one a minute (common/loop-stall.ts). Started after the start, whose own work is not one.
  watchLoopStalls(logger);

  // What a statement costs to the database and back, once, in the log (round-trip.ts). Not awaited, and everything that could fail is inside the query, whose failure is
  // one line: a throw here would end the process (below). The timer does not hold a process that is shutting down.
  setTimeout(() => void logRoundTrip(() => app.get(PrismaService).$queryRaw`SELECT 1`, logger), ROUND_TRIP_DELAY_MS).unref();
}

bootstrap().catch((error: unknown) => {
  const logger = new Logger('Bootstrap');
  logger.error('Fatal error during bootstrap', error instanceof Error ? error.stack : String(error));
  process.exit(1);
});
