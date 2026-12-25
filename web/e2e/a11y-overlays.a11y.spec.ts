import { crawlPages } from "./overlays-crawl";

/*
 * The second third of the crawl (overlays-crawl.ts; 0-overlays.a11y.spec.ts says why there are three files). The name sorts after a11y-app.spec.ts and before a11y.spec.ts, in the middle of the
 * project's list, so that this part lands in the second of CI's shards.
 */
crawlPages(1);
