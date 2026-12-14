/**
 * The allowlist's verdicts for `npm-audit-gate.mjs`, apart from the `npm audit`
 * call so that a test can feed it advisories without a network.
 *
 * An entry is honoured for an advisory only when BOTH its `id` and its
 * `package` match: a GHSA id names one vulnerable package in one range, and an
 * entry written for `glob` must not silence the same advisory reached through
 * another package. An entry that names no package is never honoured; it fails
 * the run with that said, so the next person to add one sees what is needed.
 *
 * An entry that no advisory in the report uses is returned as `unused`. It is
 * a warning, not a failure: the package may have been fixed on purpose in the
 * very PR that is being checked, and the list is then one deletion short, but
 * a lease that nothing uses any more is a lease nobody re-reads, so it is
 * printed on every run until it is removed.
 */

/**
 * @param {Map<string, {name?: string}>} advisories GHSA id -> npm's `via` object
 * @param {Array<{id: string, package?: string, expires: string}>} entries
 * @param {string} today `YYYY-MM-DD`
 */
export function judgeAdvisories(advisories, entries, today) {
  const failures = [];
  const suppressed = [];
  const used = new Set();
  for (const [id, via] of advisories) {
    const sameId = entries.filter((candidate) => candidate.id === id);
    const entry = sameId.find((candidate) => candidate.package === via.name);
    if (!entry) {
      failures.push({ id, via, why: whyNotListed(sameId, via) });
      continue;
    }
    used.add(entry);
    if (entry.expires < today) {
      failures.push({ id, via, why: `allowlist entry expired ${entry.expires}` });
    } else {
      suppressed.push({ id, via, entry });
    }
  }
  const unused = entries.filter((entry) => !used.has(entry));
  return { failures, suppressed, unused };
}

function whyNotListed(sameId, via) {
  if (sameId.length === 0) return "not allowlisted";
  const named = sameId.map((entry) => entry.package);
  if (named.every((name) => name === undefined)) {
    return `allowlist entry names no package (the advisory is in ${via.name})`;
  }
  return (
    `allowlist entry is for ${named.map((name) => name ?? "no package").join(", ")}, ` +
    `the advisory is in ${via.name}`
  );
}
