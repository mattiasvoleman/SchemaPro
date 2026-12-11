import { ConsoleLogger } from '@nestjs/common';

/**
 * What Nest writes at every start, one line for each: `RouterExplorer` one per route, `RoutesResolver` one per controller, `InstanceLoader`
 * one per module. 782 of the 792 lines the API wrote in its first second (counted 2026-12-10, a local start of the built gateway), and
 * Railway keeps 500 lines a second and replica: it dropped the rest, whatever they said, at every start ("Messages dropped").
 */
export const STARTUP_LINE_CONTEXTS: ReadonlySet<string> = new Set(['RouterExplorer', 'RoutesResolver', 'InstanceLoader']);

/**
 * The API's logger: Nest's own, except that the lines above are counted instead of written. ONLY `log` is quieted, and only for those three
 * contexts: an error or a warning of any of them is written as ever, and so is every line of the application's own.
 */
export class StartupLogger extends ConsoleLogger {
  private routes = 0;
  private controllers = 0;
  private modules = 0;

  constructor() {
    super({ logLevels: ['error', 'warn', 'log'] });
  }

  override log(message: unknown, ...optionalParams: unknown[]): void {
    // Nest's Logger hands the context over as the last argument.
    const context = optionalParams.at(-1);
    if (typeof context === 'string' && STARTUP_LINE_CONTEXTS.has(context)) {
      if (context === 'RouterExplorer') this.routes += 1;
      else if (context === 'RoutesResolver') this.controllers += 1;
      else this.modules += 1;
      return;
    }
    super.log(message as string, ...(optionalParams as [string?]));
  }

  /** The quieted lines, in one. */
  startupSummary(): string {
    return `Mapped ${this.routes} routes of ${this.controllers} controllers and initialised ${this.modules} modules (one line each is not written: Railway keeps 500 log lines a second).`;
  }
}
