import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/** The most lessons one hand-over names: the lessons of two Ta in (FILL_MAX_BRICKS laid and FILL_MAX_MOVED moved each) with room to spare. */
export const FILL_RELEASE_MAX_LESSONS = 500;

/** POST /board-fill/release: "Lås upp omgången". The lessons a Ta in laid or moved, handed to the engine as its own (E13). */
export class FillReleaseDto {
  @IsUUID('4')
  academicYearId!: string;

  /** The lessons the Ta in answered with (`laid[].lessonId` and `moved[]`), and any others the school wants to hand over. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FILL_RELEASE_MAX_LESSONS)
  @IsUUID('4', { each: true })
  lessonIds!: string[];

  /** What the version saved before the write is called. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  versionName?: string;
}
