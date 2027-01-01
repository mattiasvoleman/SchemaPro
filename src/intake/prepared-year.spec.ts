import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import * as rosters from '../year-rollover/projected-rosters';
import { readPreparedYear } from './prepared-year';

const YEAR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const viewer = { role: 'SCHOOL_ADMIN' };

/** Next year: 7A (new, for the intake), 8A (7A of this year) with a half, and 9A that nobody moves into. */
const GROUPS = [
  { id: 'g7a', name: '7A', kind: 'CLASS', gradeLevel: 7, halfOfId: null, predecessorId: null },
  { id: 'g8a', name: '8A', kind: 'CLASS', gradeLevel: 8, halfOfId: null, predecessorId: 'old-7a' },
  { id: 'g9a', name: '9A', kind: 'CLASS', gradeLevel: 9, halfOfId: null, predecessorId: 'old-8a' },
  { id: 'h8a', name: '8A-1', kind: 'TEACHING_GROUP', gradeLevel: 8, halfOfId: 'g8a', predecessorId: null },
  { id: 'ma', name: 'Ma7', kind: 'TEACHING_GROUP', gradeLevel: 7, halfOfId: null, predecessorId: null },
];

function setup(posts: string[]) {
  const tx: TxMock = createTxMock();
  tx['studentGroup']!['findMany']!.mockResolvedValue(GROUPS);
  // Placed in next year already (the intake), and the rows of the pupils who move up at the activation.
  tx['user']!['findMany']!.mockResolvedValue([{ id: 'new-1', studentGroupId: 'g7a' }, { id: 'new-2', studentGroupId: 'g7a' }]);
  tx['teachingRequirement']!['findMany']!.mockResolvedValue(posts.map((studentGroupId) => ({ studentGroupId })));
  tx['studentGroupMember']!['findMany']!.mockResolvedValue([{ studentId: 'new-1' }]);
  jest.spyOn(rosters, 'rostersOfYear').mockResolvedValue({
    kind: 'PROJECTED',
    homeOf: new Map([['up-1', 'g8a'], ['up-2', 'g8a'], ['left', null]]),
    counts: { moved: 2, graduates: 3, unplaced: 1 },
    membershipsOutOfDate: { missing: 0, stale: 0 },
  });
  return tx;
}

describe('readPreparedYear', () => {
  afterEach(() => jest.restoreAllMocks());

  it('counts each class as the activation would leave it: those placed already and those who move up', async () => {
    const tx = setup(['g7a', 'g8a']);
    const prepared = await readPreparedYear(tx as never, viewer, YEAR);
    expect(prepared.classSizes).toEqual([
      { name: '7A', gradeLevel: 7, pupils: 2, isNew: true },
      { name: '8A', gradeLevel: 8, pupils: 2, isNew: false },
      { name: '9A', gradeLevel: 9, pupils: 0, isNew: false },
    ]);
    expect(prepared.pupils).toBe(4);
    expect(prepared.withoutPlace).toBe(1);
    expect(prepared.classesWithoutPost).toEqual({ count: 1, names: ['9A'] });
  });

  it('reaches a class through a post of its half or of a teaching group one of its pupils sits in', async () => {
    const tx = setup(['h8a', 'ma']);
    const prepared = await readPreparedYear(tx as never, viewer, YEAR);
    // 8A through its half, 7A through new-1 in Ma7; 9A through nothing.
    expect(prepared.classesWithoutPost.names).toEqual(['9A']);
  });
});
