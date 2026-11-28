import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';

/** Saves a named snapshot of the current master timetable. */
export class CreateScheduleVersionDto {
  @IsUUID('4')
  academicYearId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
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
}

/** Byter namn på en version (E9). Allt annat i en version är en ögonblicksbild och ändras inte. */
export class RenameScheduleVersionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;
}
