import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { MasterLesson } from "@/lib/types";
import { LessonEditDialog, type LessonEditDraft } from "./lesson-edit-dialog";

/*
 * An exemption (Undantag med flit) is for the time it was given for, and the weeks are part of the time: a change of Veckor puts the answer back to what the lesson
 * has, as a change of the clock does (lesson-edit-dialog.exemption-time.test.tsx), so that Spara sends `exempt: []` and the question is asked again. The manual (5.3, Lägg ändå) says it.
 */
vi.mock("@/lib/api", () => ({ api: { post: vi.fn(() => new Promise(() => {})) } }));
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});

const NONE = "__none__";
const exempt = {
  id: "l-1",
  academicYearId: "y1",
  subjectId: "Ma",
  studentGroupId: "7A",
  teacherId: "anna",
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1,
  startTime: "14:30:00",
  endTime: "15:30:00",
  isLocked: true,
  isParked: false,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  extraGroupIds: [],
  studentIds: [],
  exemptFrom: ["FRAME"],
} as MasterLesson;
const atBase: LessonEditDraft = {
  dayOfWeek: "1",
  startTime: "14:30",
  endTime: "15:30",
  roomId: NONE,
  teacherId: "anna",
  isLocked: true,
  recurrence: "ALL_WEEKS",
  startDate: "",
  endDate: "",
  exempt: ["FRAME"],
};

const draw = (draft: LessonEditDraft) => {
  const changed = vi.fn();
  render(
    <LessonEditDialog
      open
      lesson={exempt}
      onOpenChange={() => {}}
      lessonName="Matematik 7A"
      draft={draft}
      onDraftChange={changed}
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
    />,
  );
  return changed;
};

describe("an exemption is for the weeks it was given for too", () => {
  it("lets go of the lesson's exemption when Veckor is set to udda veckor, and keeps the lock as the lesson has it", async () => {
    const changed = draw(atBase);
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Veckor" }));
    await user.click(screen.getByRole("option", { name: "Udda veckor" }));
    expect(changed).toHaveBeenCalledWith({ ...atBase, recurrence: "ODD_WEEKS", exempt: [] });
  });
});
