import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { outcomeUnknown } from "@/lib/mass-edit";

/* Whether a write may have been written although the page got no good answer: no answer at all (status 0) and every 5xx, 500 itself among them. A refusal (4xx) says nothing was written (g564). */
describe("outcomeUnknown", () => {
  it.each([[0, true], [500, true], [502, true], [503, true], [499, false], [400, false], [404, false], [409, false]])("status %i is %s", (status, unknown) => {
    expect(outcomeUnknown(new ApiError(status, "x"))).toBe(unknown);
  });

  it("is false for what is not an ApiError", () => {
    expect(outcomeUnknown(new Error("x"))).toBe(false);
    expect(outcomeUnknown(undefined)).toBe(false);
  });
});
