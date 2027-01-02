/**
 * What the browser gets in place of `@supabase/functions-js` (next.config.mjs, `turbopack.resolveAlias`, browser condition only).
 *
 * This app has no Edge Functions: everything server-side goes through the gateway. But `SupabaseClient` imports the package for its `functions` getter and re-exports
 * its errors, so it rode along in every signed-in page's first load. utils/supabase/functions-stub.test.ts holds the stub to what the installed supabase-js imports.
 */

const REFUSAL =
  "Supabase Functions is not bundled in the browser build: this app has no Edge Functions. " +
  "Remove the @supabase/functions-js alias in next.config.mjs if you need it.";

function refuse(): never {
  throw new Error(REFUSAL);
}

export class FunctionsClient {
  setAuth(): never {
    return refuse();
  }
  invoke(): never {
    return refuse();
  }
}

export class FunctionsError extends Error {}
export class FunctionsFetchError extends FunctionsError {}
export class FunctionsRelayError extends FunctionsError {}
export class FunctionsHttpError extends FunctionsError {}
export const FunctionRegion = {} as const;
