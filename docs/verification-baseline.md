# Verification baseline — measured against the §2 metric table

This is the "benchmark dashboard" the engineering spec asks for in §7.5, filled
in with **measured** numbers rather than intentions. Every row is either a real
reading from the harness or explicitly marked as not yet measurable, with the
reason. No threshold is recorded as met without a number behind it.

Regenerate any row with the command in its **How to measure** column. When a
number changes, update it here in the same commit.

Measured: every row carries its own date, and the dates differ. The coverage,
accessibility and visual rows were read on 2026-11-25 from the green CI run of
main at `199140949` (run 45697409672), and the bundle rows on 2026-12-15 from
the run of main at `45b53f7e4` (run 49583230388, 2026-12-15); the rows that say otherwise
(mutation, latency, the solver's 2,000 pupils, the audits) are older and keep
their dates. The first version of this file was measured on 2026-08-05 on the
development machine (darwin/arm64). Absolute wall-clock figures are
machine-dependent; CI numbers are the ones that gate.

---

## Scorecard

Seven of fifteen rows pass (2026-12-12). Seven have a harness and a measured
number they are failing against — which is the point: before this work none of
them could be evaluated at all — and one is not measured.

| Gate | Status |
| :--- | :--- |
| API dependency audit | ✓ pass (0 failing; cross-spawn is 7.1.2 since 2026-12-06, which patches GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f (all three about Windows alone), so none of them is allowlisted any more; jest is 30.5.2 since 2026-12-07, whose @jest/reporters, jest-config and jest-runtime take glob 14.0.6, so glob 7.2.3 and its allowlist entry for GHSA-c6wh-w8c3-cv3g (no patched 7.x release) are gone; test-exclude is locked at 8.0.0 and `minimatch@^10.2.2` at 11.0.12 by overrides, because babel-plugin-istanbul 8 declares test-exclude ^7.0.1, whose glob 10.5.0 and minimatch 9.0.9 and 10.2.6 have GHSA-3g3m-2fjr-6pw4, GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4 (test-exclude 8.0.0 differs in taking glob ^13.0.6 and in its engines; remove both overrides when babel-plugin-istanbul declares test-exclude ^8, which 8.0.2, the latest on 2026-12-07, does not: it declares ^7.0.1); engine.io is locked at 6.6.13 (6.6.12 for GHSA-v775-f652-7rv6 since 2026-12-01, 6.6.13 since 2026-12-05) and ws at 8.23.0 (GHSA-37g9-w4hg-h9qr, published in the ws repository on 2026-11-12 and in the advisory database on 2026-12-01) since 2026-12-01; the override is exact and stays until socket.io-adapter (2.5.8: `~8.21.0`) declares a `ws` range that takes 8.23.0, as engine.io 6.6.13 does (`^8.23.0`): socket.io-adapter 2.5.9 (published 2026-11-23) does, and socket.io's `~2.5.2` admits it, so the lock can take it now, and the pin is then a floor to keep or to drop (without it `ws` floats to the newest 8.23.x, 8.23.2 from 2026-12-09, which the seven-day rule admits on 2026-12-16); a copy of `ws` that a tool bundles in its own files (`next/dist/compiled/ws`, the bundles of Vite, Vitest and Playwright, mobile's `react-devtools-core`) is in no lock file and is reached by neither the override nor `npm audit`; braces and sprintf-js are no longer reported because GitHub withdrew their advisories on 2026-10-23 and 2026-10-22, and minimatch 3.1.5 left GHSA-g3hv-75wg-m249 when its range became >= 7.0.0, < 11.0.1 on 2026-11-04; glob 14.0.6, minimatch 11.0.12 and @isaacs/nonrecursive-glob-match 1.1.0 are locked by overrides since 2026-12-01 (GHSA-qxr8-q827-836c, glob >= 13.0.5, <= 14.0.5; minimatch 11.0.9 since 2026-12-05, 11.0.10 since 2026-12-07, the day it was seven days old, for the low GHSA-3924-r96c-gp9w, which the gate let pass until then because only moderate and up fail, and 11.0.11 since 2026-12-14, the day it was seven days old, for the low GHSA-2mvf-44v5-7m6v (minimatch >= 11.0.6, <= 11.0.10, through `minimatch.defaults()`), which the minimatch repository published on 2026-12-07 and which GitHub's advisory database does not have, so `npm audit` never reported it: 11.0.11 was published 2026-12-07 18:05 UTC), so `npm audit` reports nothing at all on 2026-12-07 and on 2026-12-14; 11.0.11 was itself in the range of the low GHSA-49wm-jrhm-7jr8 (minimatch >= 11.0.3, <= 11.0.11, cache poisoning through `optionsKey()`), which the minimatch repository published on 2026-12-08 and the advisory database does not have, and which 11.0.12 (published 2026-12-08 18:07:54 UTC) fixes: it was seven days old at 18:07:54 UTC on 2026-12-15, and the overrides and the three lock entries took it on 2026-12-16 (its registry metadata, read 2026-12-15 and again 2026-12-16, has the same dependencies, engines, license, funding, exports and scripts as 11.0.11 and no install script, and the integrity the lock files carry for it is the registry's; the minimatch repository lists no advisory for it; 11.0.13, published 2026-12-12 22:12 UTC, is seven days old on 2026-12-19 and is not taken); semver is locked at 7.8.6, and at 6.3.2 for the two copies under @babel/core and @babel/helper-compilation-targets, since 2026-12-16, because the moderate GHSA-rfgr-cjwv-66j6 (node-semver, ReDoS in range parsing: < 5.7.3, >= 6.0.0 < 6.3.2, >= 7.0.0 < 7.8.6) entered the advisory database on 2026-12-15 21:16 UTC and made the gate fail for 7.8.5 and 6.3.1; the fixed versions were published 2026-11-02 and no range in the lock excludes them, so the lock takes them without an override; measured 2026-12-07, minimatch 11.0.12 and semver, and the gate for them, 2026-12-16; since 2026-12-23 axios is 1.21.0 (GHSA-6746-99mh-37fc) and mysql2 3.25.0 by its override in package.json (GHSA-f763-mv98-7rv9), with sql-escaper 1.10.5 and no named-placeholders, which mysql2 3.25.0 no longer asks for; since 2026-12-25 axios is 1.22.0 (published 2026-12-02), for the moderate GHSA-26pv-57r2-4g6r (axios >= 1.0.0, < 1.22.0, a request path that leaves a slash-only `baseURL`), and proxy-from-env, which 1.22.0 no longer asks for, is gone from the lock; the axios repository also has the medium GHSA-5gxj-9r28-x6r4 (axios >= 1.16.0, published 2026-11-28, no patched version on 2026-12-25), which the advisory database does not have, so `npm audit` never reports it: it is in the Fetch adapter's size check of `data:` addresses, and the API uses the Node adapter, with the address from `AI_ENGINE_URL`; since 2026-12-30 minimatch is locked at 11.0.25 (published 2026-12-25), @isaacs/nonrecursive-glob-match at 1.1.13 (published 2026-12-25; minimatch 11.0.25 asks for ^1.1.13) and brace-expansion 5.x at 5.1.6 (published 2026-12-17; it asks for ^5.1.6), for the moderate GHSA-p9q2-3w37-w9wr (minimatch >= 11.0.0, < 11.0.25), which entered the advisory database on 2026-12-30 00:40 UTC and made the gate fail for every pull request: the two young ones were taken before they were seven days old (docs/DEPLOYMENT.md §10), have npm provenance and no install script, and their lock entries are the registry's; since 2026-12-30 also ws 8.23.4 (published 2026-12-18; GHSA-w7p6-25gg-jppr and GHSA-rx28-c24h-x234, ws >= 8.0.0, < 8.23.2), js-yaml 4.3.3 and 3.15.3 (published 2026-12-06; GHSA-2xrw-5p2q-h55j; the 5.4.3 that @nestjs/swagger takes is outside its range) and glob 15.0.10 (published 2026-12-22; GHSA-ph72-6qx5-m2gq, glob >= 10.4.0, <= 15.0.4, for which no 14.x has a fix, and GHSA-c2rc-mfgr-7g6v and GHSA-hp5p-9wvv-f553, which 14.0.9 has), with path-scurry 4.1.5 and no minipass, which nothing else asks for: the six advisories entered the advisory database on 2026-12-30 21:02–21:25 UTC and made the gate fail for every pull request, and every version taken was more than seven days old; glob 15 has no stream functions, and what takes glob here (@nestjs/cli, and jest 30's @jest/reporters, jest-config and jest-runtime) calls `sync` alone) |
| Mobile dependency audit | ✓ pass (0 failing, nothing allowlisted since 2026-12-25; cross-spawn is 7.1.2 as for the API; jest is 30.5.2 since 2026-12-07 and test-exclude is locked at 8.0.0, so glob 7.2.3 is gone: jest-expo 57 and @react-native/jest-preset 0.86.3 still bring jest 29's babel-jest, @jest/transform, jest-environment-node and jest-environment-jsdom, which have no glob, and the override gives their babel-plugin-istanbul 6 the same test-exclude 8.0.0 as jest 30's babel-plugin-istanbul 8; jest-expo 58 (Expo SDK 58) is the first on jest 30 itself, but the @react-native/jest-preset it takes (0.88.1 on 2026-12-07) still declares babel-jest ^29.7.0 and jest-environment-node ^29.7.0, so the jest 29 copies stay until that preset moves too; ws is locked at 7.5.14 and 8.23.0 since 2026-12-01, as for the API (`ws@^8.0.0` goes when the lock takes engine.io-client 6.6.9, as for the web below; `ws@^7.0.0` is a floor and stays until the ranges that take ws 7, `^7.5.10` in metro, react-native and @react-native/dev-middleware, exclude what is before 7.5.14 themselves: 7.5.15 was published on 2026-12-09, and the `^7` ranges would take it, but nothing in them says 7.5.14 is the least that is safe); zod is locked at 4.6.7 by the override `zod@^3.25.76` in mobile/package.json, because the only package that pulls it in, @expo/cli 57.0.32, declares ^3.25.76 and the fix is 4.6.6 or later; remove the override with Expo SDK 58, where @expo/cli no longer depends on zod (`npm view @expo/cli@58.1.19 dependencies.zod` is empty); it is 4.6.7 and not 4.6.6 because the 4.6.6 release notes report six malicious commits pushed to zod's main on 2026-09-21 with a compromised git credential and later removed from its history, none of them published to npm, and the provenance of 4.6.6 names a commit that is no longer on main, while 4.6.7, whose files differ from 4.6.6 only in the version number, names one that is; @expo/cli imports zod in two files, one that validates DevTools plugin manifests and plugin output and one that builds the input schema for an MCP server, which is not run here because expo-mcp is not installed; on the same plugin manifests, plugin output and MCP input, zod 4.6.7 accepts and rejects exactly what 3.25.76 does and reports the same error paths, but with other error codes and wording, and it trims whitespace around a url; minimatch 3.1.5 left GHSA-g3hv-75wg-m249 when its range became >= 7.0.0, < 11.0.1 on 2026-11-04, and glob 14.0.6, minimatch 11.0.12 (11.0.9 since 2026-12-05, 11.0.10 since 2026-12-07 for the low GHSA-3924-r96c-gp9w, 11.0.11 since 2026-12-14 for the low GHSA-2mvf-44v5-7m6v, 11.0.12 since 2026-12-16 for the low GHSA-49wm-jrhm-7jr8, as for the API, which also says why it came a day after it was seven days old) and @isaacs/nonrecursive-glob-match 1.1.0 are locked by overrides since 2026-12-01 (GHSA-qxr8-q827-836c); braces and sprintf-js are no longer reported, and image-size left with Expo SDK 57; semver is locked at 7.8.6, and at 6.3.2 for the top-level node_modules/semver, since 2026-12-16, for GHSA-rfgr-cjwv-66j6 as for the API; measured 2026-12-07, minimatch 11.0.12 and semver 2026-12-16; since 2026-12-23 parse5 is locked at 8.1.1 by an override (GHSA-wp8c-jm64-5g84; no 7.x release has the fix), ESM only under jsdom 20, which `src/config/parse5Override.test.ts` shows loading it in a plain Node, and which also gives `@types/jsdom` (asking for ^7) 8.1.1; the override goes when `jest-environment-jsdom` under `jest-expo` takes a `jsdom` that asks for `parse5` ^8; and GHSA-rwwr-mcmf-whxp in plist, allowlisted from 2026-12-23 to 2026-12-25, no longer covers the installed 3.1.1: its range is >= 5.0.0, < 5.0.1 (read 2026-12-25; the advisory was updated 2026-12-23), and the binary property-list parser it is about is not in 3.1.1; since 2026-12-30 minimatch 11.0.25, @isaacs/nonrecursive-glob-match 1.1.13 and brace-expansion 5.1.6 for GHSA-p9q2-3w37-w9wr, as for the API; and since the same day ws 7.5.16 and 8.23.4, js-yaml 4.3.3 and 3.15.3 and glob 15.0.10 with path-scurry 4.1.5, as for the API (ws 7.x: < 7.5.15); of the Expo packages only @expo/cli 57.0.32 names a stream function of glob (`globStream`, in `anyMatchAsync` of its utils/glob.js), and nothing in it calls that function) |
| WCAG 2.1 AA (axe-core) | ✓ pass (290 tests in CI's `a11y` project, 2026-11-25: axe on every signed-in page for every role, in light and dark, at desktop and phone width, and on the public pages, with the keyboard checks and the accessibility-tree comparisons; the first run of the suite, 2026-08-06, found one real defect, fixed) |
| Visual regression | ✓ pass (14 tests in `visual` and `visual-mobile` on linux-x64 baselines, and 5 `document-size` checks; 2026-11-25) |
| API coverage | ✗ branches 87.46% vs 95%; lines 97.86%, statements 96.85% and functions 95.6% are over (floors: lines 95, statements 95, functions 90, branches 83, all below where it stands; 2026-11-25; from jest 30, 2026-12-07, istanbul-lib-source-maps 5 keeps the implicit else of an `if` without an `else`, which version 4 dropped, so the same suite counts 49,597 branches instead of 42,256 and reads 88.85% against 87.82%, with lines, statements and functions equal: set a branches figure only beside the jest version it was measured with) |
| Mobile coverage | ✗ 90.89% statements vs 95% (lines 91.94%, functions 90.01%, branches 90.19%; floors still statements 65, lines 66, functions 66, branches 70; the runner stood up 2026-08-22 at 12.83%) |
| Solver coverage | ✓ 96.89% vs 95% (statements and branches together; floor 84, the repository variable `ENGINE_COVERAGE_MIN`; the workflow's own fallback is 81; was 89.50% on 2026-08-05) |
| Mutation score | ✗ 71.31% of the API vs 85% (2026-11-02: 48,433 of 67,921 valid mutants detected, 5,610 of them uncovered ones that count as survived, in 279 files); gated one slice a night (24 slices since 2026-11-30) against the slice's own floor (63–80%), so that it fails when a slice gets worse; 74.37% of 127,034 valid mutants on 2026-11-29 and 30, see 'The mutation gate' below |
| Bundle size | ✓ pass (tiered; 93/93 routes, shared runtime 128.7/132KB; tightest margin 2,610 B on the public viewer's three routes, then 3,388 B on the shared runtime, 6,867 B on `/admin/timetable` (183.3 of 190KB) and 7,297 B on `/admin/people` (182.9 of 190KB), which are the six the gate lists; `/admin/placements` (181.9KB, about 8.1 KB left) is not among them; `/admin/timetable` had 7,356 B and `/admin/people` 7,371 B on 2026-12-14 (CI's run 49347484750 of main at `da2fa75b9`, 489 B and 74 B more than now) and `/admin/timetable` had 690 B before the lazy pickers of #714; 2026-12-15, CI's run 49583230388 of main at `45b53f7e4`; the gate warns under 2 KB) |
| Solver, 2,000 students | ✗ 1,300 validated (~9.5 min); 2,000 now measured honestly: TIMEOUT at 570s (that bench school gives every class lessons of its own; the weeks that stop the engine are of another form, measured in `docs/solve-corpus-measurement.md` and DEPLOYMENT §35) |
| Web dependency audit | ✓ pass (0/0/0; ws was locked at 8.23.0 by the override in web/package.json since 2026-12-01, because engine.io-client 6.6.6, which socket.io-client takes, declares `~8.21.0`; the override goes when the lock takes engine.io-client 6.6.9 (`^8.23.0`, published 2026-12-11, admitted by the seven-day rule on 2026-12-18); a copy of `ws` that Next, Vite, Vitest or Playwright bundle in their own files is in no lock file and is reached by neither the override nor `npm audit`; semver is locked at 7.8.6 since 2026-12-16, for GHSA-rfgr-cjwv-66j6 as for the API (it was 7.8.5); vite is locked at 8.3.8 since 2026-12-21, for the critical GHSA-p4f5-76q4-ffq7 (it was 8.3.4; 8.3.7 is the first without it), with rolldown 1.2.18, its bindings and @oxc-project/types 0.156.0, because vite 8.3.8 asks for rolldown ~1.2.18; postcss stays where the override in web/package.json holds it (vite 8.3.8 declares ^8.5.32); since 2026-12-23 parse5 8.1.1 under jsdom (GHSA-wp8c-jm64-5g84, with entities 9.0.0) and postcss-selector-parser 7.1.8 by the override in web/package.json (GHSA-67xj-gfww-g738; it no longer asks for cssesc); ws is locked at 8.23.4 since 2026-12-30, for GHSA-w7p6-25gg-jppr and GHSA-rx28-c24h-x234 as for the API) |
| API P99 latency | ✗ §2 not met on the CI runner: reads p99 46–181ms vs 50ms (their p50 35–61ms, 56–61ms on the slowest CPU model), write p99 17–167ms vs 150ms over 300 samples; gated relative to the run's authenticated-read floor instead, where sixteen healthy runs on three CPU models pass (read shares 0.871–0.962 vs ≥ 0.80) and a handler with four extra statements (about 22% more expensive, as its share has it) fails 4 of 4 |
| Lighthouse LCP/TTI | ✗ §2 not met on the three public pages under Slow 4G (login, English login and forgot-password): LCP 1,455–1,472 ms vs 1,200 and TTI 2,156–2,162 ms vs 1,500, measured by the nightly `lighthouse` job on 2026-09-13 (TBT 102–153 ms vs 100); that job gates them just above what it measured (LCP 1,600, TTI 2,400, TBT 200 ms, CLS 0.1, accessibility 100: `web/lighthouserc.json`), so it holds the measured state against regressions and is not the §2 target; the nightly Quality Gates runs of 2026-12-10 and 2026-12-11 passed. The signed-in pages are not measured |
| Web unit coverage | ✗ functions 93.96% and branches 90.77% vs 95%; lines 96.4% and statements 95.52% are over (floors: lines 87, statements 85, functions 83, branches 79; was 88.98% lines on 2026-08-05) |
| INP | — not lab-measurable at all |

---

## Where the harness stands

| Gate | Harness | Wired into CI |
| :--- | :--- | :--- |
| Unit + integration coverage | `jest.config.js` and `jest.base.js` (unit + e2e projects, combined coverage; the projects and the floors are in `jest.base.js`) | `ci.yml` → api |
| RLS / tenancy policies | `scripts/test/run-rls-tests.sh` | `ci.yml` → rls, rls-probes and rls-long (three jobs, each with a database of its own, since 2026-12-30) |
| Mutation score | `stryker.conf.json` | `quality-gates.yml` → mutation (nightly) |
| Visual regression | `web/e2e/visual.spec.ts` | `ci.yml` → web |
| Accessibility | the `a11y` project of `web/playwright.config.ts` (axe-core and the accessibility trees: `a11y.spec.ts`, `a11y-app.spec.ts`, `aria.spec.ts` and ten `*.a11y.spec.ts` files in `web/e2e`) + `web/lighthouserc.json` | `ci.yml` → a11y ("Web — accessibility", three shards of the project), `quality-gates.yml` → lighthouse |
| Bundle size | `scripts/bench/bundle-size.mjs` (fails over a budget; warns, never fails, under 2 KB left: `bundle-margin.mjs`, tested by `bundle-margin.test.mjs`) | `ci.yml` → web |
| Frontend performance | `web/lighthouserc.json` | `quality-gates.yml` → lighthouse (nightly) |
| API latency | `scripts/bench/api-latency.mjs` (measures), `scripts/bench/latency-gate.mjs` (verdict) | `quality-gates.yml` → api-latency (nightly); the verdict's tests in `ci.yml` → api |
| Solver wall clock | `optimization-engine/benchmarks/solve_2000_students.py` | `quality-gates.yml` → solver-benchmark (nightly) |
| Solver model diagnosis | `optimization-engine/benchmarks/profile_model.py` (build breakdown, ablation, rules×objective matrix) | not gated — diagnostic, lifts the complexity guard |
| Schedule correctness | `optimization-engine/benchmarks/validate_schedule.py` — re-derives every rule from the request and checks the response, sharing no code with the model builders | `quality-gates.yml` → solver-benchmark (nightly, 400 students) |
| Dependency audit | `npm audit` / `pip-audit` | `ci.yml` → security |
| SAST | Semgrep (`p/owasp-top-ten`, `p/nestjs`, `p/react`, …) | `ci.yml` → security |
| Solver unit tests and coverage | `optimization-engine/pyproject.toml` (`fail_under`) and the repository variable `ENGINE_COVERAGE_MIN` | `ci.yml` → solver |
| Mobile unit tests and coverage | `mobile/jest.config.js` (`coverageThreshold`) | `ci.yml` → mobile |
| Web unit tests and coverage | `web/vitest.config.ts` (`thresholds`) | `ci.yml` → web |
| Solver corpus | `optimization-engine/benchmarks/school_corpus.py` and `corpus_measure.py` (this tree's deterministic work against a floor, main as it was a week ago), `scripts/bench/solve-corpus-gate.mjs` (the verdict; DEPLOYMENT §35) | `quality-gates.yml` → solver-corpus (nightly); the verdict's tests in `ci.yml` → api |
| API image | `Dockerfile` built as Railway builds it (`npm ci` with the npm the Dockerfile pins, `prisma generate`, `nest build`, the production prune) and read for what the runtime stage holds: no development package, every package the compiled gateway requires present, not root; `src/dockerfile-npm.spec.ts` holds the npm pin | `ci.yml` → api-image (every pull request) |
| Engine image | `optimization-engine/Dockerfile` built from its folder, read for its user, command and entrypoint, started with its own command on another port than 8000, and one small week solved in it (`optimization-engine/tests/image_smoke.py`); `src/engine-image.spec.ts` holds the job to the Dockerfile | `ci.yml` → solver-image (every pull request) |
| Pinned runtimes | `scripts/ci/pinned-runtimes.py`: the Node and Python the Dockerfiles pin by digest against the publishers' lists of later releases. A warning on the run, never red | `quality-gates.yml` → mutation-plan (nightly) |

---

## Code quality

| Metric | Target | Measured | Status | How to measure |
| :--- | :--- | :--- | :--- | :--- |
| API line coverage | ≥ 95% | **97.86%** (47,666/48,706) | ✓ | `npm run test:cov` |
| API statement coverage | ≥ 95% | 96.85% (56,048/57,867) | ✓ | same |
| API branch coverage | ≥ 95% | 87.46% (31,743/36,293) | ✗ | same |
| API function coverage | ≥ 95% | 95.6% (12,056/12,610) | ✓ | same |
| Solver coverage (statements and branches) | ≥ 95% | **96.89%** (12,758 statements, 298 missed; 5,288 branches, 244 partly taken) | ✓ | `npm run test:engine:cov` |
| Mutation score, the API | ≥ 85% | **71.31%** (48,433 / 67,921 on 2026-11-02, slices 60.31–89.26%; 94,475 / 127,034 = 74.37% on 2026-11-29 and 30, slices 64.02–81.6%) | ✗ | `npm run test:mutation`, one slice a night |
| Mobile unit coverage | ≥ 95% | **90.89%** statements, 91.94% lines, 90.01% functions, 90.19% branches | ✗ | `npm run test:mobile:cov` |
| Web unit coverage | ≥ 95% | **96.4%** lines (21,117/21,905), 95.52% statements, 93.96% functions, 90.77% branches | ✗ (functions, branches) | `npm run test:unit:cov` in `web/` |

**Read 2026-11-25** (CI's green run of main at `199140949`): the API suite is
18,486 tests in 594 suites (26 tests and 4 suites skipped), the solver's 3,132
(1 skipped), the web unit suite 14,505 in 659 files (10 skipped) and the
mobile's 1,882 in 59 suites, all passing. The rows above were 868 tests in 47
suites, 73 and 685 in 51 files on 2026-08-05, and the API's lines were 95.10%,
the solver's 89.50%, the mobile's 12.83% and the web's 88.98%.

**The floors have not moved with the numbers.** `jest.base.js` holds the API
at lines 95, statements 95, functions 90 and branches 83, `mobile/jest.config.js`
the app at statements 65, lines 66, functions 66 and branches 70, `web/vitest.config.ts`
the web at lines 87, statements 85, functions 83 and branches 79, and the
repository variable `ENGINE_COVERAGE_MIN` the solver at 84; each floor sits
under where its suite stands, by 2 to 26 points. Raising them is a change
to those files and not to this one.

The line and statement rows were closed by taking the first of the two options
this section used to describe: the e2e harness (`test/utils/test-app.ts`) now
boots **every** feature module rather than five, so `*.module.ts` DI wiring is
exercised as a graph instead of being excluded from collection. That moved
lines 91.77% → 95.16% and functions 83.86% → 90.99% without a single test
written against wiring itself.

What the harness buys is not the number. The first six e2e specs (`import`, `planning`,
`scheduling`, `portal`, `resources`, `attendance`) were followed by 73 in all (`test/*.e2e-spec.ts`); they drive routes over HTTP
through the real routing table, ValidationPipe, RBAC guard and RFC-7807 filter,
which is where the failures a unit spec cannot see live: a route that does not
resolve at all, a DTO that rejects the payload the browser actually sends, a
missing `@Roles`. `route-guards.e2e-spec.ts` asserts over the whole routing
table at once — every route is either `@Roles`-gated or explicitly `@Public`,
and the public surface is exactly the health probes, the public viewer, the calendar feeds, the sign-in lookup and SS12000 — so a
controller added later is covered the moment it is registered.

Branches remain below target; they are dominated by defensive null-handling in
the solver proxy and calendar services.

The test-writing pass also pinned **11 suspected production bugs** — each has a
test documenting current behaviour with a "suspected bug" comment (unhandled
promise rejections on disconnect and in job startup, an update-path bypass of
the students-only group rule, notification fan-out computed from a stale
snapshot, mixed-format time-range validation, and more). They are deliberately
NOT fixed in the coverage commit; fixing them flips each pinning test.

### The gate is ratcheted, not met

§2's 95% remains the target. `jest.base.js` carries per-metric floors just
under what the suite achieves today, so CI blocks regression instead of failing
permanently on a known gap — an always-red pipeline trains people to ignore it,
which is how a real failure hides among the expected ones.

Thresholds are per-metric because one number cannot fit: 92% of lines are
covered but only 84% of functions. A single shared value would either let line
coverage regress 8 points unnoticed, or fail the build on functions no matter
what. Raise them via the `COVERAGE_MIN*` repository variables as coverage
grows; never lower one to green a build.

### The mutation gate: a slice of the API a night, against the slice's own floor

**What it requires, since 2026-11-03.** `quality-gates.yml` → mutation mutates one slice of the API each night and fails when that slice scores under *its floor*: its measured score minus one percentage point, rounded down, checked in beside the files of the slice in `scripts/mutation-slices.json`. There are 24 slices since 2026-11-30 (twenty before). The slice is the day of the year (UTC) modulo 24, so the whole API is covered every 24 nights within a year (across a new year slices 1 to 5, or 6 after a leap year, run twice in a row, and the longest wait for a slice is 29 or 30 nights). A `workflow_dispatch` takes one slice, a list (`3,7`) or `all` (`mutation_slice`), ten jobs at a time. §2's 85% stays the target; the report prints it beside the floor, and it is **not met**: in the measurements of 2026-11-29 and 30, 94,475 of the 127,034 valid mutants are detected, **74.37%** (71.31% on 2026-11-02, of 67,921). 6,773 of them are mutants no test reaches, which count as survived, as they always did; scored on covered code alone it would be 78.56%. No slice is at 85 (the highest is slice 0 at 81.6%), and the floors run from 63% to 80%. The gate is a ratchet: it fails when a slice gets worse, never because the target is missed, and the target moves into reach by raising the floors as tests are written.

**Why a slice.** On 2026-10-06, the last green night, the job mutated 57 files and 7,522 mutants (1,774 tests) in 41:50 and scored 94.07%. On 2026-11-02 it was 280 files, 73,861 mutants and 7,749 tests, with `mutate` unchanged since 2026-09-13: the API had grown about tenfold in four weeks. The runner gets through about 50 mutants a minute now against about 180 then, so the whole set is half a day of it, and the 90 minutes of a job reach one part in seven. What was tried, all on the 4-vCPU runners:

| Run | What | Result |
| :--- | :--- | :--- |
| 37440931235, 2026-10-06 | the whole API in one job: 57 files, 7,522 mutants | 94.07%, 41:50 |
| 41422825454, 2026-11-02 | the nightly, red since 2026-10-07 | died in the dry run: six specs read files outside the sandbox's whitelist (fixed in the whitelist, not by leaving the specs out) |
| 41440346900 | the whole API in one job: 73,861 mutants | cancelled at 90 minutes after 10,097 mutants |
| 41454768502 | 20 slices dealt by mutant count | 22 to over 95 minutes for slices of the same size; two cancelled, one ended by a runner shutdown; scores 55–81% |
| 41470197321 | 10 slices by mutant count, `ignoreStatic` | four cancelled at 90 minutes, one more took 89 |
| 41519740264 | 40 slices by mutant count, with the timing reporter | all finished but one, 6–63 minutes; 830 minutes of mutation testing in all, on 266 files |

*The dealing of 2026-11-02.* Mutant count says nothing about time. Among the thirty dearest files the time runs from 0.3 to 8.5 seconds a mutant that has to be run; 19 files are half of all the time and 50 are three quarters; the dearest, `optimization-proxy.service.ts`, is 62 minutes on its own, `common/utils/prisma-errors.ts` 44 and `staffing/teacher-load.ts` 43. Stryker's own estimate does not help: it planned 4 seconds of test time for a file that took 162. So the slices are dealt by *measured* seconds, from the 40-slice run (the nine files of slice 14 from another run: that slice ended four times in a runner shutdown, see below), by the longest-first rule, and the dealing is checked in. One file, `optimization-proxy.service.ts`, was dealt in two line ranges (`:1-2092` and `:2093-99999`) in that dealing, because Stryker runs the mutants that lie wholly inside a range and the cut falls on a line no mutant crosses; the last range runs to the end of any file, so lines added later are mutated too. The twenty slices were 42–44 minutes each, with about a minute of setup, against the 60 that a slice may take.

**Measured again on 2026-11-29 and 30.** Between 4 and 29 November only two nights had a green mutation job. Six were cancelled at 90 minutes (the last with 893 of 5,417 mutants done), one was just under its floor, and most of the others never got past the dry run. The unit specs had grown from 284 to 607. Five things made the nights slow or their figures untrue:

- **Every related spec was loaded for every mutant.** Stryker's Jest runner (9.6.1) picks the specs by import and the tests by name, so a spec with no test that covers the mutant was loaded all the same. A Jest filter now lets through only the specs that cover it (`scripts/mutation-covering-specs.mjs`, which says what that can change in a verdict).
- **Every covering test was run after one had failed.** Stryker means a run to stop at the first failure, but Jest cannot do that when it is started from code (jest#11766). The environment `test/utils/stryker-bail-environment.cjs` skips the tests after it, and the specs whose tests took the least time in the dry run are run first (`test/utils/stryker-sequencer.cjs`). 294 mutants of six files, taken from the reports, were run as Stryker runs them with and without the environment: all 294 verdicts were the same, and the same as Stryker's (205 killed, 65 survived, 24 runtime errors). Mutants that had timed out were not among them, and the order was added after it. One kind of verdict does change: where a later spec threw in an `afterAll`, or ended the process, the mutant was a runtime error, which counts for nothing, and it is now killed, because that spec's tests and hooks are not run after the first failure. Runtime errors went from 1,294 to 1,224 between the measurements behind the dealing and run 46400044024; how many of them went that way has not been counted.
- **Tests with large inputs.** Slice 18's dry run did not finish in Stryker's five minutes. Tests whose input is large only to show that the code copes with it use a smaller one in a mutation run (`strykerSize` in `test/utils/stryker-bound.ts`, in three specs of `schedule-exchange`). With that the same 31 files got through their dry run, in 3 min 27 s. No exhaustive check and no random case was made smaller. Every statement, branch and function of the three files that runs at full size also runs at the smaller one (Istanbul over the 16 related specs), but far fewer times: the hottest statement of `csv.ts` gets 17% of its hits, and four lines of `untis-gpu.ts` under 1%. A mutant that only makes the reader slow therefore costs less and may not reach Stryker's limit. That has not been measured.
- **Memory.** A job with the second half of `optimization-proxy.service.ts` ended after six minutes: the least memory available fell from 6,985 to 688 MB in four, and a test process was killed. Each of the four test processes may now use 2,560 MB of heap (`testRunnerNodeArgs`), and the job went through with 5,196 MB left at the least. The stop at the first failure was new in that run too, so which of the two did it is not known. `optimization-proxy.service.spec.ts` keeps about 29 MB more for each time it is run in the same process; which of its tests do it has not been found. The timing reporter writes the least memory available each minute (`MEMORY`).
- **The time limit called survivors detected.** A mutant's limit is `timeoutFactor` times its covering tests' time in the dry run, plus `timeoutMS`, plus what the dry run spent besides its tests, and the last depends on which files share the slice. With Stryker's factor of 1.5, `swaps/swap-make-room.ts` in a job of its own scored 98.13% with 101 Timeouts. With 3, and the same code and tests, it scored 81.60% with 9: 62 of the 101 survived and 30 were killed, and every other mutant had the same verdict. The factor is 3 now. In the reports of the first two runs 264 mutants had ended on time and 245 on Stryker's hit limit. Twelve of the 264, in four files with expensive tests, were run again without a limit: for eleven it could be judged, and none was a survivor (six did not end, four were killed after 5 to 10 times the usual time, and one was a runtime error).

| Run | What | Result |
| :--- | :--- | :--- |
| 46274341668 | old slice 11, with the filter | 5,921 mutants run in 37:49; 81.77%, under its floor of 85 (its dealt files 87.29%, its 15 new ones 74.75%) |
| 46323975660 | the twenty old slices, with the filter | 12 slices finished, in 26 to 88 minutes, and four of them were under their floors (9, 11, 13 and 14), where the files dealt on 2026-11-02 were over it and the new ones took the score down. Slices 1, 4, 12 and 15 were cancelled at 90 minutes (only 4 left its report); 2, 5 and 16 lost their runner; 18 stopped in its dry run |
| 46341924395 | 14 jobs: what was missing, and the files `main` had changed | 11 reports; two cancelled at 90 minutes; one out of memory (above) |
| 46375162650 | 4 jobs: the nine files still missing, with the memory limit and the stop at the first failure | all four finished; `swap-make-room.ts` at 98.13%, not used |
| 46385508003 | 2 jobs, also with `timeoutFactor` 3 | both finished; `swap-make-room.ts` at 81.60%, 75 minutes of mutation testing |
| 46400044024 | all 24 slices of the new dealing, with everything above and the order of the specs | all green, in 23 to 60 minutes of Stryker's time, the longest job 61 (below) |

Why slices 2, 5 and 16 lost their runner is not shown: 2 and 5 left no log, and slice 16's has no memory lines. Slice 2 held the second half of `optimization-proxy.service.ts`, which is what ran out of memory in the next run. `calendar/lesson-judge.ts`, which slice 16 was on, finished in a job of its own with 270 MB of memory left at the least, so memory is a likely cause for slice 16 too. The file had changed in between. Nothing is known of slice 5.

**The nights of December 2026, and a dealing that has grown old.** The slices were dealt at about 55 minutes each. From 18 to 25 December the same dealing gave three green nights in eight:

| Night | Slice | Dry run | What happened |
| :--- | ---: | ---: | :--- |
| 18 | 16 | 2 min 9 s | green, 67 minutes |
| 19 | 17 | 4 min 32 s | cancelled at 90 minutes, 4,594 of 5,674 mutants done |
| 20 | 18 | 2 min 40 s | cancelled at 90 minutes, 7,083 of 7,246 done |
| 21 | 19 | 1 min 44 s | green, 73 minutes |
| 22 | 20 | 4 min 8 s | green, 74 minutes |
| 23 | 21 | 3 min 30 s | cancelled at 90 minutes, 2,752 of 6,934 mutants done (47 % of the work by Stryker's own estimate) |
| 24 | 22 | 3 min 20 s | cancelled at 90 minutes, 4,221 of 7,471 mutants done (74 % of the work by Stryker's own estimate) |
| 25 | 23 | over 5 min | stopped in the dry run: Stryker's default limit is 5 minutes |

Since the dealing 61 files are new, and the unit specs have grown by some 35,000 lines. The job's limit is now 120 minutes and the dry run's 15 (`dryRunTimeoutMinutes`). Slices 10 and 14 were cancelled at 90 too, on the 12th and the 16th. The growth is not all of it: from 1 to 7 December a night took 0.8 to 1.2 times what its slice took on 30 November (run 46400044024, 23 to 60 minutes), and from 8 December 1.5 times or more, in most runs with the later mutants much slower than the earlier ones. Jest 30 came in between those two nights (13e777c07), and together with Node 22 it is the likely cause: shown on three files (below), not on a whole night. By their progress on Node 22 the new limit should let slices 14, 17 and 18 finish, and slices 10, 21 and 22 not; slice 23 is not measured. Whether a new dealing is needed is for the first nights on Node 24 to say. It is made from a measurement of every file, for which a slice has to finish: deal into more and smaller slices for the measurement first.

**Slice 1 on 2026-12-27, and the first nights on Node 24.** The job of slice 0 took 39 minutes on 26 December and that of slice 2 25 on the 28th, where the dealing has 75 and 57 minutes of mutation testing for them, so most of the growth above went with Node 22. Slice 1 still took 108 minutes of mutation testing: `teacher-handover.service.ts`, new since the dealing and placed by the rule for new files, took 78 of them, much of it in sweeps that ask the service about every day of a school year, run again for every mutant they cover. The slice also scored 74.97% under its floor of 75. In a mutation run the sweeps now take every sixth day, and the days around those where the fixtures' dates begin and end (`strykerSize`; an ordinary run asks every day), and they stand last in their file. With new tests for `ss12000-source.service.ts` (303 of its mutants had no test), `lay-room.ts` and `csv-writer.ts`, 370 mutants that the night left undetected were detected when put into the source one at a time, which puts the slice at 80.5% if no other verdict changes. That is not a Stryker run, and whether some mutant was detected only by a day the sweeps no longer ask is not known. No new dealing was made: `--deal` needs a measurement of every file on one tree. By 28 December only slices 0, 1 and 2 had run on Node 24: on their last night on Node 22, 21 and 22 were cancelled and 23 timed out in its dry run, which had five minutes then.

**Jest 30 on Node before 24 gets slower with every spec file a process runs.** `jest-circus` 30.5.2 makes an `AsyncLocalStorage` for each spec file and never disables it. Before Node 24 every one of them stays registered, and every promise made after it goes through them all: 0.1 µs a promise with none, 559 µs with 5,000. A Stryker runner serves thousands of spec files in one process, and so does the API job's `jest --coverage --runInBand`, whose median went from 718 seconds in the 30 runs before jest 30 to 1,113 in the 54 after. The suite grew in that time too, so the pair of commits with the same 21,609 tests says more: 625 to 933. Node 24 keeps no such list. Shown on three files (348 mutants, one runner, Node 24.16.0, Node 22 imitated with `--no-async-context-frame`, a Mac with other work on it):

| | Jest 30 as on Node 22 | Jest 30 on Node 24 | Jest 29 as on Node 22 |
| :--- | ---: | ---: | ---: |
| all three files | 243 s | 116 s | 90 s |
| the last file run | 85 s | 32 s | 16 s |

The verdicts are the same for all 348 in every run, and with the one missing `disable()` put into `jest-circus` the growth is gone on the old way too. Jest has the fix (jestjs/jest#16553) in no release yet. This is why CI, the nightly gates and the API's image run Node 24 since W4, ahead of the end of Node 22 (2027-04-30). Not shown: a whole night on Node 24, which the first one will.

**Node 24 has a leak of its own, and a flag against it.** V8 keeps the module graph of every spec file a process has run until memory runs short (nodejs/node#66490, open; Node 22 does not have it). `--retain-maps-for-n-gc=0` turns that off. `npm run test:cov` and Stryker's processes (`testRunnerNodeArgs`) run with it. Measured on 175 spec files in one process (Node 24.16.0, one run of each, a Mac with other work on it, so the seconds are rough): the heap ended at 1,365 MB with coverage and 619 with the flag, in 155 and 130 seconds; without coverage at 896 and 328 MB, in 80 and 53 seconds. When Node 24 has the fix, the flag can go.

**What the score leaves out.** Three things, and they are in every floor:

- **Generated code**: `src/**/*.generated.ts` is not mutated. It is one file today, `integration/ss12000-v2/s1-provider.generated.ts`, S1's schemas and parameters as a data module, 3,225 of the 73,861 mutants; a mutant there changes what the generator wrote, not anything a test of the gateway answers for.
- **Static mutants** (`ignoreStatic`): mutants in code that runs when a module loads (a top-level constant, a lookup table) cannot be pointed at one test, so Stryker would run the whole suite for each. In the 20-slice run Stryker warned, for 18 of the 20 slices, that they were 1–12% of the slice's mutants and, by its own estimate, 42–94% of its test time; they are not run, and count neither as detected nor as undetected. The estimate is Stryker's and the saving was not isolated (the runs that differ in it differ in their slices too); what is given up is the constants and tables no test is pointed at. 2,419 of the 70,636 mutants (3.4%) are ignored this way. It does not flatter the score: on the seven slices of the 20-slice run that finished before the option, the static mutants that were valid were detected at 76.9% against 66.6% for the rest, so leaving them out lowers a slice's score by 0.1–0.6 points.
- **What counts**: as Stryker counts it, detected = killed or timed out, undetected = survived or not covered by any test (such a mutant takes no time to decide), and mutants that are ignored or do not compile count in neither.

**The slices, dealt on 2026-11-30.** Each of the 541 files is taken from one measurement that ran all its mutants (`optimization-proxy.service.ts` from two, one for each half): 411 files or halves from run 46323975660, 120 from 46341924395, 8 from 46375162650 and 3 from 46385508003. A time that was cut off is never taken for a file's time, and a file changed on `main` after its measurement was measured again. 531 of the files have mutants. The minutes are the mutation phase, most of them measured before the stop at the first failure and all of them before the order of the specs, so the nights should be shorter. Slice 0 is one file, `swap-make-room.ts`. Nearly all of it is one function, so it cannot be dealt in line ranges, and its dear tests hold the answer to an exhaustive check. It took 75 minutes when it was measured and 39 in run 46400044024. Most of the figures were measured with a factor of 1.5 in the time limit, and run 46400044024 measured them all again with 3.

"Old floors come to" is the mean of the floors that the slice's files had in the dealing of 2026-11-02, by the valid mutants they have now. No slice has a lower floor than that. The smallest margin is 0.03. A new file has no old floor and does not count there, but it counts in the slice's score.

| Slice | Files | Of them new | Mutants | Measured | Floor | Old floors come to | Minutes | Dearest files |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| 0 | 1 | 1 | 377 | 81.6 % | 80 % | none | 75 | swaps/swap-make-room.ts (75 min) |
| 1 | 11 | 5 | 4663 | 76.62 % | 75 % | 74.72 | 56 | optimization/optimization-proxy.service.ts (54 min), attendance/attendance.service.ts (1 min) |
| 2 | 18 | 8 | 6722 | 64.02 % | 63 % | 62.12 | 57 | calendar/master-lessons.service.ts (46 min), crisis/crisis.service.ts (3 min) |
| 3 | 19 | 10 | 3661 | 72.4 % | 71 % | 70.97 | 56 | swaps/swap-context.ts (43 min), optimization/other-school-holds.ts (2 min) |
| 4 | 21 | 9 | 5355 | 71.6 % | 70 % | 67.84 | 55 | optimization/staffing-proposal.service.ts (40 min), staffing/employment-periods.ts (3 min) |
| 5 | 23 | 11 | 6450 | 76.76 % | 75 % | 74.02 | 55 | schedule-exchange/untis-gpu.ts (31 min), optimization/staffing-search.service.ts (6 min) |
| 6 | 22 | 11 | 3861 | 75.5 % | 74 % | 71.83 | 55 | swaps/swap-units.ts (30 min), swaps/swap-rooms.ts (6 min) |
| 7 | 22 | 11 | 6288 | 67.07 % | 66 % | 64.21 | 53 | schedule-exchange/lesson-table.ts (30 min), calendar/possible-times.service.ts (6 min) |
| 8 | 22 | 7 | 8137 | 73.07 % | 72 % | 71.62 | 53 | schedule-exchange/asc-xml.ts (30 min), optimization/candidate-basis.ts (6 min) |
| 9 | 51 | 35 | 7420 | 75.65 % | 74 % | 73.56 | 56 | common/utils/prisma-errors.ts (28 min), optimization/placed-lessons.ts (6 min) |
| 10 | 23 | 10 | 6168 | 70.37 % | 69 % | 63.63 | 54 | schedule-exchange/xlsx.ts (27 min), staffing/assignment-scope.ts (7 min) |
| 11 | 23 | 9 | 5909 | 75.33 % | 74 % | 70.99 | 55 | calendar/publish-days.ts (24 min), integration/ss12000-v2/ss12000-v2.service.ts (8 min) |
| 12 | 23 | 9 | 4169 | 80.21 % | 79 % | 78.10 | 55 | staffing/teacher-load.ts (20 min), schedule-exchange/exchange.service.ts (9 min) |
| 13 | 23 | 10 | 5721 | 74.18 % | 73 % | 71.16 | 53 | swaps/swaps.service.ts (20 min), common/replacing-groups.ts (9 min) |
| 14 | 23 | 12 | 6233 | 78.35 % | 77 % | 70.89 | 55 | common/timplan-planned.ts (19 min), year-rollover/projected-rosters.ts (9 min) |
| 15 | 24 | 15 | 6934 | 75.04 % | 74 % | 73.97 | 55 | notifications/notification-delivery.service.ts (18 min), schedule-exchange/exchange-plan.ts (9 min) |
| 16 | 24 | 12 | 4541 | 77.18 % | 76 % | 66.91 | 55 | schedule-exchange/xml.ts (16 min), calendar/possible-times.ts (10 min) |
| 17 | 23 | 9 | 6336 | 76.29 % | 75 % | 74.93 | 56 | common/teacher-day.ts (16 min), swaps/swap-search.ts (10 min) |
| 18 | 24 | 12 | 7255 | 74.84 % | 73 % | 68.66 | 55 | calendar/mass-edit-plan.ts (15 min), import/import.service.ts (10 min) |
| 19 | 24 | 10 | 5363 | 74.58 % | 73 % | 67.38 | 55 | swaps/swap-gaps.ts (14 min), schedule-exchange/file-safety.ts (10 min) |
| 20 | 25 | 12 | 6721 | 70.13 % | 69 % | 68.33 | 57 | swaps/swap-soft.ts (13 min), common/lesson-lengths.ts (11 min) |
| 21 | 24 | 16 | 5430 | 79.02 % | 78 % | 68.31 | 55 | optimization/year-periods.ts (12 min), calendar/lesson-judge.ts (11 min) |
| 22 | 24 | 9 | 6119 | 79.77 % | 78 % | 72.49 | 55 | optimization/room-eligibility.ts (12 min), year-rollover/rollover-plan.ts (11 min) |
| 23 | 24 | 15 | 5684 | 75.98 % | 74 % | 66.54 | 55 | staffing/teaching-weeks.ts (12 min), calendar/lesson-weeks.ts (11 min) |

**The check of the dealing, run 46400044024 (2026-11-30).** All 24 slices were run on the commit before the last merge of `main` (`6db0917b5`), with the factor of 3, the stop, the order and the memory limit. The floor each slice's score gives is the one it has, and none is under what the old floors of its files come to. The files of 2026-11-02 are over their old floors in all twenty old slices (by 0.96 at the least, slice 13). 94,601 of 127,161 valid mutants are detected, **74.39%**, and 94,544 of 127,104 without `database/round-trip.ts`, which was new and in no slice's dealing. The figures are from the job logs.

| Slice | Score | Floor | Minutes |
| ---: | ---: | ---: | ---: |
| 0 | 81.60 % | 80 % | 39 |
| 1 | 76.62 % | 75 % | 60 |
| 2 | 64.03 % | 63 % | 35 |
| 3 | 72.40 % | 71 % | 28 |
| 4 | 71.61 % | 70 % | 34 |
| 5 | 76.76 % | 75 % | 38 |
| 6 | 75.53 % | 74 % | 23 |
| 7 | 67.05 % | 66 % | 27 |
| 8 | 73.27 % | 72 % | 30 |
| 9 | 75.80 % | 74 % | 58 |
| 10 | 70.37 % | 69 % | 29 |
| 11 | 75.39 % | 74 % | 40 |
| 12 | 80.24 % | 79 % | 43 |
| 13 | 74.17 % | 73 % | 37 |
| 14 | 78.35 % | 77 % | 25 |
| 15 | 75.02 % | 74 % | 31 |
| 16 | 77.17 % | 76 % | 35 |
| 17 | 76.28 % | 75 % | 34 |
| 18 | 74.84 % | 73 % | 27 |
| 19 | 74.56 % | 73 % | 30 |
| 20 | 70.18 % | 69 % | 30 |
| 21 | 79.04 % | 78 % | 46 |
| 22 | 79.77 % | 78 % | 33 |
| 23 | 75.98 % | 74 % | 29 |

- **The time limit.** The Timeouts of the dealt files fell from 702 to 371, and the survivors went from 25,786 to 25,787, net; `round-trip.ts` has one Timeout more. The logs give the number for each file, but not whether Stryker counted a loop (its hit limit) or the time ran out. If all the Timeouts left were survivors, the new floors of slices 0, 2, 5, 7, 12, 15, 16, 17, 20 and 21 would be lower, and 23 of the 24 slices would still be at or above their floors (by 0.28 at the least, slice 15). Slice 0 would score 79.20%, under its floor of 80. Run 46385508003's report of the same file, with the same tests and the same number of each verdict, has its nine Timeouts: seven on the hit limit, which are loops, and two on line 283 that ended on time. If both of those were survivors the score would be 81.07%, and the floor still 80. A false Timeout makes a floor too high, and so can make a night red; it does not let a worse night through than the floor says.
- **Processes that ended.** In slices 6, 11, 16 and 17 a test process ended with code 1 366 times, most of them with stacks through `integration/ss12000-v2`. `ss12000-v2.contract.spec.ts` started eleven calls at once and awaited them one by one, and a rejection nobody had handled ended the process. Stryker tries the mutant again, and one that ends every try is a runtime error, which counts for nothing. The spec now starts each call where it is awaited, and `src/stryker-started-promises.spec.ts` looks for the shape in every spec. The mutants it hid are measured the next time those slices are run. In seven other slices a process ended once, on a timer in `jobs/job-runner.ts` whose job had no `tick`. One in slice 14 reached the memory limit and was started again.
- **Memory.** The least available was 1,551 MB in slice 23 and 1,830 MB in slice 18, and at least 4,131 MB in the others.
- **After that run** `main` changed 16 of the dealt files (in slices 1, 2, 3, 5, 6, 7, 8, 12, 13, 14, 15, 16 and 20) and added three that are mutated, `calendar/materialise-refusals.ts`, `calendar/materialise-writes.ts` and `optimization/regeneration-write-budget.ts`. Those, with `round-trip.ts`, are placed by the rule for new files below. No floor was changed for them.

**The floors that were there before.** For each of the twenty slices of 2026-11-02: its floor, its score then, and the score now of the files it had. None of them is under its floor. `optimization-proxy.service.ts` was dealt in two parts, in slices 2 and 6, and is measured whole in both rows.

| Old slice | Files | Floor | Then | Now | Over its floor by |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 1 | 78 % | 79.95 % | 80.57 % | 2.57 |
| 1 | 1 | 88 % | 89.26 % | 89.27 % | 1.27 |
| 2 | 9 | 79 % | 80.06 % | 80.24 % | 1.24 |
| 3 | 14 | 64 % | 65.63 % | 69.83 % | 5.83 |
| 4 | 13 | 59 % | 60.31 % | 61.18 % | 2.18 |
| 5 | 13 | 79 % | 80.16 % | 80.64 % | 1.64 |
| 6 | 15 | 72 % | 73.59 % | 77.56 % | 5.56 |
| 7 | 15 | 61 % | 62.27 % | 62.92 % | 1.92 |
| 8 | 14 | 74 % | 75.61 % | 76.01 % | 2.01 |
| 9 | 16 | 80 % | 81.05 % | 82.62 % | 2.62 |
| 10 | 16 | 65 % | 66.44 % | 67.81 % | 2.81 |
| 11 | 16 | 85 % | 86.39 % | 87.29 % | 2.29 |
| 12 | 25 | 60 % | 61.21 % | 65.69 % | 5.69 |
| 13 | 16 | 75 % | 76.27 % | 75.90 % | 0.90 |
| 14 | 16 | 75 % | 76.4 % | 78.51 % | 3.51 |
| 15 | 16 | 75 % | 76.56 % | 77.09 % | 2.09 |
| 16 | 16 | 66 % | 67.06 % | 74.69 % | 8.69 |
| 17 | 16 | 70 % | 71.64 % | 71.92 % | 1.92 |
| 18 | 16 | 70 % | 71.57 % | 73.06 % | 3.06 |
| 19 | 16 | 70 % | 71.1 % | 73.26 % | 3.26 |

**Raising a floor.** When the tests of a slice's files improve, run that slice (`mutation_slice=N`), download the artifact `mutation-report-slice-N`, unpack it, and run `node scripts/mutation-slice.mjs --remeasure <unpacked>/slice-N`. It replaces the slice's figures in `scripts/mutation-slices.json` with the run's and sets the floor to floor(score − 1), and it changes nothing else; commit that on its own, saying which tests earned it. A floor is not raised by editing the number: the sums beside it are held against it by a unit test.

**Lowering a floor.** `--remeasure` refuses a floor lower than the slice has. `--lower` says it is meant, and the commit that does it says why (a file removed, a rule deliberately dropped); a slice that fell under its floor because tests were lost is a failure to fix, not a floor to move. `--deal` has the same rule for a whole dealing: the files change places until no slice has a lower floor than the old floors of its files come to, without making a slice more than a twentieth longer than it, or the longest slice that several files share, is when dealt by time alone. Where that cannot be done it is refused and nothing is written, unless `--lower` says it is meant. A file that has fallen under its old floor is to get tests.

**A slice whose files change.** A slice that is dealt other files gets a new floor only after it has been measured: `--remeasure` refuses a run of other files than the slice's, and `--deal --of N --split file=parts@mutation.json <file-times.json of every slice of a run>` makes a new dealing, with new floors, from measurements of all the files, each measured once and to the end (a file that was run in line ranges: all its parts). Keep each `file-times.json` beside its `slice.json`: together they say which lines were run and which files have no mutants, so Stryker need not be installed. `slice.json` also says which version of each file was mutated (the SHA-256 of its text) and with which settings: what `stryker.conf.json` has except comments, thresholds, reports and lists of files. `--deal` refuses a measurement of another version of a file than the one here (also one with no mutant, or that is gone), one made with other settings, and one that does not say, as all before this rule; `--split` refuses a report of other code. No flag goes past it: measure the files again, or make the dealing in the tree they were measured in and merge `main` afterwards. It sees only the files that were mutated and those settings: not the specs, nor any other file they run (controllers, modules, DTOs, the files of other slices), nor the runner's own files (`jest.mutation.config.js`, `jest.base.js`, `tsconfig*.json` and `test/utils/stryker-*.cjs`), nor `package-lock.json`, nor the versions of Node, npm or Stryker, nor `ignorePatterns`, which decides which specs can load; and `--remeasure` does not ask it. Re-deal when the job warns that a slice took over 60 minutes of mutation testing, a few files have grown enough to cost more than a slice may, or when the floors have drifted so far up that nobody trusts the old balance.

**A new file, a file that is gone.** A file in `mutate` that the dealing does not know goes to the slice with the least seconds so far (files placed in name order, mutants times the dealing's median seconds a mutant, a tie to the lower slice); the report says which file went to which slice and that the floor was measured without it. A new file the tests do not reach is therefore what takes its slice under the floor: add tests, or measure the slice again. A file in the dealing that no longer exists is skipped and named.

**A cut a mutant crosses.** Since 2026-11-30 no file is dealt in line ranges; what follows was written for `optimization-proxy.service.ts`, which was dealt in two, and holds for the next file that is. A mutant that starts above the cut and ends below it is wholly inside neither: no slice would run it, and nothing in a score would show that it was lost. The cut is made at a line no mutant crosses, but the lines move when the file is edited, and this file is edited nearly every day (59 commits since 1 September, 20 since 24 October, and 31 of 202 unmerged branches touch it). In the file as it is, 72 % of the lines are inside some mutant, because a long method is one block mutant from its first line to its last. So the line in `scripts/mutation-slices.json` is only a **hint**, and nobody renames it by hand. A slice that holds a part of such a file asks Stryker's instrumenter for the file's mutants, whole and part by part, and runs the parts as they are tonight: a cut that no mutant crosses stays where the dealing has it, and one that a mutant crosses is moved to the nearest line none does, the lower of two equally near, between the two parts it divides. The log, `slice.json` and the summary say which cut moved, to where, and how many mutants changed part; `Stryker` is given `src/…:1-55` and `src/…:56-99999` for `:1-2092` and `:2093-99999`, and the dealing is as it was. `node scripts/mutation-slice.mjs --check-ranges` does the same for every such file and prints where each cut is, for use after editing one.

*When it is red.* Only where the parts cannot be run, and only for a slice that holds a part of the file (a slice with none of it does not ask, and is never made red by it): (1) no line between the two parts is free of the mutants that cross it; (2) the move hands more mutants to the other part than a tenth of the smaller part's dealt mutants (84 for the 848 of the smaller part of this file): a larger move means the dealing is out of date and `--deal` is the answer. The tenth is the share the 90 % guard below lets a slice lose, but counted on the part, and so stricter than that guard, which counts on the whole slice (223 mutants for slice 2, 511 for slice 6) and would let the same move through: a move shifts mutants between the two parts of one file, and 84 of the smaller part is the change in its score that wants a new measurement; (3) the keys leave a gap, overlap or stop short, so that a mutant is in no part or in two. Every mutant is followed to the ranges that hold it, with Stryker's own count of what each runs, so that one lost and one run twice do not make the totals agree. *Why a tenth.* A part's score moves by about the handed mutants' share of the part times the scores' difference; the two parts of this file are 833 and 1,421 valid mutants at 77.3 and 84.4 %, so a move of 84 changes the smaller by about 0.7 points, within the point under each measured score that is there for moved lines. That is the order of the effect and not a bound: the moved mutants are one stretch of code, whose score can differ more from its part's than the parts' averages do. *What the file's history says.* In the 30 steps between the 31 versions of the file since 18 October (2,416 to 4,679 lines), each taken as one edit to a freshly made dealing, the cut had to move in 15 and the move handed over 0 to 37 mutants, except the 274 of the one edit of +937 lines, which is red; with the dealing made once at the first of them and never again, the parts drift apart, and the 9 versions in which the move would hand over more than 84 are the same 9 in which the smaller part has already lost more than a tenth (a result of taking the parts' dealt figures, 848 and 1,425, for every old version; against the first version's own parts, 834 and 241, with a limit of 24, 15 of the 31 would be red). What it costs is the same as before: a drift of the file relative to the hint is the dealing getting old, and `--deal` makes it new. A check that needs no hand-renamed key and no conflict between branches is what the moving cut buys; the Stryker the check needs is the one `npm run test:mutation` installs at pinned versions, which is where it runs. *The two parts run on different nights.* The guarantee that every mutant of the file is in exactly one range holds for the file of one night. The parts are in different slices (here slices 6 and 2, four nights apart) and each runs against the file as it is that night, so code that moves across the cut between the two nights is run by neither or by both of them for that round: a few mutants for an ordinary edit, 162 of 2,280 (7 %) in a synthetic edit of 400 lines above the cut. It was so before the moving cut, with the cut a fixed line, and in the file's history it has not happened: 0 missed and 0 doubled of 42,426 stable mutants over 25 pairs of nights four days apart.

**What a red night is.** A runner that is lost ("lost communication with the server", or "The operation was canceled" long before 120 minutes) may have run out of memory: where the log is kept, its last `MEMORY` lines say. A slice that takes more than 60 minutes of mutation testing is warned about, and not red. A job that meets its time limit is `cancelled` and not failed, and a night with nothing worse ended as `cancelled` too, which a watch for failed runs misses: seven from 11 to 30 November 2026, each with the mutation job cut at 90 minutes, its limit until 2026-12-25. The job `interrupted` ("A job was cut short") starts if any other job was cancelled, names it and fails, so the run is red. Otherwise the job says which: *under its floor* (the summary names the weakest files; the tests got worse, or a new file in the slice is not covered); *the runner has received a shutdown signal* (not a score: run it again; it ended 3 of the 70 jobs of the three slice runs, at random, and slice 14 four times at one mutant, below); *no report* (Stryker did not finish; the log has its progress. If the list of covering specs does not agree with Stryker's plan, the reporter ends the run before the first mutant and says for which mutants it is wrong; it is right for all the 112,879 mutants in the lists of the same 31 jobs). The script itself turns more nights red, each with exit 1 and a `Slice N: …` line in the log and the summary, because Stryker lets them through with 0 or with a figure that means nothing: *the report holds no valid mutant* (every mutant Ignored or errored, a score of n/a; the log says why nothing ran, usually a `mutate` pattern or a line range that matches nothing); *N survivors were not run with all the tests that cover them* (the report has fewer tests run than cover the mutant, so the verdict and the score cannot be trusted, and `--remeasure` refuses the run. None of the 23,414 survivors in the 31 reports of 29 and 30 November had fewer. Look for a mistake in the list of covering specs or in the filter); *has no file to mutate* (every file of the slice's dealing is gone: make a new dealing with `--deal`); and *only X of the slice's Y mutants were in the report* (fewer than 90 % of the mutants the dealing gave the slice, with any new files placed in it). The last is not a failed run: Stryker finished and the score is true, but code has been removed from a file in the slice, so the floor was measured over more mutants than are left, and a run over fewer is not comparable with it. It stays red every time the slice comes round until the slice is counted again: download the red run's artifact `mutation-report-slice-N` (it is uploaded on a red night too) and run `node scripts/mutation-slice.mjs --remeasure <unpacked>/slice-N` on it, which sets the slice's mutant count and a floor from that run, and commit the result with the change that removed the code. `--remeasure` refuses a floor lower than the slice has, so if the removed code was what held the score up, `--lower` says that is meant, as under *Lowering a floor*. A shrink of less than 10 % does not turn the night red; the slice is counted again the next time its floor is raised. Three more nights are red for reasons the script keeps to itself: *the score is under the slice's floor, whatever Stryker's own exit code says* (the script compares the report's score with the floor too and does not leave the comparison to Stryker's `thresholds.break`, so a Stryker that reads the threshold otherwise, or dies after it wrote the report, cannot let a slice under its floor through); *Stryker was stopped by a signal after it wrote its report* (the run is not taken as finished, whatever the report says); and *the line ranges of a file it holds cannot be run as dealt* (above).

**A mutant that kills the runner.** Slice 14 of the 40-slice run ended four times with "The runner has received a shutdown signal", at the same point (mutant 916 of 1,687), whatever was done to Stryker's processes: a lower priority (`nice`) and a 3 GB cap on Node's heap changed nothing. Bisecting by line range on CI (`mutate: file:from-to`, a throwaway workflow) narrowed it to the 14 mutants wholly inside lines 201–215 of `src/notifications/notification-delivery.service.ts`, and there the job died with a 60-second time limit for a mutant, with one worker, with a 1 GB heap and with two workers, and went through in about a minute with a limit of 8 and of 3 seconds (run 41554633962). `timeoutMS` is therefore 10 seconds.

The mechanism was found afterwards, by running the mutants against that file's own digest test on a laptop. `if (notice.userId !== target.user_id) continue;` is on line 213, and turned into `if (false) continue;` (or `===`) it makes `push()` build a message for every pair of recipient and notice: 1,203 × 1,203, about 1.45 million messages with their formatted text, in the test of a whole-school digest. That was 3,352 MiB after 5 seconds and 7,089 MiB after 10, outside V8's heap limit, which is why the heap caps did nothing; no network is reached, the transport is mocked. With four workers and two such mutants side by side, a 16 GB runner does not hold them. So `timeoutMS` is a memory guard more than a time limit: it has to end the process before the memory is gone, and a faster CPU allocates more in the same ten seconds. A Timeout counts as detected, so the shorter limit can raise a score and not lower it; of the 70,636 mutants 155 timed out at 60 seconds. Only slices 0, 2, 11 and 15 and the nine files of slice 14 of that dealing were run at 10 seconds before November 2026's nights (slice 11, run 41567860495: 86.39 %, floor 85, reproducing the measured score). Everything behind the dealing of 2026-11-30 was measured at 10 seconds.

**The square is out of the code (2026-11-03).** It was real, though cheap in the size of a school: `push()` compared every device row of a group with every notice of the group, targets × notices comparisons before it built a message, and kept a group by copying its array once for each notice. Timed on the same digest with two devices a person, the old and the new `push()`: 1,800 people 322 ms against 278, 5,000 1.5 s against 0.9 s, 10,000 3.8 s against 1.8 s, 20,000 13.8 s against 3.4 s (a loaded laptop: the trend, not the figures). Now a group's notices are indexed by person once and a device is given its owner's, and the group is built by pushing. The behaviour is the same: the old and the new service gave identical messages, identical questions to the database and identical settled tickets on 400 random batches (14,576 messages: several devices a person, rows nobody asked for, a person with a digest and its reversal in one group, both languages, tickets in error), and the same spec passes against both. The mutant on the old line 213 does not exist any more. What remains of lines 201–215 was run on the new code, by Stryker with one worker: the 34 mutants wholly inside lines 186–232 take 130 s and the process group never passes 1,556 MiB with a limit of 10 seconds (the old mutant was past 1,400 MiB after four seconds and still growing), and with a limit of 60 seconds the same 34 give the same statuses (30 killed, 1 timed out, 2 survived, 1 not covered) in 141 s at 1,427 MiB at most. The one Timeout is a mutant that loops, `at -= RECIPIENT_CHUNK`, which is no danger to the runner. The whole file: 216 mutants, 89.35 % (the dealing has 214 and 89.25 %), 413 s with four workers, the group at 3,240 MiB at most, which is four workers' own weight.

*Can `timeoutMS` go back to 60 seconds?* For this file's sake, yes: nothing in it needs the guard any more. It is left at 10 seconds. A raise makes every night longer (155 timeouts at 60 seconds are about 130 minutes of worker time over the API, a minute or two of a slice's wall time with four workers) and gains no score, since a Timeout is detected either way; the floors were measured at 60 and reproduced at 10 in four slices, with 0 of 6,917 mutants changing status; and a mutant that loops allocates until the limit ends it, so a limit is wanted whatever its value. Raise it only with a reason, and then measure the slices again.

**Final runs of the dealing of 2026-11-02.** Slices 0, 2 and 15 of that dealing went through the real nightly workflow on the pull request's branch (`mutation_slice=0,2,15`, run 41557289392). All three passed against their floors and reproduced the measured scores to the hundredth:

| Slice | Held | Score | Floor | Mutation phase | Whole job |
| ---: | :--- | ---: | ---: | ---: | ---: |
| 0 | `prisma-errors.ts` alone, the dearest slice | 79.95% | 78% | 34:31 | 35.1 min |
| 2 | the second range of `optimization-proxy.service.ts` (`:2093-99999`) and eight files | 79.78% | 78% | 40:18 | 40.8 min |
| 15 | `notification-delivery.service.ts`, the file that killed the runner, and fifteen files | 76.56% | 75% | 34:34 | 35.2 min |

Each took less than the 42–44 minutes the dealing says; the dealing was measured with a limit of 60 seconds for a mutant, now 10, and on whatever CPU those runners drew, and which of the two accounts for the difference is not established. Slice 2 shows that a line-range part runs in the real flow, slice 15 that the runner survives the mutants that killed it. The same run's latency job passed (floor 449 req/s on an EPYC 7763, reads at 0.904 and 0.914 of it).

**The weakest files, for the tests that raise the floors.** Of the 127,034 valid mutants, 32,559 are undetected (25,786 survived and 6,773 reached by no test). A run's `summary.md` ranks the slice's files, weakest first. The files with the most undetected mutants in the measurements of 2026-11-29 and 30 are `integration/ss12000-sync/ss12000-sync.service.ts` (699 of 848, 466 of them reached by no test), `integration/ss12000-v2/ss12000-v2.service.ts` (649 of 2,193), `optimization/optimization-proxy.service.ts` (605 of 3,374), `integration/ss12000-sync/diff.ts` (594 of 2,028), `calendar/master-lessons.service.ts` (573 of 2,806) and `crisis/crisis.service.ts` (553 of 1,052). None of the 519 mutants of `publication/public-links.service.ts` but 38 is detected, and the other 481 are reached by no test.

### Mutation score is measured only over files that have tests

**History: this section describes 2026-08, when five files had tests; the next section is the gate as it stands.** Per file, mutating production sources only:

| File | Score | Survived |
| :--- | :--- | :--- |
| `common/utils/prisma-errors.ts` | 90.91% | 2 |
| `health/health.controller.ts` | 90.91% | 1 |
| `common/utils/request-context.ts` | 83.33% | 1 |
| `common/utils/time.ts` | 81.33% | 13 |
| `room-bookings/room-bookings.service.ts` | **54.55%** | 80 |

The aggregate above covers **only these five files**. A whole-project run would
score far lower, because ~85 source files have no tests for a mutant to fail.

`room-bookings.service.ts` is the interesting result: 43 tests give it high line
coverage but kill barely half its mutants. High coverage with weak assertions is
precisely what mutation testing exists to expose — the fix is stronger
assertions on the existing tests, not more of them.

Not every survivor is a test gap. In `time.ts`, mutating `get('second')` to
`get("")` survives because the timezone offset it feeds is whole minutes, so the
seconds term cannot change the result — an equivalent mutant. Triage survivors
before writing tests to chase them.

**Web now has a Vitest + Testing Library harness** (`web/vitest.config.ts`):
367 tests across 34 files, 87.07% lines / 85.33% statements / 83.28% functions /
79.87% branches over `lib/`, `components/`, `utils/` and `i18n/` (14,505 tests in
659 files and 96.4% / 95.52% / 93.96% / 90.77% on 2026-11-25). App-router
routes (`app/**`) are excluded from unit coverage deliberately — they are server
components exercised end-to-end by the Playwright suites, and counting them here
would dilute the number with lines no unit test can honestly execute. Floors are
ratcheted in `vitest.config.ts` (87/85/83/79), raised via the
`WEB_COVERAGE_MIN*` repository variables. The remaining gap to 95% is mostly
`lib/queries.ts` pass-through hooks that are mechanically identical to covered
representatives, plus `lib/auth.ts` and the Supabase middleware (server-side
modules, now testable via the `server-only` alias stub). This pass also pinned
**5 suspected front-end bugs** — unfolded ICS content lines, a missing .catch on
keyboard undo/redo, a confirm dialog dismissible mid-mutation via Escape, a
lane-field leak in timetable click callbacks, and double-counted GROUP conflict
hits.

## Frontend performance

| Metric | Target | Measured | Status |
| :--- | :--- | :--- | :--- |
| Route-own JS, admin tier | ≤ 190KB | **183.3KB** (`/admin/timetable`; 182.9KB for `/admin/people`; 2026-12-15; both were 182.8KB on 2026-12-14, 183.9KB for `/admin/people` and 182.3KB for `/admin/timetable` on 2026-12-12, 189.3KB for `/admin/timetable` before #714; 182.9KB on 2026-11-25, 177.8KB on 2026-08) | ✓ |
| Route-own JS, core tier | ≤ 170KB | **158.5KB** (`/teacher/klass-schema`; 158.4KB on 2026-12-14, 159.6KB for `/teacher/klassbok` on 2026-12-12, 159.4KB before #714, 158.9KB for `/teacher` on 2026-11-25, 164.4KB) | ✓ |
| Route-own JS, auth tier | ≤ 110KB | **10.6KB** (`/login`; 96.6KB) | ✓ |
| Route-own JS, system tier | ≤ 50KB | **21.6KB** (22.1KB) | ✓ |
| Route-own JS, public tier (Schemavisaren) | ≤ 6KB | **3.5KB** | ✓ |
| Route-own JS, other tier | ≤ 170KB | **146.2KB** (`/notifications`; 146.1KB on 2026-12-14, 147.2KB on 2026-12-12, 147.1KB before #714, 150.0KB for `/calendar-feed` on 2026-11-25) | ✓ |
| Shared framework runtime | ≤ 132KB (130KB until 2026-11-22) | **128.7KB** (126.1KB) | ✓ |
| §2 flat total-payload budget | ≤ 150KB | 312.0KB worst (`/admin/timetable`; 311.6KB for `/admin/people`, 2026-12-15; both were 311.5KB on 2026-12-14, and 312.6KB for `/admin/people` on 2026-12-12, 318.0KB before #714, 311.6KB on 2026-11-25, 303.9KB), 83 of 93 routes over | ✗ (see below) |
| LCP (Slow 4G) | ≤ 1.2s | **1.455–1.472s** on the three public pages (2026-09-13; the nightly gate holds ≤ 1.6s) | ✗ |
| TTI | ≤ 1.5s | **2.156–2.162s** on the same pages (the nightly gate holds ≤ 2.4s) | ✗ |
| INP | ≤ 100ms | **not lab-measurable** | — |

`npm run bench:bundle` — **all 93 routes pass their tier budgets** (30 in
2026-08; the measurement of 2026-12-15 is CI's run 49583230388 of main at `45b53f7e4`, the
figures in parentheses above are earlier measurements: the first, and where a date stands beside one, that day's).
`npm run bench:bundle:flat` still reports the §2
figure verbatim (83 of 93 routes over a flat 150KB, counted off the total
column of the tiered run, where 28 of 30 were), so the original metric has not
been hidden.

### Why the budget is tiered rather than flat

A flat total-payload budget cannot be met by any route, and not for a reason
anyone can fix. The framework floor is 126.1KB — react-dom + react 69.8,
the Next App Router client 44.5, Turbopack runtime and misc 11.9. Grepping
those chunks for every dependency in `package.json` returns no matches, and a
hello-world on this Next/React pair measures the same. Under a 150KB total
budget a page could contain 24KB of its own code and still fail, which makes
the gate unactionable and teaches everyone to ignore CI.

Budgets therefore apply to each route's **own** JavaScript, with the shared
runtime gated separately (at 130KB then, 132KB since 2026-11-22, see the comment
on `SHARED_BUDGET_KB`). The split makes both numbers actionable:
route budgets catch a page importing something heavy, and the shared budget
catches application code leaking into the root layout — which is exactly how
react-query and sonner ended up on the login page.

The tier numbers are ratchets set just above today's measurements, the same
approach used for the coverage gates. Tighten them as routes shrink.

The decisive number is the third row: at 126.1KB the Next runtime consumes 84%
of the 150KB budget *before any application code loads* (128.7KB and 86% on
2026-11-25).
No route can pass this gate by trimming page-level imports alone — the shared
bundle itself has to change (or the budget has to be restated as, say, per-route
page JS excluding the framework runtime, which is a different metric than §2
specifies).

**Correction — the earlier 164.7KB figure was wrong.** It counted
`polyfillFiles`, which Next's App Router emits with `noModule: true`
(`next/dist/server/app-render/app-render.js`). Every browser this app targets
supports ES modules and therefore *never downloads* that 38.6KB chunk. The gate
was inflating all 30 routes by 38.6KB of code no modern user fetches. It now
measures `rootMainFiles` only and reports the legacy polyfill payload
separately.

Composition of the 126.1KB, by fingerprinting the chunks: react-dom + react
69.8KB, Next App Router client 44.5KB, Turbopack runtime and misc 11.9KB.
**None of it is application code** — a hello-world on this Next/React pair
measures the same. It is a framework floor, not bloat.

Two concrete leads from the per-chunk breakdown:

1. ~~jsPDF is eagerly bundled into the timetable page.~~ **Fixed.** A single
   146.5KB gzipped chunk (471KB raw) of `jsPDF` + `AutoTable` sat in the initial
   payload of exactly one route, making `/[locale]/(app)/admin/timetable`
   492.5KB against ~346KB for its siblings. Moving it behind
   `await import("jspdf")` in the export handler took that route to **355.4KB**,
   a 137KB drop, and back in line with its siblings.

2. ~~The `(auth)` pages are 74KB above the shared floor.~~ **Partly fixed.**
   `QueryClientProvider` and sonner's `<Toaster/>` sat in the root layout, so
   all four unauthenticated routes downloaded a query cache and a toast
   renderer neither uses — verified by grep: nothing under `(auth)` imports
   either. Moving them into `(app)/layout.tsx` cut **17.1KB** from every auth
   route (113.7 → 96.6KB own JS).

3. **`socket.io-client` was in the timetable's initial payload.** Only the
   timetable editor uses it and the connection is established after mount, so
   a dynamic import inside the effect removed **12.8KB** (190.6 → 177.8KB own
   JS) with no behavioural change.

4. **Supabase is 70.2KB on every route, including `/login`.** `createBrowserClient`
   pulls the whole SDK — auth, postgrest, realtime, storage, functions — because
   `SupabaseClient` instantiates all five as properties, so the bundler cannot
   drop the unused ones. A login form needs only `signInWithPassword`. Using
   `@supabase/auth-js` directly on auth routes is worth an estimated 25–35KB,
   but it means re-implementing the `@supabase/ssr` cookie contract; **not
   attempted, and it needs a spike before anyone commits to it.**

   *Update 2026-11-21 (M6):* the one part of that SDK nothing here calls is
   Storage, and it was costing 12.7KB gzipped on every signed-in route:
   `storage-js` itself (5.0KB), `iceberg-js` under it (1.4KB) and, because
   `StorageFileApi` names the Node global `Buffer`, Turbopack's `buffer`
   polyfill (5.9KB). `web/next.config.mjs` now aliases `@supabase/storage-js`
   to `web/utils/supabase/storage-stub.ts` for the **browser build only** (the
   server render keeps the package). Measured on the same tree (to the byte on two routes, to the gate's 0.1 KB on the other 77): −12 657B on
   every one of the 79 routes that carry the SDK: the 53 admin and the 24
   student/teacher/guardian routes, and `/calendar-feed` and `/notifications`
   (level `other`), which shrank by the same amount. The shared runtime
   (100 % Next/React) is unchanged. (The first version of this note, and the
   pull request, said 53 and 24 and "nothing else moved"; the review of #374
   counted the two more.)
   `storage-stub.test.ts` holds the stub to what the installed supabase-js
   imports, and fails if app code ever calls `supabase.storage`.

   *Update 2027-01-02:* two more parts go the same way, for the browser build
   only: `@supabase/functions-js` (`utils/supabase/functions-stub.ts`; the app
   has no Edge Functions) and auth-js's `lib/webauthn` with its error table
   (`utils/supabase/webauthn-stub.ts`; no passkeys and no WebAuthn factor).
   The second is aliased by the specifier auth-js writes, `./lib/webauthn`,
   which an upgrade can change without a failed build; `webauthn-stub.test.ts`
   reads the installed package for it. The 87 routes that carry the SDK in
   their first load are 3.6–3.7KB smaller (`/admin/timetable`: 3 739B, from
   74B left under the budget to 3 813B), and the shared runtime is unchanged.
   `e2e/smoke.spec.ts` sends a sign-in that is refused and a sign-out through
   the built client, and fails on a stub's refusal also where the SDK only
   logs it.

5. **`NextIntlClientProvider` is rendered with no `messages` prop**, which
   next-intl treats as "send everything" — all 32 namespaces reach the client
   on every route, so `/login` carries the admin timetable strings. That is RSC
   payload rather than JS bundle, so it does not move this gate, but it is real
   transfer weight. Narrowing it per route group is worth ~6–7KB and was left
   out of the bundle work because getting it wrong breaks translations
   silently.

Full per-route table: `npm run bench:bundle`. Largest chunks:
`node -e` gzip sweep over `web/.next/static/chunks` (see git history of this doc).

INP is a **field** metric: it requires real user interactions and cannot be
produced by a lab run. `lighthouserc.json` asserts Total Blocking Time as the
closest lab proxy, as an error at 200ms, with max-potential-fid as a 100ms warning. Actually gating the real INP ≤
100ms target needs RUM — `web-vitals` reporting to an analytics endpoint. That
does not exist yet, so this row cannot be honestly closed by CI alone.

LCP and TTI are measured by the nightly `lighthouse` job (`npm run bench:lighthouse`,
`web/lighthouserc.json`) against the built app, on the three public pages only; the
signed-in pages have no Lighthouse run.

## Backend / solver

| Metric | Target | Measured | Status |
| :--- | :--- | :--- | :--- |
| Schedule generation, 2,000 students | < 10s | **400 in <10s; 1,300 in ~9.5 min; 2,000 TIMEOUT at 570s** | ✗ |
| API P99, reads | ≤ 50ms | **66–181ms** on the two list endpoints over five CI runs; printed, not gated — the gate is each read's share of health's throughput (below) | ✗ |
| API P99, updates | ≤ 150ms | **85–167ms** over 300 samples in four CI runs, above 150ms in one; printed, not gated until its baseline is calibrated (below) | ✗ |

### API latency, measured against the real stack

Run on docker-compose (Postgres + API + solver) with a seeded database,
25 connections, 20s per scenario. **Zero non-2xx in every scenario** — see the
warning below about why that number is the first thing to check.

| Scenario | p50 | p99 | §2 target | |
| :--- | ---: | ---: | ---: | :--- |
| `GET /health/ready` | 5ms | 12ms | 50ms | ✓ |
| `GET /api/v1/schedule-versions` | 52ms | 71ms | 50ms | ✗ |
| `GET /api/v1/optimization/jobs` | 54ms | 86ms | 50ms | ✗ |
| `POST /api/v1/attendance/report` | 40ms | 83ms | 150ms | ✓ |

`/health/ready` is `@Public()` and `@SkipThrottle()`: no bearer token, no
identity lookup, no transaction, no RLS — one bare `SELECT 1`. So ~12ms is what
the framework and a pooled connection cost on this hardware, not the floor of an
authenticated read. The two list endpoints sit at roughly six times that, and
that is not their own queries: the seed creates no schedule versions or
optimization jobs, so both return `[]` from a query that matches no row for a
policy to judge. The gap is the path every JWT request pays
around its query — token verification, the identity lookup's transaction, the
guards and the RLS transaction the handler runs in. Writes pass with headroom.

Caveats worth carrying: these are Docker Desktop numbers on a laptop VM, so
treat them as relative rather than absolute — CI is the gating run, and its
numbers and the gate they set are further down. Nor do they fit that gate's
thresholds: health's p50 here is a tenth of a read's, where on the runner it is
about a quarter. The write figure here is 24 serial samples, not a flood, so
its p99 is the slowest of them; the benchmark now takes 300.

**The gateway's read surface is small by design.** The web client queries
Supabase directly (`web/lib/queries.ts`); this API handles writes, AI proxying
and the SS12000 feed. The benchmark times two of the API's authenticated list
reads, not every GET it has. An earlier version of the benchmark invented paths
like `/api/v1/resources/rooms` that do not exist and would have timed 404s.

**Two endpoints cannot be flood-tested, for good reasons.** The global
throttler is 120 req/60s, and `POST /attendance/report` carries its own
`@Throttle({ limit: 10, ttl: 30_000 })`. Under load 99.9% of responses were
429, and the benchmark cheerfully reported PASS on the throttler's latency
until the non-2xx guard was tightened from "all failed" to ">1% failed". The
attendance route is now sampled serially instead — 10 per 30s is 0.33 req/s and
autocannon's minimum rate is 1 req/s, so the allowance cannot be expressed to it
at all — in 300 single requests 300ms apart across twelve throttler buckets,
each with a baseline GET halfway to the next (below). Raise `THROTTLE_LIMIT` on the target before a run —
the throttler is not what this gate measures.

### The gate is relative to the run's own authenticated floor

**No absolute millisecond decides the run, and since 2026-11-02 neither does
health.** `quality-gates.yml` → api-latency fails on quantities that hold across
runners, measured against the same run's authenticated-read floor:

- **Reads**: each authenticated read's throughput as a share of the floor's
  must be **≥ 0.80**. The floor is `GET /api/v1/schedule-versions` for an
  academic year that does not exist — `200 []` after everything a real read
  pays — taken as the median of three 20s rounds that run straight after the
  reads.
- **The floor**: an absolute guard, **≥ 300 req/s**. Passing it proves every
  read ≥ 240 req/s whatever the floor did. It is the only thing that sees a
  regression on the path every authenticated request shares, and only a large
  one (below).
- **Health**: an absolute guard, **p99 ≤ 50ms** and **≥ 1000 req/s**, as
  before. It no longer divides anything.
- **The write** is measured against a serial baseline interleaved with it and
  printed as write ÷ baseline at p50, p95 and p99. It is **not gated** until ten
  runs have calibrated a threshold (below).
- **Invalid, exit 2**: more than 1% of any row's attempts failed, and health,
  either read or the floor rounds not measured. A failed attempt is a non-2xx
  answer or a connection error; autocannon's `errors` already include its
  `timeouts` ("connection errors, including timeouts"), so a timeout is counted
  once and not twice. A share without its numerator or its denominator has no
  verdict.
- **Printed, deciding nothing**: each read's and the floor's share of health,
  the gate from 2026-09-14 to 2026-11-02, so a night can still be set beside
  the old ones; and the CPU model the runner drew (the `Runner` step).

Every p50, p99 and max is still printed, with §2's 50ms / 150ms beside each row
as met or not met. Unchanged: 25 connections, 20s per read, the scenarios, the
300-sample write on twelve trackers, the fixtures and the token. Changed: the
floor rounds run every night and before the write (they were `--floor`, a
dispatch option, after it).

The verdict is `scripts/bench/latency-gate.mjs`, a pure module with no imports.
`scripts/bench/latency-gate.test.mjs` runs it with `node --test` in `ci.yml` →
api on the rows of fourteen real runs and holds it by eight mutants of the gate,
so a change to it is proven on the pull request, not first at night.

**Why the share of health stopped holding.** The gate of 2026-09-14 divided
each read by health and was calibrated on five runs of the private repository's
2-vCPU runners (0.226–0.265). The repository went public on 2026-09-30 and its
runs since are on 4-vCPU runners, a mixed pool: all 35 runners of run
41443397511 (below) report `lscpu` 4 CPUs, and they were 19 AMD EPYC 7763, 9
EPYC 9V74, 6 EPYC 9V45 and one Xeon 8573C. Health is one `SELECT 1` on the
pool; a read is token verification, two transactions and an RLS policy, and
they do not scale alike with the CPU:

| CPU, healthy tree | runs | health req/s | reads req/s | floor req/s | read ÷ health | floor ÷ health | read ÷ floor |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| EPYC 7763 | 9 | 2051–2212 | 403–429 | 433–462 | 0.188–0.199 | 0.206–0.215 | 0.900–0.962 |
| EPYC 9V74 | 4 | 2902–3114 | 533–568 | 566–605 | 0.175–0.187 | 0.186–0.202 | 0.925–0.952 |
| EPYC 9V45 | 3 | 4930–5341 | 597–689 | 661–749 | 0.120–0.129 | 0.133–0.140 | 0.871–0.958 |
| all | 16 | 2051–5341 (2.6×) | 403–689 (1.7×) | 433–749 | 0.120–0.199 | 0.133–0.215 | 0.871–0.962 |

On the same tree, with no change, the share of health fell from 0.20 to 0.12
with the CPU the night drew, and not one of the sixteen reached 0.20. The
nightly agrees: of the 35 runs whose logs survive, 2026-09-30 to 2026-11-02,
32 had a read under 0.20 (31 of the 34 scheduled ones), at shares of
0.121–0.205, while health ranged 2091–5715 req/s and the reads 395–761. The
three scheduled runs that passed (10-03, 10-04, 10-08) were 0.201–0.204. The floor
is a read without its own query, so it moves with the CPU as the reads do: its
share of the reads has a CV of 2.1% on schedule-versions and 1.5% on
optimization/jobs where the share of health has 15%.

**The sixteen healthy runs**, all of 41443397511 (a throwaway branch, since
deleted: the nightly's api-latency job on 35 fresh runners, `--floor-rounds 3`
and `--json`). Read ÷ floor and read ÷ health are schedule-versions, then
optimization/jobs:

| Runner | CPU | health | schedule-versions | optimization/jobs | floor (median of 3) | read ÷ floor | read ÷ health |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| base #9 | EPYC 7763 | 2051 | 405 | 404 | 436 | 0.930, 0.927 | 0.198, 0.197 |
| base #6 | EPYC 7763 | 2081 | 403 | 407 | 439 | 0.916, 0.926 | 0.193, 0.196 |
| base #4 | EPYC 7763 | 2089 | 407 | 404 | 449 | 0.906, 0.900 | 0.195, 0.193 |
| base #3 | EPYC 7763 | 2103 | 406 | 417 | 433 | 0.937, 0.962 | 0.193, 0.198 |
| base #1 | EPYC 7763 | 2150 | 424 | 427 | 455 | 0.933, 0.938 | 0.197, 0.199 |
| base #13 | EPYC 7763 | 2154 | 406 | 417 | 444 | 0.914, 0.939 | 0.188, 0.193 |
| base #14 | EPYC 7763 | 2155 | 423 | 426 | 457 | 0.926, 0.931 | 0.196, 0.197 |
| base #5 | EPYC 7763 | 2156 | 411 | 423 | 451 | 0.910, 0.937 | 0.190, 0.196 |
| base #16 | EPYC 7763 | 2212 | 423 | 429 | 462 | 0.915, 0.928 | 0.191, 0.194 |
| base #10 | EPYC 9V74 | 2902 | 543 | 544 | 585 | 0.928, 0.929 | 0.187, 0.187 |
| base #2 | EPYC 9V74 | 3039 | 539 | 533 | 566 | 0.952, 0.941 | 0.177, 0.175 |
| base #8 | EPYC 9V74 | 3106 | 552 | 546 | 590 | 0.937, 0.925 | 0.178, 0.176 |
| base #15 | EPYC 9V74 | 3114 | 568 | 562 | 605 | 0.938, 0.928 | 0.182, 0.180 |
| base #12 | EPYC 9V45 | 4930 | 634 | 638 | 665 | 0.952, 0.958 | 0.129, 0.129 |
| base #11 | EPYC 9V45 | 4959 | 597 | 608 | 661 | 0.903, 0.919 | 0.120, 0.123 |
| base #7 | EPYC 9V45 | 5341 | 652 | 689 | 749 | 0.871, 0.920 | 0.122, 0.129 |

**Threshold: 0.80, and exactly 0.80 passes.** Over the 32 shares: min 0.871,
median 0.928, mean 0.9275, σ 0.018, max 0.962. The rules the earlier gate used
do not agree this time:

- min − (median − min) = 2 × 0.871 − 0.928 = 0.8137.
- median × (1 − max(20%, range ÷ min = 10.5%)) = 0.928 × 0.80 = 0.7426.
- A one-sided 99%/95% tolerance bound over the 16 runs' mean shares: 0.9275 −
  3.464 × 0.0157 = 0.8730, 3.464 being the factor for n = 16 (and 5.741 for
  n = 5, the 5.74 used for the first gate). It bounds a mean of two shares and
  lies on the lowest single share seen, so it is not a threshold for one.

0.80 is the round number under the middle one, 1.7% below it. It sits 8.2%
below the lowest of the 32 shares, 7σ below their mean. A read that becomes x
more expensive than the floor fails when share ÷ (1 + x) < 0.80: from +8.9% at
the lowest share seen, +16.0% at the median, +20.3% at the highest. The gate it
replaces caught a read a quarter to a third more expensive, on five runs of one
CPU; this one catches +16% at the median share, because its share has a small
fraction of the spread.

**Its noise.** A read's 20s window sometimes runs slow beside its neighbours.
Counting every window that no injected change touched (the sixteen healthy
runs' 32; schedule-versions in the 13 handler runs below; both reads in the six
path runs: 57 in the final calibration, 24 in the first, 12 in the older
private runs) 2 of 93 fell under 0.80:

- 0.792: schedule-versions at 453 req/s against floor rounds of 563, 572 and
  575, in a run whose jobs carried twelve extra statements.
- 0.748: optimization/jobs on an EPYC 9V74 in the first calibration, run
  41441911608 (12 healthy runs, five floor rounds measured after the write, the
  median taken), where the floor rounds rose from 554 to 598 req/s across the
  run. The script now measures the floor straight after the reads, so that the
  two windows are neighbours; none of the sixteen fell under 0.871. The lowest
  of the older private runs is 0.833 (34839849296's jobs, the window whose p99
  was 181ms).

That is about one night in twenty red on a tree that has not changed. Rerun it
before looking at the tree; two reds in a row are not this.

**What it reaches, on a handler.** The same tree with K extra `SELECT 1`
statements compiled into `optimization/jobs` only, on 13 further runners of the
same three models (run 41443397511; the switches existed on that branch and are
not in the tree). What was measured is K: two extra statements passed 3 of 3,
four failed 4 of 4, eight and twelve failed 3 of 3 each; K = 3 was never run.
The cost in the table is derived from the share (the healthy median 0.932 ÷ the
variant's mean), about 5% a statement, so the line between pass and fail lies
between about +11% and +22%.

| Extra statements | runs | cost of the read, derived from the share | optimization/jobs ÷ floor | fails at 0.80 | old gate, jobs ÷ health |
| :--- | ---: | ---: | ---: | ---: | ---: |
| 2 | 3 | about +10% | 0.828–0.853 | 0 of 3 | 0.111–0.174 |
| 4 | 4 | about +22% | 0.752–0.787 | 4 of 4 | 0.154–0.160 |
| 8 | 3 | about +40% | 0.647–0.682 | 3 of 3 | 0.126–0.136 |
| 12 | 3 | about +53% | 0.567–0.648 | 3 of 3 | 0.094–0.118 |

schedule-versions beside it, on the same path without the change, stayed at
0.79–1.03: one of the 13 below 0.80 (the 0.792 above). The old gate failed all
13, as it failed every healthy run.

**What each read catches.** Only `optimization/jobs` is a handler the floor does
not share. The floor is `GET /api/v1/schedule-versions` for a year that does not
exist, and the read is the same route, `ScheduleVersionsController.list` and its
handler, for the benchmark's year; only the academic year's UUID differs. A
regression in that handler, or in `ScheduleVersionsService.list`, slows the read
and the floor alike, so schedule-versions ÷ floor moves only with what grows
with the year's rows (the seed has none), and otherwise measures noise and a
constant level difference: in the 25 runs checked afterwards the floor ran 7–8%
above both reads, which the runs cannot tell apart as the order (floor last) or
the year that exists against the one that does not. In effect the gate checks
one handler. A second one worth checking needs a floor that none of the gated
reads shares, and a new denominator needs new history; neither is part of this
change.

**What it cannot see.** A regression on the path every authenticated request
shares — the token, the identity lookup, the guards, the RLS transaction —
slows the floor as much as the read, so no share moves. With four extra
statements in each of a request's two transactions (+35% on an EPYC 7763: the
floor fell from 455 to 338 req/s) the shares were 0.916–0.947 on all three
runs and the run passed; with twelve (+120%) two of three failed the floor
guard, at 205 and 209 req/s, and the third, an EPYC 9V45 at 415, passed it.

| Variant | runs | CPUs | floor req/s | floor ÷ health | reads ÷ floor | floor guard |
| :--- | ---: | :--- | ---: | ---: | ---: | :--- |
| 4 statements per transaction | 3 | 7763, 7763, Xeon 8573C | 323–405 | 0.115–0.155 | 0.916–0.947 | 3 pass |
| 12 | 3 | 7763, 7763, 9V45 | 205–415 | 0.078–0.101 | 0.871–0.970 | 2 fail, 1 passes |

That is what the share of health used to see, and it saw it on the one CPU it
was calibrated on. **The floor guard is a tripwire, not a regression gate.**
≥ 300 req/s sits 28% below the lowest healthy floor seen (414; 433 in the
sixteen) and fires at about +50% on a request on the slowest model, later on
the faster ones (749 → 300 is +150%). Within one CPU model the floor ÷ health
ratio is steady (0.206–0.215 on the nine 7763s) and fell to 0.154 and 0.097 in
those runs, so comparing a night with the same model's nights would see what
the guard does not; the `Runner` step prints the model for that, and nothing
gates on it, because a model nobody has calibrated has no baseline. A reference
that does not contain the gateway's code but costs what an authenticated read
costs (a Postgres-only probe, say) would be the proper denominator for this
path, and is not part of this change.

**The health guard.**

- **p99 ≤ 50ms**, failing above: §2's own read target, the one row that meets
  it on the runner. Seen: 12–32ms.
- **≥ 1000 req/s**, failing below. Seen: 1722–5715.
- Health is the framework and a pooled `SELECT 1`. A regression on that path — a
  global interceptor, the pool — slows the floor as much as health, so no share
  sees it; only this guard can, and only when it is large: if health's p99
  grows with its cost it fires at +56% on the runs at 32ms and at +317% on the
  12ms ones the fast CPUs give.

**History: the gates before 2026-11-02.** Absolute budgets first, then a share
of health.

**Why the absolute budgets failed.** Five latency-only runs on the 2-vCPU
`ubuntu-latest` runner, 25 connections, 20s per read, zero non-2xx in every
row. They measure the same application code: `48c82db` carries rebased copies
of the three perf commits, and `15edbcc` and `849858c` changed only the
benchmark and its docs. Latencies are p50/p99 in ms.

| Run | Commit | health | schedule-versions | optimization/jobs | floor rounds | write p50/p99/max |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| 34825468923 | `48c82db` | 2433 req/s, 8/24 | 586 req/s, 40/86 | 590 req/s, 41/72 | – | 43/152/152, 24 samples |
| 34832429087 | `15edbcc` | 1930 req/s, 11/32 | 476 req/s, 49/107 | 494 req/s, 49/87 | 469, 479, 479 req/s | 51/104/157 |
| 34838510625 | `849858c` | 2708 req/s, 8/22 | 670 req/s, 35/69 | 670 req/s, 36/66 | 677, 694, 697 req/s | 39/167/236 |
| 34839849296 | `849858c` | 1771 req/s, 12/32 | 441 req/s, 53/120 | 400 req/s, 58/181 | 444, 481, 480 req/s | 48/85/193 |
| 34839859422 | `849858c` | 1722 req/s, 12/32 | 439 req/s, 53/115 | 456 req/s, 53/90 | 460, 481, 483 req/s | 48/100/183 |

On `849858c`, with no code change, the 140ms read / 150ms write budgets failed
two runs of three: 34838510625 on the write's p99 of 167ms, 34839849296 on
jobs' p99 of 181ms. Health's own throughput moved 1.57× across the five runs. A
millisecond budget wide enough for the slow runner lets a read double on the
fast one — at 34838510625's 69 and 66ms a read needed +103% to reach 140ms —
and one tight enough for the fast runner fails the slow one on noise.

**Why throughput, and not a latency ratio.**

- autocannon reports whole milliseconds, and health's p50 is 8–12ms: rounding
  alone moves a p50 ratio's denominator by 4–6%. The req/s figures rest on
  8,000–54,000 counted requests.
- At 25 closed-loop connections req/s = 25 ÷ mean latency, so the share is
  exactly the inverse ratio of the mean latencies. It covers the whole
  distribution, which is where an extra per-request cost shows.
- Over the five runs health p50 ÷ read p50 ranged 0.195–0.229 (34825468923 is
  already below 0.20), health p99 ÷ read p99 0.177–0.368 (2.1×), and the req/s
  share 0.226–0.265 (1.17×), while health itself ranged 1722–2708 req/s.

| Run | schedule-versions | optimization/jobs | floor rounds (not gated) |
| :--- | ---: | ---: | ---: |
| 34825468923 | 0.241 | 0.242 | – |
| 34832429087 | 0.247 | 0.256 | 0.243, 0.248, 0.248 |
| 34838510625 | 0.247 | 0.247 | 0.250, 0.256, 0.257 |
| 34839849296 | 0.249 | 0.226 | 0.251, 0.272, 0.271 |
| 34839859422 | 0.255 | 0.265 | 0.267, 0.279, 0.280 |

Ten route shares: min 0.2259, median 0.2474, mean 0.2475, max 0.2648,
σ 0.0104 (CV 4.2%). Range ÷ min is 17.2%, and the worst drop below the median
is 8.7% — 34839849296's jobs row, the same window whose p99 was 181ms.

**The share of health, 2026-09-14 to 2026-11-02.** Its threshold was 0.20, and
exactly 0.20 passed: the same three rules, applied to those five runs, gave
0.198–0.204 (min − (median − min) = 0.2043, median × 0.80 = 0.1979, the
99%/95% tolerance bound over the five runs' mean shares 0.1976). The lowest
share seen was 12.9% above it, so a read failed it from +12.9% (+23.7% at the
median, +32.4% at the highest). Two older runs of the same command measured it
on real changes. 34680196887 on `7634a55`, before the pool was sized to the load
and identity looked up once, failed at shares of 0.134 and 0.138. 34754776477 on
`a017b19`, the stack of that time with #60's three auth/RLS perf commits
reverted, passed at 0.213 and 0.218: the gate caught a read roughly a quarter to
a third more expensive, not a change the size of that perf work. The unit test
held both runs until 2026-11-02 and cannot now, since neither has floor rounds.
The derivations, the sensitivity table and the argument about a slowed health
window are in this file's git history before that date.

**The write takes 300 samples on twelve trackers.** Over 24 samples the p99 is
the slowest single write — 152ms in run 34825468923, 194ms in 34832429087 —
roughly their p96, and on a fresh database only the first sample inserts. Over
300 it is rank 297. At the route's own pace of one sample per 3.2s that would
take 16 minutes, so the samples rotate across twelve `X-Forwarded-For`
addresses 300ms apart: the throttler keys its bucket on `req.ip`, `main.ts`
trusts one proxy hop, and each bucket sees a hit at most every 3.6s — 9 inside
any 30s, under the limit of 10. A mistake there would show as 429s and fail the
run on the non-2xx check, which over 300 samples lets up to 3 non-2xx pass
where 24 allowed none.

**The write's baseline is interleaved with it.** Each write sample is followed
150ms later by one serial GET of the floor with the same token and
`X-Forwarded-For`, and 150ms after that by the next write. The writes stay
300ms plus latencies apart, so the arithmetic above is unchanged, and the GET
counts in its own handler's bucket. The pair is adjacent in time and each
follows the other after the same idle, which cancels the runner's CPU speed,
the authenticated path (token, identity lookup, guards, RLS), the network stack
and short disturbances. It does not cancel write-only I/O — WAL flush,
checkpoints — and that remainder is what calibration measures. The run prints
write ÷ baseline at p50, p95 and p99 from unrounded samples, and write p50 ÷
health p50 as a fallback candidate.

**Why not a ratio to the load rows.** Over the four 300-sample runs:

| Ratio | 34832429087 | 34838510625 | 34839849296 | 34839859422 | Spread |
| :--- | ---: | ---: | ---: | ---: | ---: |
| write p50 ÷ health p50 | 4.64 | 4.88 | 4.00 | 4.00 | 22% |
| write p50 ÷ schedule-versions p50 | 1.04 | 1.11 | 0.91 | 0.91 | 23% |
| write p50 ÷ health mean latency | 3.94 | 4.22 | 3.40 | 3.31 | 27% |
| write p99 ÷ health p99 | 3.25 | 7.59 | 2.66 | 3.13 | 2.9× |
| write p99 ÷ schedule-versions p99 | 0.97 | 2.42 | 0.71 | 0.87 | 3.4× |

§2's update target is a p99, and every p99 ratio spans 2.9–3.4×. A median
ratio divides a serial service time on an idle box by a latency that is mostly
queueing under 25 connections, and the two scale differently with core count
and with the CPU-to-disk speed ratio. Four runs are too few for an honest
threshold anyway, and the tail does not follow CPU speed: 34838510625 had the
fastest CPU (health 2708 req/s), the best write p50 (39ms) and the worst write
tail (p99 167ms, max 236ms).

**Calibrating the write.** Exactly ten runs of the merged code, each with 300
pairs and zero non-2xx in both rows, including at least one with health below
2000 req/s and one above 2300 — the two runner clusters seen so far — or up to
fifteen until they do. The nightly supplies them at no extra cost, and the
validation dispatch before merge is run 1. Then:

- A percentile is gateable if its ratio's range ÷ min over the ten runs is
  ≤ 25% (the read share's is 17%, the old margin 24%).
- Gate p99 if it is gateable (§2's statistic), else p95, else p50.
- The threshold is max + (max − median), rounded up to 0.1, and the run fails
  when the ratio exceeds it.
- If no percentile qualifies, the write stays ungated and the ten runs go back
  for a decision.

Setting that threshold also makes the write and its baseline required rows.

**What it costs the nightly.** No extra sleep — the 300ms between writes is
split in two — so the baseline adds 300 serial GETs, about 3–5s and at most
15s. One disclosed trade-off: each write now follows 150ms idle and a GET
instead of 300ms idle, so later absolute write numbers are not strictly
continuous with the table above. The benchmark step took 226–228s with the
floor rounds on `849858c`, 304s in 34832429087, which ran both writes, and 138s
in 34825468923 with neither the floor rounds nor the 300-sample write. The three
floor rounds, about 60s, now run every night and before the write rather than
after it; the step took 215–221s on the 35 runners of 41443397511 and the whole
job 5–5.7 minutes, against 4.5–5 for the nightly it replaces (which failed at
its last step).

**Scope.** The thresholds are calibrated for GitHub `ubuntu-latest` as a public
repository gets it — 4 vCPU, a mixed pool of CPU models — 25 connections, 20s
per read; the earlier ones were calibrated on 2 vCPU. The Docker Desktop table
above is not comparable: health's p50 there is a tenth of a read's (5 against
52–54ms), where on the runner it is a fifth to a quarter, so a local run can
look different from the runner's on the laptop's shape alone. Read its
milliseconds, not its verdict. The reads' p50 on the runner, 56–61ms on the
slowest model (35–61 over all three), against §2's 50ms, is a separate question
from this gate and is not touched by it.

The floor is
`GET /api/v1/schedule-versions?academicYearId=00000000-0000-4000-8000-000000000000`:
a valid v4 UUID naming no academic year, so the answer is `200 []` after
everything a real authenticated read pays. It is also what the write's baseline
samples serially, and, since 2026-11-02, the gate's denominator. The 140ms read
budget the first gate replaced was derived from 34832429087's floor rounds; the
derivation is in this file's git history.

### The solver cannot accept a 2,000-student school

At realistic constraint density (one recurring weekly unavailability per
teacher) the engine refuses the payload before any solving happens:

```
2000 students / 80 classes / 960 requirements / 92 rooms / 166 constraints
  status            REJECTED
  model complexity  2,655,360 (budget 2,000,000)
```

There are two separate problems here, and the first was hiding the second.
Reproduce any of what follows with `benchmarks/profile_model.py`, which lifts
the guard so the model can be measured at sizes the service refuses.

**1. The guard rejects the payload, but its formula measures the wrong thing.**

`SchedulerSolver.MAX_MODEL_COMPLEXITY` is 2,000,000 and the estimate is
`lessons × rooms + lessons × constraints × days`. Measuring what the build
actually costs at 2,000 students shows that formula is not a proxy for anything:

| builder | build time | share of build | share of the guard's estimate |
| :--- | ---: | ---: | ---: |
| `room_no_overlap` | 4.10s | 48.0% | 10% |
| `rules` (lunch + per-day cap) | 3.12s | 36.6% | **not modelled at all** |
| `objective` | 0.71s | 8.3% | not modelled |
| `capacity` | 0.29s | 3.4% | not modelled |
| `availability` | 0.26s | 3.0% | **90%** |

The term contributing 90% of the estimate accounts for 3% of the real cost, and
the second-largest real cost is absent from the formula. The cause is that
`_decisions_for_constraint` filters: a TEACHER constraint only ever touches that
teacher's lessons, never all of them. So `lessons × constraints × days`
overcounts, and it does so as roughly *n³* while the real model grows about *n²*
— the estimate drifts from 0.75× the true variable count at 250 students to
4.05× at 2,000. Larger schools get rejected ever more aggressively for a cost
they do not incur.

A proxy that tracks the real model is `lessons × rooms + lessons × days ×
lunch_candidates × 3`, which stays within 0.79–0.87× of the true variable count
across an 8× range of school sizes.

**2. Lifting the guard does not produce a schedule.**

Removing the ceiling entirely and running the 2,000-student school:

| | |
| :--- | :--- |
| model | 655,106 variables, 1,622,688 constraints |
| build | 8.5–8.9s — **alone over the 10s budget, before any search** |
| solve, 9s limit | TIMEOUT, **0 of 2,880 lessons** |
| solve, 291s limit | TIMEOUT, **0 of 2,880 lessons** |

Five minutes of search does not find one feasible timetable. So the guard was
never the binding limit on capability — it was masking the fact that the model
does not solve at this scale at all.

Nor is this a large-school problem. Every size tested fails the 10s budget:

| students | variables | build | solve | result |
| ---: | ---: | ---: | ---: | :--- |
| 250 | 52,930 | 0.56s | 9.52s | 0 of 360 |
| 500 | 114,231 | 1.29s | 8.88s | 0 of 720 |
| 1,000 | 261,313 | 3.20s | 7.22s | 0 of 1,440 |
| 1,500 | 441,515 | 5.62s | 5.11s | 0 of 2,160 |
| 2,000 | 655,106 | 8.91s | 1.66s | 0 of 2,880 |

The synthetic school is satisfiable: room utilisation is 63–65%, specialist-room
demand is well inside supply, and 36 lessons/week/class fits the 8/day cap. This
is not an over-constrained fixture.

**What actually blocks it.** Adding constraint groups cumulatively isolates the
cause — at 250 students, with a 10s budget:

| rules | objective | status | scheduled |
| :--- | :--- | :--- | ---: |
| off | off | **OPTIMAL in 5.0s** | 360 / 360 |
| off | on | TIMEOUT | 0 / 360 |
| on | off | TIMEOUT | 0 / 360 |
| on | on | TIMEOUT | 0 / 360 |

The core model — capacity, teacher/group/room no-overlap, availability — solves
to optimality. Adding *either* the lunch rules *or* the objective terms
independently takes it from solved-in-5s to nothing-found-in-10s.

**Root cause, confirmed.** `AssumptionRegistry.register` calls
`model.AddAssumption()` (`app/solver/conflict_analyzer.py:39`), and
`_add_capacity_constraints` calls it **once per lesson instance** — 380
assumption literals at 250 students, 3,046 at 2,000. CP-SAT's own log, on the
real 250-student fixture with `num_workers=8` explicitly set:

```
Forcing sequential search as assumptions are not supported in multi-thread.
Forcing presolve to keep all feasible solutions in the presence of assumptions.
Starting search at 0.80s with 1 workers.
1 full problem subsolver: [main]
```

CP-SAT **overrides `num_workers`**, which is the mechanical reason setting it to
8 changed nothing. The solver runs on one core with the weakest strategy, no
LNS portfolio, and solution-losing presolve reductions disabled. Demoting those
literals to plain unit clauses — an identical feasible set, verified by
exhaustive enumeration — restores the full portfolio:

| 250 students, core model | with `AddAssumption` | demoted to unit clause |
| :--- | :--- | :--- |
| workers | 1 | **8** |
| subsolvers | `[main]` | 6 full + 2 first-solution + 2 LNS + 2 helpers |
| result | TIMEOUT | **OPTIMAL** |

This is also why "either rules or objective independently kills it" looked like
two separate causes. It is one model with no margin: running on 1/8 of the
machine, anything added tips it over.

The second cost is the lunch encoding, which creates three booleans per
(group × day × candidate start × lesson) — 302,400 variables at 2,000 students,
**46% of the whole model** — to express a rule whose information content is
O(groups × days). Restating it as one variable-start interval per (group, day)
inside the group's existing `NoOverlap` is exactly equivalent and costs 400
variables.

**Measured effect of the fixes.** All four are now landed: assumption demotion,
the interval lunch encoding and the within-day start domain in `530eef3`, and
the room-class allocator in `a028def`.

Through the real `solve()` path, with every schedule checked by
`benchmarks/validate_schedule.py` rather than trusting the solver's status,
after the two-phase solve landed (`0834832`):

| students | budget | result |
| ---: | ---: | :--- |
| 250 | 10s | FEASIBLE, 360/360, VALID |
| 400 | 10s | FEASIBLE, 576/576, VALID |
| 500 | 120s | FEASIBLE, 720/720, VALID |
| 750 | 120s | FEASIBLE, 1,080/1,080, VALID |
| 1,000 | 180s | FEASIBLE, 1,440/1,440, VALID |
| 1,300 | 570s | FEASIBLE, 1,872/1,872, VALID |

Before this work no size produced a valid timetable at all. `solve()` now
proves existence first (a sequential portfolio of two satisfaction encodings —
neither dominates; the smaller "clean" build wins below ~500 students and the
cleared-clone build is the only one that works at 1,000+) and spends the
remaining budget optimising from the winner as a hint. When optimisation
produces nothing, the existence schedule is returned rather than an empty
TIMEOUT.

**Warm starts** (`682f9f0`): a previous schedule's placements now seed the
phase-1 existence search. Measured on the phase-1 satisfaction solve — 500
students: 35.6s cold → 2.2s warm; 1,000 students: TIMEOUT at 120s cold → 6.7s
warm; a perturbation that invalidates part of the previous schedule (the
most-loaded teacher losing Monday morning) costs nothing. End-to-end at 1,000
students with a 30s budget: valid, with 1,418 of 1,440 lessons keeping their
previous slot. Cold generation remains the expensive once-per-school event;
regeneration is now interactive.

The complexity guard has been re-derived (`523339f`): `_estimate_model_size`
predicts the variable count per builder (96,700 predicted vs 92,546 measured at
2,000 students — within 4.5%) against a budget of 1,000,000, replacing a
formula that charged 2.65M for this school. With the guard fixed, 2,000
students reaches the solver for the first time and the result is a real
measurement: **TIMEOUT at both 10s and 570s, zero lessons**. Extrapolating from
1,300 needing 474s of satisfaction search, 2,000 cold-start needs patience
beyond ten minutes, a warm start from `previous_lessons`, or decomposition —
now a measured statement rather than a guess blocked by arithmetic.

Model size at 2,000 students fell from 655,106 variables to 92,546, and build
from 8.5s to 1.6s. The room block alone went from 264,960 variables to 7,200.

Note a fixture artifact when reading the curve: the benchmark generator cycles
room types, so at 425 and 450 students a single gymnasium must host 51-54
lessons against 50 available slots. Those sizes are genuinely infeasible and the
solver correctly proves it in 0.6s. 475 and above are well-formed again.

Earlier prototype measurements, at a 10s budget:

| students | model | first solution | verdict |
| ---: | ---: | ---: | :--- |
| 250 | 12,130 vars | 3.0s | **VALID**, 360/360 |
| 400 | 19,139 vars | 6.2s | **VALID**, 576/576 |
| 500 | 23,991 vars | never (60s) | nothing |
| 2,000 | 95,426 vars | never (120s) | nothing |

At 2,000 students the model shrinks from 655,106 variables to 95,426 (−85%) and
build from 8.5s to 1.6s — but the search still finds nothing. Dropping the
objective trades reach for optimality and moves the cliff by one step: 500
students reaches OPTIMAL 720/720 in 26.9s, 750 finds nothing in 60s.

So the honest position is that these fixes take the engine from **no size at
all** to roughly **400–500 students**, and 2,000 remains a factor of four away
behind a hard cliff rather than a gradient. §2's target is not a tuning
question.

Note also that `Solve()` runs to its time limit whenever optimality is not
proven, so total wall clock is pinned at the budget and says nothing about when
a usable answer appeared — hence the separate first-solution column above.

### The solver can emit a lesson that runs past the end of the day

`_create_lesson_decisions` (`app/solver/scheduler_solver.py:210`) gives `start`
the contiguous domain `[0, horizon - duration]` — the whole week, not one day.
Nothing constrains a lesson to lie within a single day; `_day_var` only
*derives* the day by integer division. Twelve start values are invalid:

```
{37, 38, 39, 77, 78, 79, 117, 118, 119, 157, 158, 159}
```

Each puts a 60-minute lesson across an 18:00 → 08:00 boundary.
`_extract_lessons` reports such a lesson as `day_of_week=1, 17:30:00–18:30:00` —
half an hour past the configured 18:00 day end — while the model has actually
reserved the teacher, group and room for the *next* morning's first two slots.
`TimeGrid.decode_absolute` never checks `start_slot + duration <= slots_per_day`.

This is not theoretical: `validate_schedule.py` caught the solver choosing
start slot 38 on a real 250-student run. Restricting the domain to within-day
windows fixes it at no measurable cost.

### A payload that names nobody was owed no lunch

The second thing this gate has caught, and the reason it stood red from
`be8e184` (2026-09-03) until this entry. It had already been red for three
nights before that, for a different reason — a TIMEOUT with no lessons at
all — and that cleared in the same nightly window as this arrived, so the
nightly of 2026-09-04 went straight from one failure to the other. `be8e184`
narrowed `_lunch_group_ids` to read the payload's `groups` and nothing else —
right, and for a good reason: once the gateway fills that list it names the
home classes, and unioning the lesson-carrying groups in on top reserved
thirty minutes on every teaching group's day for a meal nobody takes there.

What went with it was the case where the list is *absent*. `groups` is
optional so the engine can ship ahead of the gateway that fills it, and the
schema states what is owed meanwhile, beside the field: the free-window
guarantee still reaches every group with requirements. Read as "the payload's
groups, full stop", such a payload built **not one lunch interval** — 0 where
80 were due for the benchmark's 16 classes over 5 days — and the solver
returned a timetable taught edge to edge through 11:00–13:00, with an empty
`lunches` list and a confident FEASIBLE over the top of it. Between 55 and 64
group-days with nowhere to eat on each night's runner (53 and 69 on two local
runs), on a school that had asked for lunch.

Not only the benchmark: the gateway derives `groups` from the läsår's groups
of `kind: 'CLASS'`, so a school that has entered only teaching groups sends an
empty list with a full timplan and reached the same silence.

This is exactly the failure mode the validator exists for — CP-SAT reported
FEASIBLE for the model it was given, and the model had no lunch in it. No
engine test could see it: every test in `test_optimize.py` that solved with a
lunch window named its class, one of them after a stretch of flakiness that
was the same bug in miniature. The fix is one line — the payload's `groups`
when it has any, the groups with lessons when it has none. The tests beside it
hold both halves of that rule in three places — the solver, the timeout
diagnosis and the validator — each once with no `groups` sent on purpose and
once with a named list taken at its word.

A sibling change read the same red gate from the other side of the seam and
reached the opposite rule for the absent list: it made the benchmark name its
sixteen classes, and the checker owe lunch to nobody when a request names
nobody. The two agreed about a named list and contradicted each other about
an absent one, and the schema had already decided which was right — the
comment beside `groups` promises the guarantee to every group with
requirements. So they landed together under that one rule. The benchmark
names its classes, which is what the gateway sends for a school that has
entered them and what the nightly gate now exercises; the checker reads who
eats exactly as the engine does. For this school the two readings are the same
set, and the gate command passes both ways — with the payload as built, and
with `groups` stripped so that the fallback is what is solved and checked.

The checker stopped skipping rows in the same change. Availability windows are
folded onto the grid rather than parsed strictly, so the product's own
00:00–23:59 closure is enforced instead of raising and being passed over; a
row with no weekday reaches every teaching day; a GRADE_LEVEL reservation
reaches every group whose years overlap it; and a STUDENT_GROUP row covering
the whole lunch window excuses that class from lunch that day, as it does in
the engine.

### Schemaförslag: four emphases, four timetables — at one budget

A schemaförslag run asks for two to four candidates of the year's week, each a
few `ObjectiveWeights` overrides and a seed on top of the school's request,
every one warm-started from the current draft. Whether "Färre håltimmar för
lärarna" has fewer håltimmar than "Behåll mest" is a measurement, and the
design set its bar: each non-KEEP candidate's share of the draft's lessons
moved differs from KEEP's by at least **3 percentage points**, TEACHER_GAPS
leaves the teachers **fewer idle minutes** than KEEP (per teacher and day, the
minutes between the first lesson's start and the last one's end not spent
teaching), and SPREAD's week is **more even** (per class, the variance of its
lessons per weekday). `benchmarks/candidate_variants.py` runs the procedure
on the bench school (`solve_2000_students.py`: 720 lessons at 500 pupils,
1,440 at 1,000). A cold solve on the engine's own weights is the draft (120 s
and 300 s); its lessons go back as `previousLessons`, and each variant is sent
a `search` of four workers, the probes on the first call only. The design's
procedure, measured first, sent KEEP no `maxSeconds` and every later
candidate 30; the gateway as shipped sends every candidate the same
`maxSeconds` (below). Every candidate came back FEASIBLE and passed
`validate_schedule.py`.

**The clock is CPU time, not the wall.** The host's load average was 90–470
through every run, so a thirty-second wall budget measured the neighbours.
`--cpu-clock` stops each CP-SAT solve when its process has spent
`limit × workers` CPU-seconds and reads the solver's own deadline off the same
count, so the seconds here (30.4–31.1 per candidate, 60.4–61.0 for a
sixty-second KEEP) are what the work takes on a host with those cores to
itself; the real wall time was 50–540 s a candidate. CP-SAT on four workers is
not deterministic, so a row is a distribution: means, ranges in brackets.

**First, a candidate came back worse than its draft.** Phase 2's hint was
phase 1's timetable alone, and CP-SAT completed the objective's own variables
by search, so the local search started from a broken objective: 16,274 for the
draft's own lessons, which had scored 825 when the draft was solved. At 500
pupils TEACHER_GAPS returned **6,840** minutes of håltimmar (the compare
page's figure, `web/lib/gaps.ts`) against the draft's 930, SPREAD 2,970 and
FREE 15,390; at 1,000 no candidate's phase 2 found anything in its thirty
seconds, and two of the three came back as the draft unchanged. A request that
carries `search` now completes the hint first with the timetable held
(`SchedulerSolver._complete_the_hint`, under half a CPU-second here): the same
candidates gave 390, 330 and 240 at 500 pupils and a timetable of their own at
1,000. Generera sends no `search` and is solved as before.

**At the design's budgets TEACHER_GAPS fails, and none of four retunes fixes
it.** The design sent KEEP no `maxSeconds`, so it got the engine's sixty
seconds against the others' thirty. Over every run, a thirty-second TEACHER_GAPS averaged 2,120
idle minutes at 500 pupils (seven runs) and 29,930 at 1,000 (four) against a
sixty-second KEEP's 1,880 and 28,340 (three each), and at 1,000 its 7.3 %
moved was within 1.4 points of KEEP's 5.9 %. Four retunes — disruption 0 and
1 at teacherGap 8, the first again with spread 0, teacherGap 30 at disruption
2, one run each — each left more idle minutes than the sixty-second KEEP of
its run at both sizes (1,950–2,580 against 1,920; 31,200–32,760 against
28,980), and three of
them moved within a point of it at 1,000. The budget buys CPU: a 1,000-pupil
KEEP on every core for thirty seconds (29,160) lands within 3 % of one on four
cores for sixty (28,340). The comparison is fair only at one budget.

**At one budget the design's table passes.** Every candidate, KEEP included,
at `maxSeconds` 30 and four workers; six runs of KEEP and TEACHER_GAPS at 500
pupils, three of everything else:

| 500 pupils | moved % | apart from KEEP % | teacher idle min | håltimmar | day variance | same-day pairs |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| draft | — | — | 3,180 | 930 | 0.76 | 35 |
| KEEP | 1.2 [0.4–1.7] | — | 2,490 [2,100–2,760] | 605 | 0.78 | 38 |
| TEACHER_GAPS | 6.7 [4.6–8.8] | 6.7 | **2,080** [1,320–2,640] | 365 | 0.68 | 30 |
| SPREAD | 6.3 [5.0–8.3] | 6.3 | 2,070 | 440 | **0.69** [0.62–0.72] | 25 |
| FREE | 45.8 [41.5–51.1] | 45.9 | 1,950 | 310 | 0.70 | 16 |

| 1,000 pupils | moved % | apart from KEEP % | teacher idle min | håltimmar | day variance | same-day pairs |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| draft | — | — | 34,920 | 21,840 | 1.41 | 606 |
| KEEP | 1.9 [1.7–2.4] | — | 32,440 [32,370–32,490] | 20,010 | 1.33 | 600 |
| TEACHER_GAPS | 7.8 [6.2–10.0] | 8.0 | **29,190** [28,230–30,450] | 17,370 | 1.11 | 565 |
| SPREAD | 16.1 [11.3–19.7] | 17.5 | 38,380 | 24,890 | **0.94** [0.80–1.09] | 507 |
| FREE | 12.0 [6.4–15.6] | 13.5 | 36,920 | 23,930 | 1.15 | 560 |

Run by run, against the KEEP of the same run: all 21 moved-% margins clear 3
points (the narrowest 3.3, SPREAD at 500); SPREAD is the more even week, with
fewer same-day pairs, in 6 of 6; TEACHER_GAPS has fewer idle minutes in
**8 of 9**. The miss is at 500 pupils, 2,640 against 2,100: that draft has 930
håltimmar left in the whole school's week, and the spread between runs is as
wide as the effect. No two candidates of a run came within 4.6 % of each
other, so none would be stored as `sameAs`. Sixty seconds each (one run per
size) passes too, by more: TEACHER_GAPS 1,350 against 2,010 and 24,450 against
26,700. A teacherGap of 16 (three runs at 500) gave 1,960 idle minutes, inside
the spread of the table's 8, so the table stays as designed. The seeds do not
separate the first two: CP-SAT's default `random_seed` is 1, TEACHER_GAPS'
seed, so KEEP and TEACHER_GAPS differ by their weights alone.

So the table is the design's — KEEP no overrides and no seed; TEACHER_GAPS
disruption 2, teacherGap 8, seed 1; SPREAD disruption 2, spread 9, seed 2;
FREE disruption 0, seed 3 — and **every candidate, KEEP included, is sent the
same `maxSeconds`**, `CANDIDATE_MAX_SECONDS` (`searchFor` in
`src/optimization/candidate-variants.ts`), which is what the gateway does.

**Four workers cost what they withhold.** KEEP's teacher idle minutes on four
workers and on every core of the 8-core host, the number of runs in
parentheses:

| KEEP | 500, 30 s | 500, 60 s | 1,000, 30 s | 1,000, 60 s |
| :--- | ---: | ---: | ---: | ---: |
| 4 workers | 2,490 (6) | 1,880 (3) | 32,440 (3) | 28,340 (3) |
| every core | 1,770 (2) | 1,470 (1) | 29,160 (2) | 21,240 (1) |

At 1,000 pupils every core for sixty seconds leaves a quarter fewer idle
minutes than four, and every core for thirty comes within 3 % of four for
sixty. The cap is the price of two runs and a Generera sharing one machine.

Caveats: one bench school and one draft, the benchmark's own optimised solve,
so at 500 pupils there is little left to remove. The CPU clock flatters a
solve slightly — presolve runs on one thread and is counted as if on all of
them — and under this load the four workers did not get equal shares. The
candidates' wall-clock behaviour on an idle host is not measured here.

### Schemaförslag after Lärarens dag: thirty seconds still holds

The thirty seconds above were chosen before Lärarens dag (#160) gave the
solver teachers' daily caps, posts with a number of days and wished free days,
and day limits make the search harder: to a first timetable, cold, one seed in
three was still searching at 240 s on the posts alone (the comment above the
days probe in `scheduler_solver.py`). So the candidate budget was measured
again on the högstadium week (`benchmarks/hogstadium.py`: 450 pupils, 26
teachers, 423 lessons, språkval and elevens val in blocks), without and with
`--teacher-day-rules` (three caps, three posts, five wished free days, each
binding and none impossible), on 2026-10-20 and 2026-10-23 at main ea5bad52,
whose engine is the engine of b6a5c21a.

THE PROCEDURE is the gateway's. The draft is Generera's solve of the week, on
the engine's weights, sixty seconds on every core and no `search`. It is
FEASIBLE with 423 of 423 lessons and valid both ways:

- without the rules: objective 462, 510 håltimmar;
- with the rules: objective 1,052, 1,620 håltimmar, 4 of 5 wishes kept.

Phase 1a took 10.2 s and 8.9 s cold. Each candidate is the week with the
draft's lessons as `previousLessons`, the variant's overrides and seed, and
the gateway's `search`: `maxSeconds` 30, four workers, the probes on KEEP
only. The engine is configured as production (SOLVER_MAX_TIME_SECONDS 60,
probe 20). Three arms:

- **off**: no rules, and the draft without them;
- **on**: the rules, and the draft solved with them;
- **late**: the rules, warm-started from the draft without them. This is a
  school that sets caps, days and wishes after Generera has written its
  timetable and then asks for förslag.

The arms run in pairs: per repetition and variant, the two arms of a round
start at the same moment with four workers each on the 8-core Mac, three
repetitions a round. The driver was a scratch wrapper around
`SchedulerSolver.solve` that times each stage and reuses
`candidate_variants.py`'s metrics and its `_CpuClock`. That benchmark builds
only the bench school, so the command is not in the repository.

**Every candidate is applicable.** 120 of 120 candidates came back with phase
2's timetable, FEASIBLE or OPTIMAL, and every one valid under
`validate_schedule.py`, which checks the caps and the posts:

- at 30 s: 48 on the wall clock and 48 on the CPU clock;
- at 60 s: 24 on the CPU clock, where the three FREE candidates without the
  rules were OPTIMAL.

None returned phase 1's fallback, none timed out, and none came near its
deadline.

**Where the thirty seconds go.** Wall clock, load 14–54, mean [range] over
all four variants:

| 30 s, wall clock | off (12) | on (24) | late (12) |
| :--- | ---: | ---: | ---: |
| validation and lunch stage | 0.02 | 0.02 | 0.02 |
| the two model builds | 0.24 | 0.27 | 0.26 |
| phase 1a, warm | 2.45 [2.23–2.97] | 2.54 [2.27–3.15] | 2.60 [2.47–3.13] |
| `_complete_the_hint`: its solve / the whole step | 0.07 / 0.14 | 0.06 / 0.13 | 0.06 / 0.13 |
| phase 2 | 27.4 | 27.3 | 27.3 |
| the call | 30.29 [30.25–30.38] | 30.32 [30.28–30.41] | 30.32 [30.28–30.33] |

- **The rules cost almost nothing per call.** Lärarens dag adds 0.1 s to phase
  1 and 0.03 s to the builds. A draft that breaks the rules is repaired in the
  same 2.6 s.
- **The cold search never reaches a candidate.** That is the search day limits
  make hard. A run refuses without a draft (CANDIDATES_NEED_A_DRAFT), and the
  draft's lessons are hinted into phase 1.
- **A call costs 0.3 s beyond its budget.** The engine's own ceiling is the
  budget plus 30 s, plus the probe's seconds for a call that runs one (the
  lead: half the budget at most, 20 s by default), and the gateway's is the
  budget plus 45 s, plus 20 s for the lead (since M1 the probe and the
  headroom are the engine's own, read from `GET /api/v1/timing`, and the
  waits are the same at its defaults).

**The lead's probe split.** The probe runs only after a TIMEOUT, which no
candidate reached. So it was called directly, on the lead's request and under
the lead's scoped settings (probe = min(20, `maxSeconds`/2)), on the CPU clock:

| lead's probe | relaxations | slice | cost, idle-host s |
| :--- | :--- | ---: | ---: |
| off, `maxSeconds` 30 | blocks, lunch | 7.5 s | 9.2 |
| on, `maxSeconds` 30 | blocks, the posts' days, the caps, lunch | 3.75 s | 13.5 |
| off, `maxSeconds` 60 | blocks, lunch | 10 s | 11.6 |
| on, `maxSeconds` 60 | blocks, the posts' days, the caps, lunch | 5 s | 17.3 |

- **The time fits.** A lead that times out at thirty answers in about
  30 + 13.5 + 0.3 ≈ 44 s, inside the engine's sixty and the gateway's
  ninety-five.
- **The split costs the answer instead.** This week has a timetable, yet in
  every probe only the lunch relaxation found one inside its slice. The
  slices without the blocks, the posts' days or the caps ran out, because a
  slice of 3.75 s is less than this week's cold first timetable.
- **So on a school this size a TIMEOUT is unlikely to name a post or a cap.**
  A probe can only name a rule whose relaxed week it solves within its
  slice, and a week without its post is about this week.

**On a full four cores the emphases still do what their labels say.** The
table is on the CPU clock: each solve stops at `limit × workers`
CPU-seconds, the seconds an idle four-core host takes, at load 40–270. With
the rules, it holds six runs (two rounds paired with off and with late), and
three otherwise:

| 30 s, CPU clock | moved % | apart from KEEP % | håltimmar | teacher idle min | day variance | same-day pairs | wishes kept |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| off: draft | — | — | 510 | 870 | 0.643 | 2 | — |
| off: KEEP | 2.9 [1.9–3.5] | — | 160 [120–240] | 390 | 0.629 | 3 | — |
| off: TEACHER_GAPS | 12.5 [12.1–12.8] | 13.0 | **40** [0–60] | 90 | 0.605 | 4 | — |
| off: SPREAD | 11.6 [10.6–12.5] | 12.1 | 10 | 60 | **0.557** | **1** | — |
| off: FREE | 73.1 | 73.0 | 0 | 0 | 0.468 | 0 | — |
| on: draft | — | — | 1,620 | 2,100 | 0.668 | 14 | 4 of 5 |
| on: KEEP | 3.5 [3.1–4.5] | — | 1,320 [1,260–1,380] | 1,685 | 0.636 | 15 | 5.0 |
| on: TEACHER_GAPS | 16.3 [14.2–18.7] | 16.8 | **900** [810–1,050] | 1,175 | 0.578 | 13 | 4.8 |
| on: SPREAD | 12.7 [7.8–16.3] | 12.7 | 1,095 | 1,385 | **0.595** | **7** | 5.0 |
| on: FREE | 72.9 | 72.8 | 485 | 680 | 0.606 | 6 | 5.0 |

Run by run, against the KEEP of the same run:

- **Moved %.** Every non-KEEP margin clears 3 points: 9 of 9 without the
  rules, 18 of 18 with them.
- **TEACHER_GAPS.** It leaves fewer håltimmar and fewer idle minutes than KEEP
  in 3 of 3 runs without the rules and 6 of 6 with them.
- **SPREAD.** It has fewer same-day pairs in 3 of 3 and 6 of 6, and the lower
  day variance in 3 of 3 and 5 of 6.

**The comparison needs CPU, not more clock.** On the wall-clock rounds the
host gave each candidate about 77 CPU-seconds [65–83], two and a half of its
four cores. There "Färre håltimmar för lärarna" still beat KEEP in 3 of 3 runs
without the rules, but in only 2 of 6 with them (4 of 6 on idle minutes). With
the rules, each emphasis needs more search to pull away from the draft than
without. Sixty seconds on the CPU clock (three runs each) is not the fix:

| 60 s, CPU clock | moved % | apart from KEEP % | håltimmar | teacher idle min | day variance | same-day pairs | objective |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| off: KEEP | 4.3 [4.0–4.5] | — | 70 [60–90] | 210 | 0.635 | 3 | 321 |
| off: TEACHER_GAPS | 13.6 | 13.9 | **0** | 0 | 0.588 | 2 | 171 |
| off: SPREAD | 11.9 | 12.7 | 0 | 20 | **0.557** | **0** | 176 |
| off: FREE | 72.5 | 72.5 | 0 | 0 | 0.504 | 0 | 0 |
| on: KEEP | 6.5 [4.5–8.5] | — | 900 [600–1,200] | 1,220 | 0.638 | 17 | 842 |
| on: TEACHER_GAPS | 19.7 | 20.4 | **750** [360–1,050] | 940 | 0.579 | 13 | 1,791 |
| on: SPREAD | 17.6 | 18.7 | 800 | 1,030 | **0.599** | **6** | 705 |
| on: FREE | 81.8 | 82.3 | 150 [0–450] | 200 | 0.490 | 2 | 97 |

What sixty seconds changes:

- **Every candidate improves.** KEEP's objective falls 10 % both ways, and
  TEACHER_GAPS' falls 18 % with the rules.
- **KEEP improves as much as the emphases.** With the rules, KEEP goes from
  1,320 to 900 håltimmar and TEACHER_GAPS from 900 to 750, and TEACHER_GAPS
  beats KEEP in 2 of 3 runs.
- **Every run costs twice as long.** Three candidates take 91 s at thirty and
  181 s at sixty.
- **The rules make the week look worse; they do not make it unsolvable.**
  FREE gets the week with the rules down to 150 håltimmar. The candidates
  that are held near a draft of 1,620 håltimmar keep most of them.

**From a draft without the rules** (the late arm, CPU clock, three runs):

- **Every candidate is applicable and valid.** But KEEP has to move 17.7 %
  [16.8–18.2] of the draft to honour the rules.
- **The emphases separate less.** TEACHER_GAPS beats KEEP on håltimmar in 2 of
  3 runs (1,880 against 1,730 on average, KEEP ranging 1,020–2,160), and on
  the wall clock in 1 of 3. SPREAD's margins hold in 3 of 3.
- **Fewer wishes are kept.** Every emphasis keeps 3 of the 5 wishes (FREE
  2.7). From a draft that honours them the candidates keep 4.7–5 of 5, and
  the same week's cold Generera keeps 4.
- **Sixty seconds was not measured on this arm.** So whether it buys the
  wishes back is open. A school that sets wishes after its timetable exists
  gets fewer of them from a förslag run than from a fresh Generera.

**So `CANDIDATE_MAX_SECONDS` stays at 30.**

- **The status holds.** Every candidate is applicable at thirty with the rules
  on, in every arm.
- **The overhead is small.** The time beyond the budget is 0.3 s, and the
  lead's worst case stays inside both deadlines.
- **The emphases hold.** On a full four cores each one does what its label
  says.
- **What moves the comparison under the rules is the CPU a candidate gets.**
  At 77 CPU-seconds TEACHER_GAPS beat KEEP in 2 of 6 runs, at 120 in 6 of 6,
  and at 240 KEEP had closed in (2 of 3).
- **A longer default would not help.** It would not buy back what a starved
  host withholds as surely as it doubles every run, and on an idle host it
  lets KEEP catch up.
- **The figure to watch is the cores a candidate gets on Railway.** That is
  `CANDIDATE_SOLVER_WORKERS` and the engine's real cores, not the budget.

A default above sixty would also not be what it says. The gateway accepts
`CANDIDATE_MAX_SECONDS` up to 120. The engine caps a request's `maxSeconds` at
its own SOLVER_MAX_TIME_SECONDS (`settings_for_search`: only ever smaller),
which is 60 by default. Meanwhile the gateway's call timeout and lease are
computed from the uncapped figure.

Caveats: one school and one draft per arm, three runs a row. The host has six
performance and two efficiency cores, and nothing kept the two arms of a
pair on the same kind. The CPU clock flatters presolve, as above. The
wall-clock rounds were at load 14–54 rather than idle, and that is what the
77 CPU-seconds describe. The sixty-second wall-clock round was dropped: by
then load was 150–240, and its candidates got 93–144 CPU-seconds, hardly more
than the thirty-second rounds' 77.

### Elevernas håltimmar: what the rule costs and buys

Measured on 2026-10-30 on branch claude/elevernas-haltimmar (main 228f956d
below it) with `benchmarks/pupil_gaps.py`: the högstadium week
(`benchmarks/hogstadium.py`, 450 pupils in 90 cohorts, 423 lessons, språkval
and elevens val) solved with the rule off and on at the same moment, in two
processes, on the shared 8-core Mac at load 58–107. Every number is per run;
the pupils' and the teachers' minutes are counted the same way for both arms
(`pupil_idle_minutes` on the cohorts, and the same day rule for each teacher).

THE MODEL. The rule adds 4,395 variables to the full model (9,759 → 14,154)
and 9,126 constraints (26,470 → 35,596), and its build goes from 0.14–0.26 s
to 0.26–0.50 s. The satisfaction model phase 1a solves is the SAME model
either way, sha256 of its proto equal with and without `pupilGaps`, with and
without blocks: so the rule moves the time to a first timetable by the
full model's extra build only (it is made before phase 1 starts), a quarter of
a second here. Phase 1a's first-solution times on the same model varied 8–64 s
between runs at this load, which is the machine and not the rule. Phase 1b,
the cleared clone, carries the extra variables free; it runs only when 1a
finds nothing, which these weeks never needed.

THE SOLVE, 90 s, idle pupil-minutes in an ordinary week (teachers' minutes):

| Week | Rule off | Rule on | Pupils | Teachers |
|---|---|---|---|---|
| with blocks, run 1 | 110,250 (3,300) | 107,250 (3,450) | −2.7 % | +4.5 % |
| with blocks, run 2 | 138,750 (3,150) | 117,750 (3,510) | −15.1 % | +11.4 % |
| without blocks, run 1 | 182,550 (6,390) | 120,900 (6,360) | −33.8 % | −0.5 % |
| without blocks, run 2 | 181,050 (6,150) | 149,700 (7,440) | −17.3 % | +21.0 % |

With blocks the språkval and elevens val already take one slot of every
class's week each, so the cohorts' days are their classes' and the rule has
little left to close; without them the generator chooses where every
språkval and elevens val hour goes, and the rule is what keeps them at the
edge of the pupils' day. The teachers pay for it in some runs and not in
others: a class's whole håltimme weighs two teachers' (WEIGHT_PUPIL_GAP 4
against a teacher's 2, the rest scaled by 25), and phase 2 trades them
inside its 80 seconds. Both arms were FEASIBLE with 423 of 423 lessons in
every run; the numbers move a lot between runs at this load, so the
direction is the finding and not the percentage.

AT 2,000 PUPILS (`solve_2000_students.py`, home classes only, one cohort
per class: 80): the full model goes from 63,714 to 80,514 variables (+26 %)
and 171,823 to 208,383 constraints, and the satisfaction model is again the
same proto with and without the rule. The term's own build was 2.6 s of a
9.4 s full build at load 114 (the full build without it 7.5 s at load 140), of
which `_day_reach` was most: on a stepped week every start is an interval of
its own. The term now reads one hull per day instead, the same days and never
narrower, and builds the same 80,514 variables in 2.2 s at load 99. So the
rule adds about a third to the full model's build, which is made before phase 1
starts: on the way to a first timetable at 2,000 pupils that is seconds under
this load, never the search itself, whose model it does not touch. The
2,000-pupil week was measured for its model and its build only, not solved
in pairs: at a load where the högstadium's phase 1a took up to 64 s, a
90-second pair there would have measured the machine.

THE TERM AGAINST THE COUNT, on the review's two random corpora
(`solve_loop.py`, 266 schools of one or two classes: halves with pupils
placed and in neither, SvA and Fd, språkval across years, idrott with ombyte
and dusch, locks and pupils named on them, closed time, ramtider and lunch;
the second corpus adds locked half rotations, locks on two classes and a
locked svenska beside SvA). Every school was solved with the rule off and on
at 4 s, and every timetable pinned in the full model with the rule on: the
term at that week against a count by the term's own rules (no minimum hole,
the placed lunch, no margins on locks). On 0c35f998 the term added each
lock's whole length whatever it overlapped, and differed in 7 of 298 and 81
of 234 weeks, all but one under. At seed-5056, nine pupils in neither half
with the halves' slöjd locked together, it saw no hole where there were 675
pupil-minutes, and the rule on doubled the school's 335. With a cohort's
locks and closed time merged into one union of windows per day, each slot
once against the lessons beside it, the term is that count in all 532 weeks
with the lunch left out of both. With the lunch it differs in 3 and 6 weeks,
5–35 minutes under, each where the class's placed lunch overlaps a dusch or
a lock of another of the pupils' groups: the term credits the lunch whole.
Where both arms were OPTIMAL (137 and 91 schools) the rule on was worse than
off in none, by the count or by the term's own rules, and the engine's count
and the response's were the review's own per-pupil count on every timetable.
The benchmark schools have no locks in a cohort and no closed time inside a
day, and build the same 14,154 and 80,514 variables as before.

ODD AND EVEN WEEKS, since main's A/B-veckor (#221) gave the engine both. A
cohort whose day has a lesson or a lock on alternate weeks gets that day once
per week, of what runs in it, so slöjd odd and hemkunskap even at one hour are
the hour once in each week and never two hours in one. Its terms are the two
weeks' sum; in such a school every other cohort's day counts twice and the
rest of the objective is multiplied by 50 rather than 25, so every term weighs
the ordinary week the report counts, half of each. A school without
alternating lessons builds exactly the model it built before. The count does
the same in halves, so `pupilIdleMinutes` is a number and can end in .5: an
odd-week hole of 15 minutes is 7.5 minutes of an ordinary week, as the
report's weekShare has it. The fixture's three alternating cases are
replayed by the report, the gateway and the engine.

A COMPLETE HINT FOR PHASE 2 was tried and is not in this change. Phase 2
is hinted with phase 1's lessons and rooms only; the term's first and last
per key, cohort and day are left to CP-SAT's completion, as every other
objective variable of a Generera is (`_complete_the_hint` runs for a
schemaförslag alone). Solved deterministically (one worker, seed 0, 40
deterministic seconds a solve, `model_identity.py`'s patch), the same week
with the rule on ended phase 2 at an objective of 333,150 with blocks and
345,045 without on the partial hint, and at 221,250 and 225,795 on a complete
one, with the SAME lessons in all four: the partial hint's budget went on
repairing the term's variables. Whether that buys pupils' minutes needs a
multi-worker measurement, and the wall-clock pair tried here timed out on
both arms at load 99–107 (phase 1a, the same model on both). Until then a
Generera solves exactly as the table above measured it.


### Sammanhängande undervisning: a hard rule that cost too much, and a wish that works

Measured on 2026-11-01 and 2026-11-02 on branch claude/sammanhangande-undervisning-b67a95
(main 1d593496 and later below it) with `benchmarks/consecutive_teaching.py`: the
högstadium week (`benchmarks/hogstadium.py`, 450 pupils, 26 teachers, 423 lessons,
språkval and elevens val) and the nightly gate's bench school (400 pupils, 576 lessons),
the eight busiest teachers limited to *A* = 180 minutes in a row then 30 free, or *B* =
180 then 15, solved with the limit off and on at the same moment in two processes of
eight workers, on the shared 8-core Mac at load 6–35 (the first run of the wish
measured at load 45–115 and is not used). "Over the limit" is counted by
`validate_schedule.stretch_breaches` and by the harness's own spans, independent of the
engine's model. The rule a hard constraint (the prototype, measured first, dropped):

| Hard rule, A (180/30), 8 flagged | off (main) | on |
|---|---|---|
| first solution, three pairs | 16.96 / 8.24 / 8.42 s | 17.83 / 27.47 / 84.52 s |
| first solution, B (180/15) | 8.31 / 8.10 / 8.72 s | 11.23 / 12.41 / 27.43 s |
| full solve, 90 s, three pairs | FEASIBLE 423/423 VALID ×3 | TIMEOUT, 0/423 ×3 |

Every second of it was the disjunctive rows that keep a floating break clear of the
teacher's lessons: with the same variables and no no-overlap the time was main's, a
rule that hardly bound cost as much as one that did, and pair-links between the breaks,
a single cumulative per teacher and solver parameters did not help. So the generator
treats the limit as a wish (`consecutive.py`): the full model's objective pays for each
generated lesson whose stretch is not ended by a break in time, and the satisfaction
model, which phase 1a solves, is byte for byte main's (the model files exported with
and without a flagged teacher are equal, `test_consecutive.py`), so the time to a first
timetable is main's by construction:

| First solution, satisfaction model | off | on A | off | on B |
|---|---|---|---|---|
| three pairs | 10.21 / 10.05 / 20.35 s | 10.32 / 17.07 / 17.92 s | 22.95 / 10.02 / 25.74 s | 22.83 / 16.19 / 20.68 s |
| variables / rows | 6,735 / 17,094 | 6,735 / 17,094 | 6,735 / 17,094 | 6,735 / 17,094 |

The full model grows from 9,759 variables and 26,470 rows to 10,233 and 27,418 (eight
teachers); `_estimate_model_size` says 12,085, an upper bound as it must be.

THE SOLVE, 90 s, at the final weight (250 a lesson), three pairs each, head ffd4eea7.
Cells are teachers over the limit of the eight (teachers' idle minutes, all 26 teachers):

| Week | Rule off | Rule on |
|---|---|---|
| högstadiet, A, pairs 1–3 | 8 (4,500), 8 (6,660), 7 (5,130) | 1 (7,200), 0 (7,170), 1 (4,230) |
| högstadiet, B, pairs 1–3 | 7 (2,850), 8 (3,150), 8 (8,340) | 0 (4,770), 3 (3,840), 2 (4,710) |
| bench school, A, pairs 1–3 | 5 (13,680), 5 (13,020), 6 (11,730) | 1 (13,560), 1 (14,550), 2 (11,010) |

Every run FEASIBLE with every lesson placed (423/423 and 576/576) and no problem from
the independent validator, on both arms. The idle minutes move as much between runs of
one arm as between arms, so what the wish costs the other terms is inside the noise of
this host; a break is a gap and a teacher kept from a long stretch waits somewhere
instead, which is what the weight pays for.

WHICH WEIGHT, and what that took. The wish's price was first 40, the free-day wish's.
At 40, three pairs each on the same head: A left 5, 6, 3 of the eight over the limit
(off 8, 7, 8), B 7, 3, 3 (off 7, 8, 7), the bench school 1, 0, 0 (off 4, 3, 5), which
failed the criterion written in the pull request beforehand (at most two of the eight
in every pair where three or more were over in the off arm). Other runs at 40 gave
3, 2, 0, 2 and 2, 1, 6, 5 (A, four pairs each); with three teachers flagged (the
realistic case) four pairs left 2, 1, 2, 1 of three over where off had 3, 3, 3, 3. At 100
(four runs) 2, 3, 6, 4 and at 250 (eight runs) 0, 0, 3, 5 and 5, 1, 1, 0: the count at
250 averages 1.9 against 3.2 at 40 (11 runs) and 3.75 at 100, and 7.5 for the school
with the wish off. The weight is not what a break is worth (a half hour of idle time
costs the teacher 12): it is the gradient the search needs in the minute and a half it
has. A single worker and eight seeds shows nothing at any weight (the same timetable
every time), because the improvement comes from the workers that run LNS; the
measurement is eight workers or nothing.

AT 250 THE CRITERION IS MET IN FIVE OF THE SIX HÖGSTADIUM PAIRS and missed in one: the
second B pair leaves three teachers over the limit where the criterion says two. A
limit is therefore *tried*, not kept: one or two of the eight busiest teachers can be
left over it in a minute and a half, and the run's notes name them.

THE ORACLE (`test_consecutive.py`, every placement of one to three lessons in a
four-hour morning, seven cases, 40- and 80-minute lessons on a 30-minute start step,
locks that are already over the limit, two locks ten minutes apart): the model's price
is zero exactly when no stretch with a generated lesson in it is over the limit, and
with nothing locked it is the weight times the number of lessons that begin an
over-long stretch. A break confined to the start step (six values for X = 180 where
thirty-seven are open) is exact when X and Y are whole steps and no lock has an edge
between two steps; paired against the free break at A, four pairs each, the count of
teachers over was 3, 2, 0, 2 against 6, 1, 0, 2 (within the noise of the host), so
the smaller search is kept.

THE REVIEW ROUND (2026-11-02, independent review of PR #231; its own numbers marked
*reviewer*). Three things were added to what is measured above.

Search room (*reviewer*, 60 s = production's `SOLVER_MAX_TIME_SECONDS`, eight workers each,
load 30–85, rule A on the eight busiest, teachers over the limit of eight, off → on):
bench school 5→0, 7→1; högstadium on its own 6→4, 7→6, 6→0; högstadium with the pupils'
idle time and the teacher-day rules also on 5→5, 6→8, 6→7 (and on 120 s 8→7, 6→4);
with the pupils' idle time alone 7→7, 6→5; all 26 teachers flagged with both on 5→6, 4→7,
7→6, 8→5, 6→5. The wish works where the search has room and does nothing measurable when
the pupils' idle time is on beside it; the 0–3 of 8 above is the högstadium without
those switches, on 90 s. The same arm run twice gave pupil idle time of 53 000–163 000
minutes, so the cost columns of that run are direction and not measure.

The rerun case, which the review asked to be measured and was only counted before (a school
that has a timetable turns the switch on and generates again with it as `previousLessons`;
`--mode rerun`; criterion written before the run: R1 both arms FEASIBLE 423/423 with an
empty validator, R2 the wish leaves at most four of eight over where the timetable had at
least five, R3 reported with no requirement): the högstadium solved first as it is
(FEASIBLE 423/423, **8 of 8** over rule A), then three pairs of 60 s, eight workers each,
started together, load 22–66. Teachers over / previous slots no lesson of the same
requirement holds any more / teachers' idle minutes, off → on: 8 / 7 / 450 → **1** / 139 / 2 940;
8 / 44 / 600 → **3** / 186 / 3 420; 8 / 16 / 390 → **0** / 93 / 2 610. R1 and R2 met. R3: the wish
moved 139, 186 and 93 of 423 slots (33 %, 44 %, 22 %) where leaving it off moved 7, 44 and
16, so switching it on in the middle of a term and generating again rearranges a fifth to
nearly half of the timetable, not only the flagged teachers' lessons, and the teachers'
idle time rises to the range a fresh generation on today's model gives (2 850–8 340) from
the lower level the previous timetable had. The sample is three pairs on a loaded host.

The reviewer's mutants against the tests: the engine's fourteen (E01–E14): nine killed,
including the five the first tests missed (E05 no night shift, E01 X + 5, E10 the lattice
of starts ignoring Y, E12 locks exactly Y apart, E13 locked stretches merged over the
night), five survive and are equivalent (E02, E03, E09, E11, E14); the gateway's thirty-one
plus six more clauses of `holdsOnlyAConsecutiveLimit` (37): 34 killed, S05 and T06
equivalent, C05 equivalent in practice (`ON_LESSON` stops first); the trigger's T6 (the
write question asked as a read) killed by the new rows of RLS section 288. The two cases
that must never be priced (locks exactly Y apart, an odd and an even week's lessons) have
a test of their own, since the other cases require that something is priced.

### Bästa möjliga schema: a week the rules refuse gets a timetable, and the strict model is untouched

Measured on 2026-11-07 on branch claude/g2-basta-mojliga-schema-ecbec0 (main d497a93a
below it) with `benchmarks/best_effort.py` and `benchmarks/model_identity.py`, on the
shared Mac at load 50-190, so **no wall-clock figure below is a measurement**: every
pair is ONE worker, seed 0, limited in deterministic time (`max_deterministic_time`),
the strict and the relaxed run in two processes at the same moment. Three weeks: the
högstadium week (`hogstadium.py`, 450 pupils, 423 lessons), the same with one teacher's
cap and a post's days set so the week cannot hold them ("impossible"), and three
fuzzed copies of it (`fuzz --seed 1..3`) whose caps and posts are drawn tighter.

**What is new in the engine.** `relaxation: {mode: BEST_EFFORT}` on the request; the
answer carries `deviations` (omitted unless the request carried the mode). Five of the
school's own shaping rules turn from rows into priced slack, mildest first: a subject's
days apart (10 a pair), its cap per day (20 a lesson), a locked room (40 a lesson), a
teacher's cap per day (14 per five minutes) and a post's teaching days (1,200 a day;
the cap was 4 and the day 500 when the figures below were taken, and the review of #285
found that a cap breached by one lesson of 40 or 45 minutes then cost less than a room, so the
two were worked again from the shortest lesson the product allows, 15 minutes: 3 x 14 = 42
is over 40, and a seven-hour day of 84 slots is 1,176, under 1,200; the order is pinned for
every lesson length in `tests/test_best_effort.py`). The
prices are multiplied (`dominating_scale`) above the whole soft objective, so a rule is
broken only when no timetable keeps it. Everything else (a teacher, class, pupil or room
booked twice, the frame times, the walk between sites, lunch and night's rest,
unavailability, a requirement's own room type, capacity and years, lesson lengths,
a block's shared start) is hard in both modes. A week the hard rules alone cannot
hold is refused with the strict words, because the prechecks, the proof and its
explanation and the timeout probes all run on `strip(request)`.

**The strict model is variable for variable what it was** (`model_identity.py`, the base
tree being `git archive d497a93a`): 14 benchmark payloads and 1,746 recorded from every
request the test suite builds a model for, 15,714 builds, `PYTHONHASHSEED=0`, each
build reduced to a sha256 of its serialised proto. Every `validate`, `estimate`, `full`,
`feasible`, `explain`, `diagnosis`, `placeable` and `response` build is identical.
The `solve` kind (every model `solve()` hands the guard) differed on five payloads, all
of them solves that end in a timeout or in an explanation of an infeasible week, and
all five were taken to be the host's load: the five were hashed again on the base tree
twice and on the head once, and the three infeasible ones came out identical on all
three runs (43, 14 and 14 models, one digest each), while the two timeouts differ
between the two runs of the BASE tree itself. The 14 benchmark payloads are identical
in every build.

**Model size and time to the first solution** (`first`, satisfaction model, deterministic
seconds):

| week | strict | relaxed (`variables`, `constraints`) |
|---|---|---|
| högstadium | OPTIMAL 20.07 | FEASIBLE 2.74; 7,372 vs 7,354 variables (+18), 17,958 vs 17,958; full model 10,382 vs 10,364, 27,354 vs 27,354 |
| impossible | INFEASIBLE (proved at 0.01) | FEASIBLE 3.63; +18 variables |
| fuzz 1 / 2 / 3 | REFUSED `TEACHER_DAILY_CAP_TOO_SMALL_FOR_WEEK` in 0.02-0.11 s | FEASIBLE 40.12 / 12.60 / 7.42 |

The slack costs 18 variables on the högstadium week (0.24 %) and no constraint: a
priced rule is the same row with a slack term in it. The relaxed model finds its first
timetable sooner than the strict one on the week the strict one can solve (2.74 against
20.07), and finds one at all on the four weeks the strict one refuses or proves empty.

**Quality of the whole solve** (`solve`, 40 deterministic seconds, one worker):

| week | strict | relaxed |
|---|---|---|
| högstadium | 423/423, nothing gave way, teachers' idle 8,430 min, 2 wishes kept | 423/423, **5 deviations** (153 units), idle 10,020, 1 wish |
| impossible | INFEASIBLE (`CONFLICT_CORE_SUMMARY`) | 423/423, 4 deviations (94), idle 8,820, 1 |
| fuzz 1 | REFUSED (`TEACHER_DAILY_CAP_TOO_SMALL_FOR_WEEK`) | 423/423, 18 deviations (731), idle 10,920, 1 |
| fuzz 2 | REFUSED (same) | 423/423, 17 deviations (701), idle 9,720, 2 |

("Units" add minutes, days, lessons and pairs as the report counts them, and only compare
two runs of one kind.) **The honest reading of the first row:** on a week the strict
solver places cleanly inside the same budget, the relaxed solve at 40 deterministic
seconds on one worker did NOT find that clean timetable and answered with five
deviations; its first solution came at 2.74, the search then spent the rest improving a
priced timetable and did not reach the one that keeps every rule. The mode is meant for
the week Generera has refused (a button under a refused run, and a switch that is off
until the school turns it on), where the strict side has nothing to offer, and a school
whose week Generera places gets nothing from it; but a week that is only HARD for the
strict solver can come back from the mode with deviations a longer search would not
have had. The report says what each deviation would have needed (`needed`), not that no
other timetable keeps the rule. Whether more budget removes the five is the
measurement below; production runs eight workers at 60 s or more.

**Checks that the report is the strict model's own judgement.** `test_best_effort.py`
draws 30 random weeks and asks, for each, whether the strict model accepts the relaxed
timetable's times: it does exactly when `deviations` is empty
(`TestTheReportAgreesWithTheStrictModel`). A fuzzed week the strict mode refuses
carries no `deviations` when the hard rules alone refuse it. Of the ten entries on the
hard list the mode has a test of its own for a class or a teacher booked twice, the frame
times, a teacher marked unavailable and the night's rest, and one for a week that is over
on the list AND over on a hard rule; the walk between sites, a requirement's room type,
capacity and years, lunch and the rasts, lesson lengths, a block's shared start and the
group's own daily cap are held by the same `strip(request)` path and by the strict model's
tests, not by a test of their own in the mode.

**The web bundle**, built and measured on the base (d497a93a) and the branch with
`scripts/bench/bundle-size.mjs` patched to print three decimals: 78 routes in both, the
shared runtime 128.597 of 130 KB in both, the heaviest route `/admin/requirements` at
190.006 KB in both (the gate rounds to 0.1 KB, so it passes 6 bytes above its 190 KB;
G2 does not touch it). Five routes moved, 2 KB in all: `/admin/constraints` +983 B
(181.973 to 182.933, the Skolregler card), `/admin/generate/candidates` +720 B (178.233 to
178.936), `/admin/generate` +315 B, `/admin/schemavisaren` +24 B and `/admin/publishing`
+20 B. No route and no menu row was added.

### Placeringsregler: what three optional rules cost, and what they hold

Three rules a school sets about where its lessons stand, each off until asked
for and soft or hard as the school chooses, except rules 1 and 2, which are
off or soft until a hard one is measured (below) (`app/solver/placement.py`,
`benchmarks/placement_rules.py`): subjects not first or last in the class's
day, at most N different room groups and M different buildings a day, and the
pupils together fitting a shared room. Measured on the högstadium school (450
pupils, 26 teachers, 423 lessons; `hogstadium.py`) against main's model
(`d497a93a`), with the rule's own measure counted by code that shares nothing
with the model.

**The machine could not give a wall-clock answer.** The measurements ran
while eleven other sessions shared the host (load average 60–190 on 8 cores).
Main's own satisfaction model, which finds its first timetable in 8 s on a
quiet machine, took 139–149 s in the same pair as the rule's arm, and the
rule's arm often found nothing in 150 s. A pair measures the load then, not
the rule. So the cost is stated in CP-SAT's **deterministic time** to the first
timetable, which the load does not move: the one-worker search, and the
eight-worker portfolio run in lockstep (`interleave_search`, `INTERLEAVE=8`,
the second the nearer to what a school's Generera does). Wall-clock pairs
with eight workers are to be repeated on a quiet machine before a school
turns a hard rule on; the numbers below are the ratio to main's model on the
same school and seed, one instance per arm.

| arm | rule | satisfaction model (vars / rows) | first timetable, 1 worker | first timetable, 8 workers lockstep |
|---|---|---|---|---|
| off | main's model | 6,735 / 17,094 | 0.70 | 1.67 |
| e1h | idrott not first or last, hard | 9,336 / 22,287 (+39 % / +30 %) | 16.0 (23×) | 7.49 (4.5×) |
| e2h | idrott, slöjd, bild, hemkunskap, hard | 11,280 / 26,175 | 15.2 (22×) | 7.73 (4.6×) |
| r1h | 4 room groups a day for a class, 5 for a teacher, hard | 10,068 / 35,325 (+50 % / +107 %) | 6.59 (9×) | 4.69 (2.8×) |
| b1h | 2 buildings a day, class and teacher, hard | 7,677 / 19,908 (+14 % / +16 %) | 0.75 (1.1×) | 4.88 (2.9×) |
| b2h | the same with each year's classrooms in one house | 7,425 / 22,428 | 0.48 | 6.03 (3.6×) |
| s1h | the two halls shared, 60 seats, hard | 7,069 / 18,632 (+5 % / +9 %) | 0.48 | 3.16 (1.9×) |

The soft arms build nothing in the satisfaction phase (e1s: 6,735 / 17,094,
main's exactly), as the free-day wish and sammanhängande undervisning do; their
cost is in the full model (e1s: 12,351 vars, 31,582 rows against 9,759 and
26,470), which only the objective phase pays. The building arms are the one
exception: a limit on buildings splits the rooms into classes by building in
both phases (`building_key`), so a soft building limit also adds 942
variables to the satisfaction model.

**What the soft rules reach** (`--mode det-full`, the full model on the
eight-worker portfolio in lockstep for 12 deterministic seconds from no
timetable, so a wish is tried with no hint from a first phase; one instance per
arm, so read the counts and not the objectives, which differ by search luck):

| arm | model (vars / rows) | the rule's own count on the best timetable |
|---|---|---|
| off | 9,759 / 26,470 | (main's model: 8 opening and 7 closing lessons of idrott in the first timetable) |
| e1s idrott not first or last, weight 250 | 12,351 / 31,582 | 3 open and 2 close the class's day |
| r1s 4 room groups a class, 5 a teacher | 13,229 / 44,663 | 0 class-days and 0 teacher-days over the limit of places |
| b1s 2 buildings a day | 10,701 / 29,284 | 0 and 0 over the limit of places |
| s1s halls shared, 60 seats | 10,091 / 28,004 | most pupils at once in a hall: 60 of 60 seats, 0 over |

"Tries" is the promise for the soft edge rule, as it is for sammanhängande
undervisning: it halved the lessons at an end of the day in the time it had
and did not take them to zero.

**What each hard rule is defended with.**

* *Not first or last (hard)* costs 4.5× the first timetable with eight
  workers. It is a real constraint: idrott must stand between two other
  lessons of 18 classes, in two halls. A min/max encoding of the day's first
  start and last end (patch kept in the session notes) was measured as the
  alternative and was worse (38.5 deterministic seconds on one worker against
  the pair encoding's 16.0), so the pairs stay. **Hard is therefore not
  offered for this rule.** 4.5× the first timetable is, if the ratio holds for
  the wall clock, about 36 s against main's 8 s on a quiet machine: the
  interval (27–85 s against 8 s, and 0 of 423 full models) in which the hard
  sammanhängande undervisning was dropped (PR #231), and production's limit
  for Generera is 60 s at the floor. The API refuses `HARD` for rule 1 with a
  400 and the code `PLACEMENT_EDGE_HARD_NOT_OFFERED`, the Skolregler card
  offers Av and Mjuk, and the manual says so; the engine still builds it (a
  request that carries `HARD` is solved as measured here). The database
  refuses it too (`LunchSettings_placementEdgeMode_off_or_soft_check`), so a
  school's administrator cannot store it straight against PostgREST, and the
  gateway reads a stored one as SOFT in any case. Offering it later is the
  CHECK (a migration of its own), the card and the API, once it is measured
  on a quiet machine, with eight workers, in parallel with main, through the
  objective phase as well.
* *Different rooms and buildings (hard)* costs 2.8–3.6× with eight workers
  and 9× with one (6.59 deterministic seconds against 0.70), and the
  rumsgräns arm grows the model by 50 % of its variables and 107 % of its
  rows. The model holds the limit it states (0 party-days over, in every
  arm) and no more: counted as changes between neighbouring lessons instead,
  25 of the school's class-days for room groups and 26–34 for buildings
  would be over, because A–B–A–B is two places and three changes. That is
  why the rule says "different" and not "changes". The exact count was
  priced (a literal per lesson, start step and party) at several times the
  model and fell. **Hard is not offered for this rule either**, for four
  reasons. (1) The ratio is at the lower edge of what dropped the hard
  sammanhängande undervisning with eight workers (3.4–10.6×) and inside it
  with one. (2) What dropped that rule was the full model, 0 of 423 solved;
  here the hard arms are measured to the first timetable only, and only the
  soft arms are measured through the objective phase. (3) At main's 8 s on a
  quiet machine 2.8–3.6× is about 22–29 s for the first timetable, leaving
  little of a 60 s limit (the floor in production) for the objective. (4) The
  soft arms held every limit they were measured on (0 class-days and 0
  teacher-days over in r1s and b1s), so a hard limit buys a guarantee and a
  refusal by name and not a better timetable, which for rule 1 it did (the
  soft arm left 3 opening and 2 closing lessons). The API refuses `HARD` for
  rule 2 with a 400 and the code `PLACEMENT_PLACES_HARD_NOT_OFFERED`, the
  database with `LunchSettings_placementPlacesMode_off_or_soft_check`, the
  card offers Av and Mjuk, the manual says so, and the engine still builds
  it.
* *Shared rooms (hard)* is a relaxation of the exclusive room, 1.9× in the
  portfolio and cheaper on one worker; its cumulative has a variable
  capacity in both modes so that an infeasible week can name the room. It is
  the one rule offered hard: the capacity is a physical limit (fire), which a
  soft rule would let be exceeded.

**Beside Bästa möjliga schema (G2).** The two meet in three places and
`tests/test_best_effort_placement.py` pins each. (1) A hard placement rule is
not on G2's list and never gives way: of the three only rule 3 (the pupils of a
shared room within its capacity) is offered hard, so it is among
`relaxation.HARD_RULES` and the Skolregler card's and the manual's "never
gives way" lists, `strip()` leaves `placementRules` in, and a week the hall
cannot hold is refused by name (`SHARED_ROOM_CANNOT_BE_KEPT`) in the mode with
the strict words. A hard rule 1 or 2 that the engine can still be sent (the
gateway never sends one) stays hard in the mode the same way. (2) A soft
placement rule is a price in the soft objective in both modes: the mode builds
its terms once (not twice), and neither prices it nor reports it as a deviation.
(3) A room lock (priced in the mode, so its rooms join the room partition as a
preference set) and a shared room (a class of its own in the same partition)
are built in one `_add_room_allocation` call: three classes of 20 locked to a
hall of 50 give one displaced class and a hall of 40, and a hall of 80 holds all
three with nothing displaced.

**Main's model is unchanged for a school that sets none.**
`benchmarks/model_identity.py` compared main (`d497a93a`) and this branch on
1,738 payloads (the benchmark schools in every variant and every request
main's test suite builds a model for): 15,642 builds, and every
`validate`, `estimate`, `full`, `feasible`, `explain`, `diagnosis` and
`placeable` build is byte for byte equal. Two payloads' `solve` build differ,
and differ between runs of main against itself (14, 10 and 34 solves of one
INFEASIBLE explanation on main, depending on the load of the host), so
they say nothing about this branch.

### Förlagda poster: a lesson the school places before Generera, and a refusal that names it

Measured on 2026-11-08 on branch claude/forlagd-post (main 7a8ccf41 below it) with
`tests/test_placements.py` and `benchmarks/model_identity.py`. **No wall-clock figure
is given**: the Mac was shared with other sessions, and nothing here was meant to be
measured for speed. The feature adds no row to any model.

**What is new in the engine: nothing a model builder reads.** A förläggning reaches
the engine as a `FixedLesson`, and its timplanspost as a requirement with that lesson
taken off its demand — exactly what a lesson locked in the grundschema has always
been. The request gains one optional key, `placements` (which fixed lessons are
förläggningar, and their posts with every lesson to place), read only by the
explanation: a refused week (a precheck's verdict, a proof, Bästa möjliga schema's
refusal on its hard rules) is solved once more with the förläggningar released
(`app/solver/placements.py`), on the satisfaction model and what is left of the
budget and the probe's seconds; a timetable found names each förläggning
(`PLACEMENTS_PROBE_SUMMARY`, `PLACED_LESSON_IN_THE_WAY`, category `PLACEMENT`) above
the refusal's own lines. A TIMEOUT's probes release them as one of their rules
(`PROBE_SOLVED_WITH_PLACEMENTS_RELEASED`). Releasing is a relaxation of the week, so
a week it refuses keeps the refusal it had (pinned in `TestTheName`). A förläggning
never gives way: no released timetable is ever returned, and `HARD_RULES` names it.

**The same request with and without `placements` builds one model**, the full and
the objective-free build byte for byte (`TestTheModel`, `ExportToFile` as
`model_identity.py` hashes it), and a week that holds is answered with the same bytes
on one worker, seed 0.

**Main's model is unchanged for a school that has none.** `model_identity.py`
compared main (`7a8ccf41`, `git archive`) and this branch's tree on 2,041
payloads (the 14 benchmark payloads and the 2,027 every request main's own test suite
builds or validates, harvested from main's tree): 18,369 builds, and every one is
byte for byte equal — `validate`, `estimate`, `full`, `feasible`, `explain`,
`diagnosis`, `placeable`, `response` and the whole of `solve` (1,279 optimal, 59
feasible, 387 infeasible, 2 timeouts and 289 refusals answered alike). The
`solve` build covers the new wrapper too: on a request without `placements` it hands
back the strict or the best-effort answer as it was made.

**`/openapi.json`** against main's: one value added to `ConflictDetail.category`
(`PLACEMENT`), one optional property on `OptimizeScheduleRequest` (`placements`) and
two schemas (`Placements`, `PlacementLock`); nothing removed or changed. (A first
draft named the second `PlacedLesson`, which `app/schemas/rooms.py` already uses;
FastAPI then renamed the existing schema to `app__schemas__rooms__PlacedLesson`, a
change to an existing field, which is why it is not.)

**An engine older than the key** answers 422 at `['body', 'placements']`; the
gateway then sends the same request without it (`callAiEngine`), so the
förläggningar are laid and only a refusal cannot name them. An older gateway never
sends the key.

### Corrections to earlier entries in this document

- An earlier revision said the complexity guard was "pessimistic … not the
  solver's actual capability", implying the solver could hit the target if
  allowed. Lifting the guard disproves that: 0 of 2,880 lessons in 291s.
- `_add_capacity_constraints` skipping the constraint when no room is eligible
  (`if not allowed_indices: continue`) was reported here as a silent-corruption
  bug. It is not: `_validate_request` (`:186-195`) rejects such a payload
  upfront with a specific message, so that branch is unreachable defensive code.
- "Adding the objective destroys the model" is too simple. On the production
  encoding an objective *helps*, because it unlocks CP-SAT's scheduling LNS
  subsolvers; on the fixed encoding it *hurts* at 500 students, where pure
  satisfaction reaches OPTIMAL and the optimising model finds nothing. Both were
  measured. The unifying explanation is the missing margin, not the objective.

### A year's least week, counted with its teachers in it (`week_load.py`)

**Why.** On 2026-11-03 a school's week found no timetable in 60 s, 180 s, 600 s
or 1,200 s (eight workers), and the engine answered `TIMEOUT` with
`PROBE_NOTHING_HELPED`. Years 7-9 each had three to six language groups, the
same three teachers on them, and pupils from nearly every class in each group.
The groups share no pupil with each other, so the class counts (`_clique_hours_verdict`,
`_class_hours_verdict`) let them run side by side and said 80-81 %; one teacher
cannot be in two rooms, so every class sits through them one after the other.
`week_load.py` counts the least time such a year needs with the teachers in the
graph: the weighted fractional chromatic number of the lessons (an edge when two
entries share a pupil, a pair in `groupConflicts` or a teacher), plus each class's
meals, against the union of the year's frame windows. A lower bound by
construction, proved exactly (column generation; every bound is a rational
`sum(weight*dual)/max-independent-set` with the maximum proved by CP-SAT, so a
floating-point slip can lower a bound and never raise it). Above 100 % the week is
refused by name before any model is built (`DEMAND_YEAR_WEEK_SHORT`, the minutes
against the frame and the groups per shared teacher, never the teacher). Above
**85 %** a `TIMEOUT` carries it (`TIGHT_WEEK_TIMEOUT` / `TIGHT_WEEK_LOAD`) instead of
"the week may simply be large".

**The bound on the school's week and its variants** (the 13 weeks of the
investigation; the result column is the investigation's, eight workers, 120-180 s):

| week | bound / frame | result |
| :--- | ---: | :--- |
| original | 97.7 % (year 8) | nothing in 180, 600, 1,200 s |
| frame ends +20 / +40 / +60 / +80 min | 93.5 / 89.6 / 86.0 / 82.7 % | nothing in 120 s |
| changeover 0 | 88.7 % | nothing in 180 s |
| year 8 left out | 96.1 % (year 7) | found at 104 s |
| frame ends +90 min | 81.1 % | found at 90 s |
| own teacher per group (L1) | 81.4 % | found at 92, 117, 165 s |
| own teacher per group + one block per year (L2) | 81.4 % | found at 9.4, 10.3, 10.3, 11.6 s |
| frame ends +120 min | 76.8 % | found at 6.4 s |
| frames of years 7-9 dropped | 63.5 / 64.3 / 62.3 % (years 7 / 8 / 9) | found at 8.4 s |
| no frames | 64.3 % | found at 8.7 s |

The bound reproduces the investigation's own figures (2,115 / 2,150 / 2,075 of
2,200 minutes for years 7 / 8 / 9) to the minute. The benchmark weeks that solve
sit at 77 % (bench school, any size) and 68 % (högstadium, every variant). **The
threshold is 85 %**: every week that found nothing is at 82.7 % or above, and
every week that found a timetable in seconds at 77 % or below, but the edge
(81-83 %) is not separable by a count of lessons — L1 and L2 have the same bound
and differ by a factor of ten because the block is something the search finds
and the count cannot see. Two points above the edge keeps the notice off a
week a block solves in ten seconds.

**Cost** (`week_loads` alone, one core, a host at load 15-30 on eight cores):
the school's week 0.06 s (0.13 s for L1 and L2, which still need column
generation to be cleared); högstadium 0.03-0.04 s; the bench school at 400 /
1,000 / 2,000 pupils 0.007 / 0.02 / 0.05 s, also with the day cut to 16:00
(96 % — a refusal) and 17:00 (86 %). The graph is built for every year that
survives one cheap test (all its weight in a row fits under the threshold), and
a year of several classes rarely does, because the classes run side by side and
that sum lines them up. After it an ordinary year is cheap (a greedy cover under
the threshold needs no linear program); what costs is the graph and its clique
cover, and the deadline does not interrupt them. The review's worst cases within
the lesson cap: 2,000 entries on one teacher 6.2 s, and 416 shared entries of 12
teachers each (4,992 lessons) 4.1 s, on a host at load 29. The clique cover of a
graph of 800 nodes at 90 % density takes 1.3 s. The column generation is capped
at `WEEK_LOAD_SECONDS` (4 s), after which what is proved is said and nothing
more.

**Soundness** (`tests/test_week_load.py`): 40 random graphs of up to nine nodes
against the fractional chromatic number by enumerating every independent set
(`lower <= exact <= upper`, and equal once converged); every edge of the clique
cover is a real edge and every edge is covered; alternating weeks are counted
one real week at a time (an odd-week and an even-week group of one teacher never
queue, in the refusal and in the probe's offer); a meal placed by hand after the
frame closes costs the frame nothing (this caught a first version that refused
such a week); two classes' lessons under one teacher are no pattern and name
nobody.

**Never a false refusal, by exact weeks and by mutants.** The first version of
the file left 15 of the 34 hand mutants of `week_load.py` that the review of #247
made alive, and seven of those survived the 1,369 engine tests too; four of the
seven (M04 the supply of one span only, M08 a meal for a closed day, M23 the
union of windows dropping one window's end, M25 the margin of the widest span
for every entry) refuse a week the model solves. Seven small weeks are
now each counted to the minute and each one the real model finds a timetable
for: two spans with different frames (450 of 620) and a window inside another
(540 of 850), a class closed for a day (480 of 480; open, 495 and impossible),
a meal placed by hand after the frame (480 of 480; unplaced, 510 and
impossible), a post split between two teachers (150 of 150), unrelated parts of
a year (150, not 300) and spans with different margins (150 of 160). An eighth
test counts a meal placed across the frame's end four ways (0, 10, 10 and 30
minutes inside). Against the 34 mutants, one run of the file each: 30 die. The
four that live cannot raise the bound (M13: a meal for a class with no lessons
in the year is no node; M18: rounding of a proved number, at most 1e-6; M32:
the same pupil key left unjoined, only weaker; M34: the pricing time). Of the
seven that survived the whole suite, M04, M08, M12, M23 and M25 now die, each
of a test of its own. `pytest -m slow` also runs a smoke fuzz: 60 random small
weeks, each with its day shortened until the count first refuses it; 58 are
proved impossible by the model and none is solved (of the other two, the
engine's own validation stopped one before the count refused it, and one was
already refused at the longest day). It finds only
gross errors; the review's 3,500-week fuzz found the subtle ones, and the exact
weeks are what keep them found.

**The probe** (`PROBE_SOLVED_WITH_OWN_TEACHERS_AND_BLOCK`): on a tight year with
shared teachers the probe builds the school's own fix — in each year, a teacher
of its own on each group that shares one with another group of the year (an id
made from the entry's, so no real teacher is touched) and the year's groups that
could then run together declared one block — and reports whether the relaxed
week solves. A teacher with a group in each of years 7-9 keeps one group in each
year: the pattern relaxed is a year's groups waiting on one teacher, not a
teacher's every group. A school with odd and even weeks is offered the probe
only for a year tight in a real week (counted a week at a time, as the refusal
is), and a year tight in both weeks is relaxed on the teachers of both. It gets
60 % of `SOLVER_PROBE_SECONDS`.
Measured against the investigation's hand-made fix (L2), paired and started
together on a host at load 9-21, so each had about half the machine: the probe's
relaxed week reached a first timetable in 14.6 s and 14.8 s, L2 in 18.1 s and
18.2 s. Alone on a quiet eight-core host the investigation measured L2 at
9.4-11.6 s. So the probe's week is as easy as the hand-made one, and its 12 s
slice (60 % of the default 20 s; the other rules share the remaining 8 s) fits a
quiet eight-core host and not a loaded or smaller one — there it comes back
unsolved, which says nothing. End to end on the school's week (budget 20 s,
probe 20 s, host at load 20): `TIMEOUT` after 36.8 s, the probe's line at 7.3 s,
the three years at 97 / 96 / 94 % and the three teachers named. **The notice does
not depend on the probe**: it costs 0.1 s before the models are built and is
present on every `TIMEOUT` of a tight year, so the probe is a bonus where the
budget allows and the notice is what a school always gets.

**Phase 1a's cap (`CLEAN_SAT_CAP_SECONDS`, 60 s): measured, not changed.** The
investigation saw phase 1a find nothing in 60 s on seven weeks near the edge
while phase 1b found them 1.2-94 s after its start. Each phase alone, started
together (paired, so host load hits both alike; the host was at load 12-65, so
absolute times are inflated and only the pairs mean anything), first solution:

| week | phase 1a | phase 1b |
| :--- | ---: | ---: |
| högstadium, blocks | 19.9 s | 19.8 s |
| högstadium, no blocks | 43.8 s | 50.1 s |
| bench school, 250 pupils | 3.4 s | 6.6 s |
| bench school, 400 pupils | 10.1 s | 18.4 s |
| bench school, 500 pupils | 67.3 s | 67.6 s |
| the school's week with a teacher each (L1) | nothing in 90 s | 74.7 s |
| bench school, 1,000 pupils | nothing in 90 s | nothing in 150 s |

Phase 1a is as fast or faster than 1b on every week that either solves. A
shorter cap wins only where 1a finds nothing (L1: about 45 s with a 15 s cap) and
loses wherever 1a finds the week between the cap and 60 s (högstadium without
blocks: 15 + 50.1 = 65 s against 43.8 s; with blocks 35 s against 20 s; the
docstring's 500-pupil week at its unloaded 35.4 / 44.4 s: 59 s against 35 s).
Which side of the cap a week falls on moves with the host's speed — the 500-pupil
row above flips sign between an unloaded host and this one — and the engine's
production host is not known. A change that gains on some weeks and loses on
others is not a gain without loss, so the cap stays at 60 s. Not tried, and not
claimed: phases 1a and 1b at once with half the workers each.

## Security & accessibility

| Metric | Target | Measured | Status |
| :--- | :--- | :--- | :--- |
| RLS / tenancy policies | no cross-tenant leak | **all assertions pass** | ✓ |
| API dependency audit | 0 critical/high/moderate | **0 failing** (nothing suppressed; GitHub withdrew the braces and sprintf-js advisories, and minimatch 3.1.5 is outside the range of GHSA-g3hv-75wg-m249; measured 2026-11-04; the Scorecard row has the overrides as of 2026-12-07) | ✓ |
| Mobile dependency audit | 0 critical/high/moderate | **0 failing** (nothing suppressed; zod 4.6.7 is locked by an override under @expo/cli, whose declared ^3.25.76 is outside the advisory's fix, and the override can go with Expo SDK 58; measured 2026-11-05; the Scorecard row has the rest as of 2026-12-07) | ✓ |
| Web dependency audit | 0 critical/high/moderate | **0 / 0 / 0** | ✓ |
| Solver dependency audit (`pip-audit`) | 0 critical/high/moderate | **0 failing** (`pip-audit --strict` on `optimization-engine/requirements.txt`, `ci.yml` → security, on every pull request; the first pass is described below) | ✓ |
| Semgrep SAST | 0 findings | **0 findings** (`semgrep scan --error` with seven rule sets, `ci.yml` → security, on every pull request) | ✓ |
| WCAG 2.1 AA (axe-core) | 0 violations | **0 violations**, 290 tests pass in CI's `a11y` project (2026-11-25; the Scorecard row says what they cover) | ✓ |
| Lighthouse accessibility | 100 | not measured | — |
| Visual diff | ≤ 0.1% variance | **14 tests pass** in `visual` and `visual-mobile` on the `-linux-x64` baselines in CI (2026-11-25); the `-darwin-arm64` set is for local runs | ✓ |

### One real AA violation found and fixed

The axe suite failed on first run with **58 nodes** failing `color-contrast` — all
of them in **dark mode only**; the light theme passed on all six routes. This is
exactly the single-theme regression the dark-mode case was written for.

Cause: `--primary` at `243 85% 68%` measures **4.37:1** against `--card`
(`#131316`), under the 4.5:1 AA floor for normal text. Every `text-primary`
link and label inherited it. Raised to `243 85% 70%` (**4.83:1**), hue and
saturation unchanged — the smallest change that clears the threshold, with the
measurement recorded in a comment beside the token so nobody lowers it blind.

A second failure was **my test being wrong**, not a defect: it asserted the
submit button was the next tab stop after the password field, but the
"forgot password?" link legitimately sits between the password label and its
input. Rewritten to assert reachability and relative order rather than
adjacency, plus a separate check that Enter submits the form. Both now pass.

Everything non-breaking was applied to the API and mobile packages, taking them
from 4 high / 6 moderate and 3 high respectively to **zero**: `postcss`,
`socket.io-parser`, `brace-expansion`, `fast-uri` and `qs`.

**All four packages now report 0 / 0 / 0** — the three npm packages and the
solver's Python dependencies.

**The solver's Python chain — resolved.** `pip-audit --strict` reported 11
advisories across two transitively-pinned packages: `starlette 0.41.3` (nine)
and `protobuf 5.26.1` (two). Neither is a direct dependency — they arrive via
`fastapi` and `ortools`, both of which were pinned to exact versions well
behind their parents' current releases.

Clearing all nine starlette advisories needs **≥1.3.1**, which is a major-line
jump from 0.41. It was viable because modern `fastapi` declares
`starlette>=0.46.0` with no upper bound. Verified in a `python:3.12-slim`
container matching CI — 23/23 engine tests pass on starlette 1.4.1 — and again
by rebuilding the production image, then on `python:3.11-slim`, and
confirming `/health` responds.

One advisory was self-inflicted along the way: an arbitrarily chosen
`pydantic-settings 2.13.0` carried GHSA-4xgf-cpjx-pc3j, caught by re-running
the audit after the first upgrade pass rather than assuming it was done.

**The `jspdf` chain — resolved.** `jspdf` (critical) → `dompurify` (moderate)
and `jspdf-autotable` (high) were the last holdouts, and clearing them meant
two majors: `jspdf` 2 → 4 and `jspdf-autotable` 3 → 5.

Those majors turned out to be **drop-in for this codebase**, which was not
obvious in advance and is the reason it needed verifying rather than merging.
`web/lib/pdf.ts` needed no changes: `autoTable(doc, options)` accepts the same
options shape, and the undocumented `doc.lastAutoTable.finalY` we rely on for
multi-table cursor positioning still exists and still advances correctly.

Verified by generating a real PDF through the exact call sequence
`exportTimetablePdf` uses — three tables, checked `finalY` advanced each time,
and asserted the output carries a `%PDF-` header at a plausible size — then by
a full `next build` to confirm the bundler resolves the new export shape.

Worth recording, because it nearly produced a false alarm: `jspdf-autotable` v5
ships CommonJS with `__esModule: true` and the function on
`module.exports.default`. A bundler honours that marker, so
`(await import("jspdf-autotable")).default` is the function and the app code is
correct. **Node's ESM interop does not** — there the same expression yields
`module.exports`, and the function sits at `.default.default`. A first attempt
at the verification script failed with `autoTable is not a function` and looked
like a broken upgrade; the script was wrong, not the app. Any future Node-side
probe of a browser-only module needs the same care.

Typecheck does not catch this class of problem: `tsc` passed against both the
correct and incorrect interop shapes.

**`next` + `sharp` — resolved.** These were briefly held back. `npm audit fix`
upgrades `next` 16.2.9 → 16.3.0, clearing nine advisories including
GHSA-6gpp-xcg3-4w24, a middleware/proxy bypass specific to App Router apps
using Turbopack with a single locale, which describes this app exactly. But on
16.3.0 with **next-intl 4.13.1** the production build died in page-data
collection with `TypeError: Cannot read properties of undefined (reading
'validationLevel')` — after compilation and typechecking had both passed, and
with no stack frame in application code.

The cause was a version skew, not a Next.js regression: `validationLevel`
appears in `next/dist/server/config-schema.js` only in 16.3.0, so it became a
recognised `next.config` option in that release, and next-intl 4.13.1's plugin
wrapper did not supply it. **next-intl 4.13.3+ does.** The pin is gone; `web`
ran `next ^16.3.0` with `next-intl ^4.13.5` (today `web/package.json` asks for `next ^16.4.5` and `next-intl ^4.13.3`, and the lock has 4.13.5), the build succeeded, and both
`next` and `sharp` are clear.

Worth keeping in mind for the next upgrade: nothing short of a full `npm run
build` catches this class of failure. Compile and typecheck both pass on the
broken combination.

Note on tooling: Stryker, autocannon and `@lhci/cli` are **not** committed
devDependencies. Each carries transitive advisories (`typed-rest-client` → `qs`,
`hyperid`/`uuid`, and `lighthouse` → `@sentry/node` → `cookie` respectively)
that would fail this gate on tools which ship nothing to users. They install
on demand — see the `test:mutation`, `bench:latency` and `lighthouse` scripts —
so `npm audit` can stay at zero tolerance instead of needing an exception list.


The browser suites were written and enumerated cleanly when this section was first written (31 tests: 6 smoke, 9
a11y, 16 visual across desktop and mobile viewports) but had never executed,
because they need a production build; they run in CI now (the Scorecard: 290 tests in the `a11y` project, 14 visual tests and 5 `document-size` checks).

Both axe-core and Lighthouse cover only *automatable* checks. Neither can
establish AA conformance on its own — keyboard traps, focus order and meaningful
alternative text still need a manual pass. A green run means "no automated
violations", and that is all CI should be read as claiming.

---

## Known blockers

2. **Builds are slow here.** `next build` took 87 minutes to compile plus 10
   minutes of typechecking on this machine, and cold ts-jest compiles take ~100s
   (warm: 1s). One earlier build attempt died with
   `TurbopackInternalError … Operation timed out (os error 60)` — a local
   filesystem timeout, not a source error. Budget accordingly or measure on CI.

3. **Visual baselines must come from the platform CI runs** (Linux/Chromium)
   or every diff fails on font rendering alone. They are committed now, 14
   `-linux-x64` and 14 `-darwin-arm64`: run the Regenerate visual baselines job
   in `quality-gates.yml` for the linux set (`npm run test:visual:update` makes
   the local one), then review the images in the PR.

4. **API latency needs a seeded database.** `api-latency.mjs` calls a run
   invalid when more than 1% of any row's attempts fail (non-2xx answers,
   connection errors, timeouts), so it cannot be satisfied against the mocked
   Prisma layer. `quality-gates.yml` brings up `docker-compose.yml`,
   seeds, and mints a token with `scripts/bench/mint-token.mjs`; the seed script
   must create an active `SCHOOL_ADMIN` for that step to find a subject.

5. **The 95% coverage target is not met, and the gates are ratchets.**
   `jest.base.js` (which `jest.config.js` reads) defaults to floors under where
   the suite stands, so CI is green and the gap is in the Scorecard. Set the
   `COVERAGE_MIN` (API) and `ENGINE_COVERAGE_MIN` (solver) repository variables
   to ratchet deliberately — the default never silently weakens.

## Fixed while building this

- `npm run test:e2e` hung forever on any machine without the `watchman` binary
  (jest's haste-map probe never fell back). `watchman: false` is now set in both
  jest configs; discovery went from >180s to 0.9s.
- The e2e module graph was missing `NotificationsModule`, so every e2e suite
  failed to compile after `AttendanceService` gained that dependency. CI on this
  branch was red before any of this work.
- The shared Prisma tx mock vivified symbol lookups, which broke any
  `toHaveBeenCalledWith(tx, …)` assertion inside jest's equality check.
- The API had **no health endpoint**, so nothing could probe the container.
  `GET /health` (liveness, touches nothing) and `GET /health/ready` (readiness,
  checks Postgres) are now served, deliberately split so a database blip cannot
  trigger a cluster-wide restart storm.
- **Stryker could never complete a run.** Its sandbox copies the project into
  `.stryker-tmp`, and unrestricted that meant `optimization-engine/.venv`
  (138M) plus `web/` and `mobile/` `node_modules` (439M + 169M) — it sat at 0%
  CPU indefinitely. The `ignorePatterns` whitelist in `stryker.conf.json` cut a
  run from *never* to 24 seconds.
- A dark-mode WCAG AA contrast violation across 58 nodes (see above).

## Tenancy: the service principal

`withSystemTransaction` was believed to bypass RLS. It cannot — the API
connects as a non-owner and every table has `relrowsecurity`, so with no claims
set queries return **zero rows without erroring**. Three call sites were
affected in three different ways:

- `JwtStrategy` and `RealtimeGateway` — fixed with `withVerifiedSubject`,
  scoping the lookup to the already-verified JWT subject.
- `IntegrationKeyGuard` and the six SS12000 methods — could not be, because
  they authenticate with an `X-API-Key` and have no `auth.uid()` to scope by.
  Every SS12000 endpoint silently returned an empty payload, which an
  integrating system reads as "this school has no data".

Resolved with **service-principal policies** rather than a `BYPASSRLS` role.
The integration key resolves to exactly one school, so the principal is not
cross-tenant — it is "the service acting for school X" — and the policies
enforce in the database what the service layer already intended. A query that
forgets its own `where: { schoolId }` now returns nothing instead of leaking.

Two transaction-local settings drive it, so neither can outlive a transaction
or leak onto a pooled connection:

| Setting | Set by | Grants |
| :--- | :--- | :--- |
| `app.service_key_lookup` | `withServiceKeyLookup` | SELECT/UPDATE on non-revoked `IntegrationApiKeys`, nothing else |
| `app.service_school_id` | `withServicePrincipal` | One school's rows across the seven tables SS12000 touches |

Verified against a real database, as the role the API actually uses:

| Principal | API keys | Users | Schools |
| :--- | ---: | ---: | ---: |
| none (the old broken state) | 0 | 0 | 0 |
| key-lookup only | 1 | 0 | 0 |
| service principal, school A | 0 | 89 (0 from school B) | 1 |

The user count was taken **without a `WHERE` clause**, which is the point: the
policy alone confines it. `scripts/test/run-rls-tests.sh` encodes all of this,
including that the settings do not survive `COMMIT`, and runs per-PR in
`ci.yml`.

## Verification that the gates are not vacuous

A gate that cannot fail is worse than no gate, so each was checked against a
known-bad input rather than assumed working:

- **Visual**: changed `--primary` hue from 243 to 300 and re-ran. The dark-mode
  baseline failed with a diff image; the seven light-mode baselines correctly
  passed, since only the dark token moved. Reverted, 16/16 green again.
- **Accessibility**: the suite failed on first run and caught a real defect
  (58 contrast violations) plus a bug in one of its own assertions.
- **Bundle size**: failed on all 30 routes, with per-route numbers, against the
  flat 150KB budget of §2 (2026-08, before the budget was tiered; it passes all
  93 routes against its tiers now, and still fails the flat one on 83).
- **Coverage / mutation**: both currently report below threshold and exit
  non-zero.
- **RLS policies**: dropping `users_service_select` fails with "saw 0 users for
  its own school"; adding a policy that lets the key-lookup principal read
  `Users` fails with "leaked 90 user rows". Checked in both directions —
  too strict and too permissive — then restored.
- **Solver benchmark**: exits non-zero on the §2 target shape.

Baselines are committed per **platform and CPU architecture** — 28 files, 14
`-darwin-arm64` and 14 `-linux-x64`. CI is configured with
`updateSnapshots: "none"`, so it fails rather than silently writing its own;
that is what makes a missing baseline a failure instead of a free pass.

**What actually decides whether a baseline matches: installed fonts.**
`globals.css` asks for `"Inter", ui-sans-serif, system-ui, -apple-system,
"Segoe UI", …` and Chromium resolves that stack to whatever the machine has.

| Environment | Font families |
| :--- | ---: |
| `mcr.microsoft.com/playwright` image | 29 |
| bare `ubuntu` (what CI's runner starts from) | 3 |

Same OS, same architecture, same browser build — different glyphs, and a
uniform ~1–2% diff on every screenshot that is indistinguishable from a real
regression.

**Generate them on the runner. Nothing else works.** Three local attempts
failed, and the third disproved the first two:

| Attempt | Produced on | Result |
| :--- | :--- | :--- |
| 1 | macOS arm64 | failed on CI |
| 2 | arm64 Linux container (Playwright image) | failed on CI |
| 3 | QEMU-emulated amd64 (Playwright image) | failed on CI with **byte-identical pixel counts to #2** |

That last row is the diagnosis. The attempt-2 and attempt-3 baselines hash
identically, so CPU architecture never affected the output at all — both came
from the Playwright image, and the image's fonts are what differed from CI's.
The `process.arch` suffix in `snapshotPathTemplate` is still worth keeping as
hygiene, but it fixed nothing here.

Each attempt also "verified" green where it was generated, which is worthless:
re-running in the environment that produced the files passes by construction.
The only meaningful verification is a run in the environment that will check
them.

So: run the **Regenerate visual baselines** job in `quality-gates.yml`
(Actions → Quality Gates → Run workflow). It uses ubuntu-latest and
`npx playwright install --with-deps`, exactly as the `web` job does. It
regenerates, re-runs *without* the update flag to prove the files match, and
uploads them as the `visual-baselines-linux-x64` artifact. Download, replace
the `*-linux-x64.png` files, review the images, commit.

A sturdier option, not taken here because it changes how the app looks: ship
Inter as a self-hosted font instead of relying on the system stack. The gate
would then stop depending on the host's font set entirely. That is a design
decision, not a test fix.

The `-darwin-arm64` set stays committed so the gate still works locally on
Apple Silicon; it is never used by CI.

## Known-failing gate, older than the work above

`npm run bench:solver` fails: 11.56 s against a 10 s budget on a 2,000-student
payload. Measured at `4916a39` as well, so it predates the lunch and time-lock
work and is not a regression from it. The benchmark payload carries neither
`groupConflicts` nor `diningSeats`, so it cannot see that work at all — which is
also why it is a poor guard for it. Worth its own investigation, and worth a
payload that exercises what schools actually send.
