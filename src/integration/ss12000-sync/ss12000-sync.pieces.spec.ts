/**
 * A run's changes are written in pieces (common/insert-pieces.ts, docs/DEPLOYMENT.md §5.5). The provider, the school's rows and the comparison are stood in for: what is under test is how many
 * changes each INSERT is given.
 */
import { createPrismaMock, createTxMock } from '../../../test/utils/prisma-mock';
import type { PrismaService } from '../../database/prisma.service';
import { computeDiff } from './diff';
import { Ss12000Outbound, Ss12000Secrets } from './ss12000-sync.providers';
import { Ss12000SyncService } from './ss12000-sync.service';

jest.mock('./connection', () => ({ connectionOf: jest.fn(), localDate: () => '2026-10-01', openSecrets: jest.fn(), readSealed: jest.fn(async () => []) }));
jest.mock('./client', () => ({ Ss12000Client: jest.fn(() => ({ stats: { requests: 1, retries: 0, pages: 1 }, providerClock: null })) }));
jest.mock('./fetch-plan', () => ({ fetchRoster: jest.fn(async () => ({ mode: 'FULL', invalid: [], lookup: { refused: false, unresolved: 0 }, organisations: [], incrementalUnsupported: false })) }));
jest.mock('./local-slice', () => ({ readLocalSlice: jest.fn(async () => ({})), basisHash: () => 'basis' }));
jest.mock('./diff', () => ({ computeDiff: jest.fn(), brakeTripped: jest.fn(() => false) }));

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const RUN = '44444444-4444-4444-8444-444444444444';

describe('a run of a whole school', () => {
  it('writes its changes in pieces of 250, every one once and in the order of the comparison', async () => {
    const tx = createTxMock();
    const prisma = createPrismaMock(tx);
    tx.ss12000SyncRun.findFirst.mockResolvedValue({ id: RUN, status: 'RUNNING', sourceId: 'source', mode: 'FULL', startedAt: new Date() });
    tx.ss12000Source.findFirst.mockResolvedValue({ id: 'source', enabled: true, organisationIds: ['o'], schoolUnitCodes: [], pageSize: 100, modifiedCursor: null, deletedCursor: null, lastAppliedAt: null });
    tx.user.findMany.mockResolvedValue([]);
    tx.school.findFirst.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    const change = (n: number) => ({ entity: 'PERSON', op: 'CREATE', externalId: `p${n}`, localId: null, before: null, after: { n }, conflictCode: null, selected: true, autoApplicable: false, protectedIdentity: false });
    (computeDiff as jest.Mock).mockReturnValue({ sourceEmpty: false, counts: {}, changes: Array.from({ length: 601 }, (_, n) => change(n)) });
    const sync = new Ss12000SyncService(prisma as unknown as PrismaService, new Ss12000Secrets(undefined), new Ss12000Outbound(undefined));

    await sync.execute(RUN, SCHOOL, { autoApply: false });

    const pieces = tx.ss12000SyncChange.createMany.mock.calls.map((call) => (call[0] as { data: Array<{ seq: number }> }).data);
    expect(pieces.map((piece) => piece.length)).toEqual([250, 250, 101]);
    expect(pieces.flat().map((row) => row.seq)).toEqual(Array.from({ length: 601 }, (_, n) => n));
  });
});
