import { nameAmong, wholeNameAmong, type NamedChild } from './childName';

const child = (id: string, firstName: string, lastName: string, over: Partial<NamedChild> = {}): NamedChild => ({ id, firstName, lastName, isActive: true, ...over });
const names = (among: NamedChild[]) => among.map((one) => nameAmong(one, among));

describe("the name of a child among a guardian's children", () => {
  const ella = child('1', 'Ella', 'Nord', { className: '7B' });
  const bo = child('2', 'Bo', 'Nord', { className: '7B' });

  it('is the first name where no other has it', () => {
    expect(names([ella, bo])).toEqual(['Ella', 'Bo']);
    expect(nameAmong(ella, [ella])).toBe('Ella');
    expect(nameAmong(ella, [])).toBe('Ella');
  });

  it('is the whole name where another has the same first name, for each of them', () => {
    expect(names([ella, bo, child('3', 'Ella', 'Berg', { className: '7B' })])).toEqual(['Ella Nord', 'Bo', 'Ella Berg']);
  });

  it('takes two spellings that differ in capitals as the same name', () => {
    expect(nameAmong(ella, [ella, child('3', 'ELLA', 'Berg')])).toBe('Ella Nord');
    expect(nameAmong(ella, [ella, child('3', 'ella', 'NORD', { className: '8A' })])).toBe('Ella Nord, 7B');
  });

  it('adds the class where the whole name is the same, and only for those who share it', () => {
    const other = child('3', 'Ella', 'Nord', { className: '8A' });
    expect(names([ella, other, bo])).toEqual(['Ella Nord, 7B', 'Ella Nord, 8A', 'Bo']);
    expect(names([ella, other, child('4', 'Ella', 'Berg')])).toEqual(['Ella Nord, 7B', 'Ella Nord, 8A', 'Ella Berg']);
  });

  it.each([
    ['the same class', '7B'],
    ['the same class in other capitals', '7b'],
    ['no class', null],
    ['a list that says no class', undefined],
  ])('numbers them by id where the classes do not tell them apart: %s', (_case, className) => {
    const later = child('9', 'Ella', 'Nord', { className });
    expect(names([later, ella])).toEqual(['Ella Nord (2)', 'Ella Nord (1)']);
    // The same whatever order the list is in.
    expect(names([ella, later])).toEqual(['Ella Nord (1)', 'Ella Nord (2)']);
  });

  it('numbers all of them where only some have a class of their own', () => {
    const three = [ella, child('3', 'Ella', 'Nord', { className: '7B' }), child('5', 'Ella', 'Nord', { className: '8A' })];
    expect(names(three)).toEqual(['Ella Nord (1)', 'Ella Nord (2)', 'Ella Nord (3)']);
  });

  it('does not count a child who has left against one who is still at school', () => {
    const left = child('0', 'Ella', 'Nord', { isActive: false, className: null });
    expect(nameAmong(ella, [left, ella])).toBe('Ella');
    // The one who has left is told apart from the one who has not, and numbered after, though their id comes first.
    expect(nameAmong(left, [left, ella])).toBe('Ella Nord (2)');
  });

  it('does not take a child for their own namesake', () => {
    expect(nameAmong(ella, [ella, { ...ella }])).toBe('Ella');
  });

  it('gives no two children of one list the same name, whoever has left and whatever the classes', () => {
    const variants = ['Nord', 'Berg'].flatMap((lastName) =>
      ['7B', '8A', null].flatMap((className) => [true, false].map((isActive) => ({ lastName, className, isActive }))),
    );
    // Every list of four children called Ella, in each mix of last names, classes and who is still at school.
    const same: string[] = [];
    for (let mix = 0; mix < variants.length ** 4; mix += 1) {
      const list = [0, 1, 2, 3].map((place) => child(String(place), 'Ella', '', variants[Math.floor(mix / variants.length ** place) % variants.length]));
      const said = names(list);
      if (new Set(said).size !== said.length) same.push(said.join(' | '));
    }
    expect(same).toEqual([]);
  });
});

describe('the whole name of a child, for the lists of what was sent', () => {
  it('is the first and last name, and says the class or the number of the choices where two share it', () => {
    const one = (id: string, lastName: string, className: string | null = null) => ({ id, firstName: 'Ella', lastName, isActive: true, className });
    const apart = [one('1', 'Nord', '7B'), one('3', 'Berg')];
    expect(apart.map((child) => wholeNameAmong(child, apart))).toEqual(['Ella Nord', 'Ella Berg']);
    expect(wholeNameAmong(apart[0]!, [apart[0]!])).toBe('Ella Nord');
    const twice = [one('1', 'Nord', '7B'), one('3', 'Nord', '8A')];
    expect(twice.map((child) => wholeNameAmong(child, twice))).toEqual(['Ella Nord, 7B', 'Ella Nord, 8A']);
    const alike = [one('1', 'Nord'), one('3', 'Nord')];
    expect(alike.map((child) => wholeNameAmong(child, alike))).toEqual(['Ella Nord (1)', 'Ella Nord (2)']);
  });
});
