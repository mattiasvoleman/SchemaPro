#!/usr/bin/env node
/**
 * `npm audit` with a documented, expiring allowlist.
 *
 * npm audit alone has two failure modes this repo refuses: it cannot ignore a
 * specific advisory, so one unfixable transitive finding turns the security
 * gate permanently red (which trains people to ignore red); and silently
 * dropping the gate to --audit-level=critical would hide every future
 * moderate/high finding along with the known one.
 *
 * This wrapper keeps the gate real:
 *   - any moderate+ advisory NOT in the allowlist fails the run, exactly like
 *     `npm audit --audit-level=moderate`;
 *   - an allowlisted advisory is suppressed but PRINTED on every run, with its
 *     justification, so it stays visible;
 *   - every allowlist entry carries an `expires` date. Past it, the entry
 *     stops working and the gate goes red again — suppression is a lease that
 *     forces re-review, never a permanent exemption;
 *   - an entry counts only for the package it names (`id` and `package` must
 *     both match), and an entry that no advisory uses any more is printed as
 *     UNUSED on every run, so a fixed package's lease does not outlive it
 *     (the verdicts are in audit-allowlist.mjs, which a test feeds).
 *
 * Usage:  node scripts/security/npm-audit-gate.mjs <api|web|mobile>
 * Allowlist: scripts/security/audit-allowlist.json, keyed by package dir.
 */

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { judgeAdvisories } from "./audit-allowlist.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

const packageDir = process.argv[2];
if (!packageDir) {
  console.error("usage: npm-audit-gate.mjs <package-dir>");
  process.exit(2);
}

// "api" names the gateway, whose package.json is the repository root. The
// alias exists so an allowlist key never has to read "." — a reviewer scanning
// the list should see which package an entry belongs to without decoding it.
const dirOf = { api: "." };
const packagePath = path.join(repoRoot, dirOf[packageDir] ?? packageDir);

const allowlistPath = path.join(here, "audit-allowlist.json");
const allowlist = JSON.parse(readFileSync(allowlistPath, "utf8"));
const entries = allowlist[packageDir] ?? [];

// npm audit exits 1 when it finds anything; the JSON on stdout is still the
// full report, so capture it from the error object.
let raw;
try {
  raw = execSync("npm audit --json", {
    cwd: packagePath,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (error) {
  if (!error.stdout) throw error;
  raw = error.stdout;
}
const report = JSON.parse(raw);

const FAILING = new Set(["moderate", "high", "critical"]);
const ghsaOf = (url) => (url?.match(/GHSA-[a-z0-9-]+/i) ?? [null])[0];
const today = new Date().toISOString().slice(0, 10);

// Collect the concrete advisories (via objects); string vias are transitive
// pointers to another vulnerable package, not advisories themselves.
// One pair per id AND package: an advisory id reported for two packages is two findings, and a Map
// keyed by id would keep only the one that came last (and an allowlist entry for it could hide the other).
const advisories = [];
const seen = new Set();
for (const vuln of Object.values(report.vulnerabilities ?? {})) {
  for (const via of vuln.via ?? []) {
    if (typeof via !== "object") continue;
    const id = ghsaOf(via.url);
    if (id && FAILING.has(via.severity) && !seen.has(`${id} ${via.name}`)) {
      seen.add(`${id} ${via.name}`);
      advisories.push([id, via]);
    }
  }
}

const { failures, suppressed, unused } = judgeAdvisories(advisories, entries, today);

for (const { id, via, entry } of suppressed) {
  console.log(`SUPPRESSED ${id} [${via.severity}] ${via.title}`);
  console.log(`           reason: ${entry.reason}`);
  console.log(`           expires: ${entry.expires} — re-review before then\n`);
}

for (const entry of unused) {
  const text =
    `UNUSED ${entry.id} (${entry.package ?? "no package"}) in the ${packageDir} allowlist: ` +
    "no advisory in this report uses it. Remove the entry.";
  // On the runner a workflow command makes it an annotation on the run's summary, where a green step's log is not read.
  if (process.env.GITHUB_ACTIONS) console.log(`::warning file=${path.relative(repoRoot, allowlistPath)}::${text}`);
  else console.warn(text);
}

if (failures.length > 0) {
  for (const { id, via, why } of failures) {
    console.error(`FAIL ${id} [${via.severity}] ${via.title} — ${why}`);
    console.error(`     ${via.url}`);
  }
  console.error(
    `\n${failures.length} failing advisorie(s) in ${packageDir}. Fix the ` +
      "dependency, or — only when no patched release exists anywhere — add an " +
      `allowlist entry with a justification and an expiry to ${path.relative(repoRoot, allowlistPath)}.`,
  );
  process.exit(1);
}

console.log(
  `npm audit gate: ${packageDir} clean ` +
    `(${suppressed.length} suppressed by allowlist, ${unused.length} unused, 0 failing)`,
);
