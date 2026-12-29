/*
 * A handbook of docs/manual as a page on the screen. The files are written for
 * print (docs/manual/build-pdf.mjs makes the PDFs of them), so three things
 * differ here: the stylesheet is put in the page, the table of contents' rows
 * are links where the PDF has page numbers, and each table stands in a frame
 * of its own that scrolls sideways on a phone. The files are not changed.
 */

/** A row of the table of contents: its text, and the id it has a page number for. */
const CONTENTS_ROW = /<li><span>([^<]*)<\/span><span class="dots"><\/span><span class="pg" data-pg="([a-z0-9-]+)"><\/span><\/li>/g;

/** A chapter's row and the list of its sections, which the file writes after the row and not in it. */
const ROW_WITH_SECTIONS = /(<li><a href="#[a-z0-9-]+">[^<]*<\/a>)<\/li>(\s*<ol>[\s\S]*?<\/ol>)/g;

export function handbookPage(html: string, css: string): string {
  if (!html.includes("<!--STYLES-->")) throw new Error("the handbook has no <!--STYLES--> to put the stylesheet in");
  // Replacements as functions: a "$" in the stylesheet or in a heading is text.
  return html
    .replace("<!--STYLES-->", () => `<meta name="viewport" content="width=device-width, initial-scale=1">\n<style>\n${css}</style>`)
    .replace(CONTENTS_ROW, (_row, text: string, anchor: string) => `<li><a href="#${anchor}">${text}</a></li>`)
    .replace(ROW_WITH_SECTIONS, (_both, row: string, sections: string) => `${row}${sections}</li>`)
    .replace(/<table\b/g, '<div class="table-scroll" role="group" aria-label="Tabell" tabindex="0"><table')
    .replace(/<\/table>/g, "</table></div>")
    .replace("<body>", "<body>\n<main>")
    .replace("</body>", "</main>\n</body>");
}
