import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';
import { LeftLessonDto } from './block-card.dto';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = 'ett datum som ÅÅÅÅ-MM-DD, utan klockslag';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The most lessons a card is cut with from a week alone (no `to`), the card of a block on the same times included: each is cut as well as moved, in one transaction, and the statements are held to the
 * budget (probe-blockdelning.ts (bd-i): 496/487 statements at 8 and 534/517 with pupils named on lessons somebody has taken over, of 585; with the hold of the card's published rows, g576 L-1).
 */
export const BLOCK_SPLIT_CAP = 8;

/**
 * The most lessons a card is cut with in a PERIOD (`to`), which is what the board sends: every lesson is cut in three and the Ångra puts them together with two merges, and a merge is the
 * dearest statement of the lot. Measured with a published year and four pupils named on lessons somebody has taken over, the split / the Ångra (probe-blockdelning.ts (bd-j)), of 585:
 * 5 lessons 400/489, 4+1 432/519, 3+2 431/518; 6 lessons 472/577 alone but 499/602 and 503/606 with the other block's; 7 lessons 547/668; 8 lessons 623/760 (6 and more
 * measured before the hold, which is two or three statements more).
 */
export const BLOCK_SPLIT_PERIOD_CAP = 5;

/** The lock a block's move puts on is the block's, every placed lesson of it: the most an Ångra takes off again (LockBlockDto's own bound). */
const UNLOCK_CAP = 500;

/**
 * Delar ett blockkort från en vecka (E6-5): kortets lektioner delas vid veckans måndag (`from`), och med `to` (en dag i periodens sista vecka) i tre, och flytten skrivs på delarna från veckan med
 * kortflyttens egen skrivning.
 */
export class SplitBlockCardDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'lessonIds: ett blockkort har minst en lektion.' })
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  lessonIds!: string[];

  @Matches(DAY, { message: `from: ${DAY_MESSAGE}` })
  from!: string;

  @IsOptional()
  @Matches(DAY, { message: `to: ${DAY_MESSAGE}` })
  to?: string | null;

  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek!: number;

  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  @Matches(TIME, { message: 'endTime must be HH:MM, 00:00–23:59.' })
  endTime!: string;

  @IsOptional()
  @IsBoolean()
  propagate?: boolean;
}

/** A card of the parts from the week, to be moved back, and what its move took in where it landed (`leave`, as a card move's undo names it). */
export class BlockCardPartDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BLOCK_SPLIT_CAP)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  lessonIds!: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LeftLessonDto)
  leave?: LeftLessonDto[];
}

/** A day and a clock: where a card stands. */
export class CardTimeDto {
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek!: number;

  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  @Matches(TIME, { message: 'endTime must be HH:MM, 00:00–23:59.' })
  endTime!: string;
}

/** A lesson as it was before the cut: the parts cut off it, to put back into it, and the owner and exemptions it had. */
export class BlockHalfDto {
  @IsUUID('4')
  keepId!: string;

  /** The part from the week and, of a period, the part after it. None when nothing stood before the week and the lesson was moved whole. */
  @IsArray()
  @ArrayMaxSize(2)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  partIds!: string[];

  @IsBoolean()
  isGenerated!: boolean;

  @IsArray()
  @ArrayMaxSize(2)
  @ArrayUnique()
  @IsIn(['FRAME', 'LUNCH'], { each: true })
  exemptFrom!: string[];
}

/** Ångra av en delning av ett blockkort: exakt det som delningen svarade (`undo`), allt i en transaktion eller inget. */
export class MergeBlockCardDto {
  @IsUUID('4')
  blockId!: string;

  /** Where the card stood before the move. */
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek!: number;

  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  @Matches(TIME, { message: 'endTime must be HH:MM, 00:00–23:59.' })
  endTime!: string;

  /** Where the split put the cards. An Ångra is refused (BLOCK_SPLIT_CHANGED) when a part no longer stands there: moving it back would take away what somebody did since (g686 F5). */
  @IsObject()
  @ValidateNested()
  @Type(() => CardTimeDto)
  moved!: CardTimeDto;

  /** The card's parts and, when a block on the same times moved with it, that card's. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2)
  @ValidateNested({ each: true })
  @Type(() => BlockCardPartDto)
  cards!: BlockCardPartDto[];

  /** The lessons the move locked: unlocked again. */
  @IsArray()
  @ArrayMaxSize(UNLOCK_CAP)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  unlock!: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BLOCK_SPLIT_CAP)
  @ValidateNested({ each: true })
  @Type(() => BlockHalfDto)
  halves!: BlockHalfDto[];

  @IsOptional()
  @IsBoolean()
  propagate?: boolean;
}
