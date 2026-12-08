import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";
import { OverviewView } from "./overview";

/*
 * ÖVERSIKTEN (E8, g652 F8): B on a block shows the lesson beside the board, or under it, out of sight, below 1536 px. The overview has no status line, so a screen reader that pressed B was told
 * nothing and the focus stayed on the block: the overview has a live region of its own that says what B did, in the board's words, and where the view went.
 */
const lesson = (id: string, group: string): MasterLesson =>
  ({
    id, academicYearId: "y1", subjectId: "ma", studentGroupId: group, teacherId: `t-${id}`, coTeacherId: null, roomId: null, dayOfWeek: 2, startTime: "08:00:00", endTime: "09:00:00",
    isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [],
  }) as MasterLesson;
const toGrid = (l: MasterLesson): TimetableLesson => ({ id: l.id, dayOfWeek: l.dayOfWeek, startMinutes: 480, endMinutes: 540, title: "Matematik", color: "#2563eb", locked: false, recurrenceNote: undefined }) as TimetableLesson;
const names = { group: (id: string) => ({ g7a: "7A", g7b: "7B" })[id], teacher: (id: string) => id, room: (id: string) => id };

const screenOf = (width: number) =>
  vi.stubGlobal("matchMedia", (query: string) => {
    const min = /min-width: (\d+)px/.exec(query);
    return { matches: min ? width >= Number(min[1]) : false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
  });
afterEach(() => vi.unstubAllGlobals());

const drawn = (onBeside = vi.fn()) => {
  render(
    <NextIntlClientProvider locale="sv" messages={sv}>
      <OverviewView lessons={[lesson("a", "g7a"), lesson("b", "g7b")]} toGrid={toGrid} per="group" names={names} selectedIds={new Set()} onToggleSelect={vi.fn()} onBeside={onBeside} />
    </NextIntlClientProvider>,
  );
  return { onBeside, status: () => document.querySelector("[data-overview-status]")! };
};
const bar = (id: string) => document.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`)!;

describe("B on a block of the overview", () => {
  it("says where the view went, in a live region of the overview's own: under the board below 1536 px", async () => {
    screenOf(1280);
    const { onBeside, status } = drawn();
    expect(status().getAttribute("aria-live")).toBe("polite");
    expect(status().getAttribute("role")).toBe("status");
    expect(status()).toHaveTextContent("");
    bar("b").focus();
    await userEvent.setup().keyboard("b");
    expect(onBeside).toHaveBeenCalledWith("b");
    expect(status()).toHaveTextContent("Visar Matematik 7B under brädet.");
  });

  it("says beside the board from 1536 px", async () => {
    screenOf(1600);
    const { status } = drawn();
    bar("a").focus();
    await userEvent.setup().keyboard("B");
    expect(status()).toHaveTextContent("Visar Matematik 7A bredvid brädet.");
  });

  it("is silent where B is not offered (no handler), and does not say it for another key", async () => {
    screenOf(1280);
    render(
      <NextIntlClientProvider locale="sv" messages={sv}>
        <OverviewView lessons={[lesson("a", "g7a")]} toGrid={toGrid} per="group" names={names} selectedIds={new Set()} onToggleSelect={vi.fn()} />
      </NextIntlClientProvider>,
    );
    bar("a").focus();
    await userEvent.setup().keyboard("b");
    expect(document.querySelector("[data-overview-status]")).toHaveTextContent("");
    expect(screen.queryByText(/Visar/)).toBeNull();
  });
});
