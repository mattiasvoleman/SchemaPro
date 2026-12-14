import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { pristine } from '../../test/utils/pristine-source';

/**
 * A problem code put together from parts (`SPLIT_${reason}`, 'X_' + reason) is a code no reader of the source finds: the web's contract test holds the codes it finds written out, and the
 * count of codes without a sentence missed the nine of lesson-split.service.ts (g735 LÅG-7). So a code is written out, as a Record of literal codes where there is one per reason.
 *
 * The source is read, and nothing of it imported, so that no mutation run takes this spec.
 */
const SRC = pristine(join(__dirname, '..'));

/** Put together on purpose, each with why. */
const ON_PURPOSE: readonly string[] = [
  // A stored statusCode of a sync run (SS12000_APPLY_<SQLSTATE>), which the web words by its prefix (ss12000-messages.ts).
  'integration/ss12000-sync/ss12000-sync.service.ts `SS12000_APPLY_${state}`',
  // HTTP_<status> in the SS12000 API of external systems, which no page reads.
  'integration/ss12000-v2/errors.ts `HTTP_${status}`',
];

/** The reasons of a cut or a merge that no page can meet: see SPLIT_CODES in lesson-split.service.ts. */
const WITHOUT_A_SENTENCE: readonly string[] = ['SPLIT_FROM_NOT_A_MONDAY', 'SPLIT_FROM_OUTSIDE_YEAR', 'SPLIT_INVALID_DATE', 'SPLIT_TO_BEFORE_FROM'];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__fixtures__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);

/** The parts of an expression that put a string together. */
function puttingTogether(node: ts.Node): ts.Node[] {
  if (ts.isTemplateExpression(node)) return [node];
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && [node.left, node.right].some((side) => ts.isStringLiteralLike(side))) return [node];
  return node.getChildren().flatMap(puttingTogether);
}

describe('a problem code is written out, never put together', () => {
  it('no `code` or `errorCode` in the gateway is made with a template string or with +, but those listed here', () => {
    const found = sources(SRC).flatMap((file) => {
      const codes: string[] = [];
      const visit = (node: ts.Node): void => {
        if ((ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) && /^(?:code|errorCode)$/.test(node.name.getText()) && node.initializer) {
          for (const part of puttingTogether(node.initializer)) codes.push(`${file.slice(SRC.length + 1)} ${part.getText()}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(parse(file));
      return codes;
    });

    expect(found.sort()).toEqual([...ON_PURPOSE].sort());
  });

  it('every code of a cut or a merge has a sentence in both languages, or is listed here as one no page can meet', () => {
    const codes: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && /^(?:SPLIT|MERGE)_CODES$/.test(node.name.getText()) && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
        for (const property of node.initializer.properties) {
          if (ts.isPropertyAssignment(property) && ts.isStringLiteralLike(property.initializer)) codes.push(property.initializer.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(join(SRC, 'calendar', 'lesson-split.service.ts')));
    expect(codes).toHaveLength(9);

    for (const language of ['sv', 'en']) {
      const messages = JSON.parse(readFileSync(join(SRC, '..', 'web', 'messages', `${language}.json`), 'utf8')) as { common: { codes: Record<string, string> } };
      expect(codes.filter((code) => !(code in messages.common.codes)).sort()).toEqual([...WITHOUT_A_SENTENCE].sort());
    }
  });
});
