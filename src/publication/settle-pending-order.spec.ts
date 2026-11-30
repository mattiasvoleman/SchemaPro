import { zonedTimeToUtc } from '../common/utils/time';
import { settlePendingRemovals } from './draft-publish';

/**
 * What the publication says of the rows it takes and keeps (PUB_DAY_OPS_LOST, PUB_ROWS_KEPT) is listed in date order, whatever the order of the rows' ids (g556: the read
 * orders them by id, which is random, and the answer is cut at twenty entries: which twenty of thirty-one a reader got was a matter of the ids).
 */
describe('settlePendingRemovals: the order of what it says', () => {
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
    extraGroups: [{ studentGroupId: 'group-1' }],
    participants: [],
    subject: { id: SUBJECT, name: 'Matte' },
    studentGroup: { id: CLASS_A, name: '7A' },
  } as never;
  const window = { schoolId: 'school', academicYearId: 'year', timezone: 'Europe/Stockholm', validFrom: '2096-08-13', validTo: '2097-06-11', masters: [] as never[], now: new Date('2096-08-20T08:00:00.000Z') };
  const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003'];
  // The ids ascend while the dates do not.
  const dates = ['2096-09-19', '2096-09-05', '2096-09-12'];

  const transaction = (over: Record<string, unknown>) => ({
    $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
      const sql = (query.strings ?? ['']).join('?');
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
          noted: true,
          extraGroupIds: [],
          pupilIds: [],
          substitute: false,
          attended: false,
          logged: false,
          ...over,
        }));
      }
      return [];
    }),
    $executeRaw: jest.fn(async () => 0),
    $executeRawUnsafe: jest.fn(async () => 0),
  });

  it('says the days it takes in date order', async () => {
    const result = await settlePendingRemovals(transaction({}) as never, window as never, []);
    expect(result.lostDayOperations.map((operation) => operation.date)).toEqual(['2096-09-05', '2096-09-12', '2096-09-19']);
  });

  it('says the rows it keeps in date order', async () => {
    // Cancelled and with attendance, so it may not be taken, is not rewritten (a cancelled row without attendance is given the lesson's participants, #561) and stands on the time of the
    // lesson made again with another audience: kept.
    const result = await settlePendingRemovals(transaction({ status: 'CANCELLED', attended: true }) as never, { ...window, masters: [master] } as never, []);
    expect(result.keptRows.map((row) => row.date)).toEqual(['2096-09-05', '2096-09-12', '2096-09-19']);
  });
});
