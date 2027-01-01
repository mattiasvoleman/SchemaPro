import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { FirstScheduleBefore } from "./first-schedule-before";
import { CHECK_OF_GAP, SCHOOL_WIDE_CHECKS } from "@/lib/first-schedule-checks";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/* What the panel of Lägg ett första schema says before a start (G1): Vad kom in's gaps that speak of the run, and the lessons of the tray no run lays. */

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post: vi.fn() } }));

const GATEWAY = readFileSync(join(__dirname, "..", "..", "..", "src", "intake", "intake.ts"), "utf8");
const gaps = [...GATEWAY.matchAll(/\{ code: '([A-Z_]+)', area: '([A-Z_]+)', level: '(HARD|SOFT|INFO)' \}/g)].map((match) => ({ code: match[1]!, area: match[2]!, level: match[3]! }));

type Counts = Record<string, number>;

const intake = (counts: Counts, over: { yearId?: string | null; levels?: Record<string, string>; frameTimes?: number } = {}) => {
  const areas = [...new Set(gaps.map((gap) => gap.area))].map((area) => ({
    area,
    found: area === "FRAME_TIMES" ? { frameTimes: over.frameTimes ?? 3 } : {},
    waitsForYear: false,
    gaps: gaps.filter((gap) => gap.area === area).map((gap) => ({ code: gap.code, level: over.levels?.[gap.code] ?? gap.level, count: counts[gap.code] ?? 0, items: [], more: 0 })),
  }));
  const yearId = over.yearId === undefined ? "y1" : over.yearId;
  return { year: yearId === null ? null : { id: yearId, name: "2026/2027", isActive: true }, areas, hard: 0, soft: 0, info: 0 };
};

const brick = (over: object = {}) => ({ postId: "p", nth: 1, studentGroupId: "g1", subjectId: "ma", teacherId: "t1", cannotPlace: null, ...over });
const tray = (bricks: object[] = [brick()]) => ({ bricks, groups: [], tally: { lessons: bricks.length, left: bricks.length } });

let intakeAnswer: () => unknown;
let trayAnswer: () => unknown;

function mount(locale: "sv" | "en" = "sv", yearId = "y1", writable = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en}>
        <FirstScheduleBefore yearId={yearId} writable={writable} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  intakeAnswer = () => intake({});
  trayAnswer = () => tray();
  get.mockReset();
  get.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/v1/intake")) return intakeAnswer();
    if (url.startsWith("/api/v1/board-tray?academicYearId=y1")) return trayAnswer();
    throw new Error(`unexpected ${url}`);
  });
});
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
});

const panel = () => screen.queryByTestId("first-schedule-before");
const read = () => waitFor(() => expect(screen.queryByText(sv.firstSchedule.before.reading)).toBeNull());

describe("the table of which gaps speak of the run", () => {
  it("has every gap the gateway has, and no other", () => {
    expect(gaps.length).toBeGreaterThan(15);
    expect(Object.keys(CHECK_OF_GAP).sort()).toEqual(gaps.map((gap) => gap.code).sort());
    for (const code of SCHOOL_WIDE_CHECKS) expect(CHECK_OF_GAP[code]).toBeTruthy();
  });

  it.each(["sv", "en"] as const)("has a sentence and a page for every gap it weighs (%s)", async (locale) => {
    const weighed = Object.entries(CHECK_OF_GAP).filter(([, weight]) => weight !== null).map(([code]) => code);
    intakeAnswer = () => intake(Object.fromEntries(weighed.map((code) => [code, 2])));
    mount(locale);
    const section = await screen.findByTestId("first-schedule-before");
    const items = [...section.querySelectorAll("li")];
    expect(items).toHaveLength(weighed.length);
    for (const item of items) {
      expect(item.textContent).not.toMatch(/firstSchedule|\{|nav\./);
      expect(item.querySelector("a")!.getAttribute("href")).toMatch(new RegExp(`^/${locale}/admin/`));
    }
  });
});

describe("FirstScheduleBefore", () => {
  it("says nothing when nothing stands in the way", async () => {
    mount();
    await read();
    await waitFor(() => expect(panel()).toBeNull());
  });

  it("says what stops the run open, and keeps what only makes it worse folded with their number", async () => {
    intakeAnswer = () => intake({ NO_REQUIREMENTS: 1, LUNCH_OFF: 1, CLASSES_WITHOUT_GRADE: 2, NO_BREAKS: 1 });
    mount();
    const section = await screen.findByTestId("first-schedule-before");
    expect(section.textContent).toContain(sv.firstSchedule.before.gaps.NO_REQUIREMENTS);
    const folded = section.querySelector("details")!;
    expect(folded.open).toBe(false);
    expect(folded.querySelector("summary")!.textContent).toBe("2 saker kan ge ett sämre resultat");
    expect(folded.textContent).toContain("2 klasser saknar årskurs");
    expect(folded.textContent).not.toContain(sv.firstSchedule.before.gaps.NO_REQUIREMENTS);
    expect(screen.getByRole("link", { name: sv.nav.requirements })).toHaveAttribute("href", "/sv/admin/requirements");
    expect(screen.getByRole("link", { name: sv.firstSchedule.before.intake })).toHaveAttribute("href", "/sv/admin/intake");
  });

  it("says the lessons of the tray no run lays, and those laid with no teacher, by lesson", async () => {
    trayAnswer = () => tray([brick({ teacherId: null, cannotPlace: "NO_TEACHER" }), brick({ cannotPlace: "BLOCK" }), brick({ teacherId: null }), brick({ teacherId: null }), brick({ cannotPlace: "BLOCK", card: 1 })]);
    intakeAnswer = () => intake({}, { levels: { UNSTAFFED_POSTS: "HARD" } });
    mount();
    const section = await screen.findByTestId("first-schedule-before");
    expect(section.textContent).toContain("1 lektion läggs inte: en del av en delad post saknar lärare.");
    expect(section.textContent).toContain("1 lektion i ett parallellblock läggs inte av körningen.");
    expect(section.textContent).toContain("2 lektioner läggs utan lärare, och inga lärarkrockar prövas för dem. " + sv.firstSchedule.before.untaughtRefuse);
    expect(screen.getByRole("link", { name: sv.nav.placementWeek })).toHaveAttribute("href", "/sv/admin/placements");
  });

  it("says nothing of Vägra where the school has not chosen it", async () => {
    trayAnswer = () => tray([brick({ teacherId: null })]);
    mount();
    const section = await screen.findByTestId("first-schedule-before");
    expect(section.textContent).toContain("1 lektion läggs utan lärare");
    expect(section.textContent).not.toContain("Vägra");
  });

  it("says of a school with no ramtid at all what hours the run then uses, and otherwise how many years have none", async () => {
    intakeAnswer = () => intake({ FRAME_TIMES_MISSING: 3 }, { frameTimes: 0 });
    mount();
    expect((await screen.findByTestId("first-schedule-before")).textContent).toContain("07.00 och 18.00");
    cleanup();
    intakeAnswer = () => intake({ FRAME_TIMES_MISSING: 3 }, { frameTimes: 2 });
    mount();
    // A year with no ramtid of its own is asked about within what the other ramtider span (src/board-fill/fill-plan.ts, windowOfFrames), and the sentence says so.
    expect((await screen.findByTestId("first-schedule-before")).textContent).toContain("3 årskurser med klasser saknar ramtid. De läggs inom de tider som skolans övriga ramtider spänner över.");
  });

  it.each([["y0"], [null]])("says of a year that is not the one Vad kom in read only the lessons, the rooms and lunch, and that the rest is not checked (intake's year %s)", async (yearId) => {
    intakeAnswer = () => intake({ NO_REQUIREMENTS: 1, NO_ROOMS: 1, LUNCH_OFF: 1, CLASSES_WITHOUT_GRADE: 2 }, { yearId });
    mount();
    const section = await screen.findByTestId("first-schedule-before");
    expect(section.textContent).toContain(sv.firstSchedule.before.otherYear);
    expect(section.textContent).toContain(sv.firstSchedule.before.gaps.NO_ROOMS);
    expect(section.textContent).toContain(sv.firstSchedule.before.gaps.LUNCH_OFF);
    expect(section.textContent).not.toContain("årskurs och binds");
    expect(section.textContent).not.toContain(sv.firstSchedule.before.gaps.NO_REQUIREMENTS);
  });

  it("says of a year Vad kom in did not read that it has no entries, from the tray", async () => {
    intakeAnswer = () => intake({}, { yearId: "y0" });
    trayAnswer = () => tray([]);
    mount();
    expect((await screen.findByTestId("first-schedule-before")).textContent).toContain(sv.firstSchedule.before.gaps.NO_REQUIREMENTS);
  });

  it.each([
    ["NO_REQUIREMENTS", true, "/sv/admin/requirements"],
    ["NO_ROOMS", false, "/sv/admin/rooms"],
    ["ROOM_TYPE_WITHOUT_ROOM", false, "/sv/admin/rooms"],
    ["FRAME_TIMES_MISSING", false, "/sv/admin/frame-times"],
    ["LUNCH_OFF", false, "/sv/admin/constraints#skolregler"],
    ["CLASSES_WITHOUT_POSTS", false, "/sv/admin/requirements"],
    ["CLASSES_WITHOUT_GRADE", false, "/sv/admin/groups"],
    ["TEACHING_GROUPS_WITHOUT_MEMBERS", false, "/sv/admin/groups"],
  ] as const)("says %s where it weighs it, with the page that mends it", async (code, stops, href) => {
    intakeAnswer = () => intake({ [code]: 1 });
    mount();
    const section = await screen.findByTestId("first-schedule-before");
    const link = section.querySelector("li a")!;
    expect(link.getAttribute("href")).toBe(href);
    expect(link.closest("details") === null).toBe(stops);
  });

  it("puts what no run lays above the fold and what lowers under it, each with its page", async () => {
    trayAnswer = () => tray([brick({ teacherId: null, cannotPlace: "NO_TEACHER" }), brick({ cannotPlace: "BLOCK" }), brick({ teacherId: null })]);
    mount();
    const section = await screen.findByTestId("first-schedule-before");
    const links = [...section.querySelectorAll("li a")].map((link) => [link.getAttribute("href"), link.closest("details") !== null]);
    expect(links).toEqual([["/sv/admin/staffing", false], ["/sv/admin/placements", false], ["/sv/admin/staffing", true]]);
  });

  it("says only that it is reading while the tray is on its way, never that something failed", async () => {
    trayAnswer = () => new Promise(() => undefined);
    mount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.body.textContent).toBe(sv.firstSchedule.before.reading);
  });

  const never = () => new Promise(() => undefined);
  it.each([
    ["Vad kom in", () => ((intakeAnswer = () => intake({ LUNCH_OFF: 1 })), (trayAnswer = never)), sv.firstSchedule.before.gaps.LUNCH_OFF],
    ["the tray", () => ((intakeAnswer = never), (trayAnswer = () => tray([brick({ cannotPlace: "BLOCK" })]))), "parallellblock läggs inte"],
  ])("shows what %s knows while the other is still read, says that it is reading, and not that something failed", async (_what, given, known) => {
    given();
    mount();
    const section = await screen.findByTestId("first-schedule-before");
    expect(section.textContent).toContain(known);
    expect(section.textContent).toContain(sv.firstSchedule.before.reading);
    expect(section.textContent).not.toContain(sv.firstSchedule.before.failed);
  });

  it.each([
    ["Vad kom in", () => (intakeAnswer = () => Promise.reject(new Error("no")))],
    ["the tray", () => (trayAnswer = () => Promise.reject(new Error("no")))],
    ["the tray's shape", () => (trayAnswer = () => ({}))],
  ])("says on one line that not everything could be checked when %s cannot be read", async (_what, broken) => {
    broken();
    mount();
    expect(await screen.findByText(`${sv.firstSchedule.before.failed} ${sv.firstSchedule.before.failedStart}`)).toBeInTheDocument();
  });

  it("does not tell a reader, who has no button, that they can start all the same", async () => {
    trayAnswer = () => Promise.reject(new Error("no"));
    mount("sv", "y1", false);
    expect(await screen.findByText(sv.firstSchedule.before.failed)).toBeInTheDocument();
    expect(panel()!.textContent).not.toContain(sv.firstSchedule.before.failedStart);
  });

  it("reads both again when the window is looked at again, so that a gap mended in another tab goes", async () => {
    intakeAnswer = () => intake({ LUNCH_OFF: 1 });
    trayAnswer = () => tray([brick({ teacherId: null, cannotPlace: "NO_TEACHER" })]);
    mount();
    const section = await screen.findByTestId("first-schedule-before");
    expect(section.textContent).toContain("delad post");
    expect(section.textContent).toContain(sv.firstSchedule.before.gaps.LUNCH_OFF);
    const reads = get.mock.calls.length;

    intakeAnswer = () => intake({});
    trayAnswer = () => tray();
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(panel()).toBeNull());
    expect(get.mock.calls.length).toBe(reads + 2);
  });
});
