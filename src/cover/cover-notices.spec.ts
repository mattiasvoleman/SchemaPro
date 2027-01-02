import type { PrismaClient } from '@prisma/client';
import { sendNotices, type Gathered } from './cover-notices';
import type { PendingNotice } from './cover-decisions';

/** The vikarie's notices of one press: one for a week with two or more bookings (G5c), and for an Ångra (D9) also one for a week with two or more vikariepass taken away; as before for one. */

const STOCKHOLM = 'Europe/Stockholm';
const lessons = [
  { id: 'wed', startsAt: new Date('2027-01-13T09:00:00.000Z'), studentGroupId: 'g', roomId: null, subjectId: 'en' },
  { id: 'mon', startsAt: new Date('2027-01-11T07:00:00.000Z'), studentGroupId: 'g', roomId: 'r', subjectId: 'ma' },
  { id: 'later', startsAt: new Date('2027-01-18T07:00:00.000Z'), studentGroupId: 'g', roomId: 'r', subjectId: 'ma' },
];

const tx = (noted: string[] = []) =>
  ({
    calendarLesson: { findMany: jest.fn().mockResolvedValue(lessons) },
    subject: { findMany: jest.fn().mockResolvedValue([{ id: 'ma', name: 'Matematik' }, { id: 'en', name: 'Engelska' }]) },
    studentGroup: { findMany: jest.fn().mockResolvedValue([{ id: 'g', name: '7A' }]) },
    room: { findMany: jest.fn().mockResolvedValue([{ id: 'r', name: 'B204' }]) },
    $queryRaw: jest.fn().mockResolvedValue(noted.map((id) => ({ id }))),
  }) as unknown as PrismaClient;

const booked: PendingNotice[] = [
  { kind: 'COVER', userId: 'vik', lessonId: 'wed' },
  { kind: 'WITHDRAWN', userId: 'old', lessonId: 'wed' },
  { kind: 'COVER', userId: 'vik', lessonId: 'mon' },
  { kind: 'COVER', userId: 'vik', lessonId: 'later' },
];

const tell = async (gathered: Gathered, noted: string[] = [], notices: readonly PendingNotice[] = booked) => {
  const notifications = { notifyUsers: jest.fn().mockResolvedValue(undefined) };
  await sendNotices(notifications, tx(noted), 'school', STOCKHOLM, notices, 'key', gathered);
  return notifications.notifyUsers.mock.calls.map(([, notice]) => notice);
};

describe('sendNotices, by week', () => {
  it('tells the week’s bookings once, where the first of them comes, and the rest as before', async () => {
    const told = await tell(['COVER'], ['mon']);
    expect(told.map((notice) => [notice.userIds, notice.type, notice.meta.lessonCount ?? 1, notice.idempotencyKey])).toEqual([
      [['vik'], 'LESSON_SUBSTITUTE', 2, 'key:WEEK:2027-01-11:COVER'],
      [['old'], 'LESSON_COVER_WITHDRAWN', 1, 'key:wed:old:WITHDRAWN'],
      [['vik'], 'LESSON_SUBSTITUTE', 1, 'key:later:vik:COVER'],
    ]);
    const [week] = told;
    expect(week.meta).toEqual({
      subjectName: 'Matematik',
      startsAt: '2027-01-11T07:00:00.000Z',
      cover: true,
      groupName: '7A',
      roomName: 'B204',
      lessonCount: 2,
      week: 2,
      lessons: [
        { subjectName: 'Matematik', startsAt: '2027-01-11T07:00:00.000Z', groupName: '7A', roomName: 'B204' },
        { subjectName: 'Engelska', startsAt: '2027-01-13T09:00:00.000Z', groupName: '7A', roomName: '—' },
      ],
    });
    expect(week.email).toEqual({
      subject: 'Vikariepass vecka 2: 2 lektioner',
      body:
        'Du är inbokad som vikarie på 2 lektioner vecka 2:\n\n' +
        'mån 11 jan 08:00 Matematik, 7A, B204 (notis till dig)\n' +
        'ons 13 jan 10:00 Engelska, 7A, —' +
        '\n\nDär det står notis till dig har lektionens lärare lämnat en. Du läser den på lektionen i Rastra.',
    });
  });

  it('does not count a lesson taken from somebody into their week of bookings', async () => {
    const notifications = { notifyUsers: jest.fn().mockResolvedValue(undefined) };
    const both: PendingNotice[] = [
      { kind: 'COVER', userId: 'vik', lessonId: 'mon' },
      { kind: 'WITHDRAWN', userId: 'vik', lessonId: 'wed' },
    ];
    await sendNotices(notifications, tx(), 'school', STOCKHOLM, both, 'key', ['COVER', 'WITHDRAWN']);
    expect(notifications.notifyUsers.mock.calls.map(([, notice]) => [notice.type, notice.meta.lessonCount])).toEqual([
      ['LESSON_SUBSTITUTE', undefined],
      ['LESSON_COVER_WITHDRAWN', undefined],
    ]);
  });

  it('tells one notice for each booking without it, as the single assignment does', async () => {
    const told = await tell([]);
    expect(told.map((notice) => [notice.type, notice.meta.lessons])).toEqual([
      ['LESSON_SUBSTITUTE', undefined],
      ['LESSON_COVER_WITHDRAWN', undefined],
      ['LESSON_SUBSTITUTE', undefined],
      ['LESSON_SUBSTITUTE', undefined],
    ]);
  });

  const withdrawn: PendingNotice[] = [
    { kind: 'WITHDRAWN', userId: 'vik', lessonId: 'wed' },
    { kind: 'WITHDRAWN', userId: 'vik', lessonId: 'mon' },
    { kind: 'WITHDRAWN', userId: 'vik', lessonId: 'later' },
  ];

  it('tells a week’s vikariepass that an Ångra took away in one notice (D9), and one of another week as before', async () => {
    const told = await tell(['COVER', 'WITHDRAWN'], ['mon'], withdrawn);
    expect(told.map((notice) => [notice.userIds, notice.type, notice.meta.lessonCount ?? 1, notice.idempotencyKey])).toEqual([
      [['vik'], 'LESSON_COVER_WITHDRAWN', 2, 'key:WEEK:2027-01-11:WITHDRAWN'],
      [['vik'], 'LESSON_COVER_WITHDRAWN', 1, 'key:later:vik:WITHDRAWN'],
    ]);
    const [week, single] = told;
    expect(week.meta).toEqual({
      subjectName: 'Matematik',
      startsAt: '2027-01-11T07:00:00.000Z',
      groupName: '7A',
      roomName: 'B204',
      lessonCount: 2,
      week: 2,
      lessons: [
        { subjectName: 'Matematik', startsAt: '2027-01-11T07:00:00.000Z', groupName: '7A', roomName: 'B204' },
        { subjectName: 'Engelska', startsAt: '2027-01-13T09:00:00.000Z', groupName: '7A', roomName: '—' },
      ],
    });
    // Nothing about who was away or why, and nothing about a note on a pass they do not take.
    expect(week.email).toEqual({
      subject: 'Vikariepass avbokade vecka 2: 2 lektioner',
      body:
        '2 av dina vikariepass vecka 2 är avbokade. Du behöver inte komma på dem:\n\n' +
        'mån 11 jan 08:00 Matematik, 7A, B204\n' +
        'ons 13 jan 10:00 Engelska, 7A, —',
    });
    expect(single.meta).toEqual({ subjectName: 'Matematik', startsAt: '2027-01-18T07:00:00.000Z', groupName: '7A', roomName: 'B204' });
    expect(single.email.subject).toBe('Vikariepasset är avbokat: Matematik mån 18 jan 08:00');
  });

  it('leaves the withdrawals one for each lesson where only bookings are gathered (a press that puts vikarier in)', async () => {
    const told = await tell(['COVER'], [], withdrawn);
    expect(told.map((notice) => notice.meta.lessons)).toEqual([undefined, undefined, undefined]);
  });

  it('says a week’s passes given back and taken away apart, each person their own', async () => {
    const told = await tell(['COVER', 'WITHDRAWN'], [], [
      { kind: 'WITHDRAWN', userId: 'vik', lessonId: 'mon' },
      { kind: 'COVER', userId: 'vik', lessonId: 'wed' },
      { kind: 'WITHDRAWN', userId: 'vik', lessonId: 'later' },
      { kind: 'WITHDRAWN', userId: 'old', lessonId: 'wed' },
    ]);
    expect(told.map((notice) => [notice.userIds[0], notice.type, notice.meta.lessons])).toEqual([
      ['vik', 'LESSON_COVER_WITHDRAWN', undefined],
      ['vik', 'LESSON_SUBSTITUTE', undefined],
      ['vik', 'LESSON_COVER_WITHDRAWN', undefined],
      ['old', 'LESSON_COVER_WITHDRAWN', undefined],
    ]);
  });
});
