import { zonedTimeToUtc } from '../common/utils/time';
import { settlePendingRemovals } from './draft-publish';

/**
 * The rows a publication writes are locked in ascending id order, in the statement before the one that writes them (g556): every other writer of lesson rows takes them in that
 * order, and a write statement that reaches them in its own order (a bitmap scan's) can close a cycle with one of them.
 */
describe('settlePendingRemovals: the order of the locks', () => {
  const SUBJECT = 's1';
  const CLASS_A = 'class-a';
  const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
  const master = {
    id: 'm1',
    academicYearId: 'year',
    subjectId: SUBJECT,
    studentGroupId: CLASS_A,
    teacherId: 't',
    coTeacherId: null,
    roomId: null,
    dayOfWeek: 3,
    startTime: clock('10:00'),
    endTime: clock('11:00'),
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isParked: false,
    isLocked: false,
    isGenerated: false,
    extraGroups: [],
    participants: [],
    subject: { id: SUBJECT, name: 'Matte' },
    studentGroup: { id: CLASS_A, name: '7A' },
  } as never;
  const dates = ['2096-09-05', '2096-09-12', '2096-09-19'];
  const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003'];
  const transaction = () => {
    const sent: string[] = [];
    const text = (query: { strings?: readonly string[]; sql?: string }) => (query.strings ?? [query.sql ?? '']).join('?');
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = text(query);
        sent.push(sql);
        if (/FROM "PublicationPendingRemovals"/.test(sql)) return ids.map((id) => ({ id, masterLessonId: 'old' }));
        if (/FROM "CalendarLessons" c/.test(sql) && /= ANY/.test(sql)) {
          return ids.map((id, index) => ({
            id,
            date: dates[index]!,
            startsAt: zonedTimeToUtc(dates[index]!, '10:00', 'Europe/Stockholm'),
            endsAt: zonedTimeToUtc(dates[index]!, '11:00', 'Europe/Stockholm'),
            subjectId: SUBJECT,
            studentGroupId: CLASS_A,
            status: 'SCHEDULED',
            roomId: null,
            noted: false,
            extraGroupIds: [],
            pupilIds: [],
            substitute: false,
            attended: false,
            logged: false,
          }));
        }
        return [];
      }),
      $executeRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        sent.push(text(query));
        return 0;
      }),
      $executeRawUnsafe: jest.fn(async (sql: string) => {
        sent.push(sql);
        return 0;
      }),
    };
    return { tx, sent };
  };
  const window = { schoolId: 'school', academicYearId: 'year', timezone: 'Europe/Stockholm', validFrom: '2096-08-13', validTo: '2097-06-11', now: new Date('2096-08-20T08:00:00.000Z') };
  const isLock = (sql: string) => /FOR NO KEY UPDATE/.test(sql) && /ORDER BY "id"/.test(sql);

  it('locks the rows it adopts, in id order, before the statement that writes them', async () => {
    const { tx, sent } = transaction();
    await settlePendingRemovals(tx as never, { ...window, masters: [master] } as never, []);
    const lock = sent.findIndex(isLock);
    const update = sent.findIndex((sql) => /UPDATE "CalendarLessons" c SET/.test(sql));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(update);
  });

  it('locks the rows it takes, in id order, before it deletes them', async () => {
    const { tx, sent } = transaction();
    await settlePendingRemovals(tx as never, { ...window, masters: [] } as never, []);
    const lock = sent.findIndex(isLock);
    const del = sent.findIndex((sql) => /DELETE FROM "CalendarLessons"/.test(sql) && /= ANY/.test(sql));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(del);
  });
});
