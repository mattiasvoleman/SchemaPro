import { zonedTimeToUtc } from '../common/utils/time';
import { settlePendingRemovals } from './draft-publish';

/**
 * What the read of the recorded rows asks of the database (g556: mutants of readPendingRows and settlePendingRemovals that the mocked reads of draft-publish.spec.ts, the
 * database probes of the PR and the unit specs of pending-rows.ts do not fall on, and that the old and the new code answered differently on in a school of random lessons):
 * the window of dates, the order, what a row carries (a pupil moved onto it is not its audience, a vikarie, a note that is not empty, attendance, a log), and what the answer counts.
 */
describe('settlePendingRemovals: what the read asks and what the answer counts', () => {
  const SUBJECT = 's1';
  const CLASS_A = 'class-a';
  const FROM = '2096-08-24';
  const TO = '2097-05-30';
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
  const window = { schoolId: 'school', academicYearId: 'year', timezone: 'Europe/Stockholm', validFrom: FROM, validTo: TO, masters: [master], now: new Date('2096-08-20T08:00:00.000Z') };
  const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const row = (n: number, date: string, over: Record<string, unknown> = {}) => ({
    id: ID(n),
    date,
    startsAt: zonedTimeToUtc(date, '10:00', 'Europe/Stockholm'),
    endsAt: zonedTimeToUtc(date, '11:00', 'Europe/Stockholm'),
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
    ...over,
  });
  /** A row the calendar holds of a master beside the recorded ones, as the read of the dates already taken answers it. */
  const holds = (n: number, date: string, week: string) => ({ id: ID(n), masterLessonId: 'm1', date, week, startsAt: zonedTimeToUtc(date, '10:00', 'Europe/Stockholm'), endsAt: zonedTimeToUtc(date, '11:00', 'Europe/Stockholm'), status: 'SCHEDULED' });
  /** A pass moved for its date: where it stood at 10:00 before. */
  const movedFrom = (date: string) => ({ movedFromDate: date, movedFromStart: zonedTimeToUtc(date, '10:00', 'Europe/Stockholm'), movedFromEnd: zonedTimeToUtc(date, '11:00', 'Europe/Stockholm') });
  const transaction = (rows: Array<ReturnType<typeof row>>, beside: Array<ReturnType<typeof holds>> = []) => {
    const sent: Array<{ sql: string; values: unknown[] }> = [];
    const text = (query: { strings?: readonly string[]; sql?: string }) => (query.strings ?? [query.sql ?? '']).join('?');
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        const sql = text(query);
        sent.push({ sql, values: (query.values ?? []).flat() });
        // The delete answers the rows it took: all it was asked for.
        if (/DELETE FROM "CalendarLessons" c/.test(sql)) return (query.values![0] as string[]).map((id) => ({ id }));
        if (/FROM "PublicationPendingRemovals"/.test(sql)) return rows.map((r) => ({ id: r.id, masterLessonId: 'old' }));
        if (/WHERE "masterLessonId" = ANY/.test(sql)) return beside;
        if (/FROM "CalendarLessons" c/.test(sql) && /= ANY/.test(sql)) return rows;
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
  const readOf = (sent: Array<{ sql: string; values: unknown[] }>) => sent.find((item) => /FROM "CalendarLessons" c/.test(item.sql) && /= ANY/.test(item.sql))!;

  it('asks for the rows of the publication\'s window of dates, from and to, and for the masters\' own rows in the same window', async () => {
    const { tx, sent } = transaction([row(1, '2096-09-05')]);
    await settlePendingRemovals(tx as never, window as never, []);
    const read = readOf(sent);
    expect(read.values).toEqual(expect.arrayContaining([FROM, TO]));
    // By the day that governs the row (moved-from.ts, PART_DAY): a moved lesson's is that of the day it was moved from, while that day is ahead.
    const part = String.raw`\(CASE WHEN c\."movedFromDate" >= \(SELECT app\.school_today\(\)\) THEN c\."movedFromDate" ELSE c\."date" END\)`;
    expect(read.sql).toMatch(new RegExp(`${part} >= \\?::date AND ${part} <= \\?::date`));
    // The masters' own rows: every date of the window, whether or not a pass was moved.
    const own = sent.find((item) => /WHERE "masterLessonId" = ANY/.test(item.sql))!;
    expect(own.sql).toMatch(/\("date" >= \?::date AND "date" <= \?::date\) OR/);
    expect(own.values).toEqual(expect.arrayContaining([FROM, TO]));
  });

  it('decides the recorded rows, and does not count them among the rows the calendar holds beside them', async () => {
    const pass = row(1, '2096-09-06', movedFrom('2096-09-05'));
    const { tx } = transaction([pass], [holds(1, '2096-09-06', '2096-09-03')]);
    expect(await settlePendingRemovals(tx as never, window as never, [])).toMatchObject({ adopted: 1, removed: 0 });
  });

  it('counts as taken only the dates inside the publication\'s window, though the weeks a moved pass asks about reach past it', async () => {
    // A LIMIT THAT IS THERE TODAY, NOT AN OUTCOME ANYONE WANTS: a row of the lesson outside the window is not in the way, so the pass is taken by that lesson though it then has two
    // rows that day. A move onto a standing row is stopped by the day's clash (the scheduler's and the klasslärare's alike), but the clash reads the rows of that date only: a pass
    // moved to a date before the date had rows (the klasslärare's move reaches other weeks), or onto a cancelled row, is not stopped.
    // The window ends on the 7th. One pass stands on Wednesday the 12th, moved from a Tuesday that has no lesson; the other was moved into that week from the lesson itself.
    const rows = [row(1, '2096-09-12', movedFrom('2096-09-04')), row(2, '2096-09-13', movedFrom('2096-09-05'))];
    const { tx } = transaction(rows, [holds(9, '2096-09-12', '2096-09-10')]);
    expect(await settlePendingRemovals(tx as never, { ...window, validTo: '2096-09-07' } as never, [])).toMatchObject({ adopted: 2, removed: 0 });
  });

  it('reads the record in the order of the rows\' ids, and the rows of a chunk in the same order', async () => {
    const { tx, sent } = transaction([row(1, '2096-09-05')]);
    await settlePendingRemovals(tx as never, window as never, []);
    expect(sent.find((item) => /FROM "PublicationPendingRemovals"/.test(item.sql))!.sql).toMatch(/ORDER BY "calendarLessonId"/);
    expect(readOf(sent).sql).toMatch(/ORDER BY c\."id"/);
  });

  it('reads what hangs on a row: the lesson\'s own pupils and not the ones moved onto it, a vikarie, a note that is not empty, attendance and a log', async () => {
    const { tx, sent } = transaction([row(1, '2096-09-05')]);
    await settlePendingRemovals(tx as never, window as never, []);
    const sql = readOf(sent).sql;
    expect(sql).toMatch(/"CalendarLessonStudents" p WHERE p\."calendarLessonId" = c\."id" AND p\."moveId" IS NULL/);
    expect(sql).toMatch(/t\."role" = 'SUBSTITUTE'/);
    expect(sql).toMatch(/c\."note" IS NOT NULL AND c\."note" <> ''/);
    expect(sql).toMatch(/EXISTS \(SELECT 1 FROM "AttendanceRecords" a WHERE a\."calendarLessonId" = c\."id"\) AS "attended"/);
    expect(sql).toMatch(/EXISTS \(SELECT 1 FROM "LessonLogs" l WHERE l\."calendarLessonId" = c\."id"\) AS "logged"/);
  });

  it('writes the adoption with updatedAt on the API\'s clock when the rows are written, as the client\'s own update did, and not with the start of the transaction', async () => {
    // now() is the instant the transaction began, which a publication of a large school may have done a minute or two ago: the calendar feed's SEQUENCE is made from this column.
    const { tx, sent } = transaction([row(1, '2096-09-05')]);
    const before = Date.now();
    await settlePendingRemovals(tx as never, window as never, []);
    const after = Date.now();
    const update = sent.find((item) => /UPDATE "CalendarLessons" c SET/.test(item.sql))!;
    expect(update.sql).toMatch(/"masterLessonId" = v\."master", "updatedAt" = \?::timestamptz/);
    expect(update.sql).not.toMatch(/now\(\)/);
    const stamps = update.values.filter((value): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value));
    expect(stamps).toHaveLength(1);
    expect(Date.parse(stamps[0]!)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(stamps[0]!)).toBeLessThanOrEqual(after);
  });

  it('counts the rows adopted and not the rows released: a row left as it is (cancelled, nobody adopts it) is released and was not adopted', async () => {
    const { tx } = transaction([row(1, '2096-09-05'), row(2, '2096-09-12', { status: 'CANCELLED', subjectId: 'another' })]);
    const result = await settlePendingRemovals(tx as never, window as never, []);
    expect(result).toMatchObject({ adopted: 1, removed: 0 });
  });

  it('says a row kept only when it was kept: an ordinary adoption is not a PUB_ROWS_KEPT', async () => {
    const { tx } = transaction([row(1, '2096-09-05'), row(2, '2096-09-12')]);
    const result = await settlePendingRemovals(tx as never, window as never, []);
    expect(result.adopted).toBe(2);
    expect(result.keptRows).toEqual([]);
  });

  it('takes the moved mark off a pass that the lesson standing where it went takes, in the statement that adopts it, and off no other', async () => {
    // Row 1 was moved for its date from Wednesday to Thursday, where the grundschema now has a lesson of the same subject and class: that one takes it. Row 2 was never moved.
    const from = { movedFromDate: '2096-09-05', movedFromStart: zonedTimeToUtc('2096-09-05', '10:00', 'Europe/Stockholm'), movedFromEnd: zonedTimeToUtc('2096-09-05', '11:00', 'Europe/Stockholm') };
    const { tx, sent } = transaction([row(1, '2096-09-06', from), row(2, '2096-09-12')]);
    const thursday = { ...(master as Record<string, unknown>), id: 'm2', dayOfWeek: 4 } as never;
    await settlePendingRemovals(tx as never, { ...window, masters: [master, thursday] } as never, []);
    const update = sent.find((item) => /UPDATE "CalendarLessons" c SET/.test(item.sql))!;
    for (const column of ['movedFromDate', 'movedFromStartsAt', 'movedFromEndsAt', 'movedFromRoomId']) {
      expect(update.sql).toContain(`"${column}" = CASE WHEN v."home" THEN NULL ELSE c."${column}" END`);
    }
    expect(update.values.filter((value) => value === 'm1' || value === 'm2')).toEqual(['m2', 'm1']);
    expect(update.values.filter((value) => typeof value === 'boolean')).toEqual([true, false]);
  });

  describe('the plans of the keys (E9, L-1, g580): what the DELETE of the rows taken cascades into is checked by key', () => {
    /** `n` rows of another subject than any master's, on distinct days: none is adopted, all are taken. */
    const taken = (n: number) => Array.from({ length: n }, (_, index) => row(index + 1, new Date(Date.UTC(2096, 8, 1 + index)).toISOString().slice(0, 10), { subjectId: 'another' }));
    /** The transaction of `transaction`, whose $executeRaw also takes a tagged template (the helper's statements): those arrive as an array of strings. */
    const transactionOf = (rows: Array<ReturnType<typeof row>>) => {
      const built = transaction(rows);
      const sentBefore = built.tx.$executeRaw;
      built.tx.$executeRaw = jest.fn(async (query: unknown) => (Array.isArray(query) ? 0 : sentBefore(query as never))) as unknown as typeof sentBefore;
      return built;
    };
    const textOfCall = (call: unknown[]): string => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : ((call[0] as { strings?: readonly string[] }).strings ?? []).join('?')).replace(/\s+/g, ' ').trim();

    it('sends DISCARD PLANS before the DELETE when 200 rows or more are taken', async () => {
      const { tx } = transactionOf(taken(200));
      const result = await settlePendingRemovals(tx as never, window as never, []);
      expect(result.removed).toBe(200);
      const texts = tx.$executeRaw.mock.calls.map(textOfCall);
      const discard = texts.indexOf('DISCARD PLANS');
      const del = tx.$queryRaw.mock.calls.map(textOfCall).findIndex((text) => text.startsWith('DELETE FROM "CalendarLessons" c'));
      expect(discard).toBeGreaterThanOrEqual(0);
      expect(del).toBeGreaterThanOrEqual(0);
      expect(tx.$queryRaw.mock.invocationCallOrder[del]!).toBeGreaterThan(tx.$executeRaw.mock.invocationCallOrder[discard]!);
    });

    it('sends none of it for 199 rows', async () => {
      const { tx } = transactionOf(taken(199));
      const result = await settlePendingRemovals(tx as never, window as never, []);
      expect(result.removed).toBe(199);
      expect(tx.$executeRaw.mock.calls.map(textOfCall)).not.toContain('DISCARD PLANS');
    });
  });
});
