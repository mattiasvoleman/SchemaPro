import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/*
 * package.json overrides parse5 to 8.1.1 (GHSA-wp8c-jm64-5g84), which is ESM only, under jsdom 20, which asks for ^7 and loads it with `require`. Nothing in the app or in these
 * tests draws a page with jsdom (the environment is node), so only this shows that the override holds. It runs in a plain Node: jest's own `require` does not load ES modules.
 */
const inNode = `
  const { readFileSync } = require('node:fs');
  const { dirname, join } = require('node:path');
  const jsdom = dirname(require.resolve('jsdom/package.json'));
  const parse5 = require.resolve('parse5', { paths: [jsdom] });
  const home = parse5.slice(0, parse5.lastIndexOf('node_modules/parse5/') + 'node_modules/parse5/'.length);
  const { version } = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8'));
  const { JSDOM } = require('jsdom');
  // The two low surrogates in a row are what parse5 7 threw a RangeError on.
  const { document } = new JSDOM('<p id="a">a &amp; b</p><p>' + String.fromCharCode(0xdc00, 0xdc00) + '</p>').window;
  document.body.firstElementChild.setAttribute('title', '<x>');
  process.stdout.write(JSON.stringify({ version, text: document.getElementById('a').textContent, html: document.body.firstElementChild.outerHTML }));
`;

describe('the overridden parse5', () => {
  it('is what jsdom loads, parses what crashed the old one and writes a document back', () => {
    const output = execFileSync(process.execPath, ['-e', inNode], { cwd: join(__dirname, '../..'), encoding: 'utf8' });
    const found = JSON.parse(output) as { version: string; text: string; html: string };
    expect(found.version).toBe('8.1.1');
    expect(found.text).toBe('a & b');
    expect(found.html).toMatch(/^<p id="a" title="(<x>|&lt;x&gt;)">a &amp; b<\/p>$/);
  });
});
