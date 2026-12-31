import { Transform } from 'class-transformer';
import { IsBoolean, IsUUID } from 'class-validator';

const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value);

/** GET /api/v1/family/attendance. */
export class ChildAttendanceQueryDto {
  @Transform(lower)
  @IsUUID('4', { message: 'studentId: ange vilken elev.' })
  studentId!: string;
}

/** PUT /api/v1/guardian-attendance/settings. */
export class GuardianAttendanceSettingsDto {
  @IsBoolean({ message: 'shares must be true or false.' })
  shares!: boolean;
}
