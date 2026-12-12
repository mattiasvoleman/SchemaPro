import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CardTimeDto, MergeBlockCardDto, SplitBlockCardDto } from './block-card-split.dto';
import { MoveBlockCardDto } from './block-card.dto';
import { CreateMasterLessonDto } from './create-master-lesson.dto';
import { MassEditPatchDto } from './mass-edit.dto';
import { ExpectedLessonDto, UpdateMasterLessonDto } from './update-master-lesson.dto';

/*
 * A CLOCK IS A CLOCK (g490 L-3): `HH:MM` with an hour to 23 and minutes to 59, on every body that writes a lesson's time. The pattern the hand edit's bodies had was `\d{2}:\d{2}`, which let
 * "24:50" through the validator; parseTimeString then read it as 00:50 (`setUTCHours(24, 50)` rolls over into the next day's 00:50), and "startTime must be before endTime" was said of a
 * lesson that was never given that time. The two bodies that ask (POST /judge, possible times) had the strict one already.
 */

type Body = new () => object;
const BODIES: ReadonlyArray<[string, Body]> = [
  ['CreateMasterLessonDto', CreateMasterLessonDto],
  ['UpdateMasterLessonDto', UpdateMasterLessonDto],
  ['ExpectedLessonDto', ExpectedLessonDto],
  ['MoveBlockCardDto', MoveBlockCardDto],
  ['SplitBlockCardDto', SplitBlockCardDto],
  ['CardTimeDto', CardTimeDto],
  ['MergeBlockCardDto', MergeBlockCardDto],
  ['MassEditPatchDto', MassEditPatchDto],
];

/** The properties of a body that failed validation, when only the ones the body names are asked. */
const failing = async (body: Body, input: object): Promise<string[]> =>
  (await validate(plainToInstance(body, input), { skipMissingProperties: true })).filter((error) => error.constraints?.['matches'] !== undefined).map((error) => error.property);

describe.each(BODIES)('%s: a clock is HH:MM, 00:00 to 23:59', (_name, body) => {
  it.each(['24:00', '24:50', '29:15', '08:60', '8:15', '08:15:00', '0815', ''])('refuses %p as a start and as an end', async (value) => {
    await expect(failing(body, { startTime: value })).resolves.toEqual(['startTime']);
    await expect(failing(body, { endTime: value })).resolves.toEqual(['endTime']);
  });

  it.each(['00:00', '08:15', '19:59', '23:59'])('takes %p as a start and as an end', async (value) => {
    await expect(failing(body, { startTime: value, endTime: value })).resolves.toEqual([]);
  });
});

describe('the sentence', () => {
  it('names the range, as the two bodies that ask do', async () => {
    const errors = await validate(plainToInstance(CreateMasterLessonDto, { startTime: '24:50' }), { skipMissingProperties: true });
    expect(errors.find((error) => error.property === 'startTime')?.constraints?.['matches']).toBe('startTime must be HH:MM, 00:00–23:59.');
  });
});
