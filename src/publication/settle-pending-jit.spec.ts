import { zonedTimeToUtc } from '../common/utils/time';
import { settlePendingRemovals } from './draft-publish';

/**
 * The read of the recorded rows is made with JIT off and without a bitmap scan (g556, Postgres 17.11, a school of 60 760 rows laid out by SQL):
 *   - statistics none: the read of five thousand rows took 11.5 to 16 s (a bitmap scan of the school's whole range, row security asked of every row of it, and the ids as a filter);
 *     with no bitmap scan 0.27 s (the rows by their key);
 *   - statistics fresh, jit = on (Postgres's own default; production's configuration file sets it off): 5.0 s, of which the compiling was 4.7 s (1 195 functions); with
 *     JIT off 0.09 s.
 * Thirteen reads make up a publication of that school: 150 to 200 s and 65 s, against the 120 s of its transaction, and 1.2 to 3.5 s.
 */
describe('settlePendingRemovals: the read is planned for its keys', () => {
  it('turns JIT off and bitmap scans off before it reads the rows, and bitmap scans on after them', async () => {
    const sent: string[] = [];
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = (query.strings ?? ['']).join('?');
        sent.push(sql);
        if (/FROM "PublicationPendingRemovals"/.test(sql)) return [{ id: '00000000-0000-4000-8000-000000000001', masterLessonId: 'old' }];
        if (/FROM "CalendarLessons" c/.test(sql) && /= ANY/.test(sql)) {
          return [
            {
              id: '00000000-0000-4000-8000-000000000001',
              date: '2096-09-05',
              startsAt: zonedTimeToUtc('2096-09-05', '10:00', 'Europe/Stockholm'),
              endsAt: zonedTimeToUtc('2096-09-05', '11:00', 'Europe/Stockholm'),
              subjectId: 's1',
              studentGroupId: 'class-a',
              status: 'SCHEDULED',
              roomId: null,
              noted: false,
              extraGroupIds: [],
              pupilIds: [],
              substitute: false,
              attended: false,
              logged: false,
            },
          ];
        }
        return [];
      }),
      $executeRaw: jest.fn(async () => 0),
      $executeRawUnsafe: jest.fn(async (sql: string) => {
        sent.push(sql);
        return 0;
      }),
    };
    const window = { schoolId: 'school', academicYearId: 'year', timezone: 'Europe/Stockholm', validFrom: '2096-08-13', validTo: '2097-06-11', masters: [] as never[], now: new Date('2096-08-20T08:00:00.000Z') };
    await settlePendingRemovals(tx as never, window as never, []);
    const jitOff = sent.findIndex((sql) => /SET LOCAL jit = off/.test(sql));
    const bitmapOff = sent.findIndex((sql) => /SET LOCAL enable_bitmapscan = off/.test(sql));
    const firstRead = sent.findIndex((sql) => /FROM "PublicationPendingRemovals"/.test(sql));
    const lastRead = sent.map((sql, index) => (/SELECT c\."id", c\."date"::text/.test(sql) ? index : -1)).reduce((a, b) => Math.max(a, b), -1);
    const bitmapOn = sent.findIndex((sql) => /SET LOCAL enable_bitmapscan = on/.test(sql));
    expect(jitOff).toBeGreaterThanOrEqual(0);
    expect(jitOff).toBeLessThan(firstRead);
    expect(bitmapOff).toBeGreaterThanOrEqual(0);
    expect(bitmapOff).toBeLessThan(firstRead);
    expect(bitmapOn).toBeGreaterThan(lastRead);
  });
});
