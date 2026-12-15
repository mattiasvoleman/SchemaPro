import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { CreateLessonDialog, type CreateDraft } from "./create-lesson-dialog";
import sv from "@/messages/sv.json";

/*
 * The door for "Vad kan ligga här?" (E19) is in the dialog a click on empty time opens, and says the day and the clock the click was made at: the
 * fields' own, which the schemaläggare may change before asking. A page that gives it no `whatFits` (a reader who cannot write) has no door.
 */
const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post } }));

const NONE = "__none__";
const DRAFT: CreateDraft = { subjectId: "", studentGroupId: "", extraGroupIds: [], studentIds: [], dayOfWeek: "3", startTime: "10:15", endTime: "11:15", roomId: NONE, teacherId: NONE, isLocked: true, recurrence: "ALL_WEEKS", startDate: "", endDate: "" };

function show(whatFits?: React.ComponentProps<typeof CreateLessonDialog>["whatFits"]) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale="sv" messages={sv as never} timeZone="Europe/Stockholm">
        <CreateLessonDialog
          draft={DRAFT}
          onDraftChange={vi.fn()}
          onClose={vi.fn()}
          subjects={[]}
          groups={[]}
          rooms={[]}
          teachers={[]}
          students={[]}
          groupById={new Map()}
          teacherById={new Map()}
          slotMatches={null}
          onSlotMatchesChange={vi.fn()}
          onSearchSlots={vi.fn()}
          onCreate={vi.fn()}
          pending={false}
          none={NONE}
          whatFits={whatFits}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  get.mockReset();
  post.mockReset();
});

describe("Lägg till lektion and Vad kan ligga här?", () => {
  it("has the door, naming the day and the clock of the click, and asks nothing until it is opened", () => {
    show({ yearId: "y1", revision: 1, onLaid: vi.fn() });
    expect(screen.getByText("Vad kan ligga här?")).toBeInTheDocument();
    expect(screen.getByText(/Onsdag 10:15/)).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("reads the tray when the door is opened", async () => {
    get.mockResolvedValue({ academicYearId: "y1", bricks: [], tally: { lessons: 0, laid: 0, placedByRow: 0, left: 0 }, groups: [] });
    show({ yearId: "y1", revision: 1, onLaid: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "Fråga" }));
    await waitFor(() => expect(get).toHaveBeenCalledWith("/api/v1/board-tray?academicYearId=y1"));
    expect(await screen.findByText("Allt är lagt: det finns inga brickor att lägga.")).toBeInTheDocument();
  });

  it("has no door when the page gives none", () => {
    show(undefined);
    expect(screen.queryByText("Vad kan ligga här?")).toBeNull();
  });
});
