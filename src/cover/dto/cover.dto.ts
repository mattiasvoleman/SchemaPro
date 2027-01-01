import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import type { CoverWarning } from '../../calendar/calendar-lessons.service';
import type { StaffingWarning } from '../../staffing/staffing-checks';
import type { AbsencePhase } from '../teacher-absences.service';

/*
 * The cover board's DTOs. They mirror the CHECKs of 20261012090000–
 * 20261012110000 where a single field can say it; the cross-field rules (from
 * ≤ to, 186 local days, a start before an end on one day, an admin's
 * today−30, a teacher's today) are the service's, with the field named.
 *
 * NO FREE TEXT ON ANY WRITE HERE. An absence has a category, never a note; a
 * board decision carries no note (a note is shown to the class, so it would
 * be a reason shown to the class). forbidNonWhitelisted refuses a `note` or
 * a `reason` sent anyway.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value);

export const COVER_DECISION_KINDS = ['SUBSTITUTE', 'CANCELLED', 'SUPERVISED_STUDY', 'CO_TEACHER'] as const;
export type CoverDecisionKindValue = (typeof COVER_DECISION_KINDS)[number];
export const COVER_STATUSES = ['OPEN', 'COVERED', 'CANCELLED', 'HANDLED'] as const;
export type CoverStatusValue = (typeof COVER_STATUSES)[number];
export const POOL_PREFERENCES = ['PREFER', 'NEUTRAL', 'LAST_RESORT'] as const;

export class ListAbsencesQueryDto {
  @IsOptional()
  @Matches(ISO_DATE, { message: 'from: YYYY-MM-DD.' })
  from?: string;

  @IsOptional()
  @Matches(ISO_DATE, { message: 'to: YYYY-MM-DD.' })
  to?: string;

  @IsOptional()
  @Transform(lower)
  @IsUUID('4')
  userId?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  includeEnded?: 'true' | 'false';
}

export class CreateAbsenceDto {
  @Transform(lower)
  @IsUUID('4', { message: 'userId: läraren anges med sitt id.' })
  userId!: string;

  @Matches(ISO_DATE, { message: 'from: YYYY-MM-DD.' })
  from!: string;

  @Matches(ISO_DATE, { message: 'to: YYYY-MM-DD.' })
  to!: string;

  /** Part of a day: the time on the first day. Absent with endTime = whole days. */
  @IsOptional()
  @Matches(CLOCK, { message: 'startTime: HH:MM.' })
  startTime?: string;

  /** Part of a day: the time on the last day. */
  @IsOptional()
  @Matches(CLOCK, { message: 'endTime: HH:MM.' })
  endTime?: string;

  /** A category of the school's list; null or absent = "ej angiven". */
  @IsOptional()
  @ValidateIf((dto: CreateAbsenceDto) => dto.reasonId !== null)
  @Transform(lower)
  @IsUUID('4', { message: 'reasonId: orsaken anges med sitt id, eller null.' })
  reasonId?: string | null;
}

/** An admin's edit. There is no userId: an absence never changes person. */
export class UpdateAbsenceDto {
  @IsOptional()
  @Matches(ISO_DATE, { message: 'from: YYYY-MM-DD.' })
  from?: string;

  @IsOptional()
  @Matches(ISO_DATE, { message: 'to: YYYY-MM-DD.' })
  to?: string;

  @IsOptional()
  @ValidateIf((dto: UpdateAbsenceDto) => dto.startTime !== null)
  @Matches(CLOCK, { message: 'startTime: HH:MM, eller null för hela dagar.' })
  startTime?: string | null;

  @IsOptional()
  @ValidateIf((dto: UpdateAbsenceDto) => dto.endTime !== null)
  @Matches(CLOCK, { message: 'endTime: HH:MM, eller null för hela dagar.' })
  endTime?: string | null;

  @IsOptional()
  @ValidateIf((dto: UpdateAbsenceDto) => dto.reasonId !== null)
  @Transform(lower)
  @IsUUID('4', { message: 'reasonId: orsaken anges med sitt id, eller null.' })
  reasonId?: string | null;

  /** Undo the decisions on lessons the new period leaves (ABSENCE_HAS_DECISIONS otherwise). */
  @IsOptional()
  @IsBoolean()
  undoDecisionsOutside?: boolean;
}

export class EndAbsenceDto {
  /** The instant the absence ends (ISO 8601). */
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/, {
    message: 'at: en tidpunkt i ISO 8601, till exempel 2026-10-14T12:00:00Z.',
  })
  at!: string;

  @IsOptional()
  @IsBoolean()
  undoDecisions?: boolean;
}

export class WithdrawAbsenceDto {
  @IsOptional()
  @IsBoolean()
  undoDecisions?: boolean;
}

export class CreateReasonDto {
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MinLength(1, { message: 'label: orsaken behöver ett namn.' })
  @MaxLength(60, { message: 'label: högst 60 tecken.' })
  label!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  sortOrder?: number;
}

export class UpdateReasonDto {
  /** A label of the school's own; a built-in cannot be renamed, only archived. */
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MinLength(1, { message: 'label: orsaken behöver ett namn.' })
  @MaxLength(60, { message: 'label: högst 60 tecken.' })
  label?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export class CoverSettingsDto {
  @IsIn(POOL_PREFERENCES, { message: "poolPreference: 'PREFER', 'NEUTRAL' eller 'LAST_RESORT'." })
  poolPreference!: (typeof POOL_PREFERENCES)[number];

  @IsBoolean()
  teacherSelfReport!: boolean;
}

/** A board window: at most seven days (the service checks the span). */
export class BoardQueryDto {
  @Matches(ISO_DATE, { message: 'from: YYYY-MM-DD.' })
  from!: string;

  @Matches(ISO_DATE, { message: 'to: YYYY-MM-DD.' })
  to!: string;
}

export class DecisionDto {
  @Transform(lower)
  @IsUUID('4', { message: 'absenceId: frånvaron anges med sitt id.' })
  absenceId!: string;

  @IsIn(COVER_DECISION_KINDS, {
    message: "kind: 'SUBSTITUTE', 'CANCELLED', 'SUPERVISED_STUDY' eller 'CO_TEACHER'.",
  })
  kind!: CoverDecisionKindValue;

  /** Required for SUBSTITUTE, refused otherwise (the service names it). */
  @IsOptional()
  @Transform(lower)
  @IsUUID('4', { message: 'substituteId: vikarien anges med sitt id.' })
  substituteId?: string;

  /** The status the admin saw: a decision on anything else is COVER_STALE. */
  @IsIn(COVER_STATUSES, { message: "expected: 'OPEN', 'COVERED', 'CANCELLED' eller 'HANDLED'." })
  expected!: CoverStatusValue;
}

export const PASS_DECISION_KINDS = ['SUBSTITUTE', 'NO_COVER'] as const;
export const PASS_STATUSES = ['OPEN', 'COVERED', 'HANDLED'] as const;

/**
 * A decision on a rastvaktspass whose teacher is away (Rastvakt i vardagen,
 * 20261210090000): a vikarie takes it, or it is left without one.
 */
export class PassDecisionDto {
  @Transform(lower)
  @IsUUID('4', { message: 'absenceId: frånvaron anges med sitt id.' })
  absenceId!: string;

  @IsIn(PASS_DECISION_KINDS, { message: "kind: 'SUBSTITUTE' eller 'NO_COVER'." })
  kind!: (typeof PASS_DECISION_KINDS)[number];

  /** Required for SUBSTITUTE, refused otherwise (the service names it). */
  @IsOptional()
  @Transform(lower)
  @IsUUID('4', { message: 'substituteId: vikarien anges med sitt id.' })
  substituteId?: string;

  /** The status the admin saw: a decision on anything else is COVER_STALE. */
  @IsIn(PASS_STATUSES, { message: "expected: 'OPEN', 'COVERED' eller 'HANDLED'." })
  expected!: (typeof PASS_STATUSES)[number];
}

export class UndoQueryDto {
  @Transform(lower)
  @IsUUID('4', { message: 'absenceId: frånvaron anges med sitt id.' })
  absenceId!: string;
}

export class BulkItemDto {
  @Transform(lower)
  @IsUUID('4')
  lessonId!: string;

  @Transform(lower)
  @IsUUID('4')
  absenceId!: string;

  @IsIn(COVER_STATUSES)
  expected!: CoverStatusValue;
}

export class BulkDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200, { message: 'items: högst 200 lektioner åt gången.' })
  @ValidateNested({ each: true })
  @Type(() => BulkItemDto)
  items!: BulkItemDto[];

  @IsIn(['CANCELLED', 'SUPERVISED_STUDY', 'UNDO'], { message: "action: 'CANCELLED', 'SUPERVISED_STUDY' eller 'UNDO'." })
  action!: 'CANCELLED' | 'SUPERVISED_STUDY' | 'UNDO';
}

/**
 * Vikarie till markerade: at most so many rows at a time. The write reads and writes as sets (cover-substitute.service.ts), so what its transaction sends to the
 * database grows with the DATES of the rows, not with the rows: at this cap, sixty rows over five days are fifty calls, as many as five rows, the notices
 * aside (cover-substitute.service.spec.ts). The notices are written with the decision when it has not used too much of its time (NOTICES_IN_THE_DECISION_BEFORE_MS).
 * scripts/test/probe-fordela-dagen.ts (fd-i) counts the statements against a database, 126 at thirty-five rows and at sixty (2.5 s of the transaction's 60 at
 * 20 ms a statement), and holds them under 200.
 */
export const SUBSTITUTE_ROWS_MAX = 60;

export class SubstituteRowDto {
  @Transform(lower)
  @IsUUID('4')
  lessonId!: string;

  @Transform(lower)
  @IsUUID('4')
  absenceId!: string;

  /** Whether the row is ticked; left out, the server ticks it if there is nothing to warn about and nothing on it. */
  @IsOptional()
  @IsBoolean()
  take?: boolean;

  /** With `take`: the warning codes the row had when the person ticked it. A row with another is answered unticked. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  approved?: string[];
}

export class SubstitutePreviewDto {
  /** Left out: who can take how many of the rows. */
  @IsOptional()
  @Transform(lower)
  @IsUUID('4')
  substituteId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SUBSTITUTE_ROWS_MAX, { message: `items: högst ${SUBSTITUTE_ROWS_MAX} lektioner åt gången.` })
  @ValidateNested({ each: true })
  @Type(() => SubstituteRowDto)
  items!: SubstituteRowDto[];
}

export class SubstituteApplyRowDto {
  @Transform(lower)
  @IsUUID('4')
  lessonId!: string;

  @Transform(lower)
  @IsUUID('4')
  absenceId!: string;

  /** Written or not; a row not written is part of what the preview was built on all the same. */
  @IsBoolean()
  take!: boolean;

  /** Required of a row that is written: the preview's `fingerprint` of the warnings the person saw on it. */
  @ValidateIf((row: SubstituteApplyRowDto) => row.take === true || row.fingerprint !== undefined)
  @Matches(/^[0-9a-f]{64}$/, { message: 'fingerprint: radens varningar, som de kom.' })
  fingerprint?: string;
}

export class SubstituteApplyDto {
  @Matches(/^[0-9a-f]{64}$/, { message: 'basis: förslagets underlag, som det kom.' })
  basis!: string;

  @Transform(lower)
  @IsUUID('4')
  substituteId!: string;

  /** Every row the preview was asked about, ticked or not. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SUBSTITUTE_ROWS_MAX, { message: `items: högst ${SUBSTITUTE_ROWS_MAX} lektioner åt gången.` })
  @ValidateNested({ each: true })
  @Type(() => SubstituteApplyRowDto)
  items!: SubstituteApplyRowDto[];
}

export class CandidatesQueryDto {
  @Transform(lower)
  @IsUUID('4', { message: 'absenceId: frånvaron anges med sitt id.' })
  absenceId!: string;
}

export class ProposalDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  excludeUserIds?: string[];
}

export class ApplyItemDto {
  @Transform(lower)
  @IsUUID('4')
  lessonId!: string;

  @Transform(lower)
  @IsUUID('4')
  absenceId!: string;

  @Transform(lower)
  @IsUUID('4')
  userId!: string;
}

export class ApplyDto {
  @Matches(/^[0-9a-f]{64}$/, { message: 'basis: förslagets underlag, som det kom.' })
  basis!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ApplyItemDto)
  items!: ApplyItemDto[];
}

export class DayBasisDto {
  @Matches(ISO_DATE, { message: 'date: YYYY-MM-DD.' })
  date!: string;

  @Matches(/^[0-9a-f]{64}$/, { message: 'basis: förslagets underlag, som det kom.' })
  basis!: string;
}

/** "Fördela veckan" applied: the proposal's fingerprint of each day it looked at, and the rows that are still ticked. */
export class ApplyWeekDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => DayBasisDto)
  basis!: DayBasisDto[];

  @IsArray()
  @ArrayMinSize(1)
  /** WEEK_PROPOSAL_CAP (week-proposal.ts), written out: the OpenAPI plugin reads no constant, and week-proposal.spec.ts holds the two together. */
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ApplyItemDto)
  items!: ApplyItemDto[];
}

export class CounterQueryDto {
  @Matches(ISO_DATE, { message: 'date: YYYY-MM-DD.' })
  date!: string;
}

export class HoursQueryDto {
  @Matches(ISO_DATE, { message: 'from: YYYY-MM-DD.' })
  from!: string;

  @Matches(ISO_DATE, { message: 'to: YYYY-MM-DD.' })
  to!: string;

  @IsOptional()
  @Transform(lower)
  @IsUUID('4')
  userId?: string;
}

export class PoolMemberDto {
  @Transform(lower)
  @IsUUID('4', { message: 'userId: läraren anges med sitt id.' })
  userId!: string;
}

export class AvailabilityQueryDto {
  @IsOptional()
  @Transform(lower)
  @IsUUID('4')
  userId?: string;
}

/** A window a pool member can work: a date or a weekday (exactly one), start before end. */
export class CreateAvailabilityDto {
  /** The member; a teacher may leave it out (their own) and may name nobody else. */
  @IsOptional()
  @Transform(lower)
  @IsUUID('4')
  userId?: string;

  @IsOptional()
  @Matches(ISO_DATE, { message: 'date: YYYY-MM-DD.' })
  date?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek?: number;

  @Matches(CLOCK, { message: 'startTime: HH:MM.' })
  startTime!: string;

  @Matches(CLOCK, { message: 'endTime: HH:MM.' })
  endTime!: string;
}

/*
 * The answers of the writes that tell their notices after the commit (g579 L-7, g614 L-2). Classes, so that the document describes them: the
 * plugin reads the property types, and `?` makes a property optional. `unnotified` is there only when a notice could not be written: the lessons
 * (and passes) whose people were not told, so that the page can say so.
 */
export class CoverDecideResponse {
  lessonId!: string;
  absenceId!: string;
  /** What the decision breaks that the person should know (the staffing's and the cover's warnings, each with a `code`). */
  warnings!: Array<StaffingWarning | CoverWarning>;
  unnotified?: string[];
}

/** Whom an undo put back who is at another school then (cover-elsewhere.ts): the schools' names, at how many of the restored times, when the first of those starts, and the timezone to say it in. */
export class RestoredElsewhereSchools {
  schools!: string;
  times!: number;
  first!: string;
  timezone!: string;
}

/** An absence as the three writes that tell notices after the commit (edit, end early, withdraw) answer it: the view, and `unnotified` when a notice could not be written (g579 L-7). */
export class AbsenceCounts {
  open!: number;
  covered!: number;
  cancelled!: number;
  handled!: number;
  passedOpen!: number;
}

export class AbsencePassCounts {
  open!: number;
  covered!: number;
  handled!: number;
  passedOpen!: number;
}

export class AbsenceChangeResponse {
  id!: string;
  userId!: string;
  startsAt!: string;
  endsAt!: string;
  wholeDays!: boolean;
  /** Read only by the admin and the absent teacher (RLS); never anywhere else. */
  reasonId!: string | null;
  status!: 'ACTIVE' | 'WITHDRAWN';
  phase!: AbsencePhase;
  selfReported!: boolean;
  createdAt!: string;
  counts!: AbsenceCounts;
  /** The absent teacher's rastvaktspass over the absence, as the board derives them. */
  passCounts!: AbsencePassCounts;
  unnotified?: string[];
  restoredElsewhere?: RestoredElsewhereSchools;
  /** The other school was not asked about every restored day. */
  elsewhereUnchecked?: true;
}

export class CoverUndoResponse {
  lessonId!: string;
  absenceId!: string;
  unnotified?: string[];
  restoredElsewhere?: RestoredElsewhereSchools;
  /** The other school was not asked about every restored day. */
  elsewhereUnchecked?: true;
}

export class CoverBulkResponse {
  done!: number;
  unnotified?: string[];
  restoredElsewhere?: RestoredElsewhereSchools;
  /** The other school was not asked about every restored day. */
  elsewhereUnchecked?: true;
}

export class CoverApplyResponse {
  applied!: number;
  /** How many of the proposal's items were already this administrator's decisions (a press again after an answer that was lost): then `applied` is 0. */
  alreadyApplied?: number;
  unnotified?: string[];
}
