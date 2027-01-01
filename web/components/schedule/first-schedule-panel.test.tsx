import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { FirstSchedulePanel, type FirstSchedulePanelProps } from "./first-schedule-panel";
import { ApiError } from "@/lib/api";
import { DirectReachDeclined } from "@/lib/direct-reach";
import { FIRST_SCHEDULE_BUTTON, firstScheduleKey, readInstant, type FirstScheduleRun } from "@/lib/first-schedule";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * The panel of Lägg ett första schema: what it says of a run and what its buttons send. The run is the gateway's; the panel only reads it and asks.
 */

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post } }));

const run = (over: Partial<FirstScheduleRun> = {}): FirstScheduleRun => ({
  id: "run-1",
  academicYearId: "y1",
  status: "SUCCEEDED",
  mayMoveStanding: false,
  attempt: 1,
  phase: null,
  pass: 0,
  round: 0,
  rounds: 0,
  roundGrade: null,
  total: 40,
  laid: 40,
  placed: 30,
  moved: 2,
  leftover: [],
  stopReason: null,
  errorCode: null,
  error: null,
  createdAt: "2026-12-25T13:05:00.000Z",
  finishedAt: "2026-12-25T13:09:00.000Z",
  undoneAt: null,
  versionId: "version-1",
  startedBy: "Alva Ek",
  canContinue: false,
  canUndo: true,
  changed: null,
  publishedSince: null,
  ...over,
});

const groups = new Map([
  ["g1", { name: "7A" }],
  ["g2", { name: "8B" }],
]);
const subjects = new Map([
  ["ma", { name: "Matematik" }],
  ["sv", { name: "Svenska" }],
]);

/** The tray as the gateway answers it, and Vad kom in with no gap: both are read by the panel beside the run. */
let trayBricks: object[] = [];
const answers = (current: FirstScheduleRun | null) => async (url: string) => {
  if (url.startsWith("/api/v1/board-tray")) return { bricks: trayBricks, groups: [], tally: { lessons: trayBricks.length, left: trayBricks.length } };
  if (url.startsWith("/api/v1/intake")) return { year: { id: "y1", name: "2026/2027", isActive: true }, areas: [], hard: 0, soft: 0, info: 0 };
  return { run: current };
};

function mount(current: FirstScheduleRun | null, over: Partial<FirstSchedulePanelProps> = {}, locale: "sv" | "en" = "sv") {
  get.mockImplementation(answers(current));
  const guard = vi.fn(async (go: () => Promise<unknown>, _options?: unknown) => go());
  const props: FirstSchedulePanelProps = {
    yearId: "y1",
    yearName: "2026/2027",
    writable: true,
    groupById: groups,
    subjectById: subjects,
    onShowGroup: vi.fn(),
    onOpenBrick: vi.fn(),
    onClose: vi.fn(),
    guard: guard as unknown as FirstSchedulePanelProps["guard"],
    onRestored: vi.fn(),
    ...over,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en}>
        <button type="button" id={FIRST_SCHEDULE_BUTTON}>
          toolbar
        </button>
        <FirstSchedulePanel {...props} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { props, guard, client, invalidate };
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  post.mockResolvedValue({ runId: "run-2" });
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  trayBricks = [];
  window.localStorage.clear();
});
afterEach(() => cleanup());

const live = () => document.querySelector('[aria-live="polite"]')!.textContent;

describe("FirstSchedulePanel: starting", () => {
  it("starts without the box, through the question of Direkt, for the year shown", async () => {
    const { guard } = mount(null);
    fireEvent.click(await screen.findByRole("button", { name: "Starta" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/first-schedule", { academicYearId: "y1", mayMoveStanding: false }));
    expect(guard.mock.calls[0]![1]).toEqual({ change: "firstSchedule", academicYearId: "y1" });
  });

  it("starts with the box when it is ticked", async () => {
    mount(null);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Får även flytta lektioner som redan låg" }));
    fireEvent.click(screen.getByRole("button", { name: "Starta" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/first-schedule", { academicYearId: "y1", mayMoveStanding: true }));
  });

  it("says nothing when the reader says no to the question, and the gateway's refusal in the catalogue's sentence", async () => {
    const declined = vi.fn(async () => Promise.reject(new DirectReachDeclined()));
    mount(null, { guard: declined as unknown as FirstSchedulePanelProps["guard"] });
    fireEvent.click(await screen.findByRole("button", { name: "Starta" }));
    await waitFor(() => expect(declined).toHaveBeenCalled());
    expect(toast.error).not.toHaveBeenCalled();
    cleanup();

    post.mockRejectedValue(new ApiError(409, "Gatewayens mening.", "FIRST_SCHEDULE_NOTHING_TO_LAY"));
    mount(null);
    fireEvent.click(await screen.findByRole("button", { name: "Starta" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  });

  it("offers a reader of the grundschema no button", async () => {
    mount(null, { writable: false });
    expect(await screen.findByText(sv.firstSchedule.intro)).toBeInTheDocument();
    // Where the school reads more (F1d): the panel names the handbook's section, as the time-out card's sentence does.
    expect(screen.getByText(sv.firstSchedule.help, { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Öppna avsnitt 3.9 i handboken" })).toHaveAttribute("href", "/sv/handbok/anvandare#s39");
    expect(screen.queryByRole("button", { name: "Starta" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("says that the run cannot be read, and reads again", async () => {
    get.mockRejectedValueOnce(new ApiError(500, "x", undefined));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="sv" messages={sv}>
          <FirstSchedulePanel yearId="y1" yearName="2026/2027" writable groupById={groups} subjectById={subjects} onShowGroup={vi.fn()} onOpenBrick={vi.fn()} onClose={vi.fn()} guard={(go) => go()} onRestored={vi.fn()} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Det gick inte att läsa körningen.")).toBeInTheDocument();
    get.mockImplementation(answers(null));
    fireEvent.click(screen.getByRole("button", { name: "Försök igen" }));
    expect(await screen.findByRole("button", { name: "Starta" })).toBeInTheDocument();
  });

  it("is remembered closed for this attempt", async () => {
    const { props } = mount(run());
    await screen.findByTestId("first-schedule-ended");
    fireEvent.click(screen.getByRole("button", { name: "Stäng panelen" }));
    expect(props.onClose).toHaveBeenCalled();
    expect(window.localStorage.getItem("firstSchedule.closed.run-1.1")).toBe("1");
  });
});

describe("FirstSchedulePanel: while it goes", () => {
  it("says the round and the year, how many are laid of all, who started it, and stops", async () => {
    mount(run({ status: "RUNNING", phase: "ROUNDS", round: 2, rounds: 9, roundGrade: 7, laid: 12, finishedAt: null, canUndo: false }));
    expect((await screen.findByTestId("first-schedule-phase")).textContent).toBe("Lägger omgång 2 av 9, årskurs 7.");
    const bar = screen.getByRole("progressbar", { name: "Lagda lektioner" });
    expect(bar.getAttribute("aria-valuenow")).toBe("12");
    expect(bar.getAttribute("aria-valuemax")).toBe("40");
    expect(screen.getByText("Lagda 12 av 40 lektioner")).toBeInTheDocument();
    expect(screen.getByText(/av Alva Ek\.$/)).toBeInTheDocument();
    // The state is said politely, by its phase: neither the count nor the round, which change every few seconds.
    expect(live()).toBe(sv.firstSchedule.spoken.ROUNDS);
    fireEvent.click(screen.getByRole("button", { name: "Stoppa" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/first-schedule/run-1/stop"));
  });

  it.each([
    [{ status: "RUNNING", phase: "ENGINE", round: 0, rounds: 0, roundGrade: null }, "Söker tider för hela veckans lektioner på en gång. Det tar några minuter."],
    [{ status: "RUNNING", phase: "ENGINE", round: 2, rounds: 5, roundGrade: null }, "Lägger det som hittades: 2 av 5."],
    [{ status: "RUNNING", phase: "ROUNDS", round: 1, rounds: 4, roundGrade: 0 }, "Lägger omgång 1 av 4, förskoleklass."],
    [{ status: "RUNNING", phase: "ROUNDS", round: 1, rounds: 4, roundGrade: null }, "Lägger omgång 1 av 4."],
    [{ status: "RUNNING", phase: "PASSES", pass: 2, round: 3, rounds: 5, roundGrade: 4 }, "Lägger det som blev över, varv 2: omgång 3 av 5, årskurs 4."],
    [{ status: "RUNNING", phase: "ROOM", round: 6, rounds: 11 }, "Gör plats för det som inte fick plats: 6 av 11."],
    [{ status: "RUNNING", phase: "AGAIN", round: 1, rounds: 2, roundGrade: 2 }, "Lägger det som blev över en gång till: omgång 1 av 2, årskurs 2."],
    [{ status: "RUNNING", phase: "CLASSROOMS", round: 3, rounds: 8, roundGrade: null }, "Söker sal åt lektioner utan sal: 3 av 8."],
    [{ status: "RUNNING", phase: null }, "Körningen börjar."],
    [{ status: "PENDING", phase: null }, "Väntar på att börja. Högst två körningar går samtidigt, och en publicering väntas ut."],
    [{ status: "STOPPING", phase: "ROUNDS", round: 1, rounds: 4 }, "Stoppar. Steget som skriver blir klart först, och det som redan lagts står kvar."],
    [{ status: "STOPPING", phase: "ENGINE", round: 0, rounds: 0, placed: 0, moved: 0 }, "Stoppar. Inget har lagts än."],
    [{ status: "STOPPING", phase: "ROOM", round: 1, rounds: 4, placed: 0, moved: 1 }, "Stoppar. Steget som skriver blir klart först, och det som redan lagts står kvar."],
    // The first write is open: its lessons are not in the row's counts yet, and it finishes all the same.
    [{ status: "STOPPING", phase: "ROUNDS", round: 1, rounds: 4, placed: 0, moved: 0 }, "Stoppar. Steget som skriver blir klart först, och det som redan lagts står kvar."],
    [{ status: "STOPPING", phase: "ENGINE", round: 1, rounds: 5, placed: 0, moved: 0 }, "Stoppar. Steget som skriver blir klart först, och det som redan lagts står kvar."],
  ] as const)("says %j as '%s'", async (over, sentence) => {
    mount(run({ ...over, finishedAt: null, canUndo: false }));
    expect((await screen.findByTestId("first-schedule-phase")).textContent).toBe(sentence);
  });

  it("says that a board somebody works on makes the run take longer, before it is started and while it goes", async () => {
    mount(null);
    expect(await screen.findByText(sv.firstSchedule.busyNote)).toBeInTheDocument();
    // And about how long it takes, with no time promised.
    expect(screen.getByText(sv.firstSchedule.duration)).toBeInTheDocument();
    cleanup();
    mount(run({ status: "RUNNING", phase: "ROOM", round: 1, rounds: 2, finishedAt: null, canUndo: false }));
    await screen.findByTestId("first-schedule-phase");
    expect(screen.getByText(new RegExp(sv.firstSchedule.busyNote))).toHaveTextContent(`${sv.firstSchedule.leaveNote} ${sv.firstSchedule.busyNote}`);
  });

  it("offers no second stop while it stops, and no button to a reader", async () => {
    mount(run({ status: "STOPPING", finishedAt: null }));
    expect(await screen.findByRole("button", { name: "Stoppa" })).toBeDisabled();
    cleanup();
    mount(run({ status: "RUNNING", finishedAt: null }), { writable: false });
    await screen.findByTestId("first-schedule-phase");
    expect(screen.queryByRole("button", { name: "Stoppa" })).toBeNull();
  });
});

describe("FirstSchedulePanel: when it has ended", () => {
  const leftover = [
    { postId: "p1", studentGroupId: "g2", subjectId: "ma", reason: "STANDING_IN_THE_WAY", count: 1 },
    { postId: "p2", studentGroupId: "g1", subjectId: "sv", reason: "NO_ROOM", count: 2 },
    { postId: "p3", studentGroupId: "g1", subjectId: "sv", reason: "NO_ROOM", count: 1 },
    { postId: "p4", studentGroupId: "g1", subjectId: "ma", reason: "A_NEW_ONE", count: 1 },
  ];

  it("lists what was left by class, merged over its posts, each with its reason and a way to the class", async () => {
    const { props } = mount(run({ laid: 35, leftover }));
    expect((await screen.findByTestId("first-schedule-ended")).textContent).toBe("Klart. 5 lektioner gick inte att lägga.");
    const rows = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "7A, Matematik: 1 lektionEn orsak som sidan inte har ord för än. Ladda om sidan.Visa 7A",
      `7A, Svenska: 3 lektionerTid finns, men ingen ledig sal.Visa 7A${sv.firstSchedule.next.hint.NO_ROOM}Öppna brickanSalar`,
      "8B, Matematik: 1 lektionLektioner som redan låg står i vägen. Kryssa i ”Får även flytta lektioner som redan låg” och starta en ny körning.Visa 8BFörbered en ny körning med krysset",
    ]);
    fireEvent.click(within(rows[2]!).getByRole("button", { name: "Visa 8B" }));
    expect(props.onShowGroup).toHaveBeenCalledWith("g2");
  });

  it("says which rules shut the free times of what is left, once each over the posts of a row, in the words of the fill", async () => {
    mount(
      run({
        laid: 37,
        leftover: [
          { postId: "p2", studentGroupId: "g1", subjectId: "sv", reason: "NO_FREE_START", count: 2, stoppedBy: ["DISTRIBUTION", "TEACHER_DAYS"] },
          { postId: "p3", studentGroupId: "g1", subjectId: "sv", reason: "NO_FREE_START", count: 1, stoppedBy: ["DISTRIBUTION", "TEACHER_DAY_MINUTES"] },
        ],
      }),
    );
    const [row] = within(await screen.findByRole("list")).getAllByRole("listitem");
    expect(row!.textContent).toContain("De tider då lärare och klass är lediga stängs av: ämnets fördelningsregel, lärarens undervisningsdagar per vecka, lärarens undervisningstid per dag.");
  });

  it("says the end of a run that laid everything, was stopped and was broken off", async () => {
    mount(run());
    expect((await screen.findByTestId("first-schedule-ended")).textContent).toBe("Klart: alla lektioner ligger på brädet.");
    expect(screen.getByText("Lagda 40 av 40 lektioner. Körningen lade 30 lektioner och gjorde 2 flyttningar.")).toBeInTheDocument();
    expect(live()).toBe("Klart: alla lektioner ligger på brädet.");
    cleanup();
    mount(run({ status: "STOPPED", laid: 10, canContinue: true }));
    expect((await screen.findByTestId("first-schedule-ended")).textContent).toBe("Körningen stoppades. Det som lagts står kvar.");
    cleanup();
    mount(run({ status: "FAILED", errorCode: "FIRST_SCHEDULE_INTERRUPTED", canContinue: true }));
    expect(await screen.findByText(sv.firstSchedule.failed.FIRST_SCHEDULE_INTERRUPTED)).toBeInTheDocument();
    cleanup();
    mount(run({ status: "FAILED", errorCode: "SOMETHING_ELSE", canContinue: true }));
    // A code the panel has no words for is not shown.
    expect(await screen.findByText(sv.firstSchedule.failed.OTHER)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("SOMETHING_ELSE");
  });

  it("says of a run the board was too busy for that it can be continued, and of a brick whose write was missed that the board changed", async () => {
    mount(run({ status: "FAILED", errorCode: "FIRST_SCHEDULE_BOARD_BUSY", canContinue: true }));
    expect(await screen.findByText(sv.firstSchedule.failed.FIRST_SCHEDULE_BOARD_BUSY)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fortsätt" })).toBeInTheDocument();
    cleanup();
    mount(run({ status: "STOPPED", laid: 39, canContinue: true, leftover: [{ postId: "p", studentGroupId: "g1", subjectId: "ma", reason: "BOARD_CHANGED", count: 1 }] }));
    expect(await screen.findByText("Brädet ändrades just när de skulle läggas. Kör igen för resten.")).toBeInTheDocument();
  });

  it("offers no *Fortsätt* to a stopped or broken-off run whose version is removed, and says why neither way is there", async () => {
    for (const status of ["STOPPED", "FAILED"] as const) {
      mount(run({ status, canContinue: false, canUndo: false, versionId: null }));
      expect((await screen.findByTestId("first-schedule-no-undo")).textContent).toBe(sv.firstSchedule.noUndoNoVersionContinue);
      expect(screen.queryByRole("button", { name: "Fortsätt" })).toBeNull();
      expect(screen.getByRole("button", { name: "Ny körning" })).toBeInTheDocument();
      cleanup();
    }
  });

  it.each([
    ["DIRECT", "sv", sv.firstSchedule.undoPublishedDirect],
    ["DRAFT", "sv", sv.firstSchedule.undoPublishedDraft],
    ["DIRECT", "en", en.firstSchedule.undoPublishedDirect],
    ["DRAFT", "en", en.firstSchedule.undoPublishedDraft],
  ] as const)("says before *Ångra allt* that what was published (%s, %s) leaves the calendar too", async (publishedSince, locale, sentence) => {
    mount(run({ publishedSince }), {}, locale);
    const words = locale === "sv" ? sv : en;
    fireEvent.click(await screen.findByRole("button", { name: words.firstSchedule.undo }));
    expect((await screen.findByRole("dialog")).textContent).toContain(` ${sentence}`);
  });

  it("says of the lessons the run moved that a published one moves back in the calendar", async () => {
    mount(run({ moved: 2 }));
    fireEvent.click(await screen.findByRole("button", { name: "Ångra allt" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("flyttas den tillbaka även i kalendern");
  });

  it("says nothing of the calendar when nothing was published since the run began and nothing was moved", async () => {
    mount(run({ moved: 0 }));
    fireEvent.click(await screen.findByRole("button", { name: "Ångra allt" }));
    expect((await screen.findByRole("dialog")).textContent).not.toContain("kalendern");
  });

  it("continues a run that can be, through the question of Direkt", async () => {
    const { guard } = mount(run({ status: "STOPPED", canContinue: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Fortsätt" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/first-schedule/run-1/continue"));
    expect(guard.mock.calls[0]![1]).toEqual({ change: "firstSchedule", academicYearId: "y1" });
  });

  it("offers a new run, which shows the start form again", async () => {
    mount(run());
    fireEvent.click(await screen.findByRole("button", { name: "Ny körning" }));
    expect(screen.getByRole("button", { name: "Starta" })).toBeInTheDocument();
  });

  it("says before *Ångra allt* what will disappear, undoes, and tells the page", async () => {
    post.mockResolvedValue({});
    const { props } = mount(run({ placed: 30, moved: 2 }));
    fireEvent.click(await screen.findByRole("button", { name: "Ångra allt" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("30 lektioner som körningen lade tas bort från brädet, och det körningen flyttade läggs tillbaka");
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Ångra allt" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/first-schedule/run-1/undo", {}));
    await waitFor(() => expect(props.onRestored).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith("Schemat är som före körningen.");
  });

  it("undoes through the question of Direkt, for the year shown, and says nothing when the answer is no", async () => {
    post.mockResolvedValue({});
    const { guard } = mount(run());
    fireEvent.click(await screen.findByRole("button", { name: "Ångra allt" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ångra allt" }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(guard.mock.calls[0]![1]).toEqual({ change: "firstScheduleUndo", academicYearId: "y1" });
    cleanup();

    post.mockReset();
    toast.error.mockReset();
    const declined = vi.fn(async () => {
      throw new DirectReachDeclined();
    });
    mount(run(), { guard: declined as unknown as FirstSchedulePanelProps["guard"] });
    fireEvent.click(await screen.findByRole("button", { name: "Ångra allt" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ångra allt" }));
    await waitFor(() => expect(declined).toHaveBeenCalled());
    expect(post).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("asks about hand work in Direkt, sends the count back, and says when nothing was restored", async () => {
    post.mockRejectedValueOnce(new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 2, moved: 1, handChanged: 3 }));
    post.mockResolvedValue({});
    mount(run());
    fireEvent.click(await screen.findByRole("button", { name: "Ångra allt" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ångra allt" }));
    // The second question, Versioner's.
    fireEvent.click(await screen.findByRole("button", { name: sv.timetable.versionRestoreHandWorkConfirm }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/api/v1/first-schedule/run-1/undo", { confirmHandChanged: 3 }));
    cleanup();

    post.mockReset();
    post.mockRejectedValueOnce(new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 2, moved: 1, handChanged: 3 }));
    toast.error.mockReset();
    mount(run());
    fireEvent.click(await screen.findByRole("button", { name: "Ångra allt" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ångra allt" }));
    await screen.findByRole("button", { name: sv.timetable.versionRestoreHandWorkConfirm });
    fireEvent.click(screen.getByRole("button", { name: sv.common.cancel }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Inget återställdes."));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ canUndo: false, changed: { at: "2026-12-25T13:20:00.000Z", by: "Bo Berg" } }, /^Ångra allt går inte längre: Bo Berg ändrade schemat 25 dec\./],
    [{ canUndo: false, changed: { at: "2026-12-25T13:20:00.000Z", by: null } }, /^Ångra allt går inte längre: schemat ändrades 25 dec\./],
    [{ canUndo: false, changed: { at: null, by: null } }, /^Ångra allt går inte längre: något annat än körningen har ändrat schemat/],
    [{ canUndo: false, versionId: null, placed: 0, moved: 0 }, /^Körningen skrev ingenting/],
    [{ canUndo: false, versionId: null }, /^Versionen Före första schemat har tagits bort/],
    [{ canUndo: false }, /^Ångra allt går inte för den här körningen\.$/],
  ])("says why *Ångra allt* is not offered: %j", async (over, expected) => {
    mount(run(over));
    expect((await screen.findByTestId("first-schedule-no-undo")).textContent).toMatch(expected);
    expect(screen.queryByRole("button", { name: "Ångra allt" })).toBeNull();
  });

  it("shows the start form after an undo, and says when it was", async () => {
    mount(run({ undoneAt: "2026-12-25T14:00:00.000Z", canUndo: false }));
    expect(await screen.findByRole("button", { name: "Starta" })).toBeInTheDocument();
    expect(screen.getByText(/^Den förra körningen ångrades 25 dec\./)).toBeInTheDocument();
    expect(screen.queryByTestId("first-schedule-ended")).toBeNull();
    expect(screen.queryByTestId("first-schedule-no-undo")).toBeNull();
  });

  it("says it in English too", async () => {
    mount(run({ laid: 39, leftover: [{ postId: "p", studentGroupId: "g1", subjectId: "ma", reason: "TIME", count: 1 }] }), {}, "en");
    expect((await screen.findByTestId("first-schedule-ended")).textContent).toBe("Done. 1 lesson could not be laid.");
    expect(screen.getByRole("button", { name: "Undo everything" })).toBeInTheDocument();
  });
});

describe("FirstSchedulePanel: what it says around the run", () => {
  it("names the school year it speaks of, before a start and while a run goes", async () => {
    mount(null);
    expect(await screen.findByText("Läsåret 2026/2027")).toBeInTheDocument();
    cleanup();
    mount(run({ status: "RUNNING", phase: "ROUNDS", round: 1, rounds: 2, finishedAt: null, canUndo: false }));
    expect(await screen.findByText("Läsåret 2026/2027")).toBeInTheDocument();
  });

  it("says that the run cannot be read, and when what it shows was read, and keeps showing it", async () => {
    const { client } = mount(run({ status: "RUNNING", phase: "ROOM", round: 4, rounds: 61, laid: 12, finishedAt: null, canUndo: false }));
    await screen.findByTestId("first-schedule-phase");
    const read = client.getQueryState(firstScheduleKey("y1"))!.dataUpdatedAt;
    expect(screen.queryByText(/Det går inte att läsa läget/)).toBeNull();
    get.mockRejectedValue(new ApiError(500, "x", undefined));
    await client.refetchQueries({ queryKey: firstScheduleKey("y1") });
    expect(await screen.findByText(`Det går inte att läsa läget just nu. Det du ser lästes ${readInstant(read, "sv")}.`)).toBeInTheDocument();
    expect(screen.getByText("Lagda 12 av 40 lektioner")).toBeInTheDocument();
  });

  it("warns before a new run that the previous one can then no longer be undone, and leads back", async () => {
    mount(run());
    fireEvent.click(await screen.findByRole("button", { name: "Ny körning" }));
    expect(screen.getByText(sv.firstSchedule.newRunEndsUndo)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tillbaka" }));
    expect(screen.getByRole("button", { name: "Ångra allt" })).toBeInTheDocument();
    cleanup();
    // Nothing to lose: no warning. And an undone run has no summary to go back to.
    mount(run({ canUndo: false }));
    fireEvent.click(await screen.findByRole("button", { name: "Ny körning" }));
    expect(screen.queryByText(sv.firstSchedule.newRunEndsUndo)).toBeNull();
    cleanup();
    mount(run({ undoneAt: "2026-12-25T14:00:00.000Z", canUndo: false }));
    await screen.findByRole("button", { name: "Starta" });
    expect(screen.queryByRole("button", { name: "Tillbaka" })).toBeNull();
  });

  it("leaves the focus on its heading when the button that was pressed goes, and on the toolbar's button when it is closed", async () => {
    const heading = () => screen.getByRole("heading", { name: "Lägg ett första schema" });
    mount(null);
    fireEvent.click(await screen.findByRole("button", { name: "Starta" }));
    await waitFor(() => expect(document.activeElement).toBe(heading()));
    cleanup();
    mount(run({ status: "RUNNING", phase: "ROUNDS", round: 1, rounds: 2, finishedAt: null, canUndo: false }));
    fireEvent.click(await screen.findByRole("button", { name: "Stoppa" }));
    await waitFor(() => expect(document.activeElement).toBe(heading()));
    cleanup();
    mount(run({ status: "STOPPED", canContinue: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Fortsätt" }));
    await waitFor(() => expect(document.activeElement).toBe(heading()));
    cleanup();
    mount(run());
    fireEvent.click(await screen.findByRole("button", { name: "Ny körning" }));
    expect(document.activeElement).toBe(heading());
    screen.getByRole("button", { name: "Tillbaka" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Tillbaka" }));
    expect(document.activeElement).toBe(heading());
    fireEvent.click(screen.getByRole("button", { name: "Stäng panelen" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "toolbar" }));
    cleanup();
    post.mockResolvedValue({});
    mount(run());
    fireEvent.click(await screen.findByRole("button", { name: "Ångra allt" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ångra allt" }));
    await waitFor(() => expect(document.activeElement).toBe(heading()));
  });

  it("reads the board again when it has undone the run", async () => {
    post.mockResolvedValue({});
    const { invalidate } = mount(run());
    fireEvent.click(await screen.findByRole("button", { name: "Ångra allt" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ångra allt" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const keys = invalidate.mock.calls.map((call) => (call[0] as { queryKey: string[] }).queryKey[0]);
    expect(keys).toEqual(expect.arrayContaining(["boardTray", "masterLessons", "calendarLessons", "teacherLessons", "scheduleVersions", "firstSchedule"]));
  });

  it("takes no second press while the first is on its way", async () => {
    post.mockReturnValue(new Promise(() => undefined));
    mount(null);
    const start = await screen.findByRole("button", { name: "Starta" });
    fireEvent.click(start);
    await waitFor(() => expect(start).toBeDisabled());
    cleanup();
    mount(run({ status: "STOPPED", canContinue: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Fortsätt" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Ny körning" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Ångra allt" })).toBeDisabled();
  });

  it("reads the run again after a refusal", async () => {
    post.mockRejectedValue(new ApiError(409, "x", "FIRST_SCHEDULE_NOT_CONTINUABLE"));
    mount(run({ status: "STOPPED", canContinue: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Fortsätt" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it("says that nothing was written only of a run that laid and moved nothing, and keeps the sentence of a removed version for a run that cannot go on", async () => {
    mount(run({ canUndo: false, versionId: null, placed: 0, moved: 3 }));
    expect((await screen.findByTestId("first-schedule-no-undo")).textContent).toBe(sv.firstSchedule.noUndoNoVersion);
    cleanup();
    // Stopped before it saved a version: it can still be continued, so nothing is said to be removed.
    mount(run({ status: "STOPPED", canContinue: true, canUndo: false, versionId: null, placed: 0, moved: 0 }));
    expect((await screen.findByTestId("first-schedule-no-undo")).textContent).toBe(sv.firstSchedule.noUndoNothing);
  });
});

describe("FirstSchedulePanel: what comes next for what was left (G1)", () => {
  const leftOf = (reason: string) => [{ postId: "p1", studentGroupId: "g1", subjectId: "ma", reason, count: 1 }];
  const brick = (over: object = {}) => ({ postId: "p1", nth: 1, partKey: "k", lessonId: null, studentGroupId: "g1", subjectId: "ma", teacherId: "t1", minutes: 60, cannotPlace: null, ...over });
  const next = () => screen.queryByTestId("first-schedule-next");
  const ended = async (reason: string, over: Partial<FirstScheduleRun> = {}, panel: Partial<FirstSchedulePanelProps> = {}) => {
    const mounted = mount(run({ laid: 39, leftover: leftOf(reason), ...over }), panel);
    await screen.findByTestId("first-schedule-ended");
    return mounted;
  };
  const links = () => within(next()!).queryAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
  const buttons = () => within(next()!).queryAllByRole("button").map((button) => button.textContent);

  it.each([
    ["NO_FREE_START", ["Öppna brickan"], []],
    ["NO_ROOM", ["Öppna brickan"], [["Salar", "/sv/admin/rooms"]]],
    ["JUDGE", ["Öppna brickan"], []],
    ["REFUSED", ["Öppna brickan"], []],
    ["LOCK_NO_ROOM", [], [["Tillgänglighet", "/sv/admin/constraints#salslasningar"]]],
    ["NO_TEACHER", [], [["Tjänstefördelning", "/sv/admin/staffing"]]],
    ["BLOCK", [], [["Förlägg i veckan", "/sv/admin/placements"]]],
    ["STANDING_IN_THE_WAY", ["Förbered en ny körning med krysset"], []],
    ["LOCKED_IN_THE_WAY", ["Förbered en ny körning med krysset"], []],
    ["TIME", [], []],
    ["NOT_TRIED", [], []],
    ["BOARD_CHANGED", [], []],
  ])("offers after %s its own way on", async (reason, expectedButtons, expectedLinks) => {
    await ended(reason);
    expect(buttons()).toEqual(expectedButtons);
    expect(links()).toEqual(expectedLinks);
    expect(next()!.textContent).not.toContain("firstSchedule");
  });

  it("has a case above for every reason the run can give", async () => {
    const { LEFT_REASONS } = await import("@/lib/first-schedule");
    const { NEXT_OF } = await import("@/components/schedule/first-schedule-next");
    expect(Object.keys(NEXT_OF).sort()).toEqual([...LEFT_REASONS, "OTHER"].sort());
  });

  it("offers nothing after a reason the page has no words for: the sentence says to load it again", async () => {
    await ended("A_NEW_ONE");
    expect(next()).toBeNull();
  });

  it.each(["TIME", "NOT_TRIED", "BOARD_CHANGED"])("points after %s at the button below that the run offers", async (reason) => {
    await ended(reason, { status: "STOPPED", canContinue: true });
    expect(next()!.textContent).toBe(sv.firstSchedule.next.pressContinue);
    cleanup();
    await ended(reason);
    expect(next()!.textContent).toBe(sv.firstSchedule.next.pressNew);
  });

  it("gives a reader the pages and no button", async () => {
    await ended("NO_ROOM", {}, { writable: false });
    expect(buttons()).toEqual([]);
    expect(links()).toEqual([["Salar", "/sv/admin/rooms"]]);
    cleanup();
    await ended("STANDING_IN_THE_WAY", {}, { writable: false });
    expect(next()?.textContent ?? "").toBe("");
    cleanup();
    await ended("TIME", {}, { writable: false });
    expect(next()?.textContent ?? "").toBe("");
  });

  it("leads a block's card to the block and offers no brick, whatever the reason", async () => {
    await ended("NO_FREE_START", { leftover: [{ postId: "p", studentGroupId: "g1", subjectId: "ma", reason: "NO_FREE_START", count: 1, card: true }] });
    expect(screen.queryByRole("button", { name: "Öppna brickan för Matematik i 7A" })).toBeNull();
    expect(next()!.textContent).toContain(sv.firstSchedule.next.hint.BLOCK);
    expect(screen.getByRole("link", { name: sv.nav.placementWeek })).toHaveAttribute("href", "/sv/admin/placements");
  });

  const ofOne = (postId: string, card?: true) => ({ postId, studentGroupId: "g1", subjectId: "ma", reason: "NO_FREE_START", count: 1, ...(card ? { card } : {}) });
  it.each([
    ["the block's first", [ofOne("p", true), ofOne("q")]],
    ["the block's last", [ofOne("p"), ofOne("q", true)]],
  ])("offers the brick where only some of a row's lessons are a block's card (%s)", async (_, leftover) => {
    await ended("NO_FREE_START", { leftover });
    expect(screen.getByRole("button", { name: "Öppna brickan för Matematik i 7A" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: sv.nav.placementWeek })).toBeNull();
    expect(next()!.textContent).toContain(sv.firstSchedule.next.hint.NO_FREE_START);
  });

  it("says what to do beside the reasons whose door does not, to a writer alone", async () => {
    await ended("NO_FREE_START");
    expect(next()!.textContent).toContain(sv.firstSchedule.next.hint.NO_FREE_START);
    cleanup();
    await ended("BLOCK");
    expect(next()!.textContent).toContain(sv.firstSchedule.next.hint.BLOCK);
    cleanup();
    await ended("NO_ROOM", {}, { writable: false });
    expect(next()!.textContent).not.toContain(sv.firstSchedule.next.hint.NO_ROOM);
  });

  it("prepares a new run with the box ticked, and starts nothing", async () => {
    await ended("STANDING_IN_THE_WAY");
    fireEvent.click(screen.getByRole("button", { name: "Förbered en ny körning med krysset" }));
    expect(screen.getByRole("checkbox", { name: "Får även flytta lektioner som redan låg" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Starta" })).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Starta" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/first-schedule", { academicYearId: "y1", mayMoveStanding: true }));
  });

  const box = () => screen.getByRole("checkbox", { name: "Får även flytta lektioner som redan låg" });

  it.each([
    ["prepared from a row", () => fireEvent.click(screen.getByRole("button", { name: "Förbered en ny körning med krysset" }))],
    [
      "ticked by hand",
      () => {
        fireEvent.click(screen.getByRole("button", { name: "Ny körning" }));
        fireEvent.click(box());
      },
    ],
  ])("drops the tick %s when the form is left by Tillbaka: the next form opens without it", async (_how, tick) => {
    await ended("STANDING_IN_THE_WAY");
    tick();
    expect(box()).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Tillbaka" }));
    fireEvent.click(await screen.findByRole("button", { name: "Ny körning" }));
    expect(box()).not.toBeChecked();
    expect(post).not.toHaveBeenCalled();
  });

  it("drops the tick once the prepared run has begun: a later form opens without it", async () => {
    await ended("STANDING_IN_THE_WAY");
    fireEvent.click(screen.getByRole("button", { name: "Förbered en ny körning med krysset" }));
    get.mockImplementation(answers(run({ id: "run-2" })));
    fireEvent.click(screen.getByRole("button", { name: "Starta" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/first-schedule", { academicYearId: "y1", mayMoveStanding: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Ny körning" }));
    expect(box()).not.toBeChecked();
  });

  it("opens the brick of the row, read when it is pressed", async () => {
    const { props, invalidate } = await ended("NO_FREE_START");
    // Laid by someone else or not, the tray is asked now and not when the run ended.
    trayBricks = [brick({ subjectId: "sv" }), brick({ cannotPlace: "NO_TEACHER", nth: 2 }), brick({ nth: 3, lessonId: "lesson-9" })];
    fireEvent.click(screen.getByRole("button", { name: "Öppna brickan för Matematik i 7A" }));
    await waitFor(() => expect(props.onOpenBrick).toHaveBeenCalledWith({ key: "lesson-9", groupId: "g1" }));
    // The tray that is opened reads again first.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["boardTray"] });
    expect(toast.info).not.toHaveBeenCalled();
  });

  it.each([
    [[], "next.gone"],
    [[brick({ studentGroupId: "g2" }), brick({ subjectId: "sv" })], "next.gone"],
    [[brick({ card: 1, cannotPlace: "BLOCK" })], "next.ofABlock"],
  ] as const)("opens no empty tray when there is no brick to open: says it (%#)", async (bricks, key) => {
    const { props } = await ended("NO_FREE_START");
    trayBricks = [...bricks];
    fireEvent.click(screen.getByRole("button", { name: "Öppna brickan för Matematik i 7A" }));
    const sentence = sv.firstSchedule.next[key.split(".")[1] as "gone" | "ofABlock"].replace("{subject}", "Matematik").replace("{group}", "7A");
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith(sentence));
    expect(props.onOpenBrick).not.toHaveBeenCalled();
  });

  it("says of a share with no teacher that it has none, not that it is laid", async () => {
    await ended("NO_FREE_START");
    trayBricks = [brick({ teacherId: null, cannotPlace: "NO_TEACHER" })];
    fireEvent.click(screen.getByRole("button", { name: "Öppna brickan för Matematik i 7A" }));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith(sv.firstSchedule.next.noTeacher.replace("{subject}", "Matematik").replace("{group}", "7A")));
  });

  it("opens nothing once the panel has been closed while the bricks were read", async () => {
    const { props } = await ended("NO_FREE_START");
    let answer!: (value: unknown) => void;
    get.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    fireEvent.click(screen.getByRole("button", { name: "Öppna brickan för Matematik i 7A" }));
    await waitFor(() => expect(answer).toBeDefined());
    cleanup();
    answer({ bricks: [brick()], groups: [], tally: { lessons: 1, left: 1 } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(props.onOpenBrick).not.toHaveBeenCalled();
  });

  it("says that the bricks could not be read", async () => {
    const { props } = await ended("NO_FREE_START");
    get.mockRejectedValue(new ApiError(500, "x", undefined));
    fireEvent.click(screen.getByRole("button", { name: "Öppna brickan för Matematik i 7A" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sv.firstSchedule.next.readFailed));
    expect(props.onOpenBrick).not.toHaveBeenCalled();
  });
});

describe("FirstSchedulePanel: before a start (G1)", () => {
  it("says above Starta what stands in the way, and starts all the same", async () => {
    trayBricks = [{ postId: "p1", nth: 1, studentGroupId: "g1", subjectId: "ma", teacherId: null, cannotPlace: "NO_TEACHER" }];
    mount(null);
    const section = await screen.findByTestId("first-schedule-before");
    const start = screen.getByRole("button", { name: "Starta" });
    expect(section.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(start).toBeEnabled();
    fireEvent.click(start);
    await waitFor(() => expect(post).toHaveBeenCalled());
  });

  it("says it to a reader too", async () => {
    trayBricks = [{ postId: "p1", nth: 1, studentGroupId: "g1", subjectId: "ma", teacherId: null, cannotPlace: "NO_TEACHER" }];
    mount(null, { writable: false });
    expect(await screen.findByTestId("first-schedule-before")).toBeInTheDocument();
  });
});
