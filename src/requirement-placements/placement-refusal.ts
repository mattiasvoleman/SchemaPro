import { ConflictException } from '@nestjs/common';
import type { BlockVerdictView } from './block-placement-judge';
import type { PlacementParams, PlacementRefusalReason, PlacementVerdict } from './placement-judge';

/** The problem `code` of a förläggning that stands where the week does not hold it. */
export const REQUIREMENT_PLACEMENT_REFUSED = 'REQUIREMENT_PLACEMENT_REFUSED';

// Saturday and Sunday are no school day, but a lesson a file brought in may stand there, and a clash with it is told by its day.
const DAYS: Readonly<Record<number, string>> = { 1: 'måndag', 2: 'tisdag', 3: 'onsdag', 4: 'torsdag', 5: 'fredag', 6: 'lördag', 7: 'söndag' };

/** The other lesson of a clash as a phrase: "Idrott och hälsa 7B tisdag 10:00–11:00". Never a person. */
function otherText(params: PlacementParams | undefined): string {
  if (!params || params['className'] === undefined) return 'en annan lektion';
  const where = `${params['subjectName']} ${params['className']} ${DAYS[Number(params['day'])] ?? ''} ${params['start']}–${params['end']}`;
  return params['otherKind'] === 'PLACEMENT' ? `förläggningen för ${where}` : where;
}

const RESOURCES: Readonly<Record<string, string>> = { TEACHER: 'Läraren', ROOM: 'Salen', GROUP: 'Klassen' };

/**
 * The part of the läsår a lunch refusal holds in, when the school has periods (the lesson's weeks, E7a lunchdomaren och datum): " under 2026-08-17–2026-11-06", or " från och med
 * 2026-08-17 (under flera delar av läsåret)" where the period has more than one stretch of days. Empty for a refusal that holds all year.
 */
function periodText(params: Record<string, unknown> | undefined): string {
  if (params?.['dated'] === undefined || typeof params['periodFrom'] !== 'string' || typeof params['periodTo'] !== 'string') return '';
  return params['periodMany'] !== undefined ? ` från och med ${params['periodFrom']} (under flera delar av läsåret)` : ` under ${params['periodFrom']}–${params['periodTo']}`;
}

/**
 * The sentence a refused row is told in: the fallback a client without the
 * code's translation shows (the web renders `code` and `params` itself). The
 * clash names the other lesson by class and subject, never by person.
 */
export function placementRefusalText(reason: PlacementRefusalReason, params?: PlacementParams): string {
  switch (reason) {
    case 'SCHOOL_DAY':
      return 'Lektionen ligger utanför skoldagen: måndag till fredag 08:00–18:00, på hel femminutersruta.';
    case 'OVER_DEMAND':
      return 'Postens lektioner är redan lagda av låsta lektioner i grundschemat. Ta bort en förläggning eller lås upp lektionen.';
    case 'OVER_DEMAND_SHARED': {
      const more = Number(params?.['sharedMore'] ?? 0);
      const lessons = more > 0 ? ` (och ${more} ${more === 1 ? 'samläst lektion' : 'samlästa lektioner'} till)` : '';
      return `Klassen får redan lektionen genom en samläst lektion, ${params?.['sharedSubject']} med ${params?.['sharedClass']} ${DAYS[Number(params?.['sharedDay'])] ?? ''} ${params?.['sharedStart']}–${params?.['sharedEnd']}${lessons}. Förläggningen kan tas bort.`;
    }
    case 'PAIR_ROOM':
      return 'Udda och jämna veckor av samma längd är en lektion på två platser, och båda platserna måste ha en sal. Välj sal för båda halvorna, eller välj varje vecka och låt motorn välja sal.';
    case 'BLOCK':
      return 'Posten ligger i ett parallellt block, som läggs på samma tider för alla poster. En enskild post i ett block kan inte förläggas: förlägg blocket i stället.';
    case 'BLOCK_FIT':
      return 'Blockets förlagda lektioner passar inte längre blocket. Öppna blocket och ändra eller ta bort förläggningarna.';
    case 'TEACHER':
      return `Läraren har redan ${otherText(params)}.`;
    case 'ROOM':
      return `Salen är redan upptagen av ${otherText(params)}.`;
    case 'GROUP':
      return `Klassen har redan ${otherText(params)}.`;
    case 'PUPILS':
      return `Elever i klassen har redan ${otherText(params)}.`;
    case 'AVAILABILITY':
      return `${RESOURCES[String(params?.['resource'])] ?? 'Läraren, salen eller klassen'} är inte tillgänglig den här tiden.`;
    case 'CHANGEOVER':
      if (params?.['resource'] === 'DAY') return 'Ombyte, dusch eller marginalen mellan lektioner går över skoldagens kant (08:00–18:00).';
      return `${RESOURCES[String(params?.['resource'])] ?? 'Klassen'} behöver ${params?.['minutes']} minuter mellan lektionerna, och ${otherText(params)} står för nära.`;
    case 'FRAME':
      return 'Lektionen ligger utanför klassens ramtid.';
    case 'LUNCH':
      // The class that has no break (class-lunch.ts): the engine refuses the week for it, with Lägg ändå too. Or a meal the school placed that the lesson lies on.
      if (params?.['noBreak'] !== undefined) {
        // `merged` and `cut`: the change is the merge of the halves of a lesson or the cut of a lesson in two (lesson-split.service.ts), which makes the periods of the läsår longer or shorter and can leave the class no break in weeks that had one.
        const what = params['merged'] !== undefined ? 'sammanslagningen' : params['cut'] !== undefined ? 'delningen' : 'lektionen';
        // `also`: the class's own reservations and the stage's frame take part (class-lunch.ts `causes`), and are said with the lesson.
        const also = ({ closed: ' och klassens stängda timmar', declared: ' och ramtiden', served: ' och sittningarna', closed_declared: ' och klassens stängda timmar och ramtiden', closed_served: ' och klassens stängda timmar och sittningarna', declared_served: ' och ramtiden och sittningarna', closed_declared_served: ' och klassens stängda timmar, ramtiden och sittningarna' } as Record<string, string>)[String(params['also'])] ?? '';
        return `${params['className']} får ingen lunchrast på ${DAYS[Number(params['day'])] ?? 'dagen'}${periodText(params)}: ${what}${also} lämnar inte ${params['minutes']} minuter ledigt mellan ${params['windowStart']} och ${params['windowEnd']}${
          // `board`: only the week as it stands loses it, and the lesson was proposed by the system, which never takes a class's last break (lunch-break.ts).
          params['board'] !== undefined ? ' när alla lektioner på brädet räknas, och ett förslag tar aldrig en klass sista rast' : '. Generera lägger inte om veckan så länge det är så, också med Lägg ändå'
        }.`;
      }
      if (params?.['onMeal'] !== undefined) return `Lektionen ligger på lunchen för ${params['className']}${periodText(params)}.`;
      return 'Lektionen ligger på klassens lunch.';
    case 'GRADE_RULE':
      return 'Skolan har stängt den här tiden för klassens årskurs.';
    case 'RAST':
      return `${params?.['className'] ?? 'Klassen'} har rast då${params?.['rast'] ? ` (${params['rast']} ${params['start']}–${params['end']})` : ''}.`;
    case 'DAY_CAP':
      return `${params?.['className'] ?? 'Klassen'} har redan så många lektioner den dagen som skolan tillåter${params?.['cap'] ? ` (${params['cap']} per dag)` : ''}.`;
    case 'RAST_BEFORE':
      return `${params?.['className'] ?? 'Klassen'} skulle sakna en lektion före rasten${params?.['rast'] ? ` ${params['rast']}` : ''}.`;
    case 'DISTRIBUTION':
      return 'Ämnets fördelningsregel tillåter inte lektionen den dagen.';
    case 'TEACHER_DAY_MINUTES':
      return `Läraren skulle undervisa längre den dagen än arbetstidsregeln tillåter${params?.['cap'] ? ` (${params['cap']} minuter per dag)` : ''}.`;
    case 'TEACHER_DAYS':
      return 'Läraren skulle undervisa fler dagar i veckan än tjänsten tillåter.';
    case 'TEACHER_LUNCH':
      return `Läraren skulle inte få sin lunch den dagen${params?.['minutes'] ? ` (${params['minutes']} minuter)` : ''}.`;
    case 'TEACHER_DAILY_REST':
      return `Läraren skulle få för kort vila mellan två skoldagar${params?.['minutes'] ? ` (${params['minutes']} minuter krävs)` : ''}.`;
    case 'PLACEMENT': {
      const who = ({ TEACHER: 'Läraren har', ROOM: 'Salen har', GROUP: 'Klassen har', PUPILS: 'Elever i klassen har' } as Record<string, string>)[String(params?.['resource'])] ?? 'Läraren, salen eller klassen har';
      const when = params?.['near'] !== undefined ? 'så nära att ombytet eller tiden mellan lektionerna inte får plats' : 'då';
      const which = params?.['className'] === undefined ? '' : `: ${params['subjectName']} ${params['className']} ${DAYS[Number(params['day'])] ?? ''} ${params['start']}–${params['end']}`;
      return `${who} en förlagd lektion ${when}${which}.`;
    }
    case 'OTHER_SCHOOL':
      return `Läraren eller salen är upptagen vid ${params?.['schools'] ?? 'en annan skola'} den här tiden.`;
  }
}

/** The problem `code` of a write that was made on top of a list somebody has changed since (`baseKey`). */
export const REQUIREMENT_PLACEMENTS_STALE = 'REQUIREMENT_PLACEMENTS_STALE';

/**
 * The 409 for a PUT whose `baseKey` is not the key of the rows the post has now:
 * somebody else wrote the post's list after the client read it, and nothing was
 * written. The client reads the list again and says what it was about to do.
 * `params` is flat (the exception filter forwards only the code and flat
 * `params`): the post.
 */
export function placementsStaleConflict(requirementId: string): ConflictException {
  return new ConflictException({
    message: 'Postens förläggningar har ändrats sedan du läste dem. Läs om dem och försök igen.',
    code: REQUIREMENT_PLACEMENTS_STALE,
    params: { requirementId },
  });
}

/**
 * The 409 for the first row that does not hold. Everything a client needs is
 * in `params`, flat (the exception filter forwards only the code and flat
 * `params`): the row's `index` in the request, the `reason`, and the reason's
 * own figures, so the dialog can put the sentence at the row.
 */
export function placementRefusedConflict(verdict: PlacementVerdict): ConflictException {
  const reason = verdict.reason ?? 'SCHOOL_DAY';
  return new ConflictException({
    message: `Förläggning ${verdict.index + 1}: ${placementRefusalText(reason, verdict.params)}`,
    code: REQUIREMENT_PLACEMENT_REFUSED,
    params: { index: verdict.index, reason, ...(verdict.params ?? {}) },
  });
}

/** The problem `code` of a block's förläggning that stands where the week does not hold it. */
export const BLOCK_PLACEMENT_REFUSED = 'BLOCK_PLACEMENT_REFUSED';

/** The problem `code` of a save made on a read of the block's lessons that is no longer the stored one. */
export const BLOCK_PLACEMENTS_STALE = 'BLOCK_PLACEMENTS_STALE';

/**
 * The 409 for the first lesson of a block that does not hold, said by the member it is found on (`requirementId`: the
 * dialog names the post's subject and class from its own list): the lesson's place in the request (`index`), the `reason` and
 * the reason's own figures, flat, which is all the exception filter forwards.
 */
export function blockPlacementRefusedConflict(verdict: BlockVerdictView): ConflictException {
  const reason = verdict.reason ?? 'SCHOOL_DAY';
  return new ConflictException({
    message: `Förläggning ${verdict.index + 1}: ${placementRefusalText(reason, verdict.params)}`,
    code: BLOCK_PLACEMENT_REFUSED,
    params: { index: verdict.index, requirementId: verdict.requirementId, reason, ...(verdict.params ?? {}) },
  });
}

/** The 409 for a save on a stale read: nothing is written, and the client reads the block again. */
export function blockPlacementsStaleConflict(): ConflictException {
  return new ConflictException({
    message: 'Blockets förläggningar har ändrats sedan du läste dem. Läs om blocket och gör om ändringen.',
    code: BLOCK_PLACEMENTS_STALE,
  });
}
