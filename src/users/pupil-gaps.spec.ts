import { ASKED_AT_MOST, divisionsOf, type TeachingGroupFacts } from './pupil-gaps';

const group = (id: string, members: string[], over: Partial<TeachingGroupFacts> = {}): TeachingGroupFacts => ({
  id,
  name: id,
  blockIds: [],
  subjectIds: [],
  replaces: false,
  memberIds: new Set(members),
  ...over,
});
const klass = ['a', 'b', 'c', 'd', 'e'];
const namesOf = (divisions: ReturnType<typeof divisionsOf>) => divisions.map((division) => division.groups.map((entry) => entry.name));

describe('the parallel groups a class is divided into', () => {
  it('takes the groups of one block that hold a pupil of the class, by name, and covers whoever is in them', () => {
    const divisions = divisionsOf(klass, [
      group('Spanska', ['a', 'b'], { blockIds: ['sprak'] }),
      group('Franska', ['c'], { blockIds: ['sprak'] }),
      // In the block with no pupil of this class: not named.
      group('Tyska', ['x'], { blockIds: ['sprak'] }),
    ]);
    expect(namesOf(divisions)).toEqual([['Franska', 'Spanska']]);
    expect([...divisions[0]!.covered].sort()).toEqual(['a', 'b', 'c']);
    expect(divisions[0]!.asked).toBe(true);
  });

  it('takes one subject split over several groups, with no block', () => {
    expect(namesOf(divisionsOf(klass, [group('Ma A', ['a', 'b'], { subjectIds: ['ma'] }), group('Ma B', ['c', 'd'], { subjectIds: ['ma'] })]))).toEqual([['Ma A', 'Ma B']]);
  });

  it('makes one division of groups that share a block or a subject, through one another too', () => {
    // Tyska is outside the block and in the subject of Franska: one division of three, and no pupil of it is asked about.
    const divisions = divisionsOf(klass, [
      group('Spanska', ['a', 'b'], { blockIds: ['sprak'], subjectIds: ['msp-es'] }),
      group('Franska', ['c'], { blockIds: ['sprak'], subjectIds: ['msp'] }),
      group('Tyska', ['d', 'e'], { subjectIds: ['msp'] }),
    ]);
    expect(namesOf(divisions)).toEqual([['Franska', 'Spanska', 'Tyska']]);
    expect([...divisions[0]!.covered].sort()).toEqual(klass);
  });

  it('is the same whatever order the rows come in and whatever their ids are', () => {
    // Two blocks where one's groups are among the other's.
    const rows = (first: string, second: string) => [
      group('Spanska', ['a', 'b'], { blockIds: [first, second] }),
      group('Franska', ['c'], { blockIds: [first, second] }),
      group('Tyska', ['d'], { blockIds: [second] }),
    ];
    const one = divisionsOf(klass, rows('1', '2'));
    const other = divisionsOf(klass, [...rows('9', '2')].reverse());
    expect(other).toEqual(one);
    expect(namesOf(one)).toEqual([['Franska', 'Spanska', 'Tyska']]);
  });

  it('lists two divisions of a class in the order of their groups\' names', () => {
    const divisions = divisionsOf(klass, [
      group('Spanska', ['a', 'b', 'c'], { blockIds: ['a-block'] }),
      group('Tyska', ['d'], { blockIds: ['a-block'] }),
      group('Slöjd 1', ['a', 'c'], { blockIds: ['z-block'] }),
      group('Slöjd 2', ['b', 'd'], { blockIds: ['z-block'] }),
    ]);
    expect(namesOf(divisions)).toEqual([
      ['Slöjd 1', 'Slöjd 2'],
      ['Spanska', 'Tyska'],
    ]);
  });

  it('leaves out a group that replaces a subject: whoever is not in it reads that subject with the class', () => {
    const sva = [
      group('SvA 1', ['a', 'b'], { subjectIds: ['sva'], replaces: true }),
      group('SvA 2', ['c'], { subjectIds: ['sva'], replaces: true }),
    ];
    expect(divisionsOf(klass, sva)).toEqual([]);
    // Nor does it cover anybody of a division it shares a block with.
    const divisions = divisionsOf(klass, [
      group('Franska', ['a', 'b'], { blockIds: ['sprak'] }),
      group('Spanska', ['c'], { blockIds: ['sprak'] }),
      group('SvA', ['d'], { blockIds: ['sprak'], replaces: true }),
    ]);
    expect(namesOf(divisions)).toEqual([['Franska', 'Spanska']]);
    expect(divisions[0]!.covered.has('d')).toBe(false);
  });

  it('does not call a class divided when all of it that is in a group is in one', () => {
    expect(divisionsOf(klass, [group('Spanska', klass, { blockIds: ['sprak'] }), group('Franska', ['x'], { blockIds: ['sprak'] })])).toEqual([]);
  });

  it('does not call a class divided by groups that together hold half of it or less: support groups divide nothing', () => {
    const four = ['a', 'b', 'c', 'd'];
    const support = [group('Stöd 1', ['a'], { subjectIds: ['stod'] }), group('Stöd 2', ['b'], { subjectIds: ['stod'] })];
    expect(divisionsOf(four, support)).toEqual([]);
    // One more of the four and they hold more than half.
    expect(divisionsOf(four, [support[0]!, group('Stöd 2', ['b', 'c'], { subjectIds: ['stod'] })])).toHaveLength(1);
  });

  it(`asks about the ones outside while they are at most ${ASKED_AT_MOST}, and about none of them above that`, () => {
    const twelve = Array.from({ length: 12 }, (_, index) => `p${index}`);
    const held = (inside: number) =>
      divisionsOf(twelve, [
        group('Franska', twelve.slice(0, 4), { blockIds: ['sprak'] }),
        group('Spanska', twelve.slice(4, inside), { blockIds: ['sprak'] }),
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
    expect(divisionsOf([], [group('Spanska', ['x'], { blockIds: ['sprak'] }), group('Franska', ['y'], { blockIds: ['sprak'] })])).toEqual([]);
  });
});
