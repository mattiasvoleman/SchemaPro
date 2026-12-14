import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { useFormatPercent } from "@/lib/staffing-view";

/** A tjänst's percent is written in the reader's language: the decimal comma is Swedish's (g451 L-2). */
describe("useFormatPercent", () => {
  const format = (locale: string) =>
    renderHook(() => useFormatPercent(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <NextIntlClientProvider locale={locale} messages={{}} timeZone="Europe/Stockholm">
          {children}
        </NextIntlClientProvider>
      ),
    }).result.current;

  it("writes a comma in Swedish and a point in English, and drops a trailing zero in both", () => {
    expect([format("sv")(53.333), format("sv")(80)]).toEqual(["53,3", "80"]);
    expect([format("en")(53.333), format("en")(80)]).toEqual(["53.3", "80"]);
  });

  it("takes the value alone, so that it can be passed to map", () => {
    expect([80, 50.5].map(format("en"))).toEqual(["80", "50.5"]);
  });
});
