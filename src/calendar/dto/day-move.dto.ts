import { Type } from 'class-transformer';
import { ArrayUnique, IsArray, IsDateString, IsIn, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { EXEMPTABLE_RULES, type ExemptableRule } from '../lesson-exemption';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Where a lesson stands, or would stand, for its day (V1b). The room is always said, `null` for none: an absent one is not "the room it has". */
export class DayMovePlaceDto {
  @Matches(DATE, { message: 'date must be YYYY-MM-DD.' })
  @IsDateString({ strict: true })
  date!: string;

  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  @Matches(TIME, { message: 'endTime must be HH:MM, 00:00–23:59.' })
  endTime!: string;

  @ValidateIf((body: DayMovePlaceDto) => body.roomId !== null)
  @IsUUID('4')
  roomId!: string | null;
}

export class DayMovePreviewDto extends DayMovePlaceDto {
  /** Ångra: where the move it undoes put the lesson. The lesson must still stand there, or nothing is written. */
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => DayMovePlaceDto)
  from?: DayMovePlaceDto;
}

/** The write: the lesson as the preview saw it (`version`), and the rules of the board answered Flytta ändå. */
export class DayMoveDto extends DayMovePreviewDto {
  @IsString()
  @MaxLength(64)
  version!: string;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(EXEMPTABLE_RULES, { each: true })
  accept?: ExemptableRule[];
}

/** The day whose moved lessons are asked about where they stand. */
export class DayMoveStandingDto {
  @Matches(DATE, { message: 'date must be YYYY-MM-DD.' })
  @IsDateString({ strict: true })
  date!: string;
}
