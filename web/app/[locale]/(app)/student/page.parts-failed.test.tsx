import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import StudentSchedulePage from "./page";

/**
 * A pupil of age's own parts are fetched after the page. A chunk that does not
 * arrive is said, never drawn as a page with nothing to report. Its own file:
 * the page holds on to what an import answered, so a failing one cannot share
 * a file with the tests where it arrives.
 */

vi.mock("@/components/student/own-absence", () => {
  throw new Error("the chunk did not arrive");
});
vi.mock("@/components/student/adult-leave", () => {
  throw new Error("the chunk did not arrive");
});

vi.mock("@/lib/guardian-schedule-queries", () => ({ useFamilySchedule: () => ({ data: undefined, isError: false }) }));
vi.mock("@/lib/queries", () => ({}));
vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({
    profile: { id: "p-1", role: "STUDENT", firstName: "Alva", lastName: "Elev", studentGroupId: "g-41", ofAge: true },
    school: null,
  }),
}));
vi.mock("@/components/lesson-log/student-lesson-log", () => ({ StudentLessonLog: () => null }));
vi.mock("@/components/coming/family-coming-card", () => ({ FamilyComingCard: () => null }));
vi.mock("@/components/teaching-time-card", () => ({ TeachingTimeCard: () => null }));
vi.mock("@/components/school-menu/week-menu", () => ({ WeekMenu: () => null }));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));

describe("a pupil of age whose own parts do not arrive", () => {
  it("is told so for each, and the link to the leave request still has somewhere to go", async () => {
    render(<StudentSchedulePage />);
    expect(await screen.findByText("pupilAbsence.loadFailed")).toBeInTheDocument();
    const leave = await screen.findByText("pupilAbsence.leaveLoadFailed");
    expect(document.getElementById("own-leave-request")).toContainElement(leave);
    expect(screen.getAllByText("pupilAbsence.loadFailedHint")).toHaveLength(2);
  });
});
