import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BoardFillController } from '../board-fill.controller';
import { AskEngineDto, FILL_MAX_BRICKS } from './fill.dto';

/*
 * FRÅGA MOTORN (E7b), the body and the door: what the DTO lets through (`hold` holds at most what Ta in takes in) and the status the door answers with (200: a question is no creation, which is the
 * POST default's 201).
 */

const UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const key = (nth: number): string => `${UUID}|-|60|${nth}`;
const body = (over: Record<string, unknown> = {}) => plainToInstance(AskEngineDto, { academicYearId: UUID, scope: 'SCHOOL', ...over });
const hold = (count: number) => Array.from({ length: count }, (_, index) => ({ key: key(index + 1), dayOfWeek: 2, startTime: '09:00' }));

describe('AskEngineDto.hold', () => {
  it('takes a question with no hold, and one with as many held bricks as Ta in takes in, and no more', async () => {
    expect(await validate(body())).toEqual([]);
    expect(await validate(body({ hold: hold(FILL_MAX_BRICKS) }))).toEqual([]);
    const over = await validate(body({ hold: hold(FILL_MAX_BRICKS + 1) }));
    expect(over.map((error) => error.property)).toEqual(['hold']);
  });
});

describe('the door of the question', () => {
  it('answers 200 and not the 201 of a POST that makes something: a question makes nothing', () => {
    expect(Reflect.getMetadata('__httpCode__', BoardFillController.prototype.askEngine)).toBe(200);
  });
});
