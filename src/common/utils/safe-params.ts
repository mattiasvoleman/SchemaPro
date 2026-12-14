/*
 * THE FLAT PARAMS OF A REFUSAL, one rule for every place that forwards them: the exception filter's problem document, and the rows of the reports that carry a refusal's
 * sentence to the page (mass edit, mass invitation). A row holds what a single request's answer would hold, and no more.
 */

/** What a key of a problem's `params` may look like: an argument name. */
const SAFE_PARAM_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/**
 * A thrower's `params`, when they are what a catalogue sentence substitutes:
 * a flat object of at most twenty short names, each a finite number or a
 * string of at most 200 characters. Anything else — a nested object, an
 * array, a long text — drops the whole member rather than part of it, so a
 * thrower cannot route a row, a stack or free text out through it by accident.
 */
export function safeParams(value: unknown): Record<string, string | number> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 20) return undefined;
  for (const [key, item] of entries) {
    if (!SAFE_PARAM_KEY.test(key)) return undefined;
    if (typeof item === 'number' ? !Number.isFinite(item) : typeof item !== 'string' || item.length > 200) {
      return undefined;
    }
  }
  return Object.fromEntries(entries) as Record<string, string | number>;
}
