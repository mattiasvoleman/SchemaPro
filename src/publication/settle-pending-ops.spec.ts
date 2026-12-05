import { zonedTimeToUtc } from '../common/utils/time';
import { settlePendingRemovals } from './draft-publish';

/**
 * What the publication says goes with the rows it takes (PUB_DAY_OPS_LOST, the g549 L-1 list and the klasslärare's moved lesson of g551 patch 03), one kind at a time, through the
 * real settlePendingRemovals with the database's answers faked (g556: nothing in the unit specs of the PR fell when a kind was dropped; the database probes and a comparison with
 * the code before it did).
 */
describe('settlePendingRemovals: what goes with the rows it takes', () => {
  const SUBJECT = 's1';
  const CLASS_A = 'class-a';
  const KINDS = ['substitute', 'note', 'lessonLogNote', 'lessonLog', 'room', 'pupilMove', 'absenceCover', 'coverRequest', 'dayMoved'] as const;
  const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const dates = ['2096-09-05', '2096-09-12', '2096-09-19', '2096-09-26', '2096-10-03', '2096-10-10', '2096-10-17', '2096-10-24', '2096-10-31'];
  const window = { schoolId: 'school', academicYearId: 'year', timezone: 'Europe/Stockholm', validFrom: '2096-08-13', validTo: '2097-06-11', masters: [] as never[], now: new Date('2096-08-20T08:00:00.000Z') };
  const segments = [{ publicationId: 'pub-1', from: '2096-08-13', to: '2097-06-11' }];

  const rows = KINDS.map((kind, index) => ({
    id: ID(index + 1),
    date: dates[index]!,
    startsAt: zonedTimeToUtc(dates[index]!, '10:00', 'Europe/Stockholm'),
    endsAt: zonedTimeToUtc(dates[index]!, '11:00', 'Europe/Stockholm'),
    subjectId: SUBJECT,
    studentGroupId: CLASS_A,
    status: 'SCHEDULED',
    roomId: kind === 'room' ? 'room-B' : 'room-A',
    noted: kind === 'note',
    extraGroupIds: [],
    pupilIds: [],
    substitute: kind === 'substitute',
    attended: false,
    logged: kind === 'lessonLog',
  }));
  const hanging = (kind: string) => ({ pupilMove: kind === 'pupilMove', absenceCover: kind === 'absenceCover', coverRequest: kind === 'coverRequest', dayMoved: kind === 'dayMoved' });

  const tx = {
    $queryRaw: jest.fn(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
      const sql = (query.strings ?? ['']).join('?');
      // The delete answers the rows it took: all of them here.
      if (/DELETE FROM "CalendarLessons" c/.test(sql)) return (query.values![0] as string[]).map((id) => ({ id }));
      if (/FROM "PublicationPendingRemovals"/.test(sql)) return rows.map((row) => ({ id: row.id, masterLessonId: 'old' }));
      if (/"CalendarLessonGroups"/.test(sql)) return rows;
      if (/app\.substitute_noted_lessons/.test(sql)) return [{ id: rows[KINDS.indexOf('lessonLogNote')]!.id }];
      if (/FROM "LessonPupilMoves"/.test(sql)) return rows.map((row, index) => ({ id: row.id, ...hanging(KINDS[index]!) }));
      return [];
    }),
    $executeRaw: jest.fn(async () => 0),
    $executeRawUnsafe: jest.fn(async () => 0),
    // the snapshot of the publication that was valid on the day: the room the lesson was published with
    publishedLesson: { findMany: jest.fn(async () => [{ masterLessonId: 'old', roomId: 'room-A' }]) },
  };

  const operationOf = async (kind: (typeof KINDS)[number]) => {
    const result = await settlePendingRemovals(tx as never, window as never, segments);
    const operation = result.lostDayOperations.find((item) => item.calendarLessonId === rows[KINDS.indexOf(kind)]!.id);
    return { operation, all: result.lostDayOperations };
  };

  it('says each of the nine things a row carries, on the row that carries it and on no other', async () => {
    const { all } = await operationOf('substitute');
    expect(all).toHaveLength(9);
    const flagsOf = (item: (typeof all)[number]) =>
      (['substitute', 'note', 'lessonLog', 'roomChanged', 'pupilMove', 'absenceCover', 'coverRequest', 'dayMoved'] as const).filter((flag) => item[flag]);
    const byKind = Object.fromEntries(KINDS.map((kind) => [kind, flagsOf(all.find((item) => item.calendarLessonId === rows[KINDS.indexOf(kind)]!.id)!)]));
    expect(byKind).toEqual({
      substitute: ['substitute'],
      note: ['note'],
      lessonLogNote: ['lessonLog'], // a note to the vikarie counts as the lesson's log
      lessonLog: ['lessonLog'],
      room: ['roomChanged'], // judged against the room of the publication that was valid on the day
      pupilMove: ['pupilMove'],
      absenceCover: ['absenceCover'],
      coverRequest: ['coverRequest'],
      dayMoved: ['dayMoved'], // a klasslärare's moved lesson goes with the row (g551 patch 03)
    });
  });

  it('judges a room against the snapshot: the room the lesson was published with is no change', async () => {
    const { operation } = await operationOf('room');
    expect(operation?.roomChanged).toBe(true);
    const { all } = await operationOf('substitute');
    expect(all.find((item) => item.calendarLessonId === rows[0]!.id)?.roomChanged).toBe(false);
  });
});
