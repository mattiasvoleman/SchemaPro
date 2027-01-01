import { IsIn, IsUUID, ValidateIf } from 'class-validator';
import { BulkIdsDto, lowerCaseId } from '../../common/bulk';
import { IsCalendarDate } from '../../resources/dto/is-calendar-date';

export class PlanPupilChangeDto {
  /** A start (the pupil is in no class yet), a class change, or the end of the pupil's time at school. */
  @IsIn(['START', 'MOVE', 'END'])
  kind!: 'START' | 'MOVE' | 'END';

  /** START and MOVE: the first day in the class. END: the last day at school. */
  @IsCalendarDate()
  date!: string;

  /** The class of a START or a MOVE; an END takes none. */
  @ValidateIf((dto: PlanPupilChangeDto) => dto.kind !== 'END')
  @IsUUID('4')
  studentGroupId?: string;
}

/** Massflytt from a day: one class and one day for many pupils (src/common/bulk.ts). */
export class BulkPlanMoveDto extends BulkIdsDto {
  @lowerCaseId
  @IsUUID('4')
  studentGroupId!: string;

  /** The first day in the class. */
  @IsCalendarDate()
  date!: string;
}
