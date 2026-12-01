import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** What Lägg det som går is asked to fill: the bricks marked, a class, a year, or the school. */
export const FILL_SCOPES = ['BRICKS', 'CLASS', 'GRADE', 'SCHOOL'] as const;
export type FillScope = (typeof FILL_SCOPES)[number];

/**
 * The most bricks one question is asked for, which is the most lessons one Ta in lays. Ta in writes them in ONE transaction that has to end before its time (applyTimeoutMs, at most
 * 120 s), and each write is some forty to sixty round trips to the database: measured with scripts/bench/ta-in-satser.ts and scripts/test/probe-lagg-det-som-gar.ts (fp-w), statements pg is
 * sent per write, a lesson made 39 to 41, one of the tray put back 44 to 45, one put back in a school that publishes in Direkt 53 (its published rows are moved with it), one more when
 * the huvudman has another school (+4: 57), and a move 36 (44 in Direkt). At the 20 ms a statement takes to the production database and back (17 ms measured, every limit must hold at 20)
 * and the 0.1 to 0.2 s of the computers' own time a write takes (a move in a big school the most), the dearest write is 1.3 s: 80 of them fill 105 of the 120 s, 90 of them 118 s, and
 * 120 (90 bricks and 30 moved, which this was) do not fit at all.
 */
export const FILL_MAX_BRICKS = 80;

/** The most lessons one Ta in moves, whatever the schemaläggare asks for. A move is a write as a brick is: FILL_MAX_WRITES counts them together. */
export const FILL_MAX_MOVED = 30;

/**
 * The most writes in a Ta in: the bricks it lays and the lessons it moves for them, together. The time of the transaction is sized to it (applyTimeoutMs), so a Ta in that is let in always
 * has the time its dearest writes need at 20 ms; the proposal's move round stops where bricks and moves would pass it (fill-move.ts, `maxWrites`).
 */
export const FILL_MAX_WRITES = 80;

/** The most lessons moved for one brick (fill-move.ts): Gör plats's own cap on a set of moves is six, and a brick that needs more than three is a question for a person. */
export const FILL_MAX_MOVED_PER_BRICK = 3;

/** One brick of the tray as the page holds it: the part (post, teacher, length) and its place among the part's bricks (`nth`, the tray's). */
export class FillBrickRefDto {
  @IsUUID('4')
  postId!: string;

  @IsOptional()
  @IsUUID('4')
  teacherId?: string | null;

  @IsInt()
  @Min(5)
  @Max(600)
  minutes!: number;

  @IsInt()
  @Min(1)
  nth!: number;
}

/** The choice "får flytta": the fill may move lessons that stand, up to this many in all (never a lesson the generation keeps). Absent: nothing that stands is moved. */
export class FillMayMoveDto {
  @IsInt()
  @Min(1)
  @Max(FILL_MAX_MOVED)
  max!: number;
}

/** POST /board-fill/propose: nothing is written. */
export class FillProposeDto {
  @IsUUID('4')
  academicYearId!: string;

  @IsIn(FILL_SCOPES)
  scope!: FillScope;

  /** BRICKS: the bricks marked. */
  @ValidateIf((dto: FillProposeDto) => dto.scope === 'BRICKS')
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FILL_MAX_BRICKS)
  @ValidateNested({ each: true })
  @Type(() => FillBrickRefDto)
  bricks?: FillBrickRefDto[];

  /** CLASS: the class (or the teaching group) whose bricks are laid. */
  @ValidateIf((dto: FillProposeDto) => dto.scope === 'CLASS')
  @IsUUID('4')
  studentGroupId?: string;

  /** GRADE: the year, in the läsår's own numbering, whose classes' and groups' bricks are laid. */
  @ValidateIf((dto: FillProposeDto) => dto.scope === 'GRADE')
  @IsInt()
  @Min(1)
  @Max(12)
  gradeLevel?: number;

  /**
   * The choice "får flytta", with its cap. Absent: the fill moves nothing that stands. Not `@IsOptional()`, which lets `null` through (the service then reads `null.max`: a 500) and, with
   * `@ValidateNested()`, `[]` and `[{ max: 1 }]` (a cap that is `undefined` is no cap at all): what is given is an object with a cap or it is refused.
   */
  @ValidateIf((_object, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => FillMayMoveDto)
  mayMove?: FillMayMoveDto;
}

/** The key a proposal names a brick by: postId|teacherId (or -)|minutes|nth. */
const BRICK_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\|(-|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\|[0-9]{1,3}\|[0-9]{1,4}$/;

/** A lesson that stands, moved to make room for a brick: where it goes (and in which room, when the move changes it). */
export class FillMoveDto {
  @IsUUID('4')
  lessonId!: string;

  @IsInt()
  @Min(1)
  @Max(5)
  dayOfWeek!: number;

  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  /** The room the lesson stands in afterwards when it is another than its own; absent: it keeps its room. */
  @IsOptional()
  @IsUUID('4')
  roomId?: string;
}

/** One lesson of a proposal, as the page read it: the brick's key and where it was proposed to stand. */
export class FillItemDto {
  /** The key the proposal named the brick by: postId|teacherId (or -)|minutes|nth. */
  @IsString()
  @MaxLength(200)
  @Matches(BRICK_KEY)
  key!: string;

  @IsInt()
  @Min(1)
  @Max(5)
  dayOfWeek!: number;

  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  /** The room the proposal named; null for none ("Utan sal"). */
  @IsOptional()
  @IsUUID('4')
  roomId?: string | null;

  /** The lessons that stand and are moved first, so that the brick can be laid here (the proposal's `moved` for this brick). Absent: none. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(FILL_MAX_MOVED_PER_BRICK)
  @ValidateNested({ each: true })
  @Type(() => FillMoveDto)
  moves?: FillMoveDto[];
}

/** A brick of the proposal that the question holds where it was proposed to stand instead of asking about it: Fråga motorn's "bara det som blev över" holds what the fill laid. */
export class AskHoldDto {
  @IsString()
  @MaxLength(200)
  @Matches(BRICK_KEY)
  key!: string;

  @IsInt()
  @Min(1)
  @Max(5)
  dayOfWeek!: number;

  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  /** The room the proposal named; null for none ("Utan sal"). */
  @IsOptional()
  @IsUUID('4')
  roomId?: string | null;
}

/** POST /board-fill/ask-engine: the bricks asked for as `propose` takes them, and the bricks of them that are held where a proposal put them (Fråga motorn, E7b). `mayMove` is not read. */
export class AskEngineDto extends FillProposeDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(FILL_MAX_BRICKS)
  @ValidateNested({ each: true })
  @Type(() => AskHoldDto)
  hold?: AskHoldDto[];

  /**
   * The `basis` of the proposal that `hold` was taken from. A held brick stands where that proposal put it, in the grundschema it read: when the grundschema has moved since (somebody laid a
   * lesson on that place, a hand edit moved the one beside it) the places are no longer true, and the question is refused as Ta in is (409 BOARD_FILL_STALE) instead of answering "bevisat
   * omöjligt" about a week that is not the one on the board. Read only with `hold`.
   */
  @IsOptional()
  @Matches(/^[0-9a-f]{32}$/)
  basis?: string;
}

/** POST /board-fill/apply: "Ta in". The proposal as it was read, with the basis it was made on. */
export class FillApplyDto {
  @IsUUID('4')
  academicYearId!: string;

  /** The proposal's `basis`: the write is refused (409 BOARD_FILL_STALE) and nothing is written when the grundschema is no longer the one it was made on. */
  @Matches(/^[0-9a-f]{32}$/)
  basis!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FILL_MAX_BRICKS)
  @ValidateNested({ each: true })
  @Type(() => FillItemDto)
  items!: FillItemDto[];

  /** What the version saved before the write is called. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  versionName?: string;
}
