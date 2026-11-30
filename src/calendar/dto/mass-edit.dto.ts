import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { EXEMPTABLE_RULES, type ExemptableRule } from '../lesson-exemption';
import { LeftLessonDto } from './block-card.dto';
import { ExpectedLessonDto } from './update-master-lesson.dto';

const TIME = /^\d{2}:\d{2}$/;

/**
 * HOW MANY LESSONS A REQUEST TAKES depends on what it changes, since what a lesson costs does (E5a, after g551). The request holds the year's lock for 15 s at most (MASS_EDIT_MAX_HOLD_MS,
 * mass-edit.service.ts), so what fits is a number of statements at the round trip to the database, and a lesson whose published lessons (43 of them in a year) move, change room or change teacher
 * costs far more than one that is locked. Measured on `refs/coord/e9-deltagare-g551` (bd9176624: #551's propagation, the mass edit of this stack), with g551's school (real services, a class with
 * pupils, a guardian, a published year of 43 rows for each lesson) and `statementsDuring` counting at pg, 20 lessons each (the script is `e5a-mattak-data/g551-kinds.ts` in the notes folder):
 *
 *   kind     the question (dry run)   the write   the undo    per lesson (the undo)   fixed
 *   shift    1 514                    1 529       1 548       76                      23
 *   room     1 333                    1 348       1 368       67                      23
 *   teacher  3 109                    3 124       3 144       156                     23
 *   park       305                      314         669       33                      10   (without #551: 1 193, 1 208, 1 563: 78 a lesson)
 *   lock       265                      274         294       14                      14
 *
 * The cap of a kind is what fits in a BUDGET of 1 300 statements, 13 s at 10 ms to the database and 2 s left for the database's own time (1.5 ms a statement), of the 15 s the request may hold the
 * year: `floor((1 300 - fixed) / per lesson)`, taken from the dearest of the question, the write and the undo (the undo is the heaviest, and is a request of its own that must fit). The question
 * of 20 lessons whose teacher changes is 15.6 s at 5 ms: it did not fit, and its cap is 8. The cap of Flytta was 20 before the measure and is 16 after it. A parked lesson costs 33 statements to put
 * back with #551 in the tree and 78 without it (it asks the published lessons), and the cap of Parkera is 16, which holds in both: 20 fits only with #551, and when that is in `main` it is the number to
 * raise. Re-measure and raise the caps when E9 writes the published lessons as sets (propagate-template.ts), with `e5a-mattak-data/g551-kinds.ts`.
 *
 * A YEAR THAT LIES WHOLLY AHEAD costs more (g563): the table above was taken in a year that began in August, where the rows before today are left alone (28 of a lesson's 43 are written). A school that
 * plans next year changes all 43, and with generated lessons, a lunch rule and the real notification service (main, with #557) the same request counts (the question / the write / the undo, 28 pupils and
 * a guardian for every fourth in the class, 16, 18 and 8 lessons): shift 1 302 / 1 320 / 1 292, room 1 265 / 1 283 / 1 301, teacher 1 269 / 1 287 / 1 295. The write of a flytt is past the budget by 20 statements and the
 * undo of a change of room by 1, and the teacher's 8 holds by five: the three are at the limit and stay (a lesson is 81.8, 71.2 and 159 statements), to be measured again when #558's set statements are in `main`.
 * A request that changes more than the lock is held to the cap of the dearest kind in it (`capKindOf`), and the page's selection holds the same numbers (`web/lib/mass-edit.ts`, `MASS_EDIT_CAPS`,
 * held equal to these by a test that reads this file). A request with more is a 400 at once, and not a 409 MASS_EDIT_TIMED_OUT after fifteen seconds of holding the lock.
 */
export const MASS_EDIT_STATEMENT_BUDGET = 1_300;
export const MASS_EDIT_CAPS = { shift: 16, room: 18, teacher: 8, park: 16 } as const;
export type MassEditCapKind = keyof typeof MASS_EDIT_CAPS;

/**
 * The most lessons a request takes when it changes THE LOCK AND NOTHING ELSE (E5b, webben 2): every patch says `isLocked` (and how: `propagate`, `expected`, and `exempt`, which the
 * undo of an unlock says again) and no other field. Such a lesson is not asked of the judge (it stands where it stands), so it costs the same in every school, and the cost is measured
 * (a throwaway Postgres 17, statements counted where pg sends them; `scripts/test/probe-mangd.ts` (mg-ai) holds the count): 13 statements for each lesson locked or unlocked, 14 for the
 * undo of it, and 32 for the undo of an unlock that ended an exemption (the exemption is said again and the judge is asked), over 14 for the version and the lock of the year.
 * A request is counted in UNITS, a lesson 1 and a lesson that carries an exemption (said, or about to be ended by an unlock) 2, and may hold `MASS_EDIT_MAX_LOCK_UNITS`.
 * IN A SCHOOL WITH A LUNCH RULE a lock is asked of the judge (#557, g563): a lock on a lesson Generera laid and nobody has taken over is a lesson the engine counts from now on, and the class's break is asked of it
 * (judgeLessons, `locks`: the board's facts and the weekday's locked lessons are read again for each lesson). A lock then costs 23 statements and not 13: 70 of them are 1 616 (the question), 1 625 (the write)
 * and 1 064 (the undo, which unlocks and asks nothing), over the budget of 1 300; 55 are 1 256, 1 265 and 839. 50 units leave 135 statements, for a school with more classes, and the dearest request is then
 * 50 lessons without an exemption (about 1 165 statements) or 25 with one (25 × 32 + 14 = 814 for the undo of their unlock). The request may hold the year for 15 s, and the margin is for a round trip slower than 10 ms. It goes in one transaction and is never divided: a request that is cut in two is not atomic and has two
 * undos. A card is the lessons of its whole block (the page counts them before it asks).
 */
export const MASS_EDIT_MAX_LOCK_UNITS = 50;
/** The most items the DTO lets through at all: one unit each. What a request that changes more than the lock may hold is the cap of its kind (`MASS_EDIT_CAPS`), and the service says so. */
export const MASS_EDIT_MAX_LOCK_ITEMS = MASS_EDIT_MAX_LOCK_UNITS;

/** The fields of a patch that a request which only changes the lock may say. */
const LOCK_FIELDS = new Set(['isLocked', 'propagate', 'expected', 'exempt']);

/** Whether a patch changes the lock and nothing else (it says `isLocked`, and no field beyond those that say how and what the page saw). */
export function isLockOnly(patch: object): boolean {
  const named = Object.entries(patch).filter(([, value]) => value !== undefined);
  return named.some(([field]) => field === 'isLocked') && named.every(([field]) => LOCK_FIELDS.has(field));
}

/**
 * Which kind a patch costs as, for the cap (MASS_EDIT_CAPS): the dearest thing it says. A teacher (or a co-teacher) first, then a lesson set aside or put back (the undo of a parking says the place it
 * is put back at, which is no shift), then a day or a clock, then a room, and a lock together with anything else costs as the park it is nearest to. A patch that changes the lock alone is `lock` and has
 * units of its own.
 */
export function capKindOf(patch: object): MassEditCapKind | 'lock' {
  if (isLockOnly(patch)) return 'lock';
  const says = (field: string): boolean => (patch as Record<string, unknown>)[field] !== undefined;
  if (says('teacherId') || says('coTeacherId')) return 'teacher';
  if (says('isParked')) return 'park';
  if (says('dayOfWeek') || says('startTime') || says('endTime')) return 'shift';
  if (says('roomId')) return 'room';
  return 'park';
}

/** What a kind is called in the sentence that says how many lessons a request of it takes. */
export const MASS_EDIT_CAP_WORDS: Record<MassEditCapKind, string> = { shift: 'en flytt', room: 'ett byte av sal', teacher: 'ett byte av lärare', park: 'en parkering' };

/**
 * What one lesson of a mass edit is changed to (E5b, Flera på en gång). The fields are those of `PATCH /master-lessons/:id` that a selection of lessons is
 * changed in together, and each means what it means there: a lesson that goes to another time is judged as a hand edit is, locked as a moved lesson is, and
 * logged and announced as one. Only the fields that name what comes back (a restore of the values the lessons held) are here, so that every change has an undo
 * that is the same request.
 */
export class MassEditPatchDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek?: number;

  @IsOptional()
  @Matches(TIME, { message: 'startTime must be HH:MM.' })
  startTime?: string;

  @IsOptional()
  @Matches(TIME, { message: 'endTime must be HH:MM.' })
  endTime?: string;

  /** `null` takes the room away. */
  @IsOptional()
  @IsUUID('4')
  roomId?: string | null;

  @IsOptional()
  @IsUUID('4')
  teacherId?: string | null;

  @IsOptional()
  @IsUUID('4')
  coTeacherId?: string | null;

  @IsOptional()
  @IsBoolean()
  isLocked?: boolean;

  /** Sets the lesson aside, or (with the day and the time it is to stand at) puts it back. */
  @IsOptional()
  @IsBoolean()
  isParked?: boolean;

  /** As on a single lesson's PATCH: false leaves the published calendar alone. */
  @IsOptional()
  @IsBoolean()
  propagate?: boolean;

  /**
   * UNDANTAG MED FLIT, as on a single lesson's PATCH: the rules of the board the lesson stands against on purpose, for the time it is given. It is here for the undo: a
   * lesson moved out of the time it was exempt for loses the exemption (the judge ends it), and the request that puts it back must be able to say it again.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EXEMPTABLE_RULES.length)
  @IsIn(EXEMPTABLE_RULES, { each: true })
  exempt?: ExemptableRule[];

  /** What the page saw of this lesson (Säkerhetsnät): a lesson that is not as seen is `STALE`, and nothing of it is written. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ExpectedLessonDto)
  expected?: ExpectedLessonDto;
}

/**
 * What the undo of a block card's move says beside the lessons' own patches (g535 L-7): the lessons of the block that the move took along or let join, and the lock it put on the
 * block. A card is found among the items by the lessons standing together (the block's, in one slot, all named); this is said on ONE lesson of it, the first, and has the meaning
 * the same words have on `POST /master-lessons/block-card`: `follow` (the block on the same times that the move took with it), `leave` (the lessons of the block that stood where the
 * card landed and joined it, each with the owner it had) and `unlock` (the lessons whose lock the move put on, to be taken off again).
 */
const lowerEach = ({ value }: { value: unknown }) => (Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry.toLowerCase() : entry)) : value);

/** The lessons a card leaves where they stand, each with the id spelled the way the database prints it (as `follow` and `unlock` are): the card move compares it with the lessons' own ids. */
const lowerLeft = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((entry: unknown) => (entry !== null && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string' ? Object.assign(entry, { id: (entry as { id: string }).id.toLowerCase() }) : entry)) : value;

export class MassEditCardDto {
  // Spelled the way the database prints them, as `lessonId` is: the card move compares these with the lessons' own ids.
  @IsOptional()
  @Transform(lowerEach)
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  follow?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LeftLessonDto)
  @Transform(lowerLeft)
  leave?: LeftLessonDto[];

  @IsOptional()
  @Transform(lowerEach)
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  unlock?: string[];
}

export class MassEditItemDto {
  // Spelled the way the database prints it: a UUID may be sent in capitals (IsUUID takes both), and the service finds the lesson by the printed one, so that the
  // same lesson named in two spellings is named twice (400) and a lesson in capitals is found and not a TypeError (500).
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID('4')
  lessonId!: string;

  // A lesson without what it is changed to is no request (and a validator that only walks what is there lets it by, to a TypeError in the service).
  @IsObject()
  @ValidateNested()
  @Type(() => MassEditPatchDto)
  patch!: MassEditPatchDto;

  /** The undo of a card's move, on one lesson of the card (MassEditCardDto). */
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MassEditCardDto)
  card?: MassEditCardDto;
}

export const MASS_EDIT_ON_CLASH = ['CANCEL', 'PARK', 'KEEP'] as const;
export type MassEditOnClash = (typeof MASS_EDIT_ON_CLASH)[number];

/**
 * A change of many lessons in ONE transaction: a safety version first, then each lesson written through the hand edit's own write (judged, locked, logged,
 * announced and asked about in Direkt as a single lesson is), then the answer. What the lessons that cannot go are told: `CANCEL` (the default) writes
 * nothing and says how many go and how many do not, `PARK` writes the rest and sets those aside on the tray, and `KEEP` writes the rest and leaves those as they are. `dryRun` asks the
 * question without writing: the answer is what the same request would do now, for it is the same request, run and rolled back.
 */
export class MassEditDto {
  @IsArray()
  @ArrayMinSize(1)
  // In Swedish and with the numbers, for a client that is not the page (which keeps its selection to what a request takes): the validator's own sentence is English and names no cap. What a
  // request may hold depends on what it changes, and the service says that (20, or 80 units when only the lock is changed); this is the most any request holds.
  @ArrayMaxSize(MASS_EDIT_MAX_LOCK_ITEMS, {
    message: `items: högst ${Math.max(...Object.values(MASS_EDIT_CAPS))} lektioner åt gången (${(Object.keys(MASS_EDIT_CAPS) as MassEditCapKind[]).map((kind) => `${MASS_EDIT_CAPS[kind]} för ${MASS_EDIT_CAP_WORDS[kind]}`).join(', ')}), och högst ${MASS_EDIT_MAX_LOCK_ITEMS} när bara låset ändras.`,
  })
  // `@ValidateNested({ each: true })` alone lets an element that is a list or a number through (it validates what is there and `[]` has nothing in it): the service then reads
  // `undefined` for a lesson and the database answers 500. As for `patch` below.
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => MassEditItemDto)
  items!: MassEditItemDto[];

  @IsOptional()
  @IsIn(MASS_EDIT_ON_CLASH)
  onClash?: MassEditOnClash;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  /**
   * The lessons the question (the dry run) said clash: the ids of every lesson it refused, whatever for. The write is held to the answer it was sent for: with `PARK` or `KEEP`, a lesson
   * that clashes now and is not in this list is a lesson the question said goes, and nothing is written (409 MASS_EDIT_ANSWER_CHANGED, with the new numbers and names). A lesson in the list
   * that goes now is written and said (`noLongerClashing`). Left out, the request is judged as it stands and what clashes is set aside or left as `onClash` says.
   */
  @IsOptional()
  @Transform(lowerEach)
  @IsArray()
  @ArrayMaxSize(MASS_EDIT_MAX_LOCK_ITEMS)
  @IsUUID('4', { each: true })
  expectedClashing?: string[];

  /**
   * With `PARK`: the lessons the question said are set aside (the lessons of its answer that clash for a clash, and are neither in a ring nor a card nor on the tray). `expectedClashing` holds every
   * lesson the question refused, and a lesson that is not set aside is in it too: a ring and a card. When a colleague has changed the timetable since, a ring can have dissolved and a card be
   * one lesson, and what the question said stays is set aside. A lesson that would be set aside now and is not in this list is a lesson the question said stays, and nothing is written (409
   * MASS_EDIT_ANSWER_CHANGED). Left out, there is no such check (g563). Not asked of `KEEP` and `CANCEL`, which set nobody aside, nor of a question.
   */
  @IsOptional()
  @Transform(lowerEach)
  @IsArray()
  @ArrayMaxSize(MASS_EDIT_MAX_LOCK_ITEMS)
  @IsUUID('4', { each: true })
  expectedParked?: string[];

  /** What the safety version is called; the page says what the change was. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  versionName?: string;
}
