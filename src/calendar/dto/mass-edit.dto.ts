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
 * The most lessons a request takes when it changes THE LOCK AND NOTHING ELSE (E5b, webben 2): every patch says `isLocked` (and how: `propagate`, `expected`, and `exempt`, which the
 * undo of an unlock says again) and no other field. Such a lesson is not asked of the judge (it stands where it stands), so it costs the same in every school, and the cost is measured
 * (a throwaway Postgres 17, statements counted where pg sends them; `scripts/test/probe-mangd.ts` (mg-ai) holds the count): 13 statements for each lesson locked or unlocked, 14 for the
 * undo of it, and 32 for the undo of an unlock that ended an exemption (the exemption is said again and the judge is asked), over 14 for the version and the lock of the year.
 * A request is counted in UNITS, a lesson 1 and a lesson that carries an exemption (said, or about to be ended by an unlock) 2, and may hold `MASS_EDIT_MAX_LOCK_UNITS`. At 70 units the
 * dearest request is 35 lessons with an exemption (35 × 32 + 14 = 1 134 statements) and the largest 70 without (70 × 14 + 14 = 994): 11.3 s at 10 ms to the database against the 15 s the
 * request may hold the year, and the margin is for a round trip slower than that. It goes in one transaction and is never divided: a request that is cut in two is not atomic and has two
 * undos. A card is the lessons of its whole block (the page counts them before it asks).
 */
export const MASS_EDIT_MAX_LOCK_UNITS = 70;
/** The most items the DTO lets through at all: one unit each. What a request that changes more than the lock may hold is 20 (`MASS_EDIT_MAX_ITEMS`), and the service says so. */
export const MASS_EDIT_MAX_LOCK_ITEMS = MASS_EDIT_MAX_LOCK_UNITS;

/** The fields of a patch that a request which only changes the lock may say. */
const LOCK_FIELDS = new Set(['isLocked', 'propagate', 'expected', 'exempt']);

/** Whether a patch changes the lock and nothing else (it says `isLocked`, and no field beyond those that say how and what the page saw). */
export function isLockOnly(patch: object): boolean {
  const named = Object.entries(patch).filter(([, value]) => value !== undefined);
  return named.some(([field]) => field === 'isLocked') && named.every(([field]) => LOCK_FIELDS.has(field));
}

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

export const MASS_EDIT_ON_CLASH = ['CANCEL', 'PARK', 'KEEP'] as const;
export type MassEditOnClash = (typeof MASS_EDIT_ON_CLASH)[number];

/**
 * A change of many lessons in ONE transaction: a safety version first, then each lesson written through the hand edit's own write (judged, locked, logged,
 * announced and asked about in Direkt as a single lesson is), then the answer. What the lessons that cannot go are told: `CANCEL` (the default) writes
 * nothing and says how many go and how many do not, `PARK` writes the rest and sets those aside on the tray, and `KEEP` writes the rest and leaves those as they are. `dryRun` asks the
 * question without writing: the answer is what the same request would do now, for it is the same request, run and rolled back.
 */
export class MassEditDto {
  @IsArray()
  @ArrayMinSize(1)
  // In Swedish and with the numbers, for a client that is not the page (which keeps its selection to what a request takes): the validator's own sentence is English and names no cap. What a
  // request may hold depends on what it changes, and the service says that (20, or 80 units when only the lock is changed); this is the most any request holds.
  @ArrayMaxSize(MASS_EDIT_MAX_LOCK_ITEMS, {
    message: `items: högst ${MASS_EDIT_MAX_ITEMS} lektioner åt gången, och högst ${MASS_EDIT_MAX_LOCK_ITEMS} när bara låset ändras.`,
  })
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

  /**
   * The lessons the question (the dry run) said clash: the ids of every lesson it refused, whatever for. The write is held to the answer it was sent for: with `PARK` or `KEEP`, a lesson
   * that clashes now and is not in this list is a lesson the question said goes, and nothing is written (409 MASS_EDIT_ANSWER_CHANGED, with the new numbers and names). A lesson in the list
   * that goes now is written and said (`noLongerClashing`). Left out, the request is judged as it stands and what clashes is set aside or left as `onClash` says.
   */
  @IsOptional()
  @Transform(lowerEach)
  @IsArray()
  @ArrayMaxSize(MASS_EDIT_MAX_LOCK_ITEMS)
  @IsUUID('4', { each: true })
  expectedClashing?: string[];

  /** What the safety version is called; the page says what the change was. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  versionName?: string;
}
