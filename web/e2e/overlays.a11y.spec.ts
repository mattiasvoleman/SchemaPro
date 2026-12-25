import { crawlPages, crawlShell } from "./overlays-crawl";

/*
 * The last third of the crawl (overlays-crawl.ts; 0-overlays.a11y.spec.ts says why there are three files), and the shell's own menus.
 */
crawlPages(2);
crawlShell();
