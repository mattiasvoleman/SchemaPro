import { createPrismaMock, createTxMock, testUser } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { PlanPupilChangeDto } from './dto/pupil-change.dto';
import { PupilChangesService } from './pupil-changes.service';

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const PUPIL = '44444444-4444-4444-8444-444444444444';
const CHANGE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FROM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TO = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const YEAR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const admin = testUser({ channel: 'WEB' });
const move = (date: string, studentGroupId = TO): PlanPupilChangeDto => ({ kind: 'MOVE', date, studentGroupId });
const end = (date: string): PlanPupilChangeDto => ({ kind: 'END', date });

interface World {
  pupil?: { role: string; isActive: boolean; studentGroupId: string | null } | null;
  year?: boolean;
  /** The class named, by id. */
  groups?: Record<string, { kind: string; academicYearId: string } | null>;
  /** The waiting change "Gör nu" and remove find. */
  change?: { kind: string; studentGroupId: string | null } | null;
  /** A waiting change of the other sort that the new one would cross. */
  other?: boolean;
  notifications?: boolean;
}

function world(options: World = {}) {
  const tx = createTxMock();
  const events: string[] = [];
  tx.$executeRaw = jest.fn(async (statement: unknown) => {
    const text = (statement as { strings: string[] }).strings.join('?');
    if (text.includes('pg_advisory_xact_lock_shared')) events.push('school lock');
    else if (text.includes('"StudentGroups"')) events.push('class lock');
    return 0;
  });
  tx.$queryRaw = jest.fn(async (statement: unknown) => {
    const text = Array.isArray(statement) ? statement.join('?') : (statement as { strings: string[] }).strings.join('?');
    if (text.includes('FROM "Users"')) {
      events.push('pupil');
      const pupil = options.pupil === undefined ? { role: 'STUDENT', isActive: true, studentGroupId: FROM } : options.pupil;
      return pupil ? [pupil] : [];
    }
    return [];
  });
  const groups = options.groups ?? {
    [FROM]: { kind: 'CLASS', academicYearId: YEAR },
    [TO]: { kind: 'CLASS', academicYearId: YEAR },
  };
  tx.studentGroup!.findFirst!.mockImplementation(async ({ where }: { where: { id: string } }) => groups[where.id] ?? null);
  tx.studentGroup!.findUnique!.mockImplementation(async ({ where }: { where: { id: string } }) => groups[where.id] ?? null);
  tx.academicYear!.findFirst!.mockResolvedValue(options.year === false ? null : { id: YEAR, endDate: day('2027-06-11') });
  tx.academicYear!.findMany!.mockResolvedValue([{ id: YEAR, startDate: day('2026-08-17'), isActive: true, predecessorId: null }]);
  tx.school!.findUnique!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
  tx.user!.findFirst!.mockResolvedValue({ id: PUPIL });
  tx.user!.update!.mockResolvedValue({});
  const change = options.change === undefined ? { kind: 'MOVE', studentGroupId: TO } : options.change;
  tx.pupilChange!.findFirst!.mockImplementation(async ({ where }: { where: { id?: string } }) =>
    where.id ? change : options.other ? { id: 'other' } : null,
  );
  tx.pupilChange!.deleteMany!.mockResolvedValue({ count: change ? 1 : 0 });
  tx.pupilChange!.create!.mockResolvedValue({});
  tx.pupilChange!.update!.mockResolvedValue({});
  tx.pupilChange!.findMany!.mockResolvedValue([
    { id: CHANGE, kind: 'MOVE', date: day('2027-02-01'), refusedCode: null, studentGroup: { id: TO, name: '7B' } },
  ]);
  const prisma = createPrismaMock(tx);
  const deliver = jest.fn();
  const service = new PupilChangesService(
    prisma as unknown as PrismaService,
    options.notifications === false ? undefined : ({ deliver } as unknown as NotificationsService),
  );
  return { tx, service, events, deliver };
}

const view = [{ id: CHANGE, kind: 'MOVE', date: '2027-02-01', refusedCode: null, studentGroup: { id: TO, name: '7B' } }];

describe('PupilChangesService', () => {
  beforeEach(() => {
    // The 12th in Stockholm. The Prisma stand-in runs its after-commit hooks on setImmediate.
    jest.useFakeTimers({ now: new Date('2027-01-12T11:00:00Z'), doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  });
  afterEach(() => jest.useRealTimers());

  it('counts the pupils waiting to start in each class, with no pupil in the answer', async () => {
    const { tx, service } = world();
    tx.pupilChange!.findMany!.mockResolvedValue([{ studentGroupId: TO }, { studentGroupId: TO }, { studentGroupId: FROM }]);
    await expect(service.arrivals(admin)).resolves.toEqual({ byClass: { [TO]: 2, [FROM]: 1 } });
    expect(tx.pupilChange!.findMany).toHaveBeenCalledWith({
      where: { schoolId: SCHOOL, doneAt: null, studentGroupId: { not: null } },
      select: { studentGroupId: true },
    });
  });

  it("lists a pupil's waiting changes with calendar dates, and records the read", async () => {
    const { tx, service } = world();
    await expect(service.list(PUPIL, admin)).resolves.toEqual(view);
    expect(recordedReads(tx)).toEqual([{ kind: 'PEOPLE', channel: 'WEB', ids: [PUPIL] }]);
  });

  it('lists nothing for a person who is not of the school, and records no read', async () => {
    const { tx, service } = world();
    tx.user!.findFirst!.mockResolvedValue(null);
    await expect(service.list(PUPIL, admin)).rejects.toMatchObject({ status: 404 });
    expect(recordedReads(tx)).toEqual([]);
  });

  it('plans a class change in place of a waiting one, the class held before the pupil', async () => {
    const { tx, service, events } = world();
    await expect(service.plan(PUPIL, move('2027-01-13'), admin)).resolves.toEqual(view);
    expect(events).toEqual(['school lock', 'class lock', 'pupil']);
    expect(tx.pupilChange!.deleteMany).toHaveBeenCalledWith({
      where: { schoolId: SCHOOL, studentId: PUPIL, doneAt: null, kind: { in: ['START', 'MOVE'] } },
    });
    expect(tx.pupilChange!.create).toHaveBeenCalledWith({
      data: { schoolId: SCHOOL, studentId: PUPIL, kind: 'MOVE', date: day('2027-01-13'), studentGroupId: TO, createdById: admin.userId },
    });
    expect(recordedReads(tx)).toEqual([{ kind: 'PEOPLE', channel: 'WEB', ids: [PUPIL] }]);
  });

  it('plans a last day, today at the soonest, holding no class and leaving a waiting class change of an earlier day', async () => {
    const { tx, service, events } = world();
    await service.plan(PUPIL, end('2027-01-12'), admin);
    expect(events).toEqual(['school lock', 'pupil']);
    expect(tx.pupilChange!.deleteMany).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, studentId: PUPIL, doneAt: null, kind: 'END' } });
    expect(tx.pupilChange!.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: 'END', date: day('2027-01-12'), studentGroupId: null }),
    });
  });

  it.each([
    ['a move today', move('2027-01-12')],
    ['a move after the läsår', move('2027-06-12')],
    ['a last day that has passed', end('2027-01-11')],
    ['a last day after the läsår', end('2027-06-12')],
  ])('refuses %s', async (_, dto) => {
    const { tx, service } = world();
    await expect(service.plan(PUPIL, dto, admin)).rejects.toMatchObject({
      status: 400,
      response: { code: 'PUPIL_CHANGE_DATE_OUTSIDE' },
    });
    expect(tx.pupilChange!.create).not.toHaveBeenCalled();
  });

  it.each([
    ['a person who is no pupil', { role: 'TEACHER', isActive: true, studentGroupId: null }],
    ['a pupil who has left', { role: 'STUDENT', isActive: false, studentGroupId: null }],
  ])('plans nothing for %s', async (_, pupil) => {
    const { service } = world({ pupil });
    await expect(service.plan(PUPIL, end('2027-02-01'), admin)).rejects.toMatchObject({
      status: 409,
      response: { code: 'PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL' },
    });
  });

  it('answers a pupil of another school as not there', async () => {
    const { service } = world({ pupil: null });
    await expect(service.plan(PUPIL, end('2027-02-01'), admin)).rejects.toMatchObject({ status: 404 });
  });

  it('plans nothing in a school with no active läsår', async () => {
    const { service } = world({ year: false });
    await expect(service.plan(PUPIL, end('2027-02-01'), admin)).rejects.toMatchObject({
      status: 409,
      response: { code: 'PUPIL_CHANGE_NO_ACTIVE_YEAR' },
    });
  });

  it('answers a class the school does not have as not there', async () => {
    const { service } = world({ groups: { [FROM]: { kind: 'CLASS', academicYearId: YEAR } } });
    await expect(service.plan(PUPIL, move('2027-02-01'), admin)).rejects.toMatchObject({ status: 404 });
  });

  it.each([
    ['a teaching group', { kind: 'TEACHING_GROUP', academicYearId: YEAR }],
    ["next year's class", { kind: 'CLASS', academicYearId: 'next' }],
  ])('refuses a move to %s', async (_, target) => {
    const { service } = world({ groups: { [FROM]: { kind: 'CLASS', academicYearId: YEAR }, [TO]: target } });
    await expect(service.plan(PUPIL, move('2027-02-01'), admin)).rejects.toMatchObject({
      status: 400,
      response: { code: 'PUPIL_CHANGE_CLASS_NOT_THIS_YEAR' },
    });
  });

  it.each([
    ['no class', null],
    ['a class of another läsår', 'old'],
  ])('refuses to move a pupil who is in %s', async (_, home) => {
    const { service } = world({
      pupil: { role: 'STUDENT', isActive: true, studentGroupId: home },
      groups: { [TO]: { kind: 'CLASS', academicYearId: YEAR }, old: { kind: 'CLASS', academicYearId: 'last' } },
    });
    await expect(service.plan(PUPIL, move('2027-02-01'), admin)).rejects.toMatchObject({
      status: 409,
      response: { code: 'PUPIL_CHANGE_NEEDS_A_CLASS_NOW' },
    });
  });

  it('refuses a move to the class the pupil is in', async () => {
    const { service } = world();
    await expect(service.plan(PUPIL, move('2027-02-01', FROM), admin)).rejects.toMatchObject({
      status: 409,
      response: { code: 'PUPIL_CHANGE_ALREADY_IN_CLASS' },
    });
  });

  it.each([
    ['a last day before a waiting class change', end('2027-01-20'), { kind: { in: ['START', 'MOVE'] }, date: { gt: day('2027-01-20') } }],
    ['a class change after a waiting last day', move('2027-03-01'), { kind: 'END', date: { lt: day('2027-03-01') } }],
  ])('refuses %s', async (_, dto, crossing) => {
    const { tx, service } = world({ other: true });
    await expect(service.plan(PUPIL, dto, admin)).rejects.toMatchObject({
      status: 409,
      response: { code: 'PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS' },
    });
    expect(tx.pupilChange!.findFirst).toHaveBeenCalledWith({
      where: { schoolId: SCHOOL, studentId: PUPIL, doneAt: null, ...crossing },
      select: { id: true },
    });
    expect(tx.pupilChange!.deleteMany).not.toHaveBeenCalled();
  });

  it('removes a waiting change of that pupil, and says when there is none', async () => {
    const found = world();
    await found.service.remove(PUPIL, CHANGE, admin);
    expect(found.tx.pupilChange!.deleteMany).toHaveBeenCalledWith({
      where: { id: CHANGE, studentId: PUPIL, schoolId: SCHOOL, doneAt: null },
    });
    await expect(world({ change: null }).service.remove(PUPIL, CHANGE, admin)).rejects.toMatchObject({
      status: 404,
      response: { code: 'PUPIL_CHANGE_NOT_FOUND' },
    });
  });

  it('makes a class change now with today as its day, the class held before the pupil', async () => {
    const { tx, service, events } = world();
    await expect(service.applyNow(PUPIL, CHANGE, admin)).resolves.toEqual(view);
    expect(events).toEqual(['school lock', 'class lock', 'pupil']);
    expect(tx.pupilChange!.update).toHaveBeenCalledWith({
      where: { id: CHANGE },
      data: { date: day('2027-01-12'), refusedAt: null, refusedCode: null },
    });
    expect(tx.user!.update).toHaveBeenCalledWith({ where: { id: PUPIL }, data: { studentGroupId: TO } });
    expect(tx.pupilChange!.deleteMany).not.toHaveBeenCalled();
    expect(recordedReads(tx)).toEqual([{ kind: 'PEOPLE', channel: 'WEB', ids: [PUPIL] }]);
  });

  it('ends a pupil now: yesterday was the last day, and a waiting class change goes with it', async () => {
    const { tx, service, events } = world({ change: { kind: 'END', studentGroupId: null } });
    await service.applyNow(PUPIL, CHANGE, admin);
    expect(events).toEqual(['school lock', 'pupil']);
    expect(tx.pupilChange!.deleteMany).toHaveBeenCalledWith({
      where: { schoolId: SCHOOL, studentId: PUPIL, doneAt: null, kind: { in: ['START', 'MOVE'] } },
    });
    expect(tx.pupilChange!.update).toHaveBeenCalledWith({
      where: { id: CHANGE },
      data: { date: day('2027-01-11'), refusedAt: null, refusedCode: null },
    });
    expect(tx.user!.update).toHaveBeenCalledWith({ where: { id: PUPIL }, data: { isActive: false } });
  });

  it("asks the database for the new mentors' notices in the same transaction, when notices are on", async () => {
    const on = world();
    await on.service.applyNow(PUPIL, CHANGE, admin);
    const asked = (tx: ReturnType<typeof world>['tx']) =>
      tx.$queryRaw.mock.calls.filter(([statement]) => String((statement as string[]).join?.('?') ?? '').includes('leave_requests_tell_new_mentors'));
    expect(asked(on.tx)).toHaveLength(1);
    const off = world({ notifications: false });
    await off.service.applyNow(PUPIL, CHANGE, admin);
    expect(asked(off.tx)).toHaveLength(0);
  });

  it('answers the rule that said no to "Gör nu", with its code', async () => {
    const { tx, service } = world({ change: { kind: 'MOVE', studentGroupId: null } });
    await expect(service.applyNow(PUPIL, CHANGE, admin)).rejects.toMatchObject({
      status: 409,
      response: { code: 'PUPIL_CHANGE_CLASS_GONE' },
    });
    expect(tx.user!.update).not.toHaveBeenCalled();
  });

  it('makes nothing of a change that is not waiting', async () => {
    const { tx, service } = world({ change: null });
    await expect(service.applyNow(PUPIL, CHANGE, admin)).rejects.toMatchObject({
      status: 404,
      response: { code: 'PUPIL_CHANGE_NOT_FOUND' },
    });
    expect(tx.pupilChange!.update).not.toHaveBeenCalled();
    expect(tx.user!.update).not.toHaveBeenCalled();
  });

  it('plans on the läsår’s last day, and not on the day after it', async () => {
    const { service } = world();
    const move = (date: string) => service.plan(PUPIL, { kind: 'MOVE', date, studentGroupId: TO }, admin);
    await expect(move('2027-06-11')).resolves.toEqual(view);
    await expect(move('2027-06-12')).rejects.toMatchObject({ status: 400, response: { code: 'PUPIL_CHANGE_DATE_OUTSIDE' } });
  });

  describe('a start', () => {
    const start = (date: string): PlanPupilChangeDto => ({ kind: 'START', date, studentGroupId: TO });
    const classless = { role: 'STUDENT', isActive: true, studentGroupId: null };

    it('is planned for a pupil in no class, from tomorrow, in place of a waiting class change', async () => {
      const { tx, service, events } = world({ pupil: classless });
      await service.plan(PUPIL, start('2027-01-13'), admin);
      expect(events).toEqual(['school lock', 'class lock', 'pupil']);
      expect(tx.pupilChange!.create).toHaveBeenCalledWith({
        data: { schoolId: SCHOOL, studentId: PUPIL, kind: 'START', date: day('2027-01-13'), studentGroupId: TO, createdById: admin.userId },
      });
    });

    it('is not planned for today, nor for a pupil who is in a class', async () => {
      await expect(world({ pupil: classless }).service.plan(PUPIL, start('2027-01-12'), admin)).rejects.toMatchObject({
        response: { code: 'PUPIL_CHANGE_START_DATE_OUTSIDE' },
      });
      const placed = world();
      await expect(placed.service.plan(PUPIL, start('2027-01-13'), admin)).rejects.toMatchObject({
        response: { code: 'PUPIL_CHANGE_START_HAS_A_CLASS' },
      });
      expect(placed.tx.pupilChange!.create).not.toHaveBeenCalled();
    });

    it.each([1, 2])('is not planned for a pupil who is in %s teaching groups of the läsår, and says how many', async (count) => {
      const { tx, service } = world({ pupil: classless });
      tx.studentGroupMember!.count!.mockResolvedValue(count);
      await expect(service.plan(PUPIL, start('2027-01-13'), admin)).rejects.toMatchObject({
        status: 409,
        response: { code: 'PUPIL_CHANGE_START_IN_TEACHING_GROUPS', params: { count } },
      });
      expect(tx.studentGroupMember!.count).toHaveBeenCalledWith({ where: { studentId: PUPIL, studentGroup: { academicYearId: YEAR } } });
      expect(tx.pupilChange!.create).not.toHaveBeenCalled();
    });
  });

  describe('massflytt from a day', () => {
    const OTHER = '55555555-5555-4555-8555-555555555555';
    const HERE = '66666666-6666-4666-8666-666666666666';
    const ids = [PUPIL, OTHER, HERE].sort();
    const run = (
      rows: unknown[],
      options: {
        dryRun?: boolean;
        ending?: string[];
        /** A waiting last day by pupil, where the day matters: `ending` is well before the move. */
        ends?: Record<string, string>;
        waiting?: string[];
        homes?: Array<{ id: string; academicYearId: string }>;
      } = {},
    ) => {
      const built = world();
      const { tx } = built;
      tx.$queryRaw = jest.fn(async () => rows);
      tx.studentGroup!.findMany!.mockResolvedValue(
        options.homes ?? [
          { id: FROM, academicYearId: YEAR },
          { id: TO, academicYearId: YEAR },
        ],
      );
      const ends = { ...Object.fromEntries((options.ending ?? []).map((studentId) => [studentId, '2027-01-29'])), ...options.ends };
      tx.pupilChange!.findMany!.mockImplementation(async ({ where }: { where: { kind: unknown; date?: { lt?: Date; lte?: Date } } }) => {
        if (where.kind !== 'END') return (options.waiting ?? []).map((studentId) => ({ studentId }));
        const { lt, lte } = where.date!;
        return Object.entries(ends)
          .filter(([, last]) => (lt ? day(last) < lt : day(last) <= lte!))
          .map(([studentId]) => ({ studentId }));
      });
      tx.pupilChange!.createMany!.mockResolvedValue({ count: 0 });
      return { ...built, answer: built.service.planMoves({ ids, studentGroupId: TO, date: '2027-02-01', dryRun: options.dryRun === true }, admin) };
    };
    const pupil = (id: string, over: Record<string, unknown> = {}) => ({ id, role: 'STUDENT', isActive: true, studentGroupId: FROM, ...over });

    it('plans a move for every pupil, and leaves the one who is in the class already', async () => {
      const { tx, answer } = run([pupil(PUPIL), pupil(OTHER), pupil(HERE, { studentGroupId: TO })]);
      await expect(answer).resolves.toMatchObject({ applied: true, done: ids, refused: [] });
      const moved = ids.filter((id) => id !== HERE);
      expect(tx.pupilChange!.deleteMany).toHaveBeenCalledWith({
        where: { schoolId: SCHOOL, studentId: { in: moved }, doneAt: null, kind: { in: ['START', 'MOVE'] } },
      });
      expect(tx.pupilChange!.createMany).toHaveBeenCalledWith({
        data: moved.map((studentId) => ({ schoolId: SCHOOL, studentId, kind: 'MOVE', date: day('2027-02-01'), studentGroupId: TO, createdById: admin.userId })),
      });
      expect(recordedReads(tx)).toEqual([{ kind: 'PEOPLE', channel: 'WEB', ids: moved }]);
    });

    it('counts those in the class already, and who of them keeps a waiting change', async () => {
      const { tx, answer } = run([pupil(PUPIL), pupil(OTHER, { studentGroupId: TO }), pupil(HERE, { studentGroupId: TO })], { waiting: [HERE] });
      await expect(answer).resolves.toMatchObject({ applied: true, consequences: { alreadyThere: 2, keptChanges: 1 } });
      expect(tx.pupilChange!.findMany).toHaveBeenLastCalledWith({
        where: { schoolId: SCHOOL, studentId: { in: [OTHER, HERE].sort() }, doneAt: null, kind: { in: ['START', 'MOVE'] } },
        select: { studentId: true },
      });
      expect(tx.pupilChange!.createMany!.mock.calls[0]![0].data).toEqual([expect.objectContaining({ studentId: PUPIL })]);
    });

    it('writes none when one is refused, and says why for each', async () => {
      const { tx, answer } = run([pupil(PUPIL, { studentGroupId: null }), pupil(OTHER)], { ending: [OTHER] });
      const result = await answer;
      expect(result.applied).toBe(false);
      expect(result.refused.map((refusal) => [refusal.id, refusal.code])).toEqual(
        ids.map((id) => [id, id === PUPIL ? 'PUPIL_CHANGE_NEEDS_A_CLASS_NOW' : id === OTHER ? 'PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS' : 'BULK_ROW_NOT_FOUND']),
      );
      expect(tx.pupilChange!.createMany).not.toHaveBeenCalled();
      expect(tx.pupilChange!.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses a pupil whose class is another läsår’s', async () => {
      const NEXT = '77777777-7777-4777-8777-777777777777';
      const { tx, answer } = run([pupil(PUPIL, { studentGroupId: NEXT }), pupil(OTHER), pupil(HERE)], {
        homes: [
          { id: FROM, academicYearId: YEAR },
          { id: TO, academicYearId: YEAR },
          { id: NEXT, academicYearId: 'next' },
        ],
      });
      const result = await answer;
      expect(result.refused.map((refusal) => [refusal.id, refusal.code])).toEqual([[PUPIL, 'PUPIL_CHANGE_NEEDS_A_CLASS_NOW']]);
      expect(tx.pupilChange!.createMany).not.toHaveBeenCalled();
    });

    it('refuses a pupil whose last day is before the move, not one whose last day is the day of it', async () => {
      const { answer } = run([pupil(PUPIL), pupil(OTHER), pupil(HERE)], { ends: { [PUPIL]: '2027-01-31', [OTHER]: '2027-02-01' } });
      const result = await answer;
      expect(result.refused.map((refusal) => [refusal.id, refusal.code])).toEqual([[PUPIL, 'PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS']]);
    });

    it('does not refuse one who is in the class already for leaving before the day', async () => {
      const { answer } = run([pupil(PUPIL), pupil(OTHER), pupil(HERE, { studentGroupId: TO })], { ending: [HERE] });
      await expect(answer).resolves.toMatchObject({ applied: true, done: ids, refused: [] });
    });

    it('is a dry run that writes nothing, and says how many waiting changes it would take the place of', async () => {
      const { tx, answer } = run([pupil(PUPIL), pupil(OTHER), pupil(HERE)], { dryRun: true, waiting: [OTHER, OTHER, HERE] });
      await expect(answer).resolves.toMatchObject({
        applied: false,
        dryRun: true,
        done: ids,
        refused: [],
        consequences: { plannedChanges: 2 },
      });
      expect(tx.pupilChange!.findMany).toHaveBeenCalledWith({
        where: { schoolId: SCHOOL, studentId: { in: ids }, doneAt: null, kind: { in: ['START', 'MOVE'] } },
        select: { studentId: true },
      });
    });
  });
});
