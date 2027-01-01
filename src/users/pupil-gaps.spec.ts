import { ASKED_AT_MOST, divisionsOf, type TeachingGroupFacts } from './pupil-gaps';

const inBlock = (blockId: string, subjectId: string) => ({ blockId, subjectId });
const loose = (subjectId: string) => ({ blockId: null, subjectId });
const group = (id: string, members: string[], over: Partial<TeachingGroupFacts> = {}): TeachingGroupFacts => ({
  id,
  name: id,
  posts: [],
  replaces: false,
  memberIds: new Set(members),
  ...over,
});
const klass = ['a', 'b', 'c', 'd', 'e'];
const namesOf = (divisions: ReturnType<typeof divisionsOf>) => divisions.map((division) => division.groups.map((entry) => entry.name));

describe('the parallel groups a class is divided into', () => {
  it('takes the groups of one block that hold a pupil of the class, by name, and covers whoever is in them', () => {
    const divisions = divisionsOf(klass, [
      group('Spanska', ['a', 'b'], { posts: [inBlock('sprak', 'es')] }),
      group('Franska', ['c'], { posts: [inBlock('sprak', 'fr')] }),
      // In the block with no pupil of this class: not named.
      group('Tyska', ['x'], { posts: [inBlock('sprak', 'de')] }),
    ]);
    expect(namesOf(divisions)).toEqual([['Franska', 'Spanska']]);
    expect([...divisions[0]!.covered].sort()).toEqual(['a', 'b', 'c']);
    expect(divisions[0]!.asked).toBe(true);
  });

  it('takes one subject split over several groups, with no block', () => {
    expect(namesOf(divisionsOf(klass, [group('Ma A', ['a', 'b'], { posts: [loose('ma')] }), group('Ma B', ['c', 'd'], { posts: [loose('ma')] })]))).toEqual([['Ma A', 'Ma B']]);
  });

  it('makes one division of groups that share a block or a subject, through one another too', () => {
    // Franska is in two blocks of different subjects, and so makes one division of all that is in either.
    const divisions = divisionsOf(klass, [
      group('Spanska', ['a', 'b'], { posts: [inBlock('sprak', 'es')] }),
      group('Franska', ['c'], { posts: [inBlock('sprak', 'fr'), inBlock('kurs', 'fr')] }),
      group('Tyska', ['d', 'e'], { posts: [inBlock('kurs', 'de')] }),
    ]);
    expect(namesOf(divisions)).toEqual([['Franska', 'Spanska', 'Tyska']]);
    expect([...divisions[0]!.covered].sort()).toEqual(klass);
  });

  it('joins a group of no block to a block that reads one subject: its pupils are not asked about the level groups', () => {
    const divisions = divisionsOf(klass, [
      group('Engelska 1', ['a', 'b'], { posts: [inBlock('niva', 'en')] }),
      group('Engelska 2', ['c'], { posts: [inBlock('niva', 'en')] }),
      group('Engelska stöd', ['d', 'e'], { posts: [loose('en')] }),
    ]);
    expect(namesOf(divisions)).toEqual([['Engelska 1', 'Engelska 2', 'Engelska stöd']]);
    expect([...divisions[0]!.covered].sort()).toEqual(klass);
  });

  it.each([
    ['one post', [inBlock('sprak', 'en')]],
    ['a lesson outside the block too', [inBlock('sprak', 'en'), loose('en')]],
  ])('keeps a block of different subjects apart from the level groups of one of them, with %s', (_what, posts) => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'];
    const divisions = divisionsOf(six, [
      group('Spanska', ['a', 'b', 'c'], { posts: [inBlock('sprak', 'es')] }),
      group('Förstärkt engelska', ['d', 'e'], { posts }),
      // 'f' reads English in a level group and has chosen no language.
      group('Engelska 1', ['a', 'b', 'd'], { posts: [loose('en')] }),
      group('Engelska 2', ['c', 'e', 'f'], { posts: [loose('en')] }),
    ]);
    expect(namesOf(divisions)).toEqual([
      ['Engelska 1', 'Engelska 2'],
      ['Förstärkt engelska', 'Spanska'],
    ]);
    expect(divisions[1]!.covered.has('f')).toBe(false);
    expect(divisions[1]!.asked).toBe(true);
  });

  it('reads a block by all its groups: one with no pupil of the class in it makes its subjects different too', () => {
    const divisions = divisionsOf(klass, [
      group('Förstärkt engelska', ['a', 'b'], { posts: [inBlock('sprak', 'en')] }),
      group('Spanska', ['x'], { posts: [inBlock('sprak', 'es')] }),
      group('Engelska 1', ['c'], { posts: [loose('en')] }),
    ]);
    expect(divisions).toEqual([]);
  });

  it('does not count a group that replaces a subject among the subjects of a block', () => {
    const divisions = divisionsOf(klass, [
      group('Engelska 1', ['a', 'b'], { posts: [inBlock('niva', 'en')] }),
      group('SvA', ['c'], { posts: [inBlock('niva', 'sva')], replaces: true }),
      group('Engelska stöd', ['d'], { posts: [loose('en')] }),
    ]);
    expect(namesOf(divisions)).toEqual([['Engelska 1', 'Engelska stöd']]);
  });

  it('keeps what both sets shared when a group joins them, whatever comes after', () => {
    // A and B meet only through C, and D shares a block that only A has.
    const divisions = divisionsOf(klass, [
      group('A', ['a'], { posts: [inBlock('x', 'a'), inBlock('z', 'a')] }),
      group('B', ['b'], { posts: [inBlock('y', 'b')] }),
      group('C', ['c'], { posts: [inBlock('x', 'c'), inBlock('y', 'c')] }),
      group('D', ['d'], { posts: [inBlock('z', 'd')] }),
    ]);
    expect(namesOf(divisions)).toEqual([['A', 'B', 'C', 'D']]);
  });

  it('is the same whatever order the rows come in and whatever their ids are', () => {
    // Two blocks where one's groups are among the other's.
    const rows = (first: string, second: string) => [
      group('Spanska', ['a', 'b'], { posts: [inBlock(first, 'es'), inBlock(second, 'es')] }),
      group('Franska', ['c'], { posts: [inBlock(first, 'fr'), inBlock(second, 'fr')] }),
      group('Tyska', ['d'], { posts: [inBlock(second, 'de')] }),
    ];
    const one = divisionsOf(klass, rows('1', '2'));
    const other = divisionsOf(klass, [...rows('9', '2')].reverse());
    expect(other).toEqual(one);
    expect(namesOf(one)).toEqual([['Franska', 'Spanska', 'Tyska']]);
  });

  it('lists two divisions of a class in the order of their groups\' names', () => {
    const divisions = divisionsOf(klass, [
      group('Spanska', ['a', 'b', 'c'], { posts: [inBlock('a-block', 'es')] }),
      group('Tyska', ['d'], { posts: [inBlock('a-block', 'de')] }),
      group('Slöjd 1', ['a', 'c'], { posts: [inBlock('z-block', 'sl')] }),
      group('Slöjd 2', ['b', 'd'], { posts: [inBlock('z-block', 'sl')] }),
    ]);
    expect(namesOf(divisions)).toEqual([
      ['Slöjd 1', 'Slöjd 2'],
      ['Spanska', 'Tyska'],
    ]);
  });

  it('leaves out a group that replaces a subject: whoever is not in it reads that subject with the class', () => {
    const sva = [
      group('SvA 1', ['a', 'b'], { posts: [loose('sva')], replaces: true }),
      group('SvA 2', ['c'], { posts: [loose('sva')], replaces: true }),
    ];
    expect(divisionsOf(klass, sva)).toEqual([]);
    // Nor does it cover anybody of a division it shares a block with.
    const divisions = divisionsOf(klass, [
      group('Franska', ['a', 'b'], { posts: [inBlock('sprak', 'fr')] }),
      group('Spanska', ['c'], { posts: [inBlock('sprak', 'es')] }),
      group('SvA', ['d'], { posts: [inBlock('sprak', 'sva')], replaces: true }),
    ]);
    expect(namesOf(divisions)).toEqual([['Franska', 'Spanska']]);
    expect(divisions[0]!.covered.has('d')).toBe(false);
  });

  it('does not call a class divided when all of it that is in a group is in one', () => {
    expect(divisionsOf(klass, [group('Spanska', klass, { posts: [inBlock('sprak', 'es')] }), group('Franska', ['x'], { posts: [inBlock('sprak', 'fr')] })])).toEqual([]);
  });

  it('does not call a class divided by groups that together hold half of it or less: support groups divide nothing', () => {
    const four = ['a', 'b', 'c', 'd'];
    const support = [group('Stöd 1', ['a'], { posts: [loose('stod')] }), group('Stöd 2', ['b'], { posts: [loose('stod')] })];
    expect(divisionsOf(four, support)).toEqual([]);
    // One more of the four and they hold more than half.
    expect(divisionsOf(four, [support[0]!, group('Stöd 2', ['b', 'c'], { posts: [loose('stod')] })])).toHaveLength(1);
  });

  it(`asks about the ones outside while they are at most ${ASKED_AT_MOST}, and about none of them above that`, () => {
    const twelve = Array.from({ length: 12 }, (_, index) => `p${index}`);
    const held = (inside: number) =>
      divisionsOf(twelve, [
        group('Franska', twelve.slice(0, 4), { posts: [inBlock('sprak', 'fr')] }),
        group('Spanska', twelve.slice(4, inside), { posts: [inBlock('sprak', 'es')] }),
      ]);
    expect(ASKED_AT_MOST).toBe(3);
    expect(held(12).map((division) => division.asked)).toEqual([true]);
    expect(held(9).map((division) => division.asked)).toEqual([true]);
    // Four outside: the class is still divided, and nobody is asked about.
    expect(held(8).map((division) => division.asked)).toEqual([false]);
    expect(namesOf(held(8))).toEqual([['Franska', 'Spanska']]);
  });

  it('says nothing of a school with no teaching groups, of a group in no block and no subject, or of a class with no pupil', () => {
    expect(divisionsOf(klass, [])).toEqual([]);
    expect(divisionsOf(klass, [group('Kör', ['a', 'b', 'c']), group('Orkester', ['d'])])).toEqual([]);
    expect(divisionsOf([], [group('Spanska', ['x'], { posts: [inBlock('sprak', 'es')] }), group('Franska', ['y'], { posts: [inBlock('sprak', 'fr')] })])).toEqual([]);
  });
});
