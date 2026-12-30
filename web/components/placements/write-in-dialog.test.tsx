import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { DirectReachDeclined } from "@/lib/direct-reach";
import type { WriteInAnswer, WriteInNotWritten } from "@/lib/placement-write-in";
import { WriteInDialog } from "./write-in-dialog";

/*
 * Skriv in förläggningarna (E4b), the dialog: what a write would do is read before anything is written, each förläggning left is named with its reason, and the write is the scheduler's own press, after the question
 * the school is asked once in Direkt. The requests are spies; the words are the catalogue's keys echoed with their figures.
 */

const requests = vi.hoisted(() => ({ preview: vi.fn(), write: vi.fn(), invalidate: vi.fn(), running: vi.fn() }));
vi.mock("@/lib/placement-write-in", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/placement-write-in")>()),
  fetchWriteInPreview: requests.preview,
  writeIn: requests.write,
  invalidateAfterWriteIn: requests.invalidate,
  fetchGenerateRunning: requests.running,
}));
/** The question before a change in Direkt: answered yes by default, and a test makes it say no. */
const reach = vi.hoisted(() => ({ ask: vi.fn(async (run: () => Promise<unknown>) => run()), question: null as React.ReactNode }));
vi.mock("@/lib/use-direct-reach-ask", () => ({ useDirectReachAsk: () => ({ ask: reach.ask, question: reach.question }) }));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, ...rest }: { children: React.ReactNode }) => <a {...rest}>{children}</a>,
}));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () =>
    Object.assign((key: string, values?: Record<string, unknown>) => (values ? `${key}(${Object.values(values).join("|")})` : key), { has: () => true }),
}));

const YEAR = { id: "y-1", name: "2026/27", isActive: true };
const answer = (over: Partial<WriteInAnswer> = {}): WriteInAnswer => ({
  academicYearId: "y-1",
  preview: true,
  lessonsWritten: 12,
  lessonsReplaced: 0,
  calendarLessonsRemoved: 0,
  postsWritten: 5,
  notWritten: [],
  safetyVersionId: null,
  ...over,
});
const left = (over: Partial<WriteInNotWritten>): WriteInNotWritten => ({ rowId: "row-1", requirementId: "post-1", reason: "NO_ROOM", ...over });
const nameOf = (entry: WriteInNotWritten): string => `name of ${entry.rowId}`;

const renderDialog = (onClose = vi.fn()) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WriteInDialog year={YEAR} nameOf={nameOf} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { onClose };
};
const confirm = () => screen.getByRole("button", { name: /^(confirm|writing)$/ });

beforeEach(() => {
  requests.preview.mockReset().mockResolvedValue(answer());
  requests.write.mockReset().mockResolvedValue(answer({ preview: false, safetyVersionId: "v-1" }));
  requests.invalidate.mockReset().mockResolvedValue(undefined);
  requests.running.mockReset().mockResolvedValue(false);
  reach.ask.mockClear();
  reach.question = null;
});
afterEach(() => cleanup());

describe("the dialog of Skriv in förläggningarna", () => {
  it("reads what a write would do for the year, says it, and writes nothing before it is pressed", async () => {
    renderDialog();

    expect(await screen.findByText("willWrite(12|5)")).toBeInTheDocument();
    expect(requests.preview).toHaveBeenCalledWith("y-1");
    expect(requests.write).not.toHaveBeenCalled();
    expect(screen.getByText("willRestorePoint")).toBeInTheDocument();
    expect(screen.queryByText(/willReplace/)).toBeNull();
    expect(screen.queryByText(/willRemoveCalendar/)).toBeNull();
  });

  it("reads the preview again each time the dialog is opened, whatever the page's client has kept: a preview an hour old is not what a write does", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const open = () =>
      render(
        <QueryClientProvider client={client}>
          <WriteInDialog year={YEAR} nameOf={nameOf} onClose={() => undefined} />
        </QueryClientProvider>,
      );
    const first = open();
    await screen.findByText("willWrite(12|5)");
    first.unmount();

    requests.preview.mockResolvedValue(answer({ lessonsWritten: 20, postsWritten: 7 }));
    open();

    expect(await screen.findByText("willWrite(20|7)")).toBeInTheDocument();
    expect(requests.preview).toHaveBeenCalledTimes(2);
  });

  it("says what the write replaces and takes off the calendar, when it does", async () => {
    requests.preview.mockResolvedValue(answer({ lessonsReplaced: 3, calendarLessonsRemoved: 14 }));
    renderDialog();

    expect(await screen.findByText("willReplace(3)")).toBeInTheDocument();
    expect(screen.getByText("willRemoveCalendar(14)")).toBeInTheDocument();
  });

  it("names every förläggning that is left, by the page's name for it, with the reason: the week's verdict, the room the generator would not take, no room, and a block", async () => {
    requests.preview.mockResolvedValue(
      answer({
        notWritten: [
          left({ rowId: "row-a", reason: "REFUSED", verdict: { reason: "ROOM", params: { day: 2 } } }),
          left({ rowId: "row-b", reason: "REFUSED", verdict: { reason: "BOARD_ROOM_NOT_ALLOWED", params: { roomId: "r1", reason: "SEATS" } } }),
          left({ rowId: "row-c", reason: "REFUSED", verdict: { reason: "BOARD_ROOM_NOT_ALLOWED", params: { roomId: "r1", reason: "LOCK" } } }),
          left({ rowId: "row-d", reason: "REFUSED", verdict: { reason: "BOARD_ROOM_NOT_ALLOWED", params: { roomId: "r1", reason: "SOMETHING_NEW" } } }),
          left({ rowId: "row-e", reason: "REFUSED" }),
          left({ rowId: "row-f", reason: "NO_ROOM" }),
          left({ rowId: "row-g", reason: "BLOCK", requirementId: undefined, blockId: "b-1" }),
          left({ rowId: "row-h", reason: "PARKED" }),
        ],
      }),
    );
    renderDialog();

    const lines = (await screen.findAllByTestId("write-in-left")).map((line) => line.textContent);
    expect(lines).toEqual([
      "name of row-a: verdict.ROOM(2)",
      "name of row-b: roomNotAllowed.SEATS",
      "name of row-c: roomNotAllowed.LOCK",
      "name of row-d: roomNotAllowed.OTHER",
      "name of row-e: left.REFUSED",
      "name of row-f: left.NO_ROOM",
      "name of row-g: left.BLOCK",
      "name of row-h: left.PARKED",
    ]);
    expect(screen.getByText("leftTitle(8)")).toBeInTheDocument();
    // How many for each reason, before the lines: five the week does not hold, one with no room, one of a block.
    expect(screen.getByTestId("write-in-summary").textContent).toBe("leftSummary.REFUSED(5) · leftSummary.NO_ROOM(1) · leftSummary.BLOCK(1) · leftSummary.PARKED(1)");
  });

  it("says what is left as left before the press and as was left after it: the heading changes tense with the write", async () => {
    requests.preview.mockResolvedValue(answer({ notWritten: [left({})] }));
    requests.write.mockResolvedValue(answer({ preview: false, safetyVersionId: "v-1", notWritten: [left({})] }));
    renderDialog();
    const user = userEvent.setup();

    expect(await screen.findByText("leftTitle(1)")).toBeInTheDocument();
    await user.click(confirm());

    expect(await screen.findByText("leftTitleWritten(1)")).toBeInTheDocument();
    expect(screen.queryByText("leftTitle(1)")).toBeNull();
  });

  it("is switched off when nothing can be written, and says so, and still names what is left", async () => {
    requests.preview.mockResolvedValue(answer({ lessonsWritten: 0, postsWritten: 0, notWritten: [left({})] }));
    renderDialog();

    expect(await screen.findByText("nothingToWrite")).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
    expect(screen.getAllByTestId("write-in-left")).toHaveLength(1);
  });

  it("is not switched off for a write that only replaces lessons: nothing new but a row moved", async () => {
    requests.preview.mockResolvedValue(answer({ lessonsWritten: 0, postsWritten: 0, lessonsReplaced: 2 }));
    renderDialog();

    expect(await screen.findByText("willRemove(2)")).toBeInTheDocument();
    expect(screen.queryByText("willWrite(0|0)")).toBeNull();
    expect(screen.queryByText("willReplace(2)")).toBeNull();
    expect(confirm()).toBeEnabled();
  });

  it("says what was taken away when a write only removed what an earlier one wrote, not that zero lessons were written", async () => {
    requests.preview.mockResolvedValue(answer({ lessonsWritten: 0, postsWritten: 0, lessonsReplaced: 2 }));
    requests.write.mockResolvedValue(answer({ preview: false, lessonsWritten: 0, postsWritten: 0, lessonsReplaced: 2 }));
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willRemove(2)");

    await user.click(confirm());

    expect(await screen.findByText("removed(2)")).toBeInTheDocument();
    expect(screen.queryByText("written(0|0)")).toBeNull();
    expect(screen.queryByText("replaced(2)")).toBeNull();
  });

  it("says that the preview could not be read, and writes nothing from it", async () => {
    requests.preview.mockRejectedValue(new ApiError(500, "x", "X", {}));
    renderDialog();

    expect(await screen.findByText("previewFailed")).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
  });

  it("says which classes the written week leaves without their lunch break (L1b)", async () => {
    requests.write.mockResolvedValue(answer({ preview: false, safetyVersionId: "v-1", warnings: [{ code: "LUNCH_BREAK_TAKEN", params: { className: "7A", day: 3 } }] }));
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");
    expect(screen.queryByText(/^LUNCH_BREAK_TAKEN\(/)).toBeNull();
    await user.click(confirm());
    expect(await screen.findByText(/^LUNCH_BREAK_TAKEN\(.*7A/)).toBeInTheDocument();
  });

  it("writes by the press, through the question of Direkt, once, and says what was written with the restore point and a way to the board", async () => {
    const { onClose } = renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(confirm());

    await waitFor(() => expect(screen.getByText("written(12|5)")).toBeInTheDocument());
    expect(requests.write).toHaveBeenCalledTimes(1);
    expect(requests.write).toHaveBeenCalledWith("y-1");
    expect(reach.ask).toHaveBeenCalledTimes(1);
    expect(requests.invalidate).toHaveBeenCalledTimes(1);
    expect(screen.getByText("restorePoint")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "toTheBoard" })).toHaveAttribute("href", "/admin/timetable");
    expect(screen.queryByRole("button", { name: /^confirm$/ })).toBeNull();
    // The dialog's own cross and the footer's button both close it.
    const closers = screen.getAllByRole("button", { name: "close" });
    expect(closers.length).toBeGreaterThanOrEqual(2);
    await user.click(closers[closers.length - 1]!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("points the board's link at the year that was written when it is not the active one", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <WriteInDialog year={{ id: "y-2", name: "2027/28", isActive: false }} nameOf={nameOf} onClose={() => undefined} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(confirm());

    expect(await screen.findByRole("link", { name: "toTheBoard" })).toHaveAttribute("href", "/admin/timetable?year=y-2");
  });

  it("says that nothing changed when a write found every lesson already as the rows give it, and not that something was written", async () => {
    requests.write.mockResolvedValue(answer({ preview: false, lessonsWritten: 0, postsWritten: 0, lessonsReplaced: 0, safetyVersionId: null }));
    requests.preview.mockResolvedValue(answer({ lessonsWritten: 1 }));
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(1|5)");

    await user.click(confirm());

    expect(await screen.findByText("nothingChanged")).toBeInTheDocument();
    expect(screen.queryByText("restorePoint")).toBeNull();
  });

  it("says only that nothing changed when a write left rows that no longer hold, not that the lessons already are what the rows give", async () => {
    requests.write.mockResolvedValue(answer({ preview: false, lessonsWritten: 0, postsWritten: 0, lessonsReplaced: 0, safetyVersionId: null, notWritten: [left({})] }));
    requests.preview.mockResolvedValue(answer({ lessonsWritten: 1 }));
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(1|5)");

    await user.click(confirm());

    expect(await screen.findByText("nothingWritten")).toBeInTheDocument();
    expect(screen.queryByText("nothingChanged")).toBeNull();
  });

  it("says that the schedule is being rewritten (409 SCHEDULE_BUSY) and nothing changed, and leaves the dialog open to try again", async () => {
    requests.write.mockRejectedValue(new ApiError(409, "x", "SCHEDULE_BUSY", {}));
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(confirm());

    expect(await screen.findByText("busy")).toBeInTheDocument();
    expect(confirm()).toBeEnabled();
    expect(requests.invalidate).not.toHaveBeenCalled();
  });

  it("says a write the gateway turned back for the question of Direkt, and any other failure, as they are: nothing changed", async () => {
    requests.write.mockRejectedValueOnce(new ApiError(409, "x", "DIRECT_REACH_UNANSWERED", {})).mockRejectedValueOnce(new ApiError(409, "x", "WRITE_CONFLICT", {}));
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(confirm());
    expect(await screen.findByText("reachUnanswered")).toBeInTheDocument();
    await user.click(confirm());
    expect(await screen.findByText("failed")).toBeInTheDocument();
  });

  it("writes nothing and says nothing when the school answers no to the question of Direkt", async () => {
    reach.ask.mockRejectedValueOnce(new DirectReachDeclined());
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(confirm());

    await waitFor(() => expect(confirm()).toBeEnabled());
    expect(requests.write).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText("failed")).toBeNull();
    expect(within(dialog).queryByText("busy")).toBeNull();
  });

  it("says each of the four rooms the generator does not take by its own sentence, and no other by the general one", async () => {
    requests.preview.mockResolvedValue(
      answer({
        notWritten: (["SEATS", "TYPE", "YEARS", "LOCK"] as const).map((why) =>
          left({ rowId: `row-${why}`, reason: "REFUSED", verdict: { reason: "BOARD_ROOM_NOT_ALLOWED", params: { roomId: "r1", reason: why } } }),
        ),
      }),
    );
    renderDialog();

    const lines = (await screen.findAllByTestId("write-in-left")).map((line) => line.textContent);
    expect(lines).toEqual(["SEATS", "TYPE", "YEARS", "LOCK"].map((why) => `name of row-${why}: roomNotAllowed.${why}`));
  });

  it("can be reached by keyboard when what is left is a long list that scrolls: the list has a stop of its own, named by its heading", async () => {
    requests.preview.mockResolvedValue(answer({ notWritten: Array.from({ length: 30 }, (_, index) => left({ rowId: `row-${index}` })) }));
    renderDialog();

    const list = await screen.findByRole("list");
    expect(list).toHaveAttribute("tabindex", "0");
    expect(list).toHaveAccessibleName("leftTitle(30)");
  });

  it("carries the areas of its route on the button that writes, so that a profile that does not write them is not offered it", async () => {
    renderDialog();

    await screen.findByText("willWrite(12|5)");

    expect(confirm()).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
  });

  it("does not let a button write before the preview has been read: the press is for what the reader has seen", async () => {
    requests.preview.mockReturnValue(new Promise(() => undefined));
    renderDialog();

    expect(confirm()).toBeDisabled();
    expect(requests.write).not.toHaveBeenCalled();
  });

  it("writes once for two presses in a row, and cannot be cancelled or closed while the write is on its way", async () => {
    let release!: (value: WriteInAnswer) => void;
    requests.write.mockReturnValue(new Promise<WriteInAnswer>((resolve) => (release = resolve)));
    const { onClose } = renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.dblClick(confirm());
    expect(requests.write).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "cancel" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();

    release(answer({ preview: false, safetyVersionId: "v-1" }));
    expect(await screen.findByText("written(12|5)")).toBeInTheDocument();
    expect(requests.write).toHaveBeenCalledTimes(1);
  });

  it("draws the question of Direkt that the write is asked through: without it a school that has to answer waits for a dialog that is never there", async () => {
    reach.question = <p data-testid="reach-question">the question</p>;
    renderDialog();

    expect(await screen.findByTestId("reach-question")).toBeInTheDocument();
  });

  it("says what the write took off the calendar and what it replaced, and puts focus on the answer so that it is read", async () => {
    requests.write.mockResolvedValue(answer({ preview: false, safetyVersionId: "v-1", lessonsReplaced: 2, calendarLessonsRemoved: 14 }));
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(confirm());

    expect(await screen.findByText("calendarRemoved(14)")).toBeInTheDocument();
    expect(screen.getByText("replaced(2)")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("written(12|5)")).toHaveFocus());
  });

  it("does not go on saying that the schedule was busy once the next press has written", async () => {
    requests.write.mockRejectedValueOnce(new ApiError(409, "x", "SCHEDULE_BUSY", {}));
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(confirm());
    expect(await screen.findByText("busy")).toBeInTheDocument();
    await user.click(confirm());

    expect(await screen.findByText("written(12|5)")).toBeInTheDocument();
    expect(screen.queryByText("busy")).toBeNull();
  });

  it("says that a Generera run of the year is going, before a write that would stop it from saving, and only then", async () => {
    requests.running.mockResolvedValue(true);
    renderDialog();

    expect(await screen.findByText("runningNote")).toBeInTheDocument();
    expect(requests.running).toHaveBeenCalledWith("y-1");
    expect(confirm()).toBeEnabled();
  });

  it.each([
    ["no run is going", () => requests.running.mockResolvedValue(false)],
    ["the question of a run fails", () => requests.running.mockRejectedValue(new ApiError(403, "no"))],
    ["there is nothing to write", () => {
      requests.running.mockResolvedValue(true);
      requests.preview.mockResolvedValue(answer({ lessonsWritten: 0, postsWritten: 0 }));
    }],
  ])("says nothing of a run when %s", async (_label, arrange) => {
    arrange();
    renderDialog();

    await screen.findByTestId("write-in-answer");
    await waitFor(() => expect(requests.running).toHaveBeenCalled());
    expect(screen.queryByText("runningNote")).toBeNull();
  });

  it.each([
    ["no answer came", new ApiError(0, "network")],
    ["the service failed", new ApiError(500, "boom")],
    ["a gateway timed out", new ApiError(504, "late")],
  ])("does not say that nothing changed when %s: the write may have happened, and what is on the page is read again", async (_label, error) => {
    requests.write.mockRejectedValue(error);
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(confirm());

    expect(await screen.findByText("unknown")).toBeInTheDocument();
    expect(screen.queryByText("failed")).toBeNull();
    expect(requests.invalidate).toHaveBeenCalledTimes(1);
  });

  it("says that nothing changed for a refusal the gateway gave, and reads nothing again", async () => {
    requests.write.mockRejectedValue(new ApiError(409, "x", "PUBLISH_IN_PROGRESS", {}));
    renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(confirm());

    expect(await screen.findByText("failed")).toBeInTheDocument();
    expect(requests.invalidate).not.toHaveBeenCalled();
  });

  it("is closed by the cancel button and by nothing that writes", async () => {
    const { onClose } = renderDialog();
    const user = userEvent.setup();
    await screen.findByText("willWrite(12|5)");

    await user.click(screen.getByRole("button", { name: "cancel" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(requests.write).not.toHaveBeenCalled();
  });
});
