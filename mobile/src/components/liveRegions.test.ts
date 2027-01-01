import * as fs from 'fs';
import * as path from 'path';

/**
 * A live region needs a native view on Android. React Native flattens away a
 * View that only lays out (ViewShadowNode.cpp: accessibilityLiveRegion is not
 * among what forms a view), and the region goes with it: nothing in it is read
 * out. So every View with a live region says `collapsable={false}`, or has what
 * forms a view anyway: `accessible`, a testID or nativeID, a background or a
 * border. Screens are not rendered natively in this runner, so the sources are
 * read.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ts = require('typescript') as typeof import('typescript');

const ROOT = path.join(__dirname, '..', '..');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name) ? [full] : [];
  });
}

/** The lines of the live regions that Android would flatten away. */
function flattened(source: string, fileName = 'screen.tsx'): number[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: number[] = [];
  const visit = (node: import('typescript').Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && /^(Animated\.)?View$/.test(node.tagName.getText(file))) {
      const given = new Map(
        node.attributes.properties.filter(ts.isJsxAttribute).map((attribute) => [attribute.name.getText(file), attribute.initializer?.getText(file) ?? '{true}']),
      );
      const kept =
        given.get('collapsable') === '{false}' ||
        given.get('accessible') === '{true}' ||
        given.has('testID') ||
        given.has('nativeID') ||
        /\b(backgroundColor|borderWidth)\s*:/.test(given.get('style') ?? '');
      if (given.has('accessibilityLiveRegion') && !kept) found.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

it('finds a region that only lays out, and passes one that a view is formed for', () => {
  expect(flattened('<View accessibilityLiveRegion="polite">{x}</View>')).toEqual([1]);
  expect(flattened('<View\n  style={styles.gutter}\n  accessibilityLiveRegion="polite"\n/>')).toEqual([1]);
  expect(flattened('<View accessibilityLiveRegion="polite" collapsable={false} />')).toEqual([]);
  expect(flattened('<View accessible accessibilityLiveRegion="polite" />')).toEqual([]);
  expect(flattened('<View style={[styles.note, { backgroundColor: c }]} accessibilityLiveRegion="polite" />')).toEqual([]);
  expect(flattened('<Text accessibilityLiveRegion="polite">x</Text>')).toEqual([]);
});

it('has no live region in the app that Android would flatten away', () => {
  const files = [path.join(ROOT, 'app'), path.join(ROOT, 'src')].flatMap(sources);
  expect(files.length).toBeGreaterThan(30);
  const bare = files.flatMap((file) => flattened(fs.readFileSync(file, 'utf8'), file).map((line) => `${path.relative(ROOT, file)}:${line}`));
  expect(bare).toEqual([]);
});
