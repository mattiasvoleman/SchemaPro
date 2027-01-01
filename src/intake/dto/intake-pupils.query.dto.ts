import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { PUPIL_GAP_CODES, type PupilGapCode } from '../intake';

export class IntakePupilsQuery {
  /** Which of the two gaps that are about pupils. */
  @IsIn(PUPIL_GAP_CODES)
  gap!: PupilGapCode;

  /** The läsår that follows the active one; without it the active one is read. */
  @IsOptional()
  @IsUUID('4')
  academicYearId?: string;
}
