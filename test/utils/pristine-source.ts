/**
 * The same path in the repository, when `path` lies in Stryker's sandbox (`<repository>/.stryker-tmp/sandbox-…/…`); else `path` as it is.
 *
 * A spec that reads source as TEXT reads the originals. In the sandbox the files a slice mutates are instrumented: every object, array and string literal of an expression stands inside a conditional,
 * and the file is printed anew. A reader of the source then finds other code than the repository's (on 2026-12-13 `src/common/problems.spec.ts` found no thrower of CANCELLATION_NOT_FOUND, and
 * slice 11's first test run was red before one mutant was tried). The text is the same for every mutant, so a reader of the copy could never catch one either.
 *
 * It also reads a file outside `src/` that the sandbox's list does not name. A file a spec IMPORTS still has to be on that list (src/stryker-sandbox-imports.spec.ts).
 *
 * src/stryker-source-readers.spec.ts holds every spec that parses source to this.
 */
export const pristine = (path: string): string => path.replace(/[\\/]\.stryker-tmp[\\/]sandbox-[^\\/]+(?=[\\/]|$)/, '');
