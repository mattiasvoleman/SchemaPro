import { Controller, INestApplication, Post } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { LessonExclusionInterceptor } from '../src/calendar/lesson-exclusion';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { PrismaService } from '../src/database/prisma.service';

/*
 * D1: the answer a route gives when the database refuses a double booking at COMMIT (ML409, 20270331090000), through the interceptor and the filter that every route has.
 * The write is a stand-in: the refusal is the error the adapter reports for a failed COMMIT (an Error named DriverAdapterError whose cause carries the code), which
 * is what every road that writes a lesson ends in. scripts/test/probe-dubbelbokning.ts holds the real thing against Postgres.
 */

const LESSON = '3f1b7c52-0a6e-4f0e-9b3a-1d2c3e4f5a6b';
const OTHER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

function refusedAtCommit(kind: 'TEACHER' | 'ROOM' | 'GROUP'): Error {
  const error = new Error('driver adapter error');
  error.name = 'DriverAdapterError';
  (error as Error & { cause?: unknown }).cause = {
    originalCode: 'ML409',
    originalMessage: `ML409 ${kind}: lesson ${LESSON} stands against lesson ${OTHER}`,
    detail: `kind=${kind} lessonId=${LESSON} otherLessonId=${OTHER}`,
  };
  return error;
}

@Controller('double-booking')
class DoubleBookingController {
  @Post('teacher')
  teacher(): never {
    throw refusedAtCommit('TEACHER');
  }

  @Post('room')
  room(): never {
    throw refusedAtCommit('ROOM');
  }

  @Post('other')
  other(): never {
    throw new Error('something else');
  }
}

describe('A write the database refused as a double booking (e2e)', () => {
  let app: INestApplication;
  let reads: jest.Mock;

  const boot = async (found: unknown, withInterceptor = true) => {
    reads = jest.fn(async () => found);
    const prisma = { withRls: (_user: unknown, fn: (tx: unknown) => unknown) => fn({ masterLesson: { findUnique: reads } }) };
    const module = await Test.createTestingModule({
      controllers: [DoubleBookingController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        ...(withInterceptor ? [{ provide: APP_INTERCEPTOR, useClass: LessonExclusionInterceptor }] : []),
      ],
    }).compile();
    app = module.createNestApplication();
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { authId: 'a', schoolId: 's' };
      next();
    });
    await app.init();
  };

  afterEach(async () => {
    await app.close();
  });

  it('answers 409 MASTER_LESSON_REFUSED with the reason and the lesson it stood against, as a hand edit answers a clash', async () => {
    await boot({
      id: OTHER,
      dayOfWeek: 2,
      startTime: new Date('1970-01-01T09:00:00.000Z'),
      endTime: new Date('1970-01-01T10:00:00.000Z'),
      studentGroupId: 'g1',
      subject: { name: 'Matematik' },
      studentGroup: { name: '7A' },
      extraGroups: [],
    });
    const response = await request(app.getHttpServer()).post('/double-booking/teacher').expect(409);
    expect(response.body).toMatchObject({
      status: 409,
      code: 'MASTER_LESSON_REFUSED',
      params: { reason: 'TEACHER', otherKind: 'LESSON', className: '7A', subjectName: 'Matematik', day: 2, start: '09:00', end: '10:00' },
    });
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('still answers 409 with its code and its reason when the other lesson is gone', async () => {
    await boot(null);
    const response = await request(app.getHttpServer()).post('/double-booking/room').expect(409);
    expect(response.body).toMatchObject({ status: 409, code: 'MASTER_LESSON_REFUSED', params: { reason: 'ROOM' } });
    expect(response.body.params.className).toBeUndefined();
  });

  it('still answers 409 with its code and its reason, and reads no lesson, on a route the interceptor does not cover: the filter is the net under it (the harness of the other e2e specs has no interceptor)', async () => {
    await boot(null, false);
    const response = await request(app.getHttpServer()).post('/double-booking/teacher').expect(409);
    expect(response.body).toMatchObject({ status: 409, code: 'MASTER_LESSON_REFUSED', params: { reason: 'TEACHER' } });
    expect(response.body.params.className).toBeUndefined();
    expect(reads).not.toHaveBeenCalled();
  });

  it('leaves every other failure as it was: a 500, and no read', async () => {
    await boot(null);
    await request(app.getHttpServer()).post('/double-booking/other').expect(500);
    expect(reads).not.toHaveBeenCalled();
  });
});
