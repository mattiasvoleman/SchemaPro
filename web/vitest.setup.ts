// Registers the jest-dom matchers on Vitest's expect (toBeInTheDocument,
// toHaveAttribute, …). Importing the /vitest entry also augments the Assertion
// type project-wide, since this file is inside the tsconfig include set.
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, vi } from "vitest";
import { loadProblemCodes } from "@/lib/problem-code-loader";

// The code table is fetched on request (lib/problem-code-loader.ts). A test asks for a sentence at once, as a page does after lib/api.ts has
// waited for the table, so it is here before the first test of a file; problem-code-loader.test.ts starts without it.
await loadProblemCodes();

// Unmount between tests — Vitest does not do this automatically the way
// Jest's testing-library integration does, and leaked DOM makes *ByRole
// queries match the previous test's tree.
afterEach(() => {
  cleanup();
});

// Radix gives focus back from a 0 ms timer as a dialog unmounts (react-focus-scope), and the timer is Node's own, which outlives jsdom. Run after the environment
// is gone it throws "parameter 1 is not of type 'Event'", which fails a run that had passed. So a file's last step is one turn of the timers: hooks run after in
// the reverse of the order they were set, so this one, set first, runs after the file's own.
afterAll(async () => {
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve, 0));
});

// jsdom implements neither the Pointer Capture API nor scrollIntoView, and
// Radix's Select calls both while opening. Without them the listbox never
// mounts and every option query fails with a message about the option rather
// than about the missing DOM method — so the gap is patched once, here,
// instead of being rediscovered in each spec that opens a dropdown.
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => undefined;
}
