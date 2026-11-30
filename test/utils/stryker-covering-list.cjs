'use strict';

/**
 * The list that scripts/mutation-covering-reporter.mjs writes when Stryker has made its plan, for the Jest filter and the order of
 * the specs (stryker-covering-filter.cjs, stryker-sequencer.cjs): `specs`, the spec files relative to the project's root; `ms`, the
 * time the tests of each took in the dry run; and `mutants`, the specs that cover each mutant. scripts/mutation-covering-specs.mjs
 * makes it and says more.
 *
 * Jest loads those two with Node's own require in Stryker's runner process, so one read of the list serves every mutant the process
 * runs. This file lies two directories below the project's root, which in a run is Stryker's sandbox.
 */
const { existsSync, readFileSync } = require('node:fs');
const { join, relative } = require('node:path');

const ROOT = join(__dirname, '..', '..');

let cached = null;

/** The list at $MUTATION_COVERING_SPECS, or null where there is none. Only a list that was there is remembered. */
function coveringList() {
  const path = process.env.MUTATION_COVERING_SPECS;
  if (!path) return null;
  if (cached?.path === path) return cached.list;
  if (!existsSync(path)) return null;
  cached = { path, list: JSON.parse(readFileSync(path, 'utf8')) };
  return cached.list;
}

/** The name the list has for a spec file. */
const specOf = (path) => relative(ROOT, path);

module.exports = { coveringList, specOf };
