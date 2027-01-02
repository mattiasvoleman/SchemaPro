import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import { RemovedLessons } from "./removed-lessons";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import type { RemovedLesson } from "@/lib/queries";

const LESSONS: RemovedLesson[] = [
  { date: "2027-02-23", startTime: "08:00", subjectName: "Matematik", groupName: "8A", kind: "EXTRA" },
  { date: "2027-02-24", startTime: "13:15", subjectName: "Engelska", groupName: "9B", kind: "MOVED" },
];

const show = (lessons: RemovedLesson[], options: { locale?: "sv" | "en"; preview?: boolean; zone?: string } = {}) =>
  render(
    <NextIntlClientProvider locale={options.locale ?? "sv"} messages={options.locale === "en" ? en : sv} timeZone={options.zone ?? "Europe/Stockholm"}>
      <RemovedLessons lessons={lessons} preview={options.preview} />
    </NextIntlClientProvider>,
  );

describe("RemovedLessons", () => {
  it("names each lesson with its day, its clock, what it was, and whether it was added or moved there", () => {
    show(LESSONS);
    expect(screen.getByText("Bland de borttagna fanns 2 extra eller ditflyttade lektioner:")).toBeInTheDocument();
    const rows = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^tis\.? 23 feb\.? 08:00 Matematik, 8A \(extra lektion\)$/),
      expect.stringMatching(/^ons\.? 24 feb\.? 13:15 Engelska, 9B \(flyttad dit\)$/),
    ]);
  });

  it("speaks of what is about to happen before a save", () => {
    show(LESSONS.slice(0, 1), { preview: true, locale: "en" });
    expect(screen.getByText("Among those to be removed is one extra lesson, or one moved to that day:")).toBeInTheDocument();
    expect(screen.getByText(/23 Feb 08:00 Matematik, 8A \(extra lesson\)$/)).toBeInTheDocument();
  });

  it("says nothing when there is none", () => {
    const { container } = show([]);
    expect(container).toBeEmptyDOMElement();
  });
});
