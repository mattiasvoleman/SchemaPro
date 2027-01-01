/**
 * The axe rule tags every automated scan runs: WCAG 2.0, 2.1 and 2.2, levels A and AA. The browser suites (e2e/axe.ts) and the component tests that run axe in jsdom read this one list,
 * so that a level added here is added everywhere.
 *
 * `wcag22aa` is what turns on `target-size` (2.5.8 Target Size), a rule axe ships switched off: a scan without the tag never runs it (e2e/axe-rules.a11y.spec.ts shows both). axe 4.12 has no
 * rule tagged `wcag22a`: the two new criteria of level A in 2.2 (3.2.6 and 3.3.7) are about a flow across pages and no scan of one page can judge them.
 */
export const WCAG_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
