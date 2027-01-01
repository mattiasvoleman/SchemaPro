import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import * as holds from '../calendar/hold-lesson-rows';
import * as propagate from '../calendar/propagate-template';
import { zonedTimeToUtc } from '../common/utils/time';
import { carryDraft, type DraftWindow } from './draft-publish';
import * as published from './published-grundschema';
import * as templates from './published-templates';
import * as bands from './split-band';

/*
 * WHAT A PUBLICATION IN UTKAST GIVES THE NOTICES (teacher-notices.ts): who had each lesson in the published periods that do not lie behind, which lessons come to weeks
 * that did not hold them, and the lessons deleted from the tray whose rows it takes.
 */

const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
const at = (date: string, hhmm: string) => zonedTimeToUtc(date, hhmm, 'Europe/Stockholm');
const master = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  academicYearId: 'year',
  subjectId: 'subject',
  studentGroupId: 'class',
  teacherId: 'teacher',
  coTeacherId: null,
  roomId: 'room',
  dayOfWeek: 2,
  startTime: time('08:00'),
  endTime: time('09:00'),
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isParked: false,
  isLocked: false,
  isGenerated: false,
  splitOfId: null,
  extraGroups: [],
  participants: [],
  subject: { id: 'subject', name: 'Matematik' },
  studentGroup: { id: 'class', name: '7A' },
  ...over,
});
const snapshotOf = (id: string, over: Record<string, unknown> = {}) => ({ ...master(id, over), masterLessonId: id, extraGroupIds: [], studentIds: [] });

const WHOLE_YEAR = [{ id: 'all', publishedAt: new Date('2026-08-01T00:00:00.000Z'), validFrom: '2026-08-17', validTo: '2027-06-11' }];
const TWO_PERIODS = [
  { id: 'autumn', publishedAt: new Date('2026-07-01T00:00:00.000Z'), validFrom: '2026-08-17', validTo: '2026-10-31' },
  { id: 'rest', publishedAt: new Date('2026-08-01T00:00:00.000Z'), validFrom: '2026-11-01', validTo: '2027-06-11' },
];

/** A row the database recorded when its lesson was deleted, with who stands on it. */
interface Recorded {
  id: string;
  masterLessonId: string;
  date: string;
  startsAt: Date;
  endsAt: Date;
  movedFromDate?: string;
  movedFromStart?: Date;
  movedFromEnd?: Date;
  subjectId: string;
  extraGroupIds?: string[];
  pupilIds?: string[];
  teachers: string[];
}

function school(snapshots: Record<string, Array<ReturnType<typeof snapshotOf>>>, recorded: Recorded[] = []) {
  const tx = createTxMock();
  tx['publishedLesson']!['findMany']!.mockImplementation(async ({ where }: { where: { publicationId?: string; masterLessonId?: { in: string[] } } }) => {
    const rows = where.publicationId ? (snapshots[where.publicationId] ?? []) : Object.values(snapshots).flat();
    return where.masterLessonId ? rows.filter((row) => where.masterLessonId!.in.includes(row.masterLessonId)) : rows;
  });
  tx['publicationPendingRemoval']!['deleteMany']!.mockResolvedValue({ count: 0 });
  tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
    const sql = (query.strings ?? []).join('?');
    const asked = () => recorded.filter((row) => (query.values![0] as string[]).includes(row.id));
    if (/FROM "PublicationPendingRemovals"/.test(sql)) return recorded.map(({ id, masterLessonId }) => ({ id, masterLessonId }));
    if (/"CalendarLessonGroups"/.test(sql)) {
      return asked().map(({ teachers: _teachers, masterLessonId: _master, ...row }) => ({
        ...row,
        studentGroupId: 'class',
        status: 'SCHEDULED',
        roomId: null,
        noted: false,
        extraGroupIds: row.extraGroupIds ?? [],
        pupilIds: row.pupilIds ?? [],
        substitute: false,
        attended: false,
        logged: false,
      }));
    }
    if (/SELECT "calendarLessonId" AS "id", "teacherId"/.test(sql)) return asked().flatMap((row) => row.teachers.map((teacherId) => ({ id: row.id, teacherId })));
    if (/FROM "LessonPupilMoves"/.test(sql)) return recorded.map(({ id }) => ({ id, pupilMove: false, absenceCover: false, coverRequest: false, dayMoved: false }));
    if (/DELETE FROM "CalendarLessons" c/.test(sql)) return (query.values![0] as string[]).map((id) => ({ id }));
    return [];
  });
  return tx;
}

const window = (masters: unknown[]): DraftWindow => ({
  schoolId: 'school',
  academicYearId: 'year',
  timezone: 'Europe/Stockholm',
  validFrom: '2026-08-17',
  validTo: '2027-06-11',
  masters: masters as never,
  now: new Date('2026-09-01T06:00:00.000Z'),
});

describe('carryDraft: what the teachers’ notices are given', () => {
  beforeEach(() => {
    jest.spyOn(published, 'snapshotRanges').mockResolvedValue(WHOLE_YEAR);
    jest.spyOn(holds, 'holdRowsForCarry').mockResolvedValue(undefined as never);
    jest.spyOn(holds, 'readRowsAhead').mockResolvedValue(new Map());
    jest.spyOn(templates, 'originTemplates').mockResolvedValue(new Map());
    jest.spyOn(bands, 'takeBackHalfRows').mockResolvedValue(new Map([['half', 1]]));
    jest.spyOn(propagate, 'propagateTemplateChange').mockResolvedValue({ moved: 0, removed: 0, cancelled: 0, movedIds: [], lostDayOperations: [], leftOpen: 0 });
  });
  afterEach(() => jest.restoreAllMocks());

  const run = (tx: ReturnType<typeof createTxMock>, masters: unknown[]) => carryDraft(tx as unknown as PrismaClient, window(masters));
  const had = (carry: Awaited<ReturnType<typeof run>>, lessonId: string) => [...(carry.taughtBefore.get(lessonId) ?? [])].sort();

  it('names, of a lesson that went, the teachers it had in every period that does not lie behind', async () => {
    jest.spyOn(published, 'snapshotRanges').mockResolvedValue(TWO_PERIODS);
    const tx = school({
      autumn: [snapshotOf('gone', { teacherId: 'a', coTeacherId: 'helper' }), snapshotOf('kept')],
      rest: [snapshotOf('gone', { teacherId: 'b' }), snapshotOf('kept')],
    });

    const carry = await run(tx, [master('kept')]);

    expect(had(carry, 'gone')).toEqual(['a', 'b', 'helper']);
  });

  it('names nobody for a lesson that stood on the tray, or whose weeks had ended', async () => {
    const tx = school({
      all: [snapshotOf('tray', { isParked: true, teacherId: 'p' }), snapshotOf('ended', { endDate: day('2026-08-25'), teacherId: 'e' })],
    });

    const carry = await run(tx, []);

    expect(had(carry, 'tray')).toEqual([]);
    expect(had(carry, 'ended')).toEqual([]);
  });

  it('gives the teachers of a half that is taken back to the lesson that takes it', async () => {
    const tx = school({ all: [snapshotOf('whole'), snapshotOf('half', { splitOfId: 'whole', dayOfWeek: 4, teacherId: 'other' })] });

    const carry = await run(tx, [master('whole')]);

    expect(had(carry, 'whole')).toEqual(['other', 'teacher']);
  });

  it('says a lesson comes to new weeks when none held its teaching: not one made again as it was, nor one on the tray', async () => {
    const tx = school({ all: [snapshotOf('kept'), snapshotOf('old', { subjectId: 'music', dayOfWeek: 3 })] });

    const carry = await run(tx, [
      master('kept'),
      master('again', { subjectId: 'music', dayOfWeek: 3 }),
      master('added', { subjectId: 'art', dayOfWeek: 4 }),
      master('parked', { subjectId: 'wood', isParked: true }),
    ]);

    expect([...carry.newToWeeks]).toEqual(['added']);
  });

  it('says a lesson made again with other weeks comes to new ones', async () => {
    const tx = school({ all: [snapshotOf('old', { endDate: day('2026-12-18') })] });

    const carry = await run(tx, [master('longer')]);

    expect([...carry.newToWeeks]).toEqual(['longer']);
  });

  it('says nothing is new to the weeks in a year’s first publication', async () => {
    jest.spyOn(published, 'snapshotRanges').mockResolvedValue([]);

    const carry = await run(school({}), [master('first')]);

    expect([...carry.newToWeeks]).toEqual([]);
  });

  it('says, of a lesson deleted from the tray, the place its rows were laid for and who stands on them, and nothing of another that went', async () => {
    const tx = school(
      { all: [snapshotOf('kept'), snapshotOf('tray', { isParked: true, subjectId: 'art' }), snapshotOf('deleted', { subjectId: 'music' })] },
      [
        {
          id: 'row-1',
          masterLessonId: 'tray',
          date: '2026-09-08',
          startsAt: at('2026-09-08', '10:15'),
          endsAt: at('2026-09-08', '11:00'),
          movedFromDate: '2026-09-07',
          movedFromStart: at('2026-09-07', '13:00'),
          movedFromEnd: at('2026-09-07', '13:45'),
          subjectId: 'art',
          extraGroupIds: ['joined'],
          pupilIds: ['kim'],
          teachers: ['t1'],
        },
        { id: 'row-2', masterLessonId: 'tray', date: '2026-09-15', startsAt: at('2026-09-15', '10:15'), endsAt: at('2026-09-15', '11:00'), subjectId: 'art', teachers: ['t2', 't1'] },
        { id: 'row-3', masterLessonId: 'deleted', date: '2026-09-09', startsAt: at('2026-09-09', '08:00'), endsAt: at('2026-09-09', '09:00'), subjectId: 'music', teachers: ['d'] },
      ],
    );

    const carry = await run(tx, [master('kept')]);

    expect(carry.removed).toBe(3);
    expect(carry.takenFromTray).toEqual([
      {
        lesson: expect.objectContaining({
          id: 'tray',
          subjectId: 'art',
          studentGroupId: 'class',
          extraGroupIds: ['joined'],
          studentIds: ['kim'],
          dayOfWeek: 1,
          startTime: time('13:00'),
          endTime: time('13:45'),
          isParked: false,
        }),
        teacherIds: ['t1', 't2'],
      },
    ]);
  });
});
