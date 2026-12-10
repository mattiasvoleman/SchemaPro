import { Type } from 'class-transformer';
import { IsObject, IsOptional, IsUUID, Matches, ValidateIf, ValidateNested } from 'class-validator';
import { UpdateMasterLessonDto } from './update-master-lesson.dto';

/**
 * A date as `YYYY-MM-DD` and nothing else (E6-2). `IsDateString({ strict: true })` lets a timestamp through ("2026-11-02T00:00:00Z" is a date string), and a week's identity
 * is its Monday, a day: the cut is at a day, never at an instant. A date that has the form and does not exist (2027-02-29) is refused by the module (INVALID_DATE).
 */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = 'ett datum som ÅÅÅÅ-MM-DD, utan klockslag';

/** Delar en lektion från en vecka: `from` är veckans måndag, och med `to` (en dag i perioden: veckan rundas upp till söndagen) delas lektionen i tre. */
export class SplitMasterLessonDto {
  @Matches(DAY, { message: `from: ${DAY_MESSAGE}` })
  from!: string;

  @IsOptional()
  @Matches(DAY, { message: `to: ${DAY_MESSAGE}` })
  to?: string | null;

  /**
   * Ändringen som den del som gäller från `from` får (E6-3), i samma transaktion som delningen: nekar domaren den rullas delningen tillbaka, så att ett nej aldrig lämnar två halvor. Samma kropp som en
   * `PATCH` av lektionen. Veckorna sätter delningen, så `recurrence`, `startDate` och `endDate` tas inte emot. Inte `@IsOptional()`: den släpper igenom `null`, och en ändring som inte är ett föremål nekas.
   */
  @ValidateIf((_object, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateMasterLessonDto)
  change?: UpdateMasterLessonDto;
}

/** Slår ihop två halvor av en lektion: den första (den som börjar först) behåller sitt id och den andra går upp i den. */
export class MergeMasterLessonsDto {
  @IsUUID('4')
  firstId!: string;

  @IsUUID('4')
  secondId!: string;
}
