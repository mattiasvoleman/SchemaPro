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
