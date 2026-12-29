import { crawlPages } from "./overlays-crawl";

/*
 * The first third of the pages whose dialogs, menus and lists are tried with the keyboard (overlays-crawl.ts). The name sorts before every other file of the a11y project, so that this part lands in
 * the first of CI's shards. The other two are a11y-overlays.a11y.spec.ts and overlays.a11y.spec.ts.
 */
crawlPages(0);
