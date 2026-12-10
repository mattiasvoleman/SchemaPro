/**
 * The summary codes of the gateway's own pre-flight refusals: the run was refused before the engine was asked, and travels as an INFEASIBLE job all the same. The gateway's list
 * (src/optimization/suggestions.ts, PREFLIGHT_REFUSAL_CODES) is the one these are held to (preflight-refusals.test.ts).
 *
 * A page that says "the engine did not lay this" says it only of a run the engine answered: after one of these nothing was sent, so there is nothing the engine did not lay, and a
 * link to the lessons it left (Öppna brädet) would be to a board that has all of them where they stood.
 */
export const PREFLIGHT_REFUSAL_CODES: readonly string[] = [
  "STAFF_UNSTAFFED_REQUIREMENTS",
  "BLOCK_PARTLY_LOCKED_SUMMARY",
  "PLACEMENTS_REFUSED_SUMMARY",
  "GROUP_CONFLICTS_OVER_ENGINE_LIMIT",
];
