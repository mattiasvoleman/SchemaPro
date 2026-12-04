import { zonedTimeToUtc } from '../common/utils/time';
import { settlePendingRemovals } from './draft-publish';

/**
 * A cancelled row is adopted by the lesson made again with other participants and is given them (E9, #561), unless it has been given attendance, or has begun, by the time they
 * are written: rewriteCopies asks again, in a statement of its own, and leaves such a row alone. It keeps its old participants, so PUB_ROWS_KEPT must count it (g561 L-6): it
 * was counted only when the row had its attendance already at the read.
 */
describe('settlePendingRemovals: a cancelled row that is not rewritten is a kept row', () => {
  const ROW = '00000000-0000-4000-8000-000000000001';
  const now = new Date('2096-08-20T08:00:00.000Z');
  const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
  const master = {
    id: 'm1',
    academicYearId: 'year',
    subjectId: 's1',
    studentGroupId: 'class-a',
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
    extraGroups: [{ studentGroupId: 'group-2' }],
    participants: [],
    subject: { id: 's1', name: 'Matte' },
    studentGroup: { id: 'class-a', name: '7A' },
  };
  const window = { schoolId: 'school', academicYearId: 'year', timezone: 'Europe/Stockholm', validFrom: '2096-08-13', validTo: '2097-06-11', masters: [master], now };

  /** `stillRewritable` is what the choice of rows answers when the participants are about to be written. */
  const transaction = (stillRewritable: boolean) => {
    const text = (query: { strings?: readonly string[]; sql?: string }) => (query.strings ?? [query.sql ?? '']).join('?');
    const executed: string[] = [];
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = text(query);
        if (/"status" IN \('SCHEDULED', 'CANCELLED'\)/.test(sql)) return stillRewritable ? [{ id: ROW }] : [];
        if (/FROM "PublicationPendingRemovals"/.test(sql)) return [{ id: ROW, masterLessonId: 'old' }];
        if (/FROM "CalendarLessons" c/.test(sql) && /= ANY/.test(sql)) {
          return [
            {
              id: ROW,
              date: '2096-09-05',
              startsAt: zonedTimeToUtc('2096-09-05', '10:00', 'Europe/Stockholm'),
              endsAt: zonedTimeToUtc('2096-09-05', '11:00', 'Europe/Stockholm'),
              subjectId: 's1',
              studentGroupId: 'class-a',
              status: 'CANCELLED',
              roomId: null,
              noted: false,
              extraGroupIds: ['group-1'],
              pupilIds: [],
              substitute: false,
              attended: false,
              logged: false,
            },
          ];
        }
        return [];
      }),
      $executeRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        executed.push(text(query));
        return 0;
      }),
      $executeRawUnsafe: jest.fn(async () => 0),
    };
    return { tx, executed };
  };

  it('counts a row that was given attendance between the read and the write of its participants, and writes none of them', async () => {
    const { tx, executed } = transaction(false);
    const result = await settlePendingRemovals(tx as never, window as never, []);
    expect(result.adopted).toBe(1);
    expect(result.keptRows).toEqual([{ calendarLessonId: ROW, date: '2096-09-05', masterLessonId: 'm1' }]);
    expect(executed.filter((sql) => /"CalendarLessonGroups"/.test(sql))).toEqual([]);
  });

  it('counts none when the row is still the one the publication read: its participants are written', async () => {
    const { tx, executed } = transaction(true);
    const result = await settlePendingRemovals(tx as never, window as never, []);
    expect(result.keptRows).toEqual([]);
    expect(executed.some((sql) => /INSERT INTO "CalendarLessonGroups"/.test(sql))).toBe(true);
  });
});
