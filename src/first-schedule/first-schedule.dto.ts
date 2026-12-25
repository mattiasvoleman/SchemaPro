import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsUUID, Min } from 'class-validator';

export class FirstScheduleStartDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  @IsNotEmpty()
  academicYearId!: string;

  @ApiPropertyOptional({ description: 'Whether the run may also move the lessons that already stand. A locked lesson is never moved. Off: it moves only what it laid itself.' })
  @IsOptional()
  @IsBoolean()
  mayMoveStanding?: boolean;
}

export class FirstScheduleLatestQuery {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  @IsNotEmpty()
  academicYearId!: string;
}

export class FirstScheduleUndoDto {
  @ApiPropertyOptional({ description: 'The count a RESTORE_LOSES_HAND_WORK answer gave, sent back to say the hand work may be lost (Direkt).' })
  @IsOptional()
  @IsInt()
  @Min(0)
  confirmHandChanged?: number;
}
