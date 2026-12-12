import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * No real municipality in the repo (X1, omgång 17).
 *
 * The repo is public, and a school's identity must not be readable from it: the municipality of the school this was built for ("<name> kommun" as the huvudman of
 * a fixture, a riktmärke cited by the municipality that published it) says whose school it is. Test data uses invented names (Exempelby, Östra Provby).
 * The same goes for the name of a school chain, also where it is only a reference to the trade (a chain whose model the product supports): no real school or
 * chain is named in the repo, and a number said to be a real school's is changed to one that is nobody's.
 *
 * This guard holds every tracked text file to it WITHOUT naming the municipality: it hashes each word of the files (lower case, and without a trailing "s", so the
 * genitive counts) and compares the hash with the one below, which is SHA-256 of the name in lower case. The name is therefore not in the repo, and a file that
 * writes it is a failing test. A list of every Swedish municipality would not work in its place: "Stockholm" is in Europe/Stockholm, and other names are ordinary
 * words and surnames the test data uses.
 *
 * A name found is the file's to change: write an invented one. History is not rewritten.
 */

const ROOT = join(__dirname, '..');

/** A name the repo must not hold: SHA-256 of the name in lower case, and its length in letters (a word of another length is not hashed, which is what keeps this fast). */
interface Guarded {
  readonly sha256: string;
  readonly letters: number;
  /** FNV-1a of the name in lower case: a 32-bit pre-filter so that the SHA-256 of a window is computed for a handful of windows, not for millions. */
  readonly fnv: number;
  /** Also find the name inside a longer word ("<name>skolan", "<name>Kommun", "Nya<name>"): Swedish writes a place as the first part of a compound. */
  readonly inCompounds: boolean;
}

const GUARDED: readonly Guarded[] = [
  // The municipality of the school the product was built for (not named here, by design).
  { sha256: '3b5534070804ff583951bd0eef6c8bb668ba76a82ca9c9aa4055f3c98c3410b9', letters: 8, fnv: 2753232136, inCompounds: true },
  // A school chain: no real school or chain is named in the repo, also where the name is only a reference to the trade (not named here, by design).
  { sha256: 'df0b82039a53e0cdabfed50febaa89bc2ccc75b00c0b04fe53c63f85a1bccb3d', letters: 14, fnv: 173878865, inCompounds: true },
];

const WORD = /[\p{L}\p{M}]+/gu;
const sha256 = (word: string): string => createHash('sha256').update(word, 'utf8').digest('hex');

/**
 * FNV-1a over the code units of text[from, to), each with bit 5 set: that is the lower case of every letter of Latin-1 (a-z, and å, ä, ö, é and the rest), so a window
 * of the text in either case gets the hash of the name in lower case, without a new string for every word. A name with a letter outside Latin-1 needs another pre-filter.
 */
function fnv1a(text: string, from = 0, to = text.length): number {
  let hash = 0x811c9dc5;
  for (let at = from; at < to; at += 1) {
    hash ^= text.charCodeAt(at) | 0x20;
    // times the FNV prime 0x01000193, in shifts: Math.imul is some ten times slower than this inside Jest's sandbox (3 s against 10 s for the tracked files).
    hash = (hash + (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)) >>> 0;
  }
  return hash;
}

/** Whether `word` (NFC) holds a guarded name as a part of it: a window of the name's length, pre-filtered by FNV and settled by SHA-256. */
function holdsInCompound(word: string, entry: Guarded): boolean {
  for (let from = 0; from + entry.letters <= word.length; from += 1) {
    if (fnv1a(word, from, from + entry.letters) !== entry.fnv) continue;
    if (sha256(word.slice(from, from + entry.letters).toLowerCase()) === entry.sha256) return true;
  }
  return false;
}

/** Each place `text` has a guarded word, as { line }: the hash of the word in lower case, or of the word without a trailing "s", is a guarded one; for a name guarded `inCompounds`, a word that holds it (camelCase, or a run of letters like "<name>skolan") is one too. */
function guardedWordsIn(text: string, guarded: readonly Guarded[] = GUARDED): Array<{ line: number }> {
  const hashes = new Set(guarded.map((entry) => entry.sha256));
  const lengths = new Set(guarded.flatMap((entry) => [entry.letters, entry.letters + 1]));
  const compounded = guarded.filter((entry) => entry.inCompounds);
  const shortest = Math.min(...compounded.map((entry) => entry.letters), Infinity);
  const found: Array<{ line: number }> = [];
  let line = 1;
  let counted = 0;
  for (const match of text.matchAll(WORD)) {
    // A word is cut to its length before it is hashed: the tracked files hold millions of words, and only a word as long as a guarded name (or one longer, for the s) can be one.
    if (match[0].length < shortest && !lengths.has(match[0].length) && !/[\p{M}]/u.test(match[0])) continue;
    const word = match[0].normalize('NFC');
    let hit = false;
    if (lengths.has(word.length)) {
      const lower = word.toLowerCase();
      hit = hashes.has(sha256(lower)) || (lower.endsWith('s') && hashes.has(sha256(lower.slice(0, -1))));
    }
    for (const entry of compounded) {
      if (hit) break;
      hit = word.length >= entry.letters && holdsInCompound(word, entry);
    }
    if (!hit) continue;
    // The line is counted from the last hit, so a file with none is read once.
    for (let at = text.indexOf('\n', counted); at !== -1 && at < match.index!; at = text.indexOf('\n', at + 1)) {
      line += 1;
      counted = at + 1;
    }
    found.push({ line });
  }
  return found;
}

/** Binary or generated files that hold no text this guard reads. */
const NOT_TEXT = /\.(?:pdf|png|jpe?g|gif|ico|webp|woff2?|ttf|otf|xlsx?|zip|gz|mp4)$/i;

const tracked = (): string[] =>
  execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter((path) => path !== '' && !NOT_TEXT.test(path));

describe('the guard, on an invented name that stands in for the real one', () => {
  // The same mechanism with the hash of a name invented for this test, so that the real one needs no place here.
  const stand: Guarded = { sha256: sha256('exempelby'), letters: 9, fnv: fnv1a('exempelby'), inCompounds: false };
  const compounding: Guarded = { ...stand, inCompounds: true };

  it('finds the word as it is written, in capitals, in a slug and in an address', () => {
    expect(guardedWordsIn('Exempelby kommun är huvudman', [stand])).toEqual([{ line: 1 }]);
    expect(guardedWordsIn('EXEMPELBY', [stand])).toEqual([{ line: 1 }]);
    expect(guardedWordsIn('https://www.exempelby.example/skolor', [stand])).toEqual([{ line: 1 }]);
    expect(guardedWordsIn('rektor@exempelby.example', [stand])).toEqual([{ line: 1 }]);
  });

  it('finds the genitive (a trailing s), and says the line', () => {
    expect(guardedWordsIn('Skolan\nExempelbys riktmärke\nsist', [stand])).toEqual([{ line: 2 }]);
    expect(guardedWordsIn('a\nb\nExempelby\nc\nexempelbys', [stand])).toEqual([{ line: 3 }, { line: 5 }]);
  });

  it('does not find another word, a longer word the name begins, or the invented names the test data uses', () => {
    expect(guardedWordsIn('Exempelbyn Exempelbyar Exempelbyskolan Exempel Provby Östra Provby Stockholm Europe/Stockholm Berg Lund', [stand])).toEqual([]);
  });

  it('finds a name with å, ä or ö whichever way the letters are written (one code point or a letter and a mark)', () => {
    const swedish: Guarded = { sha256: sha256('öxelby'), letters: 6, fnv: fnv1a('öxelby'), inCompounds: false };
    expect(guardedWordsIn('Öxelby', [swedish])).toEqual([{ line: 1 }]);
    expect(guardedWordsIn('O\u0308xelby', [swedish])).toEqual([{ line: 1 }]);
    expect(guardedWordsIn('Öxelbys', [swedish])).toEqual([{ line: 1 }]);
  });

  it('finds a guarded name inside a compound (a school, an inhabitant, a camelCase identifier, a last part) when it is asked to, and only then', () => {
    for (const text of ['Exempelbyskolan', 'Exempelbyborna', 'ExempelbyKommun', 'exempelbyKommun', 'nyaExempelby', 'NyaExempelby', 'EXEMPELBYSKOLAN', 'const exempelbyKommun = 1;']) {
      expect(guardedWordsIn(text, [compounding])).toEqual([{ line: 1 }]);
      expect(guardedWordsIn(text, [stand])).toEqual([]);
    }
    expect(guardedWordsIn('Exempel Provby Exempelbo Stockholm Europe/Stockholm Berg Lund Östra', [compounding])).toEqual([]);
  });
});

describe('the guard, on the repo as tracked', () => {
  it('holds a hash of 64 hex digits and the length in letters of a name', () => {
    for (const entry of GUARDED) {
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.letters).toBeGreaterThan(2);
    }
  });

  it('finds no word of a tracked text file that is the name, or the name with a trailing s (the file and the line are what it prints)', () => {
    const hits: string[] = [];
    for (const path of tracked()) {
      // The path is text too: a file named after the municipality.
      for (const hit of guardedWordsIn(path)) hits.push(`${path} (the path)`);
      let text: string;
      try {
        text = readFileSync(join(ROOT, path), 'utf8');
      } catch {
        continue;
      }
      for (const hit of guardedWordsIn(text)) hits.push(`${path}:${hit.line}`);
    }
    // The municipality is replaced by an invented one (Exempelby kommun), as the files that held it were (X1).
    expect(hits).toEqual([]);
  });
});
