import { classesOfGroups } from './lunch-break';

/* A half reaches its class through the halves' pairs (g557, mutant l05): the pairs are all that says a lesson of 7A:1 is a lesson of 7A's pupils when nobody is placed in the half yet. */
describe('lunch-break: which classes a group reaches', () => {
  it('lets a half reach its class, and the class reach its half (a half does not eat)', () => {
    const reach = classesOfGroups(
      { membersByGroup: new Map(), homeClassOf: new Map(), halfPairs: [['7A:1', '7A']] },
      ['7A:1', '7A'],
      new Set(['7A']),
    );
    expect(reach.get('7A:1')).toEqual(['7A']);
    expect(reach.get('7A')).toEqual(['7A']);
  });
});
