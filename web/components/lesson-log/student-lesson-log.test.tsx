import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";
import type { FamilyLesson } from "@/lib/family-schedule";
import { StudentLessonLog } from "./student-lesson-log";

/** The pupil's week's ämne och läxa: the lessons with something written, in the week's order, and nothing else. */

const row = (id: string, date: string, start: string, subject: string, log: Partial<FamilyLesson> = {}): FamilyLesson => ({
  id,
  date,
  start,
  end: "23:00",
  startsAt: `${date}T${start}:00.000Z`,
  endsAt: `${date}T23:00:00.000Z`,
  subjectId: subject,
  subject,
  subjectColor: null,
  room: null,
  teachers: [],
  status: "SCHEDULED",
  substitute: false,
  topic: null,
  homework: null,
  ...log,
});

function renderList(lessons: FamilyLesson[] | undefined, isError = false) {
  return render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <StudentLessonLog lessons={lessons} isError={isError} />
    </NextIntlClientProvider>,
  );
}

describe("StudentLessonLog", () => {
  it("lists the week's lessons with a topic or homework, as the answer orders them, at the school's times", () => {
    renderList([
      row("l-ma", "2026-10-20", "09:00", "Matematik", { topic: "Bråk", homework: "Uppgift 4.1\nUppgift 4.2" }),
      row("l-en", "2026-10-20", "10:00", "Engelska"),
      row("l-sv", "2026-10-21", "08:00", "Svenska", { homework: "Läs kapitel 2" }),
    ]);
    const card = screen.getByRole("region", { name: "Ämne och läxa" });
    const items = within(card).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText("Matematik")).toBeInTheDocument();
    expect(within(items[0]!).getByText("Bråk")).toBeInTheDocument();
    expect(items[0]).toHaveTextContent("tisdag 20 okt. 09:00");
    expect(within(items[1]!).getByText("Svenska")).toBeInTheDocument();
    expect(within(card).queryByText("Engelska")).not.toBeInTheDocument();
  });

  it("says when nothing is written for the week, and when the week could not be read", () => {
    const { unmount } = renderList([row("l-ma", "2026-10-20", "09:00", "Matematik")]);
    expect(screen.getByText("Inget är skrivet för veckans lektioner.")).toBeInTheDocument();
    unmount();
    renderList(undefined, true);
    expect(screen.getByText("Ämne och läxa gick inte att hämta")).toBeInTheDocument();
  });

  it("says nothing while the week is on its way", () => {
    renderList(undefined);
    expect(screen.queryByText("Inget är skrivet för veckans lektioner.")).not.toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });
});
