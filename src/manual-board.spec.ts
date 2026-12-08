import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/*
 * HANDBOKENS 5.3 OCH BRÄDET (E10). Avsnittet "Granska och justera grundschemat" i användarmanualen (docs/manual/anvandarmanual.html) ska beskriva varje knapp och varje tangent på
 * Grundschema-brädet. Det som hindrar att en knapp läggs till, byter namn eller tas bort utan att handboken följer med är det här:
 *
 *   - docs/manual/bradets-kontroller.json listar knapparna och valen (nycklar i web/messages/sv.json). Varje nyckel ska finnas i språkfilen, och dess text ska stå som en knapp
 *     (<span class="ui">…</span>) i tabellen "Brädet knapp för knapp" i 5.3, inte var som helst i avsnittet: en knapp som byter namn i språkfilen faller här tills handboken har fått samma namn;
 *   - varje kontrolls "where" i listan ska stämma med den tabellen: antingen står det i Var-kolumnen på kontrollens egen rad (raden får säga mer efter det, "Filterraden, först"), eller är det en
 *     knapp i första cellen på en annan rad vars tredje cell nämner kontrollen (valen under Vy, posterna under Fler åtgärder, det dialogen Justera lektion rymmer). Det jämför listan med
 *     handbokens tabell, inte med var knappen står på sidan;
 *   - varje rad i boardKeys.keys i språkfilen (tangentlistan som sidan själv visar på ?) ska stå som en RAD i tabellen "Tangenter på brädet", tangenten i första cellen och vad den gör i den
 *     andra, ord för ord: handboken säger det sidan säger, under den tangent sidan säger det;
 *   - en nyckel i listan som ingen kod längre använder (knappen är borta) faller också: nyckeln ska frågas genom en översättare för sin egen namnrymd (`useTranslations("timetable")` och
 *     `t("versions")`), så att listan inte blir en samling namn på det som inte finns;
 *   - de tal och val som adressen och färgen (E8 PR 3) nämner (fyrtio namn, tio färger, tre färgval) hålls mot koden i ett eget block.
 *
 * Det säger inte att beskrivningen är RÄTT: det är för den som läser diffen. Vad provet inte ser: en ny knapp på sidan som saknar rad i listan (provet utgår från listan, inte från sidan),
 * en nyckel som frågas från flera filer (att ta bort knappen på sidan som äger den fäller inget), och ett `t("…")` i en kommentar (räknas som att nyckeln frågas). Sista provet visar att
 * kontrollen kan falla, på små dokument med ett fel var.
 */

const ROOT = join(__dirname, '..');
const MANUAL = readFileSync(join(ROOT, 'docs/manual/anvandarmanual.html'), 'utf8');
const MESSAGES = JSON.parse(readFileSync(join(ROOT, 'web/messages/sv.json'), 'utf8')) as Record<string, unknown>;
const INVENTORY = JSON.parse(readFileSync(join(ROOT, 'docs/manual/bradets-kontroller.json'), 'utf8')) as { controls: Array<{ key: string; where: string }> };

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

/**
 * The controls whose "where" in the list is not where the table says they are: either the control's own row has it in its Var column (the row may say more after it: "Filterraden, först"), or the "where" is
 * a button of another row's first cell and that row's third cell names the control (the choices under Vy, the items of Fler åtgärder, what the dialog Justera lektion holds).
 */
export function whereLacks(markup: string, controls: ReadonlyArray<{ label: string; where: string }>): string[] {
  const rows = buttonRows(markup);
  return controls
    .filter((control) => !rows.some((row) => (row.names.has(control.label) && row.where.startsWith(control.where)) || (row.names.has(control.where) && row.does.has(control.label))))
    .map((control) => `"${control.label}" is not where the list says it is: "${control.where}"`);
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

const message = (key: string): unknown => key.split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), MESSAGES);
const KEY_ROWS = Object.values((MESSAGES['boardKeys'] as { keys: Record<string, { keys: string; does: string }> }).keys);

/**
 * Whether a file asks for the message `key` ("timetable.versions") the way the web app does: through a translator made for the key's namespace (`const t = useTranslations("timetable")`) and called with the rest
 * of the key as a literal (`t("versions")`). The last part of the key alone ("versions", "button", "publish") is found in a prop, an `type="button"` or another namespace, and a button that was taken away stood.
 */
export function asked(source: string, key: string): boolean {
  const [namespace, ...rest] = key.split('.');
  const name = rest.join('.').replace(/\./g, '\\.');
  const translators = [...source.matchAll(new RegExp(`\\b(\\w+)\\s*=\\s*useTranslations\\(\\s*"${namespace}"\\s*\\)`, 'g'))].map((match) => match[1]!);
  return translators.some((translator) => new RegExp(`\\b${translator}\\(\\s*"${name}"`).test(source));
}

/** Every .ts and .tsx file under the web app that is not a test, as text: where a key of the language file is asked for. */
function webSources(): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.next' || name === 'messages' || name === 'e2e') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) found.push(readFileSync(path, 'utf8'));
    }
  };
  for (const dir of ['app', 'components', 'lib']) if (existsSync(join(ROOT, 'web', dir))) walk(join(ROOT, 'web', dir));
  return found;
}

describe('5.3 and the board (E10)', () => {
  const section = sectionOf(MANUAL, 's53', 's54');
  // The table "Brädet knapp för knapp" and the table of keys: each control is a row of the first, each key a row of the second.
  const buttons = sliceOf(MANUAL, '<h4 id="bradets-knappar"', '<h4 id="bradets-tangenter"');
  const keys = sliceOf(MANUAL, '<h4 id="bradets-tangenter"', '<h4 id="oversikten"');
  const labels = INVENTORY.controls.map((control) => {
    const label = message(control.key);
    return typeof label === 'string' ? label : `<${control.key} is not in sv.json>`;
  });

  it('lists each control once, and each is a text in the language file', () => {
    expect(new Set(INVENTORY.controls.map((control) => control.key)).size).toBe(INVENTORY.controls.length);
    expect(INVENTORY.controls.filter((control) => typeof message(control.key) !== 'string').map((control) => `${control.key} is not a text in web/messages/sv.json`)).toEqual([]);
  });

  it('writes every control of the list as a button in the table of buttons of 5.3, as the page names it', () => {
    expect(section).toContain(buttons);
    expect(lacks(buttons, labels, [])).toEqual([]);
  });

  it('says where each control is as the table of buttons says it, in its Var column or under the button that holds it', () => {
    expect(whereLacks(buttons, INVENTORY.controls.map((control, at) => ({ label: labels[at]!, where: control.where })))).toEqual([]);
  });

  it('has every row of the page\'s own list of keys, the key and what it does as the page says it', () => {
    expect(KEY_ROWS.length).toBeGreaterThanOrEqual(14);
    expect(lacks(keys, [], KEY_ROWS)).toEqual([]);
  });

  it('names no control that no code asks for any more: each key is asked for through a translator of its own namespace', () => {
    const sources = webSources();
    const gone = INVENTORY.controls.filter((control) => !sources.some((source) => asked(source, control.key)));
    expect(gone.map((control) => control.key)).toEqual([]);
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

  it('says a section that is not there', () => {
    expect(() => sectionOf('<h3 id="s1">1</h3>', 's53', 's54')).toThrow('not in the manual');
  });
});
