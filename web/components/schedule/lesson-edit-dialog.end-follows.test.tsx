import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MasterLesson } from "@/lib/types";
import { LessonEditDialog, type LessonEditDraft } from "./lesson-edit-dialog";

/*
 * Justera lektion: End follows Start and the lesson keeps the length it has, until End has been written by hand. The lesson is already on the pupils'
 * schedules, and a start moved from 14:30 to 13:00 under an end that stayed at 15:30 saved a lesson of two and a half hours without saying so.
 */
vi.mock("@/lib/api", () => ({ api: { post: vi.fn(() => new Promise(() => {})), get: vi.fn(() => new Promise(() => {})) } }));
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});

const NONE = "__none__";
const LESSON = {
  id: "l-1",
  academicYearId: "y1",
  subjectId: "Ma",
  studentGroupId: "7A",
  teacherId: "anna",
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1,
  startTime: "14:30:00",
  endTime: "15:10:00",
  isLocked: false,
  isParked: false,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  extraGroupIds: [],
  studentIds: [],
} as MasterLesson;
const DRAFT: LessonEditDraft = {
  dayOfWeek: "1",
  startTime: "14:30",
  endTime: "15:10",
  roomId: NONE,
  teacherId: "anna",
  isLocked: false,
  recurrence: "ALL_WEEKS",
  startDate: "",
  endDate: "",
};

function show() {
  function Held() {
    const [draft, setDraft] = useState<LessonEditDraft>(DRAFT);
    return (
      <LessonEditDialog
        open
        lesson={LESSON}
        onOpenChange={() => {}}
        lessonName="Matematik 7A"
        draft={draft}
        onDraftChange={setDraft}
        rooms={[]}
        teachers={[]}
        onDelete={() => {}}
        deletePending={false}
        onDuplicate={() => {}}
        onPark={() => {}}
        onSuggestSwaps={() => {}}
        onShowBeside={() => {}}
        onCancel={() => {}}
        onSave={() => {}}
        savePending={false}
        none={NONE}
      />
    );
  }
  render(<Held />);
}

const start = () => screen.getByLabelText<HTMLInputElement>("Start");
const end = () => screen.getByLabelText<HTMLInputElement>("Slut");
const setStart = (value: string) => fireEvent.change(start(), { target: { value } });
const setEnd = (value: string) => fireEvent.change(end(), { target: { value } });

afterEach(cleanup);

describe("Justera lektion: End follows Start", () => {
  it("keeps the length the lesson has when Start moves, either way, and finds the lesson's own end again at its own start", () => {
    show();
    setStart("13:00");
    expect(end().value).toBe("13:40");
    setStart("15:20");
    expect(end().value).toBe("16:00");
    setStart("14:30");
    expect(end().value).toBe("15:10");
  });

  it("says the other length beside the fields when they differ from the lesson's own, and only then", () => {
    show();
    setStart("13:00");
    expect(screen.queryByText(/min, var/)).toBeNull();
    setEnd("14:00");
    expect(screen.getByText("60 min, var 40").id).toBe("edit-length");
    expect(end().getAttribute("aria-describedby")).toContain("edit-length");
    setEnd("13:40");
    expect(screen.queryByText(/min, var/)).toBeNull();
    expect(end().getAttribute("aria-describedby") ?? "").not.toContain("edit-length");
  });

  it("leaves End where the person wrote it, from then on", () => {
    show();
    setEnd("15:30");
    setStart("13:00");
    expect(end().value).toBe("15:30");
    setStart("08:00");
    expect(end().value).toBe("15:30");
  });
});
