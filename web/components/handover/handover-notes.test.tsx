import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { NOTE_CODES } from "@/lib/teacher-handover";
import type { HandoverPreviewView } from "@/lib/teacher-handover-types";
import { HandoverPreview } from "./handover-preview";

/*
 * EVERY NOTE PRÖVA CAN GIVE, DRAWN (L2e, g830 H1): each code with the params the gateway sends (src/teacher-handover/teacher-handover.service.ts), in the two languages' own texts. A clock read as a
 * date threw and took the whole check with it, and nothing drew the note.
 */

/** The params by code, as the gateway writes them. A code added to NOTE_CODES without a line here fails the first test. */
const GIVEN: Record<(typeof NOTE_CODES)[number], Record<string, string | number>> = {
  DATE_BEFORE_YEAR: { start: "2026-08-17" },
  DATE_IN_PAST: { today: "2026-12-28" },
  PLANNED_LOAD_WHOLE_YEAR: { posts: 2 },
  CUT_LESSONS_KEPT: { count: 2 },
  PLACED_LESSONS: { count: 1 },
  PLACED_LESSON_REFUSES_GENERATE: { count: 1 },
  BLOCK_LESSONS: { count: 3 },
  PARKED_LESSONS: { count: 1 },
  SUCCESSOR_ALREADY_ON: { count: 1 },
  MANUAL_ROWS: { count: 4 },
  LEAVING_SUBSTITUTES: { count: 1 },
  LEAVING_ABSENCES: { count: 1 },
  DRAFT_ROWS_FOLLOW_PUBLISH: {},
  DRAFT_BUSY_ROWS_FOLLOW_PUBLISH: { count: 1 },
  DIRECT_ASK: { validFrom: "2027-01-11", validTo: "2027-06-11" },
  SHARED_LESSONS: { count: 1 },
  TRAVEL_TIME_SHORT: { party: "TEACHER", name: "Bo Alm", from: "Norra", to: "Södra", minutes: 15, gap: 5, other: "Matematik", time: "09:00–10:00" },
  LESSON_ON_PLACEMENT: { subjectName: "Slöjd", groupName: "7B", day: 1, start: "10:00", near: 0, placedSubject: "Matematik", placedClass: "7A", placedStart: "10:30", placedEnd: "11:30" },
  PLACEMENTS_CLASH: { day: 1, placedSubject: "Matematik", placedClass: "7A", start: "10:00", end: "11:00", otherSubject: "NO", otherClass: "7B", otherStart: "10:30", otherEnd: "11:30" },
  SUCCESSOR_ABSENT: { count: 2, first: "2027-01-12" },
  REFUSED_ON_WHOLE_YEAR: {},
  LUNCH_BREAK_TAKEN: { noBreak: 1, className: "7A", day: 1, minutes: 30, windowStart: "10:30", windowEnd: "13:00" },
  POST_KEPT_SHARED: { group: "7A", subject: "Matematik" },
  CLASSES_KEPT: { count: 1 },
  ONE_NOTICE_PER_PERSON: {},
};

const figure = { minutes: 600, target: 900, status: "UNDER" as const };
const preview = (code: (typeof NOTE_CODES)[number]): HandoverPreviewView => ({
  hash: "h1",
  academicYearId: "y1",
  fromDate: "2027-01-11",
  today: "2026-12-28",
  mode: "DIRECT",
  fromTeacher: { id: "from", firstName: "Anna", lastName: "Ek" },
  toTeacher: { id: "to", firstName: "Bo", lastName: "Alm" },
  canRun: true,
  summary: { posts: 1, lessons: 1, lessonsClashing: 0, lessonsGoing: 1, duties: 0, shifts: 0, classes: 0, exams: 0 },
  notes: [{ code, params: GIVEN[code] }],
  posts: [],
  lessons: [],
  duties: [],
  shifts: [],
  classes: [],
  exams: [],
  calendar: { takenOver: 0, becomesOrdinary: 0, otherSubstitute: 0, passed: 0, passedWithAttendance: 0, manual: 0, leavingSubstitutes: 0, cancelled: 0, clashing: 0, busy: 0, staying: 0, busyRows: [] },
  load: { periodsHidden: false, successor: { before: figure, year: figure, fromDate: figure }, leaving: { before: figure, year: figure, fromDate: figure }, yearFindings: [], fromDateFindings: [] },
});

describe.each([
  ["sv", sv],
  ["en", en],
] as const)("Prövas upplysningar ritade (%s)", (locale, messages) => {
  it("has params written down for every code", () => {
    expect(Object.keys(GIVEN).sort()).toEqual([...NOTE_CODES].sort());
  });

  it.each(NOTE_CODES)("draws the note %s as a sentence", (code) => {
    const onError = vi.fn();
    render(
      <NextIntlClientProvider locale={locale} messages={messages as never} onError={onError}>
        <HandoverPreview preview={preview(code)} checking={false} onPosts={null} onLessons={null} onDuties={null} onShifts={null} onClasses={null} onExams={null} />
      </NextIntlClientProvider>,
    );
    // The notes are the first list of the check; the load has items of its own after it.
    const sentence = screen.getAllByRole("listitem")[0]!.textContent!;
    expect(sentence).not.toContain("Anna Ek:");
    expect(sentence.length).toBeGreaterThan(20);
    expect(sentence).not.toMatch(/[{}]|note\.|teacherHandover|Invalid Date/);
    expect(onError).not.toHaveBeenCalled();
  });
});
