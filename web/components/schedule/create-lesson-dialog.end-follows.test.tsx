import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenSlotMatch } from "@/lib/placement-search";
import { CreateLessonDialog, type CreateDraft } from "./create-lesson-dialog";

vi.mock("next-intl", () => ({
  // DateField reads the active locale for its month and weekday names.
  useLocale: () => "sv",
  useTranslations: () => (key: string) => key,
}));

/*
 * Lägg till lektion: End follows Start and the lesson keeps its length, until End has been written by hand. A start moved from 08:00 to 07:00 under an end
 * that stayed at 09:00 saved a lesson of two hours, and nothing said so.
 */

const NONE = "__none__";
const DRAFT: CreateDraft = {
  subjectId: "s1",
  studentGroupId: "g1",
  extraGroupIds: [],
  studentIds: [],
  dayOfWeek: "1",
  startTime: "08:00",
  endTime: "09:00",
  roomId: NONE,
  teacherId: NONE,
  isLocked: true,
  recurrence: "ALL_WEEKS",
  startDate: "",
  endDate: "",
};

function show(first: CreateDraft = DRAFT, slotMatches: OpenSlotMatch[] | null = null) {
  function Held() {
    const [draft, setDraft] = useState<CreateDraft>(first);
    return (
      <CreateLessonDialog
        draft={draft}
        onDraftChange={setDraft}
        onClose={vi.fn()}
        subjects={[]}
        groups={[]}
        rooms={[]}
        teachers={[]}
        students={[]}
        groupById={new Map()}
        teacherById={new Map()}
        slotMatches={slotMatches}
        onSlotMatchesChange={vi.fn()}
        onSearchSlots={vi.fn()}
        onCreate={vi.fn()}
        pending={false}
        none={NONE}
      />
    );
  }
  render(<Held />);
}

const start = () => screen.getByLabelText<HTMLInputElement>("editStart");
const end = () => screen.getByLabelText<HTMLInputElement>("editEnd");
const setStart = (value: string) => fireEvent.change(start(), { target: { value } });
const setEnd = (value: string) => fireEvent.change(end(), { target: { value } });

afterEach(cleanup);

describe("Lägg till lektion: End follows Start", () => {
  it("keeps the lesson's length when Start moves, either way", () => {
    show();
    setStart("07:00");
    expect(end().value).toBe("08:00");
    setStart("13:20");
    expect(end().value).toBe("14:20");
  });

  it("keeps the length of a lesson that is not an hour, as a duplicated one", () => {
    show({ ...DRAFT, startTime: "09:15", endTime: "10:00" });
    setStart("13:00");
    expect(end().value).toBe("13:45");
  });

  it("moves nothing while Start is empty, and keeps the length for the next clock", () => {
    show({ ...DRAFT, endTime: "08:40" });
    setStart("");
    expect(end().value).toBe("08:40");
    setStart("10:00");
    expect(end().value).toBe("10:40");
  });

  // A time field gives a whole clock for each digit of the hour: "1" of 15 is 01:00 for a moment.
  it("does not lose the length to the clocks typed on the way", () => {
    show();
    setStart("01:00");
    setStart("15:00");
    expect(end().value).toBe("16:00");
  });

  it("stops at midnight's last minute and takes the length up again after it", () => {
    show();
    setStart("23:30");
    expect(end().value).toBe("23:59");
    setStart("10:00");
    expect(end().value).toBe("11:00");
  });

  // With Start empty the search was made for End minus midnight: nine hours for 09:00.
  it("can still look for a free time with Start emptied, by the length the window has kept, and not without one", () => {
    const search = () => screen.getByRole<HTMLButtonElement>("button", { name: "slotFinderSearch" });
    show();
    setStart("");
    expect(search().disabled).toBe(false);
    cleanup();
    show({ ...DRAFT, startTime: "" });
    expect(search().disabled).toBe(true);
  });

  it("leaves End where the person wrote it, from then on", () => {
    show();
    setEnd("08:45");
    setStart("07:00");
    expect(end().value).toBe("08:45");
    setStart("08:15");
    expect(end().value).toBe("08:45");
  });

  it("follows again from a proposed time, which sets both clocks", () => {
    show(DRAFT, [{ dayOfWeek: 2, startMinutes: 10 * 60, endMinutes: 10 * 60 + 40, teacherId: "t1", isFallback: false }]);
    setEnd("08:45");
    fireEvent.click(screen.getByRole("button", { name: /10:00/ }));
    expect([start().value, end().value]).toEqual(["10:00", "10:40"]);
    setStart("11:00");
    expect(end().value).toBe("11:40");
  });

  // The length kept from before the proposal is the old one: the proposal's two clocks replace it.
  it("takes the proposal's length over the one it kept before", () => {
    show(DRAFT, [{ dayOfWeek: 2, startMinutes: 10 * 60, endMinutes: 10 * 60 + 40, teacherId: "t1", isFallback: false }]);
    setStart("09:00");
    fireEvent.click(screen.getByRole("button", { name: /10:00/ }));
    setStart("11:00");
    expect(end().value).toBe("11:40");
  });
});
