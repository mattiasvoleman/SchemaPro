import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { LayBrickDto } from '../../board-tray/dto/lay-brick.dto';
import { lowerCaseId } from '../../common/bulk';
import { PossibleBrickDto } from '../../calendar/dto/possible-times.dto';

/**
 * A clock of the day and nothing else: 00:00 to 23:59. `\d{2}:\d{2}` also let
 * "34:00" through, and parseTimeString wraps an hour past 23 into the next day
 * (34:00 is stored as 10:00), so a request could be judged at one time and
 * written at another.
 */
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Gör plats (E5a): aim the search at a time. The picked lesson is asked to stand at this day and clock, and the answer is the
 * sets of moves that make room for it: what stands in the way goes to an empty place or into a place another lesson leaves, up to
 * `depth` levels deep, and no lesson the generation keeps is moved.
 */
export class MakeRoomDto {
  /** A school day, Monday to Friday. */
  @IsInt()
  @Min(1)
  @Max(5)
  dayOfWeek!: number;

  /** The clock the lesson would start at. It keeps its own length. */
  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  /** Levels of displacement: 1 moves only what stands in the way, 3 also what that has to move. Three when left out. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  depth?: number;

  /**
   * Annan ledig sal (E5a): let a lesson that moves take another room that fits and is free when its own is held, which is a move that carries
   * `room: { from, to }` and that the page must send back to `apply` as it got it. A page that does not know the field leaves it out and is
   * answered as it was: every lesson keeps its room, and no proposal it cannot apply is offered. False when left out.
   */
  @IsOptional()
  @IsBoolean()
  otherRooms?: boolean;

  /**
   * E19 (g765): a brick that has no room is laid in the first free room that fits when it is laid (the form's field shows the same), unless the schemaläggare chose *Utan sal*, which is said
   * with this. A page that does not know the field leaves it out, and a brick with no room is given one if one is free. False when left out.
   */
  @IsOptional()
  @IsBoolean()
  keepRoomless?: boolean;
}

/**
 * Byten och flyttar: the swaps and chains a picked lesson can take part in, or (with `makeRoom`) what has to move for it to stand at
 * a time. Name either `lessonId` or, for a lesson that is not one yet, `brick`; a brick is asked with `makeRoom` only, as it has no
 * place to swap with.
 */
export class SuggestSwapsDto {
  /** The lesson the schemaläggare picked. Its läsår is the one searched. */
  @IsOptional()
  @IsUUID('4')
  lessonId?: string;

  /** A lesson that is not one yet (a brick of Att lägga): the same description the possible times take (E3). */
  @IsOptional()
  @ValidateNested()
  @Type(() => PossibleBrickDto)
  brick?: PossibleBrickDto;

  /** How many proposals to answer with. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  limit?: number;

  /** Aim the search at a time: Gör plats. Left out, the answer is the swaps and chains of three it always was. */
  @IsOptional()
  @ValidateNested()
  @Type(() => MakeRoomDto)
  makeRoom?: MakeRoomDto;
}

/**
 * Byt plats (E5a): two lessons the schemaläggare marked, each to take the other's start and keep its own length. The answer is the
 * swap as a proposal, with what it costs, or the reasons a lesson cannot stand where the other stands.
 */
export class PairSwapDto {
  @IsUUID('4')
  lessonId!: string;

  @IsUUID('4')
  otherLessonId!: string;
}

export class SwapSlotDto {
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek!: number;

  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime!: string;

  @Matches(TIME, { message: 'endTime must be HH:MM, 00:00–23:59.' })
  endTime!: string;
}

/** Annan ledig sal (E5a): the room a lesson stands in and the room the move gives it. */
export class SwapRoomChangeDto {
  /**
   * The room the page saw the lesson in: a lesson that stands in another now makes the proposal stale. Both ids are lower case when they come in, as the
   * database prints them: the clash rule compares room ids as strings, and a room spelled in upper case was no room that any lesson stood in (g526).
   */
  @lowerCaseId
  @IsUUID('4')
  from!: string;

  @lowerCaseId
  @IsUUID('4')
  to!: string;
}

export class SwapMoveDto {
  @IsUUID('4')
  lessonId!: string;

  /** Where the page saw the lesson: a lesson that has since moved makes the proposal stale. */
  @ValidateNested()
  @Type(() => SwapSlotDto)
  from!: SwapSlotDto;

  @ValidateNested()
  @Type(() => SwapSlotDto)
  to!: SwapSlotDto;

  /** The lesson also changes room (a proposal from Gör plats where the own room was held and another fits). Left out: it keeps its room. */
  @IsOptional()
  @ValidateNested()
  @Type(() => SwapRoomChangeDto)
  room?: SwapRoomChangeDto;
}

/**
 * Applies a proposal — or, with its moves reversed, takes one back. Every
 * move of the proposal, the parallel lessons included: a move set that leaves
 * a lesson beside one of its own behind is refused, never completed on the
 * page's behalf.
 */
export class ApplySwapDto {
  /** The lesson the schemaläggare picked: the only unit that may be locked (and the ones `alsoPicked` names). Not needed with `forBrick`. */
  @ValidateIf((body: ApplySwapDto) => body.forBrick !== true)
  @IsUUID('4')
  lessonId?: string;

  /**
   * Byt plats (E5a): the other lessons the schemaläggare chose themselves. A locked lesson the person marked is the person's to move,
   * as on a PATCH; the generation's lock is for what an automat would move.
   *
   * An Ångra (`undo` moves from a previous answer) sends the same list again: the answer does not say who was picked, so the page's memory carries it (g514 L-8). A request that leaves it out
   * is judged as one that never picked them, and a lesson that was locked before the swap and was picked is then refused as SWAP_LOCKED (a lock the swap itself put on is taken off
   * by its undo whoever was picked).
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true })
  alsoPicked?: string[];

  /**
   * Gör plats for a lesson that stands nowhere (E5a): the moves make room for a brick or a parked lesson. Every lesson of the moves is then one
   * an automat moved, so none may be locked. The brick is laid by `lay`, in the same transaction, or by the page in a request of its own.
   */
  @IsOptional()
  @IsBoolean()
  forBrick?: boolean;

  /**
   * Att lägga, as `POST /board-tray/lay` takes it: the brick the moves made room for, laid in THE SAME TRANSACTION as the moves, after them. A lay that
   * is refused (a part that has changed, a room that does not fit, Direkt's question) takes the moves back with it, so nobody is left with a
   * timetable moved for a brick that was not laid (g514 L-7). Only with `forBrick`. Left out, the moves are written and the page lays the brick.
   * Left out, not `null`: the service asks `lay !== undefined`, and a `null` that IsOptional let through was a TypeError (500) before anything was read.
   */
  @ValidateIf((body: ApplySwapDto) => body.lay !== undefined)
  @ValidateNested()
  @Type(() => LayBrickDto)
  lay?: LayBrickDto;

  // One lesson's move is a proposal too (a time that was free needs no one else to go): g514 L-4.
  @IsArray()
  @ArrayMinSize(1)
  // A chain of three units of a block of a handful of members each.
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => SwapMoveDto)
  moves!: SwapMoveDto[];

  /** As on a single lesson's PATCH: false leaves the published calendar alone. */
  @IsOptional()
  @IsBoolean()
  propagate?: boolean;

  /** What the safety version is called; the page says what the proposal was. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  versionName?: string;
}
