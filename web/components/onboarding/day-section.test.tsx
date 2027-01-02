import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { FamilyLesson } from "@/lib/family-schedule";
import type { PupilDayLesson } from "@/lib/pupil-day";
import type { AbsenceReport } from "@/lib/types";
import sv from "@/messages/sv.json";
import { DaySection } from "./day-section";

const state = vi.hoisted(() => ({
  /** What the register's read answers, one entry per read; the last one stays. An Error is thrown. */
  register: [] as unknown[],
  week: null as unknown,
  reports: null as unknown,
}));

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/api")>();
  return { ...real, api: { ...real.api, get, post } };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const PUPIL = "d0000000-0000-4000-8000-000000000001";
const TODAY = "2027-01-11";

const held = (lessonId: string, subject: string, hour: string, over: Partial<PupilDayLesson> = {}): PupilDayLesson => ({
  lessonId,
  subject,
  startsAt: `${TODAY}T${hour}:10:00.000Z`,
  endsAt: `${TODAY}T${hour}:50:00.000Z`,
  cancelled: false,
  status: null,
  note: null,
  covered: false,
  registerMissing: false,
  ended: false,
  onRoster: true,
  ...over,
});

const planned = (id: string, subject: string, start: string, end: string, over: Partial<FamilyLesson> = {}): FamilyLesson => ({
  id,
  date: TODAY,
  start,
  end,
  startsAt: `${TODAY}T07:10:00.000Z`,
  endsAt: `${TODAY}T07:50:00.000Z`,
  subjectId: `s-${id}`,
  subject,
  subjectColor: null,
  room: "A1",
  teachers: ["Tora Lind"],
  status: "SCHEDULED",
  substitute: false,
  ...over,
});

const MATHS = held("l-ma", "Matematik", "07", { status: "ABSENT", covered: true, note: "kom inte" });
const SWEDISH = held("l-sv", "Svenska", "08", { status: "ABSENT", covered: true });
const ART = held("l-bi", "Bild", "10", { registerMissing: true });

const report = (over: Partial<AbsenceReport> = {}): AbsenceReport => ({
  id: "r-1",
  studentId: PUPIL,
  reportedById: "gu-1",
  date: TODAY,
  startTime: "00:00",
  endTime: "10:00",
  type: "SICK",
  note: null,
  createdAt: `${TODAY}T06:00:00.000Z`,
  reporter: { kind: "GUARDIAN", name: null },
  ...over,
});

const weekOf = (lessons: FamilyLesson[]) => ({ week: { from: TODAY, to: "2027-01-17", isoWeek: "2027-V02" }, timezone: "Europe/Stockholm", lessons });

const failed = () => new ApiError(500, "Internal server error");

beforeEach(() => {
  vi.clearAllMocks();
  state.register = [{ lessons: [MATHS, SWEDISH, ART] }];
  state.week = weekOf([
    planned("l-ma", "Matematik", "08:10", "08:50", { movedFrom: { date: TODAY, start: "13:00" } }),
    planned("l-sv", "Svenska", "09:10", "09:50", { substitute: true, teachers: [] }),
    planned("l-bi", "Bild", "11:10", "11:50"),
    planned("l-next", "Slöjd", "08:10", "08:50", { date: "2027-01-12" }),
  ]);
  state.reports = [report()];
  get.mockImplementation(async (path: string) => {
    const answer = path.startsWith("/api/v1/attendance/pupils/")
      ? state.register.length > 1
        ? state.register.shift()
        : state.register[0]
      : path.startsWith("/api/v1/family/schedule?")
        ? state.week
        : path.startsWith("/api/v1/absence-reports?")
          ? state.reports
          : new Error(`no such read: ${path}`);
    if (answer instanceof Error) throw answer;
    return structuredClone(answer);
  });
  post.mockResolvedValue({ created: 0, updated: 1 });
});

// The week's read says itself when it is asked again, so the delay is set to nothing rather than the default second.
const freshClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 }, mutations: { retry: false } } });

function show(writes = true, client = freshClient()) {
  const view = render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <QueryClientProvider client={client}>
        <DaySection studentId={PUPIL} today={TODAY} timezone="Europe/Stockholm" writes={writes} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return { ...view, client };
}

/** The lesson rows: the list items that hold a clock span. */
const rows = async () => {
  await screen.findByText("Matematik");
  return screen.getAllByRole("listitem").filter((item) => /\d\d:\d\d–\d\d:\d\d/.test(item.textContent ?? ""));
};

describe("I dag on the pupil page", () => {
  it("shows the day's reports and each lesson with what the schedule and the register say", async () => {
    show();
    const [maths, swedish, art] = await rows();

    expect(screen.getByRole("region", { name: "I dag" })).toBeInTheDocument();
    expect(await screen.findByText("Kommer senare till 10:00, sjuk, av vårdnadshavare")).toBeInTheDocument();
    expect(maths).toHaveTextContent("08:10–08:50MatematikOgiltig frånvaroA1 · Tora LindFlyttad från mån 13:00Anteckning: kom inte");
    expect(swedish).toHaveTextContent("09:10–09:50SvenskaVikarieOgiltig frånvaroA1");
    expect(art).toHaveTextContent("11:10–11:50BildInte registreradA1 · Tora Lind");
    expect(screen.queryByText("Slöjd")).toBeNull();
    expect(screen.getByRole("link", { name: "Öppna registret för Matematik 08:10" })).toHaveAttribute("href", expect.stringContaining("/teacher/attendance/l-ma"));
    expect(screen.getByRole("button", { name: "Gör giltiga" })).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith(`/api/v1/attendance/pupils/${PUPIL}?date=${TODAY}`);
    expect(get).toHaveBeenCalledWith(`/api/v1/absence-reports?date=${TODAY}&studentId=${PUPIL}`);
  });

  it("offers no register and no change to one who does not write Drift", async () => {
    show(false);
    expect(await rows()).toHaveLength(3);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button", { name: "Gör giltiga" })).toBeNull();
  });

  it("marks a lesson that stands in a new room", async () => {
    state.week = weekOf([planned("l-ma", "Matematik", "08:10", "08:50", { newRoom: true })]);
    state.register = [{ lessons: [MATHS] }];
    show();
    expect((await rows())[0]).toHaveTextContent("Ny sal");
  });

  it("says that a cancelled lesson is cancelled and links no register of it", async () => {
    state.register = [{ lessons: [held("l-ma", "Matematik", "07", { cancelled: true })] }];
    state.week = weekOf([planned("l-ma", "Matematik", "08:10", "08:50", { status: "CANCELLED", teachers: [] })]);
    show();
    expect((await rows())[0]).toHaveTextContent("MatematikInställdA1");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows a lesson the pupil has left but is marked on, on the school's clock", async () => {
    state.register = [{ lessons: [held("l-gone", "Teknik", "12", { status: "PRESENT" })] }];
    state.week = weekOf([]);
    show();
    await screen.findByText("Teknik");
    expect(screen.getByText("Teknik").closest("li")).toHaveTextContent("13:10–13:50TeknikNärvarande");
  });

  it("sets the lessons in the order of the clock, those of the register alone among them", async () => {
    state.register = [{ lessons: [held("l-gone", "Teknik", "09", { status: "PRESENT" }), MATHS] }];
    state.week = weekOf([planned("l-ma", "Matematik", "08:10", "08:50"), planned("l-bi", "Bild", "11:10", "11:50")]);
    show();
    expect((await rows()).map((row) => row.textContent?.slice(0, 5))).toEqual(["08:10", "10:10", "11:10"]);
  });

  it("shows the schedule alone, and says nothing of any register, when the register is not read", async () => {
    state.register = [failed()];
    show();
    expect(await rows()).toHaveLength(3);
    expect(screen.getByText("Närvaron gick inte att hämta. Ladda om sidan för att försöka igen.")).toBeInTheDocument();
    expect(screen.queryByText("Inte registrerad")).toBeNull();
    expect(screen.queryByRole("button", { name: "Gör giltiga" })).toBeNull();
  });

  it("shows the register alone when the week is not read", async () => {
    state.week = failed();
    show();
    const [maths] = await rows();
    expect(maths).toHaveTextContent("08:10–08:50MatematikOgiltig frånvaroAnteckning: kom inte");
    expect(screen.getByText("Schemats uppgifter om lärare, sal och ändringar går inte att visa för den här dagen.")).toBeInTheDocument();
  });

  it("says so when neither is read, and when the reports are not", async () => {
    state.week = failed();
    state.register = [failed()];
    state.reports = failed();
    show();
    expect(await screen.findByText("Dagen kunde inte hämtas. Ladda om sidan för att försöka igen.")).toBeInTheDocument();
    expect(screen.getByText("Anmälningarna kunde inte hämtas.")).toBeInTheDocument();
    expect(screen.queryByText("Ingen lektion den dagen.")).toBeNull();
  });

  it("says nothing of a day without lessons in the week when the register is not read", async () => {
    state.week = weekOf([]);
    state.register = [failed()];
    show();
    expect(await screen.findByText("Närvaron gick inte att hämta. Ladda om sidan för att försöka igen.")).toBeInTheDocument();
    expect(screen.queryByText("Ingen lektion den dagen.")).toBeNull();
  });

  it("says that a day holds nothing, and names the day once another is asked about", async () => {
    state.register = [{ lessons: [] }];
    state.week = weekOf([]);
    state.reports = [];
    show();
    expect(await screen.findByText("Ingen lektion den dagen.")).toBeInTheDocument();
    expect(screen.getByText("Ingen frånvaro är anmäld den dagen.")).toBeInTheDocument();

    const box = screen.getByRole("textbox", { name: "Dag" });
    await userEvent.clear(box);
    await userEvent.type(box, "2027-01-12");
    await userEvent.tab();

    expect(await screen.findByRole("region", { name: "Tisdag 12 januari" })).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith(`/api/v1/attendance/pupils/${PUPIL}?date=2027-01-12`);
    expect(get).toHaveBeenCalledWith(`/api/v1/family/schedule?studentId=${PUPIL}&week=2027-01-12`);
    expect(get).toHaveBeenCalledWith(`/api/v1/absence-reports?date=2027-01-12&studentId=${PUPIL}`);
  });

  it("reads the register again when the page is drawn anew, though what it read is still fresh", async () => {
    // The register is opened from here and saved on a page that knows nothing of this read, and the app keeps an answer fresh for 30 s (app-providers).
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    state.register = [{ lessons: [MATHS] }, { lessons: [{ ...MATHS, status: "PRESENT", covered: false }] }];
    const first = show(true, client);
    expect((await rows())[0]).toHaveTextContent("Ogiltig frånvaro");
    first.unmount();

    show(true, client);
    await waitFor(async () => expect((await rows())[0]).toHaveTextContent("Närvarande"));
  });
});

describe("Gör giltiga", () => {
  const confirm = async () => {
    await userEvent.click(await screen.findByRole("button", { name: "Gör giltiga" }));
    const dialog = await screen.findByRole("dialog", { name: "Gör frånvaron giltig?" });
    expect(dialog).toHaveTextContent("Registret ändras för: 08:10 Matematik, 09:10 Svenska.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Gör giltiga" }));
  };
  const excused = (lesson: PupilDayLesson): PupilDayLesson => ({ ...lesson, status: "EXCUSED" });

  it("writes each lesson by the register's own write, with its note as it stands", async () => {
    state.register = [{ lessons: [MATHS, SWEDISH, ART] }, { lessons: [MATHS, SWEDISH, ART] }, { lessons: [excused(MATHS), excused(SWEDISH), ART] }];
    show();
    await confirm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("2 lektioner har nu giltig frånvaro."));
    expect(post.mock.calls).toEqual([
      ["/api/v1/attendance/report", { calendarLessonId: "l-ma", records: [{ studentId: PUPIL, status: "EXCUSED", note: "kom inte" }] }],
      ["/api/v1/attendance/report", { calendarLessonId: "l-sv", records: [{ studentId: PUPIL, status: "EXCUSED" }] }],
    ]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Gör giltiga" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("region", { name: "I dag" })).toHaveFocus());
  });

  it("leaves a lesson that changed while the question stood, and says so", async () => {
    const here = { ...SWEDISH, status: "PRESENT" as const };
    state.register = [{ lessons: [MATHS, SWEDISH] }, { lessons: [MATHS, here] }, { lessons: [excused(MATHS), here] }];
    show();
    await confirm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("En lektion har nu giltig frånvaro. Ändrades under tiden och rördes inte: 09:10 Svenska."));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("writes no lesson that the question did not name", async () => {
    const late = held("l-ty", "Tyska", "09", { status: "ABSENT", covered: true });
    state.register = [
      { lessons: [MATHS, SWEDISH] },
      { lessons: [MATHS, SWEDISH, late] },
      { lessons: [excused(MATHS), excused(SWEDISH), late] },
    ];
    show();
    await confirm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("2 lektioner har nu giltig frånvaro."));
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("writes nothing and says what changed when no lesson is invalid absence any longer", async () => {
    state.register = [{ lessons: [MATHS, SWEDISH] }, { lessons: [excused(MATHS), { ...SWEDISH, covered: false }] }];
    show();
    await confirm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Ändrades under tiden och rördes inte: 08:10 Matematik, 09:10 Svenska."));
    expect(post).not.toHaveBeenCalled();
  });

  it("says which lessons are left as invalid absence when a write is refused", async () => {
    post.mockRejectedValueOnce(new ApiError(409, "Registret kunde inte sparas just nu."));
    state.register = [{ lessons: [MATHS, SWEDISH] }, { lessons: [MATHS, SWEDISH] }, { lessons: [MATHS, excused(SWEDISH)] }];
    show();
    await confirm();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "En lektion har nu giltig frånvaro. Registret kunde inte sparas just nu. Kvar som ogiltig frånvaro: 08:10 Matematik.",
      ),
    );
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("claims no authorised absence for a lesson whose write was refused and whose mark was changed meanwhile", async () => {
    post.mockRejectedValueOnce(new ApiError(409, "Registret kunde inte sparas just nu."));
    const here = { ...MATHS, status: "PRESENT" as const };
    state.register = [{ lessons: [MATHS, SWEDISH] }, { lessons: [MATHS, SWEDISH] }, { lessons: [here, excused(SWEDISH)] }];
    show();
    await confirm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("En lektion har nu giltig frånvaro. Ändrades under tiden och rördes inte: 08:10 Matematik."));
  });

  it("reads a lost answer off the register", async () => {
    post.mockRejectedValue(new TypeError("Failed to fetch"));
    state.register = [{ lessons: [MATHS, SWEDISH] }, { lessons: [MATHS, SWEDISH] }, { lessons: [excused(MATHS), excused(SWEDISH)] }];
    show();
    await confirm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("2 lektioner har nu giltig frånvaro."));
  });

  it("writes nothing when the register cannot be read at the confirmation", async () => {
    state.register = [{ lessons: [MATHS, SWEDISH] }, failed(), { lessons: [MATHS, SWEDISH] }];
    show();
    await confirm();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Registret gick inte att läsa. Inget ändrades."));
    expect(post).not.toHaveBeenCalled();
  });

  it("says that it cannot see what was saved when the register cannot be read afterwards", async () => {
    state.register = [{ lessons: [MATHS, SWEDISH] }, { lessons: [MATHS, SWEDISH] }, failed(), { lessons: [MATHS, SWEDISH] }];
    show();
    await confirm();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Det går inte att se vad som sparades. Titta i listan om en stund."));
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("goes back to the button from a question that is left, having written nothing", async () => {
    show();
    const button = await screen.findByRole("button", { name: "Gör giltiga" });
    await userEvent.click(button);
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
    expect(post).not.toHaveBeenCalled();
  });

  it("offers no change of a late mark, reported or not", async () => {
    state.register = [{ lessons: [{ ...MATHS, status: "LATE" }] }];
    state.week = weekOf([planned("l-ma", "Matematik", "08:10", "08:50")]);
    show();
    expect((await rows())[0]).toHaveTextContent("Sen");
    expect(screen.queryByRole("button", { name: "Gör giltiga" })).toBeNull();
  });

  it("changes nothing where no report covers the absence", async () => {
    state.register = [{ lessons: [{ ...MATHS, covered: false }] }];
    state.week = weekOf([planned("l-ma", "Matematik", "08:10", "08:50")]);
    show();
    expect((await rows())[0]).toHaveTextContent("Ogiltig frånvaro");
    expect(screen.queryByRole("button", { name: "Gör giltiga" })).toBeNull();
  });
});

const LEFT = "Eleven står inte längre på lektionens klasslista. Frånvaron går inte att ändra.";
const readsOfWeek = () => get.mock.calls.filter(([path]) => String(path).startsWith("/api/v1/family/schedule?")).length;

describe("what the day cannot offer or no longer holds", () => {
  const gone = held("l-old", "Historia", "12", { status: "ABSENT", covered: true, onRoster: false });

  it("offers no change for reported absence on a lesson the pupil has left, and says why to one who writes", async () => {
    state.register = [{ lessons: [gone] }];
    state.week = weekOf([]);
    show();
    expect((await screen.findByText("Historia")).closest("li")).toHaveTextContent(LEFT);
    expect(screen.queryByRole("button", { name: "Gör giltiga" })).toBeNull();
  });

  it("says nothing of the list to one who does not write, and nothing where the mark is another", async () => {
    state.register = [{ lessons: [gone, { ...gone, lessonId: "l-late", subject: "Fysik", status: "LATE" }] }];
    state.week = weekOf([]);
    const first = show(false);
    await screen.findByText("Historia");
    expect(screen.queryByText(LEFT)).toBeNull();
    first.unmount();

    show();
    await screen.findByText("Historia");
    expect(screen.getAllByText(LEFT)).toHaveLength(1);
    expect(screen.getByText("Fysik").closest("li")).not.toHaveTextContent(LEFT);
  });

  it("names in the question only the lessons whose list the pupil is on", async () => {
    state.register = [{ lessons: [gone, SWEDISH] }];
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Gör giltiga" }));
    expect(await screen.findByRole("dialog", { name: "Gör frånvaron giltig?" })).toHaveTextContent("Registret ändras för: 09:10 Svenska.");
  });

  it("writes nothing for a lesson the pupil left while the question stood", async () => {
    state.register = [{ lessons: [SWEDISH] }, { lessons: [{ ...SWEDISH, onRoster: false }] }];
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Gör giltiga" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Gör giltiga" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Ändrades under tiden och rördes inte: 09:10 Svenska."));
    expect(post).not.toHaveBeenCalled();
  });

  it("says of an ended lesson with no mark that it has none, and of no other lesson", async () => {
    state.register = [
      {
        lessons: [
          held("l-over", "Historia", "07", { ended: true }),
          held("l-open", "Fysik", "08", { ended: false }),
          held("l-off", "Kemi", "09", { ended: true, cancelled: true }),
          held("l-marked", "Biologi", "10", { ended: true, status: "PRESENT" }),
          held("l-missing", "Geografi", "11", { ended: true, registerMissing: true }),
        ],
      },
    ];
    state.week = weekOf([]);
    show();
    await screen.findByText("Historia");
    expect(screen.getAllByText("Inget märke")).toHaveLength(1);
    expect(screen.getByText("Historia").closest("li")).toHaveTextContent("Inget märke");
  });

  it("says when the pupil began in the class, and then not that the day had no lesson", async () => {
    state.register = [{ lessons: [], classSince: "2027-01-12" }];
    state.week = weekOf([]);
    show();
    expect(await screen.findByText("Elevens nuvarande klass gäller från 12 januari. Den valda dagen visas klasslektioner bara om de har ett märke.")).toBeInTheDocument();
    expect(screen.queryByText("Ingen lektion den dagen.")).toBeNull();
  });

  it("names the year of a class begun in another year, above the lessons that are marked", async () => {
    state.register = [{ lessons: [held("l-old", "Historia", "12", { status: "PRESENT" })], classSince: "2026-12-07" }];
    state.week = weekOf([]);
    show();
    expect(await screen.findByText("Elevens nuvarande klass gäller från 7 december 2026. Den valda dagen visas klasslektioner bara om de har ett märke.")).toBeInTheDocument();
    expect(screen.getByText("Historia")).toBeInTheDocument();
  });

  const heldBefore = async () => {
    state.register = [{ lessons: [MATHS, SWEDISH, ART], classSince: "2027-01-12" }];
    const view = show();
    expect(await screen.findByRole("button", { name: "Gör giltiga" })).toBeInTheDocument();
    expect(screen.getByText(/Elevens nuvarande klass gäller från/)).toBeInTheDocument();
    expect((await rows())[0]).toHaveTextContent("Tora Lind");
    return view;
  };

  it("shows nothing of the register it held before when a later read of it fails", async () => {
    const { client } = await heldBefore();
    state.register = [failed()];
    await act(() => client.invalidateQueries());

    expect(await screen.findByText("Närvaron gick inte att hämta. Ladda om sidan för att försöka igen.")).toBeInTheDocument();
    expect(screen.queryByText("Ogiltig frånvaro")).toBeNull();
    expect(screen.queryByText("Inte registrerad")).toBeNull();
    expect(screen.queryByRole("button", { name: "Gör giltiga" })).toBeNull();
    expect(screen.queryByText(/Elevens nuvarande klass gäller från/)).toBeNull();
    expect((await rows())[0]).toHaveTextContent("Tora Lind");
  });

  it("shows nothing of the week it held before when a later read of it fails", async () => {
    const { client } = await heldBefore();
    state.week = failed();
    await act(() => client.invalidateQueries());

    expect(await screen.findByText("Schemats uppgifter om lärare, sal och ändringar går inte att visa för den här dagen.")).toBeInTheDocument();
    const [maths] = await rows();
    expect(maths).toHaveTextContent("Ogiltig frånvaro");
    expect(maths).not.toHaveTextContent("Tora Lind");
  });

  it("asks once for a week that is refused, and twice for one that fails", async () => {
    state.week = new ApiError(400, "That week is not open.");
    const first = show();
    await screen.findByText("Schemats uppgifter om lärare, sal och ändringar går inte att visa för den här dagen.");
    expect(readsOfWeek()).toBe(1);
    first.unmount();

    get.mockClear();
    state.week = failed();
    show();
    await screen.findByText("Schemats uppgifter om lärare, sal och ändringar går inte att visa för den här dagen.");
    expect(readsOfWeek()).toBe(2);
  });
});

describe("after Gör giltiga", () => {
  const ask = async () => userEvent.click(await screen.findByRole("button", { name: "Gör giltiga" }));

  it("reads the register of the lesson anew where the register's own page holds it", async () => {
    const { client } = show();
    client.setQueryData(["lessonAttendance", "l-ma"], []);
    await ask();
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Gör giltiga" }));

    await waitFor(() => expect(client.getQueryState(["lessonAttendance", "l-ma"])?.isInvalidated).toBe(true));
  });

  it("gives the focus back to the button once a later question is put away", async () => {
    // The second lesson is still invalid absence after the write, so the button stays.
    state.register = [{ lessons: [MATHS, SWEDISH] }, { lessons: [MATHS, SWEDISH] }, { lessons: [{ ...MATHS, status: "EXCUSED" }, SWEDISH] }];
    show();
    await ask();
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Gör giltiga" }));
    await waitFor(() => expect(screen.getByRole("region", { name: "I dag" })).toHaveFocus());

    await ask();
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Avbryt" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Gör giltiga" })).toHaveFocus());
  });
});
