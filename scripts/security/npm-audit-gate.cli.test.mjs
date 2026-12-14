/**
 * The gate as a process (`npm-audit-gate.mjs`), with a `npm` that answers a report typed in by hand: the wiring around
 * `judgeAdvisories` (which advisories reach it, what is printed, the exit code), which npm-audit-gate.test.mjs does not run.
 *
 *   node --test scripts/security/npm-audit-gate.cli.test.mjs
 *
 * The gate reads its allowlist from beside itself, so the two scripts are copied under a temporary directory with the list a case needs.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ID = "GHSA-aaaa-bbbb-cccc";
const via = (name, severity = "high") => ({ name, severity, title: `${name} bug`, url: `https://github.com/advisories/${ID}` });
const report = (vulnerabilities) => ({
  vulnerabilities: Object.fromEntries(Object.entries(vulnerabilities).map(([name, vias]) => [name, { name, via: vias }])),
});
const entry = (pkg, expires = "2999-01-01") => ({ id: ID, package: pkg, reason: "r", addedAt: "2026-12-01", expires });

/** Runs the gate for `api` against `npm audit --json` = `auditReport`, with `allowlist.api` = `entries`. */
function runGate(auditReport, entries, env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "audit-gate-"));
  try {
    mkdirSync(path.join(dir, "scripts/security"), { recursive: true });
    mkdirSync(path.join(dir, "bin"));
    for (const file of ["npm-audit-gate.mjs", "audit-allowlist.mjs"]) copyFileSync(path.join(here, file), path.join(dir, "scripts/security", file));
    writeFileSync(path.join(dir, "scripts/security/audit-allowlist.json"), JSON.stringify({ api: entries, web: [], mobile: [] }));
    writeFileSync(path.join(dir, "report.json"), JSON.stringify(auditReport));
    // npm audit exits 1 when it finds anything, with the report on stdout
    writeFileSync(path.join(dir, "bin/npm"), '#!/bin/sh\ncat "$REPORT"\nexit 1\n');
    chmodSync(path.join(dir, "bin/npm"), 0o755);
    const run = spawnSync(process.execPath, [path.join(dir, "scripts/security/npm-audit-gate.mjs"), "api"], {
      encoding: "utf8",
      env: { PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH}`, REPORT: path.join(dir, "report.json"), ...env },
    });
    return { code: run.status, out: run.stdout + run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a high advisory with no entry fails the run", () => {
  const { code, out } = runGate(report({ glob: [via("glob")] }), []);
  assert.equal(code, 1);
  assert.match(out, /FAIL GHSA-aaaa-bbbb-cccc \[high\] glob bug — not allowlisted/);
});

test("an entry for the package suppresses it, and the run is green", () => {
  const { code, out } = runGate(report({ glob: [via("glob")] }), [entry("glob")]);
  assert.equal(code, 0, out);
  assert.match(out, /SUPPRESSED GHSA-aaaa-bbbb-cccc/);
  assert.match(out, /1 suppressed by allowlist, 0 unused, 0 failing/);
});

test("a low advisory is not the gate's, and an entry for it is reported as unused", () => {
  const { code, out } = runGate(report({ glob: [via("glob", "low")] }), [entry("glob")]);
  assert.equal(code, 0, out);
  assert.match(out, /UNUSED GHSA-aaaa-bbbb-cccc \(glob\)/);
});

test("a transitive pointer (a string in via) is not an advisory", () => {
  const { code } = runGate(report({ "test-exclude": ["glob"] }), []);
  assert.equal(code, 0);
});

test("one id in two packages: the entry for one leaves the other failing, in either order of the report", () => {
  for (const order of [["pkg-a", "pkg-b"], ["pkg-b", "pkg-a"]]) {
    const { code, out } = runGate(report(Object.fromEntries(order.map((name) => [name, [via(name)]]))), [entry("pkg-a")]);
    assert.equal(code, 1, `${order.join()}: ${out}`);
    assert.match(out, /FAIL GHSA-aaaa-bbbb-cccc \[high\] pkg-b bug/);
  }
});

test("an unused entry is an annotation on the runner and a plain warning elsewhere", () => {
  const stale = [entry("gone")];
  const onRunner = runGate(report({}), stale, { GITHUB_ACTIONS: "true" });
  assert.equal(onRunner.code, 0, onRunner.out);
  assert.match(onRunner.out, /::warning file=scripts\/security\/audit-allowlist\.json::UNUSED GHSA-aaaa-bbbb-cccc \(gone\)/);
  const elsewhere = runGate(report({}), stale);
  assert.match(elsewhere.out, /^UNUSED GHSA-aaaa-bbbb-cccc \(gone\)/m);
  assert.doesNotMatch(elsewhere.out, /::warning/);
});
