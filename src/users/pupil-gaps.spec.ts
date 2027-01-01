import { divisionsOf, type TeachingGroupFacts } from './pupil-gaps';

const group = (id: string, members: string[], over: Partial<TeachingGroupFacts> = {}): TeachingGroupFacts => ({
  id,
  name: id,
  blockIds: [],
  subjectIds: [],
  memberIds: new Set(members),
  ...over,
});
const klass = ['a', 'b', 'c', 'd', 'e'];

describe('the parallel groups a class is divided into', () => {
  it('asks about the groups of one block that hold a pupil of the class, and covers whoever is in any group of the block', () => {
    const divisions = divisionsOf(klass, [
      group('Spanska', ['a', 'b'], { blockIds: ['sprak'] }),
      group('Franska', ['c'], { blockIds: ['sprak'] }),
      // In the block with no pupil of this class: not named in the question, and a pupil there would be covered.
      group('Tyska', ['x'], { blockIds: ['sprak'] }),
    ]);
    expect(divisions).toHaveLength(1);
    expect(divisions[0]!.key).toBe('block:sprak');
    expect(divisions[0]!.groups.map((entry) => entry.name)).toEqual(['Franska', 'Spanska']);
    expect([...divisions[0]!.covered].sort()).toEqual(['a', 'b', 'c', 'x']);
  });

  it('asks the same of one subject split over several groups, with no block', () => {
    const divisions = divisionsOf(klass, [
      group('Ma A', ['a', 'b'], { subjectIds: ['ma'] }),
      group('Ma B', ['c', 'd'], { subjectIds: ['ma'] }),
    ]);
    expect(divisions.map((entry) => entry.key)).toEqual(['subject:ma']);
  });

  it('does not call a class divided when all of it that is in a group is in one', () => {
    expect(divisionsOf(klass, [group('Spanska', klass, { blockIds: ['sprak'] }), group('Franska', ['x'], { blockIds: ['sprak'] })])).toEqual([]);
  });

  it('does not call a class divided by groups that together hold half of it or less: support groups divide nothing', () => {
    const half = ['a', 'b', 'c', 'd'];
    const support = [group('Stöd 1', ['a'], { subjectIds: ['stod'] }), group('Stöd 2', ['b'], { subjectIds: ['stod'] })];
    expect(divisionsOf(half, support)).toEqual([]);
    // One more of the four and they hold more than half.
    expect(divisionsOf(half, [support[0]!, group('Stöd 2', ['b', 'c'], { subjectIds: ['stod'] })])).toHaveLength(1);
  });

  it('asks once where a block and a subject name the same groups', () => {
    const over = { blockIds: ['sprak'], subjectIds: ['msp'] };
    const divisions = divisionsOf(klass, [group('Spanska', ['a', 'b'], over), group('Franska', ['c', 'd'], over)]);
    expect(divisions.map((entry) => entry.key)).toEqual(['block:sprak']);
  });

  it('asks about two blocks apart, and about none of a group that is in neither a block nor a shared subject', () => {
    const divisions = divisionsOf(klass, [
      group('Spanska', ['a', 'b'], { blockIds: ['sprak'] }),
      group('Franska', ['c'], { blockIds: ['sprak'] }),
      group('Slöjd 1', ['a', 'c'], { blockIds: ['slojd'] }),
      group('Slöjd 2', ['b', 'd'], { blockIds: ['slojd'] }),
      group('SvA', ['e'], { subjectIds: ['sva'] }),
    ]);
    expect(divisions.map((entry) => entry.key)).toEqual(['block:slojd', 'block:sprak']);
  });

  it('says nothing of a school with no teaching groups, or of a class with no pupil', () => {
    expect(divisionsOf(klass, [])).toEqual([]);
    expect(divisionsOf([], [group('Spanska', ['x'], { blockIds: ['sprak'] }), group('Franska', ['y'], { blockIds: ['sprak'] })])).toEqual([]);
  });
});
