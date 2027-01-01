import { IsIn, IsUUID, ValidateIf } from 'class-validator';
import { IsCalendarDate } from '../../resources/dto/is-calendar-date';

export class PlanPupilChangeDto {
  /** A class change, or the end of the pupil's time at school. A start (E3b) is not planned here. */
  @IsIn(['MOVE', 'END'])
  kind!: 'MOVE' | 'END';

  /** MOVE: the first day in the class. END: the last day at school. */
  @IsCalendarDate()
  date!: string;

  /** The class of a MOVE; an END takes none. */
  @ValidateIf((dto: PlanPupilChangeDto) => dto.kind === 'MOVE')
  @IsUUID('4')
  studentGroupId?: string;
}
