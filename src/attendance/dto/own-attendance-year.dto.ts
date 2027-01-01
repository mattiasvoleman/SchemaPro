import { Transform } from 'class-transformer';
import { IsOptional, IsUUID } from 'class-validator';

/** GET /api/v1/attendance/mine/year. Without a läsår: today's. */
export class OwnAttendanceYearQueryDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID('4', { message: 'yearId: ange vilket läsår.' })
  yearId?: string;
}
