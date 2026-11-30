import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import type { GateCode, GateItem } from "@/lib/publication-types";
import { GateList } from "./gate-list";

/**
 * A check the page does not know is said in words, never as the raw key `publishing.gates.<CODE>` (g561, after #561 L-5). `t.has` looks a code up in the messages object and follows its
 * prototype chain, so a code that is also the name of a property every object has (`constructor`, `__proto__`) was taken for a known check and shown as the raw key.
 */
const gate = (code: string, severity: GateItem["severity"], labels: string[] = []): GateItem => ({ code: code as GateCode, severity, count: 2, items: labels.map((label) => ({ label })), params: {} });

function textOf(locale: "sv" | "en", code: string, severity: GateItem["severity"] = "INFO", labels: string[] = []): string {
  const { container, unmount } = render(
    <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en} timeZone="Europe/Stockholm" onError={() => undefined}>
      <GateList gates={[gate(code, severity, labels)]} />
    </NextIntlClientProvider>,
  );
  const text = container.textContent ?? "";
  unmount();
  return text;
}

describe("a check the page does not know", () => {
  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "PUB.X", "PUB_FROM_THE_FUTURE", "", "gates"])("%j is said in words, in both languages, and not as a key", (code) => {
    for (const [locale, words] of [["sv", "Ladda om sidan."], ["en", "Reload the page."]] as const) {
      const text = textOf(locale, code);
      expect(text).toContain(words);
      expect(text).not.toContain("publishing.gates");
    }
  });

  it("keeps the labels of what blocks, so that the one who cannot publish is told what stops it", () => {
    const text = textOf("sv", "PUB_FROM_THE_FUTURE", "REFUSE", ["Matematik · 7B"]);
    expect(text).toContain("Stoppar:");
    expect(text).toContain("Matematik · 7B");
  });
});
