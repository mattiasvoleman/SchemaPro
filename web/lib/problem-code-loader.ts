/*
 * THE TABLE OF CODES, FETCHED ONCE AND ON REQUEST (K2d). lib/problem-codes.ts is names and nothing else, and about 3,3 KB gzipped that no page wants
 * before a request has been answered. Every module that needs it reads it from here, and none imports it statically
 * (lib/api-error-text.first-load.test.ts holds that): the fetch is the one `import()` below, so there is one copy of it in the build.
 *
 * lib/api.ts asks for it with a page's first request, and waits for it before it throws a refusal that has a code: whoever catches that refusal can say
 * its sentence at once. This module takes nothing with it, as api.ts is in every page's first load.
 */
type CodeTable = Readonly<Record<string, readonly string[]>>;

/**
 * The longest a refusal waits for the table: a chunk request that hangs must not hang the page's answer with it. A dialog whose buttons are off while its request runs stays so that
 * long, so the wait is short: the chunk (under 4 KB gzipped) is asked for with the page's first request, long before a click in most cases.
 */
export const PROBLEM_CODES_WAIT_MS = 1_500;

let table: CodeTable | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** Told when the table has come (the `subscribe` of useSyncExternalStore: lib/use-problem-codes.ts). */
export function onProblemCodes(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The table when it has come, and null before. */
export const problemCodeTable = (): CodeTable | null => table;

/** Asks for the table. The same promise until the chunk fails, and a chunk that failed is asked for again. It never rejects. */
export function loadProblemCodes(): Promise<void> {
  loading ??= import("@/lib/problem-codes").then(
    (module) => {
      table = module.PROBLEM_CODES;
      for (const listener of listeners) listener();
    },
    () => {
      loading = null;
    },
  );
  return loading;
}

/** For a refusal that is about to be thrown: done when the table has come, when its chunk has failed, or after PROBLEM_CODES_WAIT_MS. */
export async function problemCodesReady(): Promise<void> {
  if (table) return;
  let waited: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    loadProblemCodes(),
    new Promise<void>((resolve) => {
      waited = setTimeout(resolve, PROBLEM_CODES_WAIT_MS);
    }),
  ]);
  clearTimeout(waited);
}
