import { zonedTimeToUtc } from '../common/utils/time';
import { adoptedRowsFollowTheirLesson, crossesWeekEdge, settlePendingRemovals, type LessonPlace } from './draft-publish';

describe('crossesWeekEdge (PUB_WEEK_SPLIT)', () => {
  const MON = 1;
  const TUE = 2;
  const THU = 4;
  const FRI = 5;

  it('a range from a Monday to a Sunday splits no week', () => {
    expect(crossesWeekEdge({ validFrom: '2026-10-19', validTo: '2026-11-29' }, MON, THU)).toBe(false);
  });

  it('a mid-week validFrom splits the week for a move across it, not for one beside it', () => {
    const window = { validFrom: '2026-10-14', validTo: '2026-11-29' }; // Wednesday
    expect(crossesWeekEdge(window, THU, MON)).toBe(true);
    expect(crossesWeekEdge(window, MON, TUE)).toBe(false);
    expect(crossesWeekEdge(window, THU, FRI)).toBe(false);
  });

  it('a mid-week validTo splits the week too: the move Monday → Thursday across a Wednesday end', () => {
    const window = { validFrom: '2026-10-19', validTo: '2026-11-25' }; // Monday .. Wednesday
    expect(crossesWeekEdge(window, MON, THU)).toBe(true);
    expect(crossesWeekEdge(window, MON, TUE)).toBe(false);
  });

  it("the year's last day ends no week that anything follows", () => {
    expect(crossesWeekEdge({ validFrom: '2026-10-19', validTo: '2027-06-09', yearEnd: '2027-06-09' }, MON, THU)).toBe(false);
  });
});

/**
 * The statements of a publication in a big school (E9). The plans themselves cannot be tried here (they depend on the statistics of a database), but the SHAPE of what
 * is sent can: the record is read alone, by itself, and the rows by their ids; the adoptions are a few set statements planned without nested loops; and nothing binds
 * a parameter for each row.
 */
describe('settlePendingRemovals in a big school', () => {
  const SCHOOL = 'school';
  const YEAR = 'year';
  const SUBJECT = 's1';
  const CLASS_A = 'class-a';
  const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
  const master = {
    id: 'm1',
    academicYearId: YEAR,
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
  const window = {
    schoolId: SCHOOL,
    academicYearId: YEAR,
    timezone: 'Europe/Stockholm',
    validFrom: '2096-08-13',
    validTo: '2097-06-11',
    masters: [master],
    now: new Date('2096-08-20T08:00:00.000Z'),
  };
  const WEDNESDAYS = (count: number) =>
    Array.from({ length: count }, (_, index) => {
      const day = new Date(Date.UTC(2096, 8, 5 + 7 * index));
      return day.toISOString().slice(0, 10);
    });

  /** A transaction whose reads answer with `rows` recorded rows (all of one master, one on each Wednesday of a long year), and that remembers what it was sent. */
  const transaction = (count: number) => {
    const dates = WEDNESDAYS(count);
    const ids = dates.map((_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    const sent: string[] = [];
    const text = (query: { strings?: readonly string[]; sql?: string }) => (query.strings ?? [query.sql ?? '']).join('?');
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        const sql = text(query);
        sent.push(sql);
        if (/FROM "PublicationPendingRemovals"/.test(sql)) return ids.map((id) => ({ id, masterLessonId: 'old' }));
        if (/FROM "CalendarLessons" c/.test(sql) && /= ANY/.test(sql)) {
          const asked = new Set((query.values ?? []).flat() as string[]);
          return ids
            .map((id, index) => ({ id, date: dates[index]! }))
            .filter((row) => asked.has(row.id))
            .map((row) => ({
              id: row.id,
              date: row.date,
              startsAt: zonedTimeToUtc(row.date, '10:00', 'Europe/Stockholm'),
              endsAt: zonedTimeToUtc(row.date, '11:00', 'Europe/Stockholm'),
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

  it('reads the record alone and the rows by their ids: no statement joins the record with the calendar', async () => {
    const { tx, sent } = transaction(30);
    await settlePendingRemovals(tx as never, window as never, []);
    const reads = sent.filter((sql) => /FROM "PublicationPendingRemovals"|FROM "CalendarLessons" c/.test(sql));
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(reads.some((sql) => /JOIN/.test(sql))).toBe(false);
    expect(sent.find((sql) => /FROM "PublicationPendingRemovals"/.test(sql))).not.toContain('"CalendarLessons"');
  });

  it('writes the adoptions as a few set statements, planned without nested loops, and never binds a parameter for each row', async () => {
    const { tx, sent } = transaction(26_000);
    const result = await settlePendingRemovals(tx as never, window as never, []);
    expect(result).toMatchObject({ adopted: 26_000, removed: 0 });
    const updates = sent.filter((sql) => /UPDATE "CalendarLessons" c SET "masterLessonId"/.test(sql));
    expect(updates).toHaveLength(3); // 26 000 rows in sets of 10 000
    for (const sql of updates) expect(sql).toContain('= ANY(');
    // Each one inside its own switch of the planner, which is put back after it.
    const order = sent.filter((sql) => /enable_nestloop|UPDATE "CalendarLessons" c SET/.test(sql));
    expect(order).toEqual([
      'SET LOCAL enable_nestloop = off',
      updates[0],
      'SET LOCAL enable_nestloop = on',
      'SET LOCAL enable_nestloop = off',
      updates[1],
      'SET LOCAL enable_nestloop = on',
      'SET LOCAL enable_nestloop = off',
      updates[2],
      'SET LOCAL enable_nestloop = on',
    ]);
    // The records are released as sets too, and no statement has a parameter for each row: every value is one array.
    const released = sent.filter((sql) => /DELETE FROM "PublicationPendingRemovals"/.test(sql));
    expect(released).toHaveLength(3);
    const parameters = (tx.$queryRaw.mock.calls as Array<[{ values?: unknown[] }]>).concat(tx.$executeRaw.mock.calls as Array<[{ values?: unknown[] }]>);
    expect(Math.max(...parameters.map(([query]) => (query.values ?? []).length))).toBeLessThanOrEqual(6);
  });

  it('lets the error of a failed adoption through: the statement that puts the planner back is never asked after it (a failed statement aborts the transaction)', async () => {
    const { tx, sent } = transaction(25);
    const refusal = Object.assign(new Error('deadlock detected'), { code: 'P2034' });
    // Postgres: after an error every statement but ROLLBACK is refused as 25P02 until the transaction ends.
    let aborted = false;
    const guard = <T>(run: () => Promise<T>) => async () => {
      if (aborted) throw Object.assign(new Error('current transaction is aborted, commands ignored until end of transaction block'), { code: 'P2010' });
      return run();
    };
    tx.$executeRawUnsafe.mockImplementation(async (sql: string) => guard(async () => (sent.push(sql), 0))());
    tx.$executeRaw.mockImplementation(async (query: { strings?: readonly string[] }) =>
      guard(async () => {
        const text = (query.strings ?? ['']).join('?');
        sent.push(text);
        if (/UPDATE "CalendarLessons" c SET/.test(text)) {
          aborted = true;
          throw refusal;
        }
        return 0;
      })(),
    );
    await expect(settlePendingRemovals(tx as never, window as never, [])).rejects.toBe(refusal);
  });

  it('reads a lesson that names one person for both as having nobody beside, published and now: adopted unchanged, its rows\' teachers are not written', async () => {
    const { tx, sent } = transaction(3);
    const publishedLesson = { findMany: jest.fn().mockResolvedValue([{ masterLessonId: 'old', roomId: null, teacherId: 't', coTeacherId: 't' }]) };
    const both = { ...(master as object), coTeacherId: 't' };
    const result = await settlePendingRemovals({ ...tx, publishedLesson } as never, { ...window, masters: [both] } as never, [{ publicationId: 'p1', from: '2096-08-13', to: '2097-06-11' }]);
    expect(result).toMatchObject({ adopted: 3 });
    expect(publishedLesson.findMany).toHaveBeenCalled();
    expect(sent.filter((sql) => /(DELETE FROM|INSERT INTO) "CalendarLessonTeachers"/.test(sql.trim().slice(0, 40)))).toEqual([]);
  });

  it('takes what nobody adopts as sets too, with the day operations asked once for all of them', async () => {
    const { tx, sent } = transaction(25);
    // No master: nobody adopts, and every row is scheduled and ahead, so every row is taken.
    const result = await settlePendingRemovals(tx as never, { ...window, masters: [] } as never, []);
    expect(result).toMatchObject({ adopted: 0, removed: 25 });
    expect(sent.filter((sql) => /DELETE FROM "CalendarLessons" c\s+WHERE c."id" = ANY/.test(sql))).toHaveLength(1);
    expect(sent.filter((sql) => /FROM "LessonPupilMoves"/.test(sql))).toHaveLength(1);
  });
});

describe('adoptedRowsFollowTheirLesson: the co-teacher', () => {
  const place = (coTeacherId: string | null, teacherId = 'lead'): LessonPlace => ({ roomId: null, teacherId, coTeacherId });
  const window = { schoolId: 'school', now: new Date('2026-10-01T06:00:00.000Z') };

  /** The transaction. Answers the statements sent, as [first words, values]. `keptOff` is who a day's decision has taken off a row. */
  const run = async (
    adopted: Array<{ id: string; was: LessonPlace; now: LessonPlace }>,
    keptOff: Array<{ lessonId: string; teacherId: string }> = [],
    sent: Array<{ head: string; text: string; values: unknown[] }> = [],
  ) => {
    const take = (query: { strings: readonly string[]; values: unknown[] }) => {
      const text = query.strings.join('?').trim().replace(/\s+/g, ' ');
      sent.push({ head: text.split(' ').slice(0, 3).join(' '), text, values: query.values });
      return text;
    };
    const tx = {
      $queryRaw: jest.fn(async (query: never) => (take(query).includes('"TeacherAbsenceCovers"') ? keptOff.map((row) => ({ ...row, decision: 'SUPERVISED_STUDY', staffed: false })) : [])),
      $executeRaw: jest.fn(async (query: never) => {
        take(query);
        return 0;
      }),
      $executeRawUnsafe: jest.fn(async () => 0),
    };
    await adoptedRowsFollowTheirLesson(tx as never, window, adopted);
    // The writes of the rows' teachers, not the read of who a day's decision keeps off them, nor what a locked pass keeps.
    return sent.filter((statement) => statement.text.includes('CalendarLessonTeachers') && !statement.text.startsWith('SELECT') && !statement.text.startsWith('UPDATE "CalendarLessons" '));
  };

  it('writes the room a pass was moved from on a moved row alone: a lesson without a room that is given one leaves the others unmarked', async () => {
    // Without the guard, "no room before the move" would be true of every row of a lesson that had no room, and CalendarLessons_movedFrom_check refuses a room alone.
    const sent: Array<{ head: string; text: string; values: unknown[] }> = [];
    await run([{ id: 'given-a-room', was: place(null), now: { ...place(null), roomId: 'new' } }], [], sent);
    const room = sent.find((statement) => statement.text.startsWith('UPDATE "CalendarLessons" c SET "roomId"'))!;
    expect(room.text).toContain('"movedFromRoomId" = CASE WHEN c."movedFromDate" IS NOT NULL AND c."movedFromRoomId" IS NOT DISTINCT FROM NULLIF(v."was", \'\')::uuid');
  });

  it('writes what a locked pass keeps for the roles it wrote, on the passes its statements wrote alone', async () => {
    const sent: Array<{ head: string; text: string; values: unknown[] }> = [];
    await run(
      [
        { id: 'lead-changed', was: place(null, 'a'), now: place(null, 'd') },
        { id: 'co-changed', was: place('b'), now: place('c') },
      ],
      [],
      sent,
    );
    const [kept, ...rest] = sent.filter((statement) => statement.text.startsWith('UPDATE "CalendarLessons" c SET "teachersWhenLeft"'));
    expect(rest).toEqual([]);
    // Ids, then for each whether the lead is written and what, and the same for the co-teacher: a role that did not change is left as it is kept.
    expect(kept!.values).toEqual(expect.arrayContaining([['lead-changed', 'co-changed'], [true, false], ['d', null], [false, true], [null, 'c']]));
    expect(kept!.text).toContain('c."teachersWhenLeft" IS NOT NULL');
    // And only where the pass keeps what the lesson had when it was published: whom it was published with.
    expect(kept!.text).toContain(`c."teachersWhenLeft"->>'lead' IS NOT DISTINCT FROM v."wasLead"`);
    expect(kept!.text).toContain(`c."teachersWhenLeft"->>'co' IS NOT DISTINCT FROM v."wasCo"`);
    expect(kept!.values).toEqual(expect.arrayContaining([['a', 'lead'], [null, 'b']]));
    expect(kept!.text).toContain(`c."startsAt" > ?`);
    expect(kept!.text).toContain('FROM "AttendanceRecords"');
    expect(kept!.text).toContain(`s."role" = 'SUBSTITUTE'`);
  });

  it('takes the published co-teacher off and puts the new one wherever nobody stands beside', async () => {
    const [removed, given, ...rest] = await run([
      { id: 'had', was: place('b'), now: place('c') },
      { id: 'none', was: place(null), now: place('c') },
    ]);
    expect(removed!.head).toBe('DELETE FROM "CalendarLessonTeachers"');
    expect(removed!.values).toEqual(expect.arrayContaining([['had', 'none'], ['b', null], [false, false]]));
    // Where nobody was published beside, only one held on a row without its lead goes.
    expect(removed!.text).toContain('(t."teacherId" = v."was" OR (v."was" IS NULL AND NOT EXISTS (SELECT 1 FROM "CalendarLessonTeachers" h');
    expect(given!.head).toBe('INSERT INTO "CalendarLessonTeachers"');
    expect(given!.values).toEqual(expect.arrayContaining([['had', 'none'], ['c', 'c']]));
    // One given another for the day keeps them: the statement asks for an empty place.
    expect(given!.text).toContain(`s."role" IN ('ASSISTANT', 'SUBSTITUTE')`);
    expect(rest).toEqual([]);
  });

  it('puts neither the new lead nor the new co-teacher on a row a decision about their absence took them off', async () => {
    const written = await run(
      [
        { id: 'lead-away', was: place('b', 'a'), now: place('c', 'next') },
        { id: 'co-away', was: place('b', 'a'), now: place('c', 'next') },
      ],
      [
        { lessonId: 'lead-away', teacherId: 'next' },
        { lessonId: 'co-away', teacherId: 'c' },
      ],
    );
    const inserts = written.filter((statement) => statement.head === 'INSERT INTO "CalendarLessonTeachers"');
    expect(inserts).toHaveLength(2);
    const [lead, co] = inserts;
    expect(lead!.text).toContain(`'LEAD'`);
    expect(lead!.values).toEqual(expect.arrayContaining([['co-away'], ['next']]));
    expect(co!.text).toContain(`'ASSISTANT'`);
    expect(co!.values).toEqual(expect.arrayContaining([['lead-away'], ['c']]));
  });

  it('asks that a lead stands on the row before it takes off a co-teacher dropped with nobody in their place, and only then', async () => {
    const [removed] = await run([
      { id: 'dropped', was: place('b'), now: place(null) },
      { id: 'dropped-and-new-lead', was: place('b', 'a'), now: place(null, 'c') },
      { id: 'dropped-and-no-lead', was: place('b', 'a'), now: { roomId: null, teacherId: null, coTeacherId: null } },
      { id: 'replaced', was: place('b'), now: place('c') },
    ]);
    expect(removed!.values).toEqual(expect.arrayContaining([['dropped', 'dropped-and-new-lead', 'dropped-and-no-lead', 'replaced'], [true, false, false, false]]));
    expect(removed!.text).toContain('AND (NOT v."holds" OR EXISTS');
  });

  it('only takes off a co-teacher the lesson has no longer, and sends nothing about the lead', async () => {
    const sent = await run([{ id: 'had', was: place('b'), now: place(null) }]);
    expect(sent.map((statement) => statement.head)).toEqual(['DELETE FROM "CalendarLessonTeachers"']);
  });

  it('takes a new lead\'s co-teacher assignment off before it is put there as lead', async () => {
    const sent = await run([{ id: 'had', was: place(null, 'a'), now: place(null, 'b') }]);
    const deleted = sent.findIndex((statement) => statement.text.includes('t."role" = \'ASSISTANT\''));
    const inserted = sent.findIndex((statement) => statement.head === 'INSERT INTO "CalendarLessonTeachers"');
    expect(deleted).toBeGreaterThanOrEqual(0);
    expect(inserted).toBeGreaterThan(deleted);
  });
});
