import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pristine } from '../../test/utils/pristine-source';
import { nameAmong, type NamedChild } from './child-name';

const ROOT = pristine(join(__dirname, '..', '..'));

const child = (id: string, firstName: string, lastName: string, over: Partial<NamedChild> = {}): NamedChild => ({ id, firstName, lastName, isActive: true, ...over });
const names = (among: NamedChild[]) => among.map((one) => nameAmong(one, among));

describe("the name of a child in a guardian's notice", () => {
  const ella = child('1', 'Ella', 'Nord', { className: '7B' });
  const bo = child('2', 'Bo', 'Nord', { className: '7B' });

  it('is the first name where no other has it, and the whole name where one has', () => {
    expect(names([ella, bo])).toEqual(['Ella', 'Bo']);
    expect(names([ella, bo, child('3', 'ELLA', 'Berg')])).toEqual(['Ella Nord', 'Bo', 'ELLA Berg']);
  });

  it('adds the class where the whole name is the same, and a number where the classes do not tell them apart', () => {
    expect(names([ella, child('3', 'Ella', 'Nord', { className: '8A' })])).toEqual(['Ella Nord, 7B', 'Ella Nord, 8A']);
    expect(names([child('3', 'Ella', 'Nord', { className: '7B' }), ella])).toEqual(['Ella Nord (2)', 'Ella Nord (1)']);
  });

  it('does not count a child who has left against one who has not, and numbers the one who left after', () => {
    const left = child('0', 'Ella', 'Nord', { isActive: false });
    expect(nameAmong(ella, [ella, left])).toBe('Ella');
    expect(nameAmong(left, [ella, left])).toBe('Ella Nord (2)');
  });

  // The guardian reads the notice beside the names on their pages: one rule, written in three places.
  it("is the web's rule, line for line, whatever the quotes", () => {
    const rule = (path: string) => {
      const text = readFileSync(join(ROOT, path), 'utf8');
      const from = text.indexOf('const same = ');
      const to = text.indexOf('return `${whole} (${order.findIndex');
      expect([from > 0, to > from]).toEqual([true, true]);
      // The app's copy says the helper's return type; the other two leave it to be inferred.
      return text.slice(from, text.indexOf('\n}\n', to)).replace(/"/g, "'").replace('): boolean =>', ') =>');
    };
    expect(rule('src/family/child-name.ts')).toBe(rule('web/lib/child-name.ts'));
    expect(rule('mobile/src/utils/childName.ts')).toBe(rule('web/lib/child-name.ts'));
  });
});
