import { ArrayMaxSize, IsArray, IsUUID, Matches, ValidateIf } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** More posts, uppdrag or passes than one teacher has; only holds the size of what is looked at. */
export const HANDOVER_ITEMS_MAX = 2000;

/**
 * Pröva en överlämning (V2a): who leaves, who takes over, from which day. Each list chooses what goes along, by id; absent means all of it and an empty list none. Two successors are two
 * handovers, one after the other, each with its own choice.
 */
export class HandoverPreviewDto {
  @IsUUID('4')
  academicYearId!: string;

  @IsUUID('4')
  fromTeacherId!: string;

  @IsUUID('4')
  toTeacherId!: string;

  @Matches(DAY, { message: 'fromDate: ett datum som ÅÅÅÅ-MM-DD, utan klockslag' })
  fromDate!: string;

  /** The timplanspost (TeachingRequirement) ids whose teaching changes hands; the grundschema lessons follow their posts. */
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(HANDOVER_ITEMS_MAX)
  @IsUUID('4', { each: true })
  requirementIds?: string[];

  /**
   * The lessons that belong to none of the leaving teacher's posts (answered as `postless`): given by hand, or of another teacher's post. Absent: they go when every post does, the whole
   * tjänst. A second handover, when no post is left, chooses them here.
   */
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(HANDOVER_ITEMS_MAX)
  @IsUUID('4', { each: true })
  lessonIds?: string[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(HANDOVER_ITEMS_MAX)
  @IsUUID('4', { each: true })
  dutyIds?: string[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(HANDOVER_ITEMS_MAX)
  @IsUUID('4', { each: true })
  supervisionShiftIds?: string[];

  /** The classes (StudentGroup ids) whose klasslärarskap goes along. */
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(HANDOVER_ITEMS_MAX)
  @IsUUID('4', { each: true })
  classGroupIds?: string[];

  /** The exams whose tentamensvakt goes along. */
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(HANDOVER_ITEMS_MAX)
  @IsUUID('4', { each: true })
  examIds?: string[];
}

/** Starta överlämningen (V2b2): the choice Pröva was asked about, and the hash of its answer, so that what starts is what was read. */
export class HandoverStartDto extends HandoverPreviewDto {
  /** `hash` of the answer of `POST /api/v1/teacher-handovers/preview`. */
  @Matches(/^[0-9a-f]{64}$/, { message: 'hash: svaret från Pröva' })
  hash!: string;
}

export class HandoverRunQuery {
  @IsUUID('4')
  academicYearId!: string;
}
