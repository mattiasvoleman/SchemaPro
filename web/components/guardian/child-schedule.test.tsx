import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { FamilySchedule } from "@/lib/family-schedule";
import { ChildSchedule, type ChildScheduleChild } from "./child-schedule";

/**
 * The guardian's "Schema" card: which child's week it asks for, what it says
 * about a lesson, and where it stops. Which rows exist for a guardian is the
 * gateway's and RLS's (test/family-schedule.e2e-spec.ts, rls-policies.sql
 * section 29); under test here is that the card asks only for the children it
 * is given, never shows one child's week under another's name, draws the
 * school's times as they come, and does not step past the weeks the gateway
 * answers.
 */

const state = vi.hoisted(() => ({
  asked: [] as string[],
  menuAsked: [] as string[],
  menu: (): Promise<unknown> => Promise.resolve({ days: [] }),
  answer: (_path: string): Promise<unknown> => Promise.resolve(null),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: {
    get: (path: string) => {
      // The menu is read beside the week (Matsedel), and answered apart.
      if (path.startsWith("/api/v1/menu")) {
        state.menuAsked.push(path);
        return state.menu();
      }
      state.asked.push(path);
      return state.answer(path);
    },
  },
}));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}(${Object.values(values).join("|")})` : `${namespace}.${key}`,
}));

const ALVA = "00000000-0000-4000-8000-0000000000a1";
const BO = "00000000-0000-4000-8000-0000000000b0";

const week = (studentId: string, firstName: string, from = "2026-10-19"): FamilySchedule => ({
  student: { id: studentId, firstName },
  week: { from, to: "", isoWeek: from === "2026-10-19" ? "2026-W43" : "2026-W42" },
  today: "2026-10-20",
  bounds: { earliest: "2026-10-12", latest: "2027-06-07" },
  timezone: "Europe/Stockholm",
  lessons: [
    {
      id: `${firstName}-ma`,
      date: "2026-10-20",
      start: "08:05",
      end: "08:50",
      startsAt: "2026-10-20T06:05:00.000Z",
      endsAt: "2026-10-20T06:50:00.000Z",
      subjectId: "ma",
      subject: `Matematik ${firstName}`,
      subjectColor: "#ff0000",
      room: "B204",
      teachers: ["ANLI"],
      status: "SCHEDULED",
      substitute: false,
      topic: "Bråk",
      homework: "Uppgift 4.1\nUppgift 4.2",
    },
    {
      id: `${firstName}-sv`,
      date: "2026-10-20",
      start: "09:00",
      end: "09:45",
      startsAt: "2026-10-20T07:00:00.000Z",
      endsAt: "2026-10-20T07:45:00.000Z",
      subjectId: "sv",
      subject: "Svenska",
      subjectColor: null,
      room: null,
      teachers: [],
      status: "SCHEDULED",
      substitute: true,
    },
    {
      id: `${firstName}-en`,
      date: "2026-10-21",
      start: "10:00",
      end: "10:45",
      startsAt: "2026-10-21T08:00:00.000Z",
      endsAt: "2026-10-21T08:45:00.000Z",
      subjectId: "en",
      subject: "Engelska",
      subjectColor: null,
      room: "A1",
      teachers: [],
      status: "CANCELLED",
      substitute: false,
    },
  ],
  lunches: [{ id: "m", date: "2026-10-20", start: "11:20", end: "11:50" }],
  rasts: [],
});

const param = (path: string, name: string) => new URLSearchParams(path.split("?")[1]).get(name);

function renderCard(childList: ChildScheduleChild[] = [{ id: ALVA, firstName: "Alva", lastName: "Ek" }, { id: BO, firstName: "Bo", lastName: "Ek" }], gcTime?: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, ...(gcTime === undefined ? {} : { gcTime }) } } });
  return render(
    <QueryClientProvider client={client}>
      <ChildSchedule childList={childList} school="Skolan i Exempelby" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.asked = [];
  state.menuAsked = [];
  state.menu = () => Promise.resolve({ days: [] });
  state.answer = (path) => {
    const id = param(path, "studentId");
    const from = param(path, "week") ?? "2026-10-19";
    return Promise.resolve(id === BO ? week(BO, "Bo", from) : week(ALVA, "Alva", from));
  };
});

describe("the guardian's Schema card", () => {
  it("asks for the first child's week at the school's own today, and shows today", async () => {
    renderCard();
    expect(await screen.findByText("Matematik Alva")).toBeInTheDocument();
    expect(state.asked[0]).toBe(`/api/v1/family/schedule?studentId=${ALVA}`);
    // Today only: Wednesday's lesson is not on screen.
    expect(screen.queryByText("Engelska")).not.toBeInTheDocument();
    expect(screen.getByText("guardian.schedule.title(Alva)")).toBeInTheDocument();
  });

  it("offers today and week as the app's named pill tabs, with the chosen view selected", async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findByText("Matematik Alva");
    const list = screen.getByRole("tablist", { name: "guardian.schedule.viewLabel" });
    expect(within(list).getByRole("tab", { name: "guardian.schedule.today" })).toHaveAttribute("aria-selected", "true");
    await user.click(within(list).getByRole("tab", { name: "guardian.schedule.week" }));
    expect(within(list).getByRole("tab", { name: "guardian.schedule.week" })).toHaveAttribute("aria-selected", "true");
    expect(within(list).getByRole("tab", { name: "guardian.schedule.today" })).toHaveAttribute("aria-selected", "false");
  });

  it("draws the school's times as given, the room and the school's label, and the lunch", async () => {
    renderCard();
    const row = (await screen.findByText("Matematik Alva")).closest("li")!;
    expect(within(row).getByText("08:05–08:50")).toBeInTheDocument();
    expect(within(row).getByText("B204 · ANLI")).toBeInTheDocument();
    expect(screen.getByText("guardian.schedule.lunch")).toBeInTheDocument();
  });

  it("shows the topic and homework the teacher wrote, and nothing for a lesson without (Lektionslogg)", async () => {
    renderCard();
    const row = (await screen.findByText("Matematik Alva")).closest("li")!;
    expect(within(row).getByText("Bråk")).toBeInTheDocument();
    expect(within(row).getByText("guardian.schedule.topic:")).toBeInTheDocument();
    expect(within(row).getByText(/Uppgift 4\.1\s+Uppgift 4\.2/)).toBeInTheDocument();
    const other = screen.getByText("Svenska").closest("li")!;
    expect(within(other).queryByText("guardian.schedule.topic:")).not.toBeInTheDocument();
    expect(within(other).queryByText("guardian.schedule.homework:")).not.toBeInTheDocument();
  });

  it("says Vikarie for a substituted lesson and names nobody", async () => {
    renderCard();
    const row = (await screen.findByText("Svenska")).closest("li")!;
    expect(within(row).getByText("guardian.schedule.substitute")).toBeInTheDocument();
    expect(row.textContent).not.toContain("ANLI");
  });

  it("says in words that a lesson was moved or has a new room, is supervised study or is another group's", async () => {
    const read = state.answer;
    state.answer = async (path) => {
      const shown = (await read(path)) as FamilySchedule;
      return {
        ...shown,
        lessons: shown.lessons.map((lesson) => {
          if (lesson.subject === "Matematik Alva") return { ...lesson, movedFrom: { date: "2026-10-16", start: "10:15" }, movedHere: true, newRoom: true };
          if (lesson.subject === "Svenska") return { ...lesson, substitute: false, supervisedStudy: true, movedFrom: { date: "2026-10-20", start: "13:00" } };
          return lesson;
        }),
      };
    };
    renderCard();
    const moved = (await screen.findByText("Matematik Alva")).closest("li")!;
    expect(within(moved).getByText(/schedule\.mark\.movedFrom\(fre 16 okt\.? 10:15\) · schedule\.mark\.newRoom · schedule\.mark\.otherGroup/)).toBeInTheDocument();
    const study = screen.getByText("Svenska").closest("li")!;
    expect(within(study).getByText("schedule.mark.study · schedule.mark.movedFrom(tis 13:00)")).toBeInTheDocument();
    expect(screen.getByText("guardian.schedule.lunch").closest("li")!.textContent).not.toContain("schedule.mark");
  });

  it("shows the whole week with the cancelled lesson marked", async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findByText("Matematik Alva");
    await user.click(screen.getByRole("tab", { name: "guardian.schedule.week" }));
    const row = screen.getByText("Engelska").closest("li")!;
    expect(within(row).getByText("guardian.schedule.cancelled")).toBeInTheDocument();
    expect(screen.getByText("guardian.schedule.weekLabel(43)")).toBeInTheDocument();
  });

  it("steps back a week, then stops at the first week the gateway answers", async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findByText("Matematik Alva");
    await user.click(screen.getByRole("tab", { name: "guardian.schedule.week" }));
    await user.click(screen.getByRole("button", { name: "guardian.schedule.previousWeek" }));
    await waitFor(() => expect(screen.getByText("guardian.schedule.weekLabel(42)")).toBeInTheDocument());
    expect(param(state.asked.at(-1)!, "week")).toBe("2026-10-12");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "guardian.schedule.previousWeek" })).toHaveAttribute("aria-disabled", "true"),
    );
    expect(screen.getByRole("button", { name: "guardian.schedule.nextWeek" })).not.toHaveAttribute("aria-disabled", "true");
    // At the bound a press asks for nothing.
    const asked = state.asked.length;
    await user.click(screen.getByRole("button", { name: "guardian.schedule.previousWeek" }));
    expect(state.asked).toHaveLength(asked);
  });

  it("keeps keyboard focus on the stepper while the next week loads: never disabled, and one press asks once", async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findByText("Matematik Alva");
    await user.click(screen.getByRole("tab", { name: "guardian.schedule.week" }));
    let release: () => void = () => undefined;
    state.answer = (path) =>
      new Promise((resolve) => {
        release = () => resolve(week(ALVA, "Alva", param(path, "week") ?? "2026-10-19"));
      });
    const next = screen.getByRole("button", { name: "guardian.schedule.nextWeek" });
    next.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(param(state.asked.at(-1)!, "week")).toBe("2026-10-26"));
    // A disabled button drops the browser's focus to <body>; this one stays focusable.
    expect(next).toBeEnabled();
    expect(next).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(next);
    const asked = state.asked.length;
    await user.keyboard("{Enter}");
    expect(state.asked).toHaveLength(asked);
    release();
    await waitFor(() => expect(next).not.toHaveAttribute("aria-disabled", "true"));
  });

  it("writes the day heading as the words come, without CSS capitalisation (\"Måndag 12 Oktober\" is not Swedish)", async () => {
    renderCard();
    await screen.findByText("Matematik Alva");
    const heading = screen.getByRole("heading", { level: 3 });
    expect(heading.className).not.toMatch(/\bcapitalize\b/);
  });

  it("says loading, not an empty day, while today's week is fetched after stepping away", async () => {
    const user = userEvent.setup();
    renderCard(undefined, 0);
    await screen.findByText("Matematik Alva");
    await user.click(screen.getByRole("tab", { name: "guardian.schedule.week" }));
    // Next week: nothing on "today" (2026-10-20) there.
    state.answer = (path) =>
      Promise.resolve({ ...week(ALVA, "Alva", param(path, "week") ?? "2026-10-19"), lessons: [], lunches: [] });
    await user.click(screen.getByRole("button", { name: "guardian.schedule.nextWeek" }));
    await waitFor(() => expect(screen.getByText("guardian.schedule.weekLabel(42)")).toBeInTheDocument());
    // Today's week, its cache entry long gone, held in flight.
    state.answer = () => new Promise(() => undefined);
    await user.click(screen.getByRole("tab", { name: "guardian.schedule.today" }));
    expect(screen.queryByText("guardian.schedule.emptyToday")).not.toBeInTheDocument();
    expect(screen.getByText("guardian.schedule.loading")).toBeInTheDocument();
  });

  it("switches child, asks for that child, and never shows one child's week under the other's name", async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    renderCard();
    await screen.findByText("Matematik Alva");
    state.answer = (path) =>
      new Promise((resolve) => {
        release = () => resolve(week(BO, "Bo", param(path, "week") ?? "2026-10-19"));
      });
    await user.click(screen.getByRole("button", { name: "Bo" }));
    expect(param(state.asked.at(-1)!, "studentId")).toBe(BO);
    expect(screen.getByText("guardian.schedule.title(Bo)")).toBeInTheDocument();
    expect(screen.queryByText("Matematik Alva")).not.toBeInTheDocument();
    release();
    expect(await screen.findByText("Matematik Bo")).toBeInTheDocument();
  });

  it("names two children with the same first name in full, in the choice and in the title", async () => {
    renderCard([
      { id: ALVA, firstName: "Alva", lastName: "Ek" },
      { id: BO, firstName: "Alva", lastName: "Berg" },
    ]);
    await screen.findByText("Matematik Alva");
    const choice = screen.getByRole("group", { name: "guardian.schedule.childLabel" });
    expect(Array.from(choice.querySelectorAll("button"), (button) => button.textContent)).toEqual(["Alva Ek", "Alva Berg"]);
    expect(screen.getByText("guardian.schedule.title(Alva Ek)")).toBeInTheDocument();
  });

  it("adds the class where two children have the same first and last name", async () => {
    renderCard([
      { id: ALVA, firstName: "Alva", lastName: "Ek", className: "7B" },
      { id: BO, firstName: "Alva", lastName: "Ek", className: "8A" },
    ]);
    await screen.findByText("Matematik Alva");
    const choice = screen.getByRole("group", { name: "guardian.schedule.childLabel" });
    expect(Array.from(choice.querySelectorAll("button"), (button) => button.textContent)).toEqual(["Alva Ek, 7B", "Alva Ek, 8A"]);
    expect(screen.getByText("guardian.schedule.title(Alva Ek, 7B)")).toBeInTheDocument();
  });

  it("offers no child switch for one child", async () => {
    renderCard([{ id: ALVA, firstName: "Alva", lastName: "Ek" }]);
    await screen.findByText("Matematik Alva");
    expect(screen.queryByRole("group", { name: "guardian.schedule.childLabel" })).not.toBeInTheDocument();
  });

  it("in the summer shows the school's empty week, with nowhere to step, not an error", async () => {
    const user = userEvent.setup();
    state.answer = () =>
      Promise.resolve({
        ...week(ALVA, "Alva", "2027-06-28"),
        today: "2027-07-01",
        bounds: { earliest: "2027-06-28", latest: "2027-06-28" },
        lessons: [],
        lunches: [],
      });
    renderCard();
    expect(await screen.findByText("guardian.schedule.emptyToday")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "guardian.schedule.week" }));
    expect(screen.getByText("guardian.schedule.emptyWeek")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "guardian.schedule.previousWeek" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "guardian.schedule.nextWeek" })).toHaveAttribute("aria-disabled", "true");
  });

  it("says the week is out of range in words, not as an error code", async () => {
    const { ApiError } = await import("@/lib/api");
    state.answer = () => Promise.reject(new ApiError(400, "Veckan ligger utanför det som går att visa.", "WEEK_OUT_OF_RANGE"));
    renderCard();
    expect(await screen.findByRole("alert")).toHaveTextContent("guardian.schedule.weekOutOfRange");
  });

  it("says a failed read plainly", async () => {
    state.answer = () => Promise.reject(new Error("boom"));
    renderCard();
    expect(await screen.findByRole("alert")).toHaveTextContent("guardian.schedule.error");
  });

  it("prints the child's week as the card read it, headed with the child and the school, saying Vikarie", async () => {
    const print = vi.fn();
    vi.stubGlobal("print", print);
    const read = state.answer;
    state.answer = (path) =>
      path.startsWith("/api/v1/timetable-validity")
        ? Promise.resolve({ week: { from: "2026-10-19", to: "2026-10-25" }, validity: [] })
        : read(path);
    const user = userEvent.setup();
    renderCard([{ id: ALVA, firstName: "Alva", lastName: "Ek" }]);
    await user.click(await screen.findByRole("button", { name: "printWeek.print" }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    // Only the validity was asked anew: the week is the one the card had read (and the read log recorded).
    expect(state.asked.filter((path) => path.startsWith("/api/v1/family/schedule"))).toHaveLength(1);
    expect(state.asked.at(-1)).toBe("/api/v1/timetable-validity?week=2026-10-19");
    const sheet = document.body.querySelector(".print-sheet-root") as HTMLElement;
    expect(sheet).toHaveTextContent("Alva");
    expect(sheet).toHaveTextContent("Skolan i Exempelby");
    expect(sheet).toHaveTextContent("Matematik Alva");
    expect(sheet).toHaveTextContent("guardian.schedule.substitute");
    window.dispatchEvent(new Event("afterprint"));
    vi.unstubAllGlobals();
  });

  it.each(["today", "week"])("prints what a changed lesson is marked with, from the %s view", async (view) => {
    vi.stubGlobal("print", vi.fn());
    const read = state.answer;
    state.answer = async (path) => {
      if (path.startsWith("/api/v1/timetable-validity")) return { week: { from: "2026-10-19", to: "2026-10-25" }, validity: [] };
      const shown = (await read(path)) as FamilySchedule;
      return { ...shown, lessons: shown.lessons.map((lesson) => (lesson.subject === "Matematik Alva" ? { ...lesson, movedHere: true } : lesson)) };
    };
    const user = userEvent.setup();
    renderCard([{ id: ALVA, firstName: "Alva", lastName: "Ek" }]);
    await screen.findByText("Matematik Alva");
    if (view === "week") await user.click(screen.getByRole("tab", { name: "guardian.schedule.week" }));
    await user.click(await screen.findByRole("button", { name: "printWeek.print" }));
    await waitFor(() => expect(document.body.querySelector(".print-sheet-root")).toHaveTextContent("schedule.mark.otherGroup"));
    window.dispatchEvent(new Event("afterprint"));
    vi.unstubAllGlobals();
  });

  it("heads the printed week with the whole name where two children have the same first name", async () => {
    vi.stubGlobal("print", vi.fn());
    const read = state.answer;
    state.answer = (path) =>
      path.startsWith("/api/v1/timetable-validity")
        ? Promise.resolve({ week: { from: "2026-10-19", to: "2026-10-25" }, validity: [] })
        : read(path);
    const user = userEvent.setup();
    renderCard([
      { id: ALVA, firstName: "Alva", lastName: "Ek" },
      { id: BO, firstName: "Alva", lastName: "Berg" },
    ]);
    await user.click(await screen.findByRole("button", { name: "printWeek.print" }));
    await waitFor(() => expect(document.body.querySelector(".print-sheet-root")).toHaveTextContent("Alva Ek"));
    window.dispatchEvent(new Event("afterprint"));
    vi.unstubAllGlobals();
  });
});

describe("a child who has not started yet", () => {
  it("says the class and its first day under the child's name", async () => {
    state.answer = () => Promise.resolve({ ...week(ALVA, "Alva"), upcomingClass: { name: "7A", from: "2027-08-16" }, lessons: [], lunches: [] });
    renderCard();
    expect(await screen.findByText("guardian.schedule.upcomingClass(7A|16 augusti 2027)")).toBeInTheDocument();
  });

  it("says a planned move of the child's by name", async () => {
    state.answer = () =>
      Promise.resolve({ ...week(ALVA, "Alva"), classChange: { kind: "MOVE" as const, date: "2027-03-15", className: "7B", currentClassName: "7A" } });
    renderCard();
    expect(await screen.findByText("guardian.schedule.classMove(Alva|7B|7A|15 mars 2027)")).toBeInTheDocument();
  });
});


describe("the school's menu in the child's week", () => {
  const dishes = () =>
    Promise.resolve({
      days: [
        { date: "2026-10-20", text: "Fisk\nRis" },
        { date: "2026-10-22", text: "Soppa" },
      ],
    });

  it("stands at the day's lunch, one read for the week on screen", async () => {
    state.menu = dishes;
    renderCard();
    const lunch = (await screen.findByText("Fisk")).closest("li")!;
    expect(lunch).toHaveTextContent("guardian.schedule.lunch");
    expect(lunch).toHaveTextContent("schoolMenu.spoken(tisdag)");
    expect(within(lunch).getByText("Ris")).toHaveAttribute("lang", "sv");
    expect(state.menuAsked).toEqual(["/api/v1/menu?from=2026-10-19&to=2026-10-25"]);
  });

  it("stands above a day whose lunch the school does not publish, which is then no empty week", async () => {
    state.answer = () => Promise.resolve({ ...week(ALVA, "Alva"), lessons: [], lunches: [], rasts: [] });
    state.menu = dishes;
    const user = userEvent.setup();
    renderCard();
    await user.click(await screen.findByRole("tab", { name: "guardian.schedule.week" }));
    expect(await screen.findByText("Soppa")).toBeInTheDocument();
    expect(screen.getAllByText("schoolMenu.menu")).toHaveLength(2);
    expect(screen.queryByText("guardian.schedule.emptyWeek")).not.toBeInTheDocument();
  });

  it("says that it could not be read and keeps the week", async () => {
    state.menu = () => Promise.reject(new Error("boom"));
    renderCard();
    // The hook tries once more first.
    expect(await screen.findByText("schoolMenu.loadFailed.", {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.getByText("Matematik Alva")).toBeInTheDocument();
  });

  it("says nothing where the gateway has no menu to give", async () => {
    state.menu = () => Promise.reject(new ApiError(404, "Not Found"));
    renderCard();
    expect(await screen.findByText("Matematik Alva")).toBeInTheDocument();
    await waitFor(() => expect(state.menuAsked).toHaveLength(1));
    expect(screen.queryByText("schoolMenu.loadFailed.")).not.toBeInTheDocument();
  });
});
