import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { EXEMPTABLE_RULES, type ExemptableRule } from '../lesson-exemption';
import { LeftLessonDto } from './block-card.dto';
import { ExpectedLessonDto } from './update-master-lesson.dto';

const TIME = /^\d{2}:\d{2}$/;

/**
 * The most lessons one mass edit takes, and the most the page lets a selection hold (`web/lib/mass-edit.ts`, `MASS_EDIT_MAX`, held equal to this by a test that reads this file).
 * The request holds the year's lock for 15 s at most (MASS_EDIT_MAX_HOLD_MS, mass-edit.service.ts) and a lesson that goes costs 35 to 70 statements (a card's lesson fewer), so what fits is a
 * matter of the round trip to the database and not of the lessons: measured by g544 and g545, a hundred lessons fit at 2 ms and not at 5; at 10 ms about 38 fit in the review's school and
 * about 19 in a school of eight classes. The round trip to the production database is not measured, and 20 is the number until it is: a request with more is a 400 at once, and not a
 * 409 MASS_EDIT_TIMED_OUT after fifteen seconds of holding the lock. One lesson short of fitting at 10 ms in the larger school is still a 409 with nothing written, and says so.
 */
export const MASS_EDIT_MAX_ITEMS = 20;

/**
 * What one lesson of a mass edit is changed to (E5b, Flera på en gång). The fields are those of `PATCH /master-lessons/:id` that a selection of lessons is
 * changed in together, and each means what it means there: a lesson that goes to another time is judged as a hand edit is, locked as a moved lesson is, and
 * logged and announced as one. Only the fields that name what comes back (a restore of the values the lessons held) are here, so that every change has an undo
 * that is the same request.
 */
export class MassEditPatchDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek?: number;

  @IsOptional()
  @Matches(TIME, { message: 'startTime must be HH:MM.' })
  startTime?: string;

  @IsOptional()
  @Matches(TIME, { message: 'endTime must be HH:MM.' })
  endTime?: string;

  /** `null` takes the room away. */
  @IsOptional()
  @IsUUID('4')
  roomId?: string | null;

  @IsOptional()
  @IsUUID('4')
  teacherId?: string | null;

  @IsOptional()
  @IsUUID('4')
  coTeacherId?: string | null;

  @IsOptional()
  @IsBoolean()
  isLocked?: boolean;

  /** Sets the lesson aside, or (with the day and the time it is to stand at) puts it back. */
  @IsOptional()
  @IsBoolean()
  isParked?: boolean;

  /** As on a single lesson's PATCH: false leaves the published calendar alone. */
  @IsOptional()
  @IsBoolean()
  propagate?: boolean;

  /**
   * UNDANTAG MED FLIT, as on a single lesson's PATCH: the rules of the board the lesson stands against on purpose, for the time it is given. It is here for the undo: a
   * lesson moved out of the time it was exempt for loses the exemption (the judge ends it), and the request that puts it back must be able to say it again.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EXEMPTABLE_RULES.length)
  @IsIn(EXEMPTABLE_RULES, { each: true })
  exempt?: ExemptableRule[];

  /** What the page saw of this lesson (Säkerhetsnät): a lesson that is not as seen is `STALE`, and nothing of it is written. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ExpectedLessonDto)
  expected?: ExpectedLessonDto;
}

/**
 * What the undo of a block card's move says beside the lessons' own patches (g535 L-7): the lessons of the block that the move took along or let join, and the lock it put on the
 * block. A card is found among the items by the lessons standing together (the block's, in one slot, all named); this is said on ONE lesson of it, the first, and has the meaning
 * the same words have on `POST /master-lessons/block-card`: `follow` (the block on the same times that the move took with it), `leave` (the lessons of the block that stood where the
 * card landed and joined it, each with the owner it had) and `unlock` (the lessons whose lock the move put on, to be taken off again).
 */
const lowerEach = ({ value }: { value: unknown }) => (Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry.toLowerCase() : entry)) : value);

/** The lessons a card leaves where they stand, each with the id spelled the way the database prints it (as `follow` and `unlock` are): the card move compares it with the lessons' own ids. */
const lowerLeft = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((entry: unknown) => (entry !== null && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string' ? Object.assign(entry, { id: (entry as { id: string }).id.toLowerCase() }) : entry)) : value;

export class MassEditCardDto {
  // Spelled the way the database prints them, as `lessonId` is: the card move compares these with the lessons' own ids.
  @IsOptional()
  @Transform(lowerEach)
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  follow?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LeftLessonDto)
  @Transform(lowerLeft)
  leave?: LeftLessonDto[];

  @IsOptional()
  @Transform(lowerEach)
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  unlock?: string[];
}

export class MassEditItemDto {
  // Spelled the way the database prints it: a UUID may be sent in capitals (IsUUID takes both), and the service finds the lesson by the printed one, so that the
  // same lesson named in two spellings is named twice (400) and a lesson in capitals is found and not a TypeError (500).
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID('4')
  lessonId!: string;

  // A lesson without what it is changed to is no request (and a validator that only walks what is there lets it by, to a TypeError in the service).
  @IsObject()
  @ValidateNested()
  @Type(() => MassEditPatchDto)
  patch!: MassEditPatchDto;

  /** The undo of a card's move, on one lesson of the card (MassEditCardDto). */
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MassEditCardDto)
  card?: MassEditCardDto;
}

export const MASS_EDIT_ON_CLASH = ['CANCEL', 'PARK'] as const;
export type MassEditOnClash = (typeof MASS_EDIT_ON_CLASH)[number];

/**
 * A change of many lessons in ONE transaction: a safety version first, then each lesson written through the hand edit's own write (judged, locked, logged,
 * announced and asked about in Direkt as a single lesson is), then the answer. What the lessons that cannot go are told: `CANCEL` (the default) writes
 * nothing and says how many go and how many do not, and `PARK` writes the rest and sets those aside on the tray. `dryRun` asks the question without writing:
 * the answer is what the same request would do now, for it is the same request, run and rolled back.
 */
export class MassEditDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MASS_EDIT_MAX_ITEMS)
  // `@ValidateNested({ each: true })` alone lets an element that is a list or a number through (it validates what is there and `[]` has nothing in it): the service then reads
  // `undefined` for a lesson and the database answers 500. As for `patch` below.
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => MassEditItemDto)
  items!: MassEditItemDto[];

  @IsOptional()
  @IsIn(MASS_EDIT_ON_CLASH)
  onClash?: MassEditOnClash;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  /** What the safety version is called; the page says what the change was. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  versionName?: string;
}
