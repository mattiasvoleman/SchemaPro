import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import * as problems from './problems';
import { pristine } from '../../test/utils/pristine-source';

/**
 * K2c: every throw whose sentence has a value baked into it, held to its code and to what the web's sentence is written from.
 *
 * problems.spec counts the throws of a code and holds the NAMES of its params. Two codes swapped between two throws with the same names, or a param read from the wrong value (`first` for
 * `grade`, `from` for `to`), passes it, and the web then says another refusal's sentence or a wrong number. This pins each throw by the start of its own sentence: the code and the
 * source of its `params`. A new throw of one of these codes is a row here; a sentence that is reworded is a row to move.
 *
 * The three refusals of a TimplanCredits key have one sentence and three codes, chosen by the key: timplan-credits.service.spec.ts holds those.
 */
const SRC = pristine(join(__dirname, '..'));
const CODES: Record<string, string> = Object.fromEntries(Object.entries(problems) as Array<[string, string]>);

/** [file, the start of the sentence as the source writes it, code, the params as the source writes them]. */
const SITES: ReadonlyArray<readonly [string, string, string, string]> = [
  ['attendance/attendance.service.ts', '`A report reads at most ${GROUP_ATTENDANCE_MAX_DAYS} days at once.`', 'RANGE_TOO_LONG', '{ max: GROUP_ATTENDANCE_MAX_DAYS + 1 }'],
  ['calendar/mass-edit.service.ts', '`items: ändringen av låset är för stor: ${dto.items.length} lektioner rä', 'MASS_LOCK_TOO_LARGE', '{ lessons: dto.items.length, units, max: MASS_EDIT_MAX_LOCK_UNITS }'],
  ['common/solver-grid.ts', "`${field} must be whole minutes; seconds cannot be placed on the solver'", 'FIELD_WHOLE_MINUTES', '{ field }'],
  ['common/utils/time.ts', '`Invalid date: ${date}. Expected YYYY-MM-DD.`', 'DATE_INVALID', "{ value: date, kind: 'FORMAT' }"],
  ['common/utils/time.ts', '`Invalid date: ${date}.`', 'DATE_INVALID', "{ value: date, kind: 'NO_SUCH_DATE' }"],
  ['common/utils/time.ts', '`Invalid time: ${time}. Expected HH:MM.`', 'TIME_INVALID', '{ value: time }'],
  ['import/import-body-door.pipe.ts', '`${rowsText(nul, roster)} ett nolltecken (U+0000), som databasen inte ka', 'IMPORT_NUL_CHARACTER', "{ rows: listed.rows, last: listed.last, count: listed.count, more: listed.more, source: roster ? 'ROSTER' : 'FILE' }"],
  ['import/import-body-door.pipe.ts', '`${rowsText(personal, roster)} något som ser ut som ett personnummer ell', 'IMPORT_PERSONAL_NUMBER', "{ rows: listed.rows, last: listed.last, count: listed.count, more: listed.more, source: roster ? 'ROSTER' : 'FILE' }"],
  ['import/import.service.ts', '`Filen skulle ge timplanen "${plan.name}" ${after} poster, och en timpla', 'IMPORT_TIMPLAN_TOO_LARGE', '{ name: plan.name, after, max: LOCAL_TIMPLAN_MAX_ENTRIES }'],
  ['local/external-bookings.service.ts', '`Det finns bara ${target.quantity} av resursen.`', 'RESOURCE_QUANTITY_SHORT', '{ quantity: target.quantity }'],
  ['local/resource-bookings.service.ts', '`Det finns bara ${resource.quantity} av resursen.`', 'RESOURCE_QUANTITY_SHORT', '{ quantity: resource.quantity }'],
  ['local/resource-types.service.ts', '`Slaget används av ${type._count.resources} resurs(er) och kan inte tas ', 'RESOURCE_TYPE_IN_USE', '{ count: type._count.resources }'],
  ['local/resources.service.ts', '`Det finns bokningar som håller upp till ${held} av resursen. Antalet ka', 'RESOURCE_QUANTITY_HELD', '{ held }'],
  ['local/utilisation.service.ts', '`A report covers at most ${MAX_DAYS} days.`', 'RANGE_TOO_LONG', '{ max: MAX_DAYS }'],
  ['optimization/room-optimization.service.ts', "`Lesson ${change.lessonId} is ${lesson.isLocked ? 'locked' : 'parked'} a", 'ROOM_MOVE_LESSON_HELD', "{ state: lesson.isLocked ? 'LOCKED' : 'PARKED' }"],
  ['optimization/room-optimization.service.ts', '`Lesson ${change.lessonId} is moved more than once.`', 'ROOM_MOVE_LESSON_TWICE', ''],
  ['optimization/room-optimization.service.ts', '`Lesson ${change.lessonId} is moved to the room it is in.`', 'ROOM_MOVE_SAME_ROOM', ''],
  ['optimization/room-optimization.service.ts', '`Lesson ${change.lessonId} is not in this academic year.`', 'ROOM_MOVE_LESSON_OUTSIDE_YEAR', ''],
  ['optimization/room-optimization.service.ts', '`Room ${change.toRoomId} does not exist.`', 'ROOM_NOT_FOUND', ''],
  ['optimization/staffing-proposal.service.ts', '`Requirement ${change.requirementId} is changed more than once.`', 'STAFFING_REQUIREMENT_TWICE', ''],
  ['optimization/staffing-proposal.service.ts', '`Requirement ${change.requirementId} is changed to the teacher it has.`', 'STAFFING_TEACHER_UNCHANGED', ''],
  ['optimization/staffing-proposal.service.ts', '`Requirement ${change.requirementId} is not in this academic year.`', 'STAFFING_REQUIREMENT_OUTSIDE_YEAR', ''],
  ['optimization/staffing-proposal.service.ts', '`Requirement ${change.requirementId}: toTeacherId may be null only when ', 'STAFFING_TEACHER_NULL_OUTSIDE_UNDO', ''],
  ['optimization/staffing-proposal.service.ts', '`Teacher ${change.toTeacherId} is not active staff of this school.`', 'STAFFING_TEACHER_NOT_STAFF', ''],
  ['requirement-placements/block-placements.service.ts', '`placements: förläggning ${twice + 1} anger två salar för en post.`', 'BLOCK_PLACEMENT_TWO_ROOMS', '{ row: twice + 1 }'],
  ['resources/academic-years.service.ts', "`${parts.join(parts.length > 2 ? ', ' : ' and ')} would fall outside the", 'ACADEMIC_YEAR_STRANDS_ROWS', '{ requirements: stranded, breaks: strandedBreaks, duties: strandedDuties, periods: strandedPeriods, shifts: strandedShifts, start: asDate(startDate), end: asDate(endDate) }'],
  ['resources/academic-years.service.ts', '`endDate: läsåret fortsätter i ${linked.successor.name} och måste sluta ', 'ACADEMIC_YEAR_ENDS_TOO_LATE', '{ name: linked.successor.name, date: asDate(linked.successor.startDate) }'],
  ['resources/academic-years.service.ts', '`startDate: läsåret fortsätter ${linked.predecessor.name} och måste börj', 'ACADEMIC_YEAR_STARTS_TOO_EARLY', '{ name: linked.predecessor.name, date: asDate(linked.predecessor.endDate) }'],
  ['resources/availability-constraints.service.ts', '`A ${dto.resourceType} constraint must reference the matching resource i', 'CONSTRAINT_RESOURCE_MISMATCH', '{ resourceType: dto.resourceType }'],
  ['resources/lesson-shape-merge.ts', '`${minutes} minuter går inte att lägga på schemat, som räknar i hela ` +', 'LESSON_LENGTH_OFF_GRID', '{ minutes, slot: SLOT_MINUTES, below, above }'],
  ['resources/lunch-settings.service.ts', '`${label} anges i hela minuter — schemaläggaren räknar i ${SLOT_MINUTES}', 'CLOCK_WHOLE_MINUTES', '{ which, slot: SLOT_MINUTES }'],
  ['resources/lunch-settings.service.ts', '`${label} måste ligga mellan 08:00 och 18:00.`', 'LUNCH_CLOCK_OUT_OF_DAY', '{ which }'],
  ['resources/lunch-settings.service.ts', '`${label} måste vara ett jämnt intervall om ${SLOT_MINUTES} minuter, til', 'CLOCK_OFF_GRID', "{ which, slot: SLOT_MINUTES, example: '11:00', next: `11:${String(SLOT_MINUTES).padStart(2, '0')}` }"],
  ['resources/lunch-settings.service.ts', '`Lunchens längd måste vara ett helt antal ${SLOT_MINUTES}-minutersinterv', 'LUNCH_LENGTH_OFF_GRID', '{ slot: SLOT_MINUTES }'],
  ['resources/lunch-settings.service.ts', '`Lunchfönstret är ${end - start} minuter långt och rymmer inte en lunch ', 'LUNCH_WINDOW_TOO_SHORT', '{ width: end - start, lunch: dto.lunchMinutes }'],
  ['resources/national-codes.ts', 'unknownNationalCodeMessage(code)', 'NATIONAL_CODE_UNKNOWN', '{ value: code }'],
  ['resources/requirement-shares.ts', '`shares[${index}].minutes: posten har lektioner av olika längd, så andel', 'SHARE_MINUTES_REQUIRED', '{ row: index + 1 }'],
  ['resources/room-preferences.service.ts', "`Låset går inte att hålla: ${names || 'salarna'} är reserverade för andr", 'ROOM_LOCK_GRADES', '{ names, from: minGradeLevel, to: maxGradeLevel }'],
  ['resources/room-types.service.ts', "`Salstypen används av ${parts.join(' och ')} och kan inte tas bort. ` + ", 'ROOM_TYPE_IN_USE', '{ rooms, subjects }'],
  ['resources/rooms.service.ts', "`Salen är den enda som är låst för ${subjects || 'ett ämne'}. ` + `Ta bo", 'ROOM_SOLE_LOCK', "{ subjects, known: subjects ? 'YES' : 'NO' }"],
  ['resources/rooms.service.ts', '`Salen är förlagd för ${shown}${named.length > 5 ? ` och ${named.length ', 'ROOM_HAS_PLACEMENTS', '{ shown: listed, more: Math.max(0, named.length - 5), count: named.length }'],
  ['resources/school-breaks.service.ts', '`${field} must fall inside the academic year ` + `(${asDate(year.startDa', 'DATE_OUTSIDE_ACADEMIC_YEAR', '{ field, start: asDate(year.startDate), end: asDate(year.endDate) }'],
  ['resources/student-groups.service.ts', "`Not active students in this school: ${invalid.join(', ')}`", 'STUDENTS_NOT_ACTIVE', '{ count: invalid.length }'],
  ['resources/teacher-work-rules.service.ts', '`${label} anges i hela minuter — schemaläggaren räknar i ${SLOT_MINUTES}', 'CLOCK_WHOLE_MINUTES', '{ which, slot: SLOT_MINUTES }'],
  ['resources/teacher-work-rules.service.ts', '`${label} måste ligga på ett helt ${SLOT_MINUTES}-minutersintervall, til', 'CLOCK_OFF_GRID', "{ which, slot: SLOT_MINUTES, example: '10:30', next: '10:35' }"],
  ['resources/teacher-work-rules.service.ts', '`Lunchfönstret är ${width} minuter långt och rymmer inte en lunch på ${l', 'LUNCH_WINDOW_TOO_SHORT', '{ width, lunch: lunchMinutes }'],
  ['resources/teaching-blocks.service.ts', '`name: blocket behöver ett namn på högst ${NAME_MAX} tecken.`', 'BLOCK_NAME_INVALID', '{ max: NAME_MAX }'],
  ['resources/teaching-blocks.service.ts', '`requirementIds: ${named(otherYear)} hör till ett annat läsår än blocket', 'BLOCK_POSTS_OTHER_YEAR', "{ names: otherYear.map((row) => `${row.subject.name} ${row.studentGroup.name}`).join(', ') }"],
  ['resources/teaching-blocks.service.ts', "`requirementIds: ${unknown.length === 1 ? 'en post finns' : `${unknown.l", 'BLOCK_POSTS_UNKNOWN', '{ count: unknown.length }'],
  ['resources/teaching-requirements.service.ts', "'maxLessonsPerDay och minDaysBetween hör till en timplanspost med egen f", 'OWN_DISTRIBUTION_REQUIRED', ''],
  ['resources/teaching-requirements.service.ts', '`${field} must fall inside the academic year ` + `(${asDate(year.startDa', 'DATE_OUTSIDE_ACADEMIC_YEAR', '{ field, start: asDate(year.startDate), end: asDate(year.endDate) }'],
  ['resources/term-halves.service.ts', '`subjects: ${postName} har läraren som medlärare i ämne ${index + 1}. Vä', 'HALF_CO_TEACHER_IS_TEACHER', '{ post: postWords, row: index + 1 }'],
  ['school-day/school-day.service.ts', '`to: högst ${MAX_DAYS} dagar från from.`', 'RANGE_TOO_LONG', '{ max: MAX_DAYS }'],
  ['staffing/scope-assessments.service.ts', 'scopeAboveEdge(edge)', 'SCOPE_ABOVE_EDGE', '{ edge }'],
  ['staffing/scope-assessments.service.ts', 'scopeDayInFuture(today)', 'SCOPE_DAY_IN_FUTURE', '{ today }'],
  ['staffing/scope-assessments.service.ts', 'scopeDayOutsideYear(from, to)', 'SCOPE_DAY_OUTSIDE_YEAR', '{ from, to }'],
  ['staffing/staff-lock.ts', '`${WHAT[what]} hör till en lärare. Elever och vårdnadshavare undervisar ', 'STAFF_RECORD_NEEDS_TEACHER', '{ what: WHAT_TOKEN[what] }'],
  ['staffing/staffing-load.service.ts', '`from/to: perioden ligger helt utanför läsåret (${year.startDate} – ${ye', 'LOAD_PERIOD_OUTSIDE_YEAR', '{ start: year.startDate, end: year.endDate }'],
  ['staffing/staffing-load.service.ts', '`Horisonten "${chosen}" finns inte — välj "planned" (timplansposterna) e', 'LOAD_HORIZON_UNKNOWN', '{ value: chosen }'],
  ['staffing/staffing-policy.service.ts', '`Den reglerade arbetstiden (${data.fullTimeRegulatedHoursPerYear} h) kan', 'REGULATED_HOURS_ABOVE_ANNUAL', '{ regulated: data.fullTimeRegulatedHoursPerYear, annual: data.fullTimeAnnualHours }'],
  ['staffing/teacher-duties.service.ts', '`${field}: ${day(value)} ligger utanför läsåret (${day(year.startDate)} ', 'DUTY_DATE_OUTSIDE_YEAR', '{ field, value: day(value), start: day(year.startDate), end: day(year.endDate) }'],
  ['staffing/teacher-duties.service.ts', '`${field}: starttiden (${slot.startTime.slice(0, 5)}) måste ligga före s', 'DUTY_TIMES_REVERSED', '{ field, start: slot.startTime.slice(0, 5), end: slot.endTime.slice(0, 5) }'],
  ['staffing/teacher-duties.service.ts', '`${field}.${fault.field}: ${value.slice(0, 5)} ligger inte på schemats $', 'DUTY_TIME_OFF_GRID', '{ field: at, value: value.slice(0, 5), slot: SLOT_MINUTES, below: clock(below), above: clock(below + SLOT_MINUTES) }'],
  ['staffing/teacher-duties.service.ts', '`${field}.${fault.field}: anges i hela minuter — schemat räknar inte sek', 'FIELD_WHOLE_MINUTES', '{ field: at }'],
  ['staffing/teacher-duties.service.ts', '`slots[${j}]: ${WEEKDAY[b.dayOfWeek]} ${b.startTime.slice(0, 5)}–${b.end', 'DUTY_SLOTS_OVERLAP', '{ row: j + 1, day: b.dayOfWeek, start: b.startTime.slice(0, 5), end: b.endTime.slice(0, 5), otherStart: a.startTime.slice(0, 5), otherEnd: a.endTime.slice(0, 5) }'],
  ['staffing/teacher-duties.service.ts', '`validTo: Till (${day(validTo)}) ligger före Från (${day(validFrom)}).`', 'VALID_TO_BEFORE_FROM', '{ to: day(validTo), from: day(validFrom) }'],
  ['staffing/teacher-employments.service.ts', '`Förstelärar- och lektorsuppdraget (${firstTeacherPercent} % och ${lectu', 'CAREER_SHARES_ABOVE_WHOLE', '{ first: firstTeacherPercent ?? 0, lecturer: lecturerPercent ?? 0 }'],
  ['staffing/teacher-employments.service.ts', '`Nedsättningen (${reductionPercent} %) kan inte vara större än tjänstgör', 'REDUCTION_ABOVE_EMPLOYMENT', '{ reduction: reductionPercent, employment: dto.employmentPercent }'],
  ['staffing/teacher-employments.service.ts', '`Nedsättningen (${reductionPercent} %) kan inte vara större än tjänstgör', 'REDUCTION_ABOVE_EMPLOYMENT', '{ reduction: reductionPercent, employment: dto.employmentPercent }'],
  ['staffing/teacher-employments.service.ts', "`Signaturen \"${signature}\" används redan av en annan lärare läsåret ${ac", 'SIGNATURE_TAKEN', "{ signature }"],
  ['staffing/teacher-employments.service.ts', '`validFrom: ${from} ligger utanför läsåret (${year.startDate} till ${yea', 'EMPLOYMENT_FROM_OUTSIDE_YEAR', '{ value: from, start: year.startDate, end: year.endDate }'],
  ['staffing/teacher-employments.service.ts', '`validFrom: perioden ${from}–${to ?? year.endDate} innehåller ingen månd', 'EMPLOYMENT_PERIOD_NO_MONDAY', '{ from, to: to ?? year.endDate }'],
  ['staffing/teacher-employments.service.ts', '`validTo: ${to} ligger utanför läsåret (${year.startDate} till ${year.en', 'EMPLOYMENT_TO_OUTSIDE_YEAR', '{ value: to, start: year.startDate, end: year.endDate }'],
  ['staffing/teacher-employments.service.ts', '`validTo: perioden kan inte sluta (${dto.validTo}) innan den börjar (${d', 'PERIOD_ENDS_BEFORE_START', '{ to: dto.validTo, from: dto.validFrom }'],
  ['staffing/teacher-qualifications.service.ts', "`Ämnet finns inte i skolan: ${unknown.join(', ')}.`", 'SUBJECT_NOT_FOUND', ''],
  ['staffing/teacher-qualifications.service.ts', '`Rad ${index + 1}: ämnet ${item.subjectId} står redan på rad ${first + 1', 'QUALIFICATION_SUBJECT_TWICE', '{ row: index + 1, first: first + 1 }'],
  ['staffing/teacher-qualifications.service.ts', '`Rad ${row}: behörigheten slutar (${item.validTo}) innan den börjar (${i', 'QUALIFICATION_ENDS_BEFORE_START', '{ row, to: item.validTo, from: item.validFrom }'],
  ['staffing/teacher-qualifications.service.ts', '`Rad ${row}: högsta årskurs (${item.maxGradeLevel}) kan inte vara lägre ', 'QUALIFICATION_GRADES_REVERSED', '{ row, min: item.minGradeLevel, max: item.maxGradeLevel }'],
  ['supervision/supervision.service.ts', '`${field}: ${asDay(value)} ligger utanför läsåret (${asDay(year.startDat', 'SHIFT_DATE_OUTSIDE_YEAR', '{ field, value: asDay(value), start: asDay(year.startDate), end: asDay(year.endDate) }'],
  ['supervision/supervision.service.ts', '`${field}: anges i hela minuter.`', 'FIELD_WHOLE_MINUTES', '{ field }'],
  ['supervision/supervision.service.ts', '`${field}: anges som ett klockslag mellan 00:00 och 23:59.`', 'CLOCK_OUT_OF_DAY', '{ field }'],
  ['supervision/supervision.service.ts', '`${field}: ingen ${WEEKDAY[dayOfWeek]} ligger mellan ${asDay(from)} och ', 'SHIFT_NO_SUCH_WEEKDAY', '{ day: dayOfWeek, from: asDay(from), to: asDay(to) }'],
  ['supervision/supervision.service.ts', '`endTime: passet slutar (${endTime.slice(0, 5)}) innan eller när det bör', 'SHIFT_ENDS_BEFORE_START', '{ end: endTime.slice(0, 5), start: startTime.slice(0, 5) }'],
  ['supervision/supervision.service.ts', '`minGradeLevel: årskurs ${min} ligger efter maxGradeLevel, årskurs ${max', 'GRADES_REVERSED', '{ min, max }'],
  ['supervision/supervision.service.ts', '`validTo: Till (${asDay(validTo)}) ligger före Från (${asDay(validFrom)}', 'VALID_TO_BEFORE_FROM', '{ to: asDay(validTo), from: asDay(validFrom) }'],
  ['timplan/academic-year-timplans.service.ts', "`timplans: den lokala timplanen finns inte i skolan: ${unknown.join(', '", 'LOCAL_TIMPLAN_NOT_FOUND', ''],
  ['timplan/academic-year-timplans.service.ts', '`timplans: rad ${index + 1} gäller samma årskurs ${row.gradeLevel} som r', 'TIMPLAN_GRADE_TWICE', '{ row: index + 1, grade: row.gradeLevel, first: first + 1 }'],
  ['timplan/generate-requirements.ts', "'overrides: språkvalets rader läggs i ett block och har samma lektioner.", 'OVERRIDE_LANGUAGE_BLOCK', ''],
  ['timplan/generate-requirements.ts', '`${at}: ${choice.groupName} är redan vald för ${subjectName(named.subjec', 'LANGUAGE_GROUP_TAKEN', '{ row: index + 1, group: choice.groupName, subject: subjectName(named.subjectId), grade: named.gradeLevel }'],
  ['timplan/generate-requirements.ts', '`${at}: ${subjectName(choice.subjectId)} är inget språkval (M2) i timpla', 'LANGUAGE_NOT_M2', '{ row: index + 1, subject: subjectName(choice.subjectId) }'],
  ['timplan/generate-requirements.ts', '`${at}: läsåret följer inte den här timplanen i åk ${choice.gradeLevel}.', 'LANGUAGE_GRADE_OTHER_PLAN', '{ row: index + 1, grade: choice.gradeLevel }'],
  ['timplan/generate-requirements.ts', '`${at}: timplanen ger ${subjectName(choice.subjectId)} ingen tid i åk ${', 'LANGUAGE_WITHOUT_TIME', '{ row: index + 1, subject: subjectName(choice.subjectId), grade: choice.gradeLevel }'],
  ['timplan/generate-requirements.ts', "`overrides: ${strangers.length === 1 ? 'en rad gäller' : `${strangers.le", 'OVERRIDE_WITHOUT_POST', '{ count: strangers.length }'],
  ['timplan/generate-requirements.ts', '`overrides: rad ${index + 1} gäller samma klass och ämne som en tidigare', 'OVERRIDE_TWICE', '{ row: index + 1 }'],
  ['timplan/local-timplans.service.ts', "'nationalTimplanVersionId: den nya lydelsen numrerar årskurserna på ett ", 'TIMPLAN_VERSION_NUMBERING_CHANGED', ''],
  ['timplan/local-timplans.service.ts', "`entries: ämnet finns inte i skolan: ${unknown.join(', ')}.`", 'SUBJECT_NOT_FOUND', ''],
  ['timplan/local-timplans.service.ts', '`entries: rad ${index + 1} har samma ämne och årskurs ${entry.gradeLevel', 'TIMPLAN_ENTRY_TWICE', '{ row: index + 1, grade: entry.gradeLevel, first: first + 1 }'],
  ['timplan/local-timplans.service.ts', '`gradeFrom och gradeTo: årskurs ${span.gradeFrom}–${span.gradeTo} innehå', 'SPAN_OUTSIDE_VERSION', '{ from: span.gradeFrom, to: span.gradeTo, version: version.code, first: Math.min(...grades), last: Math.max(...grades) }'],
  ['timplan/local-timplans.service.ts', '`gradeFrom och gradeTo: första årskursen (${from}) kan inte komma efter ', 'GRADES_REVERSED', '{ min: from, max: to }'],
  ['timplan/local-timplans.service.ts', '`nationalTimplanVersionId: ${version.code} är timplanen för ${SCHOOL_FOR', 'TIMPLAN_VERSION_OTHER_SCHOOL_FORM', '{ version: version.code, ofForm: version.schoolForm, planForm: schoolForm }'],
  ['timplan/local-timplans.service.ts', '`nationalTimplanVersionId: det finns ingen nationell timplan med id ${ve', 'NATIONAL_TIMPLAN_NOT_FOUND', ''],
  ['timplan/local-timplans.service.ts', 'name ? `Det finns redan en lokal timplan som heter "${name}". Välj ett a', 'LOCAL_TIMPLAN_NAME_TAKEN', "{ known: name ? 'YES' : 'NO', name: name ?? '' }"],
  ['timplan/timplan-requirements.service.ts', '`languageGroups: rad ${index + 1}: gruppen är ingen undervisningsgrupp i', 'LANGUAGE_GROUP_NOT_TEACHING', '{ row: index + 1 }'],
  ['users/users.service.ts', "`Personen kan inte bli ${role === 'STUDENT' ? 'elev' : 'vårdnadshavare'}", 'PERSON_HAS_STAFF_ROWS', "{ role, employments, qualifications, duties, shifts, where: underPeople ? (shifts > 0 ? 'BOTH' : 'PEOPLE') : 'WATCH' }"],
  ['users/users.service.ts', '`Personen står som den som registrerade ${what} ${which} och kan inte ta', 'PERSON_RECORDED_TIMPLAN_DECISION', "{ what: setASpan ? (decided ? 'BOTH' : 'SPAN') : 'DECISION', plans: planNames.length === 0 ? 'NONE' : planNames.length === 1 ? 'ONE' : 'MANY', names: planNames.map((name) => `\"${name}\"`).join(', ') }"],
];

/** The sentence is compared up to here: enough to tell every two throws of one file apart. */
const PREFIX = 72;
/** One line, and no comma before a closing bracket: the table holds what the source says, not how it is laid out. */
const squash = (text: string): string => text.replace(/\s+/g, ' ').replace(/, ([}\]])/g, ' $1').trim();

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__fixtures__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

/** Every throw of the files in the table that names a code: its sentence's start, its code and its params. */
const FILES = [...new Set(SITES.map(([file]) => file))];
const FOUND: Array<readonly [string, string, string, string]> = sources(SRC)
  .filter((path) => FILES.includes(path.slice(SRC.length + 1)))
  .flatMap((path) => {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const found: Array<readonly [string, string, string, string]> = [];
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node) && /Exception$/.test(node.expression.getText()) && node.arguments?.[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
        const property = (name: string) =>
          (node.arguments![0] as ts.ObjectLiteralExpression).properties.find((candidate): candidate is ts.PropertyAssignment => ts.isPropertyAssignment(candidate) && candidate.name.getText() === name);
        const code = property('code');
        const message = property('message');
        if (code && message && ts.isIdentifier(code.initializer) && code.initializer.text in CODES) {
          found.push([path.slice(SRC.length + 1), squash(message.initializer.getText()).slice(0, PREFIX), code.initializer.text, squash(property('params')?.initializer.getText() ?? '')]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });

const key = (row: readonly [string, string, string, string]): string => row.join('\u0000');

describe('the K2c codes at the sites whose sentence has a value in it', () => {
  it('finds a sentence in the source for every row (a row that matches nothing holds nothing)', () => {
    const found = new Set(FOUND.map(([file, sentence]) => `${file}\u0000${sentence}`));
    expect(SITES.filter(([file, sentence]) => !found.has(`${file}\u0000${sentence}`))).toEqual([]);
  });

  it('gives each sentence its code and params, as many times as the source throws it', () => {
    const wanted = new Set(SITES.map(([file, sentence]) => `${file}\u0000${sentence}`));
    const actual = FOUND.filter(([file, sentence]) => wanted.has(`${file}\u0000${sentence}`)).map(key).sort();
    expect(actual).toEqual(SITES.map(key).sort());
  });
});
