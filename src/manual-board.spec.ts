import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/*
 * HANDBOKENS 5.3 OCH BRÄDET (E10). Avsnittet "Granska och justera grundschemat" i användarmanualen (docs/manual/anvandarmanual.html) ska beskriva varje knapp och varje tangent på
 * Grundschema-brädet. Det som hindrar att en knapp läggs till, byter namn eller tas bort utan att handboken följer med är det här:
 *
 *   - docs/manual/bradets-kontroller.json listar knapparna och valen (nycklar i web/messages/sv.json). Varje nyckel ska finnas i språkfilen, och dess text ska stå som en knapp
 *     (<span class="ui">…</span>) i 5.3: en knapp som byter namn i språkfilen faller här tills handboken har fått samma namn;
 *   - varje rad i boardKeys.keys i språkfilen (tangentlistan som sidan själv visar på ?) ska stå i 5.3, både tangenten och vad den gör, ord för ord: handboken säger det sidan säger;
 *   - en nyckel i listan som ingen kod längre använder (knappen är borta) faller också, så att listan inte blir en samling namn på det som inte finns.
 *
 * Det säger inte att beskrivningen är RÄTT: det är för den som läser diffen. Färgen (E8 PR 3) står i listan som ett val med tre värden, och adressen i texten under rubriken Adressen och färgen. Sista provet visar att kontrollen
 * kan falla, på små dokument med ett fel var.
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

/** The texts the section writes as a button or a choice (`<span class="ui">…</span>`). */
export function uiTexts(section: string): Set<string> {
  return new Set([...section.matchAll(/<span class="ui">([\s\S]*?)<\/span>/g)].map((match) => flat(match[1]!)));
}

/** What the section lacks of what it should name: the control labels as buttons, and the key rows as written. */
export function lacks(section: string, labels: readonly string[], rows: ReadonlyArray<{ keys: string; does: string }>): string[] {
  const ui = uiTexts(section);
  const text = flat(section);
  return [
    ...labels.filter((label) => !ui.has(label)).map((label) => `the button "${label}" is not written as a button (span.ui)`),
    ...rows.flatMap((row) => [
      ...(text.includes(row.keys) ? [] : [`the key "${row.keys}" is not in the list`]),
      ...(text.includes(row.does) ? [] : [`what "${row.keys}" does is not as the page says it: "${row.does}"`]),
    ]),
  ];
}

const message = (key: string): unknown => key.split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), MESSAGES);
const KEY_ROWS = Object.values((MESSAGES['boardKeys'] as { keys: Record<string, { keys: string; does: string }> }).keys);

/** Every .ts and .tsx file under the web app that is not a test, as text: where a key of the language file is asked for. */
function webSources(): string {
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
  return found.join('\n');
}

describe('5.3 and the board (E10)', () => {
  const section = sectionOf(MANUAL, 's53', 's54');
  const labels = INVENTORY.controls.map((control) => {
    const label = message(control.key);
    return typeof label === 'string' ? label : `<${control.key} is not in sv.json>`;
  });

  it('lists each control once, and each is a text in the language file', () => {
    expect(new Set(INVENTORY.controls.map((control) => control.key)).size).toBe(INVENTORY.controls.length);
    expect(INVENTORY.controls.filter((control) => typeof message(control.key) !== 'string').map((control) => `${control.key} is not a text in web/messages/sv.json`)).toEqual([]);
  });

  it('writes every control of the list as a button in 5.3, as the page names it', () => {
    expect(lacks(section, labels, [])).toEqual([]);
  });

  it('has every row of the page\'s own list of keys, the key and what it does as the page says it', () => {
    expect(KEY_ROWS.length).toBeGreaterThanOrEqual(14);
    expect(lacks(section, [], KEY_ROWS)).toEqual([]);
  });

  it('names no control that no code asks for any more: the last part of each key is a name the web app uses', () => {
    const sources = webSources();
    const gone = INVENTORY.controls.filter((control) => !sources.includes(`"${control.key.split('.').slice(1).join('.')}"`) && !sources.includes(`"${control.key.split('.').pop()}"`));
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
    expect(text).toContain('Förvalet står inte i adressen');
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
    expect(lacks(part, ['Ångra'], [{ keys: 'Delete', does: 'Tar bort lektionen.' }])).toHaveLength(2);
    expect(lacks(part, [], [{ keys: 'Ctrl+Z', does: 'Ångrar.' }])).toEqual(['what "Ctrl+Z" does is not as the page says it: "Ångrar."']);
    // A word in the prose is no button.
    expect(lacks('<p>Tryck på Versioner.</p>', ['Versioner'], [])).toHaveLength(1);
  });

  it('says a section that is not there', () => {
    expect(() => sectionOf('<h3 id="s1">1</h3>', 's53', 's54')).toThrow('not in the manual');
  });
});
