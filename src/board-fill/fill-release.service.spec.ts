import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { testUser } from '../../test/utils/prisma-mock';
import { Role } from '../auth/enums/role.enum';
import { WRITE_CONFLICT } from '../common/utils/prisma-errors';
import { BOARD_FILL_STALE } from './board-fill.service';
import { BOARD_RELEASE_GENERATE_RUNNING, FillReleaseService } from './fill-release.service';
import { lockYearForRegeneration } from '../optimization/regeneration-lock';
import { enterGrundschemaWrite } from '../publication/publish-mode';

jest.mock('../publication/publish-mode', () => ({ ...jest.requireActual('../publication/publish-mode'), enterGrundschemaWrite: jest.fn(async () => 'DIRECT') }));
jest.mock('../optimization/regeneration-lock', () => ({ ...jest.requireActual('../optimization/regeneration-lock'), lockYearForRegeneration: jest.fn(async () => undefined) }));
jest.mock('../calendar/grundschema-state', () => ({ grundschemaState: jest.fn(async () => '0123456789abcdef0123456789abcdef') }));

/*
 * LÅS UPP OMGÅNGEN (E13, a): the lessons of a Ta in handed to the engine, unlocked and the machine's. What is held here is what the service decides: which lessons it hands over,
 * which it leaves and why, that nothing is written (and no version made) when there is nothing to hand over, and the refusals. The write itself against Postgres is
 * scripts/test/probe-lagg-det-som-gar.ts, (fp-ac) and (fp-ad) (the same flags, the change log, the version, the year's lock, and that Generera then starts from them).
 */

const YEAR = '44444444-4444-4444-8444-444444444444';
const SCHOOL = '33333333-3333-4333-8333-333333333333';
const user = testUser({ schoolId: SCHOOL, role: Role.SCHOOL_ADMIN });
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  isLocked: true,
  isGenerated: false,
  isParked: false,
  fromPlacement: false,
  exemptFrom: [] as string[],
  extraGroups: [] as unknown[],
  participants: [] as unknown[],
  studentGroupId: 'g',
  subjectId: 's',
  ...over,
});

function service(rows: ReturnType<typeof row>[], opts: { year?: boolean; runs?: unknown[]; board?: unknown[]; posts?: unknown[] } = {}) {
  const tx = {
    academicYear: { findUnique: jest.fn(async () => (opts.year === false ? null : { id: YEAR })) },
    optimizationJob: { findMany: jest.fn(async () => opts.runs ?? []) },
    // The named lessons are read by id; every lesson of their posts on the board by class and subject.
    masterLesson: { findMany: jest.fn(async (args: { where: { id?: unknown } }) => (args.where.id ? rows : (opts.board ?? []))), updateMany: jest.fn(async () => ({ count: 0 })) },
    teachingRequirement: { findMany: jest.fn(async () => opts.posts ?? []) },
  };
  const prisma = { withRls: (_user: unknown, run: (tx: unknown) => unknown) => run(tx) };
  const masters = { handedOverIn: jest.fn(async () => undefined) };
  const versions = { snapshotInTransaction: jest.fn(async () => ({ id: 'v-1' })) };
  return { release: new FillReleaseService(prisma as never, masters as never, versions as never), tx, masters, versions };
}
const ask = (ids: number[], over: Record<string, unknown> = {}) => ({ academicYearId: YEAR, lessonIds: ids.map(id), ...over });

describe('FillReleaseService: what it hands over', () => {
  it('unlocks and hands the machine the lessons the school laid, after a version, and logs and tells the staff room once', async () => {
    const { release, tx, masters, versions } = service([row(1), row(2), row(3, { isLocked: false, isGenerated: false })]);
    const answer = await release.release(ask([1, 2, 3]), user);

    expect(answer).toMatchObject({ academicYearId: YEAR, versionId: 'v-1', released: 3, already: 0, kept: [], after: '0123456789abcdef0123456789abcdef' });
    expect(versions.snapshotInTransaction).toHaveBeenCalledWith(tx, YEAR, 'Före överlämning till motorn', user);
    // Set-based, and only the two flags: nothing moves.
    expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({ where: { id: { in: [id(1), id(2), id(3)] }, academicYearId: YEAR }, data: { isLocked: false, isGenerated: true } });
    // The lessons are read in the year named and in no other: a lesson of another year is not the omgång, and is 409 BOARD_FILL_STALE (the database answers with the rows of this year only).
    expect(tx.masterLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [id(1), id(2), id(3)] }, academicYearId: YEAR } }));
    expect(masters.handedOverIn).toHaveBeenCalledTimes(1);
    expect((masters.handedOverIn.mock.calls[0] as unknown[])[3]).toEqual([expect.objectContaining({ id: id(1) }), expect.objectContaining({ id: id(2) }), expect.objectContaining({ id: id(3) })]);
  });

  it('names a version as the caller asks', async () => {
    const { release, versions } = service([row(1)]);
    await release.release(ask([1], { versionName: '  Före årskurs 7  ' }), user);
    expect((versions.snapshotInTransaction.mock.calls[0] as unknown[])[2]).toBe('Före årskurs 7');
  });

  it('leaves what is no business of the engine, and says why: the tray, a förläggning, an exemption, other classes and named pupils', async () => {
    const { release, tx } = service([
      row(1),
      row(2, { isParked: true }),
      row(3, { fromPlacement: true }),
      row(4, { exemptFrom: ['FRAME'] }),
      row(5, { extraGroups: [{ studentGroupId: 'g' }] }),
      row(6, { participants: [{ studentId: 's' }] }),
    ]);
    const answer = await release.release(ask([1, 2, 3, 4, 5, 6]), user);
    expect(answer.released).toBe(1);
    expect(answer.kept).toEqual([
      { lessonId: id(2), reason: 'PARKED' },
      { lessonId: id(3), reason: 'FROM_PLACEMENT' },
      { lessonId: id(4), reason: 'EXEMPT' },
      { lessonId: id(5), reason: 'OTHERS' },
      { lessonId: id(6), reason: 'OTHERS' },
    ]);
    expect(tx.masterLesson.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [id(1)] }, academicYearId: YEAR } }));
  });

  it('leaves every lesson that answers its post only together with another, asked of all the lessons of the named posts on the board', async () => {
    const clock = (hour: number) => new Date(Date.UTC(1970, 0, 1, hour));
    const stands = (n: number, startDate: Date | null, endDate: Date | null) => ({ ...row(n), teacherId: 't', startTime: clock(8), endTime: clock(9), recurrence: 'ALL_WEEKS', startDate, endDate });
    const autumn = stands(2, null, new Date('2026-12-20T00:00:00.000Z'));
    const spring = stands(3, new Date('2026-12-21T00:00:00.000Z'), null);
    const { release, tx } = service([row(1), row(2)], {
      board: [stands(1, null, null), autumn, spring],
      posts: [{ studentGroupId: 'g', subjectId: 's', recurrence: 'ALL_WEEKS', startDate: null, endDate: null }],
    });
    // The spring's lesson is not named, and it is what makes the autumn's a part.
    const answer = await release.release(ask([1, 2]), user);
    expect(answer).toMatchObject({ released: 1, kept: [{ lessonId: id(2), reason: 'CUT' }] });
    expect(tx.masterLesson.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [id(1)] }, academicYearId: YEAR } }));
    const where = { academicYearId: YEAR, studentGroupId: { in: ['g'] }, subjectId: { in: ['s'] } };
    // The lessons of the named posts' classes, their own and those they are samläst in; the posts themselves by class and subject.
    const lessons = { academicYearId: YEAR, subjectId: { in: ['s'] }, isParked: false, OR: [{ studentGroupId: { in: ['g'] } }, { extraGroups: { some: { studentGroupId: { in: ['g'] } } } }] };
    expect(tx.masterLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: lessons }));
    expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith({ where, select: { studentGroupId: true, subjectId: true, recurrence: true, startDate: true, endDate: true } });
  });

  it('counts a lesson that is the machine’s and unlocked already, and writes nothing and makes no version when that is all there is', async () => {
    const { release, tx, masters, versions } = service([row(1, { isLocked: false, isGenerated: true }), row(2, { isLocked: false, isGenerated: true })]);
    const answer = await release.release(ask([1, 2]), user);
    expect(answer).toMatchObject({ versionId: null, released: 0, already: 2, kept: [] });
    expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
    expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    expect(masters.handedOverIn).not.toHaveBeenCalled();
  });
});

describe('FillReleaseService.handOverIn: the hand-over inside a write of a run (F1)', () => {
  it('unlocks and hands over in the caller’s transaction by the same rule, with no version, no year lock and no question of Generera', async () => {
    (lockYearForRegeneration as jest.Mock).mockClear();
    const { release, tx, masters, versions } = service([row(1), row(2, { isLocked: false, isGenerated: true }), row(3, { participants: [{ studentId: 's' }] })]);
    const handed = await release.handOverIn(tx as never, YEAR, [id(1), id(2), id(3)], user);
    expect(handed).toEqual({ released: 1, already: 1, kept: [{ lessonId: id(3), reason: 'OTHERS' }] });
    expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    expect(lockYearForRegeneration).not.toHaveBeenCalled();
    expect(tx.optimizationJob.findMany).not.toHaveBeenCalled();
    expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({ where: { id: { in: [id(1)] }, academicYearId: YEAR }, data: { isLocked: false, isGenerated: true } });
    expect(masters.handedOverIn).toHaveBeenCalledWith(tx, SCHOOL, YEAR, [expect.objectContaining({ id: id(1) })], user, 'DIRECT');
  });

  it('announces the hand-over as the school publishes: a draft school’s as a draft', async () => {
    (enterGrundschemaWrite as jest.Mock).mockResolvedValueOnce('DRAFT');
    const { release, tx, masters } = service([row(1)]);
    await release.handOverIn(tx as never, YEAR, [id(1)], user);
    expect(masters.handedOverIn).toHaveBeenCalledWith(tx, SCHOOL, YEAR, [expect.objectContaining({ id: id(1) })], user, 'DRAFT');
  });

  it('is BOARD_FILL_STALE, with nothing written, when an id is no lesson of the year: the write it belongs to goes with it', async () => {
    const { release, tx } = service([row(1)]);
    const error = await release.handOverIn(tx as never, YEAR, [id(1), id(2)], user).catch((caught: unknown) => caught);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: BOARD_FILL_STALE });
    expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
  });
});

describe('FillReleaseService: what it refuses', () => {
  it('is 409 BOARD_FILL_STALE, with nothing written, when a lesson of the omgång is gone', async () => {
    const { release, tx, versions } = service([row(1)]);
    const error = await release.release(ask([1, 2]), user).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: BOARD_FILL_STALE });
    expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
    expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
  });

  it('is 409 BOARD_RELEASE_GENERATE_RUNNING while a Generera of the year goes, and not for a run whose instance has died', async () => {
    const now = new Date();
    const running = { status: 'RUNNING', leaseUntil: new Date(now.getTime() + 60_000), createdAt: now };
    const { release } = service([row(1)], { runs: [running] });
    const error = await release.release(ask([1]), user).catch((caught: unknown) => caught);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: BOARD_RELEASE_GENERATE_RUNNING });

    const abandoned = { status: 'RUNNING', leaseUntil: new Date(now.getTime() - 3_600_000), createdAt: new Date(now.getTime() - 7_200_000) };
    const free = service([row(1)], { runs: [abandoned] });
    await expect(free.release.release(ask([1]), user)).resolves.toMatchObject({ released: 1 });
  });

  it('is 404 for a year that is not the school’s and 400 for a lesson named twice', async () => {
    await expect(service([row(1)], { year: false }).release.release(ask([1]), user)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service([row(1)]).release.release(ask([1, 1]), user)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is 409 WRITE_CONFLICT, and not a 500, when the database cancels the write for a deadlock or a conflict with another (g715 M25)', async () => {
    const prisma = {
      withRls: async () => {
        throw new Prisma.PrismaClientKnownRequestError('Transaction failed due to a write conflict or a deadlock.', { code: 'P2034', clientVersion: 'test' });
      },
    };
    const release = new FillReleaseService(prisma as never, { handedOverIn: jest.fn() } as never, { snapshotInTransaction: jest.fn() } as never);
    const error = await release.release(ask([1]), user).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: WRITE_CONFLICT });
    // Another failure is not told as a conflict: it goes on as it is.
    const broken = new FillReleaseService({ withRls: async () => Promise.reject(new Error('boom')) } as never, {} as never, {} as never);
    await expect(broken.release(ask([1]), user)).rejects.toThrow('boom');
  });
});

// The 5 s lock_timeout of the year's lock holds to the COMMIT, where the rule against a double booking takes the year's lesson lock (ML409): the error is the transaction's, thrown by withRls after the body
// has returned, and no catch inside the body sees it (g675 I-3, U18). Held against the database by the probe of this service.
describe('FillReleaseService.release (Lås upp), a lock that is not given before the COMMIT', () => {
  const lockTimeout = () =>
    new Prisma.PrismaClientKnownRequestError('canceling statement due to lock timeout', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: '55P03' } } } });
  const failing = (error: unknown) => ({ withRls: jest.fn(async () => { throw error; }) }) as never;

  it('is 409 SCHEDULE_BUSY, not a 500, and another failure goes on as it is', async () => {
    const busy = new FillReleaseService(failing(lockTimeout()), {} as never, {} as never);
    await expect(busy.release({ academicYearId: 'y', lessonIds: ['l'] } as never, user)).rejects.toMatchObject({ status: 409, response: { code: 'SCHEDULE_BUSY', params: { by: 'OTHER' } } });
    const broken = new Error('connection terminated');
    const other = new FillReleaseService(failing(broken), {} as never, {} as never);
    await expect(other.release({ academicYearId: 'y', lessonIds: ['l'] } as never, user)).rejects.toBe(broken);
  });
});
