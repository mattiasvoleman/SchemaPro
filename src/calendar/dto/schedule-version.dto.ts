import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

/** A name has a character a reader can see: not blanks and not the zero-width and other format characters (requireVersionName). */
const VISIBLE = /[^\s\p{Cf}͏ᅟᅠ឴឵⠀ㅤﾠ]/u;
const VISIBLE_MESSAGE = 'name: a version needs a name you can see.';

/** Saves a named snapshot of the current master timetable. */
export class CreateScheduleVersionDto {
  @IsUUID('4')
  academicYearId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(VISIBLE, { message: VISIBLE_MESSAGE })
  name!: string;
}

/**
 * What the school has accepted when it restores a version: how many published lessons somebody had worked on it knows the restore takes
 * (restore-calendar.ts, requireHandWorkAccepted). Sent back from the refusal that said the number (409 RESTORE_LOSES_HAND_WORK); left out, it is
 * none, which a restore that takes no such lesson does not need more than.
 */
export class RestoreScheduleVersionDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  confirmHandChanged?: number;

  /** What the year's grundschema held when the thing being taken back was done (grundschema-state.ts): another value now is a 409 RESTORE_CHANGED_SINCE and nothing is restored. */
  @IsOptional()
  @Matches(/^[0-9a-f]{32}$/, { message: 'expectedState: 32 hexadecimal digits.' })
  expectedState?: string;
}

/** Byter namn på en version (E9). Allt annat i en version är en ögonblicksbild och ändras inte. */
export class RenameScheduleVersionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(VISIBLE, { message: VISIBLE_MESSAGE })
  name!: string;
}
