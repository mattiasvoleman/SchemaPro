/*
 * The timetable's lesson dialogs, fetched as ONE chunk: Lägg till, Justera,
 * Publicera (and its utkast badge) and the two questions after a drag.
 *
 * One module rather than one import() each, because of how Turbopack builds
 * an on-demand chunk: it leaves out only what the page that loads it already
 * carries, and copies everything else in. Once the page stopped carrying
 * @radix-ui/react-dialog, the Switch and the date picker (none of which the
 * grid draws on load), every dialog fetched on its own would bring its own
 * copy of them — five copies of the same 3-4 KB. Fetched together they share
 * one. The page starts this fetch right after it mounts, since Justera and
 * Lägg till are the dialogs a school opens all day.
 *
 * Versioner and Optimera salar stay separate imports in the page: they are
 * pressed a few times a term, and fetching them with these would load them on
 * every visit.
 *
 * The two free-time searches ride along for the same reason: a refused drop
 * opens the suggestions and the slot finder fills Lägg till, so the page awaits
 * them from here, where they are usually already loaded, instead of carrying
 * them in its first load or fetching a second chunk.
 */

export { CreateLessonDialog } from "@/components/schedule/create-lesson-dialog";
export { LessonEditDialog } from "@/components/schedule/lesson-edit-dialog";
// Publicera is the review dialog now (validity range, draft, dry run,
// checks), and the utkast badge rides along: the page shows the badge as it
// mounts, which is when it fetches this chunk anyway.
export { PublishReviewDialog } from "@/components/publication/publish-review-dialog";
export { PublicationBadge } from "@/components/publication/publication-badge";
export {
  SharedMoveDialog,
  SuggestPlacementsDialog,
} from "@/components/schedule/placement-dialogs";
export { openSlotsFor, suggestPlacements } from "@/lib/placement-search";
export { startsTheGatewayLets } from "@/lib/possible-times";
// The selection's bar rides along too: the page draws it, empty, once its
// lessons are read, so it is in hand before the first selection.
export { SelectionBar } from "@/components/schedule/selection-bar";
// The krocklista (E1) shares the dialog the others carry, and is drawn only once "Visa vilka" is pressed.
export { ConflictList } from "@/components/schedule/conflict-list";
// Att lägga (E4): the head in the board's toolbar and the panel under it. The head is drawn as the page mounts, which is when this chunk is
// fetched anyway, and sharing it keeps their form fields, notices and the possible-times client in the one copy.
export { TrayHead, TrayPanel } from "@/components/schedule/tray";
// The toolbar's three pickers (B1): Radix Select, which the page no longer carries in its first load. They are drawn as the page mounts, which is when this chunk is
// fetched anyway, and the dialogs above use Radix Select too: fetched apart, the pickers would bring a second copy of it (~8 KB gzipped), and from here it is the one.
export { ViewControls } from "@/components/schedule/view-controls";
// Lägg det som går (E7a): the button in the board's toolbar, drawn beside the tray's head. The dialog it opens is its own import, fetched when the button is first pressed.
export { FillHead } from "@/components/schedule/fill-head";
// Lägg ett första schema (F1c): the button in the board's toolbar, which follows a run whether or not the panel is open. The panel is its own import (timetable-lazy.ts).
export { FirstScheduleHead } from "@/components/schedule/first-schedule-head";
// The sentence of a refusal (lib/use-api-error-text.ts). The dialogs above already carry lib/api-error-text.ts and the tables it speaks from (form-field, publication-messages), and a chunk Turbopack builds on
// request copies what the page does not carry: a second import of it from the page's hooks was a second copy, fetched twice on every visit. From here the page has it in the one.
export { apiErrorText } from "@/lib/api-error-text";
