import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import * as kept from './kept-sentences';

/**
 * The codes of kept-sentences.ts at the places that throw them, read as source.
 *
 * They exist so that a refusal whose Swedish sentence is already right can be held by a name. The web must have NO sentence for them: a code it has a sentence for
 * is said from the catalogue (api-error-text.ts), and a refusal that was kept as the gateway wrote it would then be said in other words. A code that is to be said
 * in two languages goes to problems.ts, which the web's contract test asks a sentence for.
 */
const SRC = join(__dirname, '..');
const CODES: Record<string, string> = Object.fromEntries(Object.entries(kept) as Array<[string, string]>);
const WEB_REGISTRY = readFileSync(join(SRC, '..', 'web', 'lib', 'problem-codes.ts'), 'utf8');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__fixtures__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

interface Site {
  file: string;
  line: number;
  code: string;
  message: ts.Expression | undefined;
  hasParams: boolean;
}

const SITES: Site[] = sources(SRC).flatMap((file) => {
  const text = readFileSync(file, 'utf8');
  if (!/from '[^']*kept-sentences';/.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Site[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && /Exception$/.test(node.expression.getText()) && node.arguments?.[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
      const body = node.arguments[0];
      const property = (name: string) => body.properties.find((candidate): candidate is ts.PropertyAssignment => ts.isPropertyAssignment(candidate) && candidate.name.getText() === name);
      const code = property('code');
      if (code && ts.isIdentifier(code.initializer) && code.initializer.text in CODES) {
        found.push({
          file: file.slice(SRC.length + 1),
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          code: code.initializer.text,
          message: property('message')?.initializer,
          hasParams: property('params') !== undefined,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
});

describe('the kept sentences (src/common/kept-sentences.ts)', () => {
  it('names every code by its own text', () => {
    expect(Object.entries(CODES).filter(([name, value]) => name !== value)).toEqual([]);
    expect(Object.keys(CODES).length).toBeGreaterThanOrEqual(30);
  });

  it('throws every code at least once (a code nothing throws is a name for nothing)', () => {
    const thrown = new Set(SITES.map((site) => site.code));
    expect(Object.keys(CODES).filter((name) => !thrown.has(name))).toEqual([]);
    expect(SITES.length).toBeGreaterThanOrEqual(31);
  });

  it('gives the web no sentence for any of them, so that the sentence the gateway wrote is the one shown', () => {
    expect(Object.keys(CODES).filter((name) => new RegExp(String.raw`\b${name}\b`).test(WEB_REGISTRY))).toEqual([]);
  });

  it.each(SITES.map((site) => [`${site.file}:${site.line} ${site.code}`, site] as const))('%s: a sentence of its own, and no params (nothing in it for a catalogue to take)', (_where, site) => {
    expect(site.message).toBeDefined();
    expect(site.hasParams).toBe(false);
  });
});
