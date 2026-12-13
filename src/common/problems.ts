/**
 * Codes for problems the gateway used to send with a message and nothing else (K2, omgång 17): a 400, 404 or 409 whose only words were an English or Swedish sentence a reader got as it stood.
 * Each has a sentence in the web's own catalogue in both languages (`common.codes.<CODE>`, web/lib/problem-codes.ts), which the page reads before the thrower's `message`; the message stays, for a
 * client that is not the page and for the log. The filter forwards `code` and flat `params` and nothing else (http-exception.filter.ts), so what a client may act on is in `params`.
 *
 * REQUEST_NOT_VALID is the family of requests no page makes: a lesson named twice, a brick and a lesson at once, a clock that is not a clock. `params.reason` says which, as a short token, for a client that reads it (the page reads none yet, and the filter's log line carries no params,
 * so it is for a reader of the answer); the catalogue says one sentence for all of them, since a reader cannot mend what the page did not write.
 */

export const ACADEMIC_YEAR_NOT_FOUND = 'ACADEMIC_YEAR_NOT_FOUND';
export const ACTIVITY_NOT_FOUND = 'ACTIVITY_NOT_FOUND';
export const BLOCK_NOT_FOUND = 'BLOCK_NOT_FOUND';
export const CALENDAR_LESSON_COMPLETED = 'CALENDAR_LESSON_COMPLETED';
export const CALENDAR_LESSON_NOT_CANCELLED = 'CALENDAR_LESSON_NOT_CANCELLED';
export const CALENDAR_LESSON_NOT_SCHEDULED = 'CALENDAR_LESSON_NOT_SCHEDULED';
export const CANCELLATION_NOT_FOUND = 'CANCELLATION_NOT_FOUND';
export const CHANGE_LESSON_CANNOT_MOVE = 'CHANGE_LESSON_CANNOT_MOVE';
export const CHANGE_LESSON_CHANGED = 'CHANGE_LESSON_CHANGED';
export const CHANGE_LESSON_GONE = 'CHANGE_LESSON_GONE';
export const CHANGE_TIME_TAKEN = 'CHANGE_TIME_TAKEN';
export const DATE_RANGE_ORDER = 'DATE_RANGE_ORDER';
export const DRAFT_RANGE_OUTSIDE = 'DRAFT_RANGE_OUTSIDE';
export const EXEMPT_NEEDS_LOCK = 'EXEMPT_NEEDS_LOCK';
export const EXEMPT_NOT_FOR_PLACED = 'EXEMPT_NOT_FOR_PLACED';
export const EXEMPT_NOT_FOR_TRAY = 'EXEMPT_NOT_FOR_TRAY';
export const LESSON_NOT_FOUND = 'LESSON_NOT_FOUND';
export const MASS_EDIT_TOO_MANY = 'MASS_EDIT_TOO_MANY';
export const PUBLIC_LINK_NOT_FOUND = 'PUBLIC_LINK_NOT_FOUND';
export const PUBLIC_SCHEDULE_NOT_FOUND = 'PUBLIC_SCHEDULE_NOT_FOUND';
export const REQUEST_NOT_VALID = 'REQUEST_NOT_VALID';
export const ROOM_HELD_BY_BOOKING = 'ROOM_HELD_BY_BOOKING';
export const ROOM_NOT_FOUND = 'ROOM_NOT_FOUND';
export const ROOM_TAKEN_BY_LESSON = 'ROOM_TAKEN_BY_LESSON';
export const SCHEDULE_VERSION_NOT_FOUND = 'SCHEDULE_VERSION_NOT_FOUND';
export const STUDENT_GROUP_NOT_FOUND = 'STUDENT_GROUP_NOT_FOUND';
export const SUBJECT_NOT_FOUND = 'SUBJECT_NOT_FOUND';
export const SUBSTITUTE_NOT_ACTIVE_TEACHER = 'SUBSTITUTE_NOT_ACTIVE_TEACHER';
export const TEACHING_POST_NOT_FOUND = 'TEACHING_POST_NOT_FOUND';
export const TIME_ORDER = 'TIME_ORDER';
export const VERSION_NAME_INVALID = 'VERSION_NAME_INVALID';
export const VERSION_SNAPSHOT_INVALID = 'VERSION_SNAPSHOT_INVALID';
