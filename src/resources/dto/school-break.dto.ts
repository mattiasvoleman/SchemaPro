import { BreakKind } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsCalendarDate } from './is-calendar-date';

/**
 * Lov och studiedagar: a named, inclusive range of whole days the school is
 * not teaching.
 *
 * Both dates are required, unlike a teaching requirement's optional period. A
 * lov with an open end is not a lov, it is the school closing indefinitely,
 * and the column is NOT NULL for the same reason. A single day is
 * `startDate === endDate`.
 */
export class CreateSchoolBreakDto {
  @IsUUID('4')
  academicYearId!: string;

  /**
   * What the school calls it. Trimmed and non-empty is a CHECK on the table;
   * repeated here so the answer names the field instead of arriving as a raw
   * constraint violation, which `rethrowPrismaError` has no mapping for and
   * which therefore leaves as a 500.
   */
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsEnum(BreakKind)
  kind?: BreakKind;

  /**
   * `@IsCalendarDate` rather than `@IsDateString`, for the reasons that
   * decorator's own module spells out: the column is a DATE with no room for a
   * time of day, and a bare shape check lets 2026-02-30 through to be silently
   * rolled over to 2026-03-02 — which for a lov means a week of lessons
   * deleted one day off from the week the admin meant.
   */
  @IsCalendarDate()
  startDate!: string;

  /** Inclusive: the last day the school is closed, not the day it reopens. */
  @IsCalendarDate()
  endDate!: string;

  /**
   * Narrows the break to a span of years — prao for åk 9, a studiedag for the
   * lower ones. Both null (or both omitted) means the whole school, which is
   * what a lov almost always is; the table CHECKs that it is all or nothing.
   *
   * Same 0-12 bounds as an availability constraint's GRADE_LEVEL span, and
   * deliberately the same shape: a year is a property of a group's members, so
   * there is no row to point at and the pair has to carry itself.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  minGradeLevel?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  maxGradeLevel?: number | null;

  /** Put lessons back on the days this opens, where they are published and have not begun. Default true. */
  @IsOptional()
  @IsBoolean()
  fill?: boolean;

  /** Tell pupils, guardians and teachers what this closed and opened, one notice each. Default true. */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

/**
 * Every field optional, and `undefined` means "leave it" while an explicit
 * `null` on the grade pair means "make it school-wide again" — the same
 * distinction the requirement DTOs make for their period, and the service
 * keeps it. The academic year is absent on purpose: moving a lov to another
 * läsår is not an edit, it is a different lov, and allowing it would let the
 * range escape the year it was validated against by changing the other side.
 */
export class UpdateSchoolBreakDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsEnum(BreakKind)
  kind?: BreakKind;

  @IsOptional()
  @IsCalendarDate()
  startDate?: string;

  @IsOptional()
  @IsCalendarDate()
  endDate?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  minGradeLevel?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  maxGradeLevel?: number | null;

  /** Put lessons back on the days this opens, where they are published and have not begun. Default true. */
  @IsOptional()
  @IsBoolean()
  fill?: boolean;

  /** Tell pupils, guardians and teachers what this closed and opened, one notice each. Default true. */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

/**
 * One row of a calendar the school applies at once (Skolans kalender): a lov
 * to make, or, with an `id`, a lov of the same läsår to move.
 *
 * The same fields and the same rules as CreateSchoolBreakDto; the row names
 * its own year through the list it sits in, not through a field of its own, so
 * a list cannot spread over two läsår.
 */
export class CalendarBreakDto {
  /** A lov of this läsår to change to the dates and name here, instead of making another. */
  @IsOptional()
  @IsUUID('4')
  id?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsEnum(BreakKind)
  kind?: BreakKind;

  @IsCalendarDate()
  startDate!: string;

  @IsCalendarDate()
  endDate!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  minGradeLevel?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  maxGradeLevel?: number | null;
}

/**
 * A calendar to apply, or, with `dryRun`, to count: how many lessons it would
 * take out of the published calendar, with nothing written.
 *
 * At most 200 rows: a läsår's lov, its red days and a studiedag a month are a
 * few dozen, and a file of a municipality's whole decade is not one call.
 */
export class ApplySchoolCalendarDto {
  @IsUUID('4')
  academicYearId!: string;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CalendarBreakDto)
  breaks!: CalendarBreakDto[];

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  /** Put lessons back on the days this opens, where they are published and have not begun. Default true. */
  @IsOptional()
  @IsBoolean()
  fill?: boolean;

  /** Tell pupils, guardians and teachers what this closed and opened, one notice each. Default true. */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

/**
 * The same change a save would make, asked about first: rows as the calendar
 * takes them (with an `id` to move one), and ids to remove.
 */
export class PreviewSchoolBreaksDto {
  @IsUUID('4')
  academicYearId!: string;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CalendarBreakDto)
  breaks!: CalendarBreakDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('4', { each: true })
  removeIds?: string[];
}
