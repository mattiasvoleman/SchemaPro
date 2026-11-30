import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * web/vercel.json switches Vercel's previews off for `claude/**` and does nothing else (docs/DEPLOYMENT.md §6). Vercel
 * reads it on every push, and two one-character edits would stop `main` from being deployed at all: the boolean form
 * `"deploymentEnabled": false` (every branch) and a pattern that matches `main` (`**`, `*`, `!claude/**`). Neither
 * fails a build here, a test or a gate. So the file is held to its contract: it names branches in an object, and
 * every key starts with `claude/`, which no pattern can match `main` through.
 */
const config = JSON.parse(readFileSync(join(__dirname, '..', 'web', 'vercel.json'), 'utf8')) as Record<string, unknown>;

describe('web/vercel.json', () => {
  it('holds the schema line and the git setting, and nothing that changes how the web is built', () => {
    expect(Object.keys(config).sort()).toEqual(['$schema', 'git']);
    expect(Object.keys(config.git as object)).toEqual(['deploymentEnabled']);
  });

  it('names branches in an object: the boolean form would stop every deployment, main too', () => {
    const enabled = (config.git as { deploymentEnabled: unknown }).deploymentEnabled;
    expect(typeof enabled).toBe('object');
    expect(enabled).not.toBeNull();
    expect(Array.isArray(enabled)).toBe(false);
  });

  it('switches off only branches that start with claude/, each one false', () => {
    const enabled = (config.git as { deploymentEnabled: Record<string, unknown> }).deploymentEnabled;
    const entries = Object.entries(enabled);
    expect(entries.length).toBeGreaterThan(0);
    for (const [pattern, value] of entries) {
      expect(pattern.startsWith('claude/')).toBe(true);
      expect(value).toBe(false);
    }
  });
});
