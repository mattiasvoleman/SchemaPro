import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ABSENCE_WATCH_FIGURES } from '../../absence-watch/absence-watch';
import { TIOARIG_TOO_EARLY } from '../grade-numbering';
import {
  CAREER_SHARE_TOTAL,
  CONSECUTIVE_BREAK_OUT_OF_RANGE,
  CONSECUTIVE_LIMIT_OUT_OF_RANGE,
  CONSECUTIVE_RULE_HALF,
  CO_TEACHER_LOAD_PERCENT_OUT_OF_RANGE,
  CREDIT_GRADE_SPAN_HALF,
  CREDIT_GRADE_SPAN_INVALID,
  CREDIT_MINUTES_OUT_OF_RANGE,
  CREDIT_NOTE_INVALID,
  CREDIT_SCOPE_BOTH,
  DAY_CEILING_OUT_OF_RANGE,
  DUTY_LABEL_INVALID,
  DUTY_MINUTES_OUT_OF_RANGE,
  DUTY_NOTE_TOO_LONG,
  FIRST_TEACHER_PERCENT_OUT_OF_RANGE,
  FREE_DAY_OUT_OF_RANGE,
  LECTURER_PERCENT_OUT_OF_RANGE,
  LESSON_LENGTHS_NOT_CANONICAL,
  LOCAL_TIMPLAN_GRADE_SPAN_HALF,
  LOCAL_TIMPLAN_GRADE_SPAN_INVALID,
  LOCAL_TIMPLAN_NAME_INVALID,
  MAPPING_TEMPLATE_HEADER_ROW_INVALID,
  MAPPING_TEMPLATE_KIND_UNKNOWN,
  MAPPING_TEMPLATE_NAME_INVALID,
  MAPPING_TEMPLATE_TOO_LARGE,
  OPEN_AFTER_DAYS_OUT_OF_RANGE,
  PAYROLL_NUMBER_INVALID,
  PLANNING_WEEKS_OUT_OF_RANGE,
  REPLACES_SUBJECT_NOT_TEACHING_GROUP,
  SUPERVISION_AREA_NAME_INVALID,
  SUPERVISION_DATES_OFF_WEEKDAY,
  SUPERVISION_DATES_REVERSED,
  SUPERVISION_DAY_INVALID,
  SUPERVISION_GRADE_SPAN_INVALID,
  SUPERVISION_GUARDS_OUT_OF_RANGE,
  SUPERVISION_NOTE_INVALID,
  SUPERVISION_OUT_OF_DAY,
  SUPERVISION_SHIFT_NOT_WHOLE_MINUTES,
  SUPERVISION_WINDOW_ORDER,
  TEACHER_LOAD_PERCENT_OUT_OF_RANGE,
  TEACHING_BLOCK_NAME_INVALID,
  TEACHING_DAYS_OUT_OF_RANGE,
  TIMPLAN_DECISION_NOTE_INVALID,
  TIMPLAN_ENTRY_GRADE_OUT_OF_RANGE,
  TIMPLAN_ENTRY_MINUTES_OUT_OF_RANGE,
  TIMPLAN_ENTRY_NOTE_TOO_LONG,
  TIOARIG_YEAR_TOO_EARLY,
  YEAR_TIMPLAN_GRADE_OUT_OF_RANGE,
} from '../kept-sentences';
import { CREDIT_NAME_INVALID, STUDENT_GROUP_NOT_FOUND } from '../problems';

/**
 * Maps well-known Prisma errors to HTTP exceptions. Under RLS a write against
 * a row outside the caller's tenant surfaces as P2025 (record not found),
 * which is exactly the semantics we want to expose.
 *
 * A decided lokal timplan's trigger refusal (SQLSTATE TP409) is mapped here
 * too, to the 409 TIMPLAN_IS_DECIDED the services answer with themselves:
 * every write path that reaches those tables — a subject delete cascading
 * into a decided plan's entries, an entry written while another request
 * decides the plan — then answers the same 409 and never a 500, whichever
 * service it went through. See decidedTimplanRefusal.
 *
 * A deadlock or a serialization failure (P2034; 40P01 / 40001 underneath) is
 * a 409 WRITE_CONFLICT that says to try again, not a 500: the database
 * aborted one of two concurrent writes and nothing was written. And a CHECK
 * on the lokal timplan or tjänstefördelning tables that a DTO bound failed to
 * anticipate is a 400 naming the field, not a 500 — see namedCheckViolation.
 *
 * A duty's slot-link triggers (migration 20261007090000) answer SQLSTATE
 * TD409 — a slot that is not the duty teacher's own weekly UNAVAILABLE time —
 * and TD403 — a teacher writing the slot an uppdrag holds. The first is a 409
 * TEACHER_DUTY_BLOCK_MISMATCH, met by an admin's constraint PATCH that would
 * move a linked slot; the second a 403. See teacherDutyBlockRefusal.
 *
 * Deleting a lokal timplan that a läsår's årskurs follows is refused by the
 * ON DELETE RESTRICT key of AcademicYearTimplans (migration 20261007130000),
 * and that refusal is a 409 TIMPLAN_IN_USE — the answer the timplan service
 * gives itself when it finds the years first — not the generic "references
 * a record that does not exist", which would be false. See
 * isTimplanInUseRefusal.
 *
 * The läsårsrullning link triggers (migration 20261007150000) answer SQLSTATE
 * LR409 with one of three reason tokens, each a 409 of the same name: a link
 * set, re-pointed or cleared by a writer (ROLLOVER_LINK_IS_FIXED), a group
 * whose predecessor is not in its year's predecessor year
 * (ROLLOVER_LINK_MISMATCH), and a linked group moved to another year
 * (ROLLOVER_GROUP_IS_LINKED) — the last one met by the groups PATCH, which
 * takes academicYearId. See rolloverLinkRefusal.
 *
 * A parallel block's trigger (migration 20261024090000) answers SQLSTATE TB409
 * when a timplanspost in a block would have other lessons or weeks than the
 * rest of it, and that is the 409 BLOCK_MEMBERS_DIFFER naming the block —
 * whichever writer met it: the requirements PATCH, a block's members, the
 * import, the rollover or "Skapa timplansposter". See teachingBlockRefusal.
 *
 * Delade lektioner's trigger (migration 20261205090000) answers SQLSTATE
 * TS409 when a timplanspost's shares would not fit its lessons, and that is
 * the 409 REQUIREMENT_SHARES_DO_NOT_FIT with the rule broken — whichever
 * writer met it. The requirements service judges the same rules first
 * (sharesProblem) and names the one broken; this is what any other path meets.
 * See requirementSharesRefusal.
 *
 * Förlagda poster's triggers (migrations 20270207090000 and 20270208090000)
 * answer SQLSTATE FP409 when a timplanspost's förläggningar would not fit the
 * post (or the post, or its shares, would no longer fit them), and that is the
 * 409 REQUIREMENT_PLACEMENTS_DO_NOT_FIT with the rule broken, whichever writer
 * met it: the förläggningar's PUT, the requirements PATCH, the shares, the
 * block's members. The rules per teacher are a deferred trigger's, so their
 * refusal may arrive as a failed COMMIT, which is read the same way. See
 * requirementPlacementsRefusal.
 *
 * Förlagda block's triggers (migration 20270218090000) answer SQLSTATE BP409 when a parallel
 * block's förläggningar would not fit the block (or the block, a member or a share would no
 * longer fit them), and that is the 409 BLOCK_PLACEMENTS_DO_NOT_FIT with the rule broken,
 * whichever writer met it. See blockPlacementsRefusal.
 *
 * An administrator who teaches (Users.teaches, migration 20270212090000) has two
 * refusals of its own: TE409, a mark set on a person with no post, and TE410, the
 * last post of a marked person removed or moved. Each is a 409 with its own code
 * and the person named in `params`, whichever writer met it: the users PATCH, the
 * post's removal, a läsår's removal. See teachesRefusal.
 *
 * Behörighet som i ett annat ämne (migration 20270225090000): the Subjects trigger
 * answers SQLSTATE QS409 with one of two reason tokens, each a 409 of the same
 * name, whichever writer met it: a subject pointed at one that itself inherits
 * (SUBJECT_QUALIFICATION_SOURCE_INHERITS), and a subject others inherit from
 * given a pointer of its own (SUBJECT_QUALIFICATION_IS_INHERITED). The subjects
 * service asks first and names the subjects; this is what any other path meets.
 * See qualificationSourceRefusal.
 *
 * The Halvklasser triggers (migration 20261113090000) answer SQLSTATE HC409
 * with a reason token, each a 409 of the same name, and a pupil placed in
 * both halves of one class meets the unique index
 * StudentGroupMembers_one_half_per_class, which is the 409
 * HALF_MEMBER_IN_OTHER_HALF. See classHalfRefusal.
 */
export function rethrowPrismaError(error: unknown): never {
  const area = areaRefusal(error);
  if (area) {
    throw areaRefusalException(area);
  }
  const teaches = teachesRefusal(error);
  if (teaches) {
    throw teachesRefusalException(teaches);
  }
  const decided = decidedTimplanRefusal(error);
  if (decided) {
    throw decidedTimplanConflict(decided.planName === null ? [] : [decided.planName]);
  }
  if (isTimplanInUseRefusal(error)) {
    throw timplanInUseConflict([]);
  }
  const dutyBlock = teacherDutyBlockRefusal(error);
  if (dutyBlock) {
    throw teacherDutyBlockException(dutyBlock);
  }
  const rolloverLink = rolloverLinkRefusal(error);
  if (rolloverLink) {
    throw rolloverLinkConflict(rolloverLink);
  }
  const qualificationSource = qualificationSourceRefusal(error);
  if (qualificationSource) {
    throw qualificationSourceConflict(qualificationSource);
  }
  const block = teachingBlockRefusal(error);
  if (block) {
    throw blockMembersDifferConflict(block);
  }
  const shares = requirementSharesRefusal(error);
  if (shares) {
    throw requirementSharesConflict(shares.reason);
  }
  const placements = requirementPlacementsRefusal(error);
  if (placements) {
    // The post the trigger names (DETAIL requirementId=…), so that a write of many posts says which (review of #298, LÅG-8).
    throw requirementPlacementsConflict(
      placements.reason,
      placements.requirementId !== null ? { requirementId: placements.requirementId } : {},
    );
  }
  const blockPlacements = blockPlacementsRefusal(error);
  if (blockPlacements) {
    throw blockPlacementsConflict(
      blockPlacements.reason,
      blockPlacements.blockId !== null ? { blockId: blockPlacements.blockId } : {},
    );
  }
  const half = classHalfRefusal(error);
  if (half) {
    throw classHalfConflict(half);
  }
  const enrolmentKey = enrolmentClassKeyRefusal(error);
  if (enrolmentKey === 'CLASS_MOVED') {
    throw studentGroupHasEnrolmentHistory(null);
  }
  if (enrolmentKey === 'NOT_THE_SCHOOLS') {
    throw new BadRequestException({ message: 'studentGroupId: klassen finns inte i skolan.', code: STUDENT_GROUP_NOT_FOUND });
  }
  if (isWriteConflict(error)) {
    throw writeConflict();
  }
  const refused = namedCheck(error);
  if (refused) {
    throw new BadRequestException({ message: refused.message, code: refused.code });
  }
  const rawKey = rawKeyRefusal(error);
  if (rawKey === 'UNIQUE') {
    throw new ConflictException('A record with these values already exists.');
  }
  if (rawKey === 'FOREIGN_KEY') {
    throw new ConflictException(
      'The operation references a record that does not exist.',
    );
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2025') {
      throw new NotFoundException('The requested record does not exist.');
    }
    if (error.code === 'P2002') {
      throw new ConflictException('A record with these values already exists.');
    }
    if (error.code === 'P2003') {
      throw new ConflictException(
        'The operation references a record that does not exist.',
      );
    }
  }
  throw error;
}

/**
 * A unique key (23505) or a foreign key (23503) that refused a RAW statement. A model call's refusal is P2002 or P2003, which rethrowPrismaError has always answered
 * with a 409; the same refusal from `$executeRaw` or `$queryRaw` is P2010 ("Raw query failed"), with the SQLSTATE under meta.driverAdapterError.cause (the adapter also
 * names the kind: UniqueConstraintViolation, ForeignKeyConstraintViolation), and was no 409 but a 500 (E9, g558 L-4: a lead written by a set statement beside a vikarie
 * somebody gave the row meanwhile, or on a row somebody removed). Only the SQLSTATE is read, so that a bare P2010 with no cause stays what it was; the named refusals
 * above (a trigger's own SQLSTATE, a constraint with a sentence of its own) are asked first and keep theirs.
 */
export function rawKeyRefusal(error: unknown): 'UNIQUE' | 'FOREIGN_KEY' | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2010') return null;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)?.driverAdapterError?.cause;
  if (cause?.originalCode === '23505') return 'UNIQUE';
  if (cause?.originalCode === '23503') return 'FOREIGN_KEY';
  return null;
}

/** The problem `code` of a timplanspost whose lessons or weeks are not its block's. */
export const BLOCK_MEMBERS_DIFFER = 'BLOCK_MEMBERS_DIFFER';

/** What the block trigger (migration 20261024090000) names. */
export interface TeachingBlockRefusal {
  blockName: string | null;
  teachingBlockId: string | null;
  requirementId: string | null;
  otherRequirementId: string | null;
  /**
   * The block on the same times whose posts the post's new lessons left
   * (20261213090000), and its name; null when the refusal is about the post's
   * own block.
   */
  sameTimesBlockId: string | null;
  sameTimesBlockName: string | null;
}

/**
 * Recognises the block trigger's refusal, and reads which block and rows.
 *
 * Like TP409 a SQLSTATE class Postgres does not define, so @prisma/adapter-pg
 * hands it over as P2039 with the driver's fields under
 * meta.driverAdapterError.cause; the rendered message ("Code: `TB409`") is the
 * fallback, so an adapter release that stops carrying the cause degrades to a
 * 409 without the block's name rather than to a 500. The message names the
 * block in quotes, and DETAIL carries the three ids — never a person. A post
 * whose new lessons leave the block on the same times' (20261213090000) has
 * that block named second in the message and a fourth id in DETAIL.
 */
export function teachingBlockRefusal(error: unknown): TeachingBlockRefusal | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  const byMeta = cause?.originalCode === 'TB409';
  const byMessage = error.code === 'P2039' && error.message.includes('Code: `TB409`');
  if (!byMeta && !byMessage) return null;

  const text = typeof cause?.originalMessage === 'string' ? cause.originalMessage : error.message;
  const detail = typeof cause?.detail === 'string' ? cause.detail : '';
  return {
    blockName: /i blocket "(.*)" har inte samma/.exec(text)?.[1] ?? null,
    teachingBlockId: /teachingBlockId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    requirementId: /(?:^| )requirementId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    otherRequirementId: /otherRequirementId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    sameTimesBlockId: /sameTimesBlockId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    sameTimesBlockName: /som posterna i blocket "(.*)", som läggs på samma tider/.exec(text)?.[1] ?? null,
  };
}

/**
 * The 409 for a write that would leave a block's timplansposter with different
 * lessons or weeks. The block's lessons are placed at the same times, so every
 * member has the same lessons per week, lengths and weeks; the sentence names
 * the two ways there are: the block's own lessons, changed for every member
 * at once (PATCH /teaching-blocks/:id, the Block panel's "Ändra lektioner"),
 * or the post taken out of the block first.
 *
 * A post held to the block on the same times (a term split's other period,
 * 20261213090000) hears that block named: its lessons change with Ändra
 * lektioner on either block, which writes both. Its weeks are its own, so the
 * sentence asks only for the lessons.
 */
export function blockMembersDifferConflict(refusal: TeachingBlockRefusal): ConflictException {
  const which = refusal.blockName === null ? 'ett block' : `blocket "${refusal.blockName}"`;
  if (refusal.sameTimesBlockId !== null) {
    const other = refusal.sameTimesBlockName === null ? 'ett annat block' : `blocket "${refusal.sameTimesBlockName}"`;
    return new ConflictException({
      message:
        `Timplansposten i ${which} läggs på samma tider som ${other} och måste ha samma antal lektioner och ` +
        'samma längder som dess poster. Ändra lektionerna med Ändra lektioner under Block på Timplansposter, ' +
        'som ändrar båda blocken.',
      code: BLOCK_MEMBERS_DIFFER,
      ...(refusal.teachingBlockId !== null ? { teachingBlockId: refusal.teachingBlockId } : {}),
      sameTimesBlockId: refusal.sameTimesBlockId,
    });
  }
  return new ConflictException({
    message:
      `Timplansposterna i ${which} läggs på samma tider och måste ha samma antal lektioner, ` +
      'samma längder och samma veckor. Ändra hela blockets lektioner med Ändra lektioner under Block på ' +
      'Timplansposter, eller ta posten ur blocket först.',
    code: BLOCK_MEMBERS_DIFFER,
    ...(refusal.teachingBlockId !== null ? { teachingBlockId: refusal.teachingBlockId } : {}),
  });
}

/** The problem `code` of a timplanspost whose shares do not fit its lessons. */
export const REQUIREMENT_SHARES_DO_NOT_FIT = 'REQUIREMENT_SHARES_DO_NOT_FIT';

/** The rule a write broke: sharesProblem's last four, the trigger's four, or null when unread. */
export type SharesRule = 'TEACHER_ON_POST' | 'LENGTH_NOT_ON_POST' | 'TOO_MANY_OF_LENGTH' | 'LEAD_KEEPS_NONE';

const SHARE_RULES: readonly SharesRule[] = ['TEACHER_ON_POST', 'LENGTH_NOT_ON_POST', 'TOO_MANY_OF_LENGTH', 'LEAD_KEEPS_NONE'];

/**
 * Recognises the shares trigger's refusal and reads which rule, as
 * teachingBlockRefusal does TB409: the driver's cause when the adapter carries
 * it, the rendered message otherwise. DETAIL carries the post's id and the
 * rule — never a person.
 */
export function requirementSharesRefusal(
  error: unknown,
): { requirementId: string | null; reason: SharesRule | null } | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  const byMeta = cause?.originalCode === 'TS409';
  const byMessage = error.code === 'P2039' && error.message.includes('Code: `TS409`');
  if (!byMeta && !byMessage) return null;
  const detail = typeof cause?.detail === 'string' ? cause.detail : error.message;
  const reason = /reason=([A-Z_]+)/.exec(detail)?.[1] ?? /\(([A-Z_]+)\)/.exec(error.message)?.[1] ?? null;
  return {
    requirementId: /requirementId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    reason: SHARE_RULES.includes(reason as SharesRule) ? (reason as SharesRule) : null,
  };
}

const SHARE_SENTENCES: Record<SharesRule, string> = {
  TEACHER_ON_POST:
    'En lärare som tar några av postens lektioner kan inte också vara postens lärare eller medlärare. ' +
    'Ta bort lärarens andel, eller välj en annan lärare eller medlärare.',
  LENGTH_NOT_ON_POST:
    'En lärarandel har en lektionslängd som posten inte har. Ange en av postens längder för andelen.',
  TOO_MANY_OF_LENGTH:
    'Lärarandelarna tar fler lektioner av en längd än posten har. Minska andelarna, eller ge posten fler lektioner.',
  LEAD_KEEPS_NONE:
    'Lärarandelarna tar alla postens lektioner, och postens lärare behåller minst en. ' +
    'Gör den som ska ha resten till postens lärare, eller minska andelarna.',
};

/**
 * The 409 for shares that do not fit their post: the rule broken in a
 * sentence that says what to change, and the rule as `reason` beside the code.
 */
export function requirementSharesConflict(reason: SharesRule | null): ConflictException {
  return new ConflictException({
    message:
      reason === null
        ? 'Timplanspostens lärarandelar ryms inte i dess lektioner. Ändra andelarna eller postens lektioner.'
        : SHARE_SENTENCES[reason],
    code: REQUIREMENT_SHARES_DO_NOT_FIT,
    // `params` too, which the exception filter forwards (it drops other
    // keys), so the web renders the rule in the reader's language.
    ...(reason !== null ? { reason, params: { reason } } : {}),
  });
}

/** The problem `code` of a timplanspost whose förläggningar do not fit it. */
export const REQUIREMENT_PLACEMENTS_DO_NOT_FIT = 'REQUIREMENT_PLACEMENTS_DO_NOT_FIT';

/**
 * The rule a write broke: placementFitOf's (src/requirement-placements/
 * placement-fit.ts) — the post's own five and the five of delade lektioner,
 * one per teacher — and POST, which only the trigger can say: the post's
 * group or subject was changed under rows that name them. SHARES, the refusal
 * of any förläggning on a shared post, went with 20270208090000.
 */
export type PlacementsRule =
  | 'LENGTH'
  | 'COUNT'
  | 'WEEKS'
  | 'PAIRS'
  | 'PAIR_ROOM'
  | 'BLOCK'
  | 'POST'
  | 'NO_TEACHER'
  | 'TEACHER'
  | 'TEACHER_LENGTH'
  | 'TEACHER_PAIRS'
  | 'TEACHER_COUNT';

const PLACEMENT_RULES: readonly PlacementsRule[] = [
  'LENGTH',
  'COUNT',
  'WEEKS',
  'PAIRS',
  'PAIR_ROOM',
  'BLOCK',
  'POST',
  'NO_TEACHER',
  'TEACHER',
  'TEACHER_LENGTH',
  'TEACHER_PAIRS',
  'TEACHER_COUNT',
];

/**
 * Recognises Förlagda poster's trigger refusal and reads which rule, as
 * requirementSharesRefusal does TS409: the driver's cause when the adapter
 * carries it, the rendered message otherwise. The triggers raise SQLSTATE
 * FP409 (not TP409, which the decided-plan triggers own and which
 * decidedTimplanRefusal answers for every message), with the rule as the
 * message's first word and DETAIL `requirementId=<uuid> reason=<RULE>` — ids
 * and the rule, never a person. A reason the gateway has no sentence for
 * (ISOLATION) is still this refusal, with `reason` null.
 *
 * The rules per teacher (20270208090000) are judged by a DEFERRED trigger: a
 * writer that did not ask for them at its last statement meets them at its
 * COMMIT, which Prisma 7.10 rejects with a raw DriverAdapterError carrying the
 * driver's fields under `cause` (driverAdapterCode). That is the same refusal.
 */
export function requirementPlacementsRefusal(
  error: unknown,
): { requirementId: string | null; reason: PlacementsRule | null } | null {
  let cause: DriverCause | undefined;
  let rendered = '';
  if (driverAdapterCode(error) === 'FP409') {
    cause = (error as { cause?: DriverCause }).cause;
  } else {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
    cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)?.driverAdapterError?.cause;
    const byMeta = cause?.originalCode === 'FP409';
    const byMessage = error.code === 'P2039' && error.message.includes('Code: `FP409`');
    if (!byMeta && !byMessage) return null;
    rendered = error.message;
  }
  const text =
    typeof cause?.originalMessage === 'string'
      ? cause.originalMessage
      : (/Message: `([\s\S]*)`/.exec(rendered)?.[1] ?? rendered);
  const detail = typeof cause?.detail === 'string' ? cause.detail : '';
  const token = /reason=([A-Z_]+)/.exec(detail)?.[1] ?? /^([A-Z_]+):/.exec(text)?.[1] ?? null;
  return {
    requirementId: /requirementId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    reason: PLACEMENT_RULES.includes(token as PlacementsRule) ? (token as PlacementsRule) : null,
  };
}

const PLACEMENT_SENTENCES: Record<PlacementsRule, string> = {
  LENGTH:
    'En förlagd lektion har en längd som posten inte har. Ange en av postens lektionslängder, eller ta bort förläggningen.',
  COUNT:
    'Fler lektioner av en längd är förlagda än posten har. Ta bort en förläggning, eller ge posten fler lektioner.',
  WEEKS:
    'En förläggning går andra veckor än postens. På en post med udda eller jämna veckor går varje förläggning postens veckor.',
  PAIRS:
    'På en post som går varje vecka är en förläggning varje vecka, eller så förläggs udda och jämna veckor i par av samma längd. ' +
    'Lägg till raden som saknas, eller ta bort den som står ensam.',
  PAIR_ROOM:
    'Udda och jämna veckor av samma längd är en lektion på två platser, och båda platserna måste ha en sal: motorn kan inte välja sal ' +
    'åt en halv lektion. Välj sal för båda halvorna, eller välj varje vecka och låt motorn välja sal.',
  BLOCK:
    'Posten ligger i ett parallellt block, som läggs på samma tider för alla poster. En enskild post i ett block kan inte förläggas. ' +
    'Ta bort förläggningarna, eller ta posten ur blocket.',
  POST: 'Posten kan inte ändras så här medan den har förläggningar. Ta bort förläggningarna först.',
  NO_TEACHER:
    'Posten har delade lektioner, och en förlagd lektion anger ingen lärare. En lektion som ingen undervisar kan inte förläggas: ' +
    'välj lärare för förläggningen, eller ge först delen en lärare.',
  TEACHER:
    'En förlagd lektion anger en lärare som inte har någon av postens lektioner. Välj en av postens lärare för förläggningen, ' +
    'eller ta bort den.',
  TEACHER_LENGTH:
    'En förlagd lektions lärare har ingen lektion av den längden på posten. Välj en av lärarens längder, eller en annan lärare.',
  TEACHER_PAIRS:
    'Udda och jämna veckor av samma längd är en lektion och förläggs i par med samma lärare. Ge båda raderna samma lärare, ' +
    'eller lägg till raden som saknas.',
  TEACHER_COUNT:
    'Fler av en lärares lektioner av en längd är förlagda än lärarens del av posten har. Ta bort en förläggning, ' +
    'eller välj en annan lärare för den.',
};

/**
 * A change of the post refused for a förläggning that names nobody, because
 * its teacher was removed: no teacher can be chosen for it until the change
 * is saved, and the change waits for it, so the one way on is to remove it.
 */
const UNSTAFFED_SENTENCE =
  'Förläggningen har ingen lärare sedan dess lärare togs bort, och ändringen lämnar ingen lektion utan lärare för den. ' +
  'Ta bort förläggningen först, och förlägg lektionen igen när posten har sina lärare.';

/**
 * A change of the post that gives it a new huvudlärare and shares its lessons at once, refused for a förläggning of the huvudlärare
 * who is replaced: it cannot be said whose lesson the förläggning is, so the change is made in two steps.
 */
const STARTS_SHARING_SENTENCE =
  'Posten får en ny huvudlärare och delade lektioner i samma ändring, och då går det inte att avgöra vems lektion förläggningen är. ' +
  'Byt huvudlärare först och dela lektionerna i ett eget steg, eller ta bort förläggningen först.';

/** Where a förläggning stands, for a refusal that has to say which one is to be changed first. */
export interface NamedPlacement {
  dayOfWeek: number;
  /** HH:MM. */
  start: string;
  /** HH:MM. */
  end: string;
  recurrence: string;
}

/**
 * The 409 for förläggningar that do not fit their post: the rule in a
 * sentence that says what to change, and the rule as `reason` in `params`,
 * which the exception filter forwards (it drops every other key and anything
 * not flat), so the web renders it in the reader's language. `index` is the
 * row's place in a PUT's list; `placement` the stored förläggning a change of
 * the post has to wait for, by weekday, clock and weeks (`day`, `start`,
 * `end`, `weeks`) and never by person; `requirementId` the post it is on, so
 * that a write of many posts (the staffing proposal) can say which; and
 * `unstaffed` that the förläggning names nobody (its teacher was removed),
 * for which the one way on is to remove it (`unstaffed: 1`); and
 * `startsSharing` that the post got a new huvudlärare and its shares in one
 * change, so that the förläggning's lesson cannot be told (`starts: 1`).
 */
export function requirementPlacementsConflict(
  reason: PlacementsRule | null,
  at: { index?: number; placement?: NamedPlacement; requirementId?: string; unstaffed?: boolean; startsSharing?: boolean } = {},
): ConflictException {
  const named = at.placement
    ? {
        day: at.placement.dayOfWeek,
        start: at.placement.start,
        end: at.placement.end,
        weeks: at.placement.recurrence,
      }
    : {};
  const where = at.placement
    ? `Förläggningen ${WEEKDAY_NAMES[at.placement.dayOfWeek] ?? at.placement.dayOfWeek} ${at.placement.start}–${at.placement.end} måste ändras först. `
    : '';
  return new ConflictException({
    message:
      reason === null
        ? 'Förläggningarna passar inte timplansposten. Ändra förläggningarna eller posten.'
        : where + (at.unstaffed ? UNSTAFFED_SENTENCE : at.startsSharing && reason === 'TEACHER' ? STARTS_SHARING_SENTENCE : PLACEMENT_SENTENCES[reason]),
    code: REQUIREMENT_PLACEMENTS_DO_NOT_FIT,
    ...(reason !== null
      ? {
          reason,
          params: {
            reason,
            ...(at.index !== undefined ? { index: at.index } : {}),
            ...named,
            ...(at.requirementId !== undefined ? { requirementId: at.requirementId } : {}),
            ...(at.unstaffed ? { unstaffed: 1 } : {}),
            ...(at.startsSharing && reason === 'TEACHER' ? { starts: 1 } : {}),
          },
        }
      : {}),
  });
}

/** The problem `code` of a parallel block whose förläggningar do not fit it. */
export const BLOCK_PLACEMENTS_DO_NOT_FIT = 'BLOCK_PLACEMENTS_DO_NOT_FIT';

/**
 * The rule a write of a block's förläggningar broke: block-placement-fit.ts's, and the same seven
 * the trigger of migration 20270218090000 judges (it also has ISOLATION, which the gateway has no
 * sentence for).
 */
export type BlockPlacementsRule = 'FOLLOWER' | 'EMPTY' | 'SHARES' | 'LENGTH' | 'WEEKS' | 'COUNT' | 'MEMBER';

const BLOCK_PLACEMENT_RULES: readonly BlockPlacementsRule[] = ['FOLLOWER', 'EMPTY', 'SHARES', 'LENGTH', 'WEEKS', 'COUNT', 'MEMBER'];

/**
 * Recognises Förlagda block's trigger refusal, as requirementPlacementsRefusal does FP409: SQLSTATE
 * BP409 (taken by nothing else), the rule as the message's first word and DETAIL
 * `blockId=<uuid> reason=<RULE>`: ids and the rule, never a person. The driver's cause when the
 * adapter carries it, the rendered message otherwise. A reason the gateway has no sentence for
 * (ISOLATION) is still this refusal, with `reason` null.
 */
export function blockPlacementsRefusal(error: unknown): { blockId: string | null; reason: BlockPlacementsRule | null } | null {
  let cause: DriverCause | undefined;
  let rendered = '';
  if (driverAdapterCode(error) === 'BP409') {
    cause = (error as { cause?: DriverCause }).cause;
  } else {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
    cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)?.driverAdapterError?.cause;
    const byMeta = cause?.originalCode === 'BP409';
    const byMessage = error.code === 'P2039' && error.message.includes('Code: `BP409`');
    if (!byMeta && !byMessage) return null;
    rendered = error.message;
  }
  const text =
    typeof cause?.originalMessage === 'string'
      ? cause.originalMessage
      : (/Message: `([\s\S]*)`/.exec(rendered)?.[1] ?? rendered);
  const detail = typeof cause?.detail === 'string' ? cause.detail : '';
  const token = /reason=([A-Z_]+)/.exec(detail)?.[1] ?? /^([A-Z_]+):/.exec(text)?.[1] ?? null;
  return {
    blockId: /blockId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    reason: BLOCK_PLACEMENT_RULES.includes(token as BlockPlacementsRule) ? (token as BlockPlacementsRule) : null,
  };
}

const BLOCK_PLACEMENT_SENTENCES: Record<BlockPlacementsRule, string> = {
  FOLLOWER:
    'Blocket följer ett annat blocks tider och förläggs inte själv. Förlägg det block det följer, så följer det här med.',
  EMPTY: 'Blocket har inga poster som kan sitta lektionen. Lägg posterna i blocket först, eller ta bort förläggningen.',
  SHARES:
    'En post i blocket delar sina lektioner mellan lärare, och ett sådant block kan inte förläggas ännu. ' +
    'Ta bort förläggningarna, eller ge posten sina lektioner hos en lärare.',
  LENGTH:
    'En förlagd lektion har en längd som blockets poster inte har. Ange en av blockets lektionslängder, eller ta bort förläggningen.',
  WEEKS:
    'En förlagd lektion går andra veckor än blockets. Ett block förläggs i sina egna veckor, och udda och jämna veckor i par stöds inte för block.',
  COUNT:
    'Fler lektioner av en längd är förlagda än blocket har. Ta bort en förläggning, eller ge blockets poster fler lektioner.',
  MEMBER: 'En sal är vald för en post som inte ligger i blocket. Välj sal bara för blockets poster.',
};

/**
 * The 409 for förläggningar that do not fit their block: the rule in a sentence that says what to
 * change, and the rule as `reason` in `params`, which the exception filter forwards (it drops every
 * other key and anything not flat). `index` is the lesson's place in a PUT's list, and `blockId`
 * the block the trigger names, so that a write of many blocks can say which.
 */
export function blockPlacementsConflict(
  reason: BlockPlacementsRule | null,
  at: { index?: number; blockId?: string; requirementId?: string } = {},
): ConflictException {
  return new ConflictException({
    message:
      reason === null
        ? 'Förläggningarna passar inte blocket. Ändra förläggningarna eller blocket.'
        : BLOCK_PLACEMENT_SENTENCES[reason],
    code: BLOCK_PLACEMENTS_DO_NOT_FIT,
    ...(reason !== null
      ? {
          reason,
          params: {
            reason,
            ...(at.index !== undefined ? { index: at.index } : {}),
            ...(at.blockId !== undefined ? { blockId: at.blockId } : {}),
            ...(at.requirementId !== undefined ? { requirementId: at.requirementId } : {}),
          },
        }
      : {}),
  });
}

const WEEKDAY_NAMES: Readonly<Record<number, string>> = { 1: 'måndag', 2: 'tisdag', 3: 'onsdag', 4: 'torsdag', 5: 'fredag' };

/** The problem `code` every refusal to touch a decided timplan carries. */
export const TIMPLAN_IS_DECIDED = 'TIMPLAN_IS_DECIDED';

/** What the decided-plan triggers (migration 20261006120000) name. */
export interface DecidedTimplanRefusal {
  planId: string | null;
  planName: string | null;
}

interface DriverCause {
  originalCode?: unknown;
  originalMessage?: unknown;
  detail?: unknown;
}

/**
 * Recognises the decided-plan triggers' refusal, and reads which plan.
 *
 * The triggers RAISE with SQLSTATE 'TP409', a class PostgreSQL does not
 * define, a message starting TIMPLAN_IS_DECIDED that names the plan in
 * quotes, and DETAIL localTimplanId=<uuid>. @prisma/adapter-pg maps no Prisma
 * code to an unknown SQLSTATE, so it arrives as P2039 ("Database error") with
 * the driver's own fields under meta.driverAdapterError.cause — measured
 * against PostgreSQL 16 through the real adapter, for a subject delete, a plan
 * UPDATE and an entry INSERT alike. The meta is the primary reading; the
 * rendered message ("Code: `TP409`") is the fallback, so an adapter release
 * that stops carrying the cause degrades to a 409 without the plan's name
 * rather than to a 500.
 */
export function decidedTimplanRefusal(error: unknown): DecidedTimplanRefusal | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const meta = error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined;
  const cause = meta?.driverAdapterError?.cause;
  const byMeta = cause?.originalCode === 'TP409';
  const byMessage = error.code === 'P2039' && error.message.includes('Code: `TP409`');
  if (!byMeta && !byMessage) return null;

  const text =
    typeof cause?.originalMessage === 'string' ? cause.originalMessage : error.message;
  const detail = typeof cause?.detail === 'string' ? cause.detail : '';
  return {
    planName: /lokal timplan "(.*)" är beslutad/.exec(text)?.[1] ?? null,
    planId: /localTimplanId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
  };
}

/** "A", "A" och "B", "A", "B" och "C" — each name in quotes. */
export function listNames(names: string[]): string {
  const quoted = names.map((name) => `"${name}"`);
  if (quoted.length <= 1) return quoted.join('');
  return `${quoted.slice(0, -1).join(', ')} och ${quoted[quoted.length - 1]}`;
}

/**
 * The 409 for a write that would change a decided plan, naming it when the
 * caller knows which. One sentence for every door — the timplan service's own
 * check, the trigger's refusal arriving through any service — so an admin
 * reads the same thing however they got there.
 */
export function decidedTimplanConflict(planNames: string[]): ConflictException {
  const which =
    planNames.length === 0
      ? 'Den lokala timplanen är beslutad'
      : planNames.length === 1
        ? `Den lokala timplanen ${listNames(planNames)} är beslutad`
        : `De lokala timplanerna ${listNames(planNames)} är beslutade`;
  const reopen =
    planNames.length > 1
      ? 'Öppna dem igen som nya utkast för att göra ändringar.'
      : 'Öppna den igen som ett nytt utkast för att göra ändringar.';
  return new ConflictException({
    message: `${which} och kan inte ändras. ${reopen}`,
    code: TIMPLAN_IS_DECIDED,
  });
}

/** The problem `code` of a refused delete of a plan some läsår follows. */
export const TIMPLAN_IN_USE = 'TIMPLAN_IN_USE';

/** The key that refuses deleting a plan a (läsår, årskurs) follows. */
const YEAR_TIMPLAN_PLAN_KEY = 'AcademicYearTimplans_localTimplanId_schoolId_fkey';

/**
 * Recognises the ON DELETE RESTRICT refusal of AcademicYearTimplans' plan key
 * (migration 20261007130000): a DELETE on LocalTimplans that a year still
 * points at. @prisma/adapter-pg reports it as P2003 with the constraint under
 * meta.driverAdapterError.cause.constraint.index and the driver's message
 * "update or delete on table "LocalTimplans" violates foreign key constraint
 * …" — measured against PostgreSQL 16 through the real adapter for delete and
 * deleteMany alike.
 *
 * The SAME constraint also refuses the other direction — an attachment
 * INSERTed or UPDATEd to name a plan that does not exist ("insert or update
 * on table "AcademicYearTimplans" …") — and that one is NOT in use: it is the
 * generic P2003. So the side is read off the message, and when the cause is
 * gone, off meta.modelName (the model whose operation failed: LocalTimplan
 * for the delete, AcademicYearTimplan for the write).
 */
export function isTimplanInUseRefusal(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code !== 'P2003') return false;
  const meta = error.meta as
    | { modelName?: unknown; driverAdapterError?: { cause?: DriverCause & { constraint?: { index?: unknown } } } }
    | undefined;
  const cause = meta?.driverAdapterError?.cause;
  const constraint =
    typeof cause?.constraint?.index === 'string'
      ? cause.constraint.index
      : (/constraint: `([^`]+)`/.exec(error.message)?.[1] ?? null);
  if (constraint !== YEAR_TIMPLAN_PLAN_KEY) return false;
  if (typeof cause?.originalMessage === 'string') {
    return cause.originalMessage.startsWith('update or delete on table "LocalTimplans"');
  }
  return meta?.modelName === 'LocalTimplan';
}

/**
 * The 409 for deleting a plan some läsår follows, naming the years when the
 * caller knows them (the service asks first; the key's refusal does not say).
 */
export function timplanInUseConflict(yearNames: string[]): ConflictException {
  const which =
    yearNames.length === 0
      ? 'Den lokala timplanen följs av minst ett läsår'
      : yearNames.length === 1
        ? `Den lokala timplanen följs av läsåret ${listNames(yearNames)}`
        : `Den lokala timplanen följs av läsåren ${listNames(yearNames)}`;
  return new ConflictException({
    message: `${which} och kan inte tas bort. Välj en annan timplan för de årskurserna under läsårets "Timplan per årskurs" först.`,
    code: TIMPLAN_IN_USE,
  });
}

/** The problem `code` of a write the database aborted for a concurrent one. */
export const WRITE_CONFLICT = 'WRITE_CONFLICT';

/**
 * A deadlock (40P01) or a serialization failure (40001). @prisma/adapter-pg
 * reports both as the TransactionWriteConflict kind, which Prisma surfaces as
 * P2034 — measured for a deadlock between a timplan save and a subject delete
 * in scripts/test/prisma-adapter-probe.ts. The SQLSTATE under a P2039 is the
 * fallback, for an adapter release that stops mapping them.
 *
 * A COMMIT that fails is the third shape: Prisma 7.10 rejects the
 * interactive transaction with the adapter's own DriverAdapterError, no
 * code and no meta, the driver's fields under `cause` (driverAdapterCode).
 * A membership write's events move at its COMMIT (migration
 * 20261215090000), so a deadlock can now happen there, and it is the same
 * 409 (probe check el-h, through withRls).
 */
export function isWriteConflict(error: unknown): boolean {
  const atCommit = driverAdapterCode(error);
  if (atCommit !== undefined) return atCommit === '40P01' || atCommit === '40001';
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === 'P2034') return true;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  return cause?.originalCode === '40P01' || cause?.originalCode === '40001';
}

/**
 * The SQLSTATE a write conflict (isWriteConflict) carries, for the log line: 40P01 or 40001 as the driver gave it (under meta.driverAdapterError for a statement, on the adapter's own
 * error for a COMMIT), else the Prisma code (P2034). Undefined for what is not Prisma's or the adapter's error (a 409 a service has already made). Nothing of the statement.
 */
export function writeConflictState(error: unknown): string | undefined {
  const atCommit = driverAdapterCode(error);
  if (atCommit !== undefined) return atCommit;
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return undefined;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)?.driverAdapterError?.cause;
  return typeof cause?.originalCode === 'string' ? cause.originalCode : error.code;
}

/**
 * The SQLSTATE of the adapter's own error, which is how Prisma 7.10 reports
 * a failed COMMIT: an Error named DriverAdapterError whose `cause` carries
 * the driver's originalCode. Undefined for anything else, a Prisma error
 * included (its SQLSTATE sits under meta.driverAdapterError instead).
 */
export function driverAdapterCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ((error as { name?: unknown }).name !== 'DriverAdapterError') return undefined;
  const original = (error as { cause?: { originalCode?: unknown } }).cause?.originalCode;
  return typeof original === 'string' ? original : undefined;
}

/**
 * Whether an EXCLUSION constraint refused the write (SQLSTATE 23P01), as a model
 * call reports it (under meta.driverAdapterError). A caller that knows which
 * constraint it can meet says what that means; this only reads the state.
 *
 * Only the statement's own refusal is read: the exclusion constraints a caller
 * of this meets (LunchSittings_one_meal_at_a_time) are not deferrable, so they
 * are checked at the statement and never at COMMIT, where a DriverAdapterError
 * would carry the state.
 */
export function exclusionViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  return cause?.originalCode === '23P01';
}

/** The 409 for a write the database aborted because another one ran at once. */
export function writeConflict(): ConflictException {
  return new ConflictException({
    message:
      'En annan ändring pågick samtidigt, och databasen avbröt den här för att de inte skulle skriva över varandra. ' +
      'Inget sparades. Försök igen.',
    code: WRITE_CONFLICT,
  });
}

/**
 * The lokal timplan CHECKs (migrations 20261006120000 and 20261007130000),
 * the Fas 2 tjänstefördelning CHECKs (20261007090000), the lektionslängder
 * CHECK (20261008090000), the plan's årskurs span (20261219090000, the two a
 * request can reach: the stamps are the trigger's), Lärarens dag's three (20261123090000) and the
 * rastvaktsschema's (20261207090000) by constraint name, as the field and the bound a 400 should state. The DTOs mirror each
 * bound, so this is the second line: a value a DTO counted differently from
 * the column (lengths are code points on both sides now, but the next
 * difference will not announce itself) answers 400 naming the field rather
 * than 500.
 */
/**
 * A CHECK's refusal: the sentence that names the field, and the code it is held by (hand-chosen, never made from the constraint's name).
 *
 * Four codes are the service's own for the same rule (ABSENCE_WATCH_FIGURES, CONSECUTIVE_RULE_HALF, LOCAL_TIMPLAN_GRADE_SPAN_HALF, TIOARIG_YEAR_TOO_EARLY). Seven other rules are
 * asked first by a service under ANOTHER code (g735), so a client can meet one reason as two codes, by which of the two lines took it: CAREER_SHARE_TOTAL (CAREER_SHARES_ABOVE_WHOLE),
 * TEACHING_BLOCK_NAME_INVALID (BLOCK_NAME_INVALID), SUPERVISION_WINDOW_ORDER (SHIFT_ENDS_BEFORE_START), SUPERVISION_DATES_REVERSED (VALID_TO_BEFORE_FROM),
 * SUPERVISION_SHIFT_NOT_WHOLE_MINUTES (FIELD_WHOLE_MINUTES), SUPERVISION_OUT_OF_DAY (CLOCK_OUT_OF_DAY) and SUPERVISION_GRADE_SPAN_INVALID (GRADES_REVERSED, in part). The service's
 * sentences carry values (`params`) that a CHECK has not got, and one code for both would give the web a sentence it cannot fill.
 */
export interface NamedCheck {
  readonly code: string;
  readonly message: string;
}
const check = (code: string, message: string): NamedCheck => ({ code, message });

export const NAMED_CHECKS: Readonly<Record<string, NamedCheck>> = {
  LocalTimplans_name_is_sane: check(LOCAL_TIMPLAN_NAME_INVALID, 'name: timplanen behöver ett namn på högst 100 tecken.'),
  LocalTimplans_planningWeeks_is_sane: check(PLANNING_WEEKS_OUT_OF_RANGE, 'planningWeeks: mellan 20,0 och 40,0 veckor.'),
  LocalTimplans_decisionNote_is_sane: check(TIMPLAN_DECISION_NOTE_INVALID, 'decisionNote: beslutet behöver en anteckning på högst 500 tecken som identifierar det.'),
  LocalTimplans_gradeSpan_is_a_pair: check(LOCAL_TIMPLAN_GRADE_SPAN_HALF, 'gradeFrom och gradeTo: årskurspannet anges med båda, eller med inget av dem för hela skolformen.'),
  LocalTimplans_gradeSpan_is_sane: check(LOCAL_TIMPLAN_GRADE_SPAN_INVALID, 'gradeFrom och gradeTo: årskurserna är 0 (förskoleklass) till 11, och den första kan inte komma efter den sista.'),
  LocalTimplanEntries_gradeLevel_is_sane: check(TIMPLAN_ENTRY_GRADE_OUT_OF_RANGE, 'gradeLevel: årskursen är 0 (förskoleklass) till 11.'),
  LocalTimplanEntries_minutesPerWeek_is_sane: check(TIMPLAN_ENTRY_MINUTES_OUT_OF_RANGE, 'minutesPerWeek: 0 till 1200 minuter per vecka.'),
  LocalTimplanEntries_note_is_sane: check(TIMPLAN_ENTRY_NOTE_TOO_LONG, 'note: anteckningen kan vara högst 500 tecken.'),
  AcademicYearTimplans_gradeLevel_is_sane: check(YEAR_TIMPLAN_GRADE_OUT_OF_RANGE, 'gradeLevel: årskursen är 0 (förskoleklass) till 11.'),
  // Frånvarobevakning (20261231090100): a limit's figures follow its kind.
  AbsenceWatchLimits_a_kind_has_its_figures: check(
    ABSENCE_WATCH_FIGURES,
    'percent, windowDays och consecutiveDays: en andelsgräns har en andel på 1 till 100 % och 7 till 60 dagar, en gräns i följd 2 till 30 skoldagar.',
  ),
  // Rapporteringsgrad (20270112090100): how long a register may wait before a lesson is open too long.
  ReportingSettings_open_after_days_is_sane: check(OPEN_AFTER_DAYS_OUT_OF_RANGE, 'openAfterDays: gränsen för en öppen lektion är 1 till 30 dagar.'),
  AcademicYears_tioarig_from_2028: check(TIOARIG_YEAR_TOO_EARLY, TIOARIG_TOO_EARLY),
  TeachingRequirements_teacher_load_percent_is_sane: check(TEACHER_LOAD_PERCENT_OUT_OF_RANGE, 'teacherLoadPercent: andelen som räknas för läraren är 0 till 200 %.'),
  TeachingRequirements_co_teacher_load_percent_is_sane: check(CO_TEACHER_LOAD_PERCENT_OUT_OF_RANGE, 'coTeacherLoadPercent: andelen som räknas för medläraren är 0 till 200 %.'),
  TeacherEmployments_firstTeacherPercent_check: check(FIRST_TEACHER_PERCENT_OUT_OF_RANGE, 'firstTeacherPercent: försteläraruppdragets andel är 1 till 100 % av tjänsten, i hela procent.'),
  TeacherEmployments_lecturerPercent_check: check(LECTURER_PERCENT_OUT_OF_RANGE, 'lecturerPercent: lektorsuppdragets andel är 1 till 100 % av tjänsten, i hela procent.'),
  TeacherEmployments_career_share_check: check(CAREER_SHARE_TOTAL, 'firstTeacherPercent: förstelärar- och lektorsuppdraget kan tillsammans vara högst hela tjänsten.'),
  TeacherEmployments_maxTeachingDaysPerWeek_check: check(TEACHING_DAYS_OUT_OF_RANGE, 'maxTeachingDaysPerWeek: tjänsten medger 1 till 6 undervisningsdagar i veckan, eller ingen gräns.'),
  // Sammanhängande undervisning (20261218090000), on the post beside the days.
  TeacherEmployments_maxConsecutiveTeachingMinutes_check: check(
    CONSECUTIVE_LIMIT_OUT_OF_RANGE,
    'maxConsecutiveTeachingMinutes: gränsen för undervisning i följd är 30 till 480 minuter, i femminuterssteg.',
  ),
  TeacherEmployments_consecutiveBreakMinutes_check: check(CONSECUTIVE_BREAK_OUT_OF_RANGE, 'consecutiveBreakMinutes: pausen som avslutar en följd är 5 till 120 minuter, i femminuterssteg.'),
  TeacherEmployments_consecutive_is_a_pair_check: check(CONSECUTIVE_RULE_HALF, 'maxConsecutiveTeachingMinutes: gränsen för undervisning i följd och pausen anges tillsammans, eller ingen av dem.'),
  // Löne-id (20270206090000): the DTO trims and makes blank null; this is a writer that went around it.
  TeacherEmployments_payrollNumber_check: check(PAYROLL_NUMBER_INVALID, 'payrollNumber: Löne-id är 1 till 30 tecken, utan mellanslag först eller sist och utan radbrytningar.'),
  TeacherWorkRules_maxTeachingMinutesPerDay_check: check(DAY_CEILING_OUT_OF_RANGE, 'maxTeachingMinutesPerDay: dagstaket är 30 till 720 minuter, i femminuterssteg.'),
  TeacherWorkRules_preferredFreeDayOfWeek_check: check(FREE_DAY_OUT_OF_RANGE, 'preferredFreeDayOfWeek: den önskade lediga dagen är en veckodag, 1 (måndag) till 7 (söndag).'),
  TeacherDuties_label_is_sane: check(DUTY_LABEL_INVALID, 'label: uppdraget behöver ett namn på högst 80 tecken.'),
  TeacherDuties_minutesPerWeek_is_sane: check(DUTY_MINUTES_OUT_OF_RANGE, 'minutesPerWeek: ett uppdrag är 1 till 2400 minuter per vecka.'),
  TeacherDuties_note_is_sane: check(DUTY_NOTE_TOO_LONG, 'note: anteckningen kan vara högst 500 tecken.'),
  TimplanCredits_minutes_is_sane: check(CREDIT_MINUTES_OUT_OF_RANGE, 'minutes: 1 till 600 minuter för dagen, i hela minuter.'),
  TimplanCredits_grade_span_is_whole: check(CREDIT_GRADE_SPAN_HALF, 'minGradeLevel: minGradeLevel och maxGradeLevel anges tillsammans, eller ingen av dem.'),
  TimplanCredits_grade_span_is_ordered: check(CREDIT_GRADE_SPAN_INVALID, 'minGradeLevel: årskurserna är 0 till 12, den lägsta först.'),
  TimplanCredits_scope_is_one: check(CREDIT_SCOPE_BOTH, 'studentGroupId: beslutet gäller en grupp eller ett årskursspann, inte båda.'),
  TimplanCredits_name_is_sane: check(CREDIT_NAME_INVALID, 'name: beslutet behöver ett namn på högst 80 tecken.'),
  TimplanCredits_note_is_sane: check(CREDIT_NOTE_INVALID, 'note: anteckningen kan vara högst 500 tecken, och inte bara blanktecken.'),
  TeachingBlocks_name_is_sane: check(TEACHING_BLOCK_NAME_INVALID, 'name: blocket behöver ett namn på högst 80 tecken, utan blanksteg först eller sist.'),
  SupervisionAreas_name_named: check(SUPERVISION_AREA_NAME_INVALID, 'name: rastvaktsområdet behöver ett namn på högst 60 tecken, utan blanksteg först eller sist.'),
  SupervisionAreas_grade_span: check(SUPERVISION_GRADE_SPAN_INVALID, 'minGradeLevel: årskurserna anges båda eller ingen, 0 till 12, den lägsta först.'),
  SupervisionAreas_guards_range: check(SUPERVISION_GUARDS_OUT_OF_RANGE, 'guardsNeeded: ett område behöver 0 till 10 rastvakter samtidigt.'),
  SupervisionShifts_day_is_iso: check(SUPERVISION_DAY_INVALID, 'dayOfWeek: anges som veckodag 1 (måndag) till 7 (söndag).'),
  SupervisionShifts_window_is_ordered: check(SUPERVISION_WINDOW_ORDER, 'endTime: passet måste sluta efter att det börjar.'),
  SupervisionShifts_within_the_day: check(SUPERVISION_OUT_OF_DAY, 'endTime: ett pass ligger inom ett dygn, 00:00 till 23:59.'),
  SupervisionShifts_whole_minutes: check(SUPERVISION_SHIFT_NOT_WHOLE_MINUTES, 'startTime: anges i hela minuter.'),
  SupervisionShifts_dates_are_ordered: check(SUPERVISION_DATES_REVERSED, 'validTo: Till ligger före Från.'),
  SupervisionShifts_dates_on_the_weekday: check(SUPERVISION_DATES_OFF_WEEKDAY, 'validFrom: Från och Till är dagar då passet går, alltså passets veckodag.'),
  SupervisionShifts_note_is_short: check(SUPERVISION_NOTE_INVALID, 'note: anteckningen kan vara högst 200 tecken.'),
  StudentGroups_only_a_teaching_group_replaces: check(
    REPLACES_SUBJECT_NOT_TEACHING_GROUP,
    'replacesSubjectId: bara en undervisningsgrupp som inte är en halvklass kan ersätta klassens lektioner i ett ämne.',
  ),
  TeachingRequirements_lesson_lengths_are_canonical: check(
    LESSON_LENGTHS_NOT_CANONICAL,
    'lessonLengths: en längd per lektion, längsta först, 15–240 minuter i femminuterssteg och ' +
    'två eller tre olika längder — och lessonsPerWeek och minutesPerLesson ska vara antalet och den längsta.',
  ),
  // Kolumnmappning (20270223090000): the DTO and the service refuse these first. The 40 000 bytes of the posts are the one
  // bound only the database counts (jsonb's own text, with its spaces), so a template of 200 long headers meets it here.
  ImportMappingTemplates_placements_check: check(MAPPING_TEMPLATE_TOO_LARGE, 'placements: en mall rymmer högst 200 kolumner och 40 000 byte. Korta rubrikerna eller spara två mallar.'),
  ImportMappingTemplates_name_check: check(MAPPING_TEMPLATE_NAME_INVALID, 'name: mallens namn är 1–80 tecken, utan styrtecken.'),
  ImportMappingTemplates_headerRow_check: check(MAPPING_TEMPLATE_HEADER_ROW_INVALID, 'headerRow: rubrikraden är rad 1 till 20.'),
  ImportMappingTemplates_kind_check: check(MAPPING_TEMPLATE_KIND_UNKNOWN, 'kind: importens sort är en av de tretton som mallarna gäller.'),
};

/** TimplanCredits' composite keys (migration 20261009100000) and the field each guards. */
const TIMPLAN_CREDIT_KEYS: Record<string, string> = {
  TimplanCredits_academicYearId_schoolId_fkey: 'academicYearId',
  TimplanCredits_subjectId_schoolId_fkey: 'subjectId',
  TimplanCredits_studentGroupId_schoolId_fkey: 'studentGroupId',
};

/**
 * The body field a TimplanCredits key refused (23503 on an INSERT or UPDATE of
 * a credit), or null. Read like isTimplanInUseRefusal: the constraint from the
 * driver's cause, else from the rendered message. Only the write side — none
 * of these keys is referenced FROM another table, so a delete never meets one.
 */
export function timplanCreditKeyField(error: unknown): string | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2003') return null;
  const cause = (
    error.meta as { driverAdapterError?: { cause?: DriverCause & { constraint?: { index?: unknown } } } } | undefined
  )?.driverAdapterError?.cause;
  const constraint =
    typeof cause?.constraint?.index === 'string'
      ? cause.constraint.index
      : (/constraint: `([^`]+)`/.exec(error.message)?.[1] ??
        /foreign key constraint "([^"]+)"/.exec(typeof cause?.originalMessage === 'string' ? cause.originalMessage : '')?.[1] ??
        null);
  return constraint ? (TIMPLAN_CREDIT_KEYS[constraint] ?? null) : null;
}

/**
 * The refusal of a CHECK violation (23514) named in NAMED_CHECKS, or null. The
 * adapter maps no Prisma code to 23514, so it arrives as P2039 with the
 * constraint's name in the driver's message.
 */
export function namedCheck(error: unknown): NamedCheck | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  const text = typeof cause?.originalMessage === 'string' ? cause.originalMessage : error.message;
  if (cause?.originalCode !== '23514' && !text.includes('violates check constraint')) return null;
  const constraint = /check constraint "([^"]+)"/.exec(text)?.[1];
  return constraint ? (NAMED_CHECKS[constraint] ?? null) : null;
}

/** The sentence alone, for a caller that reads what the CHECK says. */
export function namedCheckViolation(error: unknown): string | null {
  return namedCheck(error)?.message ?? null;
}

/** The problem `code` of a duty slot that is not the duty teacher's own weekly UNAVAILABLE time. */
export const TEACHER_DUTY_BLOCK_MISMATCH = 'TEACHER_DUTY_BLOCK_MISMATCH';
/** The problem `code` of a teacher writing the slot an uppdrag holds. */
export const TEACHER_DUTY_BLOCK_IS_THE_ADMINS = 'TEACHER_DUTY_BLOCK_IS_THE_ADMINS';

/** What the slot-link triggers (migration 20261007090000) report. */
export interface TeacherDutyBlockRefusal {
  sqlState: 'TD409' | 'TD403';
  teacherDutyId: string | null;
  availabilityConstraintId: string | null;
}

/**
 * Recognises the slot-link triggers' refusal. Like TP409 it is a SQLSTATE
 * class PostgreSQL does not define, so the adapter hands it over as P2039 with
 * the driver's fields under meta.driverAdapterError.cause; the rendered
 * message is the fallback. DETAIL carries the two ids, never a person.
 */
export function teacherDutyBlockRefusal(error: unknown): TeacherDutyBlockRefusal | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  const original = typeof cause?.originalCode === 'string' ? cause.originalCode : null;
  const rendered =
    error.code === 'P2039' ? (/Code: `(TD409|TD403)`/.exec(error.message)?.[1] ?? null) : null;
  const sqlState = original === 'TD409' || original === 'TD403' ? original : rendered;
  if (sqlState !== 'TD409' && sqlState !== 'TD403') return null;
  const detail = typeof cause?.detail === 'string' ? cause.detail : '';
  return {
    sqlState,
    teacherDutyId: /teacherDutyId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    availabilityConstraintId: /availabilityConstraintId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
  };
}

/** The 409 or 403 for a write that would break a duty's slot link. */
export function teacherDutyBlockException(
  refusal: TeacherDutyBlockRefusal,
): ConflictException | ForbiddenException {
  if (refusal.sqlState === 'TD403') {
    return new ForbiddenException({
      message:
        'Tiden är blockerad av ett uppdrag och ändras av en administratör, genom uppdraget.',
      code: TEACHER_DUTY_BLOCK_IS_THE_ADMINS,
    });
  }
  return new ConflictException({
    message:
      'Tiden är blockerad av ett uppdrag och måste förbli en återkommande otillgänglighet för uppdragets egen lärare. ' +
      'Ändra eller ta bort den genom uppdraget.',
    code: TEACHER_DUTY_BLOCK_MISMATCH,
  });
}

/** The reason tokens the läsårsrullning link triggers (migration 20261007150000) raise, each a 409 code. */
export const ROLLOVER_LINK_IS_FIXED = 'ROLLOVER_LINK_IS_FIXED';
export const ROLLOVER_LINK_MISMATCH = 'ROLLOVER_LINK_MISMATCH';
export const ROLLOVER_GROUP_IS_LINKED = 'ROLLOVER_GROUP_IS_LINKED';

export type RolloverLinkReason =
  | typeof ROLLOVER_LINK_IS_FIXED
  | typeof ROLLOVER_LINK_MISMATCH
  | typeof ROLLOVER_GROUP_IS_LINKED;

/** What the link triggers report: the reason, and the written row's own id. */
export interface RolloverLinkRefusal {
  reason: RolloverLinkReason;
  academicYearId: string | null;
  studentGroupId: string | null;
}

const ROLLOVER_REASON = /\b(ROLLOVER_LINK_IS_FIXED|ROLLOVER_LINK_MISMATCH|ROLLOVER_GROUP_IS_LINKED)\b/;

/**
 * Recognises the link triggers' refusal. LR409, like TP409 and TD409, is a
 * SQLSTATE class PostgreSQL does not define, so the adapter hands it over as
 * P2039 with the driver's fields under meta.driverAdapterError.cause; the
 * rendered message ("Code: `LR409`. Message: `ROLLOVER_…`") is the fallback
 * for both the code and the reason. An LR409 whose reason cannot be read is
 * still a 409, under ROLLOVER_LINK_IS_FIXED: all three say that a written
 * link stays as written. DETAIL carries the written row's own id only.
 */
export function rolloverLinkRefusal(error: unknown): RolloverLinkRefusal | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  const byMeta = cause?.originalCode === 'LR409';
  const byMessage = error.code === 'P2039' && error.message.includes('Code: `LR409`');
  if (!byMeta && !byMessage) return null;
  const text =
    typeof cause?.originalMessage === 'string' ? cause.originalMessage : error.message;
  const reason = (ROLLOVER_REASON.exec(text)?.[1] ?? ROLLOVER_LINK_IS_FIXED) as RolloverLinkReason;
  const detail = typeof cause?.detail === 'string' ? cause.detail : '';
  return {
    reason,
    academicYearId: /academicYearId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    studentGroupId: /studentGroupId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
  };
}

const ROLLOVER_LINK_MESSAGES: Record<RolloverLinkReason, string> = {
  ROLLOVER_LINK_IS_FIXED:
    'Kopplingen till förra läsårets läsår eller grupp sätts när läsåret rullas vidare och kan inte ändras i efterhand.',
  ROLLOVER_LINK_MISMATCH:
    'En grupps föregångare måste ligga i läsåret före gruppens eget läsår, i samma skola.',
  ROLLOVER_GROUP_IS_LINKED:
    'Gruppen är kopplad till en grupp i förra eller nästa läsår och kan inte flyttas till ett annat läsår.',
};

/** The 409 for a write the link triggers refused, coded by its reason. */
export function rolloverLinkConflict(refusal: Pick<RolloverLinkRefusal, 'reason'>): ConflictException {
  return new ConflictException({
    message: ROLLOVER_LINK_MESSAGES[refusal.reason],
    code: refusal.reason,
  });
}

/** The problem `code` of a subject pointed at a subject that itself uses another's behörighet (SQLSTATE QS409). */
export const SUBJECT_QUALIFICATION_SOURCE_INHERITS = 'SUBJECT_QUALIFICATION_SOURCE_INHERITS';
/** The problem `code` of a subject that others use the behörighet of, given a pointer of its own (SQLSTATE QS409). */
export const SUBJECT_QUALIFICATION_IS_INHERITED = 'SUBJECT_QUALIFICATION_IS_INHERITED';
/** The problem `code` of a subject pointed at itself (the service's own sentence; the CHECK is the second line). */
export const SUBJECT_QUALIFICATION_IS_ITSELF = 'SUBJECT_QUALIFICATION_IS_ITSELF';

/** What the Subjects trigger of 20270225090000 names. */
export interface QualificationSourceRefusal {
  code: typeof SUBJECT_QUALIFICATION_SOURCE_INHERITS | typeof SUBJECT_QUALIFICATION_IS_INHERITED;
  /** DETAIL subjectId=<uuid>: the subject written. */
  subjectId: string | null;
  /** DETAIL sourceId=<uuid>, on SOURCE_INHERITS: the subject chosen. */
  sourceId: string | null;
  /** DETAIL inheritorId=<uuid>, on IS_INHERITED: one subject that uses the written one. */
  inheritorId: string | null;
}

const QUALIFICATION_SOURCE_REASON = /\b(SUBJECT_QUALIFICATION_SOURCE_INHERITS|SUBJECT_QUALIFICATION_IS_INHERITED)\b/;

/**
 * Recognises the Subjects trigger's refusal (QS409, a SQLSTATE PostgreSQL does
 * not define: P2039 from a model call, P2010 from raw SQL, the driver's fields
 * under meta.driverAdapterError.cause, the rendered "Code: `QS409`" as the
 * fallback for both the code and the reason). A QS409 whose reason cannot be
 * read is still a refusal of a chain, under SOURCE_INHERITS.
 */
export function qualificationSourceRefusal(error: unknown): QualificationSourceRefusal | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  const byMeta = cause?.originalCode === 'QS409';
  const byMessage = (error.code === 'P2039' || error.code === 'P2010') && error.message.includes('Code: `QS409`');
  if (!byMeta && !byMessage) return null;
  const text = typeof cause?.originalMessage === 'string' ? cause.originalMessage : error.message;
  const code = (QUALIFICATION_SOURCE_REASON.exec(text)?.[1] ??
    SUBJECT_QUALIFICATION_SOURCE_INHERITS) as QualificationSourceRefusal['code'];
  const detail = typeof cause?.detail === 'string' ? cause.detail : '';
  const read = (name: string) => new RegExp(`(?:^| )${name}=([0-9a-f-]{36})`, 'i').exec(detail)?.[1] ?? null;
  return { code, subjectId: read('subjectId'), sourceId: read('sourceId'), inheritorId: read('inheritorId') };
}

/** The 409 for a pointer the database would not take, with the subjects it names as flat `params`. */
export function qualificationSourceConflict(refusal: QualificationSourceRefusal): ConflictException {
  const params: Record<string, string> = {};
  if (refusal.subjectId) params['subjectId'] = refusal.subjectId;
  if (refusal.sourceId) params['sourceId'] = refusal.sourceId;
  if (refusal.inheritorId) params['inheritorId'] = refusal.inheritorId;
  return new ConflictException({
    message:
      refusal.code === SUBJECT_QUALIFICATION_SOURCE_INHERITS
        ? 'Ämnet du valde har själv behörighet som i ett annat ämne. Välj det ämnet i stället: behörighet följer bara ett steg.'
        : 'Ett annat ämne har behörighet som i det här ämnet, så det kan inte självt ta sin behörighet från ett annat. Ta bort det andra ämnets val först.',
    code: refusal.code,
    ...(Object.keys(params).length > 0 ? { params } : {}),
  });
}

/** The reason tokens the Halvklasser triggers (migration 20261113090000) raise, each a 409 code. */
export const CLASS_HALF_REASONS = [
  'HALF_OF_NOT_A_CLASS',
  'HALF_NOT_A_TEACHING_GROUP',
  'HALF_IN_OTHER_YEAR',
  'HALF_LINK_IS_FIXED',
  'CLASS_HAS_HALVES',
  'HALF_MEMBER_NOT_IN_CLASS',
  'HALF_MEMBER_IN_OTHER_HALF',
] as const;
export type ClassHalfReason = (typeof CLASS_HALF_REASONS)[number];

const CLASS_HALF_REASON = new RegExp(`\\b(${CLASS_HALF_REASONS.join('|')})\\b`);

/**
 * Recognises a refusal of the Halvklasser rules, and reads which. HC409, like
 * LR409, is a SQLSTATE class PostgreSQL does not define, so the adapter hands
 * it over as P2039 with the driver's fields under
 * meta.driverAdapterError.cause; the rendered message ("Code: `HC409`.
 * Message: `HALF_…`") is the fallback for both the code and the reason, and an
 * HC409 whose reason cannot be read is still a 409, under HALF_LINK_IS_FIXED.
 * One half per class is a unique index, not a trigger: a P2002 naming
 * StudentGroupMembers_one_half_per_class.
 */
export function classHalfRefusal(error: unknown): ClassHalfReason | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  if (error.code === 'P2002') {
    return JSON.stringify(error.meta ?? {}).includes('StudentGroupMembers_one_half_per_class') ||
      error.message.includes('StudentGroupMembers_one_half_per_class')
      ? 'HALF_MEMBER_IN_OTHER_HALF'
      : null;
  }
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  const byMeta = cause?.originalCode === 'HC409';
  const byMessage = error.code === 'P2039' && error.message.includes('Code: `HC409`');
  if (!byMeta && !byMessage) return null;
  const text = typeof cause?.originalMessage === 'string' ? cause.originalMessage : error.message;
  return (CLASS_HALF_REASON.exec(text)?.[1] ?? 'HALF_LINK_IS_FIXED') as ClassHalfReason;
}

const CLASS_HALF_MESSAGES: Record<ClassHalfReason, string> = {
  HALF_OF_NOT_A_CLASS: 'En halvklass är en halva av en klass, inte av en undervisningsgrupp.',
  HALF_NOT_A_TEACHING_GROUP: 'En halvklass är en undervisningsgrupp och kan inte göras till en klass.',
  HALF_IN_OTHER_YEAR: 'En halvklass måste ligga i samma läsår som sin klass.',
  HALF_LINK_IS_FIXED:
    'En halvklass hör till den klass den delades ur och kan inte flyttas till en annan klass.',
  CLASS_HAS_HALVES:
    'Klassen är delad i halvor och kan inte byta typ eller läsår. Ta bort halvorna först.',
  HALF_MEMBER_NOT_IN_CLASS: 'En elev kan bara placeras i en halva av sin egen klass.',
  HALF_MEMBER_IN_OTHER_HALF: 'En elev kan bara vara i en av klassens halvor.',
};

/** The 409 for a write the Halvklasser rules refused, coded by its reason. */
export function classHalfConflict(reason: ClassHalfReason): ConflictException {
  return new ConflictException({ message: CLASS_HALF_MESSAGES[reason], code: reason });
}

/** The problem `code` of a class with pupils' history moved to another läsår. */
export const STUDENT_GROUP_HAS_ENROLMENT_HISTORY = 'STUDENT_GROUP_HAS_ENROLMENT_HISTORY';

/**
 * The 409 for moving a class that has class history (StudentEnrollments,
 * migration 20261010120000) to another läsår. The history's class key is ON
 * UPDATE NO ACTION, because a cascade would carry the segments into the other
 * year while their dates stayed in the first; StudentGroupsService.update asks
 * first and names the year, and the key's refusal of a race lands here without
 * it.
 */
export function studentGroupHasEnrolmentHistory(yearName: string | null): ConflictException {
  return new ConflictException({
    message:
      `Klassen har elevhistorik${yearName ? ` i läsåret ${yearName}` : ''}. ` +
      'Flytta eleverna till en klass i rätt läsår; en flytt samma dag som de placerades lämnar ingen historik.',
    code: STUDENT_GROUP_HAS_ENROLMENT_HISTORY,
    params: yearName ? { year: yearName } : {},
  });
}

/** The class key of a segment of class history (migration 20261010120000). */
const ENROLMENT_CLASS_KEY = 'StudentEnrollments_studentGroupId_academicYearId_schoolId_fkey';
/**
 * Its year key. A segment the trigger opens carries the pupil's school and the
 * class's year, so another school's class fails here first — measured through
 * the real adapter: "insert or update on table "StudentEnrollments" violates
 * foreign key constraint "StudentEnrollments_academicYearId_schoolId_fkey"".
 */
const ENROLMENT_YEAR_KEY = 'StudentEnrollments_academicYearId_schoolId_fkey';

/**
 * Users' own class key. The class-history trigger refuses another school's
 * class in this key's exact words (migration 20261010120000), so a class id
 * of another school and one that exists nowhere are one refusal — and one
 * answer here, the 400 naming the field.
 */
const USERS_CLASS_KEY = 'Users_studentGroupId_fkey';

/**
 * Which side of the class-history key refused (23503), or null.
 *
 * 'NOT_THE_SCHOOLS': a pupil's class was written as a group that is not a
 * class of the pupil's school — none at all, or another school's
 * (Users."studentGroupId" references the group's id alone, and the history
 * trigger refuses it in the same words) — "insert or update on table
 * "Users"", or a segment the history could not name, "insert or update on
 * table "StudentEnrollments"". 'CLASS_MOVED': a class with segments moved to
 * another year, "update or delete on table "StudentGroups"". Read like
 * isTimplanInUseRefusal: the constraint from the driver's cause, else from
 * the rendered message; the side from the driver's message, else from the
 * model whose operation failed.
 */
export function enrolmentClassKeyRefusal(error: unknown): 'NOT_THE_SCHOOLS' | 'CLASS_MOVED' | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2003') return null;
  const meta = error.meta as
    | { modelName?: unknown; driverAdapterError?: { cause?: DriverCause & { constraint?: { index?: unknown } } } }
    | undefined;
  const cause = meta?.driverAdapterError?.cause;
  const message = typeof cause?.originalMessage === 'string' ? cause.originalMessage : '';
  const constraint =
    typeof cause?.constraint?.index === 'string'
      ? cause.constraint.index
      : (/constraint: `([^`]+)`/.exec(error.message)?.[1] ?? /foreign key constraint "([^"]+)"/.exec(message)?.[1] ?? null);
  if (constraint === USERS_CLASS_KEY) {
    const written = message
      ? message.startsWith('insert or update on table "Users"')
      : meta?.modelName === 'User';
    return written ? 'NOT_THE_SCHOOLS' : null;
  }
  if (constraint !== ENROLMENT_CLASS_KEY && constraint !== ENROLMENT_YEAR_KEY) return null;
  const moved = message
    ? message.startsWith('update or delete on table "StudentGroups"')
    : meta?.modelName === 'StudentGroup';
  if (moved) return constraint === ENROLMENT_CLASS_KEY ? 'CLASS_MOVED' : null;
  // Only the trigger writes a segment, so a refused write is a class it
  // cannot record — never a delete of a year, which cascades.
  return message === '' || message.startsWith('insert or update on table "StudentEnrollments"') ? 'NOT_THE_SCHOOLS' : null;
}

/** What the database answered an administrator's write outside their profile (Roller i skolan). */
export interface AreaRefusal {
  code: 'AREA_NOT_YOURS' | 'DECISION_NOT_YOURS';
  message: string;
}

const DECISION_TOKENS = /\b(ADMINISTRATOR_IS_A_DECISION|SHARING_EMPLOYMENT_IS_A_DECISION)\b/;

/**
 * Recognises the database's refusal of an administrator's write that the
 * profile does not hold: a trigger's AR403 (a decision taken by somebody who
 * does not decide, or a planner writing the roster) and row security's own
 * refusal of a WITH CHECK (42501, "new row violates row-level security"),
 * which is what an area-checked arm answers. RolesGuard refuses the same
 * request first when the route names its areas; this is the answer for a
 * write the route did not foresee, so it is a 403 and never a 500. The
 * message is the trigger's own Swedish sentence, after its token.
 */
export function areaRefusal(error: unknown): AreaRefusal | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)
    ?.driverAdapterError?.cause;
  const original = typeof cause?.originalCode === 'string' ? cause.originalCode : null;
  const text = typeof cause?.originalMessage === 'string' ? cause.originalMessage : error.message;
  const isArea = original === 'AR403' || (error.code === 'P2039' && error.message.includes('Code: `AR403`'));
  if (isArea) {
    const sentence = /\b[A-Z][A-Z0-9_]{3,}:\s*([^`]+)/.exec(text)?.[1];
    return {
      code: DECISION_TOKENS.test(text) ? 'DECISION_NOT_YOURS' : 'AREA_NOT_YOURS',
      message: (sentence ?? 'Din roll får inte göra den här ändringen.').trim(),
    };
  }
  if ((original === '42501' || error.message.includes('42501')) && text.includes('row-level security')) {
    return { code: 'AREA_NOT_YOURS', message: 'Din roll får inte göra den här ändringen.' };
  }
  return null;
}

export function areaRefusalException(refusal: AreaRefusal): ForbiddenException {
  return new ForbiddenException({ message: refusal.message, code: refusal.code });
}

/** The problem `code` of a mark set on a person who has no post (SQLSTATE TE409). */
export const TEACHES_NEEDS_A_POST = 'TEACHES_NEEDS_A_POST';
/** The problem `code` of the last post of a marked person removed or moved (SQLSTATE TE410). */
export const A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS = 'A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS';

/** What the two triggers of Users.teaches (migration 20270212090000) name. */
export interface TeachesRefusal {
  code: typeof TEACHES_NEEDS_A_POST | typeof A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS;
  /** DETAIL userId=<uuid>. */
  userId: string | null;
  /** DETAIL academicYearId=<uuid>, on TE410 only: the year of the post that was to go. */
  academicYearId: string | null;
}

const TEACHES_CODES: Readonly<Record<string, TeachesRefusal['code']>> = {
  TE409: TEACHES_NEEDS_A_POST,
  TE410: A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS,
};

/**
 * Recognises the refusals of the teaching administrator's two triggers, and
 * reads whom they name. Both are SQLSTATEs Postgres does not define, so they
 * come through @prisma/adapter-pg as themselves in three shapes, all provat in
 * scripts/test/prisma-adapter-probe.ts (ar-i):
 *
 *   - a model call (update, delete): P2039, the SQLSTATE in
 *     meta.driverAdapterError.cause.originalCode, "Code: `TE409`" in the
 *     rendered message as the fallback for an adapter release that stops
 *     carrying the cause;
 *   - $queryRaw / $executeRaw: P2010, the same cause (adapter-raw-refusals-
 *     are-p2010: a reader of the rendered "Code:" alone misses this one);
 *   - a COMMIT that fails: the adapter's own DriverAdapterError, no code and no
 *     meta, the SQLSTATE under `cause` (driverAdapterCode).
 *
 * The triggers are statement-time, so the COMMIT shape is not met today; it is
 * read all the same, as isWriteConflict reads it, so that a trigger made
 * deferred later answers the same 409 and not a 500.
 */
export function teachesRefusal(error: unknown): TeachesRefusal | null {
  const atCommit = driverAdapterCode(error);
  if (atCommit !== undefined) {
    const code = TEACHES_CODES[atCommit];
    if (!code) return null;
    const cause = (error as { cause?: DriverCause }).cause;
    return teachesNamed(code, typeof cause?.detail === 'string' ? cause.detail : '');
  }
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)?.driverAdapterError?.cause;
  const original = typeof cause?.originalCode === 'string' ? cause.originalCode : null;
  const byMeta = original !== null ? TEACHES_CODES[original] : undefined;
  const byMessage =
    error.code === 'P2039' || error.code === 'P2010'
      ? Object.entries(TEACHES_CODES).find(([state]) => error.message.includes(`Code: \`${state}\``))?.[1]
      : undefined;
  const code = byMeta ?? byMessage;
  if (!code) return null;
  return teachesNamed(code, typeof cause?.detail === 'string' ? cause.detail : '');
}

function teachesNamed(code: TeachesRefusal['code'], detail: string): TeachesRefusal {
  return {
    code,
    userId: /(?:^| )userId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
    academicYearId: /(?:^| )academicYearId=([0-9a-f-]{36})/i.exec(detail)?.[1] ?? null,
  };
}

/**
 * The 409 for a mark the database would not take or a post it would not let
 * go. The sentence says what to do first, and `params` carries the person (and
 * the post's year) as flat strings: a nested value never reaches the client
 * (problem-json-forwards-only-code-and-flat-params).
 */
export function teachesRefusalException(refusal: TeachesRefusal): ConflictException {
  const params: Record<string, string> = {};
  if (refusal.userId) params['userId'] = refusal.userId;
  if (refusal.academicYearId) params['academicYearId'] = refusal.academicYearId;
  return new ConflictException({
    message:
      refusal.code === TEACHES_NEEDS_A_POST
        ? 'En administratör som undervisar har en tjänst för ett läsår, och personen har ingen. Lägg tjänsten först och markera därefter.'
        : 'Personen är markerad som undervisande, och det här är personens sista tjänst. Ta bort markeringen först.',
    code: refusal.code,
    ...(Object.keys(params).length > 0 ? { params } : {}),
  });
}
