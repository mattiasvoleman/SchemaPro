/*
 * WHERE THE VIEW BESIDE THE BOARD STANDS (E8, g652 F8). From the page's `2xl` (1536 px) the view is a column beside the board; below it, which is the width of most screens (1280, 1366, 1440),
 * it is under the board, out of sight of a reader who has just asked for it, who must be told where it went and be taken to it. The page's own classes decide the layout (page.tsx, 2xl:grid);
 * this is the same question asked in script, for the sentences that say where the view is (the board's status line, the overview's) and for the view to scroll to itself.
 */
export const BESIDE_MIN_WIDTH = 1536;

/** Whether the view stands under the board at this width. A page that cannot be asked (no `matchMedia`: a test, a browser from before it) says "beside", as the page always did. */
export function besideIsBelow(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return !window.matchMedia(`(min-width: ${BESIDE_MIN_WIDTH}px)`).matches;
}

/** The word the sentences take: `below` or `beside`. */
export const besideWhere = (): "below" | "beside" => (besideIsBelow() ? "below" : "beside");

/*
 * WHETHER THE READER HAS MOVED ON SINCE THEY ASKED (g652b). The first time the view is asked for its module is fetched, and it comes when it comes: on a slow line a second or more after B. What the
 * reader does in between is the reader's: a key pressed, a field typed into, a menu opened or the page scrolled by hand is not to be answered, when the view arrives, by a page that jumps and a
 * focus that leaves what they were doing (and a key typed right after B goes to the card it was typed to, and the one after it to the heading: half of a lift, and no way to finish it).
 * So the page notes the ask, and the view takes the page and the focus only if nothing has been pressed or turned since.
 */
let moved = false;
let watching = false;
const move = () => {
  moved = true;
};

/** The view has been asked for: what is pressed or turned from now on is the reader going on with something else. */
export function noteBesideAsked(): void {
  moved = false;
  if (watching || typeof document === "undefined") return;
  watching = true;
  for (const type of ["keydown", "pointerdown", "wheel"]) document.addEventListener(type, move, { capture: true, passive: true });
}

/** Whether a key has been pressed, the pointer pressed or the wheel turned since the view was last asked for. */
export const readerMovedOn = (): boolean => moved;
