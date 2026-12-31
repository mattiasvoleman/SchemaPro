import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsOptional, IsUUID } from 'class-validator';

/** Each lesson is judged by itself, inside one transaction: a longer list is asked in several calls. */
export const MAX_STANDING_LESSONS = 50;

export class StandingStopsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'lessonIds: minst en lektion.' })
  @ArrayMaxSize(MAX_STANDING_LESSONS, { message: `lessonIds: högst ${MAX_STANDING_LESSONS} lektioner åt gången.` })
  @ArrayUnique({ message: 'lessonIds: en lektion bara en gång.' })
  @IsUUID('4', { each: true, message: 'lessonIds: lektionerna anges med sina id.' })
  lessonIds!: string[];
}

export class StandingStopsQueryDto {
  /** `1`: also answer a lesson that has nothing against it but an absent teacher (`open`). Asked for: a page that does not know the word would say such a lesson clashes. */
  @IsOptional()
  @IsIn(['1'], { message: 'open: 1 eller utelämnat.' })
  open?: '1';
}
