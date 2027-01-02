import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SearchDto } from './search.dto';

const failing = async (body: object): Promise<string[]> => (await validate(plainToInstance(SearchDto, body))).map((error) => error.property);

describe('SearchDto', () => {
  it('takes a text alone, and with it only PUPILS', async () => {
    expect(await failing({ text: 'Ek' })).toEqual([]);
    expect(await failing({ text: 'Ek', only: 'PUPILS' })).toEqual([]);
  });

  it.each(['pupils', 'TEACHERS', '', 1, ['PUPILS']])('refuses only: %p', async (only) => {
    expect(await failing({ text: 'Ek', only })).toEqual(['only']);
  });
});
