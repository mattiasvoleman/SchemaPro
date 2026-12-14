/**
 * The security gate's verdict on an allowlist (`judgeAdvisories`), without
 * `npm audit` or a network.
 *
 *   node --test scripts/security/npm-audit-gate.test.mjs
 *
 * The advisories are shaped as npm's `via` objects: `name` is the vulnerable
 * package, the rest is what the gate prints.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { judgeAdvisories } from "./audit-allowlist.mjs";

const TODAY = "2026-12-14";

const advisory = (name, severity = "high") => ({
  name,
  severity,
  title: `${name} is vulnerable`,
  url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc",
});
const entryFor = (id, pkg, expires = "2027-01-05") => ({
  id,
  ...(pkg === undefined ? {} : { package: pkg }),
  reason: "a reason",
  addedAt: "2026-12-01",
  expires,
});
const advisories = (...pairs) => new Map(pairs);

test("an advisory with no entry fails as not allowlisted", () => {
  const { failures, suppressed, unused } = judgeAdvisories(
    advisories(["GHSA-aaaa-bbbb-cccc", advisory("glob")]),
    [],
    TODAY,
  );
  assert.equal(suppressed.length, 0);
  assert.deepEqual(unused, []);
  assert.deepEqual(
    failures.map(({ id, why }) => [id, why]),
    [["GHSA-aaaa-bbbb-cccc", "not allowlisted"]],
  );
});

test("an entry for the same id and package suppresses it", () => {
  const entry = entryFor("GHSA-aaaa-bbbb-cccc", "glob");
  const { failures, suppressed, unused } = judgeAdvisories(
    advisories(["GHSA-aaaa-bbbb-cccc", advisory("glob")]),
    [entry],
    TODAY,
  );
  assert.deepEqual(failures, []);
  assert.deepEqual(unused, []);
  assert.deepEqual(
    suppressed.map((row) => row.entry),
    [entry],
  );
});

test("an entry for another package does not suppress the advisory", () => {
  const entry = entryFor("GHSA-aaaa-bbbb-cccc", "glob");
  const { failures, suppressed, unused } = judgeAdvisories(
    advisories(["GHSA-aaaa-bbbb-cccc", advisory("minimatch")]),
    [entry],
    TODAY,
  );
  assert.equal(suppressed.length, 0);
  assert.deepEqual(
    failures.map(({ why }) => why),
    ["allowlist entry is for glob, the advisory is in minimatch"],
  );
  // and the entry, which nothing used, is reported on top of the failure
  assert.deepEqual(unused, [entry]);
});

test("an entry that names no package is never honoured, and the failure says so", () => {
  const entry = entryFor("GHSA-aaaa-bbbb-cccc", undefined);
  const { failures, suppressed } = judgeAdvisories(
    advisories(["GHSA-aaaa-bbbb-cccc", advisory("glob")]),
    [entry],
    TODAY,
  );
  assert.equal(suppressed.length, 0);
  assert.deepEqual(
    failures.map(({ why }) => why),
    ["allowlist entry names no package (the advisory is in glob)"],
  );
});

test("an advisory that names no package is not honoured by an entry that names none either", () => {
  // `undefined === undefined` would have matched them. npm always names the package; the verdict does not rely on it.
  const nameless = { severity: "high", title: "t", url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc" };
  for (const entry of [entryFor("GHSA-aaaa-bbbb-cccc", undefined), entryFor("GHSA-aaaa-bbbb-cccc", "")]) {
    const { failures, suppressed } = judgeAdvisories(advisories(["GHSA-aaaa-bbbb-cccc", nameless]), [entry], TODAY);
    assert.equal(suppressed.length, 0);
    assert.equal(failures.length, 1);
  }
});

test("one id reported for two packages is two findings: an entry for one of them leaves the other failing", () => {
  const entry = entryFor("GHSA-aaaa-bbbb-cccc", "pkg-a");
  for (const order of [["pkg-a", "pkg-b"], ["pkg-b", "pkg-a"]]) {
    const { failures, suppressed } = judgeAdvisories(
      order.map((name) => ["GHSA-aaaa-bbbb-cccc", advisory(name)]),
      [entry],
      TODAY,
    );
    assert.deepEqual(suppressed.map((row) => row.via.name), ["pkg-a"], order.join());
    assert.deepEqual(failures.map((row) => row.via.name), ["pkg-b"], order.join());
  }
});

test("an expired entry that nothing uses is still returned as unused", () => {
  const stale = entryFor("GHSA-dddd-eeee-ffff", "cross-spawn", "2026-12-01");
  const { failures, unused } = judgeAdvisories(new Map(), [stale], TODAY);
  assert.deepEqual(failures, []);
  assert.deepEqual(unused, [stale]);
});

test("an expired entry fails, and a last-day entry still holds", () => {
  const advisoryList = advisories(["GHSA-aaaa-bbbb-cccc", advisory("glob")]);
  const expired = judgeAdvisories(
    advisoryList,
    [entryFor("GHSA-aaaa-bbbb-cccc", "glob", "2026-12-13")],
    TODAY,
  );
  assert.deepEqual(
    expired.failures.map(({ why }) => why),
    ["allowlist entry expired 2026-12-13"],
  );
  // the entry was used (it matched), so it is not reported as unused too
  assert.deepEqual(expired.unused, []);

  const lastDay = judgeAdvisories(
    advisoryList,
    [entryFor("GHSA-aaaa-bbbb-cccc", "glob", TODAY)],
    TODAY,
  );
  assert.deepEqual(lastDay.failures, []);
  assert.equal(lastDay.suppressed.length, 1);
});

test("an entry no advisory uses is returned as unused, and fails nothing", () => {
  const stale = entryFor("GHSA-dddd-eeee-ffff", "cross-spawn");
  const live = entryFor("GHSA-aaaa-bbbb-cccc", "glob");
  const { failures, suppressed, unused } = judgeAdvisories(
    advisories(["GHSA-aaaa-bbbb-cccc", advisory("glob")]),
    [stale, live],
    TODAY,
  );
  assert.deepEqual(failures, []);
  assert.equal(suppressed.length, 1);
  assert.deepEqual(unused, [stale]);
});

test("an empty allowlist and no advisories is clean", () => {
  assert.deepEqual(judgeAdvisories(new Map(), [], TODAY), {
    failures: [],
    suppressed: [],
    unused: [],
  });
});

// The committed list, held to the shape the gate needs: an entry without a
// package is refused above, so one committed like that would turn the gate red
// at the first advisory it was written for.
test("every committed entry names its package, a reason and both dates", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const allowlist = JSON.parse(readFileSync(path.join(here, "audit-allowlist.json"), "utf8"));
  assert.deepEqual(Object.keys(allowlist).sort(), ["api", "mobile", "web"]);
  for (const [dir, entries] of Object.entries(allowlist)) {
    for (const entry of entries) {
      const where = `${dir}: ${entry.id}`;
      assert.match(entry.id, /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i, where);
      assert.ok(entry.package, `${where} names no package`);
      assert.ok(entry.reason, `${where} has no reason`);
      assert.match(entry.addedAt, /^\d{4}-\d{2}-\d{2}$/, where);
      assert.match(entry.expires, /^\d{4}-\d{2}-\d{2}$/, where);
    }
  }
});
