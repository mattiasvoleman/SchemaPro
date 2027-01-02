import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import type { NoticeInput, NotificationsService } from '../notifications/notifications.service';
import type { TakenLesson } from './school-break-closing';
import { familyNotice, tellWithin } from './school-break-notices';
import type { LaidLesson } from './school-break-opening';

const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';

const date = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const lov = (name: string, from: string, to: string, span: [number, number] | null = null) => ({
  name,
  academicYearId: 'y-1',
  startDate: date(from),
  endDate: date(to),
  minGradeLevel: span?.[0] ?? null,
  maxGradeLevel: span?.[1] ?? null,
});

const taken = (day: string, extra: { group?: string; teachers?: Array<{ teacherId: string; role: string }> } = {}): TakenLesson =>
  ({
    id: `c-${day}-${extra.group ?? 'g-7'}`,
    date: date(day),
    subjectId: 'sub-1',
    studentGroupId: extra.group ?? 'g-7',
    studentGroup: { name: '7A', gradeLevel: 7 },
    extraGroups: [],
    participants: [],
    teachers: extra.teachers ?? [
      { teacherId: 'lead', role: 'LEAD' },
      { teacherId: 'vikarie', role: 'SUBSTITUTE' },
    ],
  }) as unknown as TakenLesson;

const laid = (day: string, status = 'SCHEDULED'): LaidLesson => ({
  date: day,
  subjectId: 'sub-1',
  studentGroupId: 'g-7',
  gradeLevel: 7,
  status,
  extraGroups: [],
  participants: [],
  teachers: [{ teacherId: 'lead', role: 'LEAD' }],
});

describe('familyNotice', () => {
  let tx: TxMock;
  let recipientsPerLesson: jest.Mock;
  let childrenToName: jest.Mock;
  const notify = () => ({ recipientsPerLesson, childrenToName }) as unknown as NotificationsService;
  const make = (args: { taken?: TakenLesson[]; laid?: LaidLesson[]; written?: ReturnType<typeof lov>[]; removed?: ReturnType<typeof lov>[] }) =>
    familyNotice(tx as unknown as PrismaClient, notify(), {
      schoolId: SCHOOL_ID,
      actorId: 'me',
      taken: args.taken ?? [],
      laid: args.laid ?? [],
      written: args.written ?? [],
      removed: args.removed ?? [],
    });

  beforeEach(() => {
    tx = createTxMock();
    recipientsPerLesson = jest.fn(async (_tx: unknown, scopes: unknown[]) => scopes.map(() => ['pupil', 'guardian', 'me']));
    childrenToName = jest.fn(async () => new Map());
  });

  it('is nothing when the save took and laid nothing', async () => {
    await expect(make({})).resolves.toBeUndefined();
    expect(recipientsPerLesson).not.toHaveBeenCalled();
  });

  it('is one notice for each person, the days first to last and the lov named, never the saver nor a vikarie', async () => {
    const notice = (await make({ taken: [taken('2027-02-22'), taken('2027-02-24')], written: [lov('Sportlov', '2027-02-22', '2027-02-26')] })) as NoticeInput;

    expect([...notice.userIds].sort()).toEqual(['guardian', 'lead', 'pupil']);
    expect(notice.type).toBe('SCHEDULE_CHANGED');
    expect(notice.metaFor!.get('pupil')).toEqual({
      change: 'LOV',
      subjectName: 'Sportlov',
      date: '2027-02-22',
      closedFrom: '2027-02-22',
      closedTo: '2027-02-24',
    });
    expect(notice.meta).toEqual({ change: 'LOV' });
    // The same people for both lessons: their rosters are read once.
    expect(recipientsPerLesson.mock.calls[0]![1]).toHaveLength(1);
  });

  it('says both sides of a move, each by its own days, and the names of the lov concerned', async () => {
    const notice = (await make({
      taken: [taken('2027-03-01')],
      laid: [laid('2027-02-22'), laid('2027-02-23')],
      written: [lov('Sportlov', '2027-03-01', '2027-03-05')],
      removed: [lov('Vinterlov', '2027-02-22', '2027-02-26')],
    })) as NoticeInput;

    expect(notice.metaFor!.get('lead')).toEqual({
      change: 'LOV',
      subjectName: 'Sportlov, Vinterlov',
      date: '2027-02-22',
      closedFrom: '2027-03-01',
      closedTo: '2027-03-01',
      openedFrom: '2027-02-22',
      openedTo: '2027-02-23',
    });
  });

  it('asks the roster of a lesson with its borrowed pupils and its samlästa classes, taken and laid alike', async () => {
    const gone = { ...taken('2027-02-22'), extraGroups: [{ studentGroupId: 'g-8' }], participants: [{ studentId: 'borrowed' }] } as unknown as TakenLesson;
    const back = { ...laid('2027-03-01'), extraGroups: [{ studentGroupId: 'g-9' }], participants: [{ studentId: 'guest' }] };
    await make({ taken: [gone], written: [lov('Studiedag', '2027-02-22', '2027-02-22')], laid: [back], removed: [lov('Gammal', '2027-03-01', '2027-03-01')] });
    expect(recipientsPerLesson.mock.calls[0]![1]).toEqual([
      { subjectId: 'sub-1', groupIds: ['g-7', 'g-8'], participantIds: ['borrowed'] },
      { subjectId: 'sub-1', groupIds: ['g-7', 'g-9'], participantIds: ['guest'] },
    ]);
  });

  it('does not say a lesson laid as inställd is back', async () => {
    await expect(make({ laid: [laid('2027-02-22', 'CANCELLED')], removed: [lov('Sportlov', '2027-02-22', '2027-02-26')] })).resolves.toBeUndefined();
  });

  it('asks which children the notices name', async () => {
    const named = new Map([['guardian', [{ id: 'kid', name: 'Ada' }]]]);
    childrenToName.mockResolvedValue(named);
    const notice = (await make({ taken: [taken('2027-02-22')], written: [lov('Studiedag', '2027-02-22', '2027-02-22')] })) as NoticeInput;
    expect(notice.children).toBe(named);
  });
});

describe('tellWithin', () => {
  let tx: TxMock;
  let statements: string[];
  let notifyMany: jest.Mock;
  let outboxTruncate: jest.Mock;
  const notifications = () => ({ notifyMany, outboxMark: () => 3, outboxTruncate }) as unknown as NotificationsService;
  const notice = { schoolId: SCHOOL_ID, userIds: ['pupil'], type: 'SCHEDULE_CHANGED', meta: {} } as unknown as NoticeInput;

  beforeEach(() => {
    statements = [];
    tx = createTxMock();
    tx.$queryRaw.mockResolvedValue([{ previous: '0' }]);
    tx.$executeRaw.mockImplementation((async (strings: TemplateStringsArray, ...values: unknown[]) => {
      statements.push(`${strings.join('?')} [${values.join(',')}]`);
      return 1;
    }) as never);
    tx.$executeRawUnsafe.mockImplementation((async (sql: string) => {
      statements.push(sql.replace(/lov_notices_\w+/, 'sp'));
      return 0;
    }) as never);
    notifyMany = jest.fn(async () => {
      statements.push('notify');
    });
    outboxTruncate = jest.fn();
  });

  it('writes in a savepoint with a wait of its own, and gives the wait back', async () => {
    await expect(tellWithin(tx as unknown as PrismaClient, notifications(), [notice])).resolves.toBe(true);
    expect(statements).toEqual([
      'SAVEPOINT sp',
      "SELECT set_config('lock_timeout', ?, true) [5s]",
      'notify',
      "SELECT set_config('lock_timeout', ?, true) [0]",
      'RELEASE SAVEPOINT sp',
    ]);
  });

  it('takes the notices back and not the save when they cannot be written', async () => {
    notifyMany.mockRejectedValue(new Error('canceling statement due to lock timeout'));
    await expect(tellWithin(tx as unknown as PrismaClient, notifications(), [notice])).resolves.toBe(false);
    expect(statements.slice(-2)).toEqual(['ROLLBACK TO SAVEPOINT sp', 'RELEASE SAVEPOINT sp']);
    expect(outboxTruncate).toHaveBeenCalledWith(tx, 3);
  });

  it('does nothing for no notices', async () => {
    await expect(tellWithin(tx as unknown as PrismaClient, notifications(), [])).resolves.toBe(true);
    expect(statements).toEqual([]);
  });
});
