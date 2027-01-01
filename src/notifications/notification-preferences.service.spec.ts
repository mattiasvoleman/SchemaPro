import { BadRequestException } from '@nestjs/common';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import {
  NOTIFICATION_TYPE_NOT_OFFERED,
  NOTIFICATION_TYPE_REQUIRED,
  NotificationPreferencesService,
} from './notification-preferences.service';
import { TYPES_BY_ROLE, deliveredRegardless, isChoosingRole, typesFor } from './notification-types';

const USER = '22222222-2222-4222-8222-222222222222';
const SCHOOL = '33333333-3333-4333-8333-333333333333';

describe('NotificationPreferencesService', () => {
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: NotificationPreferencesService;

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new NotificationPreferencesService(prisma as unknown as PrismaService);
  });

  const as = (role: string) => testUser({ role: role as never, userId: USER, schoolId: SCHOOL });

  it('lists a guardian’s types with the unreported absence required and on', async () => {
    tx.notificationOptOut.findMany.mockResolvedValue([{ type: 'SCHEDULE_CHANGED' }]);
    const { types } = await service.get(as('GUARDIAN'));
    expect(types).toEqual([
      { type: 'LESSON_CANCELLED', enabled: true, required: false },
      { type: 'CANCELLATION_DIGEST', enabled: true, required: false },
      { type: 'LESSON_REINSTATED', enabled: true, required: false },
      { type: 'LESSON_SUBSTITUTE', enabled: true, required: false },
      { type: 'LESSON_SUPERVISED_STUDY', enabled: true, required: false },
      { type: 'LESSON_ROOM_CHANGED', enabled: true, required: false },
      { type: 'SCHEDULE_CHANGED', enabled: false, required: false },
      { type: 'LESSON_PUPIL_MOVED', enabled: true, required: false },
      { type: 'LEAVE_DECIDED', enabled: true, required: false },
      { type: 'ABSENCE_UNREPORTED', enabled: true, required: true },
      { type: 'ABSENCE_WATCH_DIGEST', enabled: true, required: false },
      { type: 'CRISIS_GUARDIAN_AFTER', enabled: true, required: false },
      { type: 'ACK_REQUESTED', enabled: true, required: false },
      { type: 'ACK_REMINDER', enabled: true, required: false },
      { type: 'LEAVE_CONSENT_REQUESTED', enabled: true, required: false },
      { type: 'LEAVE_CONSENT_REMINDER', enabled: true, required: false },
      { type: 'LEAVE_CONSENT_REFUSED', enabled: true, required: false },
      { type: 'COMING_DIGEST', enabled: true, required: false },
    ]);
    // Read by the caller's own id, under their RLS, in one statement.
    expect(prisma.queryWithRls).toHaveBeenCalledTimes(1);
    expect(tx.notificationOptOut.findMany).toHaveBeenCalledWith({ where: { userId: USER }, select: { type: true } });
  });

  it('lists staff the cover withdrawal and a rastvaktspass booked and withdrawn as required, a pupil nothing required', async () => {
    const teacher = await service.get(as('TEACHER'));
    expect(teacher.types.filter((t) => t.required).map((t) => t.type)).toEqual([
      'LESSON_COVER_WITHDRAWN',
      'SUPERVISION_COVER',
      'SUPERVISION_COVER_WITHDRAWN',
    ]);
    expect(teacher.types.map((t) => t.type)).toEqual(TYPES_BY_ROLE.TEACHER);
    const pupil = await service.get(as('STUDENT'));
    expect(pupil.types.some((t) => t.required)).toBe(false);
    expect(pupil.types.map((t) => t.type)).not.toContain('ABSENCE_UNREPORTED');
  });

  // K6: the types are read from the role's own list in the specs above, so a type missing from it would still equal itself. These name it.
  it('offers the mail about a teacher’s absence report to an administrator, on and not required, and to nobody else', async () => {
    tx.notificationOptOut.findMany.mockResolvedValue([]);
    const admin = await service.get(as('SCHOOL_ADMIN'));
    expect(admin.types).toContainEqual({ type: 'TEACHER_ABSENCE_REPORTED', enabled: true, required: false });
    for (const role of ['TEACHER', 'GUARDIAN', 'STUDENT']) {
      expect((await service.get(as(role))).types.map((t) => t.type)).not.toContain('TEACHER_ABSENCE_REPORTED');
    }
    tx.notificationOptOut.findMany.mockResolvedValue([{ type: 'TEACHER_ABSENCE_REPORTED' }]);
    expect((await service.get(as('SCHOOL_ADMIN'))).types).toContainEqual({ type: 'TEACHER_ABSENCE_REPORTED', enabled: false, required: false });
  });

  it('stores an administrator’s choice to switch the mail about a teacher’s absence report off', async () => {
    const result = await service.put({ optOut: ['TEACHER_ABSENCE_REPORTED'] }, as('SCHOOL_ADMIN'));
    expect(tx.notificationOptOut.createMany).toHaveBeenCalledWith({ data: [{ userId: USER, schoolId: SCHOOL, type: 'TEACHER_ABSENCE_REPORTED' }] });
    expect(result.types).toContainEqual({ type: 'TEACHER_ABSENCE_REPORTED', enabled: false, required: false });
  });

  it('lists the huvudman’s läsare the school administrator’s types, all on, and reads no row (Huvudman)', async () => {
    const reader = testUser({ role: 'SCHOOL_ADMIN' as never, userId: undefined, schoolId: SCHOOL });
    (reader as { huvudman?: unknown }).huvudman = { huvudmanId: 'h', memberId: 'm' };
    const { types } = await service.get(reader);
    expect(types.map((t) => t.type)).toEqual(TYPES_BY_ROLE.SCHOOL_ADMIN);
    expect(types.every((t) => t.enabled)).toBe(true);
    expect(prisma.queryWithRls).not.toHaveBeenCalled();
  });

  it('lists nothing for a role it does not know', async () => {
    await expect(service.get(as('SERVICE'))).resolves.toEqual({ types: [] });
  });

  it('replaces the caller’s own set: deletes by their id, then writes the new rows', async () => {
    const result = await service.put({ optOut: ['SCHEDULE_CHANGED', 'LESSON_ROOM_CHANGED'] }, as('GUARDIAN'));
    expect(tx.notificationOptOut.deleteMany).toHaveBeenCalledWith({ where: { userId: USER } });
    expect(tx.notificationOptOut.createMany).toHaveBeenCalledWith({
      data: [
        { userId: USER, schoolId: SCHOOL, type: 'SCHEDULE_CHANGED' },
        { userId: USER, schoolId: SCHOOL, type: 'LESSON_ROOM_CHANGED' },
      ],
    });
    expect(result.types.find((t) => t.type === 'SCHEDULE_CHANGED')).toEqual({ type: 'SCHEDULE_CHANGED', enabled: false, required: false });
    // Never an unfiltered delete.
    for (const call of tx.notificationOptOut.deleteMany.mock.calls) expect(call[0]).toEqual({ where: { userId: USER } });
  });

  it('clears the set with an empty list and writes no rows', async () => {
    await service.put({ optOut: [] }, as('STUDENT'));
    expect(tx.notificationOptOut.deleteMany).toHaveBeenCalledWith({ where: { userId: USER } });
    expect(tx.notificationOptOut.createMany).not.toHaveBeenCalled();
  });

  it.each([
    ['GUARDIAN', 'ABSENCE_UNREPORTED', NOTIFICATION_TYPE_REQUIRED],
    ['TEACHER', 'LESSON_COVER_WITHDRAWN', NOTIFICATION_TYPE_REQUIRED],
    ['SCHOOL_ADMIN', 'LESSON_COVER_WITHDRAWN', NOTIFICATION_TYPE_REQUIRED],
    ['STUDENT', 'ABSENCE_UNREPORTED', NOTIFICATION_TYPE_NOT_OFFERED],
    ['GUARDIAN', 'ROOM_BOOKING_DECIDED', NOTIFICATION_TYPE_NOT_OFFERED],
    // A teacher is told when the week's timetable changes under them; an administrator who does not teach holds no lesson.
    ['SCHOOL_ADMIN', 'SCHEDULE_CHANGED', NOTIFICATION_TYPE_NOT_OFFERED],
    // A teacher's own report of an absence is offered to the school's administrators (the e-mail, K6), and to nobody else.
    ['TEACHER', 'TEACHER_ABSENCE_REPORTED', NOTIFICATION_TYPE_NOT_OFFERED],
    ['GUARDIAN', 'TEACHER_ABSENCE_REPORTED', NOTIFICATION_TYPE_NOT_OFFERED],
    ['STUDENT', 'TEACHER_ABSENCE_REPORTED', NOTIFICATION_TYPE_NOT_OFFERED],
  ])('refuses a %s choosing %s with %s, writing nothing', async (role, type, code) => {
    const error = await service.put({ optOut: [type] }, as(role)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code, params: { type } });
    expect(prisma.withRls).not.toHaveBeenCalled();
  });

  // Administratör som lärare (Users.teaches): the teacher's four notices are written for a person who is counted as one,
  // so the switches are offered to that person, and to nobody else: not to an administrator who does not teach, not COVER_REQUESTED.
  describe('an administrator who teaches (Users.teaches)', () => {
    const FOUR = ['SCHEDULE_CHANGED', 'LESSON_PUPIL_MOVED', 'LEAVE_REQUESTED', 'LESSON_REPORT_REMINDER'];
    const teaching = (teaches: boolean | undefined) =>
      testUser({ role: 'SCHOOL_ADMIN' as never, userId: USER, schoolId: SCHOOL, ...(teaches === undefined ? {} : { teaches }) });

    it('is offered the administrator’s types and the teacher’s four, in that order, and not the cover request, which is never theirs (SP409)', () => {
      expect(typesFor('SCHOOL_ADMIN', true)).toEqual([...TYPES_BY_ROLE.SCHOOL_ADMIN, ...FOUR]);
      expect(typesFor('SCHOOL_ADMIN', true)).not.toContain('COVER_REQUESTED');
      // Every other combination is the role's own list, the same array: the mark is read for an administrator only.
      expect(typesFor('SCHOOL_ADMIN', false)).toBe(TYPES_BY_ROLE.SCHOOL_ADMIN);
      expect(typesFor('SCHOOL_ADMIN', undefined)).toBe(TYPES_BY_ROLE.SCHOOL_ADMIN);
      expect(typesFor('TEACHER', true)).toBe(TYPES_BY_ROLE.TEACHER);
      expect(typesFor('GUARDIAN', true)).toBe(TYPES_BY_ROLE.GUARDIAN);
      expect(typesFor('STUDENT', true)).toBe(TYPES_BY_ROLE.STUDENT);
      // The four are the teacher's: not an invention here.
      for (const type of FOUR) expect(TYPES_BY_ROLE.TEACHER).toContain(type);
    });

    it('lists the four, on, beside the administrator’s own, and the required ones as an administrator’s', async () => {
      const { types } = await service.get(teaching(true));
      expect(types.map((t) => t.type)).toEqual([...TYPES_BY_ROLE.SCHOOL_ADMIN, ...FOUR]);
      expect(types.filter((t) => FOUR.includes(t.type)).every((t) => t.enabled && !t.required)).toBe(true);
      expect(types.filter((t) => t.required).map((t) => t.type)).toEqual(['LESSON_COVER_WITHDRAWN', 'SUPERVISION_COVER', 'SUPERVISION_COVER_WITHDRAWN']);
      // Not marked: the list as it was.
      const plain = await service.get(teaching(false));
      expect(plain.types.map((t) => t.type)).toEqual(TYPES_BY_ROLE.SCHOOL_ADMIN);
    });

    it('may turn them off, and the answer says so', async () => {
      const chosen = ['LEAVE_REQUESTED', 'LESSON_REPORT_REMINDER', 'LESSON_PUPIL_MOVED', 'SCHEDULE_CHANGED'];
      const result = await service.put({ optOut: chosen }, teaching(true));
      expect(tx.notificationOptOut.createMany).toHaveBeenCalledWith({ data: chosen.map((type) => ({ userId: USER, schoolId: SCHOOL, type })) });
      expect(result.types.filter((t) => FOUR.includes(t.type)).map((t) => t.enabled)).toEqual([false, false, false, false]);
    });

    it.each([
      ['an administrator who does not teach', false, 'LEAVE_REQUESTED'],
      ['an administrator with no mark in their principal', undefined, 'LESSON_REPORT_REMINDER'],
      ['an administrator who does not teach', false, 'LESSON_PUPIL_MOVED'],
      ['an administrator who teaches', true, 'COVER_REQUESTED'],
    ])('refuses %s choosing %s as not offered, writing nothing', async (_who, teaches, type) => {
      const error = await service.put({ optOut: [type] }, teaching(teaches)).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({ code: NOTIFICATION_TYPE_NOT_OFFERED, params: { type } });
      expect(prisma.withRls).not.toHaveBeenCalled();
    });
  });

  it('knows which notices are delivered regardless', () => {
    expect(deliveredRegardless('ABSENCE_UNREPORTED', {})).toBe(true);
    expect(deliveredRegardless('LESSON_COVER_WITHDRAWN', {})).toBe(true);
    // Rastvakt i vardagen: a pass booked or withdrawn reaches the vikarie whatever they chose.
    expect(deliveredRegardless('SUPERVISION_COVER', {})).toBe(true);
    expect(deliveredRegardless('SUPERVISION_COVER_WITHDRAWN', {})).toBe(true);
    expect(deliveredRegardless('LESSON_SUBSTITUTE', { cover: true })).toBe(true);
    expect(deliveredRegardless('LESSON_SUBSTITUTE', {})).toBe(false);
    expect(deliveredRegardless('LESSON_SUBSTITUTE', { cover: 'true' })).toBe(false);
    expect(deliveredRegardless('LESSON_CANCELLED', {})).toBe(false);
    expect(isChoosingRole('GUARDIAN')).toBe(true);
    expect(isChoosingRole('constructor')).toBe(false);
  });
});
