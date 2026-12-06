import { zonedTimeToUtc } from '../common/utils/time';
import { settlePendingRemovals } from './draft-publish';

/**
 * A row is taken only if it may still be taken when the statement that deletes it runs (g556): the publication reads the rows, decides, and only then deletes, and a register saved for
 * a row in between (it holds the row FOR SHARE while it saves, so the delete waits and then takes the register with the row, ON DELETE CASCADE) is lost. Measured against the real
 * services, ten publications of a school of 2 170 rows with 8 % of its rows taken, while a teacher saved registers on random rows: 15 of 380 registers were taken with their rows.
 */
describe('settlePendingRemovals: the delete asks again', () => {
  const SUBJECT = 's1';
  const CLASS_A = 'class-a';
  const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
  const dates = ['2096-09-05', '2096-09-12'];
  const now = new Date('2096-08-20T08:00:00.000Z');
  const window = { schoolId: 'school', academicYearId: 'year', timezone: 'Europe/Stockholm', validFrom: '2096-08-13', validTo: '2097-06-11', masters: [] as never[], now };
  const text = (query: { strings?: readonly string[]; sql?: string }) => (query.strings ?? [query.sql ?? '']).join('?');
  const transaction = () => {
    const sent: Array<{ sql: string; values: unknown[] }> = [];
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        const sql = text(query);
        sent.push({ sql, values: (query.values ?? []).flat() });
        if (/DELETE FROM "CalendarLessons" c/.test(sql)) return [];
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
      $executeRaw: jest.fn(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        sent.push({ sql: text(query), values: (query.values ?? []).flat() });
        return 0;
      }),
      $executeRawUnsafe: jest.fn(async () => 0),
    };
    return { tx, sent };
  };

  it('asks again, in the statement that deletes, whether a row may be taken: a register saved or a cancellation made since the read stops the delete of that row (g556: 15 of 380 registers saved during ten publications were taken with their rows)', async () => {
    const { tx, sent } = transaction();
    await settlePendingRemovals(tx as never, window as never, []);
    const del = sent.find((item) => /DELETE FROM "CalendarLessons" c/.test(item.sql))!;
    expect(del).toBeDefined();
    expect(del.sql).toMatch(/c\."status" = 'SCHEDULED'/);
    expect(del.sql).toMatch(/c\."startsAt" > \?/);
    expect(del.values).toContainEqual(now);
    expect(del.sql).toMatch(/NOT EXISTS \(SELECT 1 FROM "AttendanceRecords" a WHERE a\."calendarLessonId" = c\."id"\)/);
  });

  it('counts as removed, and names among what was lost, only the rows the delete answers: a row it passes over stands (g624 F7)', async () => {
    const { tx } = transaction();
    const read = tx.$queryRaw.getMockImplementation()!;
    // Both rows carry a note; the delete takes the second only (the first was given attendance since the read).
    tx.$queryRaw.mockImplementation((async (query: Parameters<typeof read>[0]) => {
      const sql = text(query);
      if (/DELETE FROM "CalendarLessons" c/.test(sql)) return [{ id: ids[1]! }];
      const answer = await read(query);
      return /FROM "CalendarLessons" c/.test(sql) && /= ANY/.test(sql) ? (answer as object[]).map((row) => ({ ...row, noted: true })) : answer;
    }) as unknown as typeof read);
    const result = await settlePendingRemovals(tx as never, window as never, []);
    expect(result.removed).toBe(1);
    expect(result.lostDayOperations.map((operation) => operation.calendarLessonId)).toEqual([ids[1]]);
  });
  it('counts the rows of every chunk the delete answers, not those of the last one (g624 F7: a school with more rows to take than one statement carries)', async () => {
    // 10 001 rows are two statements (10 000 and 1): the delete answers the rows it was asked for, all but one of them in the first chunk and the one in the second.
    const many = Array.from({ length: 10001 }, (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
    const passedOver = many[7]!;
    const deleteSeen: number[] = [];
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        const sql = text(query);
        const asked = ((query.values ?? [])[0] ?? []) as string[];
        if (/DELETE FROM "CalendarLessons" c/.test(sql)) {
          deleteSeen.push(asked.length);
          return asked.filter((id) => id !== passedOver).map((id) => ({ id }));
        }
        if (/FROM "PublicationPendingRemovals"/.test(sql)) return many.map((id) => ({ id, masterLessonId: 'old' }));
        if (/FROM "CalendarLessons" c/.test(sql) && /= ANY/.test(sql)) {
          return asked.map((id) => ({
            id,
            date: dates[0]!,
            startsAt: zonedTimeToUtc(dates[0]!, '10:00', 'Europe/Stockholm'),
            endsAt: zonedTimeToUtc(dates[0]!, '11:00', 'Europe/Stockholm'),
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
          }));
        }
        return [];
      }),
      $executeRaw: jest.fn(async () => 0),
      $executeRawUnsafe: jest.fn(async () => 0),
    };
    const result = await settlePendingRemovals(tx as never, window as never, []);
    expect(deleteSeen).toEqual([10000, 1]);
    expect(result.removed).toBe(10000);
    expect(result.lostDayOperations).toHaveLength(10000);
    expect(result.lostDayOperations.map((operation) => operation.calendarLessonId)).not.toContain(passedOver);
  });
});
