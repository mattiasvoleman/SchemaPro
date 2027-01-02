import { ArrayUnique, IsArray, IsDateString, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateIf } from 'class-validator';
import { EXEMPTABLE_RULES, type ExemptableRule } from '../lesson-exemption';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** An extra lesson on one date (G6): what the dialog has chosen. The room is always said, `null` for none. */
export class ExtraLessonPreviewDto {
  @IsUUID('4')
  subjectId!: string;

  /** A class or a teaching group, of the läsår the date lies in. */
  @IsUUID('4')
  studentGroupId!: string;

  @IsUUID('4')
  teacherId!: string;

  @IsOptional()
  @IsUUID('4')
  coTeacherId?: string | null;

  @ValidateIf((body: ExtraLessonPreviewDto) => body.roomId !== null)
  @IsUUID('4')
  roomId!: string | null;

  @Matches(DATE, { message: 'date must be YYYY-MM-DD.' })
  @IsDateString({ strict: true })
  date!: string;

  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  @Matches(TIME, { message: 'endTime must be HH:MM, 00:00–23:59.' })
  endTime!: string;
}

/** The write: the same, why (it is said in the e-mail to the homes), and the rules of the board answered Lägg ändå. */
export class ExtraLessonDto extends ExtraLessonPreviewDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(EXEMPTABLE_RULES, { each: true })
  accept?: ExemptableRule[];
}
