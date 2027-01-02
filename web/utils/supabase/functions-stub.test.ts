import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import * as stub from "./functions-stub";

/**
 * The browser build swaps @supabase/functions-js for ./functions-stub.ts (next.config.mjs): the app has no Edge Functions. As for storage-stub.test.ts, what the bundle
 * gate cannot see is that the stub still fits the supabase-js installed.
 */
vi.mock("@supabase/functions-js", () => import("./functions-stub"));

const webRoot = path.resolve(import.meta.dirname, "../..");
const supabaseJs = path.join(webRoot, "node_modules/@supabase/supabase-js/dist");

describe("the functions stub fits the installed supabase-js", () => {
  it("exports everything supabase-js takes from @supabase/functions-js, in both builds", () => {
    const esm = readFileSync(path.join(supabaseJs, "index.mjs"), "utf8");
    const imported = [...esm.matchAll(/(?:import|export)\s*\{([^}]*)\}\s*from\s*["']@supabase\/functions-js["']/g)]
      .flatMap((match) => match[1]!.split(","))
      .map((name) => name.trim().split(/\s+as\s+/)[0]!)
      .filter(Boolean);
    const cjs = readFileSync(path.join(supabaseJs, "index.cjs"), "utf8");
    const required = [...cjs.matchAll(/_supabase_functions_js\.(\w+)/g)].map((match) => match[1]!);

    // Guards the guard: a supabase-js that changed how it names the package must not turn this into a test of nothing.
    expect(imported).toContain("FunctionsClient");
    expect(required).toContain("FunctionsClient");

    expect([...new Set([...imported, ...required])].filter((name) => !(name in stub))).toEqual([]);
  });

  let client: SupabaseClient;
  beforeAll(async () => {
    const { createClient } = await import("@supabase/supabase-js");
    client = createClient("https://placeholder.supabase.co", "placeholder-publishable-key");
  });

  it("says why when something does invoke a function", () => {
    expect(() => client.functions.invoke("anything")).toThrow(/not bundled in the browser build/);
    expect(() => client.functions.setAuth("token")).toThrow(/functions-js alias in next\.config\.mjs/);
  });
});

describe("the alias in next.config.mjs", () => {
  // Loading next.config.mjs takes seconds on a loaded machine (storage-stub.test.ts).
  it("is for the browser only and names a file that exists, this one", { timeout: 30_000 }, async () => {
    const configPath = path.join(webRoot, "next.config.mjs");
    const config = (await import(/* @vite-ignore */ configPath)).default as { turbopack?: { resolveAlias?: Record<string, unknown> } };
    const alias = config.turbopack?.resolveAlias?.["@supabase/functions-js"];

    // A bare string would swap the server render's package too.
    expect(alias).toEqual({ browser: "./utils/supabase/functions-stub.ts" });
    expect(statSync(path.join(webRoot, (alias as { browser: string }).browser)).isFile()).toBe(true);
  });
});
