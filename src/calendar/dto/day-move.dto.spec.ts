import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DayMoveDto, DayMovePreviewDto } from './day-move.dto';

const ROOM = '0b7a9a52-9d6a-4f53-9b1e-7d1f1a3c5e11';
const body = { date: '2027-03-25', startTime: '13:00', endTime: '14:00', roomId: ROOM };
const refused = async (dto: new () => object, over: Record<string, unknown>): Promise<string[]> =>
  (await validate(plainToInstance(dto, { ...body, ...over }))).map((error) => error.property);

describe('DayMovePreviewDto', () => {
  it('takes a date, two clocks and a room or none', async () => {
    expect(await refused(DayMovePreviewDto, {})).toEqual([]);
    expect(await refused(DayMovePreviewDto, { roomId: null })).toEqual([]);
  });

  it('takes no room left out, no instant for a date, no date that does not exist and no clock past the day', async () => {
    expect(await refused(DayMovePreviewDto, { roomId: undefined })).toEqual(['roomId']);
    expect(await refused(DayMovePreviewDto, { date: '2027-03-25T13:00:00Z' })).toEqual(['date']);
    expect(await refused(DayMovePreviewDto, { date: '2027-02-30' })).toEqual(['date']);
    expect(await refused(DayMovePreviewDto, { startTime: '24:00', endTime: '9:00' })).toEqual(['startTime', 'endTime']);
  });
});

describe('the place an Ångra starts from', () => {
  const place = { date: '2027-03-25', startTime: '13:00', endTime: '14:00', roomId: null };

  it('is a whole place, or none', async () => {
    expect(await refused(DayMovePreviewDto, { from: place })).toEqual([]);
    expect(await refused(DayMoveDto, { version: 'abc', from: { ...place, roomId: ROOM } })).toEqual([]);
    expect(await refused(DayMovePreviewDto, { from: { ...place, startTime: '9' } })).toEqual(['from']);
    expect(await refused(DayMovePreviewDto, { from: { date: place.date } })).toEqual(['from']);
    expect(await refused(DayMovePreviewDto, { from: 'x' })).toEqual(['from']);
    expect(await refused(DayMovePreviewDto, { from: [] })).toEqual(['from']);
  });
});

describe('DayMoveDto', () => {
  it('wants the version the preview answered', async () => {
    expect(await refused(DayMoveDto, {})).toEqual(['version']);
    expect(await refused(DayMoveDto, { version: 'abc' })).toEqual([]);
  });

  it('accepts only the ramtid and the meal, each once', async () => {
    expect(await refused(DayMoveDto, { version: 'abc', accept: ['FRAME', 'LUNCH'] })).toEqual([]);
    expect(await refused(DayMoveDto, { version: 'abc', accept: ['GRADE_RULE'] })).toEqual(['accept']);
    expect(await refused(DayMoveDto, { version: 'abc', accept: ['FRAME', 'FRAME'] })).toEqual(['accept']);
    expect(await refused(DayMoveDto, { version: 'abc', accept: 'FRAME' })).toEqual(['accept']);
  });
});
