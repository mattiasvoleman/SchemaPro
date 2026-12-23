import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { pristine } from '../test/utils/pristine-source';

/*
 * HANDBOKENS 5.3 OCH BRÄDET (E10). Avsnittet "Granska och justera grundschemat" i användarmanualen (docs/manual/anvandarmanual.html) ska beskriva varje knapp och varje tangent på
 * Grundschema-brädet. Det som hindrar att en knapp läggs till, byter namn eller tas bort utan att handboken följer med är det här:
 *
 *   - docs/manual/bradets-kontroller.json listar knapparna och valen (nycklar i web/messages/sv.json). Varje nyckel ska finnas i språkfilen, och dess text ska stå som en knapp
 *     (<span class="ui">…</span>) i tabellen "Brädet knapp för knapp" i 5.3, inte var som helst i avsnittet: en knapp som byter namn i språkfilen faller här tills handboken har fått samma namn;
 *   - varje kontrolls "where" i listan ska stämma med den tabellen: antingen står det i Var-kolumnen på kontrollens egen rad (raden får säga var i platsen knapparna står, "Filterraden, först" eller "sist", och det hålls mot sidans ordning, inte mer), eller är det en
 *     knapp i första cellen på en annan rad vars tredje cell nämner kontrollen (valen under Vy, posterna under Fler åtgärder, det dialogen Justera lektion rymmer). Det jämför listan med
 *     handbokens tabell, inte med var knappen står på sidan;
 *   - varje rad i boardKeys.keys i språkfilen (tangentlistan som sidan själv visar på ?) ska stå som en RAD i tabellen "Tangenter på brädet", tangenten i första cellen och vad den gör i den
 *     andra, ord för ord: handboken säger det sidan säger, under den tangent sidan säger det;
 *   - en nyckel i listan som ingen kod längre använder (knappen är borta) faller också: nyckeln ska frågas genom en översättare för sin egen namnrymd (`useTranslations("timetable")` och
 *     `t("versions")`), så att listan inte blir en samling namn på det som inte finns;
 *   - en kontroll är frågad av SIN ÄGARE (g657b N6): listan säger vilken fil som äger varje kontroll (owners), och nyckeln ska frågas där, utan kommentarer (en `t("…")` i en kommentar frågar efter ingenting),
 *     så att en knapp som tas bort på sidan som äger den inte lever kvar för att en annan sida frågar efter samma text (filterGroup, filterTeacher, filterRoom, viewBy*, lockLabel);
 *   - sidans knappar läses ur e2e-projektets träd (web/e2e/aria-baselines/admin-schema.yml, g657 F8): varje knapp, val, reglage och länk som sidan har när stubben ritar den ska vara en text i listan eller en rad i
 *     alsoOnThePage (märken, kort och mallar med ett mönster, en fras som 5.3 ska ha och som är raden egen (inte en annan rads och inte en knapps text) och ett antal knappar av sorten: ett mönster som en ny knapp råkar passa ger ett annat antal än raden säger), en rad som ingen
 *     knapp längre matchar faller, och en kontroll utan namn i trädet faller (den kan ingen lista räkna med), liksom en klickbar ruta utan egen roll (en div med onClick; trädet skriver dess text som vanlig text och `generic [cursor=pointer]` bara i Playwrights AI-läge, så den läses ur ägarfilerna: `clickableWithoutRole`). En ny knapp på sidan ändrar trädet (e2e-provet
 *     fäller tills baslinjen är spelad in igen) och faller här tills listan och 5.3 har den. Trädet är bara det stubben ritar vid öppning: en knapp som bara finns i en dialog, i raden för markerade eller
 *     efter ett val står i listan, men sidan kan inte tvinga fram den här;
 *   - de tal och val som adressen och färgen (E8 PR 3) nämner (fyrtio namn, tio färger, tre färgval) hålls mot koden i ett eget block.
 *
 * Det säger inte att beskrivningen är RÄTT: det är för den som läser diffen. Vad provet inte ser: en kontroll som sidan bara ritar efter ett val eller i en dialog och som varken står i listan eller i
 * baslinjen (e2e kan inte tvinga fram den här), och var på sidan en knapp står (`where` jämförs mellan listan och handbokens tabell, och ordningen mellan platserna mot trädets ordning, inte mot var knappen
 * ritas). Ägarfilerna läses som TypeScript (ett syntaxträd), så en kommentar eller en sträng med `//` frågar efter ingenting. Sista provet visar att kontrollerna kan falla, på små dokument med ett fel var.
 */

const ROOT = pristine(join(__dirname, '..'));
const MANUAL = readFileSync(join(ROOT, 'docs/manual/anvandarmanual.html'), 'utf8');
const MESSAGES = JSON.parse(readFileSync(join(ROOT, 'web/messages/sv.json'), 'utf8')) as Record<string, unknown>;
const INVENTORY = JSON.parse(readFileSync(join(ROOT, 'docs/manual/bradets-kontroller.json'), 'utf8')) as {
  owners: Record<string, string>;
  drawnAtOpen: string[];
  controls: Array<{ key: string; where: string; owner: string }>;
  alsoOnThePage: Array<{ pattern: string; what: string; manual: string; count: number }>;
};
// What the page has when the stub draws it (the accessibility tree the e2e project holds the page to, e2e/aria-baselines/aria.spec.ts): a button added to the page changes it, the baseline is recorded again, and this is read.
const BASELINE = readFileSync(join(ROOT, 'web/e2e/aria-baselines/admin-schema.yml'), 'utf8');

const decode = (text: string): string =>
  text
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&rdquo;/g, '”')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
const flat = (markup: string): string => decode(markup.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/** The markup of one section, from its heading to the next one of its level. */
export function sectionOf(html: string, id: string, nextId: string): string {
  const start = html.indexOf(`<h3 id="${id}"`);
  const end = html.indexOf(`<h3 id="${nextId}"`);
  if (start < 0 || end < 0 || end < start) throw new Error(`The section ${id} is not in the manual.`);
  return html.slice(start, end);
}

/** The markup from one marker to the next: the table of buttons of 5.3, which is where each control of the list is to stand (not anywhere in the section). */
export function sliceOf(html: string, from: string, to: string): string {
  const start = html.indexOf(from);
  const end = html.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`The part ${from} is not in the manual.`);
  return html.slice(start, end);
}

/** The rows of the tables of a piece of markup, each as its first and its second cell in plain text. */
export function tableRows(markup: string): Array<[string, string]> {
  return [...markup.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((row) => {
    const cells = [...row[1]!.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((cell) => flat(cell[1]!));
    return [cells[0] ?? '', cells[1] ?? ''] as [string, string];
  });
}

/** The rows of the table of buttons, each as the buttons of its first cell, what its second cell (Var) says, and the buttons its third cell names. A row with no three cells (the head) is none. */
export function buttonRows(markup: string): Array<{ names: Set<string>; where: string; does: Set<string> }> {
  return [...markup.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].flatMap((row) => {
    const cells = [...row[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) => cell[1]!);
    return cells.length < 3 ? [] : [{ names: uiTexts(cells[0]!), where: flat(cells[1]!), does: uiTexts(cells[2]!) }];
  });
}

/** What a Var cell may say after the place, and nothing else: where in the row the buttons stand, a claim that `positionsOff` holds to the page's own order (g667 H01). */
const PLACE_NOTES = ['först', 'sist'] as const;

/**
 * Whether a Var cell says a place: it is the place, or the place and a note of where in it the buttons stand ("Filterraden, först": `PLACE_NOTES`), and not a longer name that merely begins with it ("Verktygsradens
 * meny" is not "Verktygsraden"; g660 N8) and not a place that goes on in words of its own ("Filterraden, men bara i Översikt" is a cell that says something else about the place, g667 H01).
 */
export function saysWhere(cell: string, place: string): boolean {
  return cell === place || PLACE_NOTES.some((note) => cell === `${place}, ${note}`);
}

/**
 * The rows whose Var cell says that their buttons stand first or last in a place ("Filterraden, först") and are not: the first (or the last) controls of that place in the order the page draws them are not all
 * of the row's buttons. `controls` are the list's (label and place), `drawn` the page's controls in the tree's order (g667 H01: what a note says is held to the page, not to the prose around it).
 *
 * A limit, accepted (g668 I-3): only controls the list has are counted for first and last, so a button that the list names through an `alsoOnThePage` line and not as a control of its own does not count, and a note
 * that says "först" can hold for the controls the list has though not for the page.
 */
export function positionsOff(markup: string, controls: ReadonlyArray<{ label: string; where: string }>, drawn: readonly string[]): string[] {
  return buttonRows(markup).flatMap((row) => {
    const note = PLACE_NOTES.find((candidate) => row.where.endsWith(`, ${candidate}`));
    if (note === undefined) return [];
    const place = row.where.slice(0, row.where.length - note.length - 2);
    const inPlace = drawn.filter((name) => controls.some((control) => control.label === name && control.where === place));
    // All of the row's buttons that the page draws in the place stand at that end of it, and nothing else does: the first (or last) as many controls as the row has buttons there are the row's own (g668: the first one alone let "Gör om" be drawn after the filters).
    const mine = inPlace.filter((name) => row.names.has(name)).length;
    const end = note === 'först' ? inPlace.slice(0, mine) : inPlace.slice(inPlace.length - mine);
    // Every control that stands there and is not the row's, the one nearest the edge first (the last for `sist`): a row that is wrong in two places is told in one line. Not g668 I-5, which is about
    // `phrasesBorrowed` pairing rows and stays as it is; this is a small improvement of its own (g700 F2, F8).
    const strays = (note === 'först' ? end : [...end].reverse()).filter((name) => !row.names.has(name));
    return mine > 0 && strays.length === 0 ? [] : [`"${[...row.names].join(', ')}" is said to be ${note} in ${place}, and the page ${mine === 0 ? 'draws none of them there' : `has ${strays.map((name) => `"${name}"`).join(', ')} ${note} there`}`];
  });
}

/**
 * The rows of the table of buttons that stand in another order than the page draws their buttons in, within a place: the text above the table says the buttons of the toolbar are listed "från vänster", and the rows of
 * a place (Verktygsraden, Filterraden) are held to the order of the tree (g668, g667 Y17). A row none of whose buttons the page draws at open has no place in the order and is not held.
 */
export function rowsOutOfOrder(markup: string, controls: ReadonlyArray<{ label: string; where: string }>, drawn: readonly string[]): string[] {
  const latest = new Map<string, number>();
  return buttonRows(markup).flatMap((row) => {
    const place = controls.find((control) => row.names.has(control.label) && saysWhere(row.where, control.where))?.where;
    if (place === undefined) return [];
    const at = [...row.names].filter((name) => controls.some((control) => control.label === name && control.where === place)).map((name) => drawn.indexOf(name)).filter((index) => index >= 0);
    if (at.length === 0) return [];
    const before = latest.get(place) ?? -1;
    latest.set(place, Math.max(before, ...at));
    return Math.min(...at) > before ? [] : [`"${[...row.names].join(', ')}" is listed after a row whose buttons the page draws after them in ${place}: the table lists the buttons of a place in the order the page draws them`];
  });
}

/**
 * The controls whose "where" in the list is not where the table says they are: either the control's own row has it in its Var column (the row may say that its buttons are first or last in it: "Filterraden, först"), or the "where" is
 * a button of another row's first cell and that row's third cell names the control (the choices under Vy, the items of Fler åtgärder, what the dialog Justera lektion holds).
 *
 * A limit, accepted (g668 I-4, I-5): the Var cell is read on its own, and not against `phrasesBorrowed`'s reading of the same row at another moment; a row that fails both is told twice, once by each.
 */
export function whereLacks(markup: string, controls: ReadonlyArray<{ label: string; where: string }>): string[] {
  const rows = buttonRows(markup);
  return controls
    .filter((control) => !rows.some((row) => (row.names.has(control.label) && saysWhere(row.where, control.where)) || (row.names.has(control.where) && row.does.has(control.label))))
    .map((control) => `"${control.label}" is not where the list says it is: "${control.where}" (the Var cell of its row is that place alone, or the place and ", ${PLACE_NOTES.join('" or ", ')}"; or the place is a button of another row that names it)`);
}

/** The texts the section writes as a button or a choice (`<span class="ui">…</span>`). */
export function uiTexts(section: string): Set<string> {
  return new Set([...section.matchAll(/<span class="ui">([\s\S]*?)<\/span>/g)].map((match) => flat(match[1]!)));
}

/**
 * What the section lacks of what it should name: the control labels as buttons, and the key rows as written. A key row is a ROW: the key is the first cell and what it does is in the second, so that
 * the right sentence under another key (a swap of two rows, a key cell that says "K" where the page says "L") is a fault, and a single letter is not found in any word of the section.
 */
export function lacks(section: string, labels: readonly string[], rows: ReadonlyArray<{ keys: string; does: string }>): string[] {
  const ui = uiTexts(section);
  const table = tableRows(section);
  return [
    ...labels.filter((label) => !ui.has(label)).map((label) => `the button "${label}" is not written as a button (span.ui)`),
    ...rows.flatMap((row) => {
      const mine = table.filter(([keys]) => keys === row.keys);
      if (mine.length === 0) return [`the key "${row.keys}" is not in the list`];
      return mine.some(([, does]) => does.includes(row.does)) ? [] : [`what "${row.keys}" does is not as the page says it: "${row.does}"`];
    }),
  ];
}

/**
 * A control that says in its name what is chosen in it ("Grupper: Alla grupper", A11y-1: the choice is heard with the button) is the control of the list by the text before the colon. Only for the controls named
 * here: any other button with a colon in its name is a name of its own.
 */
export function withoutChoice(names: readonly string[], choosers: readonly string[]): string[] {
  return names.map((name) => choosers.find((label) => name.startsWith(`${label}: `)) ?? name);
}

const message = (key: string): unknown => key.split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), MESSAGES);
const KEY_ROWS = Object.values((MESSAGES['boardKeys'] as { keys: Record<string, { keys: string; does: string }> }).keys);

/**
 * Whether a file asks for the message `key` ("timetable.versions") the way the web app does: through a translator made for the key's namespace (`const t = useTranslations("timetable")`) and called with the rest
 * of the key as a literal (`t("versions")`). The file is read as TypeScript (a syntax tree, not text): a comment, a string that holds `//` or `/*`, a prop or an `type="button"` asks for nothing, and the last part of
 * the key alone ("versions", "button", "publish") is not found in another namespace (g660 N6: the version of this that stripped comments with two regular expressions was wrong for a string with `//` in it).
 *
 * Limits, accepted (g666 I-3, I-4): the translators are one set for the whole file and not one per function, so a `t` of another namespace in another function of the file counts as the key's; and the rest of the
 * key is matched as the tail of what the call names, so a flat tree cannot prove where the boundary between two places of the page lies.
 */
export function asked(source: string, key: string): boolean {
  const [namespace, ...rest] = key.split('.');
  const name = rest.join('.');
  const file = ts.createSourceFile('owner.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const translators = new Set<string>();
  const calls: Array<[string, string]> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer) && ts.isIdentifier(node.initializer.expression) && node.initializer.expression.text === 'useTranslations') {
      const argument = node.initializer.arguments[0];
      if (argument && ts.isStringLiteralLike(argument) && argument.text === namespace) translators.add(node.name.text);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) calls.push([node.expression.text, argument.text]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return calls.some(([translator, argument]) => translators.has(translator) && argument === name);
}

/**
 * The roles of the accessibility tree that a reader presses, ticks, types in, picks from or follows. A link is one (g666 L-8): the page has one, "Nästa steg", the page's own way on, and it is a line of what else the
 * page has (alsoOnThePage) with its phrase in 5.3, so that a second link is a control the list does not have. A control with no name is printed without one and is not found by its name: `unnamedControls` finds it.
 */
const CONTROL_ROLES = 'button|link|combobox|checkbox|switch|menuitem|menuitemcheckbox|menuitemradio|radio|tab|textbox|searchbox|spinbutton|slider|option|treeitem';

/**
 * The names of the controls in an accessibility-tree baseline, as the tree prints them: the name is a JSON string (Playwright writes it with JSON.stringify, so a quote or a backslash in it is escaped), and when the
 * whole line needs quotes in YAML (a colon and a space in the name, a brace) it is in single quotes with each single quote of it doubled.
 */
export function controlsOf(baseline: string): string[] {
  const line = new RegExp(`^\\s*-\\s+('?)(?:${CONTROL_ROLES})\\s+"((?:[^"\\\\]|\\\\.)*)"`);
  return baseline.split('\n').flatMap((text) => {
    const match = line.exec(text);
    if (!match) {
      // The tree prints a clickable element with no role as `generic [cursor=pointer]: text` only in Playwright's AI mode (`ariaSnapshot({ mode: 'ai' })`, with refs); `ariaSnapshot()`, which the e2e baselines are recorded with, writes its text as plain `text:` (g668). This reads a baseline recorded in that mode; `clickableWithoutRole` is what finds a div with an onClick in the files.
      const clickable = clickableTextOf(text);
      return clickable === null || clickable === '' ? [] : [clickable];
    }
    const name = JSON.parse(`"${match[2]!}"`) as string;
    return [match[1] ? name.replace(/''/g, "'") : name];
  });
}

/**
 * The text of a clickable element with no role of its own, as the tree prints it (`- generic [cursor=pointer]: Klicka här`): the text after the colon, empty when it has none (its text is in the lines below it, or it
 * has none), and null when the line is not such an element. The tree has such a line only when it was recorded in Playwright's AI mode (`cursor=pointer` is written with a ref, g668): the baselines of the e2e project are recorded with
 * `ariaSnapshot()`, where a clickable div is the plain text `text: Klicka här`, and `clickableWithoutRole` holds the owner files to it instead.
 */
export function clickableTextOf(line: string): string | null {
  const match = /^\s*-\s+'?generic\b[^:]*\[cursor=pointer\][^:]*(?::\s*(.*?))?'?\s*$/.exec(line);
  if (!match) return null;
  const text = (match[1] ?? '').trim();
  return text.length >= 2 && text.startsWith('"') && text.endsWith('"') ? (JSON.parse(text) as string) : text;
}

/** The HTML elements that are controls with a role of their own: a click on them is a click on a control, and the tree names them. */
const NATIVE_CONTROLS = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary']);

/**
 * The elements of a source file that are pressed like a button and have no role of their own: a `div`, `span`, `li` or the like with an `onClick` and no `role` (g668, g667 Y21). The tree of the e2e project does not
 * show one (`ariaSnapshot()` writes its text as plain text, and `generic [cursor=pointer]` only in the AI mode), so a reader can press a control that no list, no table and no baseline has: the owner files are read for it,
 * as they are read for the keys. A component (`<Button onClick>`) is not found: what it draws is the component's own.
 */
export function clickableWithoutRole(source: string): string[] {
  const file = ts.createSourceFile('owner.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(file);
      const attributes = node.attributes.properties.map((attribute) => (ts.isJsxAttribute(attribute) ? attribute.name.getText(file) : '...'));
      if (/^[a-z]/.test(tag) && !NATIVE_CONTROLS.has(tag) && attributes.includes('onClick') && !attributes.includes('role')) {
        found.push(`<${tag}> with an onClick and no role, line ${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * The controls of an accessibility-tree baseline that have no name: a role of CONTROL_ROLES with no quoted name after it (`- button`, `- button [disabled]`, `- button: text`), which `controlsOf` cannot see and so no
 * list can account for (g666 L-8, g660 N3). axe's button-name holds the page to a name in the browser, and this holds the baseline the manual is read against: a new icon button with no name would otherwise be a button 5.3
 * says nothing of and no test finds.
 */
export function unnamedControls(baseline: string): string[] {
  const line = new RegExp(`^\\s*-\\s+'?(${CONTROL_ROLES})(?!\\s+")(?=[\\s:]|$)`);
  return baseline.split('\n').flatMap((text) => {
    const match = line.exec(text);
    if (match) return [`${match[1]!} with no name (${text.trim()})`];
    return clickableTextOf(text) === '' ? [`a clickable element with no text of its own (${text.trim()})`] : [];
  });
}

/**
 * The lines of what else the page has whose pattern matches another number of the page's controls than the line says (`count`): a pattern is for a family of cards, marks or counts, and a new button that happens to
 * fit it (a "Dra alla lektioner till schemat", a second "Att lägga 3", a "Måndag 08:00–09:00, Ta bort alla lektioner") is one more than the line holds, whatever the pattern says (g666 L-8, g660 N5: the pattern
 * cannot be narrowed to the one card kind by its text alone, so the family has a size and a change in it is a decision made in the list).
 */
export function countsOff(entries: ReadonlyArray<{ pattern: string; what: string; count: number }>, names: readonly string[]): string[] {
  return entries.flatMap((entry) => {
    const found = names.filter((name) => new RegExp(entry.pattern).test(name)).length;
    return found === entry.count ? [] : [`${entry.what}: the pattern ${entry.pattern} matches ${found} controls of the page and the list says ${entry.count}: a new control that fits the family needs a line of its own (key, where, owner) or the count changed, and its phrase in 5.3`];
  });
}

/**
 * The texts of the controls whose place (`where`) is one the stub draws when it opens the page. Only these can account for a button of the tree: "Stäng", "Rensa" or "Ta bort" are texts of the list too, but of a dialog and
 * the row of the selected, so a new button of the page with one of those texts is not the control of the list.
 */
export function drawnLabels(controls: ReadonlyArray<{ where: string }>, labels: readonly string[], places: readonly string[]): Set<string> {
  return new Set(labels.filter((_, at) => places.includes(controls[at]!.where)));
}

/** The controls of the page that the list does not account for: not the text of a control of the list, and not matched by a line of what else the page has. */
export function unaccounted(names: readonly string[], labels: ReadonlySet<string>, patterns: readonly RegExp[]): string[] {
  return names.filter((name) => !labels.has(name) && !patterns.some((pattern) => pattern.test(name)));
}

/**
 * The lines of what else the page has whose pattern is a text of a control of the list as well: a pattern that matches a button of the table accounts for that button twice, and a new button of the same family
 * (a "Dra … till schemat", a "Mån 08:00–09:00, …") is let through by it (g660 N5). A pattern is for the cards, marks and counts, which have no text of their own in the list.
 */
export function patternsOfListedControls(entries: ReadonlyArray<{ pattern: string; what: string }>, labels: readonly string[]): string[] {
  return entries.flatMap((entry) => {
    const hit = labels.find((label) => new RegExp(entry.pattern).test(label));
    return hit === undefined ? [] : [`${entry.what}: the pattern ${entry.pattern} matches "${hit}", which is a control of the list: narrow the pattern or take the control out of the list`];
  });
}

/**
 * The places of the controls the stub draws, in the order the accessibility tree has them (the page's own order, top to bottom): the order of \`drawnAtOpen\` in the list is the one the page has, and a control of a
 * place that stands after a control of a later place in the tree says that the list is wrong about where it is (g660 N8). `names` are the tree's controls in tree order.
 */
export function placesOutOfOrder(controls: ReadonlyArray<{ where: string }>, labels: readonly string[], names: readonly string[], order: readonly string[]): string[] {
  const placeOf = new Map(labels.map((label, at) => [label, controls[at]!.where] as const));
  let latest = -1;
  const out: string[] = [];
  for (const name of names) {
    const place = placeOf.get(name);
    const at = place === undefined ? -1 : order.indexOf(place);
    if (at < 0) continue;
    if (at < latest) out.push(`"${name}" is in ${place} in the list, but the page has it after a control of ${order[latest]!}: the list's order of places (drawnAtOpen) or its "where" is wrong`);
    latest = Math.max(latest, at);
  }
  return out;
}

/** The controls that their owner does not ask for: `read` gives the text of a file of the web app, or null when there is no such file. */
export function notAskedByOwner(controls: ReadonlyArray<{ key: string; owner: string }>, owners: Readonly<Record<string, string>>, read: (path: string) => string | null): string[] {
  return controls
    .filter((control) => {
      const path = owners[control.owner];
      const source = path ? read(path) : null;
      return source === null || !asked(source, control.key);
    })
    .map((control) => `${control.key} is not asked for, outside the comments, in its owner ${control.owner} (${owners[control.owner] ?? 'not in owners'}): if the control is gone, take it out of the list and out of 5.3; if its text is drawn by another file, change the owner`);
}

/** What else the page has (alsoOnThePage) that no control of the page matches any more: a name for what is gone. */
export function staleLines(entries: ReadonlyArray<{ pattern: string; what: string }>, names: readonly string[]): string[] {
  return entries
    .filter((entry) => !names.some((name) => new RegExp(entry.pattern).test(name)))
    .map((entry) => `${entry.what}: no control of the page matches ${entry.pattern} any more (the page lost it, or the e2e stub no longer draws it): take the line out of alsoOnThePage, and its phrase out of 5.3 if nothing else needs it`);
}

/**
 * The lines of what else the page has whose phrase is not its own: a phrase that is another line's phrase, or part of it or has it as a part, or is the text of a control of the list (g667 J10, g660 N5). A line
 * is there for what 5.3 says of its cards, marks or counts, and a phrase it shares with another line, or a word that stands in the table as a button, is found in 5.3 whatever the text says of the line.
 */
export function phrasesBorrowed(entries: ReadonlyArray<{ what: string; manual: string }>, labels: readonly string[]): string[] {
  return entries.flatMap((entry, at) => [
    ...entries.slice(at + 1).filter((other) => entry.manual.includes(other.manual) || other.manual.includes(entry.manual)).map((other) => `${entry.what}: its phrase "${entry.manual}" is the phrase of "${other.what}" ("${other.manual}") or part of it: each line has a phrase of its own in 5.3`),
    ...labels.filter((label) => label === entry.manual).map((label) => `${entry.what}: its phrase "${entry.manual}" is the text of a control of the list: a button of the table is not what 5.3 says of this line`),
  ]);
}

/** What else the page has (alsoOnThePage) whose phrase the text does not have. */
export function phrasesLacking(entries: ReadonlyArray<{ what: string; manual: string }>, text: string): string[] {
  return entries.filter((entry) => !text.includes(entry.manual)).map((entry) => `${entry.what}: "${entry.manual}" is not in 5.3`);
}

describe('5.3 and the board (E10)', () => {
  const section = sectionOf(MANUAL, 's53', 's54');
  // The table "Brädet knapp för knapp" and the table of keys: each control is a row of the first, each key a row of the second.
  const buttons = sliceOf(MANUAL, '<h4 id="bradets-knappar"', '<h4 id="bradets-tangenter"');
  const keys = sliceOf(MANUAL, '<h4 id="bradets-tangenter"', '<h4 id="oversikten"');
  const labels = INVENTORY.controls.map((control) => {
    const label = message(control.key);
    // A button whose text holds a value ("Slå ihop med halvan från {date}") is written in the manual with … where the value stands.
    return typeof label === 'string' ? label.replace(/\{\w+\}/g, '…') : `<${control.key} is not in sv.json>`;
  });

  // The page's controls as the list names them: the three filters say their choice after their own text.
  const onThePage = withoutChoice(controlsOf(BASELINE), ['filterGroup', 'filterTeacher', 'filterRoom'].map((key) => String(message(`timetable.${key}`))));

  // The texts of the controls the stub draws when it opens the page: only these account for a button of the tree.
  const drawn = drawnLabels(INVENTORY.controls, labels, INVENTORY.drawnAtOpen);

  it('lists each control once, and each is a text in the language file', () => {
    expect(new Set(INVENTORY.controls.map((control) => control.key)).size).toBe(INVENTORY.controls.length);
    expect(INVENTORY.controls.filter((control) => typeof message(control.key) !== 'string').map((control) => `${control.key} is not a text in web/messages/sv.json`)).toEqual([]);
  });

  it('writes every control of the list as a button in the table of buttons of 5.3, as the page names it', () => {
    expect(section).toContain(buttons);
    expect(lacks(buttons, labels, [])).toEqual([]);
  });

  it('says where each control is as the table of buttons says it, in its Var column or under the button that holds it, and what a Var cell says of the order (först, sist) is the page\'s own order', () => {
    const placed = INVENTORY.controls.map((control, at) => ({ label: labels[at]!, where: control.where }));
    expect(whereLacks(buttons, placed)).toEqual([]);
    expect(positionsOff(buttons, placed, onThePage)).toEqual([]);
    expect(rowsOutOfOrder(buttons, placed, onThePage)).toEqual([]);
  });

  it('has every row of the page\'s own list of keys, the key and what it does as the page says it', () => {
    expect(KEY_ROWS.length).toBeGreaterThanOrEqual(14);
    expect(lacks(keys, [], KEY_ROWS)).toEqual([]);
  });

  it('names no control that its owner does not ask for any more: each key is asked for, outside the comments, through a translator of its namespace, in the file the list says owns it', () => {
    expect(notAskedByOwner(INVENTORY.controls, INVENTORY.owners, (path) => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), 'utf8') : null))).toEqual([]);
  });

  it('has an owner for every control, and every owner is a file of the web app', () => {
    expect(INVENTORY.controls.filter((control) => !INVENTORY.owners[control.owner]).map((control) => control.key)).toEqual([]);
    expect(Object.values(INVENTORY.owners).filter((path) => !path.startsWith('web/') || !existsSync(join(ROOT, path)))).toEqual([]);
  });

  it('accounts for every button, choice and switch the page has when the stub draws it: a text of the list, or a line of what else the page has (cards, marks, counts)', () => {
    const names = onThePage;
    expect(names.length).toBeGreaterThan(20);
    const patterns = INVENTORY.alsoOnThePage.map((entry) => new RegExp(entry.pattern));
    expect(unaccounted(names, drawn, patterns).map((name) => `"${name}" is a control of the page (web/e2e/aria-baselines/admin-schema.yml) and docs/manual/bradets-kontroller.json does not have it: add it there (key, where, owner) and as a button in the table of 5.3, or, if it is a mark, a card or a count, as a line of alsoOnThePage with a phrase 5.3 has`)).toEqual([]);
    // A line that no control of the page matches any more is a name for what is gone.
    expect(staleLines(INVENTORY.alsoOnThePage, names)).toEqual([]);
  });

  it('has no control in the tree without a name, and every line of what else the page has matches as many controls as it says (g666 L-8)', () => {
    expect(unnamedControls(BASELINE)).toEqual([]);
    expect(countsOff(INVENTORY.alsoOnThePage, onThePage)).toEqual([]);
  });

  it('has no clickable element without a role in the files that own the controls: a div with an onClick is a control the tree of the stub does not show (g668, g667 Y21)', () => {
    const found = Object.values(INVENTORY.owners).flatMap((path) => clickableWithoutRole(readFileSync(join(ROOT, path), 'utf8')).map((hit) => `${path}: ${hit}`));
    expect(found).toEqual([]);
  });

  it('does not let the text of a dialog or of the row of the selected account for a new button of the page, and lets the toolbar\'s own through', () => {
    const patterns = INVENTORY.alsoOnThePage.map((entry) => new RegExp(entry.pattern));
    expect(unaccounted(['Versioner', 'Stäng', 'Rensa', 'Ta bort', 'Lås', 'Parkera', 'Gör plats', 'Ångra'], drawn, patterns)).toEqual(['Stäng', 'Rensa', 'Ta bort', 'Lås', 'Parkera', 'Gör plats']);
  });

  it('has no line of what else the page has whose pattern is also the text of a control of the list: a pattern is for cards, marks and counts (g660 N5)', () => {
    expect(patternsOfListedControls(INVENTORY.alsoOnThePage, labels)).toEqual([]);
  });

  it('has the controls the stub draws in the order the list names their places in (drawnAtOpen), as the page has them from top to bottom (g660 N8)', () => {
    expect(placesOutOfOrder(INVENTORY.controls, labels, onThePage, INVENTORY.drawnAtOpen)).toEqual([]);
  });

  it('names, as drawn at open, only places the list has controls in, and every one of them is a place of the toolbar or the tray', () => {
    const places = new Set(INVENTORY.controls.map((control) => control.where));
    expect(INVENTORY.drawnAtOpen.filter((place) => !places.has(place))).toEqual([]);
    expect(INVENTORY.drawnAtOpen.length).toBeGreaterThan(0);
  });

  it('gives each line of what else the page has a phrase of its own: not another line\'s, and not the text of a control of the list (g667 J10)', () => {
    expect(phrasesBorrowed(INVENTORY.alsoOnThePage, labels)).toEqual([]);
  });

  it('writes in 5.3 what it says the page has besides the buttons of the table: each line of the list has its phrase in the section', () => {
    // In the part of 5.3 about the buttons (its text before the table and the table), where each phrase stands: not anywhere in the section, which is 88,000 characters.
    expect(phrasesLacking(INVENTORY.alsoOnThePage, flat(buttons))).toEqual([]);
  });
});

describe('the numbers and choices of Adressen och färgen (E8 PR 3)', () => {
  const section = sectionOf(MANUAL, 's53', 's54');
  const text = flat(section);
  const web = (path: string): string => readFileSync(join(ROOT, 'web', path), 'utf8');

  it('says how many names the colour key shows before it says how many more, as the key does', () => {
    const shown = Number(/const MOST_SHOWN = (\d+);/.exec(web('components/schedule/colour-key.tsx'))?.[1]);
    expect(shown).toBe(40);
    expect(text).toContain('Är de fler än fyrtio står de första fyrtio');
  });

  it('says how many colours the palette has, as the palette has them', () => {
    const palette = /export const CARD_PALETTE = \[([\s\S]*?)\] as const;/.exec(web('lib/card-palette.ts'))?.[1] ?? '';
    expect(palette.match(/"#[0-9a-f]{6}"/g)).toHaveLength(10);
    expect(text).toContain('Paletten har tio färger');
  });

  it('has the colour choices the address knows, the same three the page lets the reader pick', () => {
    const address = /export const COLOURS = \[([^\]]*)\]/.exec(web('lib/timetable-address.ts'))?.[1] ?? '';
    expect([...address.matchAll(/"(\w+)"/g)].map((match) => match[1])).toEqual(['subject', 'teacher', 'room']);
    expect(['colourSubject', 'colourTeacher', 'colourRoom'].map((key) => message(`timetable.${key}`))).toEqual(['Efter ämne', 'Efter lärare', 'Efter sal']);
  });

  it('says that a click on Grundschema in the menu starts over, and what an address with no view means', () => {
    expect(text).toContain('Ett klick på Grundschema i menyn börjar om');
    // The year that is being planned stays, in the page and in the address (g657 F3): the sentence is what keepInAddress does.
    expect(text).toContain('utom för läsåret. Planerar du nästa läsår står det kvar, i sidan och i adressen');
    expect(text).toContain('Förvalet står inte i adressen');
    // Measured in a production build (g658 P1, P1b): with next year in the address each click on the row adds a history entry, and with the active year only the first does.
    expect(text).toContain('blir det ett steg i historiken för varje klick');
  });
});

describe('the check itself', () => {
  const doc = '<h3 id="s53">5.3</h3><p>Knappen <span class="ui">Ångra</span> och <span class="ui">Gör&nbsp;om</span>.</p><table><tr><td>Ctrl+Z</td><td>Ångrar och gör om.</td></tr></table><h3 id="s54">5.4</h3>';
  const part = sectionOf(doc, 's53', 's54');

  it('passes a section that has them', () => {
    expect(lacks(part, ['Ångra', 'Gör om'], [{ keys: 'Ctrl+Z', does: 'Ångrar och gör om.' }])).toEqual([]);
  });

  it('finds a button that is not written as one, a key that is missing, and a sentence that is not the page\'s', () => {
    expect(lacks(part, ['Versioner'], [])).toHaveLength(1);
    expect(lacks(part, ['Ångra'], [{ keys: 'Delete', does: 'Tar bort lektionen.' }])).toEqual(['the key "Delete" is not in the list']);
    expect(lacks(part, [], [{ keys: 'Ctrl+Z', does: 'Ångrar.' }])).toEqual(['what "Ctrl+Z" does is not as the page says it: "Ångrar."']);
    // A word in the prose is no button.
    expect(lacks('<p>Tryck på Versioner.</p>', ['Versioner'], [])).toHaveLength(1);
  });

  it('finds a key row that says the right thing under another key, and a key that is only a letter of another word', () => {
    const rows = '<table><tr><td>L</td><td>Låser lektionen.</td></tr><tr><td>P</td><td>Parkerar lektionen.</td></tr></table>';
    expect(lacks(rows, [], [{ keys: 'L', does: 'Låser lektionen.' }, { keys: 'P', does: 'Parkerar lektionen.' }])).toEqual([]);
    expect(lacks(rows.replace('<td>L</td>', '<td>K</td>'), [], [{ keys: 'L', does: 'Låser lektionen.' }])).toEqual(['the key "L" is not in the list']);
    expect(lacks(rows.replace('Låser', 'Parkerar').replace('Parkerar lektionen.</td></tr></table>', 'Låser lektionen.</td></tr></table>'), [], [{ keys: 'L', does: 'Låser lektionen.' }])).toHaveLength(1);
  });

  it('takes a filter that says its choice for the filter, and no other button with a colon', () => {
    expect(withoutChoice(['Grupper: 4.2', 'Versioner', 'Vy: Lista', 'Grupper'], ['Grupper', 'Salar'])).toEqual(['Grupper', 'Versioner', 'Vy: Lista', 'Grupper']);
  });

  it('reads the buttons and links of an accessibility tree, in single quotes too, and not the headings or the text', () => {
    const tree = ['- main:', '  - heading "Grundschema" [level=1]', '  - button "Versioner"', '  - \'button "Utkast: 5 ändringar ej publicerade"\'', '  - combobox "Vy": Kombinerad vy', '  - button "Ångra" [disabled]', '  - text: Mån Tis', '  - link "Nästa steg":', '    - /url: /sv/admin/gaps'].join('\n');
    expect(controlsOf(tree)).toEqual(['Versioner', 'Utkast: 5 ändringar ej publicerade', 'Vy', 'Ångra', 'Nästa steg']);
  });

  it('reads every role of a control the reader presses, ticks, types in, picks from or follows, and a name with a quote, a backslash, a number or a single quote in it', () => {
    const roles = ['button', 'link', 'combobox', 'checkbox', 'switch', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'radio', 'tab', 'textbox', 'searchbox', 'spinbutton', 'slider', 'option', 'treeitem'];
    expect(controlsOf(roles.map((role) => `  - ${role} "Ny ${role}"`).join('\n'))).toEqual(roles.map((role) => `Ny ${role}`));
    // A heading and a row are not controls; a quote and a backslash are escaped as JSON escapes them; a number is a name like any other; a single quote is doubled when the whole line is in single quotes.
    expect(controlsOf(['  - heading "Rubrik"', '  - row "Rad"', '  - button "Säg \\"hej\\""', '  - button "a\\\\b"', '  - button "7"', "  - 'button \"Elevens ''val'': ett\"'", '  - button "Elevens \'val\'"'].join('\n'))).toEqual(['Säg "hej"', 'a\\b', '7', "Elevens 'val': ett", "Elevens 'val'"]);
  });

  it('lets only a control of a place the stub draws account for a button of the tree: not "Stäng" of a dialog or "Rensa" of the row of the selected', () => {
    const controls = [{ where: 'Verktygsraden' }, { where: 'Raden för markerade' }, { where: 'Filterraden' }, { where: 'I lektionens dialog, och i vyn' }];
    const drawn = drawnLabels(controls, ['Versioner', 'Rensa', 'Ångra', 'Stäng'], ['Verktygsraden', 'Filterraden']);
    expect([...drawn]).toEqual(['Versioner', 'Ångra']);
    expect(unaccounted(['Versioner', 'Rensa', 'Stäng'], drawn, [])).toEqual(['Rensa', 'Stäng']);
  });

  it('names a control that its owner does not ask for: a call in a comment, a file that is not there, an owner the list does not have, and a key of another namespace', () => {
    const files: Record<string, string> = { 'web/a.tsx': 'const t = useTranslations("timetable");\n{/* {t("publish")} */}\n<b>{t("versions")}</b>\n// t("print")' };
    const controls = ['timetable.versions', 'timetable.publish', 'timetable.print', 'timetable.addLesson', 'timetable.undo', 'swaps.versions'];
    const owner = ['a', 'a', 'a', 'gone', 'missing', 'a'];
    const list = controls.map((key, at) => ({ key, owner: owner[at]! }));
    expect(notAskedByOwner(list, { a: 'web/a.tsx', gone: 'web/gone.tsx' }, (path) => files[path] ?? null).map((line) => line.split(' ')[0])).toEqual(['timetable.publish', 'timetable.print', 'timetable.addLesson', 'timetable.undo', 'swaps.versions']);
  });

  it('finds a line of what else the page has that no control matches any more, and a phrase that the text does not have', () => {
    const lines = [{ pattern: '^Att lägga \\d+$', what: 'Att lägga', manual: 'antalet som är kvar' }, { pattern: '^Gammalt$', what: 'Något som togs bort', manual: 'ordet som saknas' }];
    expect(staleLines(lines, ['Versioner', 'Att lägga 3'])).toEqual([expect.stringContaining('Något som togs bort: no control of the page matches ^Gammalt$ any more')]);
    expect(phrasesLacking(lines, 'Här står antalet som är kvar.')).toEqual(['Något som togs bort: "ordet som saknas" is not in 5.3']);
  });

  it('finds a control of the page that the list and the other lines do not have, and no other', () => {
    const labels = new Set(['Versioner', 'Ångra']);
    const patterns = [/^Att lägga \d+$/];
    expect(unaccounted(['Versioner', 'Att lägga 2', 'Nytt verktyg', 'Ångra'], labels, patterns)).toEqual(['Nytt verktyg']);
    expect(unaccounted(['Versioner'], labels, patterns)).toEqual([]);
  });

  it('asks for nothing in a comment: a block comment, a line comment and a JSX comment are not the page, and a string that holds `//` or `/*` is not a comment (g660 N6)', () => {
    const page = 'const t = useTranslations("timetable");\n/* t("versions") */\n// t("publish")\n{/* t("print") */}\n<a href="http://x/y">{t("addLesson")}</a>';
    expect(asked(page, 'timetable.addLesson')).toBe(true);
    for (const key of ['timetable.versions', 'timetable.publish', 'timetable.print']) expect(asked(page, key)).toBe(false);
    // The strings the two regular expressions got wrong: a `//` in a string, a `/*` in a string (accept="image/*"), and a comment right after a quote.
    const tricky = 'const t = useTranslations("timetable");\nconst url = "see // this"; <input accept="image/*" />; {t("versions")}; const q = "a"; // t("publish")\nconst s = \'x\'; /* t("print") */ t("addLesson");';
    expect(asked(tricky, 'timetable.versions')).toBe(true);
    expect(asked(tricky, 'timetable.addLesson')).toBe(true);
    expect(asked(tricky, 'timetable.publish')).toBe(false);
    expect(asked(tricky, 'timetable.print')).toBe(false);
  });

  it('asks for a key by its own namespace and not by its last part', () => {
    const page = 'const t = useTranslations("timetable"); const x = { which: "versions" }; <input type="button" /> t("lessonTime.button"); t("publish");';
    expect(asked(page, 'timetable.lessonTime.button')).toBe(true);
    expect(asked(page, 'timetable.publish')).toBe(true);
    expect(asked(page, 'timetable.versions')).toBe(false);
    expect(asked(page, 'swaps.publish')).toBe(false);
    expect(asked('const tSwaps = useTranslations("swaps"); tSwaps("dropOffers.room");', 'swaps.dropOffers.room')).toBe(true);
    expect(asked('const t = useTranslations("boardTray"); t("makeRoom");', 'swaps.makeRoom')).toBe(false);
  });

  it('finds a control that is not where the list says: in the Var column or under a button, and nowhere else', () => {
    const table = '<table><tr><th>Knapp</th><th>Var</th><th>Vad</th></tr>'
      + '<tr><td><span class="ui">Versioner</span></td><td>Verktygsraden</td><td>Sparar.</td></tr>'
      + '<tr><td><span class="ui">Fler åtgärder</span></td><td>Verktygsraden</td><td>Menyn med <span class="ui">Skriv ut</span>.</td></tr>'
      + '<tr><td><span class="ui">Ångra</span></td><td>Filterraden, först</td><td>Ett steg.</td></tr></table>';
    const ok = [{ label: 'Versioner', where: 'Verktygsraden' }, { label: 'Skriv ut', where: 'Fler åtgärder' }, { label: 'Ångra', where: 'Filterraden' }];
    expect(whereLacks(table, ok)).toEqual([]);
    // The table says Verktygsraden and the list says Under brädet; the menu does not name the control; a control that is in no row.
    expect(whereLacks(table, [{ label: 'Versioner', where: 'Under brädet' }])).toHaveLength(1);
    expect(whereLacks(table, [{ label: 'Optimera salar', where: 'Fler åtgärder' }])).toHaveLength(1);
    expect(whereLacks(table, [{ label: 'Publicera', where: 'Verktygsraden' }])).toHaveLength(1);
  });

  it('finds a pattern that is the text of a control of the list as well, and a control whose place the tree has after a later place (g660 N5, N8)', () => {
    const lines = [{ pattern: '^Dra .+ till schemat$', what: 'Parkerad lektion' }, { pattern: '^Versioner.*$', what: 'För vitt mönster' }];
    expect(patternsOfListedControls(lines, ['Versioner', 'Ångra'])).toEqual([expect.stringContaining('För vitt mönster: the pattern ^Versioner.*$ matches "Versioner"')]);
    expect(patternsOfListedControls(lines, ['Ångra'])).toEqual([]);
    expect(patternsOfListedControls([{ pattern: '.*', what: 'Allt' }], ['Ångra'])).toHaveLength(1);
    const controls = [{ where: 'Verktygsraden' }, { where: 'Filterraden' }, { where: 'Under brädet' }];
    const order = ['Verktygsraden', 'Filterraden', 'Under brädet'];
    expect(placesOutOfOrder(controls, ['Versioner', 'Filter', 'Parkering'], ['Versioner', 'Att lägga 2', 'Filter', 'Parkering'], order)).toEqual([]);
    // The filter row's control drawn before the toolbar's: the list's order of places, or a "where", is wrong.
    expect(placesOutOfOrder(controls, ['Versioner', 'Filter', 'Parkering'], ['Filter', 'Versioner', 'Parkering'], order)).toEqual([expect.stringContaining('"Versioner" is in Verktygsraden in the list, but the page has it after a control of Filterraden')]);
  });

  it('says a place when the Var cell is the place, or the place and where in it the buttons stand, and not when a longer name merely begins with it or the cell goes on in words of its own (g660 N8, g667 H01)', () => {
    expect(saysWhere('Filterraden', 'Filterraden')).toBe(true);
    expect(saysWhere('Filterraden, först', 'Filterraden')).toBe(true);
    expect(saysWhere('Filterraden, sist', 'Filterraden')).toBe(true);
    expect(saysWhere('Verktygsradens meny', 'Verktygsraden')).toBe(false);
    expect(saysWhere('Under brädet och på kortet', 'Under brädet')).toBe(false);
    // A continuation that says something else about the place, in a comma or in brackets, is not a note of the order.
    expect(saysWhere('Filterraden, men bara i Översikt', 'Filterraden')).toBe(false);
    expect(saysWhere('Verktygsraden (längst till höger)', 'Verktygsraden')).toBe(false);
    expect(saysWhere('Filterraden, först i Översikt', 'Filterraden')).toBe(false);
    expect(saysWhere('Filterraden, först', 'Verktygsraden')).toBe(false);
  });

  it('holds a "först" or a "sist" in a Var cell to the order the page draws the place\'s controls in (g667 H01)', () => {
    const table = '<table><tr><th>Knapp</th><th>Var</th><th>Vad</th></tr>'
      + '<tr><td><span class="ui">Ångra</span>, <span class="ui">Gör om</span></td><td>Filterraden, först</td><td>Ett steg.</td></tr>'
      + '<tr><td><span class="ui">Grupper</span></td><td>Filterraden</td><td>Filtrerar.</td></tr>'
      + '<tr><td><span class="ui">Färg</span></td><td>Filterraden, sist</td><td>Färgar.</td></tr></table>';
    const controls = [{ label: 'Ångra', where: 'Filterraden' }, { label: 'Gör om', where: 'Filterraden' }, { label: 'Grupper', where: 'Filterraden' }, { label: 'Färg', where: 'Filterraden' }, { label: 'Versioner', where: 'Verktygsraden' }];
    expect(positionsOff(table, controls, ['Versioner', 'Ångra', 'Gör om', 'Grupper', 'Färg'])).toEqual([]);
    // The page draws Grupper before Ångra, and Färg is no longer last: both notes are wrong.
    expect(positionsOff(table, controls, ['Versioner', 'Grupper', 'Ångra', 'Gör om', 'Färg'])).toEqual([expect.stringContaining('"Ångra, Gör om" is said to be först in Filterraden, and the page has "Grupper" först there')]);
    expect(positionsOff(table, controls, ['Versioner', 'Ångra', 'Gör om', 'Färg', 'Grupper'])).toEqual([expect.stringContaining('"Färg" is said to be sist in Filterraden, and the page has "Grupper" sist there')]);
    // All of the row's buttons are held to the note, not only the first of them: "Gör om" after the filters, or a button of the place between the two, is a row that is wrong (g668).
    expect(positionsOff(table, controls, ['Versioner', 'Ångra', 'Grupper', 'Gör om', 'Färg'])).toEqual([expect.stringContaining('"Ångra, Gör om" is said to be först in Filterraden, and the page has "Grupper" först there')]);
    expect(positionsOff(table, controls, ['Versioner', 'Gör om', 'Ångra', 'Grupper', 'Färg'])).toEqual([]);
    const tail = '<table><tr><td><span class="ui">Grupper</span>, <span class="ui">Färg</span></td><td>Filterraden, sist</td><td>Två sista.</td></tr></table>';
    expect(positionsOff(tail, controls, ['Versioner', 'Ångra', 'Gör om', 'Färg', 'Grupper'])).toEqual([]);
    expect(positionsOff(tail, controls, ['Versioner', 'Ångra', 'Grupper', 'Gör om', 'Färg'])).toEqual([expect.stringContaining('"Grupper, Färg" is said to be sist in Filterraden, and the page has "Gör om" sist there')]);
    // Every control in the way is named, not the first of them (g668 I-5): Grupper and Färg both stand before the row's buttons.
    const crowded = positionsOff(table, controls, ['Versioner', 'Grupper', 'Färg', 'Ångra', 'Gör om']);
    expect(crowded).toHaveLength(2);
    expect(crowded[0]).toContain('and the page has "Grupper", "Färg" först there');
    // And at the other end, the control nearest the edge is named first: Gör om stands last, and Ångra before it.
    const crowdedEnd = positionsOff(tail, controls, ['Versioner', 'Grupper', 'Färg', 'Ångra', 'Gör om']);
    expect(crowdedEnd).toHaveLength(1);
    expect(crowdedEnd[0]).toContain('and the page has "Gör om", "Ångra" sist there');
    // A place the page draws no control of is a note about nothing.
    expect(positionsOff(table, controls, ['Versioner'])).toHaveLength(2);
  });

  it('holds the rows of a place to the order the page draws their buttons in (g668, g667 Y17)', () => {
    const table = '<table><tr><td><span class="ui">Versioner</span></td><td>Verktygsraden</td><td>a</td></tr><tr><td><span class="ui">Fler åtgärder</span></td><td>Verktygsraden</td><td>b</td></tr>'
      + '<tr><td><span class="ui">Ångra</span>, <span class="ui">Gör om</span></td><td>Filterraden, först</td><td>c</td></tr><tr><td><span class="ui">Per</span></td><td>Filterraden</td><td>d</td></tr><tr><td><span class="ui">Grupper</span></td><td>Filterraden</td><td>e</td></tr></table>';
    const controls = [{ label: 'Versioner', where: 'Verktygsraden' }, { label: 'Fler åtgärder', where: 'Verktygsraden' }, { label: 'Ångra', where: 'Filterraden' }, { label: 'Gör om', where: 'Filterraden' }, { label: 'Per', where: 'Filterraden' }, { label: 'Grupper', where: 'Filterraden' }];
    // Per is not drawn at open: its row has no place in the order.
    expect(rowsOutOfOrder(table, controls, ['Versioner', 'Fler åtgärder', 'Ångra', 'Gör om', 'Grupper'])).toEqual([]);
    expect(rowsOutOfOrder(table, controls, ['Fler åtgärder', 'Versioner', 'Ångra', 'Gör om', 'Grupper'])).toEqual([expect.stringContaining('"Fler åtgärder" is listed after a row whose buttons the page draws after them in Verktygsraden')]);
    expect(rowsOutOfOrder(table, controls, ['Versioner', 'Fler åtgärder', 'Grupper', 'Ångra', 'Gör om'])).toEqual([expect.stringContaining('"Grupper" is listed after')]);
    // One row's buttons around another row's button: the row is not before it.
    expect(rowsOutOfOrder(table, controls, ['Versioner', 'Fler åtgärder', 'Ångra', 'Grupper', 'Gör om'])).toEqual([expect.stringContaining('"Grupper" is listed after')]);
  });

  it('finds a control with no name in a tree: a button with only a state, with only text, a link and a field with none, and not a named one, a heading or the text of the page (g666 L-8, g660 N3)', () => {
    const tree = ['- main:', '  - heading "Grundschema" [level=1]', '  - button "Versioner"', '  - button', '  - button [disabled]', '  - button: Spara', "  - 'link \"Nästa steg\"':", '  - link:', '    - /url: /sv/admin/gaps', '  - textbox', '  - text: en knapp utan namn', '  - paragraph', '  - region "Parkering":', '  - buttonish "Inte en roll"'].join('\n');
    expect(unnamedControls(tree).map((line) => line.split(' ')[0])).toEqual(['button', 'button', 'button', 'link', 'textbox']);
    expect(unnamedControls(['  - button "Versioner"', '  - \'button "Utkast: 5"\'', '  - combobox "Vy": Kombinerad vy', '  - heading "Rubrik"'].join('\n'))).toEqual([]);
  });

  it('finds an element with an onClick and no role in a source file, and not a button, a link, an element with a role, a component or an element with no click (g668, g667 Y21)', () => {
    expect(clickableWithoutRole('const a = <div onClick={go}>Klicka</div>;')).toEqual([expect.stringContaining('<div> with an onClick and no role, line 1')]);
    expect(clickableWithoutRole('const a = <li {...rest} onClick={go} />;\nconst b = <span\n  onClick={go}>x</span>;')).toEqual([expect.stringContaining('<li>'), expect.stringContaining('<span>')]);
    expect(clickableWithoutRole('const a = <button onClick={go}>x</button>; const b = <a href="/x" onClick={go}>y</a>; const c = <div role="button" onClick={go}>z</div>; const d = <Button onClick={go}>w</Button>; const e = <div>v</div>;')).toEqual([]);
  });

  it('reads a clickable element with no role as a control: its text is a name the list must have, and one with no text is a control with no name (g667 Y21)', () => {
    const tree = ['- main:', '  - button "Versioner"', '  - generic [cursor=pointer]: Klicka här', "  - 'generic [cursor=pointer]: \"Ångra: ett steg\"'", '  - generic [cursor=pointer]:', '    - img', '  - generic: Vanlig text', '  - generic [active]: Fokus'].join('\n');
    expect(controlsOf(tree)).toEqual(['Versioner', 'Klicka här', 'Ångra: ett steg']);
    expect(unnamedControls(tree)).toEqual([expect.stringContaining('a clickable element with no text of its own')]);
    // A div with an onClick is a control the list does not have until the list has it.
    expect(unaccounted(controlsOf(tree), new Set(['Versioner']), [])).toEqual(['Klicka här', 'Ångra: ett steg']);
    expect(clickableTextOf('  - generic: Vanlig text')).toBeNull();
  });

  it('finds a family of the page that has more or fewer controls than its line says: a new button that fits a pattern is one more, and a card that is gone is one less (g666 L-8, g660 N5)', () => {
    const lines = [{ pattern: '^Dra .+ till schemat$', what: 'Parkerad lektion', count: 1 }, { pattern: '^Att lägga \\d+$', what: 'Att lägga', count: 1 }];
    expect(countsOff(lines, ['Versioner', 'Dra Bild till schemat', 'Att lägga 2'])).toEqual([]);
    // A button of the same family that is not the card (the page's own "Dra alla lektioner till schemat", a second counter).
    expect(countsOff(lines, ['Dra Bild till schemat', 'Dra alla lektioner till schemat', 'Att lägga 2'])).toEqual([expect.stringContaining('Parkerad lektion: the pattern ^Dra .+ till schemat$ matches 2 controls of the page and the list says 1')]);
    expect(countsOff(lines, ['Dra Bild till schemat', 'Att lägga 2', 'Att lägga 3'])).toEqual([expect.stringContaining('Att lägga: the pattern ^Att lägga \\d+$ matches 2 controls')]);
    // A family with none left is a line for what is gone.
    expect(countsOff(lines, ['Att lägga 2'])).toEqual([expect.stringContaining('Parkerad lektion: the pattern ^Dra .+ till schemat$ matches 0 controls')]);
  });

  it('finds a line of what else the page has whose phrase is another line\'s, part of it, or the text of a button (g667 J10)', () => {
    const lines = [{ what: 'Läsårsknapparna', manual: 'Läsårsknapparna' }, { what: 'Parkerad lektion', manual: 'Du drar tillbaka den till brädet' }, { what: 'Utkast-märket', manual: 'märket Utkast' }];
    expect(phrasesBorrowed(lines, ['Versioner', 'Parkering'])).toEqual([]);
    // The card line borrows the school years' phrase: both lines are found in 5.3 by one sentence.
    expect(phrasesBorrowed([lines[0]!, { ...lines[1]!, manual: 'Läsårsknapparna' }, lines[2]!], [])).toEqual([expect.stringContaining('Läsårsknapparna: its phrase "Läsårsknapparna" is the phrase of "Parkerad lektion"')]);
    // A phrase that is part of another, in either direction.
    expect(phrasesBorrowed([lines[0]!, { ...lines[1]!, manual: 'Läsårsknapparna i sidhuvudet' }], [])).toHaveLength(1);
    expect(phrasesBorrowed([{ ...lines[0]!, manual: 'Läsårsknapparna i sidhuvudet' }, lines[1]!, { ...lines[2]!, manual: 'sidhuvudet' }], [])).toHaveLength(1);
    // A phrase that is a button of the table.
    expect(phrasesBorrowed([{ ...lines[1]!, manual: 'Parkering' }], ['Versioner', 'Parkering'])).toEqual([expect.stringContaining('is the text of a control of the list')]);
  });

  it('says a section that is not there', () => {
    expect(() => sectionOf('<h3 id="s1">1</h3>', 's53', 's54')).toThrow('not in the manual');
  });
});
