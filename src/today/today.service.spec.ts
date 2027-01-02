import { Logger } from '@nestjs/common';
import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { CoverService } from '../cover/cover.service';
import type { PrismaService } from '../database/prisma.service';
import { TodayController } from './today.controller';
import { TodayService } from './today.service';

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const COVER = { today: { lessons: 3, passes: 1 }, next: { date: '2026-10-19', lessons: 2, passes: 0 } };

const text = (statement: unknown): string => ((statement as { strings?: readonly string[] })?.strings ?? []).join('?');

let tx: TxMock;
let prisma: PrismaMock;
let cover: { openCounts: jest.Mock };
let service: TodayService;

/** The raw reads of the page: the school's date, who decides each leave request (none waits for a consent here), and the lessons without a register. */
const answerRaw = async (statement: unknown): Promise<unknown[]> =>
  text(statement).includes('school_today')
    ? [{ today: '2026-10-16' }]
    : text(statement).includes('leave_request_facts')
      ? [{ requestId: 'l1', decidingMentorIds: [] }, { requestId: 'l2', decidingMentorIds: ['m1'] }, { requestId: 'l3', decidingMentorIds: [] }]
      : text(statement).includes('lessons_without_attendance')
        ? [{ lesson_id: 'lesson-1' }, { lesson_id: 'lesson-2' }]
        : [];

beforeEach(() => {
  tx = createTxMock();
  prisma = createPrismaMock(tx);
  cover = { openCounts: jest.fn().mockResolvedValue(COVER) };
  service = new TodayService(prisma as unknown as PrismaService, cover as unknown as CoverService);

  tx.$queryRaw.mockImplementation(answerRaw);
  tx.leaveRequest.findMany.mockResolvedValue([{ id: 'l1' }, { id: 'l2' }, { id: 'l3' }]);
  tx.absenceReport.groupBy = jest.fn().mockResolvedValue([{ studentId: 'p1' }, { studentId: 'p2' }]);
  tx.roomBooking.count = jest.fn().mockResolvedValue(4);
  tx.resourceBooking.count = jest.fn().mockResolvedValue(1);
  tx.user.groupBy = jest.fn().mockResolvedValue([
    { role: 'TEACHER', _count: { _all: 5 } },
    { role: 'SCHOOL_ADMIN', _count: { _all: 1 } },
    { role: 'GUARDIAN', _count: { _all: 230 } },
  ]);
});

describe('GET /api/v1/today', () => {
  it('answers the school’s date and every part, in counts', async () => {
    await expect(service.overview(testUser())).resolves.toEqual({
      date: '2026-10-16',
      cover: COVER,
      attendance: 2,
      absences: 2,
      leave: { admin: 2, mentor: 1, consent: 0 },
      bookings: { rooms: 4, resources: 1 },
      invitations: { staff: 6, guardians: 230, students: 0 },
    });
    expect(cover.openCounts).toHaveBeenCalledWith('2026-10-16', expect.anything());
    // Of the school's own date, by the function that the lesson page's filter reads too.
    const asked = tx.$queryRaw.mock.calls.map(([statement]) => statement as { strings: string[]; values: unknown[] }).filter((statement) => text(statement).includes('lessons_without_attendance'));
    expect(asked.map((statement) => statement.values)).toEqual([['2026-10-16']]);
    expect(tx.leaveRequest.findMany).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, status: 'PENDING' }, select: { id: true } });
    expect(tx.roomBooking.count).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, status: 'PENDING' } });
    // Pupils with a report for the school's date, each once however many reports name them.
    expect(tx.absenceReport.groupBy).toHaveBeenCalledWith({ by: ['studentId'], where: { schoolId: SCHOOL, date: new Date('2026-10-16T00:00:00.000Z') } });
    // A day of an external series is not decided on the bookings page.
    expect(tx.resourceBooking.count).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, status: 'PENDING', externalBookingId: null } });
    // The people the people page offers to invite.
    expect(tx.user.groupBy).toHaveBeenCalledWith({
      by: ['role'],
      where: { schoolId: SCHOOL, isActive: true, invitedAt: null, email: { not: null } },
      _count: { _all: true },
    });
  });

  it('names nobody, so records nothing in the read log', async () => {
    await service.overview(testUser({ channel: 'WEB' }));
    expect(recordedReads(tx)).toEqual([]);
  });

  it.each(['SCHEMALAGGARE', 'LASARE'] as const)('leaves the invitations out for %s, and does not count them', async (adminProfile) => {
    const view = await service.overview(testUser({ adminProfile }));
    expect(view).not.toHaveProperty('invitations');
    expect(view.leave).toEqual({ admin: 2, mentor: 1, consent: 0 });
    expect(tx.user.groupBy).not.toHaveBeenCalled();
  });

  it.each(['FULL', 'REKTOR', 'EXPEDITION'] as const)('counts the invitations for %s', async (adminProfile) => {
    await expect(service.overview(testUser({ adminProfile }))).resolves.toHaveProperty('invitations.guardians', 230);
  });

  it('counts a request waiting for a guardian’s consent apart, as neither rektor’s nor a mentor’s', async () => {
    const answered = tx.$queryRaw.getMockImplementation()!;
    tx.$queryRaw.mockImplementation(async (statement: unknown) =>
      text(statement).includes('leave_consent_facts')
        ? [{ requestId: 'l1', state: 'WAITING' }, { requestId: 'l2', state: 'WAITING' }, { requestId: 'l3', state: 'GIVEN' }]
        : answered(statement),
    );
    await expect(service.overview(testUser())).resolves.toMatchObject({ leave: { admin: 1, mentor: 0, consent: 2 } });
  });

  it('asks who decides nothing when no leave waits', async () => {
    tx.leaveRequest.findMany.mockResolvedValue([]);
    await expect(service.overview(testUser())).resolves.toMatchObject({ leave: { admin: 0, mentor: 0 } });
    expect(tx.$queryRaw.mock.calls.some(([statement]) => text(statement).includes('leave_request_facts'))).toBe(false);
  });

  it.each([
    ['cover', () => cover.openCounts.mockRejectedValue(Object.assign(new Error('a value from the statement'), { code: 'P2010' }))],
    ['absences', () => tx.absenceReport.groupBy!.mockRejectedValue(Object.assign(new Error('a value from the statement'), { code: 'P2010' }))],
    ['leave', () => tx.leaveRequest.findMany.mockRejectedValue(Object.assign(new Error('a value from the statement'), { code: 'P2010' }))],
    ['bookings', () => tx.roomBooking.count!.mockRejectedValue(Object.assign(new Error('a value from the statement'), { code: 'P2010' }))],
    ['invitations', () => tx.user.groupBy!.mockRejectedValue(Object.assign(new Error('a value from the statement'), { code: 'P2010' }))],
    [
      'attendance',
      () =>
        tx.$queryRaw.mockImplementation(async (statement: unknown) => {
          if (text(statement).includes('lessons_without_attendance')) throw Object.assign(new Error('a value from the statement'), { code: 'P2010' });
          return answerRaw(statement);
        }),
    ],
  ] as const)('says null for %s alone when it cannot be read, and logs the code only', async (part, fail) => {
    fail();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const view = await service.overview(testUser());

    expect(view[part]).toBeNull();
    for (const other of (['cover', 'attendance', 'absences', 'leave', 'bookings', 'invitations'] as const).filter((name) => name !== part)) expect(view[other]).not.toBeNull();
    expect(warn.mock.calls).toEqual([[`A part of today could not be read [part=${part}, error=P2010]`]]);
    warn.mockRestore();
  });

  it('is what the controller answers', async () => {
    const user = testUser();
    await expect(new TodayController(service).overview(user)).resolves.toMatchObject({ date: '2026-10-16' });
  });
});
