import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as stub from "./webauthn-stub";

/**
 * The browser build swaps auth-js's `lib/webauthn` for ./webauthn-stub.ts (next.config.mjs). The app has no passkeys and no WebAuthn factor, so the swap saves about
 * 3 KB gzipped on every signed-in page. An export the stub lacks fails the build; an alias whose specifier the library no longer writes, or a stubbed name the client has
 * come to use, would build and pass the bundle gate.
 */

const webRoot = path.resolve(import.meta.dirname, "../..");
const authModule = path.join(webRoot, "node_modules/@supabase/auth-js/dist/module");
const SPECIFIER = "./lib/webauthn";

const filesUnder = (dir: string, wanted: RegExp): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(at, wanted) : wanted.test(entry.name) ? [at] : [];
  });

/** Every `import { … } from "./lib/webauthn"` of the package, with the file that writes it. */
const imports = filesUnder(authModule, /\.js$/).flatMap((file) =>
  [...readFileSync(file, "utf8").matchAll(/import\s*\{([^}]*)\}\s*from\s*["']\.\/lib\/webauthn["']/g)].map((match) => ({
    file: path.relative(authModule, file),
    names: match[1]!
      .split(",")
      .map((name) => name.trim().split(/\s+as\s+/)[0]!)
      .filter(Boolean),
  })),
);

describe("the webauthn stub fits the installed auth-js", () => {
  it("is imported by the specifier the alias names, by the client and nothing else", () => {
    // An upgrade that writes the import another way would leave the alias matching nothing, and the module back in every page.
    expect(imports.map((entry) => entry.file)).toEqual(["GoTrueClient.js"]);
  });

  it("exports everything auth-js takes from it", () => {
    const names = [...new Set(imports.flatMap((entry) => entry.names))];
    // Guards the guard: the import must still be the one this file is about.
    expect(names).toContain("WebAuthnApi");
    expect(names.filter((name) => !(name in stub))).toEqual([]);
  });

  it("is constructible, as the client's constructor requires, and says why when it is used", () => {
    const api = new stub.WebAuthnApi();
    for (const use of [
      () => api.enroll(),
      () => api.challenge(),
      () => api.verify(),
      () => api.authenticate(),
      () => api.register(),
      () => stub.browserSupportsWebAuthn(),
      () => stub.createCredential(),
      () => stub.getCredential(),
      () => stub.deserializeCredentialCreationOptions(),
      () => stub.deserializeCredentialRequestOptions(),
      () => stub.serializeCredentialCreationResponse(),
      () => stub.serializeCredentialRequestResponse(),
      () => stub.webAuthnAbortService.createNewAbortSignal(),
      () => stub.webAuthnAbortService.cancelCeremony(),
    ]) {
      expect(use).toThrow(/not bundled in the browser build/);
    }
  });
});

describe("the installed client on the stub", () => {
  // As the browser build builds it: a call the constructor or initialize() makes on a stubbed name refuses here.
  // Not where node_modules is a link to another checkout's: Vite loads nothing from outside its root. CI installs its own.
  it.skipIf(realpathSync(authModule) !== realpathSync(webRoot) + authModule.slice(webRoot.length))("is built and initialised without using it", async () => {
    // Both by path, so that the client is of the module tree the mock is in.
    vi.doMock(path.join(authModule, "lib/webauthn.js"), () => import("./webauthn-stub"));
    const { GoTrueClient } = await import(/* @vite-ignore */ path.join(authModule, "index.js"));
    const client = new GoTrueClient({ url: "https://placeholder.supabase.co/auth/v1", headers: {}, autoRefreshToken: false, persistSession: false });
    await client.initialize();
    // The mock reached the client, so the lines above were a test of the stub.
    expect(() => client.mfa.webauthn.enroll()).toThrow(/not bundled in the browser build/);
  });
});

describe("what the stub assumes of the app", () => {
  const sources = ["app", "components", "lib", "utils", "i18n"]
    .flatMap((dir) => filesUnder(path.join(webRoot, dir), /\.tsx?$/))
    .filter((file) => !/\.test\.tsx?$|-stub\.ts$/.test(file));
  const with_ = (pattern: RegExp) => sources.filter((file) => pattern.test(readFileSync(file, "utf8"))).map((file) => path.relative(webRoot, file));

  it("uses no passkey and no WebAuthn factor anywhere", () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(with_(/signInWithPasskey|registerPasskey|\bmfa\.webauthn\b|\.passkey\b/)).toEqual([]);
  });

  it("imports nothing of its own by the aliased specifier, which the alias would swap as well", () => {
    expect(with_(/["']\.\/lib\/webauthn["']/)).toEqual([]);
  });
});

describe("the alias in next.config.mjs", () => {
  // Loading next.config.mjs takes seconds on a loaded machine (storage-stub.test.ts).
  it("is for the browser only and names a file that exists, this one", { timeout: 30_000 }, async () => {
    const configPath = path.join(webRoot, "next.config.mjs");
    const config = (await import(/* @vite-ignore */ configPath)).default as { turbopack?: { resolveAlias?: Record<string, unknown> } };
    const alias = config.turbopack?.resolveAlias?.[SPECIFIER];

    // A bare string would swap the server render's module too.
    expect(alias).toEqual({ browser: "./utils/supabase/webauthn-stub.ts" });
    expect(statSync(path.join(webRoot, (alias as { browser: string }).browser)).isFile()).toBe(true);
  });
});
