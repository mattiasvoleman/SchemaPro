import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MergeMasterLessonsDto, SplitMasterLessonDto } from './split-master-lesson.dto';

/*
 * E6-2: `from` and `to` are days. `IsDateString({ strict: true })` lets a timestamp through, and a week's identity is its Monday: a cut at an instant is no cut.
 */

const errorsOf = async (plain: object) => (await validate(plainToInstance(SplitMasterLessonDto, plain))).map((error) => error.property).sort();

describe('SplitMasterLessonDto', () => {
  it.each([['2026-11-02'], ['2027-02-29' /* the form of a date: that it exists is the module's INVALID_DATE */]])('takes %s as `from`', async (from) => {
    expect(await errorsOf({ from })).toEqual([]);
  });

  it.each([
    ['a timestamp', '2026-11-02T00:00:00.000Z'],
    ['a date and a clock', '2026-11-02 08:00'],
    ['a week number', '2026-W45'],
    ['a text', 'måndag'],
    ['an empty string', ''],
    ['a date with a single digit', '2026-1-2'],
  ])('refuses %s as `from`', async (_name, from) => {
    expect(await errorsOf({ from })).toEqual(['from']);
  });

  it('refuses a `from` that is not given, a number, and a `to` that is a timestamp', async () => {
    expect(await errorsOf({})).toEqual(['from']);
    expect(await errorsOf({ from: 20261102 })).toEqual(['from']);
    expect(await errorsOf({ from: '2026-11-02', to: '2026-11-13T23:59:59Z' })).toEqual(['to']);
  });

  it('takes a `to` that is a day, nothing, or null', async () => {
    expect(await errorsOf({ from: '2026-11-02', to: '2026-11-13' })).toEqual([]);
    expect(await errorsOf({ from: '2026-11-02' })).toEqual([]);
    expect(await errorsOf({ from: '2026-11-02', to: null })).toEqual([]);
  });
});

describe('SplitMasterLessonDto, the change a cut may carry (E6-3)', () => {
  const cut = { from: '2026-11-02' };

  it('takes a change a PATCH would take, and none', async () => {
    expect(await errorsOf({ ...cut, change: { dayOfWeek: 2, startTime: '10:00', teacherId: null } })).toEqual([]);
    expect(await errorsOf(cut)).toEqual([]);
  });

  it.each([
    ['null', null],
    ['a list', []],
    ['a text', 'tisdag'],
    ['a time that is no time', { startTime: 'tio' }],
    ['a day outside the week', { dayOfWeek: 8 }],
  ])('refuses a change that is %s', async (_name, change) => {
    expect(await errorsOf({ ...cut, change })).toEqual(['change']);
  });
});

describe('MergeMasterLessonsDto', () => {
  const merge = async (plain: object) => (await validate(plainToInstance(MergeMasterLessonsDto, plain))).map((error) => error.property).sort();

  it('wants two ids that are UUIDs', async () => {
    expect(await merge({ firstId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', secondId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' })).toEqual([]);
    expect(await merge({ firstId: 'x', secondId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' })).toEqual(['firstId']);
    expect(await merge({})).toEqual(['firstId', 'secondId']);
  });
});
