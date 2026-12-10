import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { STARTUP_LINE_CONTEXTS, StartupLogger } from './startup-logger';

/** Everything written to the terminal while `work` runs, as one string. */
function written(work: () => void): string {
  let out = '';
  const stdout = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => ((out += String(chunk)), true));
  const stderr = jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => ((out += String(chunk)), true));
  try {
    work();
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
  return out;
}

describe('StartupLogger', () => {
  let startup: StartupLogger;

  beforeEach(() => {
    startup = new StartupLogger();
    Logger.overrideLogger(startup);
  });

  afterAll(() => Logger.overrideLogger(new ConsoleLogger()));

  it('does not write the line Nest writes for every route, controller and module, and counts them', () => {
    const out = written(() => {
      new Logger('RoutesResolver').log('HealthController {/health}:');
      new Logger('RouterExplorer').log('Mapped {/health, GET} route');
      new Logger('RouterExplorer').log('Mapped {/health/ready, GET} route');
      new Logger('InstanceLoader').log('HealthModule dependencies initialized');
    });
    expect(out).toBe('');
    expect(startup.startupSummary()).toContain('Mapped 2 routes of 1 controllers and initialised 1 modules');
  });

  // The point of quieting only `log`: a route that fails to map, a module that cannot be built, says so.
  it.each([...STARTUP_LINE_CONTEXTS])('writes an error and a warning of %s as ever', (context) => {
    const out = written(() => {
      new Logger(context).error('it failed', 'at here');
      new Logger(context).warn('careful');
    });
    expect(out).toContain('it failed');
    expect(out).toContain('at here');
    expect(out).toContain('careful');
    expect(out).toContain(`[${context}]`);
  });

  it('writes every other line, with its context', () => {
    const out = written(() => {
      new Logger('Bootstrap').log('Rastra API running');
      new Logger('PrismaService').log('Prisma connected.');
      startup.log('with no context');
    });
    expect(out).toContain('Rastra API running');
    expect(out).toContain('[Bootstrap]');
    expect(out).toContain('[PrismaService]');
    expect(out).toContain('with no context');
  });

  it('writes no `debug` or `verbose` line, as the API never has', () => {
    const out = written(() => {
      new Logger('Bootstrap').debug('detail');
      new Logger('Bootstrap').verbose('more');
    });
    expect(out).toBe('');
  });
});

describe('main.ts', () => {
  const main = readFileSync(join(__dirname, '..', 'main.ts'), 'utf8');

  it('starts Nest with this logger, so that the route lines never reach the log', () => {
    expect(main).toContain('const startup = new StartupLogger();\n  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: startup });');
  });

  it('says what it quieted, after the line that says it is running', () => {
    expect(main).toContain("logger.log(`Rastra API running on port ${port} [${appConfig.nodeEnv}]`);\n  logger.log(startup.startupSummary());");
  });
});
