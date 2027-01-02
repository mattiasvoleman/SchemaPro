/**
 * boardNotices (G5c): each class notice goes to its own lesson's people and names, of a guardian's children, only those the lesson concerns; whoever decided is
 * left out of the teachers; a pupil moved off the lesson for the day is left out of the roster asked for.
 */
import type { PrismaClient } from '@prisma/client';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CalendarLessonsService } from './calendar-lessons.service';

describe('CalendarLessonsService.boardNotices', () => {
  const lesson = (id: string, group: string, movedOff: string[]) => ({
    id,
    schoolId: 'school',
    startsAt: new Date('2096-11-05T07:00:00.000Z'),
    subjectId: 'ma',
    studentGroupId: group,
    subject: { name: 'Matematik' },
    extraGroups: [],
    participants: [],
    movesFrom: movedOff.map((studentId) => ({ studentId })),
  });

  it('gives each lesson its own people and only its own of a guardian’s children, and leaves out whoever decided', async () => {
    const recipientsPerLesson = jest.fn().mockResolvedValue([
      ['a', 'g'],
      ['b', 'g'],
    ]);
    const childrenToName = jest.fn().mockResolvedValue(
      new Map([
        [
          'g',
          [
            { id: 'a', name: 'A' },
            { id: 'b', name: 'B' },
          ],
        ],
      ]),
    );
    const service = new CalendarLessonsService(
      {} as unknown as PrismaService,
      {} as unknown as RealtimeService,
      { recipientsPerLesson, childrenToName } as unknown as NotificationsService,
    );
    const tx = { calendarLesson: { findMany: jest.fn().mockResolvedValue([lesson('L1', '7A', ['x']), lesson('L2', '7B', [])]) } } as unknown as PrismaClient;

    const { classes } = await service.boardNotices(tx, {
      arriving: [],
      classes: [
        { lessonId: 'L1', type: 'LESSON_CANCELLED', teacherIds: ['t1', 'me'] },
        { lessonId: 'L2', type: 'LESSON_CANCELLED', teacherIds: ['t2'] },
      ],
      timezone: 'Europe/Stockholm',
      idempotencyKey: 'key',
      actorId: 'me',
    });

    expect(classes.map((notice) => notice.userIds)).toEqual([
      ['a', 'g', 't1'],
      ['b', 'g', 't2'],
    ]);
    expect(classes.map((notice) => notice.children?.get('g')?.map((child) => child.id))).toEqual([['a'], ['b']]);
    expect(recipientsPerLesson.mock.calls[0]![1].map((scope: { movedOffIds?: string[] }) => scope.movedOffIds)).toEqual([['x'], undefined]);
  });

  it('asks for the pupils a notice names beside those the lesson still names, each lesson with its own', async () => {
    const recipientsPerLesson = jest.fn().mockResolvedValue([[], []]);
    const service = new CalendarLessonsService(
      {} as unknown as PrismaService,
      {} as unknown as RealtimeService,
      { recipientsPerLesson, childrenToName: jest.fn().mockResolvedValue(new Map()) } as unknown as NotificationsService,
    );
    const first = { ...lesson('L1', '7A', []), participants: [{ studentId: 'stays' }] };
    const tx = { calendarLesson: { findMany: jest.fn().mockResolvedValue([first, lesson('L2', '7B', [])]) } } as unknown as PrismaClient;

    await service.boardNotices(tx, {
      arriving: [],
      classes: [
        { lessonId: 'L1', type: 'LESSON_CANCELLED', teacherIds: [], named: ['stays', 'moved'] },
        { lessonId: 'L2', type: 'LESSON_CANCELLED', teacherIds: [] },
      ],
      timezone: 'Europe/Stockholm',
      idempotencyKey: 'key',
    });

    const asked = recipientsPerLesson.mock.calls[0]![1] as Array<{ participantIds: string[] }>;
    expect(asked.map((scope) => [...new Set(scope.participantIds)])).toEqual([['stays', 'moved'], []]);
  });
});
