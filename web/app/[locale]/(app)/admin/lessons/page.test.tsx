import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import sv from "@/messages/sv.json";
import { api } from "@/lib/api";
import DayPlannerPage from "./page";

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
};

/**
 * Dagsplanering: one day's lessons, asked for by the school's own date, a
 * read that failed said as such (never "no lessons"), and each row's
 * actions named after their lesson, opening the dialogs it shares with
 * Lärarfrånvaro.
 */

const cancel = vi.hoisted(() => vi.fn());
const substitute = vi.hoisted(() => vi.fn());
const reinstate = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({
  asked: [] as string[],
  lessons: { data: undefined as unknown, isLoading: false, isError: false },
}));

const LESSON = {
  id: "cl-1",
  date: "2026-10-12",
  startsAt: "2026-10-12T08:00:00Z",
  endsAt: "2026-10-12T09:00:00Z",
  subjectId: "s-ma",
  studentGroupId: "g-7a",
  roomId: null,
  status: "SCHEDULED",
  teachers: [{ role: "LEAD", teacherId: "t-1" }],
};

vi.mock("@/lib/queries", () => ({
  useDayLessons: (date: string) => {
    state.asked.push(date);
    return state.lessons;
  },
  usePeople: () => ({
    data: [
      { id: "t-1", role: "TEACHER", isActive: true, firstName: "Nils", lastName: "Berg" },
      { id: "t-2", role: "TEACHER", isActive: true, firstName: "Bo", lastName: "Ek" },
      // An administrator who teaches (Users.teaches) and one who does not.
      { id: "a-1", role: "SCHOOL_ADMIN", isActive: true, firstName: "Maja", lastName: "Mark", teaches: true },
      { id: "a-2", role: "SCHOOL_ADMIN", isActive: true, firstName: "Rolf", lastName: "Rektor" },
    ],
    isError: false,
  }),
  useSubjects: () => ({ data: [{ id: "s-ma", name: "Matematik" }], isError: false }),
  useGroups: () => ({ data: [{ id: "g-7a", name: "7A" }], isError: false }),
  useRooms: () => ({ data: [], isError: false }),
  useAcademicYears: () => ({ data: [], isSuccess: true }),
  useLessonActions: () => ({
    cancel: { mutateAsync: cancel, isPending: false },
    reinstate: { mutateAsync: reinstate, isPending: false },
    substitute: { mutateAsync: substitute, isPending: false },
    changeRoom: { mutateAsync: vi.fn(), isPending: false },
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
const preview = vi.hoisted(() => ({ asked: [] as unknown[] }));
const standing = vi.hoisted(() => ({ asked: [] as string[], read: { data: [] as unknown, isError: false } }));
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ school: { timezone: "Europe/Stockholm" } }) }));
vi.mock("@/lib/day-move-queries", () => ({
  useDayMovePreview: (lessonId: string, place: unknown) => {
    preview.asked.push([lessonId, place]);
    return { data: undefined, isError: false, isFetching: false };
  },
  useDayMove: () => ({ mutateAsync: vi.fn(), isPending: false }),
  undoDayMove: vi.fn(),
  useDayMoveStanding: (date: string) => {
    standing.asked.push(date);
    return standing.read;
  },
}));
vi.mock("@tanstack/react-query", async (original) => ({ ...(await original<object>()), useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
// The address the page opens on, as jsdom has it.
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), useSearchParams: () => new URLSearchParams(window.location.search) }));
/** GET /attendance/missing: the ids of the lessons without a register, or a read that fails. */
const missing = vi.hoisted(() => ({ asked: [] as string[], answer: { lessonIds: [] } as { lessonIds: string[] } | Error }));
vi.mock("@/lib/api", async (original) => {
  const actual = await original<typeof import("@/lib/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: vi.fn(async (path: string) => {
        missing.asked.push(path);
        if (missing.answer instanceof Error) throw missing.answer;
        return missing.answer;
      }),
    },
  };
});

function renderPage(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <DayPlannerPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const originalTz = process.env.TZ;

beforeEach(() => {
  state.asked = [];
  state.lessons = { data: [LESSON], isLoading: false, isError: false };
  cancel.mockReset().mockResolvedValue({});
  substitute.mockReset();
  vi.mocked(toast.warning).mockClear();
  standing.asked = [];
  standing.read = { data: [], isError: false };
  missing.asked = [];
  missing.answer = { lessonIds: [] };
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = originalTz;
});

describe("Dagsplanering", () => {
  it("opens on today by the school's wall clock, not UTC's", () => {
    // 00:30 on Monday in Stockholm is still Sunday in UTC: toISOString()
    // asked for the day before.
    process.env.TZ = "Europe/Stockholm";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-11T22:30:00Z"));
    renderPage();
    expect(state.asked.at(-1)).toBe("2026-10-12");
    expect(screen.getByLabelText("Datum")).toHaveValue("2026-10-12");
  });

  it("says the day could not be read, and never draws it as a day without lessons", () => {
    state.lessons = { data: undefined, isLoading: false, isError: true };
    renderPage();
    expect(screen.getByRole("heading", { level: 2, name: "Dagens lektioner kunde inte hämtas" })).toBeInTheDocument();
    expect(screen.queryByText("Inga lektioner den här dagen")).not.toBeInTheDocument();
  });

  describe("Saknar närvaro", () => {
    const SECOND = { ...LESSON, id: "cl-2", startsAt: "2026-10-12T10:00:00Z", endsAt: "2026-10-12T11:00:00Z" };
    const rowsShown = () => within(screen.getByRole("table", { name: /Dagens lektioner/ })).getAllByRole("row").length - 1;

    beforeEach(() => {
      state.lessons = { data: [LESSON, SECOND], isLoading: false, isError: false };
    });

    it("shows only the lessons the gateway names, and everything again when the filter is off", async () => {
      missing.answer = { lessonIds: ["cl-2"] };
      const user = userEvent.setup();
      renderPage();
      expect(rowsShown()).toBe(2);
      expect(missing.asked).toEqual([]);

      const filter = screen.getByRole("button", { name: "Saknar närvaro" });
      expect(filter).toHaveAttribute("aria-pressed", "false");
      await user.click(filter);

      await waitFor(() => expect(rowsShown()).toBe(1));
      expect(filter).toHaveAttribute("aria-pressed", "true");
      expect(missing.asked).toEqual([`/api/v1/attendance/missing?date=${state.asked.at(-1)}`]);
      await user.click(filter);
      expect(rowsShown()).toBe(2);
    });

    it("opens a day's lessons without a register from the address, as the start page links it", async () => {
      window.history.replaceState(null, "", "/?date=2026-10-12&filter=unreported");
      missing.answer = { lessonIds: ["cl-1"] };
      renderPage();

      await waitFor(() => expect(rowsShown()).toBe(1));
      expect(screen.getByLabelText("Datum")).toHaveValue("2026-10-12");
      expect(missing.asked.at(-1)).toBe("/api/v1/attendance/missing?date=2026-10-12");
      expect(screen.getByRole("button", { name: "Saknar närvaro" })).toHaveAttribute("aria-pressed", "true");
    });

    it("says that no ended lesson is missing it, with the way back to the whole day", async () => {
      const user = userEvent.setup();
      renderPage();
      await user.click(screen.getByRole("button", { name: "Saknar närvaro" }));

      expect(await screen.findByRole("heading", { level: 2, name: "Ingen avslutad lektion saknar närvaro" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Visa alla lektioner" }));
      expect(rowsShown()).toBe(2);
      expect(screen.getByRole("button", { name: "Saknar närvaro" })).toHaveFocus();
    });

    it("takes a lesson off the list once it is cancelled: the ids are asked again with the day's lessons", async () => {
      // As useLessonActions does after an action: everything under ["dayLessons"] is asked again, and the gateway's answer no longer names the cancelled lesson.
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      cancel.mockImplementation(async () => {
        missing.answer = { lessonIds: ["cl-2"] };
        await client.invalidateQueries({ queryKey: ["dayLessons"] });
      });
      missing.answer = { lessonIds: ["cl-1", "cl-2"] };
      const user = userEvent.setup();
      renderPage(client);
      await user.click(screen.getByRole("button", { name: "Saknar närvaro" }));
      await waitFor(() => expect(rowsShown()).toBe(2));

      await user.click(screen.getByRole("button", { name: "Ställ in lektion 08:00–09:00 Matematik 7A" }));
      const dialog = await screen.findByRole("dialog", {}, { timeout: 5000 });
      await user.type(within(dialog).getByLabelText(/Meddelande till elever och vårdnadshavare/), "Sjuk");
      await user.click(within(dialog).getByRole("button", { name: "Ställ in lektion" }));
      await waitFor(() => expect(rowsShown()).toBe(1));
      expect(screen.queryByRole("button", { name: "Ställ in lektion 08:00–09:00 Matematik 7A" })).not.toBeInTheDocument();
    });

    it("asks for the new day's lessons when the day is changed with the filter on", async () => {
      window.history.replaceState(null, "", "/?date=2026-10-12&filter=unreported");
      missing.answer = { lessonIds: ["cl-1"] };
      const user = userEvent.setup();
      renderPage();
      await waitFor(() => expect(rowsShown()).toBe(1));
      await user.click(screen.getByRole("button", { name: "Nästa dag" }));
      await waitFor(() => expect(missing.asked.at(-1)).toBe("/api/v1/attendance/missing?date=2026-10-13"));
    });

    it("never says that nothing is missing while the answer is on its way", async () => {
      vi.mocked(api.get).mockImplementationOnce((() => new Promise(() => {})) as never);
      const user = userEvent.setup();
      renderPage();
      await user.click(screen.getByRole("button", { name: "Saknar närvaro" }));
      expect(screen.queryByRole("heading", { level: 2, name: "Ingen avslutad lektion saknar närvaro" })).not.toBeInTheDocument();
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
    });

    it("takes no day from an address that names none that exists", async () => {
      window.history.replaceState(null, "", "/?date=2026-13-45&filter=unreported");
      renderPage();
      await waitFor(() => expect(screen.getByRole("button", { name: "Saknar närvaro" })).toHaveAttribute("aria-pressed", "true"));
      expect(screen.getByLabelText("Datum")).not.toHaveValue("2026-13-45");
    });

    it("never shows the whole day, or an empty one, under the filter when the answer cannot be read", async () => {
      missing.answer = new Error("HTTP 503");
      const user = userEvent.setup();
      renderPage();
      await user.click(screen.getByRole("button", { name: "Saknar närvaro" }));

      expect(await screen.findByRole("heading", { level: 2, name: "Kunde inte hämta vilka lektioner som saknar närvaro" })).toBeInTheDocument();
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
      expect(screen.queryByText("Ingen avslutad lektion saknar närvaro")).not.toBeInTheDocument();
    });
  });

  it("says why a day is empty", () => {
    state.lessons = { data: [], isLoading: false, isError: false };
    renderPage();
    expect(screen.getByRole("heading", { level: 2, name: "Inga lektioner den här dagen" })).toBeInTheDocument();
  });

  it("names each action after its lesson, and cancels through the shared dialog", async () => {
    const user = userEvent.setup();
    renderPage();
    const table = screen.getByRole("table", { name: /Dagens lektioner/ });
    const row = within(table).getByText("Matematik").closest("tr")!;
    expect(within(row).getByRole("button", { name: "Tilldela vikarie 08:00–09:00 Matematik 7A" })).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Byt sal 08:00–09:00 Matematik 7A" })).toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Ställ in lektion 08:00–09:00 Matematik 7A" }));
    // The dialogs are a chunk of their own (React.lazy), fetched on this first click.
    const dialog = await screen.findByRole("dialog", {}, { timeout: 5000 });
    await user.type(within(dialog).getByLabelText(/Meddelande till elever och vårdnadshavare/), "Läxa på Classroom");
    await user.click(within(dialog).getByRole("button", { name: "Ställ in lektion" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith({ id: "cl-1", reason: "Läxa på Classroom" }));
  });

  it("names the administrator who teaches on her lesson, and anybody else its row carries", () => {
    // A look-up of the name of the person a lesson carries takes everybody: a mark taken off later must not
    // leave her lesson without a name.
    state.lessons = {
      data: [
        {
          ...LESSON,
          teachers: [
            { role: "LEAD", teacherId: "a-1" },
            { role: "CO_TEACHER", teacherId: "a-2" },
          ],
        },
      ],
      isLoading: false,
      isError: false,
    };
    renderPage();
    const row = within(screen.getByRole("table", { name: /Dagens lektioner/ })).getByText("Matematik").closest("tr")!;
    expect(within(row).getByText("Maja Mark")).toBeInTheDocument();
    expect(within(row).getByText("Rolf Rektor")).toBeInTheDocument();
  });

  it("keeps an administrator who teaches out of the substitute pick (she is not in the pool and is never asked)", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = within(screen.getByRole("table", { name: /Dagens lektioner/ })).getByText("Matematik").closest("tr")!;
    await user.click(within(row).getByRole("button", { name: "Tilldela vikarie 08:00–09:00 Matematik 7A" }));
    const dialog = await screen.findByRole("dialog", {}, { timeout: 5000 });
    await user.click(within(dialog).getByRole("combobox", { name: "Vikarierande lärare" }));
    expect(await screen.findByRole("option", { name: "Bo Ek" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Maja Mark" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Rolf Rektor" })).not.toBeInTheDocument();
  });

  it("marks each row's actions as Drift's, and the day's navigation as no one's", () => {
    renderPage();
    for (const name of [
      "Tilldela vikarie 08:00–09:00 Matematik 7A",
      "Byt sal 08:00–09:00 Matematik 7A",
      "Ställ in lektion 08:00–09:00 Matematik 7A",
    ]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute("data-writes", "DRIFT");
    }
    expect(screen.getByRole("button", { name: "Idag" })).not.toHaveAttribute("data-writes");
  });

  it("marks Återinsätt on a cancelled lesson as Drift's", () => {
    state.lessons = { data: [{ ...LESSON, status: "CANCELLED" }], isLoading: false, isError: false };
    renderPage();
    expect(screen.getByRole("button", { name: "Återinsätt 08:00–09:00 Matematik 7A" })).toHaveAttribute("data-writes", "DRIFT");
  });

  describe("Återinsätt", () => {
    const cancelledDay = () => {
      state.lessons = { data: [{ ...LESSON, status: "CANCELLED" }], isLoading: false, isError: false };
    };
    const press = async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Återinsätt 08:00–09:00 Matematik 7A" }));
    const meets = (...kinds: string[]) => [{ lessonId: "cl-1", status: "CANCELLED", stops: kinds.map((kind) => ({ kind })) }];

    beforeEach(() => {
      reinstate.mockReset().mockResolvedValue({ stops: [] });
      vi.mocked(toast.success).mockClear();
      vi.mocked(toast.warning).mockClear();
      cancelledDay();
    });
    afterEach(() => vi.restoreAllMocks());

    it("asks what stands against the lesson, and writes at once when nothing does", async () => {
      const post = vi.spyOn(api, "post").mockResolvedValue([]);
      const user = userEvent.setup();
      renderPage();
      await press(user);
      await waitFor(() => expect(reinstate).toHaveBeenCalledWith("cl-1"));
      expect(post).toHaveBeenCalledWith("/api/v1/calendar-lessons/standing-stops?open=1", { lessonIds: ["cl-1"] }, expect.anything());
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Lektionen återinsatt"));
    });

    it("asks before reinstating a lesson whose teacher is away then, and says so, with nothing else against it", async () => {
      vi.spyOn(api, "post").mockResolvedValue([{ lessonId: "cl-1", status: "CANCELLED", stops: [], open: true }]);
      const user = userEvent.setup();
      renderPage();
      await press(user);
      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveAccessibleDescription(/Klassen och vårdnadshavarna får besked så snart lektionen återinsätts.*Läraren är frånvarande då, så lektionen blir ett öppet pass/);
      expect(dialog).not.toHaveTextContent("Något står emot");
      expect(reinstate).not.toHaveBeenCalled();
      await user.click(within(dialog).getByRole("button", { name: "Återinsätt ändå" }));
      await waitFor(() => expect(reinstate).toHaveBeenCalledWith("cl-1"));
    });

    it("asks once and writes once however often Återinsätt is pressed while it waits", async () => {
      const post = vi.spyOn(api, "post").mockImplementation((async () => {
        await new Promise((done) => setTimeout(done, 30));
        return [];
      }) as never);
      const user = userEvent.setup();
      renderPage();
      await user.dblClick(screen.getByRole("button", { name: "Återinsätt 08:00–09:00 Matematik 7A" }));
      await waitFor(() => expect(reinstate).toHaveBeenCalled());
      await new Promise((done) => setTimeout(done, 80));
      expect(post).toHaveBeenCalledTimes(1);
      expect(reinstate).toHaveBeenCalledTimes(1);
    });

    it("asks the reader first when something does: Avbryt writes nothing, Återinsätt ändå writes", async () => {
      vi.spyOn(api, "post").mockResolvedValue(meets("ROOM", "GROUP"));
      reinstate.mockResolvedValue({ stops: [{ kind: "ROOM" }, { kind: "GROUP" }] });
      const user = userEvent.setup();
      renderPage();
      await press(user);
      const dialog = await screen.findByRole("dialog");
      // With the lesson's own day, so that the question is not read as one about the day on the page by then.
      expect(dialog).toHaveTextContent(/Återinsätta 08:00–09:00 Matematik 7A, mån 12 okt\.?\?/);
      // What stands against it is part of what a screen reader is told the dialog is about.
      expect(dialog).toHaveAccessibleDescription(/Salen är upptagen då.*Klassen har en annan lektion då/);
      await user.click(within(dialog).getByRole("button", { name: "Avbryt" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(reinstate).not.toHaveBeenCalled();

      await press(user);
      await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Återinsätt ändå" }));
      await waitFor(() => expect(reinstate).toHaveBeenCalledWith("cl-1"));
      // What was shown is not said again.
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Lektionen återinsatt"));
      expect(toast.warning).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("goes ahead when the question cannot be asked, and says what the write answered", async () => {
      vi.spyOn(api, "post").mockRejectedValue(new Error("offline"));
      reinstate.mockResolvedValue({ stops: [{ kind: "TEACHER" }] });
      const user = userEvent.setup();
      renderPage();
      await press(user);
      await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("Lektionen är återinsatt och krockar", expect.objectContaining({ description: "Läraren har en annan lektion då" })));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("says that it could not see whether anything clashes when neither the question nor the write's answer says", async () => {
      vi.spyOn(api, "post").mockRejectedValue(new Error("offline"));
      reinstate.mockResolvedValue({});
      const user = userEvent.setup();
      renderPage();
      await press(user);
      await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("Lektionen är återinsatt. Det gick inte att se om något krockar.", expect.anything()));
      expect(toast.success).not.toHaveBeenCalled();
    });

    it.each([
      ["the question failed and the answer says nothing stands", () => vi.spyOn(api, "post").mockRejectedValue(new Error("offline")), { stops: [] }],
      ["the question said nothing stands and the answer has no list", () => vi.spyOn(api, "post").mockResolvedValue([]), {}],
    ])("says plainly that it is reinstated when %s", async (_why, ask, answer) => {
      ask();
      reinstate.mockResolvedValue(answer);
      const user = userEvent.setup();
      renderPage();
      await press(user);
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Lektionen återinsatt"));
      expect(toast.warning).not.toHaveBeenCalled();
    });

    it("says only what has come to stand against it since it asked", async () => {
      vi.spyOn(api, "post").mockResolvedValue(meets("ROOM"));
      reinstate.mockResolvedValue({ stops: [{ kind: "ROOM" }, { kind: "BOOKING" }] });
      const user = userEvent.setup();
      renderPage();
      await press(user);
      await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Återinsätt ändå" }));
      await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("Lektionen är återinsatt och krockar", expect.objectContaining({ description: "Salen är bokad då" })));
    });
  });

  it("says every warning a vikarie can get in Swedish, the cover's own as well as the engine's", async () => {
    // PATCH /calendar-lessons/:id/substitute answers with the staffing
    // policy's STAFF_* and the cover's COVER_* (cover-rules.ts
    // CoverWarningCode, the days one masked for a reader without HR-läs) in
    // one list. The COVER_* live in coverErrors only, so a toast read from
    // engineMessages alone said "COVER_EXCEEDS_DAILY_CAP".
    const cover: [string, Record<string, string | number>][] = [
      ["COVER_BREAKS_LUNCH", { minutes: 30 }],
      ["COVER_BREAKS_DAILY_REST", { side: "BEFORE", minutes: 660 }],
      ["COVER_EXCEEDS_DAILY_CAP", { minutes: 300 }],
      ["COVER_EXCEEDS_CONSECUTIVE_TEACHING", { minutes: 120, breakMinutes: 20 }],
      ["COVER_EXCEEDS_CONSECUTIVE_TEACHING_HIDDEN", {}],
      ["COVER_BEYOND_WORK_DAYS", { days: 3 }],
      ["COVER_BEYOND_WORK_DAYS_HIDDEN", {}],
      ["COVER_TEACHER_UNAVAILABLE", { label: "" }],
      ["COVER_TEACHER_BOOKED", {}],
      ["COVER_POOL_NOT_DECLARED", {}],
      ["COVER_TEACHER_AT_OTHER_SCHOOL", { schools: "Norraskolan" }],
    ];
    substitute.mockResolvedValue({
      warnings: [
        { code: "STAFF_TEACHER_NOT_QUALIFIED", params: { role: "SUBSTITUTE", subject: "Matematik", grades: "any" } },
        ...cover.map(([code, params]) => ({ code, params })),
      ],
    });
    const user = userEvent.setup();
    renderPage();
    const row = within(screen.getByRole("table", { name: /Dagens lektioner/ })).getByText("Matematik").closest("tr")!;
    await user.click(within(row).getByRole("button", { name: "Tilldela vikarie 08:00–09:00 Matematik 7A" }));
    const dialog = await screen.findByRole("dialog", {}, { timeout: 5000 });
    await user.click(within(dialog).getByRole("combobox", { name: "Vikarierande lärare" }));
    await user.click(await screen.findByRole("option", { name: "Bo Ek" }));
    await user.click(within(dialog).getByRole("button", { name: "Tilldela vikarie" }));

    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    const [title, options] = vi.mocked(toast.warning).mock.calls[0];
    expect(title).toBe("Vikarie tilldelad");
    const description = String((options as { description: string }).description);
    expect(description).not.toMatch(/COVER_|STAFF_/);
    expect(description).toContain("Vikarien saknar behörighet i Matematik.");
    expect(description).toContain("Vikarien förlorar sin lunch på 30 min.");
    expect(description).toContain("Vikarien går över sitt tak på 300 min undervisning den dagen.");
    expect(description).toContain("Vikarien skulle undervisa mer än 120 min i följd innan 20 min ledigt.");
    expect(description).toContain("Vikarien får fler än 3 undervisningsdagar den veckan.");
    expect(description).toContain(sv.coverErrors.COVER_BEYOND_WORK_DAYS_HIDDEN);
    // The limit on teaching in a row is set on the post: masked for a reader
    // without HR-läs, in a sentence that carries no figure.
    expect(description).toContain(sv.coverErrors.COVER_EXCEEDS_CONSECUTIVE_TEACHING_HIDDEN);
    expect(sv.coverErrors.COVER_EXCEEDS_CONSECUTIVE_TEACHING_HIDDEN).not.toMatch(/\d/);
    expect(description).toContain(sv.coverErrors.COVER_POOL_NOT_DECLARED);
    expect(description).toContain("Vikarien är upptagen på Norraskolan då.");
  });

  describe("Flytta lektionen", () => {
    // Moved from Tuesday 10:00 to Monday 10:00: the clock below is the school's (Stockholm, CEST).
    const MOVED = { ...LESSON, roomId: "r-2", movedFromDate: "2026-10-13", movedFromStartsAt: "2026-10-13T08:00:00Z", movedFromEndsAt: "2026-10-13T09:00:00Z", movedFromRoomId: null };

    it("offers the move as Drift's on a scheduled lesson, and no way back for one that stands where it was laid", async () => {
      renderPage();
      expect(await screen.findByRole("button", { name: /^Flytta lektionen/ })).toHaveAttribute("data-writes", "DRIFT");
      expect(screen.queryByRole("button", { name: /^Flytta tillbaka/ })).toBeNull();
      expect(screen.queryByText(/Flyttad från/)).toBeNull();
    });

    it("offers no move of a cancelled lesson", () => {
      state.lessons = { data: [{ ...MOVED, status: "CANCELLED" }], isLoading: false, isError: false };
      renderPage();
      expect(screen.queryByRole("button", { name: /^Flytta/ })).toBeNull();
    });

    it("says where a moved lesson stood, and opens Flytta tillbaka on that day, time and room", async () => {
      process.env.TZ = "Europe/Stockholm";
      state.lessons = { data: [MOVED], isLoading: false, isError: false };
      renderPage();
      expect(screen.getByText("Flyttad från tis 10:00")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /^Flytta tillbaka/ }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("heading", { name: "Flytta tillbaka lektionen" })).toBeInTheDocument();
      expect(within(dialog).getByLabelText("Börjar")).toHaveValue("10:00");
      expect(within(dialog).getByLabelText("Slutar")).toHaveValue("11:00");
      // No room was kept from before the move: the dialog says so and keeps the room it has.
      expect(within(dialog).getByText(sv.dayMove.roomNotSaved)).toBeInTheDocument();
      await waitFor(() => expect(preview.asked.at(-1)).toEqual(["cl-1", { date: "2026-10-13", startTime: "10:00", endTime: "11:00", roomId: "r-2" }]));
    });

    it("says it on the school's clock, and with the date when the lesson came from another week", () => {
      // A browser in another part of the world: the time is still the school's.
      process.env.TZ = "Asia/Tokyo";
      state.lessons = { data: [MOVED, { ...MOVED, id: "cl-2", movedFromDate: "2026-10-06", movedFromStartsAt: "2026-10-06T08:00:00Z", movedFromEndsAt: "2026-10-06T09:00:00Z" }], isLoading: false, isError: false };
      renderPage();
      expect(screen.getByText("Flyttad från tis 10:00")).toBeInTheDocument();
      expect(screen.getByText("Flyttad från tis 6 okt. 10:00")).toBeInTheDocument();
      process.env.TZ = "Europe/Stockholm";
    });

    it("says on the moved lesson's row what stands against the time it has, and on no other", async () => {
      state.lessons = { data: [MOVED, { ...MOVED, id: "cl-2" }], isLoading: false, isError: false };
      standing.read = {
        data: [{ lessonId: "cl-1", stops: [{ kind: "ROOM", other: { className: "7B", subjectName: "Slöjd", date: "2026-10-12", start: "10:00", end: "11:00" } }, { kind: "TEACHER" }] }],
        isError: false,
      };
      renderPage();
      const said = await screen.findByText("Salen är upptagen då: Slöjd 7B, 10:00–11:00");
      expect(screen.getByText("Läraren har en annan lektion då")).toBeInTheDocument();
      expect(screen.getAllByText(/Salen är upptagen då/)).toHaveLength(1);
      expect(said.closest("tr")).toBe(screen.getAllByRole("row")[1]);
      expect(standing.asked).toContain(state.asked.at(-1));
    });

    it("says that the moved time could not be checked, rather than that it is free", async () => {
      state.lessons = { data: [MOVED], isLoading: false, isError: false };
      standing.read = { data: undefined, isError: true };
      renderPage();
      expect(await screen.findByText(sv.dayMove.standingFailed)).toBeInTheDocument();
    });

    it("asks nothing for a day without a moved lesson that is still to be held", async () => {
      state.lessons = { data: [LESSON, { ...MOVED, id: "cl-2", status: "CANCELLED" }], isLoading: false, isError: false };
      renderPage();
      await screen.findByRole("button", { name: /^Flytta lektionen/ });
      expect(standing.asked).toEqual([]);
    });

    it("opens a move on the lesson's own day and time on the school's clock, wherever the reader is", async () => {
      process.env.TZ = "America/New_York";
      renderPage();
      await userEvent.click(screen.getByRole("button", { name: /^Flytta lektionen/ }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByLabelText("Börjar")).toHaveValue("10:00");
      expect(within(dialog).getByLabelText("Slutar")).toHaveValue("11:00");
    });
  });

  describe("Extra lektion", () => {
    // Far ahead: only a lesson that has not begun is removed.
    const EXTRA = { ...LESSON, id: "cl-9", date: "2099-10-12", startsAt: "2099-10-12T08:00:00Z", endsAt: "2099-10-12T09:00:00Z", addedAt: "2026-10-01T07:00:00Z" };

    it("opens the dialog from the page's header", async () => {
      renderPage();
      await userEvent.click(screen.getByRole("button", { name: "Lägg till lektion" }));
      expect(await screen.findByRole("dialog", {}, { timeout: 5000 })).toHaveAccessibleName("Lägg till en lektion");
    });

    it("marks the lesson that was added, and asks before it is taken away", async () => {
      state.lessons = { data: [EXTRA], isLoading: false, isError: false };
      renderPage();
      const row = screen.getAllByRole("row")[1]!;
      expect(within(row).getByText("Extra")).toBeInTheDocument();
      // Asked about as a moved one is: something may have been booked on it since.
      await waitFor(() => expect(standing.asked).toContain(state.asked.at(-1)));
      await userEvent.click(within(row).getByRole("button", { name: /^Ta bort 08:00–09:00 Matematik 7A$/ }));
      expect(await screen.findByRole("dialog", {}, { timeout: 5000 })).toHaveAccessibleName("Ta bort den extra lektionen?");
    });

    it("offers no removal of a lesson from the grundschema, nor of one that has begun", () => {
      state.lessons = { data: [LESSON, { ...EXTRA, startsAt: "2020-10-12T08:00:00Z", endsAt: "2020-10-12T09:00:00Z" }], isLoading: false, isError: false };
      renderPage();
      expect(screen.queryByRole("button", { name: /^Ta bort/ })).not.toBeInTheDocument();
      expect(screen.getAllByText("Extra")).toHaveLength(1);
    });

    it("offers it on a cancelled one too", () => {
      state.lessons = { data: [{ ...EXTRA, status: "CANCELLED" }], isLoading: false, isError: false };
      renderPage();
      expect(screen.getByRole("button", { name: /^Ta bort/ })).toBeInTheDocument();
    });
  });
});
