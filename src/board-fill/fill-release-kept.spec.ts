import { releaseKeptReason, type ReleaseKeptRow } from './fill-release-kept';

const row = (over: Partial<ReleaseKeptRow> = {}): ReleaseKeptRow => ({ isParked: false, fromPlacement: false, exemptFrom: [], extraGroups: [], participants: [], partOfCut: false, ...over });

describe('what Lås upp leaves with the school (E13 a), as the list that offers it reads it (E20)', () => {
  it('hands over a lesson that has none of the five', () => {
    expect(releaseKeptReason(row())).toBeNull();
  });

  it.each([
    ['PARKED', { isParked: true }],
    ['FROM_PLACEMENT', { fromPlacement: true }],
    ['EXEMPT', { exemptFrom: ['LUNCH'] }],
    ['OTHERS', { extraGroups: [{}] }],
    ['OTHERS', { participants: [{}] }],
    ['CUT', { partOfCut: true }],
  ] as const)('leaves %s with the school', (reason, over) => {
    expect(releaseKeptReason(row(over))).toBe(reason);
  });

  it('names the first that holds, in the order the write has always named them', () => {
    expect(releaseKeptReason(row({ isParked: true, fromPlacement: true, exemptFrom: ['x'], extraGroups: [{}] }))).toBe('PARKED');
    expect(releaseKeptReason(row({ fromPlacement: true, exemptFrom: ['x'], extraGroups: [{}] }))).toBe('FROM_PLACEMENT');
    expect(releaseKeptReason(row({ exemptFrom: ['x'], extraGroups: [{}] }))).toBe('EXEMPT');
    expect(releaseKeptReason(row({ participants: [{}], partOfCut: true }))).toBe('OTHERS');
  });
});
