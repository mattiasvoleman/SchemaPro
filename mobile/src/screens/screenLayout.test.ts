import * as fs from 'fs';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ts = require('typescript') as typeof import('typescript');

/**
 * Every screen lays out for the window it is in (layout/responsive.ts). A
 * screen that forgets is stretched edge to edge on an iPad, and no phone
 * shows it, so the sources are read (as tabScreenEdges.test.ts does).
 */
const MOBILE = path.join(__dirname, '..', '..');
const SCREENS = [
  ...fs.readdirSync(path.join(MOBILE, 'src', 'screens'), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('Screen.tsx'))
    .map((name) => path.join('src', 'screens', name)),
  path.join('app', '(auth)', 'login.tsx'),
];

/**
 * The screens that hand their whole layout to a shared view: the view takes
 * the width, the screen must draw it, and the view is held to every rule a
 * screen is.
 */
const FAMILY_WEEK = path.join('src', 'screens', 'family', 'FamilyWeek.tsx');
const DRAWN_BY: Readonly<Record<string, string>> = {
  [path.join('src', 'screens', 'guardian', 'ChildScheduleScreen.tsx')]: FAMILY_WEEK,
  [path.join('src', 'screens', 'student', 'StudentScheduleScreen.tsx')]: FAMILY_WEEK,
};
const LAID_OUT = [...SCREENS, ...new Set(Object.values(DRAWN_BY))];
/** Views that draw text fields for a screen: to the screen that draws one, it is a field to keep above the keyboard. */
const FIELD_VIEWS: Readonly<Record<string, string>> = {
  LeaveRequestForm: path.join('src', 'screens', 'family', 'LeaveRequestForm.tsx'),
};
const read = (file: string): string => fs.readFileSync(path.join(MOBILE, file), 'utf8');

type OS = 'ios' | 'android';
const PLATFORMS: readonly OS[] = ['ios', 'android'];

/**
 * The line of every text field that nothing keeps above the keyboard on
 * `os`. Without help neither platform moves a field: on an iPad on its side
 * the form is shorter than the window, the scroll has no range, and the
 * keyboard covers the field being typed in; Android's edge-to-edge window
 * does not shrink for the keyboard either. A ScrollView that insets itself
 * (automaticallyAdjustKeyboardInsets) keeps a field on iOS only, since
 * Android ignores the prop. A KeyboardAvoidingView keeps it on a platform
 * where its behavior is set: without one it is a plain view and moves
 * nothing, so `behavior={Platform.OS === 'android' ? 'height' : undefined}`
 * counts for Android alone. A behavior written in a way this cannot read
 * does not count: write it as a literal, a ternary on Platform.OS or a
 * Platform.select.
 */
function fieldsUnderTheKeyboard(source: string, os: OS): number[] {
  const file = ts.createSourceFile('screen.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  type Node = import('typescript').Node;
  const tagOf = (node: Node) =>
    ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
  const attributeOf = (tag: NonNullable<ReturnType<typeof tagOf>>, name: string) =>
    tag.attributes.properties.find(
      (attribute): attribute is import('typescript').JsxAttribute =>
        ts.isJsxAttribute(attribute) && attribute.name.getText(file) === name,
    );
  /** Whether `Platform.OS === 'x'` (or `!==`, either way round) holds on `os`; null when it is no such test. */
  const platformTest = (node: Node): boolean | null => {
    if (!ts.isBinaryExpression(node)) return null;
    const operator = node.operatorToken.kind;
    const equal = operator === ts.SyntaxKind.EqualsEqualsEqualsToken || operator === ts.SyntaxKind.EqualsEqualsToken;
    const unequal = operator === ts.SyntaxKind.ExclamationEqualsEqualsToken || operator === ts.SyntaxKind.ExclamationEqualsToken;
    const [read, named] = node.left.getText(file) === 'Platform.OS' ? [node.left, node.right] : [node.right, node.left];
    if ((!equal && !unequal) || read.getText(file) !== 'Platform.OS' || !ts.isStringLiteral(named)) return null;
    return (named.text === os) === equal;
  };
  /** A behavior's value on `os`: its text, undefined when unset, null when it cannot be read. */
  const valueOn = (node: Node | undefined): string | undefined | null => {
    if (!node) return undefined;
    if (ts.isJsxExpression(node)) return valueOn(node.expression);
    if (ts.isParenthesizedExpression(node)) return valueOn(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isIdentifier(node) && node.text === 'undefined') return undefined;
    if (ts.isConditionalExpression(node)) {
      const holds = platformTest(node.condition);
      return holds === null ? null : valueOn(holds ? node.whenTrue : node.whenFalse);
    }
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'Platform.select') {
      const [choices] = node.arguments;
      if (!choices || !ts.isObjectLiteralExpression(choices)) return null;
      const choice = (key: string) =>
        choices.properties.find((p): p is import('typescript').PropertyAssignment =>
          ts.isPropertyAssignment(p) && p.name.getText(file) === key);
      return valueOn((choice(os) ?? choice('default'))?.initializer);
    }
    return null;
  };
  const keepsAbove = (node: Node): boolean => {
    const tag = tagOf(node);
    if (!tag) return false;
    const name = tag.tagName.getText(file);
    if (name === 'KeyboardAvoidingView') return typeof valueOn(attributeOf(tag, 'behavior')?.initializer) === 'string';
    if (name !== 'ScrollView' || os !== 'ios') return false;
    const insets = attributeOf(tag, 'automaticallyAdjustKeyboardInsets');
    return insets !== undefined && insets.initializer?.getText(file) !== '{false}';
  };
  const found: number[] = [];
  const visit = (node: Node): void => {
    const drawn = tagOf(node)?.tagName.getText(file);
    if (drawn !== undefined && (drawn === 'TextInput' || Object.keys(FIELD_VIEWS).includes(drawn))) {
      let kept = false;
      for (let parent = node.parent; parent && !kept; parent = parent.parent) kept = keepsAbove(parent);
      if (!kept) found.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('screens lay out for the window', () => {
  it('finds every screen', () => {
    // A floor and not a count: two branches that each add a screen must not fail each other.
    expect(SCREENS.length).toBeGreaterThanOrEqual(20);
    expect(SCREENS).toEqual(expect.arrayContaining(Object.keys(DRAWN_BY)));
  });

  it.each(SCREENS)('%s takes its width from layout/responsive, itself or through the view it draws', (file) => {
    const view = DRAWN_BY[file];
    if (view) {
      const imported = path.relative(path.dirname(file), view).replace(/\.tsx$/, '');
      expect(read(file)).toContain(`from '${imported}'`);
      expect(read(file)).toContain(`<${path.basename(view, '.tsx')}`);
    }
    expect(read(view ?? file)).toMatch(/from '(\.\.\/)+(src\/)?layout\/responsive'/);
  });

  it.each(LAID_OUT)('%s never reads Dimensions.get, which does not follow a rotation', (file) => {
    expect(read(file)).not.toMatch(/Dimensions\.get\(/);
  });

  it.each(LAID_OUT)("%s sets no width: '100%' without a maxWidth beside it", (file) => {
    const source = read(file);
    const blocks = source.match(/\{[^{}]*width: '100%'[^{}]*\}/g) ?? [];
    expect(blocks.filter((block) => !/maxWidth/.test(block))).toEqual([]);
  });

  it.each(LAID_OUT.flatMap((file) => PLATFORMS.map((os) => [file, os] as const)))(
    '%s keeps every text field it draws above the keyboard on %s',
    (file, os) => {
      expect(fieldsUnderTheKeyboard(read(file), os)).toEqual([]);
    },
  );

  it.each(Object.entries(FIELD_VIEWS))('%s draws the text fields its screens are held to', (name, file) => {
    expect(read(file)).toContain('<TextInput');
    expect(SCREENS.filter((screen) => read(screen).includes(`<${name}`)).sort()).toEqual([
      path.join('src', 'screens', 'guardian', 'LeaveRequestsScreen.tsx'),
      path.join('src', 'screens', 'student', 'StudentLeaveScreen.tsx'),
    ]);
  });

  it('finds a field the keyboard would cover, and only that', () => {
    const on = (source: string) => ({ ios: fieldsUnderTheKeyboard(source, 'ios'), android: fieldsUnderTheKeyboard(source, 'android') });
    expect(on('<ScrollView>\n<TextInput />\n</ScrollView>')).toEqual({ ios: [2], android: [2] });
    expect(on('<ScrollView automaticallyAdjustKeyboardInsets={false}><TextInput /></ScrollView>')).toEqual({ ios: [1], android: [1] });
    // The insets are iOS's alone.
    expect(on('<ScrollView automaticallyAdjustKeyboardInsets><View>{a ? <TextInput /> : null}</View></ScrollView>')).toEqual({ ios: [], android: [1] });
    // A view that draws fields is a field where it is drawn.
    expect(on('<ScrollView>\n<LeaveRequestForm />\n</ScrollView>')).toEqual({ ios: [2], android: [2] });
    // A KeyboardAvoidingView without a behavior is a plain view.
    expect(on('<KeyboardAvoidingView><ScrollView><TextInput /></ScrollView></KeyboardAvoidingView>')).toEqual({ ios: [1], android: [1] });
    expect(on('<KeyboardAvoidingView behavior="padding"><TextInput /></KeyboardAvoidingView>')).toEqual({ ios: [], android: [] });
    expect(on("<KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'}><TextInput /></KeyboardAvoidingView>")).toEqual({ ios: [], android: [] });
    expect(on("<KeyboardAvoidingView behavior={Platform.OS === 'android' ? 'height' : undefined}><TextInput /></KeyboardAvoidingView>")).toEqual({ ios: [1], android: [] });
    expect(on("<KeyboardAvoidingView behavior={Platform.OS !== 'ios' ? 'height' : undefined}><TextInput /></KeyboardAvoidingView>")).toEqual({ ios: [1], android: [] });
    expect(on("<KeyboardAvoidingView behavior={Platform.select({ ios: 'padding' })}><TextInput /></KeyboardAvoidingView>")).toEqual({ ios: [], android: [1] });
    expect(on('<KeyboardAvoidingView behavior={mode}><TextInput /></KeyboardAvoidingView>')).toEqual({ ios: [1], android: [1] });
    // The guardian forms: the insets on iOS, the view's height on Android.
    expect(on(
      "<KeyboardAvoidingView behavior={Platform.OS === 'android' ? 'height' : undefined}><ScrollView automaticallyAdjustKeyboardInsets><TextInput /></ScrollView></KeyboardAvoidingView>",
    )).toEqual({ ios: [], android: [] });
  });
});
