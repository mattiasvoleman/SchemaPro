import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Every transaction of the API starts in one of PrismaService's doors, and the door's first statement puts it in UTC (`set_config('TimeZone', 'UTC', true)`), which
 * the adapter's reading of a `timestamptz` needs (g706 F-1, g736 F1). What a service asks the database without a door runs in the session's own zone. Nothing but
 * these reads that name no time is left to do it, and the boot's role check inside prisma.service.ts: a new one fails here until it is judged, and a time is read in a door.
 */
const WITHOUT_A_DOOR: Record<string, number> = {
  'health/health.controller.ts': 1, // SELECT 1
  'main.ts': 1, // the round-trip line's SELECT 1 (database/round-trip.ts)
};

const SRC = join(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__fixtures__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(spec|test)\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe('what the API asks the database without a door', () => {
  it('is the health check\'s SELECT 1 and the round-trip line\'s, and nothing else', () => {
    const asked: Record<string, number> = {};
    for (const file of sources(SRC)) {
      const name = relative(SRC, file);
      if (name === 'database/prisma.service.ts') continue;
      const text = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
        .join('\n');
      const raw = text.match(/\b(?:this\.prisma|prisma|app\.get\(PrismaService\))\.\$(?:queryRaw|executeRaw|queryRawUnsafe|executeRawUnsafe|transaction)\b/g) ?? [];
      const model = text.match(/\b(?:this\.prisma|prisma)\.[a-z][A-Za-z]*\.(?:find|create|update|delete|upsert|count|aggregate|groupBy)[A-Za-z]*\(/g) ?? [];
      if (raw.length + model.length > 0) asked[name] = raw.length + model.length;
    }
    expect(asked).toEqual(WITHOUT_A_DOOR);
  });
});
