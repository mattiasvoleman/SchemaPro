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

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * HOW MANY LESSONS A REQUEST TAKES depends on what it changes, since what a lesson costs does (E5a, after g551 and g563). The request holds the year's lock for 15 s at most (MASS_EDIT_MAX_HOLD_MS,
 * mass-edit.service.ts), and is held to finish in 13.5 s of them. What it takes is the statements it sends times the round trip to the database, plus the computing of the API and the database's own time:
 *
 *   time = statements x MASS_EDIT_ROUND_TRIP_MS + MASS_EDIT_COMPUTE_MS  <=  MASS_EDIT_BUDGET_MS
 *
 * THE ROUND TRIP is measured in production: 17.2 ms, median of 50 `SELECT 1` one at a time, p90 17.5 (the API's own log, #569, 2026-11-30). The caps are counted at 20 ms, so that a slower hour holds.
 * THE COMPUTE is measured in the school below as the API process's CPU time plus the database's own time (its statement log): 0.3 to 0.6 s and 0.7 to 1.5 s for 14 to 25 lessons, and 1.8 s is allowed.
 * So the budget is (13 500 - 1 800) / 20 = 585 statements, and the cap of a kind is `floor((585 - fixed) / per lesson)` of the dearest of the question (dry run), the write and the undo (the undo is a request of its
 * own, and it must fit).
 *
 * THE SCHOOL the caps are set in is the heavy one (g563's `kinds.ts`; `scripts/test/probe-mangd.ts` (mg-am) holds it): four classes of 28 pupils and a guardian for every fourth (140 people told), lessons
 * that Generera laid, a lunch rule 10:30-13:00, the real notification service, and a year that lies wholly ahead, so that all 43 published rows of a lesson are written. On main with #557 (the judge asks the
 * class's break), #558 and #560 (the published rows are written as sets). Statements counted at pg, the question / the write / the undo, and what a lesson of the kind costs (the undo's, and the fixed part):
 *
 *   kind     measured at              the question / the write / the undo   per lesson   fixed   at the cap
 *   shift    14 lessons               552 / 570 / 548                        38           39     570
 *   room     18, 20, 22 lessons       509 / 527 / 545 at 18                  29           23     574
 *   teacher  16 lessons               517 / 535 / 551                        33           23     584
 *   park     16, 18, 20 lessons       245 / 254 / 595 at 16                  37            5     562
 *   lock     20, 30, 40 lessons       451 / 460 / 314 at 20 (13 and 14 before #557)   22   20     570
 *
 * THE CAPS ARE THE LOWEST THAT HOLD IN THE SCHOOLS A REQUEST MEETS (g564), and not only in the school above, which has no sibling school, no pupil named on a lesson and lessons the lunch rule does not reach. The same budget (585), one thing
 * changed at a time, the lessons that ask the most of it: a lesson with pupils named on it costs 4 statements more to change the room or the teacher of and 3 more to put back (room 17, teacher 15, park 14); a school of a huvudman with another
 * school 2 more (room 18, teacher 16, park 14, shift 13); eight classes 1 more to move (shift 13); and a lock or an unlock of lessons inside the class's lunch window asks the judge for the break and costs 23.2 and 24.2 a lesson and
 * 27 fixed, and 631 for the undo of 25 unlocks (24 locks and 23 unlocks fit; with #576 and #568 in, a lesson is 24.2 and 25.2 and 26 fixed, and 23 locks and 22 unlocks fit). #576 adds a statement to every lesson that writes rows (shift, room, teacher) and #568 four for every weekday a move lands in the lunch window
 * (at most 20, and 25 for an unlock): with both in, shift 14 is 600 statements, room 19 593 and teacher 17 601. The numbers below hold with both, and the numbers without them are one more for shift, room and teacher.
 * H4 (g576 L-1) holds the published rows of all the request's lessons before the first write: one statement more in the write and in the undo, once for the request and not per lesson, and one read more in a
 * request that moves a card (the lessons its move takes along). The caps are not changed by it (g692 measured the dearest at 523 of 585).
 *
 * g771 (the warning of a room the generator would not use, which every lesson whose room changes asks): the cap of a change of room is 15 and was 16. 16 lessons cost 590 / 609 / 594 in the school with pupils named
 * on every lesson (543 / 562 / 578 without the warning, 585 allowed), 3 statements a lesson since the pupils of each lesson are read; 15 cost 555 / 574 / 559 there, 525 / 543 / 528 with a sibling school, 495 / 513 / 498
 * in the lunch window, with dated lessons and in the school above (probe-mangd, mg-am and mg-ao).
 *
 * Before #558 a lesson that was moved cost 76 statements, one with a new teacher 156, and the caps were 16, 8 and 18 at 10 ms; the same school with #558 in is half that, and the round trip is twice.
 * A request that changes more than the lock is held to the cap of the dearest kind in it (`capKindOf`; one that says more than one thing of a lesson is `mixed`), and the page's selection holds the same numbers (`web/lib/mass-edit.ts`, `MASS_EDIT_CAPS`, held equal to
 * these by a test that reads this file). A request with more is a 400 at once, and not a 409 MASS_EDIT_TIMED_OUT after fifteen seconds of holding the lock. Raise the caps when E7a's way A (the shared reading of
 * `updateIn`) is in main, with `scripts/test/probe-mangd.ts` (mg-am) and the measure in `e5a-tidsgranser.md`.
 */
export const MASS_EDIT_ROUND_TRIP_MS = 20;
export const MASS_EDIT_BUDGET_MS = 13_500;
export const MASS_EDIT_COMPUTE_MS = 1_800;
export const MASS_EDIT_STATEMENT_BUDGET = (MASS_EDIT_BUDGET_MS - MASS_EDIT_COMPUTE_MS) / MASS_EDIT_ROUND_TRIP_MS;
export const MASS_EDIT_CAPS = { shift: 12, room: 15, teacher: 14, park: 14 } as const;
export type MassEditCapKind = keyof typeof MASS_EDIT_CAPS;
/**
 * The most lessons a request takes when a patch says MORE THAN ONE of a teacher, a day or a time, a room and a lesson set aside (g771b F6): `capKindOf` gives it the kind `mixed`. The page sends one thing at a time, and
 * the caps above were measured for one at a time; a request made by hand that says two costs what both do, and more: a room alongside the rest is judged (g771: 1 to 3 statements a lesson), and a lesson that is moved
 * or given a room and then set aside is put back by an undo that holds all of it. Before, such a request got the cap of the dearest thing in it: a teacher with a room at 14 lessons cost 576 / 595 / 566, and a teacher
 * with a move at 14 cost 645 / 664 / 652 (that one before g771 too). Statements counted at pg in the school with pupils named on every lesson (the dearest of the schools measured: a school with a sibling school is cheaper
 * for all of them), the question / the write / the undo, budget 585. At 11 lessons:
 *
 *   teacher+room 459 / 478 / 452     teacher+shift 527 / 546 / 536     shift+room 520 / 539 / 492     teacher+shift+room 564 / 583 / 536
 *   park+room 244 / 263 / 503        park+shift 208 / 227 / 503        teacher+park 251 / 270 / 547   park+shift+room 245 / 264 / 503     all four 289 / 308 / 547
 *
 * The dearest is 583, 2 to spare (a change of room alone has 11 at its cap of 15). 12 is too many for a teacher with a move and a room. One number for every combination, since it is a request made by hand;
 * `scripts/test/probe-mangd.ts` (mg-ao) holds each of the eleven combinations of the four to it.
 *
 * L1b (g789): a change that puts hours where a lesson did not have them reads the board's lunch before and after itself, about 23 statements once for the request (the days asked in one statement, what a change
 * of lessons does not write read once), and no more per lesson: a move, the undo of a setting aside and the undo of a Byt lärare. The table of the caps above is from before it; what holds now is what (mg-ao)
 * counts at each cap: a move of 12 is 546, the undo of 14 set aside 574, the undo of 7 from a week 575.
 *
 * A write that tells the lessons' teachers (teacher-notices.ts) sends two statements for it however many lessons it changes, one read and one insert of their notices, and with them the dearest such
 * write is 578 of 585 (a new teacher from a week on 7 lessons with pupils named on them).
 */
export const MASS_EDIT_MIXED_CAP = 11;
/**
 * A co-teacher changed together with a time, a room or a lesson set aside writes the co-teacher's assignments too, about two statements a lesson more: the dearest mix at 11 lessons sent 605 of 585
 * (teacher, co-teacher, time and room), and a change from a week of 7 lessons with a co-teacher 599. A lead and a co-teacher changed alone stay within a change of teacher's cap (580 at 14). The page changes
 * no co-teacher for several lessons, so only a request made by hand meets these.
 */
export const MASS_EDIT_MIXED_CO_CAP = 10;
export const MASS_EDIT_FROM_CO_CAP = 6;
/** The most any list of a mass edit may hold for the validator to look at it (what a request may hold is the service's to say, in Swedish: MASS_EDIT_CAPS and MASS_EDIT_MAX_LOCK_UNITS). */
export const MASS_EDIT_REQUEST_GUARD = 100;

/**
 * The most lessons a request takes when it changes THE LOCK AND NOTHING ELSE (E5b, webben 2): every patch says `isLocked` (and how: `propagate`, `expected`, and `exempt`, which the
 * undo of an unlock says again) and no other field. A request is counted in UNITS, a lesson 1 and a lesson that carries an exemption (said, or about to be ended by an unlock) 2, and may hold
 * `MASS_EDIT_MAX_LOCK_UNITS`. It goes in one transaction and is never divided: a request that is cut in two is not atomic and has two undos. A card is the lessons of its whole block (the page counts
 * them before it asks).
 *
 * What a lock costs is measured in the school of MASS_EDIT_CAPS above (statements counted at pg), and is more than it was before #557: in a school with a lunch rule a lock is asked of the judge (a lock on a lesson
 * Generera laid and nobody has taken over is a lesson the engine counts from now on, and the class's break is asked of it: the board's facts and the weekday's locked lessons are read again for each lesson),
 * so a lock costs 22 statements (21 with `propagate: false`, which is what the page sends) and not 13, and its undo, which unlocks and asks nothing, 15 (14). Outside the class's lunch window a lesson is 21.2 and
 * 22.2 (the undo of an unlock, which locks again) and 16 fixed: 25 units are 545 and 570. INSIDE the window the judge is asked the break of a lock in place too, and a lesson is 23.2 and 24.2 and 27 fixed: 25 units are 607 and 632, over the budget
 * of 585, and 23 are 561 and 584 (g564; with #576 and #568 in, 23 unlocks are 606 and 22 are 580). 70 were 1 616 / 1 625 / 1 064 and did not fit. The dearest request is 22 lessons without an exemption, and 11 with one are 22 units (11 x 34.2 + 27 = 403 for the undo of their unlock, since the exemption
 * is said again and the judge is asked).
 */
export const MASS_EDIT_MAX_LOCK_UNITS = 22;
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
 * Which kind a patch costs as, for the cap (MASS_EDIT_CAPS): the dearest thing it says, or `mixed` (MASS_EDIT_MIXED_CAP) when it says more than one. A teacher (or a co-teacher) first, then a lesson set aside or put back (the undo of a parking says the place it
 * is put back at, which is no shift), then a day or a clock, then a room, and a lock together with anything else costs as the park it is nearest to. A patch that changes the lock alone is `lock` and has
 * units of its own.
 */
export function capKindOf(patch: object): MassEditCapKind | 'mixed' | 'mixedCo' | 'lock' {
  if (isLockOnly(patch)) return 'lock';
  const says = (field: string): boolean => (patch as Record<string, unknown>)[field] !== undefined;
  // What it changes in the lesson, by what it costs: the lock is none of them (it is written with the rest). A lesson put back (`isParked: false`: the undo of a parking says it with the place it goes back to, a day, a
  // time and a room) is never mixed: it is the park row of the table above, which is measured with its place.
  const parts = [says('teacherId') || says('coTeacherId'), says('dayOfWeek') || says('startTime') || says('endTime'), says('roomId'), (patch as Record<string, unknown>)['isParked'] === true].filter(Boolean).length;
  if (parts > 1 && (patch as Record<string, unknown>)['isParked'] !== false) return says('coTeacherId') ? 'mixedCo' : 'mixed';
  if (says('teacherId') || says('coTeacherId')) return 'teacher';
  if (says('isParked')) return 'park';
  if (says('dayOfWeek') || says('startTime') || says('endTime')) return 'shift';
  if (says('roomId')) return 'room';
  return 'park';
}

/**
 * The sentence for a request with more lessons than any kind takes: in Swedish, with every number (g563 L-3). `count` is how many it had.
 */
export function tooManyLessonsSentence(count: number): string {
  const kinds = (Object.keys(MASS_EDIT_CAPS) as MassEditCapKind[]).map((kind) => `${MASS_EDIT_CAPS[kind]} för ${MASS_EDIT_CAP_WORDS[kind]}`).join(', ');
  return `items: högst ${Math.max(...Object.values(MASS_EDIT_CAPS))} lektioner åt gången (${kinds}), och högst ${MASS_EDIT_MAX_LOCK_ITEMS} när bara låset ändras (${count} är för många).`;
}

/** The most lessons a kind of patch takes (`capKindOf`), the cap of the lock's own units aside. */
export const capOfKind = (kind: MassEditCapKind | 'mixed' | 'mixedCo'): number =>
  kind === 'mixed' ? MASS_EDIT_MIXED_CAP : kind === 'mixedCo' ? MASS_EDIT_MIXED_CO_CAP : MASS_EDIT_CAPS[kind];

/** What a kind is called in the sentence that says how many lessons a request of it takes. */
export const MASS_EDIT_CAP_WORDS: Record<MassEditCapKind | 'mixed' | 'mixedCo', string> = { shift: 'en flytt', room: 'ett byte av sal', teacher: 'ett byte av lärare', park: 'en parkering', mixed: 'flera ändringar av samma lektion (lärare, tid, sal eller parkering tillsammans)', mixedCo: 'ett byte av medlärare tillsammans med tid, sal eller parkering' };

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
  @Matches(TIME, { message: 'startTime must be HH:MM, 00:00–23:59.' })
  startTime?: string;

  @IsOptional()
  @Matches(TIME, { message: 'endTime must be HH:MM, 00:00–23:59.' })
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

  /** The undo of a change from a week (`from`), on the part it was written on: the part is put together with this lesson again once its teacher is back. */
  @IsOptional()
  @IsUUID('4')
  mergeInto?: string;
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
  /**
   * Byt lärare from a week (E6-4): the Monday of the week. Each lesson is cut there and the change of teacher written on the part from it, in the same transaction. Only a
   * change of teacher; at most MASS_EDIT_FROM_CAP lessons.
   */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be ÅÅÅÅ-MM-DD.' })
  from?: string;

  @IsArray()
  @ArrayMinSize(1)
  // The validator holds the size of what it has to look at (MASS_EDIT_REQUEST_GUARD), and the service says what a request may hold, in Swedish and with the numbers (`tooManyLessonsSentence`):
  // the validator's own sentence is English, and the filter puts every validation error under one English `detail` (g563 L-3).
  @ArrayMaxSize(MASS_EDIT_REQUEST_GUARD)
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
  @ArrayMaxSize(MASS_EDIT_REQUEST_GUARD)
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
  @ArrayMaxSize(MASS_EDIT_REQUEST_GUARD)
  @IsUUID('4', { each: true })
  expectedParked?: string[];

  /** What the safety version is called; the page says what the change was. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  versionName?: string;
}

/** Ta bort i mängd (g683 F2): as many as Parkera takes, since a removal holds the year as long. */
export const MASS_DELETE_CAP = MASS_EDIT_CAPS.park;

/** `POST /master-lessons/bulk/delete`: the lessons to remove in one transaction. */
export class MassDeleteDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MASS_EDIT_REQUEST_GUARD)
  @IsUUID('4', { each: true })
  lessonIds!: string[];
}

/** `POST /master-lessons/bulk/restore`, the Ångra of it: the removed lessons, put back from the version the removal answered with. No lesson field is sent. */
export class MassRestoreDto {
  @IsUUID('4')
  versionId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MASS_EDIT_REQUEST_GUARD)
  @IsUUID('4', { each: true })
  lessonIds!: string[];
}

/**
 * A change of teacher from a week costs the cut (or, undone, the merge) besides the change, and locks the part (g684 F3): fewer lessons than a change for the whole year. Held in the schools a
 * request meets and not only in the plain heavy school (g685 F1): with four pupils named on every lesson 7 lessons are 559 / 578 / 550 statements, the question / the write / the undo, of a
 * budget of 585 (probe-mangd.ts (mg-ao)); 8 are over it (the plain heavy school's undo alone is 590).
 */
export const MASS_EDIT_FROM_CAP = 7;

/** The fields a change from a week, and its undo, may name. */
const FROM_FIELDS = new Set(['teacherId', 'coTeacherId', 'propagate', 'expected']);
/** `unlocking`: the Ångra of a change from a week also takes off the lock the change put on. */
export const changesTeacherOnly = (patch: object, unlocking = false): boolean => Object.entries(patch).every(([field, value]) => value === undefined || FROM_FIELDS.has(field) || (unlocking && field === 'isLocked'));
