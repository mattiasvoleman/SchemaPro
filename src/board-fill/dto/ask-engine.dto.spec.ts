import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AskEngineDto } from './fill.dto';

/*
 * FRÅGA MOTORN (E7b), the body: `basis` is the proposal's (the 32 hex characters a proposal has), and means something only beside `hold`.
 */

const UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const key = (nth: number): string => `${UUID}|-|60|${nth}`;
const body = (over: Record<string, unknown> = {}) => plainToInstance(AskEngineDto, { academicYearId: UUID, scope: 'SCHOOL', ...over });
const hold = (count: number) => Array.from({ length: count }, (_, index) => ({ key: key(index + 1), dayOfWeek: 2, startTime: '09:00' }));

describe('AskEngineDto.basis', () => {
  it('takes the basis of the proposal the bricks are held from as the 32 hex characters a proposal has, and nothing else (g570)', async () => {
    expect(await validate(body({ hold: hold(1), basis: 'a1'.repeat(16) }))).toEqual([]);
    for (const bad of ['', 'zz'.repeat(16), 'a1'.repeat(15), 'a1'.repeat(17), 7]) {
      expect((await validate(body({ hold: hold(1), basis: bad }))).map((error) => error.property)).toEqual(['basis']);
    }
  });
});
