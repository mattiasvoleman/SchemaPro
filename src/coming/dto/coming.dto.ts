import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { INSTANT } from '../../lesson-log/dto/lesson-log.dto';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value);

/** The longest title and details the database takes (the CHECKs of 20270419090000), in characters. */
export const COMING_TITLE_MAX = 120;
export const COMING_DETAILS_MAX = 1000;
/** The range of the school's limit (ComingTaskSettings_weeklyLimit_range). */
export const WEEKLY_LIMIT_MIN = 1;
export const WEEKLY_LIMIT_MAX = 20;

export const COMING_KINDS = ['EXAM', 'HAND_IN'] as const;
export type ComingKind = (typeof COMING_KINDS)[number];

/** GET /api/v1/coming: staff's list; `groupId` with a class's halves. */
export class ComingListQueryDto {
  @IsOptional()
  @Matches(ISO_DATE, { message: 'from: ett datum ÅÅÅÅ-MM-DD.' })
  from?: string;

  @IsOptional()
  @Matches(ISO_DATE, { message: 'to: ett datum ÅÅÅÅ-MM-DD.' })
  to?: string;

  @IsOptional()
  @Transform(lower)
  @IsUUID('4', { message: 'groupId: ange vilken klass eller grupp.' })
  groupId?: string;
}

/** GET /api/v1/family/coming: one pupil's, as the family sees it. */
export class FamilyComingQueryDto {
  @Transform(lower)
  @IsUUID('4', { message: 'studentId: ange vilken elev.' })
  studentId!: string;

  @IsOptional()
  @Matches(ISO_DATE, { message: 'from: ett datum ÅÅÅÅ-MM-DD.' })
  from?: string;

  @IsOptional()
  @Matches(ISO_DATE, { message: 'to: ett datum ÅÅÅÅ-MM-DD.' })
  to?: string;
}

/** GET /api/v1/coming/warning: the warning a task would give, before it is saved. */
export class ComingWarningQueryDto {
  @Transform(lower)
  @IsUUID('4', { message: 'groupId: ange vilken klass eller grupp.' })
  groupId!: string;

  @Transform(lower)
  @IsUUID('4', { message: 'subjectId: ange vilket ämne.' })
  subjectId!: string;

  @Matches(ISO_DATE, { message: 'date: ett datum ÅÅÅÅ-MM-DD.' })
  date!: string;

  /** The task being moved, so that it is not counted twice. */
  @IsOptional()
  @Transform(lower)
  @IsUUID('4', { message: 'taskId: ange vilken uppgift.' })
  taskId?: string;
}

/** POST /api/v1/coming/tasks. The service trims, and refuses a title over more than one line. */
export class CreateComingTaskDto {
  @Transform(lower)
  @IsUUID('4', { message: 'groupId: ange vilken klass eller grupp.' })
  groupId!: string;

  @Transform(lower)
  @IsUUID('4', { message: 'subjectId: ange vilket ämne.' })
  subjectId!: string;

  @IsIn(COMING_KINDS, { message: 'kind: EXAM eller HAND_IN.' })
  kind!: ComingKind;

  @IsString({ message: 'title: text.' })
  @MaxLength(COMING_TITLE_MAX, { message: `title: högst ${COMING_TITLE_MAX} tecken.` })
  title!: string;

  @IsOptional()
  @IsString({ message: 'details: text.' })
  @MaxLength(COMING_DETAILS_MAX, { message: `details: högst ${COMING_DETAILS_MAX} tecken.` })
  details?: string | null;

  @Matches(ISO_DATE, { message: 'dueDate: ett datum ÅÅÅÅ-MM-DD.' })
  dueDate!: string;
}

/**
 * PUT /api/v1/coming/tasks/:id. What is absent stays; `details` null removes them. The group and the subject are not changed: that is another task.
 * `basis` is the task's `updatedAt` as the form saw it (409 COMING_TASK_STALE); absent, nothing is checked.
 */
export class UpdateComingTaskDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(COMING_KINDS, { message: 'kind: EXAM eller HAND_IN.' })
  kind?: ComingKind;

  @ValidateIf((_, value) => value !== undefined)
  @IsString({ message: 'title: text.' })
  @MaxLength(COMING_TITLE_MAX, { message: `title: högst ${COMING_TITLE_MAX} tecken.` })
  title?: string;

  @IsOptional()
  @IsString({ message: 'details: text.' })
  @MaxLength(COMING_DETAILS_MAX, { message: `details: högst ${COMING_DETAILS_MAX} tecken.` })
  details?: string | null;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(ISO_DATE, { message: 'dueDate: ett datum ÅÅÅÅ-MM-DD.' })
  dueDate?: string;

  /** Called off (Utgår), or back. */
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean({ message: 'cancelled: true eller false.' })
  cancelled?: boolean;

  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: 'basis: när uppgiften ändrades senast, eller null.' })
  @Matches(INSTANT, { message: 'basis: när uppgiften ändrades senast, eller null.' })
  basis?: string | null;
}

/**
 * PUT /api/v1/coming/settings: the school's weekly limit (null for no warning) and the daily summary, each when it is to change. What is left out stays as it is,
 * so that a card saves its own field and not what it read of the other's; a body with neither is refused.
 */
export class PutComingSettingsDto {
  @ValidateIf((dto: PutComingSettingsDto, value) => value !== null && (value !== undefined || dto.dailyDigest === undefined))
  @IsInt({ message: 'weeklyLimit: ett heltal, eller null.' })
  @Min(WEEKLY_LIMIT_MIN, { message: `weeklyLimit: minst ${WEEKLY_LIMIT_MIN}.` })
  @Max(WEEKLY_LIMIT_MAX, { message: `weeklyLimit: högst ${WEEKLY_LIMIT_MAX}.` })
  weeklyLimit?: number | null;

  /** Kommande's daily summary to pupils and guardians. Left out: as it is. */
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean({ message: 'dailyDigest: sant eller falskt.' })
  dailyDigest?: boolean;
}
