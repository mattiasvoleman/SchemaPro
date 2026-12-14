import { byName, countPupils, sumCounts, statusOf, type PupilCounts, type PupilStatus } from './crisis-views';

/*
 * K3b (skiva 12, 2026-12-14): räkningen av en larmlista, det enda som en administratör läser som siffror under ett larm. crisis-views.ts hade 53 % i nattens mutationsmått och
 * tio rader som inget prov rörde: att en markerad som saknad räknas som saknad och inte som hittad, att "inte i byggnaden" räknas för sig och aldrig som hittad, att summan av
 * grupperna är en summa och inte en differens, och att listan läses i svensk ordning. Ett fel i någon av dem är en elev som lämnas kvar i en byggnad som utrymts.
 */

const ALL: PupilStatus[] = ['FOUND', 'MISSING', 'AWAY', 'ABSENT_BEFORE', 'UNREPORTED'];

describe('statusOf: what the lists say of a pupil, in one word', () => {
  it('is the mark when there is one, and an absence before the alarm only for a pupil nobody has marked', () => {
    expect(statusOf('FOUND', null)).toBe('FOUND');
    expect(statusOf('MISSING', null)).toBe('MISSING');
    expect(statusOf('AWAY', null)).toBe('AWAY');
    // A mark overrules "absent before": a pupil the register called absent who turns up is found.
    expect(statusOf('FOUND', 'ATTENDANCE')).toBe('FOUND');
    expect(statusOf('MISSING', 'REPORTED')).toBe('MISSING');
    expect(statusOf(null, 'ATTENDANCE')).toBe('ABSENT_BEFORE');
    expect(statusOf(null, 'REPORTED')).toBe('ABSENT_BEFORE');
    expect(statusOf(null, null)).toBe('UNREPORTED');
  });

  it('reads a withdrawn mark as no mark at all, never as a state', () => {
    expect(statusOf('RETRACTED', null)).toBe('UNREPORTED');
    expect(statusOf('RETRACTED', 'ATTENDANCE')).toBe('ABSENT_BEFORE');
  });
});

describe('countPupils', () => {
  it('counts each status in its own count, and every pupil once in the total', () => {
    const counts = countPupils(['FOUND', 'FOUND', 'FOUND', 'MISSING', 'MISSING', 'AWAY', 'ABSENT_BEFORE', 'ABSENT_BEFORE', 'ABSENT_BEFORE', 'ABSENT_BEFORE', 'UNREPORTED']);

    expect(counts).toEqual({ pupils: 11, found: 3, missing: 2, away: 1, absentBefore: 4, unreported: 1 });
  });

  it('keeps a pupil who is marked not in the building apart from the found, and counts a pupil of every status in just one count', () => {
    for (const status of ALL) {
      const counts = countPupils([status]);
      const { pupils, ...rest } = counts;
      expect(pupils).toBe(1);
      expect(Object.values(rest).reduce((a, b) => a + b, 0)).toBe(1);
    }
    expect(countPupils(['AWAY'])).toEqual({ pupils: 1, found: 0, missing: 0, away: 1, absentBefore: 0, unreported: 0 });
    expect(countPupils(['MISSING'])).toEqual({ pupils: 1, found: 0, missing: 1, away: 0, absentBefore: 0, unreported: 0 });
    expect(countPupils(['ABSENT_BEFORE'])).toEqual({ pupils: 1, found: 0, missing: 0, away: 0, absentBefore: 1, unreported: 0 });
  });

  it('is all zeros for nobody', () => {
    expect(countPupils([])).toEqual({ pupils: 0, found: 0, missing: 0, away: 0, absentBefore: 0, unreported: 0 });
  });
});

describe('sumCounts: the whole alarm from its groups', () => {
  const counts = (over: Partial<PupilCounts>): PupilCounts => ({ pupils: 0, found: 0, missing: 0, away: 0, absentBefore: 0, unreported: 0, ...over });

  it('adds each count of every group, and does not subtract any', () => {
    const total = sumCounts([
      counts({ pupils: 10, found: 4, missing: 1, away: 2, absentBefore: 1, unreported: 2 }),
      counts({ pupils: 7, found: 3, missing: 2, away: 1, absentBefore: 0, unreported: 1 }),
      counts({ pupils: 5, found: 1, missing: 1, away: 1, absentBefore: 2, unreported: 0 }),
    ]);

    expect(total).toEqual({ pupils: 22, found: 8, missing: 4, away: 4, absentBefore: 3, unreported: 3 });
  });

  it('is zero for no group, and the group itself for one', () => {
    expect(sumCounts([])).toEqual(counts({}));
    const one = counts({ pupils: 3, found: 1, missing: 1, away: 1 });
    expect(sumCounts([one])).toEqual(one);
  });
});

describe('byName: surname, then first name, in Swedish order', () => {
  const people = (names: Array<[string, string]>) => names.map(([lastName, firstName]) => ({ lastName, firstName }));

  it('sorts by surname first and by first name among equal surnames', () => {
    const sorted = people([['Berg', 'Sven'], ['Ek', 'Anna'], ['Berg', 'Anna']]).sort(byName);

    expect(sorted.map((p) => `${p.lastName} ${p.firstName}`)).toEqual(['Berg Anna', 'Berg Sven', 'Ek Anna']);
  });

  it('puts å, ä and ö after z, as a Swedish list does, and not among the a and o', () => {
    const sorted = people([['Östberg', 'A'], ['Zetterberg', 'A'], ['Åkesson', 'A'], ['Ahlberg', 'A'], ['Ärlig', 'A'], ['Olsson', 'A']]).sort(byName);

    expect(sorted.map((p) => p.lastName)).toEqual(['Ahlberg', 'Olsson', 'Zetterberg', 'Åkesson', 'Ärlig', 'Östberg']);
  });

  it('is zero for the same name, and a name earlier is negative', () => {
    expect(byName({ lastName: 'Ek', firstName: 'Anna' }, { lastName: 'Ek', firstName: 'Anna' })).toBe(0);
    expect(byName({ lastName: 'Ek', firstName: 'Anna' }, { lastName: 'Ek', firstName: 'Bo' })).toBeLessThan(0);
    expect(byName({ lastName: 'Ek', firstName: 'Bo' }, { lastName: 'Ek', firstName: 'Anna' })).toBeGreaterThan(0);
  });
});
