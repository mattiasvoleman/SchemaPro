import 'reflect-metadata';
import { ValidationPipe, type ArgumentMetadata } from '@nestjs/common';
import { FILL_MAX_BRICKS, FILL_MAX_MOVED, FILL_MAX_MOVED_PER_BRICK, FillApplyDto, FillProposeDto } from './fill.dto';

/*
 * The limits of Ta in and of a question are decorators on the DTOs (ArrayMaxSize and Max), and the tests of the numbers read the constants. What the gateway does with a body one over each
 * is said here, through the pipe the app uses for every payload (app.module.ts APP_PIPE): the limit itself is let in and one more is refused, for the bricks Ta in takes in, the bricks a question names, the
 * lessons moved to a brick and the cap of moves.
 */
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: false } });
const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const YEAR = uuid(9);
const item = (n: number, moves = 0) => ({
  key: `${uuid(1)}|${uuid(2)}|60|${n}`,
  dayOfWeek: 1 + (n % 5),
  startTime: '09:00',
  roomId: null,
  ...(moves > 0 ? { moves: Array.from({ length: moves }, (_, at) => ({ lessonId: uuid(1000 + n * 10 + at), dayOfWeek: 2, startTime: '10:00' })) } : {}),
});
const ref = (n: number) => ({ postId: uuid(1), teacherId: uuid(2), minutes: 60, nth: n + 1 });

const asked = async (metatype: new () => object, body: object): Promise<{ ok: true } | { ok: false; messages: string[] }> => {
  const meta: ArgumentMetadata = { type: 'body', metatype: metatype as never, data: '' };
  try {
    await pipe.transform(body, meta);
    return { ok: true };
  } catch (error) {
    const response = (error as { getResponse: () => { message: string[] } }).getResponse();
    return { ok: false, messages: response.message };
  }
};

describe('the limits of Ta in and of a question, through the pipe', () => {
  const apply = (items: unknown[]) => ({ academicYearId: YEAR, basis: 'a'.repeat(32), items });

  it('lets in a Ta in of FILL_MAX_BRICKS bricks and refuses one more, naming the limit', async () => {
    expect(await asked(FillApplyDto, apply(Array.from({ length: FILL_MAX_BRICKS }, (_, index) => item(index))))).toEqual({ ok: true });
    expect(await asked(FillApplyDto, apply(Array.from({ length: FILL_MAX_BRICKS + 1 }, (_, index) => item(index))))).toEqual({ ok: false, messages: [`items must contain no more than ${FILL_MAX_BRICKS} elements`] });
  });

  it('lets in a question that names FILL_MAX_BRICKS bricks and refuses one more', async () => {
    const bricks = (count: number) => ({ academicYearId: YEAR, scope: 'BRICKS', bricks: Array.from({ length: count }, (_, index) => ref(index)) });
    expect(await asked(FillProposeDto, bricks(FILL_MAX_BRICKS))).toEqual({ ok: true });
    expect(await asked(FillProposeDto, bricks(FILL_MAX_BRICKS + 1))).toEqual({ ok: false, messages: [`bricks must contain no more than ${FILL_MAX_BRICKS} elements`] });
  });

  it('lets in three lessons moved for a brick and refuses four, and a cap of moves of 30 and refuses 31', async () => {
    expect(await asked(FillApplyDto, apply([item(0, FILL_MAX_MOVED_PER_BRICK)]))).toEqual({ ok: true });
    expect(await asked(FillApplyDto, apply([item(0, FILL_MAX_MOVED_PER_BRICK + 1)]))).toEqual({ ok: false, messages: [`items.0.moves must contain no more than ${FILL_MAX_MOVED_PER_BRICK} elements`] });
    expect(await asked(FillProposeDto, { academicYearId: YEAR, scope: 'SCHOOL', mayMove: { max: FILL_MAX_MOVED } })).toEqual({ ok: true });
    expect(await asked(FillProposeDto, { academicYearId: YEAR, scope: 'SCHOOL', mayMove: { max: FILL_MAX_MOVED + 1 } })).toEqual({ ok: false, messages: [`mayMove.max must not be greater than ${FILL_MAX_MOVED}`] });
  });
});
