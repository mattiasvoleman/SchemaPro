import { ConsoleLogger, Logger } from '@nestjs/common';
import { StartupLogger } from '../src/config/startup-logger';
import { createTestApp, type TestHarness } from './utils/test-app';

/*
 * WHAT A START WRITES, OVER THE REAL MODULE GRAPH. Railway keeps 500 log lines a second and replica; the API wrote 792 in its first second
 * (its route and module lines), so some of every start was dropped. The harness boots the same feature modules as AppModule
 * (app-graph.e2e-spec.ts holds it to that), with main.ts's logger.
 */
describe('The lines of a start (e2e)', () => {
  let harness: TestHarness;
  let startup: StartupLogger;
  let lines: string[] = [];

  beforeAll(async () => {
    startup = new StartupLogger();
    let out = '';
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => ((out += String(chunk)), true));
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => ((out += String(chunk)), true));
    try {
      harness = await createTestApp({ configure: (builder) => builder.setLogger(startup) });
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
    lines = out.split('\n').filter((line) => line.trim() !== '');
  });

  afterAll(async () => {
    await harness.close();
    Logger.overrideLogger(new ConsoleLogger());
  });

  it('is far under what Railway keeps of a second, and holds no line for a route or a module', () => {
    expect(lines.length).toBeLessThan(100);
    expect(lines.filter((line) => /Mapped \{|dependencies initialized|\[RouterExplorer\]|\[RoutesResolver\]|\[InstanceLoader\]/.test(line))).toEqual([]);
  });

  // That the quieting has something to do: without it these lines alone are past what is kept.
  it('has quieted more than 500 lines of routes, which is what Railway dropped from', () => {
    const [, routes] = /Mapped (\d+) routes/.exec(startup.startupSummary())!;
    expect(Number(routes)).toBeGreaterThan(500);
  });
});
