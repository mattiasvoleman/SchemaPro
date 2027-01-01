import { ConflictException, Logger } from '@nestjs/common';
import {
  createPrismaMock,
  createTxMock,
  testUser,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import { rawSql } from '../../test/utils/locking-read';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import type { CalendarService } from '../calendar/calendar.service';
import type { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import type { StaffingLoadService } from '../staffing/staffing-load.service';
import type { TimplanCoverageService } from '../timplan/timplan-coverage.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import {
  PUBLISH_GATES_REFUSED,
  PUBLISH_STALE,
  PUBLISH_WARNINGS_UNACKNOWLEDGED,
  PublicationsService,
} from './publications.service';
import * as movedClashes from './moved-clashes';
import * as parkedClashes from './parked-clashes';
import { DEFAULT_GATE_POLICY } from './publication-gates';
import * as teacherNotices from '../calendar/teacher-notices';

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const LESSON_ID = '55555555-5555-4555-8555-555555555555';
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const time = (h: number, m = 0) => new Date(Date.UTC(1970, 0, 1, h, m));

const RESULT = { created: 12, cancelled: 1, skipped: 3, fromDate: '2026-10-12', toDate: '2027-06-11' };

function lesson(overrides: Record<string, unknown> = {}) {
  return {
    id: LESSON_ID,
    subjectId: 'sub',
    studentGroupId: 'grp',
    teacherId: 'tea',
    coTeacherId: null,
    roomId: 'room',
    dayOfWeek: 1,
    startTime: time(8),
    endTime: time(9),
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isParked: false,
    extraGroups: [],
    participants: [],
    subject: { name: 'Matematik' },
    studentGroup: { name: '7B' },
    ...overrides,
  };
}

function storedRow(data: Record<string, unknown>) {
  return {
    id: 'pub-1',
    kind: data.kind,
    outcome: data.outcome,
    publishMode: data.publishMode,
    validFrom: data.validFrom,
    validTo: data.validTo,
    publishedAt: new Date('2026-10-12T08:00:00Z'),
    publishedByUserId: data.publishedByUserId ?? null,
    created: data.created ?? 0,
    cancelled: data.cancelled ?? 0,
    skipped: data.skipped ?? 0,
    moved: 0,
    removed: 0,
    adopted: 0,
    lessonCount: null,
    gates: data.gates,
    acknowledgedWarnings: data.acknowledgedWarnings ?? false,
  };
}

describe('PublicationsService (DIRECT)', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let service: PublicationsService;
  let calendar: { materialise: jest.Mock };
  let coverage: { scheduled: jest.Mock; planned: jest.Mock };
  let load: { load: jest.Mock };
  let notifications: { recipientsPerLesson: jest.Mock; notifyUsers: jest.Mock; childrenToName: jest.Mock };
  let versions: { snapshotInTransaction: jest.Mock };
  let realtime: { notifyMasterTimetableChanged: jest.Mock };

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-12T08:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
    tx = createTxMock();
    tx.academicYear.findUnique.mockResolvedValue({
      id: YEAR_ID,
      startDate: day('2026-08-17'),
      endDate: day('2027-06-11'),
      school: { timezone: 'Europe/Stockholm' },
    });
    tx.publicationSettings.findUnique.mockResolvedValue(null);
    tx.masterLesson.findMany.mockResolvedValue([lesson()]);
    tx.lunchSetting.findUnique.mockResolvedValue({ lunchEnabled: true });
    tx.staffingPolicy.findUnique.mockResolvedValue(null);
    tx.timetablePublication.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      storedRow(data),
    );
    calendar = { materialise: jest.fn().mockResolvedValue(RESULT) };
    coverage = {
      scheduled: jest.fn().mockResolvedValue({ groups: [] }),
      planned: jest.fn().mockResolvedValue({ verdicts: [] }),
    };
    load = { load: jest.fn() };
    notifications = { recipientsPerLesson: jest.fn(async (_tx: unknown, scopes: unknown[]) => scopes.map(() => [])), notifyUsers: jest.fn(), childrenToName: jest.fn().mockResolvedValue(new Map()) };
    versions = { snapshotInTransaction: jest.fn().mockResolvedValue({ id: 'version-1' }) };
    realtime = { notifyMasterTimetableChanged: jest.fn() };
    prisma = createPrismaMock(tx);
    service = new PublicationsService(
      prisma as unknown as PrismaService,
      calendar as unknown as CalendarService,
      coverage as unknown as TimplanCoverageService,
      load as unknown as StaffingLoadService,
      notifications as unknown as NotificationsService,
      realtime as unknown as RealtimeService,
      versions as unknown as ScheduleVersionsService,
    );
  });

  afterEach(() => jest.useRealTimers());

  const created = () => tx.timetablePublication.create.mock.calls.map(([arg]) => arg.data);

  it('a DRAFT publish tells each changed lesson’s roster once — its classes, groups and named pupils — with the first lesson that reaches them', async () => {
    notifications.recipientsPerLesson.mockResolvedValueOnce([['ada', 'ada-guardian'], ['ada', 'ada-guardian', 'eli']]);
    const first = lesson({ id: 'm1', extraGroups: [{ studentGroupId: 'Ma7' }] });
    const second = lesson({ id: 'm2', studentGroupId: '8B', participants: [{ studentId: 'eli' }], subject: { name: 'Bild' } });
    const tell = (service as unknown as { tellClasses: (...args: unknown[]) => Promise<void> }).tellClasses.bind(service);
    await tell(tx, SCHOOL_ID, [first, second], ['m1', 'm2', 'gone']);
    // One read for all the changed lessons, a scope each in the order they are told.
    expect(notifications.recipientsPerLesson.mock.calls.map(([, scopes]) => scopes)).toEqual([
      [
        { subjectId: 'sub', groupIds: ['grp', 'Ma7'], participantIds: [] },
        { subjectId: 'sub', groupIds: ['8B'], participantIds: ['eli'] },
      ],
    ]);
    expect(notifications.notifyUsers.mock.calls.map(([, options]) => [options.userIds, options.meta.subjectName])).toEqual([
      [['ada', 'ada-guardian'], 'Matematik'],
      [['eli'], 'Bild'],
    ]);
  });

  it('tells the teachers of a changed lesson, those it had and those it has, from the publication’s first day, and says who publishes', async () => {
    const teachers = jest.spyOn(teacherNotices, 'tellTeachers').mockResolvedValue(undefined);
    const tell = (service as unknown as { tellClasses: (...args: unknown[]) => Promise<void> }).tellClasses.bind(service);
    const now = lesson({ id: 'm1', teacherId: 'new', coTeacherId: 'second' });

    await tell(tx, SCHOOL_ID, [now], ['m1'], undefined, [lesson({ id: 'm1', teacherId: 'old' })], { from: '2026-10-19', to: '2026-12-18' }, 'me');

    expect(teachers).toHaveBeenCalledWith(tx, notifications, {
      schoolId: SCHOOL_ID,
      actorId: 'me',
      from: '2026-10-19',
      changes: [{ lessonId: 'm1', teacherIds: ['old', null, 'new', 'second'], subjectId: 'sub', dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }],
    });
    teachers.mockRestore();
  });

  it('tells the teachers of every period the lesson was published in, of one that stays and of one that went', async () => {
    const teachers = jest.spyOn(teacherNotices, 'tellTeachers').mockResolvedValue(undefined);
    const tell = (service as unknown as { tellClasses: (...args: unknown[]) => Promise<void> }).tellClasses.bind(service);
    const now = lesson({ id: 'm1', teacherId: 'b' });
    const went = lesson({ id: 'm2', teacherId: 'b', dayOfWeek: 2 });
    const asLaid = (master: ReturnType<typeof lesson>) => ({ ...master, extraGroupIds: [], studentIds: [] });
    // Both were A's in the first period and are B's in the last, which is the one publishedBefore holds.
    const taughtBefore = new Map([['m1', new Set(['a', 'b'])], ['m2', new Set(['a', 'b'])]]);

    await tell(tx, SCHOOL_ID, [now], ['m1'], undefined, [asLaid(now), asLaid(went)], { from: '2026-10-19', to: '2026-12-18' }, 'me', { taughtBefore, newToWeeks: new Set() });

    const changes = teachers.mock.calls[0]![2].changes;
    expect(changes.map((change) => [change.lessonId, [...new Set(change.teacherIds.filter((id) => id !== null))].sort()])).toEqual([
      ['m1', ['a', 'b']],
      ['m2', ['a', 'b']],
    ]);
    teachers.mockRestore();
  });

  it('tells the teachers, and no family, of a lesson a published year has not had before', async () => {
    const teachers = jest.spyOn(teacherNotices, 'tellTeachers').mockResolvedValue(undefined);
    const tell = (service as unknown as { tellClasses: (...args: unknown[]) => Promise<void> }).tellClasses.bind(service);
    const kept = lesson({ id: 'm1' });
    const added = lesson({ id: 'new', teacherId: 'd', coTeacherId: 'e', dayOfWeek: 2 });
    // Laid before outside the periods this publication covers: no news.
    const old = lesson({ id: 'old', teacherId: 'f', dayOfWeek: 3 });
    const published = [{ ...kept, extraGroupIds: [], studentIds: [] }];

    await tell(tx, SCHOOL_ID, [kept, added, old], [], undefined, published, { from: '2026-10-19', to: '2026-12-18' }, 'me', { taughtBefore: new Map(), newToWeeks: new Set(['new']) });

    expect(teachers.mock.calls[0]![2].changes.map((change) => [change.lessonId, change.teacherIds])).toEqual([['new', ['d', 'e']]]);
    expect(notifications.notifyUsers).not.toHaveBeenCalled();
    teachers.mockRestore();
  });

  it('tells the families and the teachers of a lesson deleted from the tray, whose rows the publication took', async () => {
    const teachers = jest.spyOn(teacherNotices, 'tellTeachers').mockResolvedValue(undefined);
    notifications.recipientsPerLesson.mockResolvedValueOnce([['ada', 'ada-guardian']]);
    tx.subject.findMany.mockResolvedValue([{ id: 'art', name: 'Bild' }]);
    const tell = (service as unknown as { tellClasses: (...args: unknown[]) => Promise<void> }).tellClasses.bind(service);
    const kept = lesson({ id: 'm1' });
    const taken = lesson({ id: 'tray', subjectId: 'art', teacherId: null, dayOfWeek: 1, startTime: time(13), endTime: time(13, 45), extraGroupIds: ['Ma7'], studentIds: ['eli'] });
    // Published on the tray and gone from the draft: neither of the two lists of rearranged-lessons.ts.
    const published = [{ ...kept, extraGroupIds: [], studentIds: [] }, { ...taken, teacherId: 'p', isParked: true }];

    await tell(tx, SCHOOL_ID, [kept], [], undefined, published, { from: '2026-10-19', to: '2026-12-18' }, 'me', {
      taughtBefore: new Map(),
      newToWeeks: new Set(),
      takenFromTray: [{ lesson: taken, teacherIds: ['t1', 't2'] }],
    });

    expect(notifications.recipientsPerLesson.mock.calls[0]![1]).toEqual([{ subjectId: 'art', groupIds: ['grp', 'Ma7'], participantIds: ['eli'] }]);
    expect(notifications.notifyUsers.mock.calls.map(([, options]) => [options.userIds, options.meta])).toEqual([
      [['ada', 'ada-guardian'], { subjectName: 'Bild', dayOfWeek: 1, startTime: '13:00', endTime: '13:45' }],
    ]);
    expect(teachers.mock.calls[0]![2].changes).toEqual([
      { lessonId: 'tray', teacherIds: ['t1', 't2', null, null], subjectId: 'art', dayOfWeek: 1, startTime: '13:00', endTime: '13:45' },
    ]);
    teachers.mockRestore();
  });

  it('tells whoever was taken off a pass that a lesson made again took over, and nobody else of it for that', async () => {
    const teachers = jest.spyOn(teacherNotices, 'tellTeachers').mockResolvedValue(undefined);
    const tell = (service as unknown as { tellClasses: (...args: unknown[]) => Promise<void> }).tellClasses.bind(service);
    const again = lesson({ id: 'new', teacherId: 'b' });

    await tell(tx, SCHOOL_ID, [again], [], undefined, [{ ...again, extraGroupIds: [], studentIds: [] }], { from: '2026-10-19', to: '2026-12-18' }, 'me', {
      taughtBefore: new Map(),
      newToWeeks: new Set(),
      takenFromTray: [],
      exchanged: [{ lessonId: 'new', teacherIds: ['a'] }],
    });

    expect(teachers.mock.calls[0]![2].changes).toEqual([
      { lessonId: 'new', teacherIds: ['a', null, null], subjectId: 'sub', dayOfWeek: 1, startTime: '08:00', endTime: '09:00' },
    ]);
    expect(notifications.notifyUsers).not.toHaveBeenCalled();
    teachers.mockRestore();
  });

  it('tells a lesson whose audience changed to those it had and those it has, and reads every changed lesson’s recipients at once, each lesson’s own', async () => {
    notifications.recipientsPerLesson.mockResolvedValueOnce([['ada', 'bo'], ['bo', 'cai'], ['cai', 'dan']]);
    const first = lesson({ id: 'm1' });
    const second = lesson({ id: 'm2', studentGroupId: '8B', subject: { name: 'Bild' } });
    const tell = (service as unknown as { tellClasses: (...args: unknown[]) => Promise<void> }).tellClasses.bind(service);
    await tell(tx, SCHOOL_ID, [first, second], ['m1', 'm2'], new Map([['m1', { groupIds: ['old-class'], studentIds: ['eli'] }]]));
    expect(notifications.recipientsPerLesson).toHaveBeenCalledTimes(1);
    expect(notifications.recipientsPerLesson.mock.calls[0]![1]).toEqual([
      { subjectId: 'sub', groupIds: ['grp', 'old-class'], participantIds: ['eli'] },
      { subjectId: 'sub', groupIds: ['grp'], participantIds: [] },
      { subjectId: 'sub', groupIds: ['8B'], participantIds: [] },
    ]);
    expect(notifications.notifyUsers.mock.calls.map(([, options]) => [options.userIds, options.meta.subjectName])).toEqual([
      [['ada', 'bo', 'cai'], 'Matematik'],
      [['dan'], 'Bild'],
    ]);
  });

  it('names a guardian’s children by everything the publication reaches them with, not by the one lesson its notice names', async () => {
    notifications.recipientsPerLesson.mockResolvedValueOnce([['ada', 'g'], ['eli', 'g']]);
    const children = new Map([['g', [{ id: 'ada', name: 'Ada' }, { id: 'eli', name: 'Eli' }]]]);
    notifications.childrenToName.mockResolvedValueOnce(children);
    const tell = (service as unknown as { tellClasses: (...args: unknown[]) => Promise<void> }).tellClasses.bind(service);
    await tell(tx, SCHOOL_ID, [lesson({ id: 'm1' }), lesson({ id: 'm2', studentGroupId: '8B', subject: { name: 'Bild' } })], ['m1', 'm2']);
    // Asked once, of everybody either lesson reaches, before the first notice is written.
    expect(notifications.childrenToName.mock.calls).toEqual([[tx, ['ada', 'g', 'eli']]]);
    expect(notifications.notifyUsers.mock.calls.map(([, options]) => [options.userIds, options.children])).toEqual([
      [['ada', 'g'], children],
      [['eli'], children],
    ]);
  });

  it('tells those whose week changed when a lesson vanished under its id: once each, of the new lesson where there is one and of the old where there is only that (g561 L-4)', async () => {
    const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
    // Published: a lesson of 7A on Monday (made again on Tuesday under a new id), one of 8B (removed), and one of 9C made again just as it was.
    const published = (id: string, studentGroupId: string, dayOfWeek: number, subjectId = 'sub') => ({
      id,
      subjectId,
      studentGroupId,
      extraGroupIds: [],
      studentIds: [],
      teacherId: 'tea',
      roomId: 'room',
      dayOfWeek,
      startTime: time('08:00'),
      endTime: time('09:00'),
      recurrence: 'ALL_WEEKS',
      startDate: null,
      endDate: null,
      isParked: false,
    });
    const again = (id: string, studentGroupId: string, dayOfWeek: number) =>
      lesson({ id, studentGroupId, dayOfWeek, startTime: time('08:00'), endTime: time('09:00'), recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isParked: false });
    // One read of the rosters for all that is left: 7A's new lesson first, then what only went (7A's old one, and 8B's).
    const recipientsPerLesson = jest.fn(async () => [['ada', 'ada-guardian'], ['ada', 'ada-guardian'], ['eli', 'ada']]);
    notifications.recipientsPerLesson = recipientsPerLesson;
    tx.subject.findMany.mockResolvedValue([{ id: 'gone-subject', name: 'Slöjd' }]);
    const tell = (service as unknown as { tellClasses: (...args: unknown[]) => Promise<void> }).tellClasses.bind(service);
    await tell(tx, SCHOOL_ID, [again('new-7a', '7a', 2), again('new-9c', '9c', 3)], [], undefined, [published('old-7a', '7a', 1), published('old-8b', '8b', 4, 'gone-subject'), published('old-9c', '9c', 3)]);

    expect(recipientsPerLesson).toHaveBeenCalledTimes(1);
    expect(recipientsPerLesson.mock.calls[0]).toEqual([tx, [
      { subjectId: 'sub', groupIds: ['7a'], participantIds: [] },
      { subjectId: 'sub', groupIds: ['7a'], participantIds: [] },
      { subjectId: 'gone-subject', groupIds: ['8b'], participantIds: [] },
    ]]);
    // The names are read for everybody these lessons reach too, not only those of the changed ones (N3).
    expect(notifications.childrenToName.mock.calls).toEqual([[tx, ['ada', 'ada-guardian', 'eli']]]);
    expect(notifications.notifyUsers.mock.calls.map(([, options]) => [options.userIds, options.meta.subjectName, options.meta.dayOfWeek])).toEqual([
      [['ada', 'ada-guardian'], 'Matematik', 2],
      [['eli'], 'Slöjd', 4],
    ]);
  });

  it('publishes the window the old route would, and logs it with its validity', async () => {
    const outcome = await service.publish({ academicYearId: YEAR_ID }, testUser());
    expect(calendar.materialise).toHaveBeenCalledWith(tx, SCHOOL_ID, {
      academicYearId: YEAR_ID,
      fromDate: '2026-10-12',
      toDate: '2027-06-11',
    });
    expect(outcome.result).toEqual(RESULT);
    expect(created()).toEqual([
      expect.objectContaining({
        kind: 'PUBLISH',
        outcome: 'PUBLISHED',
        publishMode: 'DIRECT',
        validFrom: day('2026-10-12'),
        validTo: day('2027-06-11'),
        created: 12,
        cancelled: 1,
        skipped: 3,
        acknowledgedWarnings: false,
      }),
    ]);
    expect(outcome.publication.validFrom).toBe('2026-10-12');
  });

  /*
   * EN VERSION VID VARJE PUBLICERING (E9): the grundschema as it was published is kept as a version, named by the window the publication is valid for,
   * in the publication's own transaction: a publication that is refused, or asks for "Publicera ändå", leaves none, and one that stands leaves one.
   */
  describe('the version a publication leaves (E9)', () => {
    it('saves one, named by the window as the log gives it, in the publication\'s own transaction and for its own year', async () => {
      await service.publish({ academicYearId: YEAR_ID }, testUser());
      expect(versions.snapshotInTransaction).toHaveBeenCalledTimes(1);
      expect(versions.snapshotInTransaction).toHaveBeenCalledWith(tx, YEAR_ID, 'Publicering 2026-10-12–2027-06-11', expect.objectContaining({ schoolId: SCHOOL_ID }));
      // After the log row, in the same transaction: a version without a publication, or a publication without its version, cannot be left.
      expect(tx.timetablePublication.create.mock.invocationCallOrder[0]).toBeLessThan(versions.snapshotInTransaction.mock.invocationCallOrder[0]!);
    });

    it('names a publication by the window it was given, not the window of the year', async () => {
      calendar.materialise.mockResolvedValue({ ...RESULT, fromDate: '2026-11-02', toDate: '2026-12-18' });
      await service.publish({ academicYearId: YEAR_ID, validFrom: '2026-11-02', validTo: '2026-12-18' }, testUser());
      expect(versions.snapshotInTransaction).toHaveBeenCalledWith(tx, YEAR_ID, 'Publicering 2026-11-02–2026-12-18', expect.anything());
    });

    it('names a window of one day as that day, not as the day twice (g520 L-6)', async () => {
      calendar.materialise.mockResolvedValue({ ...RESULT, fromDate: '2026-12-01', toDate: '2026-12-01' });
      await service.publish({ academicYearId: YEAR_ID, validFrom: '2026-12-01', validTo: '2026-12-01' }, testUser());
      expect(versions.snapshotInTransaction).toHaveBeenCalledWith(tx, YEAR_ID, 'Publicering 2026-12-01', expect.anything());
    });

    it('tells the administrators, and only they, that a publication in Direkt left a version: the Versioner of a colleague reads the list again (g520 L-7)', async () => {
      await service.publish({ academicYearId: YEAR_ID }, testUser());
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { draft: true });
    });

    it('tells nobody when the publication is refused: no version was left', async () => {
      tx.masterLesson.findMany.mockResolvedValue([lesson({ roomId: null })]);
      await service.publish({ academicYearId: YEAR_ID }, testUser()).catch(() => undefined);
      expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
    });

    it('saves none for a publication that asks for "Publicera ändå" or is refused: nothing was published', async () => {
      tx.masterLesson.findMany.mockResolvedValue([lesson({ roomId: null })]);
      await service.publish({ academicYearId: YEAR_ID }, testUser()).catch(() => undefined);
      tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateMissingRoom: 'REFUSE' });
      await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser()).catch(() => undefined);
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    });

    it('saves none when the preview only asks what would happen', async () => {
      await service.preview({ academicYearId: YEAR_ID }, testUser());
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    });

    it('fails the publication, and so logs none that stands, when the version cannot be saved', async () => {
      versions.snapshotInTransaction.mockRejectedValue(new Error('the version was not saved'));
      await expect(service.publish({ academicYearId: YEAR_ID }, testUser())).rejects.toThrow('the version was not saved');
    });
  });

  it('takes the publication lock shared before it reads anything, so that an activity settling after its commit waits for it', async () => {
    await service.publish({ academicYearId: YEAR_ID }, testUser());
    const sql = tx.$queryRaw.mock.calls.map(([query]) => String((query as { sql?: string }).sql));
    expect(sql.filter((text) => text.includes('enter_grundschema_write'))).toHaveLength(1);
    expect(sql.some((text) => text.includes('enter_publication'))).toBe(false);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.masterLesson.findMany.mock.invocationCallOrder[0]);
  });

  describe('a mode switch while the publication waits for the publication lock (g560b L-6): the lock answers the mode, and it stands over what was read before it', () => {
    const locksAnswer = (mode: 'DIRECT' | 'DRAFT') =>
      tx.$queryRaw.mockImplementation(async (query: unknown) => {
        const text = String((query as { sql?: string }).sql);
        if (text.includes('pg_try_advisory_xact_lock')) return [{ got: true }];
        return text.includes('enter_grundschema_write') || text.includes('enter_publication') ? [{ mode }] : [];
      });
    const nothingWritten = () => {
      expect(calendar.materialise).not.toHaveBeenCalled();
      expect(tx.timetablePublication.create).not.toHaveBeenCalled();
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    };

    it('a publication in Direkt into a school that went over to Utkast lays nothing and asks for a new preview, and so does the preview', async () => {
      locksAnswer('DRAFT');
      await expect(service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_STALE' } });
      await expect(service.preview({ academicYearId: YEAR_ID }, testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_STALE' } });
      nothingWritten();
    });

    it('a publication of a draft into a school that went back to Direkt carries nothing', async () => {
      tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DRAFT' });
      locksAnswer('DIRECT');
      await expect(service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_STALE' } });
      expect(tx.publicationPendingRemoval.findMany).not.toHaveBeenCalled();
      nothingWritten();
    });

    it('the old route into a school that went over to Utkast is answered as a draft school is, and lays nothing', async () => {
      locksAnswer('DRAFT');
      await expect(service.legacyPublish({ academicYearId: YEAR_ID }, testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_MODE_DRAFT' } });
      nothingWritten();
    });
  });

  describe('the time a publication gets (E9, beslutet 2026-12-06: 240 s in Utkast, where carryDraft moves the published rows lesson by lesson)', () => {
    const times = () => prisma.withRls.mock.calls.map((call) => (call[2] as { timeoutMs?: number } | undefined)?.timeoutMs).filter((ms) => ms !== undefined);

    it.each<['DRAFT' | 'DIRECT' | null, number]>([
      ['DRAFT', 240_000],
      ['DIRECT', 120_000],
      [null, 120_000],
    ])('gives the dry run and the publication of a school in %s %i ms', async (mode, ms) => {
      tx.publicationSettings.findUnique.mockResolvedValue(mode === null ? null : { publishMode: mode });
      await service.preview({ academicYearId: YEAR_ID }, testUser()).catch(() => undefined);
      await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser()).catch(() => undefined);
      expect(times()).toEqual([ms, ms]);
    });
  });

  describe('one publication of a läsår at a time (g560 M-3)', () => {
    const claims = () =>
      tx.$queryRaw.mock.calls
        .map(([query], index) => ({ text: String((query as { sql?: string }).sql), values: (query as { values?: unknown[] }).values, order: tx.$queryRaw.mock.invocationCallOrder[index]! }))
        .filter((call) => call.text.includes('pg_try_advisory_xact_lock'));
    const heldByAnother = () =>
      tx.$queryRaw.mockImplementation(async (query: unknown) => (String((query as { sql?: string }).sql).includes('pg_try_advisory_xact_lock') ? [{ got: false }] : []));

    it('claims the läsår before anything the publication decides by is read, so whoever gets it reads what the one before it committed', async () => {
      await service.publish({ academicYearId: YEAR_ID }, testUser());
      expect(claims()).toHaveLength(1);
      expect(claims()[0]!.values).toEqual([SCHOOL_ID, YEAR_ID]);
      expect(claims()[0]!.order).toBeLessThan(tx.publicationSettings.findUnique.mock.invocationCallOrder.at(-1)!);
      expect(claims()[0]!.order).toBeLessThan(tx.masterLesson.findMany.mock.invocationCallOrder[0]!);
    });

    it('lays nothing and logs nothing when another publication of the läsår is open', async () => {
      heldByAnother();
      await expect(service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_IN_PROGRESS' } });
      expect(calendar.materialise).not.toHaveBeenCalled();
      expect(tx.timetablePublication.create).not.toHaveBeenCalled();
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    });

    it('claims it on the old route before the gates read anything too, when the school has set a check to REFUSE (the gates read the masters and the publications)', async () => {
      tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateParked: 'REFUSE' });
      await service.legacyPublish({ academicYearId: YEAR_ID }, testUser());
      expect(claims()).toHaveLength(1);
      // The gates were asked: they read the masters and the publications already made.
      expect(tx.masterLesson.findMany).toHaveBeenCalled();
      expect(tx.timetablePublication.findMany).toHaveBeenCalled();
      expect(claims()[0]!.order).toBeLessThan(tx.masterLesson.findMany.mock.invocationCallOrder[0]!);
      expect(claims()[0]!.order).toBeLessThan(tx.timetablePublication.findMany.mock.invocationCallOrder[0]!);
    });

    it('asks no such thing for the preview: it writes nothing that stays, and it answers while a publication is open', async () => {
      heldByAnother();
      await expect(service.preview({ academicYearId: YEAR_ID }, testUser())).resolves.toMatchObject({ academicYearId: YEAR_ID });
      expect(claims()).toHaveLength(0);
    });

    it('claims it on the old route too, after the grundschema lock, and lays nothing when it is taken', async () => {
      await service.legacyPublish({ academicYearId: YEAR_ID }, testUser());
      expect(claims()).toHaveLength(1);
      expect(String((tx.$queryRaw.mock.calls[0]![0] as { sql?: string }).sql)).toContain('enter_grundschema_write');
      (calendar.materialise as jest.Mock).mockClear();
      tx.timetablePublication.create.mockClear();
      heldByAnother();
      await expect(service.legacyPublish({ academicYearId: YEAR_ID }, testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_IN_PROGRESS' } });
      expect(calendar.materialise).not.toHaveBeenCalled();
      expect(tx.timetablePublication.create).not.toHaveBeenCalled();
    });
  });

  it("starts a dateless publish on the school's today, which UTC has not reached at 00:30", async () => {
    // 00:30 on Monday 12 October in Stockholm (CEST), still Sunday 11 in UTC.
    jest.setSystemTime(new Date('2026-10-11T22:30:00Z'));
    const outcome = await service.publish({ academicYearId: YEAR_ID }, testUser());
    expect(calendar.materialise).toHaveBeenCalledWith(tx, SCHOOL_ID, {
      academicYearId: YEAR_ID,
      fromDate: '2026-10-12',
      toDate: '2027-06-11',
    });
    expect(created()).toEqual([expect.objectContaining({ kind: 'PUBLISH', validFrom: day('2026-10-12') })]);
    expect(outcome.publication.validFrom).toBe('2026-10-12');
  });

  it('asks for "Publicera ändå" when a check warns, and logs nothing until it is given', async () => {
    tx.masterLesson.findMany.mockResolvedValue([lesson({ roomId: null })]);
    const error = await service.publish({ academicYearId: YEAR_ID }, testUser()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: PUBLISH_WARNINGS_UNACKNOWLEDGED,
      params: { warnings: 'PUB_NO_ROOM' },
    });
    expect(created()).toEqual([]);

    const outcome = await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser());
    expect(outcome.gates.map((gate) => [gate.code, gate.severity])).toContainEqual(['PUB_NO_ROOM', 'WARN']);
    expect(created()[0]).toMatchObject({ outcome: 'PUBLISHED', acknowledgedWarnings: true });
  });

  it('refuses what the school set to REFUSE, logs the refusal, and says which check', async () => {
    tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateMissingRoom: 'REFUSE' });
    tx.masterLesson.findMany.mockResolvedValue([lesson({ roomId: null })]);
    const error = await service
      .publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser())
      .catch((e: unknown) => e);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: PUBLISH_GATES_REFUSED,
      params: { refused: 'PUB_NO_ROOM', publicationId: 'pub-1' },
    });
    expect(created()).toEqual([
      expect.objectContaining({ kind: 'PUBLISH', outcome: 'REFUSED', validFrom: day('2026-10-12') }),
    ]);
    expect(created()[0]).not.toHaveProperty('created');
  });

  it('says PUB_EXTRA_LESSONS of the weeks the publication covers, not of weeks before it', async () => {
    tx.masterLesson.findMany.mockResolvedValue([lesson(), lesson({ id: 'm2', dayOfWeek: 3, endDate: day('2026-12-18') })]);
    // The unstaffed check reads posts too: only the read of this check, which asks for the lessons a week, is answered.
    const post = { studentGroupId: 'grp', subjectId: 'sub', lessonsPerWeek: 1, recurrence: 'ALL_WEEKS', startDate: null, endDate: null };
    tx.teachingRequirement.findMany.mockImplementation((async ({ select }: { select: Record<string, unknown> }) => (select['lessonsPerWeek'] ? [post] : [])) as never);

    const spring = await service.preview({ academicYearId: YEAR_ID, validFrom: '2027-01-11' }, testUser());

    expect(spring.gates.map((gate) => gate.code)).not.toContain('PUB_EXTRA_LESSONS');
  });

  describe('the rows of lessons parked by hand (PUB_PARKED_CLASHES, parked-clashes.ts)', () => {
    let asked: jest.SpyInstance;
    const withParked = () => tx.masterLesson.findMany.mockResolvedValue([lesson(), lesson({ id: '66666666-6666-4666-8666-666666666666', isParked: true })]);
    const stopsOnClashes = () => tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateClashes: 'REFUSE' });
    const after = (mock: jest.Mock) => expect(asked.mock.invocationCallOrder[0]).toBeGreaterThan(mock.mock.invocationCallOrder[0]!);

    beforeEach(() => {
      asked = jest.spyOn(parkedClashes, 'parkedClashFinding').mockResolvedValue({ code: 'PUB_PARKED_CLASHES', count: 1, entries: [{ label: 'raden' }] });
    });
    afterEach(() => asked.mockRestore());

    it('asks nothing of a year with no lesson parked', async () => {
      const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
      expect(asked).not.toHaveBeenCalled();
      expect(preview.gates.map((gate) => gate.code)).not.toContain('PUB_PARKED_CLASHES');
    });

    it('asks the rows as the dry run has left them, inside the days of the publication, and follows the school’s choice for clashes', async () => {
      withParked();
      const warned = await service.preview({ academicYearId: YEAR_ID }, testUser());
      expect(warned.gates.find((gate) => gate.code === 'PUB_PARKED_CLASHES')).toMatchObject({ severity: 'WARN', count: 1, items: [{ label: 'raden' }] });
      after(calendar.materialise);
      expect(asked).toHaveBeenCalledWith(tx, expect.anything(), { schoolId: testUser().schoolId, academicYearId: YEAR_ID, from: '2026-10-12', to: '2027-06-11', now: new Date('2026-10-12T08:00:00Z') });

      stopsOnClashes();
      const refused = await service.preview({ academicYearId: YEAR_ID }, testUser());
      expect(refused.gates.find((gate) => gate.code === 'PUB_PARKED_CLASHES')).toMatchObject({ severity: 'REFUSE' });
      expect(refused.refused).toBe(true);
    });

    it('refuses the publication in a school that stops on clashes', async () => {
      withParked();
      stopsOnClashes();
      const error = await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser()).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: PUBLISH_GATES_REFUSED });
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    });

    it('is asked by the old route after it has written, which stops on it where the school does', async () => {
      withParked();
      stopsOnClashes();
      const error = await service.legacyPublish({ academicYearId: YEAR_ID }, testUser()).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: PUBLISH_GATES_REFUSED });
      after(calendar.materialise);
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
      expect(created().map((row) => [row.kind, row.outcome])).toEqual([['LEGACY_PUBLISH', 'REFUSED']]);
    });

    it('lets the old route through where the school only warns of clashes, and logs the finding where it asked the checks at all', async () => {
      withParked();
      // A REFUSE of another check: the old route asks the checks only in a school that stops on something.
      tx.publicationSettings.findUnique.mockResolvedValue({ ...DEFAULT_GATE_POLICY, publishMode: 'DIRECT', gateMissingRoom: 'REFUSE' });
      await expect(service.legacyPublish({ academicYearId: YEAR_ID }, testUser())).resolves.toEqual(RESULT);
      expect((created()[0]!.gates as Array<{ code: string; severity: string }>).find((gate) => gate.code === 'PUB_PARKED_CLASHES')).toMatchObject({ severity: 'WARN' });
    });
  });

  describe('the passes moved for their day (PUB_MOVED_CLASHES, moved-clashes.ts)', () => {
    let asked: jest.SpyInstance;
    const stopsOnClashes = () => tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateClashes: 'REFUSE' });
    const after = (mock: jest.Mock) => expect(asked.mock.invocationCallOrder[0]).toBeGreaterThan(mock.mock.invocationCallOrder[0]!);

    beforeEach(() => {
      asked = jest.spyOn(movedClashes, 'movedClashFinding').mockResolvedValue({ code: 'PUB_MOVED_CLASHES', count: 1, entries: [{ label: 'passet' }] });
    });
    afterEach(() => asked.mockRestore());

    it('asks them of every year, as the dry run has left the rows, inside the days of the publication, and follows the school’s choice for clashes', async () => {
      const warned = await service.preview({ academicYearId: YEAR_ID }, testUser());
      expect(warned.gates.find((gate) => gate.code === 'PUB_MOVED_CLASHES')).toMatchObject({ severity: 'WARN', count: 1, items: [{ label: 'passet' }] });
      after(calendar.materialise);
      expect(asked).toHaveBeenCalledWith(tx, expect.anything(), { schoolId: testUser().schoolId, academicYearId: YEAR_ID, from: '2026-10-12', to: '2027-06-11', now: new Date('2026-10-12T08:00:00Z') });

      stopsOnClashes();
      const refused = await service.preview({ academicYearId: YEAR_ID }, testUser());
      expect(refused.gates.find((gate) => gate.code === 'PUB_MOVED_CLASHES')).toMatchObject({ severity: 'REFUSE' });
      expect(refused.refused).toBe(true);
    });

    it('refuses the publication in a school that stops on clashes', async () => {
      stopsOnClashes();
      const error = await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser()).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: PUBLISH_GATES_REFUSED });
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    });

    it('is asked by the old route after it has written, which stops on it where the school does', async () => {
      stopsOnClashes();
      const error = await service.legacyPublish({ academicYearId: YEAR_ID }, testUser()).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: PUBLISH_GATES_REFUSED });
      after(calendar.materialise);
      expect(created().map((row) => [row.kind, row.outcome])).toEqual([['LEGACY_PUBLISH', 'REFUSED']]);
    });
  });

  describe('Bästa möjliga schema: PUB_DEVIATIONS', () => {
    const applied = new Date('2026-10-11T09:00:00.000Z');
    /** The apply's REGENERATE entry, whose `after` keeps the list the administrator accepted. */
    const accepted = () =>
      tx.scheduleChangeLog.findFirst.mockResolvedValue({
        action: 'REGENERATE',
        createdAt: applied,
        after: {
          source: 'CANDIDATE',
          deviations: [
            { category: 'DEVIATION', code: 'DEVIATION_ROOM_LOCK', params: { requirement: 'Matematik för 7B', lessons: 1, of: 2 }, message: 'm', resourceNames: [] },
          ],
          deviationsDigest: 'd'.repeat(64),
        },
      });

    it('reminds the publisher of what was accepted when the timetable was applied, as a warning that asks for "Publicera ändå"', async () => {
      accepted();
      const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
      expect(preview.gates.find((gate) => gate.code === 'PUB_DEVIATIONS')).toMatchObject({
        severity: 'WARN',
        count: 1,
        items: [{ label: 'Matematik för 7B: 1 av 2 lektioner i ett rum utanför ämnets rum' }],
      });
      expect(preview.needsAcknowledgement).toBe(true);

      const error = await service.publish({ academicYearId: YEAR_ID }, testUser()).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: PUBLISH_WARNINGS_UNACKNOWLEDGED,
        params: { warnings: 'PUB_DEVIATIONS' },
      });
      const outcome = await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser());
      expect(outcome.gates.map((gate) => [gate.code, gate.severity])).toContainEqual(['PUB_DEVIATIONS', 'WARN']);
    });

    it('refuses the publish when the school set gateDeviations to REFUSE, and says which check', async () => {
      accepted();
      tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateDeviations: 'REFUSE' });
      const error = await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser()).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: PUBLISH_GATES_REFUSED,
        params: { refused: 'PUB_DEVIATIONS', publicationId: 'pub-1' },
      });
    });

    it('says nothing when the timetable was not applied from a candidate with deviations', async () => {
      const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
      expect(preview.gates.map((gate) => gate.code)).not.toContain('PUB_DEVIATIONS');
    });

    it('reads the policy column on the way in and on the way out', async () => {
      tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateDeviations: 'REFUSE' });
      await expect(service.settings(testUser())).resolves.toMatchObject({ gateDeviations: 'REFUSE', stored: true });
      tx.publicationSettings.findUnique.mockResolvedValue(null);
      await expect(service.settings(testUser())).resolves.toMatchObject({ gateDeviations: 'WARN', stored: false });

      tx.publicationSettings.findUnique.mockResolvedValue(null);
      tx.publicationSettings.upsert.mockResolvedValue({ publishMode: 'DIRECT', gateDeviations: 'REFUSE' });
      await service.upsertSettings({ gateDeviations: 'REFUSE' }, testUser());
      expect(tx.publicationSettings.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ create: expect.objectContaining({ gateDeviations: 'REFUSE' }), update: expect.objectContaining({ gateDeviations: 'REFUSE' }) }),
      );
    });
  });

  it('refuses a publish whose grundschema changed since the preview', async () => {
    const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
    tx.masterLesson.findMany.mockResolvedValue([lesson({ dayOfWeek: 2 })]);
    const error = await service
      .publish({ academicYearId: YEAR_ID, expectedDigest: preview.digest }, testUser())
      .catch((e: unknown) => e);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: PUBLISH_STALE });
    expect(created()).toEqual([]);
  });

  it('reads the other-school check’s lov from the publish’s own year', async () => {
    // A lesson in a room the school borrows is what makes the check read lov.
    tx.roomLoan.findMany.mockResolvedValue([
      {
        id: 'ht',
        status: 'APPROVED',
        ownerSchoolId: '66666666-6666-4666-8666-666666666666',
        borrowerSchoolId: testUser().schoolId,
        roomId: 'owners-room',
        localRoomId: 'room',
        dayOfWeek: 1,
        startTime: time(8),
        endTime: time(9),
        startDate: day('2026-08-17'),
        endDate: day('2026-12-18'),
      },
    ]);
    await service.preview({ academicYearId: YEAR_ID }, testUser());
    // The one read of lov that asks for an overlap with the window is this check's.
    const overlapping = tx.schoolBreak.findMany.mock.calls
      .map(([arg]) => arg.where as Record<string, unknown>)
      .filter((where) => 'startDate' in where && 'endDate' in where);
    expect(overlapping).toHaveLength(1);
    expect(overlapping[0]).toMatchObject({ academicYearId: YEAR_ID });
  });

  it('previews the materialiser\'s own counts and writes no log row', async () => {
    const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
    expect(preview).toMatchObject({ result: RESULT, refused: false, needsAcknowledgement: false, validFrom: '2026-10-12' });
    expect(preview.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(created()).toEqual([]);
  });

  it('turns a dry run the database refused into a REFUSE gate', async () => {
    calendar.materialise.mockRejectedValue(new Error('conflicting key value violates exclusion constraint'));
    const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
    expect(preview.refused).toBe(true);
    expect(preview.gates[0]).toMatchObject({ code: 'PUB_CALENDAR_REFUSED', severity: 'REFUSE' });
  });

  it('says so when a publish would change nothing, without asking anything', async () => {
    calendar.materialise.mockResolvedValue({ ...RESULT, created: 0, cancelled: 0 });
    const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
    expect(preview.gates).toEqual([expect.objectContaining({ code: 'PUB_NOTHING_TO_PUBLISH', severity: 'INFO' })]);
    expect(preview.needsAcknowledgement).toBe(false);
  });

  it('warns about a range starting before the school\'s today', async () => {
    const preview = await service.preview({ academicYearId: YEAR_ID, validFrom: '2026-10-01' }, testUser());
    expect(preview.gates.find((gate) => gate.code === 'PUB_FROM_IN_PAST')).toMatchObject({
      severity: 'WARN',
      params: { validFrom: '2026-10-01', today: '2026-10-12' },
    });
  });

  it('reads the timplan layers and staffing through their own services', async () => {
    coverage.scheduled.mockResolvedValue({
      groups: [
        {
          studentGroupId: 'grp',
          lines: [{ subjectId: 'sub', status: 'SHORT', requirementIds: ['req'], scheduledMinutesPerWeek: 60, plannedMinutesPerWeek: 120 }],
        },
      ],
    });
    tx.subject.findMany.mockResolvedValue([{ id: 'sub', name: 'Matematik' }]);
    tx.studentGroup.findMany.mockResolvedValue([{ id: 'grp', name: '7B' }]);
    coverage.planned.mockResolvedValue({ verdicts: [{ severity: 'warning', message: 'Åk 7 saknar timplan.' }, { severity: 'notice', message: 'x' }] });
    tx.staffingPolicy.findUnique.mockResolvedValue({
      qualificationMode: 'REFUSE',
      overAllocationMode: 'WARN',
      overAllocationTolerancePercent: 10,
      fullTimeTeachingMinutesPerWeek: null,
      unstaffedGeneration: 'ALLOW',
    });
    load.load.mockResolvedValue({
      unqualifiedAssignments: [{ requirementId: 'req', userId: 'tea', subjectName: 'Matematik', groupName: '7B' }],
      teachers: [],
    });
    tx.user.findMany.mockResolvedValue([{ id: 'tea', firstName: 'Anna', lastName: 'Ek' }]);
    const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
    const byCode = Object.fromEntries(preview.gates.map((gate) => [gate.code, gate]));
    expect(byCode.PUB_UNPLACED.items[0].label).toBe('Matematik för 7B: 60 av 120 min/vecka');
    expect(byCode.PUB_TIMPLAN).toMatchObject({ count: 1, items: [{ label: 'Åk 7 saknar timplan.' }] });
    expect(byCode.PUB_STAFFING_REFUSE.items[0].label).toBe('Anna Ek saknar behörighet: Matematik för 7B');
    // The report and both timplan layers are read to judge, unrecorded; the
    // läslogg names only the teacher the check stops on, with the names read
    // in the same transaction.
    expect(load.load).toHaveBeenCalledWith(YEAR_ID, 'planned', testUser(), { record: false, travel: false, scope: false });
    expect(coverage.scheduled).toHaveBeenCalledWith({ academicYearId: YEAR_ID }, testUser(), { record: false });
    expect(coverage.planned).toHaveBeenCalledWith({ academicYearId: YEAR_ID }, testUser(), { record: false });
    expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: null, ids: ['tea'] }]);
  });

  it('names the worst period of a post that changes during the year, and the year for one that does not', async () => {
    tx.staffingPolicy.findUnique.mockResolvedValue({
      qualificationMode: 'WARN',
      overAllocationMode: 'REFUSE',
      overAllocationTolerancePercent: 10,
      fullTimeTeachingMinutesPerWeek: null,
      unstaffedGeneration: 'ALLOW',
    });
    const stretch = (from: string, to: string, extra: Record<string, unknown>) => ({
      from,
      to,
      kind: 'PERIOD',
      effectiveFrom: from,
      effectiveTo: to,
      teachingWeeks: 10,
      targetMinutesPerWeek: 600,
      countedMinutesPerWeek: 600,
      balanceMinutesPerWeek: 0,
      status: 'OK',
      ...extra,
    });
    load.load.mockResolvedValue({
      unqualifiedAssignments: [],
      teachers: [
        {
          userId: 'tea',
          status: 'OVER',
          countedMinutesPerWeek: 640,
          targetMinutesPerWeek: 620,
          periods: [
            stretch('2026-08-17', '2026-11-01', { kind: 'BASE' }),
            stretch('2026-11-02', '2026-12-20', { targetMinutesPerWeek: 300, countedMinutesPerWeek: 360, balanceMinutesPerWeek: -60, status: 'OVER' }),
            // Jullov: all lov, judged by nothing, whatever its own status says.
            stretch('2026-12-21', '2027-01-10', { teachingWeeks: 0, targetMinutesPerWeek: 100, balanceMinutesPerWeek: -500, status: 'OVER' }),
            stretch('2027-01-11', '2027-06-11', { targetMinutesPerWeek: 300, countedMinutesPerWeek: 340, balanceMinutesPerWeek: -40, status: 'OVER' }),
          ],
        },
        { userId: 'bo', status: 'OVER', countedMinutesPerWeek: 700, targetMinutesPerWeek: 600, periods: [] },
      ],
    });
    tx.user.findMany.mockResolvedValue([
      { id: 'tea', firstName: 'Anna', lastName: 'Ek' },
      { id: 'bo', firstName: 'Bo', lastName: 'Alm' },
    ]);
    const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
    const gate = preview.gates.find((entry) => entry.code === 'PUB_STAFFING_REFUSE')!;
    expect(gate.items.map((item: { label: string }) => item.label)).toEqual([
      'Anna Ek över mål 2026-11-02–2026-12-20: 360 av 300 min/vecka',
      'Bo Alm över mål: 700 av 600 min/vecka',
    ]);
  });

  it('does not ask for the load report when no staffing check refuses', async () => {
    await service.preview({ academicYearId: YEAR_ID }, testUser());
    expect(load.load).not.toHaveBeenCalled();
  });

  describe('the old POST /calendar/publish', () => {
    it('tells the administrators, and only they, that the publication left a version (g520 L-7), and nobody when it is refused', async () => {
      await service.legacyPublish({ academicYearId: YEAR_ID, fromDate: '2026-09-01' }, testUser());
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { draft: true });
    });

    it('answers exactly what it answered and logs a LEGACY_PUBLISH row in the same transaction', async () => {
      const dto = { academicYearId: YEAR_ID, fromDate: '2026-09-01' };
      await expect(service.legacyPublish(dto, testUser())).resolves.toEqual(RESULT);
      expect(calendar.materialise).toHaveBeenCalledWith(tx, SCHOOL_ID, dto);
      expect(created()).toEqual([
        expect.objectContaining({
          kind: 'LEGACY_PUBLISH',
          outcome: 'PUBLISHED',
          validFrom: day(RESULT.fromDate),
          validTo: day(RESULT.toDate),
          gates: [],
        }),
      ]);
      // No REFUSE set: the gates are not even asked.
      expect(coverage.scheduled).not.toHaveBeenCalled();
      expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
    });

    it('leaves a version too, named as the log names the window it materialised (E9)', async () => {
      await service.legacyPublish({ academicYearId: YEAR_ID, fromDate: '2026-09-01' }, testUser());
      expect(versions.snapshotInTransaction).toHaveBeenCalledWith(tx, YEAR_ID, 'Publicering 2026-10-12–2027-06-11', expect.anything());
      expect(tx.timetablePublication.create.mock.invocationCallOrder[0]).toBeLessThan(versions.snapshotInTransaction.mock.invocationCallOrder[0]!);
    });

    it('leaves none when a check the school set to REFUSE stops it', async () => {
      tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateParked: 'REFUSE' });
      tx.masterLesson.findMany.mockResolvedValue([lesson({ isParked: true })]);
      await service.legacyPublish({ academicYearId: YEAR_ID }, testUser()).catch(() => undefined);
      expect(versions.snapshotInTransaction).not.toHaveBeenCalled();
    });

    it('takes the lock first and applies the bulk avbokningar and activities in force to what it wrote (S7)', async () => {
      tx.cancellationBatch.findMany.mockResolvedValue([]);
      await service.legacyPublish({ academicYearId: YEAR_ID }, testUser());
      const sql = tx.$queryRaw.mock.calls.map(([query]) => String((query as { sql?: string }).sql));
      expect(sql[0]).toContain('enter_grundschema_write');
      expect(tx.cancellationBatch.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ academicYearId: YEAR_ID, reversedAt: null }),
        }),
      );
      expect(tx.cancellationBatch.findMany.mock.invocationCallOrder[0]).toBeGreaterThan(
        (calendar.materialise as jest.Mock).mock.invocationCallOrder[0],
      );
    });

    it('is refused only by a check the school set to REFUSE', async () => {
      tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateParked: 'REFUSE' });
      tx.masterLesson.findMany.mockResolvedValue([lesson({ roomId: null })]);
      await expect(service.legacyPublish({ academicYearId: YEAR_ID }, testUser())).resolves.toEqual(RESULT);

      tx.masterLesson.findMany.mockResolvedValue([lesson({ isParked: true })]);
      const error = await service.legacyPublish({ academicYearId: YEAR_ID }, testUser()).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: PUBLISH_GATES_REFUSED });
      expect(created().map((row) => [row.kind, row.outcome])).toEqual([
        ['LEGACY_PUBLISH', 'PUBLISHED'],
        ['LEGACY_PUBLISH', 'REFUSED'],
      ]);
    });
  });

  describe('external bookings that now clash with a lesson (Lokal)', () => {
    /** Lets every moment the after-commit hooks have been queued for pass. */
    const settle = async () => {
      for (let turn = 0; turn < 4; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
    };

    /** The database counts `days` days of external bookings that stand in a room with a lesson. */
    const clashing = (days: number) =>
      tx.$queryRaw.mockImplementation((...call: unknown[]) =>
        Promise.resolve(rawSql(call).includes('count(DISTINCT d."id")') ? [{ days }] : []),
      );

    beforeEach(() => {
      tx.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }]);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each([
      ['publish', (dto: object) => service.publish({ academicYearId: YEAR_ID, ...dto }, testUser())],
      ['the old POST /calendar/publish', (dto: object) => service.legacyPublish({ academicYearId: YEAR_ID, ...dto }, testUser())],
    ])('tells the expedition after %s has committed, in a transaction of its own, with the number of days', async (_name, run) => {
      clashing(3);

      await run({});
      const transactions = prisma.withRls.mock.calls.length;
      // Registered with the transaction, and run when it has committed: not before.
      expect(prisma.onCommit).toHaveBeenCalledWith(tx, expect.any(Function));
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
      await settle();

      expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          schoolId: SCHOOL_ID,
          userIds: ['admin-1', 'admin-2'],
          type: 'EXTERNAL_BOOKING_CLASH',
          meta: { days: 3 },
        }),
      );
      // One more transaction than the publication's own: the hook's.
      expect(prisma.withRls).toHaveBeenCalledTimes(transactions + 1);
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { role: 'SCHOOL_ADMIN', isActive: true, adminProfile: { in: ['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION'] } },
        select: { id: true },
      });
    });

    it.each([
      ['publish', () => service.publish({ academicYearId: YEAR_ID }, testUser())],
      ['the old POST /calendar/publish', () => service.legacyPublish({ academicYearId: YEAR_ID }, testUser())],
    ])('tells nobody after %s when no day clashes', async (_name, run) => {
      clashing(0);

      await run();
      await settle();

      expect(prisma.onCommit).toHaveBeenCalledTimes(1);
      expect(tx.user.findMany.mock.calls.some(([query]) => query.where.role === 'SCHOOL_ADMIN')).toBe(false);
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('tells nobody of a publication that was refused and rolled back', async () => {
      clashing(3);
      tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateMissingRoom: 'REFUSE' });
      tx.masterLesson.findMany.mockResolvedValue([lesson({ roomId: null })]);

      await expect(service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser())).rejects.toBeInstanceOf(ConflictException);
      await settle();

      expect(prisma.onCommit).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('logs a failure to tell and carries on: the publication stands', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      clashing(3);
      notifications.notifyUsers.mockRejectedValue(new Error('outbox is full'));

      await expect(service.publish({ academicYearId: YEAR_ID }, testUser())).resolves.toMatchObject({ result: RESULT });
      await settle();

      expect(warn).toHaveBeenCalledWith(`External bookings were not checked after a publication [school=${SCHOOL_ID}]: outbox is full`);
    });

    it('logs a failure that is no Error as an unknown one', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      clashing(3);
      notifications.notifyUsers.mockRejectedValue('gone');

      await expect(service.legacyPublish({ academicYearId: YEAR_ID }, testUser())).resolves.toEqual(RESULT);
      await settle();

      expect(warn).toHaveBeenCalledWith(`External bookings were not checked after a publication [school=${SCHOOL_ID}]: unknown`);
    });
  });

  it('shows which publication is valid when, refills and refusals aside', async () => {
    const row = (id: string, kind: string, outcome: string, at: string, from: string, to: string) => ({
      ...storedRow({ kind, outcome, publishMode: 'DIRECT', validFrom: day(from), validTo: day(to), gates: [] }),
      id,
      publishedAt: new Date(at),
    });
    tx.timetablePublication.findMany.mockResolvedValue([
      row('ht', 'PUBLISH', 'PUBLISHED', '2026-08-10T08:00:00Z', '2026-08-17', '2027-06-11'),
      row('no', 'PUBLISH', 'REFUSED', '2026-09-10T08:00:00Z', '2026-09-14', '2027-06-11'),
      row('vt', 'LEGACY_PUBLISH', 'PUBLISHED', '2026-10-01T08:00:00Z', '2027-01-11', '2027-06-11'),
      row('fill', 'REFILL', 'PUBLISHED', '2026-10-02T08:00:00Z', '2026-10-12', '2027-06-11'),
    ]);
    const timeline = await service.timeline(YEAR_ID, testUser());
    expect(timeline.segments).toEqual([
      { publicationId: 'ht', from: '2026-08-17', to: '2027-01-10' },
      { publicationId: 'vt', from: '2027-01-11', to: '2027-06-11' },
    ]);
    expect(timeline).toMatchObject({ today: '2026-10-12', validNow: 'ht' });
    expect(timeline.publications).toHaveLength(4);
    // No gate names a teacher: nothing to record.
    expect(recordedReads(tx)).toEqual([]);
  });

  it("records the teachers a refused publication's staffing gate names, when the timeline reads it back (Läsbehörighet)", async () => {
    const staffing = {
      code: 'PUB_STAFFING_REFUSE',
      severity: 'REFUSE',
      count: 2,
      items: [
        { label: 'Anna Berg saknar behörighet: Matematik för 7B', teacherId: 'teacher-anna', requirementId: 'r1' },
        { label: 'Bo Ek över mål: 900 av 800 min/vecka', teacherId: 'teacher-bo' },
      ],
      params: {},
    };
    const clash = { code: 'PUB_TEACHER_CLASH', severity: 'WARN', count: 1, items: [{ label: 'Matematik · 7B, mån 08:00', teacherId: 'teacher-cy' }], params: {} };
    tx.timetablePublication.findMany.mockResolvedValue([
      { ...storedRow({ kind: 'PUBLISH', outcome: 'REFUSED', publishMode: 'DIRECT', validFrom: day('2026-09-14'), validTo: day('2027-06-11'), gates: [staffing, clash] }), id: 'no', publishedAt: new Date('2026-09-10T08:00:00Z') },
    ]);
    await service.timeline(YEAR_ID, testUser({ channel: 'WEB' }));
    // The staffing gate's teachers, as the publish recorded them; another
    // gate's lesson line is the timetable layer, not recorded.
    expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: ['teacher-anna', 'teacher-bo'] }]);
  });

  /**
   * PUB_TEACHER_DAY's lines read from the post (L2d): a preview, a publication and the history each give a reader without HR-läs the sentence without the teacher, record
   * nothing (nothing was read of anyone), and leave the stored row as it was judged.
   */
  describe('a line read from a teacher’s post is given by who reads it', () => {
    const NAMED = 'Anna Ek: fler undervisningsdagar i veckan än tjänsten tillåter';
    const UNNAMED = 'En lärare: fler undervisningsdagar i veckan än tjänsten tillåter (namnet visas för den som har HR-läs)';
    const WITHOUT_HR = { adminProfile: 'SCHEMALAGGARE', hrRead: false } as const;
    const dayLines = (gates: ReadonlyArray<{ code: string; items: unknown[] }>) => gates.find((gate) => gate.code === 'PUB_TEACHER_DAY')!.items;

    beforeEach(() => {
      tx.masterLesson.findMany.mockResolvedValue([lesson(), lesson({ id: 'm2', dayOfWeek: 3 })]);
      const otherwise = tx.$queryRaw.getMockImplementation();
      tx.$queryRaw.mockImplementation(((strings: TemplateStringsArray, ...values: unknown[]) =>
        Array.isArray(strings) && strings.join('').includes('"TeacherEmployments" e')
          ? Promise.resolve([
              { teacherId: 'tea', teacherName: 'Anna Ek', maxTeachingMinutesPerDay: null, maxTeachingDaysPerWeek: 1, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null },
            ])
          : ((otherwise as ((...args: unknown[]) => unknown) | undefined)?.(strings, ...values) ?? Promise.resolve([]))) as never);
    });

    const employmentReads = () => recordedReads(tx).filter((read) => read.kind === 'EMPLOYMENT');

    it('names the teacher to one with HR-läs, in a preview and in a publication', async () => {
      const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());
      expect(dayLines(preview.gates)).toEqual([{ label: NAMED, teacherId: 'tea', post: true }]);
      const outcome = await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser());
      expect(dayLines(outcome.gates)).toEqual([{ label: NAMED, teacherId: 'tea', post: true }]);
      expect(dayLines(outcome.publication.gates)).toEqual([{ label: NAMED, teacherId: 'tea', post: true }]);
    });

    it('names nobody to one without, records nothing, and stores what was judged', async () => {
      const user = testUser(WITHOUT_HR);
      const preview = await service.preview({ academicYearId: YEAR_ID }, user);
      expect(dayLines(preview.gates)).toEqual([{ label: UNNAMED, post: true }]);
      const outcome = await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, user);
      expect(dayLines(outcome.gates)).toEqual([{ label: UNNAMED, post: true }]);
      expect(dayLines(outcome.publication.gates)).toEqual([{ label: UNNAMED, post: true }]);
      expect(employmentReads()).toEqual([]);
      expect(dayLines(created()[0]!.gates as never)).toEqual([{ label: NAMED, teacherId: 'tea', post: true, unnamed: UNNAMED }]);
    });

    it('records the teacher once for each answer that names them', async () => {
      await service.preview({ academicYearId: YEAR_ID }, testUser());
      await service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser());
      expect(employmentReads().map((read) => read.ids)).toEqual([['tea'], ['tea']]);
    });

    // A 409 carries the checks' codes alone: nothing was shown of anyone, to a reader with HR-läs either.
    it('records nothing for a publication that asks to be acknowledged, or is refused', async () => {
      tx.masterLesson.findMany.mockResolvedValue([lesson({ roomId: null }), lesson({ id: 'm2', dayOfWeek: 3, roomId: null })]);
      await expect(service.publish({ academicYearId: YEAR_ID }, testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_WARNINGS_UNACKNOWLEDGED' } });
      tx.publicationSettings.findUnique.mockResolvedValue({ publishMode: 'DIRECT', gateMissingRoom: 'REFUSE' });
      await expect(service.publish({ academicYearId: YEAR_ID, acknowledgeWarnings: true }, testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_GATES_REFUSED' } });
      await expect(service.legacyPublish({ academicYearId: YEAR_ID }, testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_GATES_REFUSED' } });
      expect(employmentReads()).toEqual([]);
    });

    it('reads the history back by the same rule', async () => {
      const gate = { code: 'PUB_TEACHER_DAY', severity: 'INFO', count: 1, items: [{ label: NAMED, teacherId: 'tea', post: true, unnamed: UNNAMED }], params: {} };
      tx.timetablePublication.findMany.mockResolvedValue([
        { ...storedRow({ kind: 'PUBLISH', outcome: 'PUBLISHED', publishMode: 'DIRECT', validFrom: day('2026-09-14'), validTo: day('2027-06-11'), gates: [gate] }), publishedAt: new Date('2026-09-10T08:00:00Z') },
      ]);
      expect(dayLines((await service.timeline(YEAR_ID, testUser())).publications[0]!.gates)).toEqual([{ label: NAMED, teacherId: 'tea', post: true }]);
      expect(employmentReads().map((read) => read.ids)).toEqual([['tea']]);
      expect(dayLines((await service.timeline(YEAR_ID, testUser(WITHOUT_HR))).publications[0]!.gates)).toEqual([{ label: UNNAMED, post: true }]);
      expect(employmentReads().map((read) => read.ids)).toEqual([['tea']]);
    });
  });

  it('has the check of a post with more lessons in some week than it gives among the checks of a preview (PUB_EXTRA_LESSONS)', async () => {
    tx.masterLesson.findMany.mockResolvedValue([lesson(), lesson({ id: 'm2', dayOfWeek: 3, endDate: day('2026-12-18') })]);
    // The unstaffed check reads posts too: only the read of this check, which asks for the lessons a week, is answered.
    const post = { studentGroupId: 'grp', subjectId: 'sub', lessonsPerWeek: 1, recurrence: 'ALL_WEEKS', startDate: null, endDate: null };
    tx.teachingRequirement.findMany.mockImplementation((async ({ select }: { select: Record<string, unknown> }) => (select['lessonsPerWeek'] ? [post] : [])) as never);

    const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());

    expect(preview.gates.find((gate) => gate.code === 'PUB_EXTRA_LESSONS')).toMatchObject({ severity: 'WARN', count: 1 });
    expect(preview.needsAcknowledgement).toBe(true);
  });

  it('has the check of a class with more lessons than its post gives through a shared lesson among the checks of a preview, as information (PUB_SHARED_OVER)', async () => {
    tx.masterLesson.findMany.mockResolvedValue([lesson({ studentGroupId: 'other', studentGroup: { name: '7A' }, extraGroups: [{ studentGroupId: 'grp' }] }), lesson({ id: 'm2', dayOfWeek: 3 })]);
    const post = { studentGroupId: 'grp', subjectId: 'sub', lessonsPerWeek: 1, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, studentGroup: { name: '7B' } };
    tx.teachingRequirement.findMany.mockImplementation((async ({ select }: { select: Record<string, unknown> }) => (select['studentGroup'] && select['lessonsPerWeek'] ? [post] : [])) as never);

    const preview = await service.preview({ academicYearId: YEAR_ID }, testUser());

    expect(preview.gates.find((gate) => gate.code === 'PUB_SHARED_OVER')).toMatchObject({ severity: 'INFO', count: 1 });
  });

  it('answers the defaults for a school with no settings row', async () => {
    await expect(service.settings(testUser())).resolves.toMatchObject({
      publishMode: 'DIRECT',
      gateClashes: 'WARN',
      gateDayOpsLost: 'WARN',
      stored: false,
    });
  });
});
