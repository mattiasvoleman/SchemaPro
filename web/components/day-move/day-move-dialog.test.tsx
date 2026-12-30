import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { DayMovePreview } from "@/lib/day-move";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { DayMoveDialog, type DayMoveDialogTarget } from "./day-move-dialog";

// Environment shims for Radix in jsdom — not behaviour under test.
globalThis.ResizeObserver ??= class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;

/**
 * Flytta lektionen in the browser: the new time is asked about before anything is written; what stops it closes the button and is said in words; the ramtid and the
 * meal make it Flytta ändå, and the write then names them; Ångra is a move back to where the lesson stood, asked first; Flytta tillbaka opens on the saved time.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const LESSON = "11111111-1111-4111-8111-111111111111";
const ROOMS = [
  { id: "room-1", name: "B204" },
  { id: "room-2", name: "A1" },
];
const PATH = `/api/v1/calendar-lessons/${LESSON}/move`;
/** Tuesday 23 March 2027, 10:00–11:00 in B204. */
const lesson = { id: LESSON, date: "2027-03-23", startTime: "10:00", endTime: "11:00", roomId: "room-1" };
const target = (over: Partial<DayMoveDialogTarget> = {}): DayMoveDialogTarget => ({ lesson, title: "Matematik 7A, tis 10:00–11:00", ...over });
const verdict = (over: Partial<DayMovePreview> = {}): DayMovePreview => ({ version: "v1", stops: [], rules: [], notices: [], ...over });

function renderDialog(props: Partial<DayMoveDialogTarget> = {}, locale: "sv" | "en" = "sv") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={locale === "sv" ? sv : en}
        timeZone="Europe/Stockholm"
        onError={(error) => {
          throw error;
        }}
      >
        <DayMoveDialog target={target(props)} rooms={ROOMS} onClose={onClose} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { onClose, client };
}

const setStart = (value: string) => fireEvent.change(screen.getByLabelText("Börjar"), { target: { value } });
const moveButton = (name = "Flytta") => screen.getByRole("button", { name });
/** The button of the message that follows a move. */
const pressUndo = async () => {
  const options = vi.mocked(toast.success).mock.calls[0]![1] as unknown as { action: { onClick: () => void } };
  await act(async () => options.action.onClick());
};

beforeEach(() => {
  // Only the date is faked, so that the dialog's past days do not depend on when the test runs.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-03-22T09:00:00"));
  api.post.mockReset().mockResolvedValue(verdict());
  api.patch.mockReset().mockResolvedValue({});
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.warning).mockReset();
});
afterEach(() => vi.useRealTimers());

describe("DayMoveDialog", () => {
  it("asks nothing and writes nothing before the day or the time is changed", async () => {
    renderDialog();
    expect(screen.getByText("Välj en annan dag eller tid. Vill du bara byta sal använder du Byt sal.")).toBeInTheDocument();
    expect(moveButton()).toBeDisabled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("keeps the lesson's length, asks about the new time, moves it and closes", async () => {
    const { onClose } = renderDialog();
    setStart("13:00");
    expect(screen.getByLabelText("Slutar")).toHaveValue("14:00");
    expect(await screen.findByText("Tiden går bra.")).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith(`${PATH}/preview`, { date: "2027-03-23", startTime: "13:00", endTime: "14:00", roomId: "room-1" });

    await userEvent.click(moveButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.patch).toHaveBeenCalledWith(PATH, { date: "2027-03-23", startTime: "13:00", endTime: "14:00", roomId: "room-1", version: "v1" });
    expect(toast.success).toHaveBeenCalledWith("Lektionen är flyttad och besked går ut till dem den rör.", expect.objectContaining({ action: expect.objectContaining({ label: "Ångra" }) }));
  });

  it("offers the five days of the week, the passed ones closed", async () => {
    vi.setSystemTime(new Date("2027-03-23T07:00:00"));
    renderDialog();
    await userEvent.click(screen.getByLabelText("Dag"));
    const days = screen.getAllByRole("option");
    expect(days.map((day) => day.textContent)).toEqual(["mån 22 mars", "tis 23 mars", "ons 24 mars", "tors 25 mars", "fre 26 mars"]);
    expect(days.map((day) => day.getAttribute("aria-disabled") === "true")).toEqual([true, false, false, false, false]);
    await userEvent.click(days[3]!);
    await screen.findByText("Tiden går bra.");
    expect(api.post).toHaveBeenLastCalledWith(`${PATH}/preview`, { date: "2027-03-25", startTime: "10:00", endTime: "11:00", roomId: "room-1" });
  });

  it("says an end that is not after the start, and asks nothing about it", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Slutar"), { target: { value: "09:00" } });
    expect(screen.getByText("Sluttiden måste vara efter starttiden.")).toBeInTheDocument();
    expect(moveButton()).toBeDisabled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("lists everything that stops the move and closes the button", async () => {
    api.post.mockResolvedValue(
      verdict({
        stops: [
          { kind: "TEACHER", other: { className: "8B", subjectName: "Engelska", date: "2027-03-23", start: "13:00", end: "14:00" } },
          { kind: "GRADE_RULE" },
          { kind: "OTHER_SCHOOL", resource: "TEACHER", schools: ["Norraskolan"] },
          { kind: "OTHER_SCHOOL", resource: "ROOM", schools: ["Södraskolan"] },
          { kind: "OTHER_SCHOOL", resource: "ROOM", schools: [] },
          { kind: "SUBSTITUTE_ABSENT" },
        ],
        rules: ["FRAME"],
      }),
    );
    renderDialog();
    setStart("13:00");
    expect(await screen.findByText("Lektionen kan inte flyttas dit")).toBeInTheDocument();
    const said = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(said).toEqual([
      "Läraren har en annan lektion då: Engelska 8B, 13:00–14:00",
      "Tiden är stängd för klassens årskurs",
      "Läraren är upptagen på Norraskolan då, restiden inräknad",
      "Salen är utlånad till Södraskolan då",
      "Salen är inlånad och lånet gäller inte den tiden",
      "Vikarien på lektionen är frånvarande då",
      "Tiden ligger utanför stadiets ramtid.",
    ]);
    expect(moveButton("Flytta ändå")).toBeDisabled();
  });

  it("makes the ramtid and the meal Flytta ändå, and the write names them", async () => {
    api.post.mockResolvedValue(verdict({ rules: ["FRAME", "LUNCH"], notices: ["BECOMES_OPEN", "LEAVES_ABSENCE", "REGULAR_TEACHER_BUSY", "SUPERVISION"] }));
    renderDialog();
    setStart("13:00");
    expect(await screen.findByText("Flytten bryter mot regler som får passeras")).toBeInTheDocument();
    expect(screen.getByText("Läraren är frånvarande då, så lektionen blir ett öppet pass.")).toBeInTheDocument();
    expect(screen.getByText("Lektionen lämnar lärarens frånvaro. Har en vikarie tillsatts står vikarien kvar, och ordinarie lärare kommer tillbaka först när du ångrar beslutet på Vikarietavlan.")).toBeInTheDocument();
    expect(screen.getByText("Ordinarie läraren har en annan lektion då. Vikariebeslutet kan inte ångras medan lektionen står där.")).toBeInTheDocument();
    expect(screen.getByText("Läraren har rastvakt då.")).toBeInTheDocument();
    await userEvent.click(moveButton("Flytta ändå"));
    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(api.patch.mock.calls[0]![1]).toMatchObject({ accept: ["FRAME", "LUNCH"], version: "v1" });
  });

  it("says a refusal of the preview in the dialog", async () => {
    api.post.mockRejectedValue(new ApiError(409, "Påbörjade lektioner flyttas inte."));
    renderDialog();
    setStart("13:00");
    expect(await screen.findByText("Påbörjade lektioner flyttas inte.")).toBeInTheDocument();
    expect(moveButton()).toBeDisabled();
  });

  it("keeps the dialog open and asks again when the write is refused", async () => {
    api.patch.mockRejectedValue(new ApiError(409, "Tiden har hunnit tas."));
    const { onClose } = renderDialog();
    setStart("13:00");
    await screen.findByText("Tiden går bra.");
    api.post.mockResolvedValue(verdict({ version: "v2", stops: [{ kind: "ROOM" }] }));
    await userEvent.click(moveButton());
    expect(await screen.findByText("Salen är upptagen då")).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith("Tiden har hunnit tas.");
    expect(onClose).not.toHaveBeenCalled();
    expect(moveButton()).toBeDisabled();
  });

  it("asks again about every new time, and holds the button to the answer about that one", async () => {
    renderDialog();
    setStart("13:00");
    await screen.findByText("Tiden går bra.");
    api.post.mockResolvedValue(verdict({ version: "v2", stops: [{ kind: "ROOM" }] }));
    setStart("14:00");
    expect(await screen.findByText("Salen är upptagen då")).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith(`${PATH}/preview`, expect.objectContaining({ startTime: "14:00" }));
    expect(moveButton()).toBeDisabled();
  });

  it("keeps the button closed while the time is asked about again, though the old answer is still shown", async () => {
    api.patch.mockRejectedValue(new ApiError(409, "Tiden har hunnit tas."));
    renderDialog();
    setStart("13:00");
    await screen.findByText("Tiden går bra.");
    let answer: (value: DayMovePreview) => void = () => {};
    api.post.mockImplementation(() => new Promise<DayMovePreview>((resolve) => (answer = resolve)));
    await userEvent.click(moveButton());
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Tiden går bra.")).toBeInTheDocument();
    expect(moveButton()).toBeDisabled();
    await act(async () => answer(verdict({ version: "v2" })));
    await waitFor(() => expect(moveButton()).toBeEnabled());
  });

  it("reads the lessons' lists again after a move, so that the row shows where the lesson stands", async () => {
    const { client } = renderDialog();
    const read = vi.spyOn(client, "invalidateQueries");
    setStart("13:00");
    await screen.findByText("Tiden går bra.");
    await userEvent.click(moveButton());
    await waitFor(() =>
      expect(read.mock.calls.map(([filters]) => filters?.queryKey?.[0])).toEqual(
        expect.arrayContaining(["dayLessons", "calendarLessons", "teacherLessons", "teacherAbsenceLessons", "coverBoard", "familySchedule", "lessonMoves"]),
      ),
    );
  });

  it("gives the lesson back the room it had on Ångra, not the one the form chose", async () => {
    renderDialog();
    await userEvent.click(screen.getByLabelText("Sal"));
    await userEvent.click(screen.getByRole("option", { name: "A1" }));
    setStart("13:00");
    await screen.findByText("Tiden går bra.");
    await userEvent.click(moveButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    await pressUndo();
    expect(api.patch.mock.calls[1]![1]).toMatchObject({ roomId: "room-1", from: { roomId: "room-2" } });
  });

  it("says that the lesson has been changed since the move, and writes nothing on that Ångra", async () => {
    renderDialog();
    setStart("13:00");
    await screen.findByText("Tiden går bra.");
    await userEvent.click(moveButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    api.post.mockRejectedValue(new ApiError(409, "Lektionen har ändrats sedan flytten. Inget ångrades."));
    await pressUndo();
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Lektionen har ändrats sedan flytten. Inget ångrades.");
  });

  it("moves back to where the lesson stood with Ångra, asked first and with the room", async () => {
    renderDialog();
    setStart("13:00");
    await screen.findByText("Tiden går bra.");
    await userEvent.click(moveButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    api.post.mockResolvedValue(verdict({ version: "v2" }));
    await pressUndo();
    const back = { date: "2027-03-23", startTime: "10:00", endTime: "11:00", roomId: "room-1" };
    // Where the move put it goes along, so that a lesson changed since is not written over.
    const from = { date: "2027-03-23", startTime: "13:00", endTime: "14:00", roomId: "room-1" };
    expect(api.post).toHaveBeenLastCalledWith(`${PATH}/preview`, { ...back, from });
    expect(api.patch).toHaveBeenLastCalledWith(PATH, { ...back, from, version: "v2" });
    expect(toast.success).toHaveBeenLastCalledWith("Lektionen står där den stod igen.");
  });

  it("passes on Ångra the rules the old place breaks, and says so", async () => {
    renderDialog();
    setStart("13:00");
    await screen.findByText("Tiden går bra.");
    await userEvent.click(moveButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    api.post.mockResolvedValue(verdict({ version: "v2", rules: ["LUNCH"] }));
    await pressUndo();
    expect(api.patch.mock.calls[1]![1]).toMatchObject({ accept: ["LUNCH"] });
    expect(toast.warning).toHaveBeenCalledWith("Lektionen står där den stod igen.", { description: "Tiden ligger på klassens lunch." });
  });

  it("writes nothing on Ångra when the old place is taken, and says what took it", async () => {
    renderDialog();
    setStart("13:00");
    await screen.findByText("Tiden går bra.");
    await userEvent.click(moveButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    api.post.mockResolvedValue(verdict({ version: "v2", stops: [{ kind: "ROOM" }, { kind: "GROUP" }] }));
    await pressUndo();
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Flytten kunde inte ångras.", { description: "Salen är upptagen då Klassen har en annan lektion då" });
  });

  it("opens Flytta tillbaka on the saved time, in another week too", async () => {
    renderDialog({ back: { date: "2027-03-30", startTime: "08:00", endTime: "09:00", roomId: "room-2" } });
    expect(screen.getByRole("heading", { name: "Flytta tillbaka lektionen" })).toBeInTheDocument();
    expect(screen.getByLabelText("Börjar")).toHaveValue("08:00");
    await screen.findByText("Tiden går bra.");
    expect(api.post).toHaveBeenLastCalledWith(`${PATH}/preview`, { date: "2027-03-30", startTime: "08:00", endTime: "09:00", roomId: "room-2" });
    expect(screen.queryByText("Ingen sal före flytten finns sparad. Välj salen.")).not.toBeInTheDocument();
  });

  it("keeps the room it has and says so when no room from before was kept", async () => {
    renderDialog({ back: { date: "2027-03-22", startTime: "10:00", endTime: "11:00", roomId: null } });
    expect(screen.getByText("Ingen sal före flytten finns sparad. Välj salen.")).toBeInTheDocument();
    await screen.findByText("Tiden går bra.");
    expect(api.post).toHaveBeenLastCalledWith(`${PATH}/preview`, { date: "2027-03-22", startTime: "10:00", endTime: "11:00", roomId: "room-1" });
  });

  it("is written in English too", async () => {
    api.post.mockResolvedValue(verdict({ stops: [{ kind: "DAY" }], rules: ["LUNCH"], notices: ["BECOMES_OPEN"] }));
    renderDialog({}, "en");
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "13:00" } });
    expect(await screen.findByText("The lesson cannot be moved there")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move anyway" })).toBeDisabled();
  });
});
