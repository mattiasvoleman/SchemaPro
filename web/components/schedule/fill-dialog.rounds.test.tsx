import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { ApiError } from "@/lib/api";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import type { FillProposal, FillRequest } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog, type FillDialogProps } from "./fill-dialog";
import sv from "@/messages/sv.json";

/*
 * PÅFYLLNINGEN I OMGÅNGAR (E7c): the whole school, or a year, with more bricks than a proposal holds is filled one year at a time, the highest first. Each round is a
 * proposal of its classes' bricks, a Ta in with a version of its own, and an Ångra of its own; the dialog stays between them. A post with no teacher is listed with
 * the way to it.
 */

const propose = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const undo = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
// The cap is pinned: these are of how rounds go, with small trays. What the real cap is, fill-dialog.limit.test.tsx and the handbook's test hold.
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), FILL_MAX_BRICKS: 80, proposeFill: propose, applyFill: apply, undoFill: undo }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const brick = (group: string, nth: number, over: Partial<TrayBrick> = {}): TrayBrick => ({
  postId: `post-${group}`,
  nth,
  partKey: `part-${group}`,
  lessonId: null,
  studentGroupId: group,
  subjectId: "s1",
  teacherId: "t1",
  coTeacherId: null,
  minutes: 60,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  blockId: null,
  cannotPlace: null,
  possibleTimes: null,
  ...over,
});
const bricksOf = (group: string, count: number, over: Partial<TrayBrick> = {}) => Array.from({ length: count }, (_, index) => brick(group, index + 1, over));
const trayOf = (bricks: TrayBrick[]): BoardTray => {
  const left = new Map<string, number>();
  for (const entry of bricks) left.set(entry.studentGroupId, (left.get(entry.studentGroupId) ?? 0) + 1);
  return { academicYearId: "y1", bricks, tally: { lessons: bricks.length, laid: 0, placedByRow: 0, left: bricks.length }, groups: [...left].map(([studentGroupId, count]) => ({ studentGroupId, left: count })) };
};
const groups = new Map([
  ["7a", { name: "7A", gradeLevel: 7 }],
  ["8a", { name: "8A", gradeLevel: 8 }],
]);
const subjects = new Map([["s1", { name: "Matematik" }]]);

/** A proposal that lays all it was asked (a school asked whole answers with nothing placed). */
const proposalOf = (request: FillRequest): FillProposal => ({
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: request.bricks?.length ?? 1,
  placed: (request.bricks ?? [{ postId: "post-7a", teacherId: "t1", minutes: 60, nth: 1 }]).map((ref) => ({ key: `${ref.postId}.${ref.nth}`, postId: ref.postId, studentGroupId: ref.postId.slice(5), subjectId: "s1", teacherId: ref.teacherId, minutes: ref.minutes, lessonId: null, dayOfWeek: 1, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: false })),
  left: [],
  moved: [],
  truncated: false,
});

/** What the tray holds: 60 of year 8's and 40 of year 7's, which is more than the 80 a proposal holds. */
let tray: TrayBrick[];
const onClose = vi.fn();
const onApplied = vi.fn();
let versions: number;

function view(over: Partial<FillDialogProps> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <FillDialog open onClose={onClose} onApplied={onApplied} yearId="y1" revision={1} groupById={groups} subjectById={subjects} {...over} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** What the Ta in of the n:th round left the year as. */
const afterOf = (n: number) => String(n).repeat(32);
/** The Ångra of a round: pressed, and the question about it answered. */
const takeBack = (name: string) => {
  pressed(name);
  pressed("Ja, ångra");
};

const school = async () => {
  fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
};
const pressed = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const asked = (n: number) => propose.mock.calls[n]![0] as FillRequest;
const groupsAsked = (n: number) => [...new Set(asked(n).bricks!.map((ref) => ref.postId.slice(5)))];

beforeEach(() => {
  tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
  versions = 0;
  fetchTray.mockReset().mockImplementation(async () => trayOf(tray));
  propose.mockReset().mockImplementation(async (request: FillRequest) => proposalOf(request));
  // Ta in takes the bricks out of the tray, as the gateway does.
  apply.mockReset().mockImplementation(async (proposal: FillProposal) => {
    const groupsLaid = new Set(proposal.placed.map((entry) => entry.studentGroupId));
    tray = tray.filter((entry) => !groupsLaid.has(entry.studentGroupId));
    versions += 1;
    return { academicYearId: "y1", versionId: `v${versions}`, after: afterOf(versions), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
  });
  undo.mockReset().mockResolvedValue({ restoredLessons: 0, safetyVersionId: "s" });
  toast.success.mockReset();
  toast.error.mockReset();
  onClose.mockReset();
  onApplied.mockReset();
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

/** Proposes the round that is next and takes it in. */
async function fillRound(button: string) {
  pressed(button);
  await screen.findByRole("button", { name: "Ta in i schemat" });
  pressed("Ta in i schemat");
}

describe("the whole school in rounds", () => {
  it("says the plan, asks the highest year's bricks first, takes each round in with a version of its own, and stays open for the next", async () => {
    view();
    await school();
    expect(screen.getByRole("status").textContent).toBe("100 brickor går i 2 omgångar, en årskurs i taget med den högsta först. Varje omgång tas in för sig och kan ångras för sig.");
    expect(screen.getByText("Omgång 1 av 2: årskurs 8, 60 brickor")).toBeTruthy();

    await fillRound("Föreslå omgång 1 av 2");
    expect(asked(0)).toMatchObject({ academicYearId: "y1", scope: "BRICKS" });
    expect(groupsAsked(0)).toEqual(["8a"]);
    expect(asked(0).bricks).toHaveLength(60);
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(apply.mock.calls[0]![1]).toBe("Före påfyllning: årskurs 8");

    expect(await screen.findByText("Omgång 1: lade 60 av 60.")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Omgång 2 av 2: årskurs 7, 40 brickor")).toBeTruthy();

    await waitFor(() => expect(screen.getByRole("button", { name: "Föreslå omgång 2 av 2" })).toBeEnabled());
    await fillRound("Föreslå omgång 2 av 2");
    expect(groupsAsked(1)).toEqual(["7a"]);
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
    expect(apply.mock.calls[1]![1]).toBe("Före påfyllning: årskurs 7");
    expect(await screen.findByText("Alla omgångar är gjorda: 100 lektioner lades. Ingen bricka ligger kvar att lägga.")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("asks with the numbers before it takes a round back, and Avbryt leaves it", async () => {
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText("Omgång 1: lade 60 av 60.");
    pressed("Ångra omgång 1");
    expect(screen.getByText("Ångra omgång 1? 60 lektioner tas bort.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Ja, ångra" })));
    pressed("Avbryt");
    expect(undo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Ångra omgång 1" })).toBeTruthy();
  });

  it("takes back the last round from the dialog, and steps back to it", async () => {
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText("Omgång 1: lade 60 av 60.");
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
    takeBack("Ångra omgång 1");
    await waitFor(() => expect(undo).toHaveBeenCalledWith("v1", undefined, afterOf(1)));
    await waitFor(() => expect(screen.queryByText("Omgång 1: lade 60 av 60.")).toBeNull());
    expect(screen.getByText("Omgång 1 av 2: årskurs 8, 60 brickor")).toBeTruthy();
  });

  it("takes back a round from the Ta in's toast too, and keeps the round when the restore is refused, to be asked again", async () => {
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText("Omgång 1: lade 60 av 60.");
    undo.mockRejectedValueOnce(new ApiError(409, "Schemat skrivs om.", "SCHEDULE_BUSY"));
    takeBack("Ångra omgång 1");
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByText("Omgång 1: lade 60 av 60.")).toBeTruthy();
    const action = (toast.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action;
    action.onClick();
    await waitFor(() => expect(screen.queryByText("Omgång 1: lade 60 av 60.")).toBeNull());
    expect(undo).toHaveBeenCalledTimes(2);
  });

  it("does not take a round back when the schedule has been written since, says so and points to Versioner (g689 F1)", async () => {
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText("Omgång 1: lade 60 av 60.");
    // A lesson moved by hand after the round: the gateway compares the year with what the Ta in left, and refuses.
    undo.mockRejectedValueOnce(new ApiError(409, "Schemat har ändrats sedan dess.", "RESTORE_CHANGED_SINCE"));
    takeBack("Ångra omgång 1");
    await screen.findByText("Schemat har ändrats sedan omgången togs in, så den kan inte ångras härifrån. Versionen från före finns i Versioner.");
    expect(screen.queryByRole("button", { name: /^Ångra/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ja, ångra" })).toBeNull();
    // The round stays booked: its lessons are on the board.
    expect(screen.getByText("Omgång 1: lade 60 av 60.")).toBeTruthy();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("offers no Ångra of a round when the gateway did not say what it left", async () => {
    apply.mockReset().mockImplementation(async (proposal: FillProposal) => ({ academicYearId: "y1", versionId: "v-old", laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) }));
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText("Omgång 1: lade 60 av 60.");
    expect(screen.queryByRole("button", { name: /^Ångra omgång/ })).toBeNull();
  });

  it("says an unanswered Ta in of a round is not known to have gone, and never that the round has 0 bricks", async () => {
    view();
    await school();
    // The answer is lost after the write: the round's bricks are gone from the tray when it is read again.
    apply.mockReset().mockImplementation(async () => {
      tray = bricksOf("7a", 40);
      throw new ApiError(504, "Gateway timeout");
    });
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText(/inte säkert att omgången togs in/);
    await screen.findByText("Omgång 1 av 2: inga brickor kvar att lägga.");
    expect(screen.queryByText(/årskurs \d+, 0 brickor/)).toBeNull();
    expect(screen.queryByText(/^Omgång 1: lade/)).toBeNull();
    pressed("Nästa omgång");
    expect(screen.getByText("Omgång 2 av 2: årskurs 7, 40 brickor")).toBeTruthy();
  });

  it("says that what the time left over comes after the rounds, not with the next one", async () => {
    propose.mockReset().mockImplementation(async (request: FillRequest) => {
      const whole = proposalOf(request);
      const [first, ...rest] = whole.placed;
      return { ...whole, placed: [first!], left: rest.slice(0, 2).map((entry) => ({ ...entry, reason: "TIME" as const })) };
    });
    view();
    await school();
    pressed("Föreslå omgång 1 av 2");
    await screen.findByRole("button", { name: "Ta in i schemat" });
    expect(screen.getByText("2 hann inte prövas: tiden tog slut. Ta in det som lades; resten kommer med i det som blev över, efter omgångarna.")).toBeTruthy();
  });

  it("skips a round with nothing written, and asks what is left over when the rounds are done", async () => {
    view();
    await school();
    pressed("Föreslå omgång 1 av 2");
    await screen.findByRole("button", { name: "Ta in i schemat" });
    pressed("Hoppa över omgången");
    expect(apply).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Ta in i schemat" })).toBeNull();
    expect(screen.getByText("Omgång 2 av 2: årskurs 7, 40 brickor")).toBeTruthy();
    await fillRound("Föreslå omgång 2 av 2");
    await waitFor(() => expect(screen.getByRole("button", { name: "Föreslå det som blev över" })).toBeEnabled());
    expect(screen.getByText("Alla omgångar är gjorda: 40 lektioner lades. 60 brickor ligger kvar.")).toBeTruthy();
    pressed("Föreslå det som blev över");
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(3));
    expect(groupsAsked(2)).toEqual(["8a"]);
    await screen.findByRole("button", { name: "Ta in i schemat" });
    pressed("Ta in i schemat");
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
    // The second round of year 8, so that the two versions can be told apart in the list.
    expect(apply.mock.calls[1]![1]).toBe("Före påfyllning: årskurs 8, omgång 2");
    expect(await screen.findByText("Det som blev över: lade 60 av 60.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ångra det som blev över" })).toBeTruthy();
  });

  it("keeps the rounds of the school while another scope is looked at, and a year over the cap goes in rounds of its own", async () => {
    tray = [...bricksOf("7a", 90), ...bricksOf("8a", 5)];
    view();
    await school();
    expect(screen.getByText("Omgång 1 av 3: årskurs 8, 5 brickor")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "En årskurs" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Årskurs" }), { target: { value: "7" } });
    expect(screen.getByRole("status").textContent).toContain("90 brickor går i 2 omgångar");
    await fillRound("Föreslå omgång 1 av 2");
    expect(asked(0).bricks).toHaveLength(80);
    await waitFor(() => expect(apply.mock.calls[0]![1]).toBe("Före påfyllning: årskurs 7, omgång 1"));
  });

  it("is one proposal, closing after Ta in as before, when the school fits in one", async () => {
    tray = bricksOf("7a", 30);
    view();
    await school();
    expect(screen.queryByText(/Omgång 1 av/)).toBeNull();
    pressed("Föreslå");
    await screen.findByRole("button", { name: "Ta in i schemat" });
    expect(asked(0)).toEqual({ academicYearId: "y1", scope: "SCHOOL" });
  });
});

describe("what no fill lays", () => {
  it("lists the posts with no teacher, by post with their count and a link to the post, and counts a block's bricks beside the rounds", async () => {
    tray = [
      ...bricksOf("7a", 90),
      ...bricksOf("8a", 3, { cannotPlace: "NO_TEACHER", teacherId: null }),
      brick("8a", 4, { cannotPlace: "BLOCK", blockId: "b1" }),
    ];
    view();
    await school();
    const summary = screen.getByText("3 brickor saknar lärare och läggs inte");
    const link = within(summary.closest("details")!).getByRole("link", { name: "Matematik 8A: 3 brickor" });
    expect(link.getAttribute("href")).toBe("/admin/requirements?year=y1&post=post-8a");
    expect(screen.getByText("1 bricka ligger i ett parallellt block och läggs inte av påfyllningen.")).toBeTruthy();
    // A class's own scope lists its own.
    fireEvent.click(screen.getByRole("radio", { name: "En klass" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Klass" }), { target: { value: "7a" } });
    expect(screen.queryByText(/saknar lärare och läggs inte/)).toBeNull();
  });
});

/*
 * THE YEARS ARE THE GATEWAY'S (E15b): the gateway asks a year by the pupils' classes, so a teaching group with no year of its own (the demo school's Ma71, and what an import makes) is in the year of
 * its members. The tray sends each group's years, and the dialog counts and plans by them.
 */
describe("a teaching group with no year of its own", () => {
  const withTeaching = new Map<string, { name: string; gradeLevel: number | null }>([...groups, ["ma", { name: "Ma81", gradeLevel: null }]]);
  const sent = (spans: Record<string, { min: number; max: number } | null>) =>
    fetchTray.mockImplementation(async () => {
      const read = trayOf(tray);
      return { ...read, groups: read.groups.map((group) => ({ ...group, gradeSpan: spans[group.studentGroupId] ?? null })) };
    });
  const year = (grade: number) => ({ min: grade, max: grade });
  const chooseYear = async (name: string) => {
    fireEvent.click(await screen.findByRole("radio", { name: "En årskurs" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Årskurs" }), { target: { value: name } });
  };

  it("is read with each group's years, under a key of its own that the tray panel's read cannot answer", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // What the panel has read, without years, stands in the cache under its key.
    client.setQueryData(["boardTray", "y1", 1], trayOf(tray));
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="sv" messages={sv as never}>
          <FillDialog open onClose={onClose} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("radio", { name: /^Hela skolan/ });
    await waitFor(() => expect(fetchTray).toHaveBeenCalledWith("y1", { withGrades: true }));
  });

  it("goes in the round of its pupils' year, not last among the groups with none", async () => {
    tray = [...bricksOf("7a", 20), ...bricksOf("8a", 30), ...bricksOf("ma", 40)];
    sent({ "7a": year(7), "8a": year(8), ma: year(8) });
    view({ groupById: withTeaching });
    await school();
    expect(screen.getByText("Omgång 1 av 2: årskurs 8, 70 brickor")).toBeTruthy();
    await fillRound("Föreslå omgång 1 av 2");
    expect(groupsAsked(0).sort()).toEqual(["8a", "ma"]);
    expect(await screen.findByText("Omgång 2 av 2: årskurs 7, 20 brickor")).toBeTruthy();
  });

  it("counts in its pupils' year, and a group of pupils from two years in both", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("ma", 50)];
    sent({ "7a": year(7), ma: { min: 7, max: 8 } });
    view({ groupById: withTeaching });
    await chooseYear("7");
    expect(screen.getByRole("option", { name: "Årskurs 7 (90 kvar)" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Årskurs 8 (50 kvar)" })).toBeTruthy();
    // 90 bricks are over the cap: the chosen year's rounds, and every round is of that year.
    expect(screen.getByText("Omgång 1 av 2: årskurs 7, 40 brickor")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Årskurs" }), { target: { value: "8" } });
    pressed("Föreslå");
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(1));
    expect(asked(0)).toEqual({ academicYearId: "y1", scope: "GRADE", gradeLevel: 8 });
  });

  it("goes, in the whole school, in the round of the highest of its pupils' years, and each brick is asked once", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 30), ...bricksOf("ma", 20)];
    sent({ "7a": year(7), "8a": year(8), ma: { min: 7, max: 8 } });
    view({ groupById: withTeaching });
    await school();
    expect(screen.getByText("Omgång 1 av 2: årskurs 8, 50 brickor")).toBeTruthy();
    await fillRound("Föreslå omgång 1 av 2");
    expect(groupsAsked(0).sort()).toEqual(["8a", "ma"]);
    expect(await screen.findByText("Omgång 2 av 2: årskurs 7, 40 brickor")).toBeTruthy();
    await fillRound("Föreslå omgång 2 av 2");
    expect(groupsAsked(1)).toEqual(["7a"]);
    const refs = [...asked(0).bricks!, ...asked(1).bricks!].map((ref) => `${ref.postId}.${ref.nth}`);
    expect(refs).toHaveLength(90);
    expect(new Set(refs).size).toBe(90);
  });

  it("plans what is left over by the same years, so that the group and its pupils' classes are one round", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 30), ...bricksOf("ma", 20)];
    sent({ "7a": year(7), "8a": year(8), ma: year(8) });
    view({ groupById: withTeaching });
    await school();
    pressed("Föreslå omgång 1 av 2");
    await screen.findByRole("button", { name: "Ta in i schemat" });
    pressed("Hoppa över omgången");
    await fillRound("Föreslå omgång 2 av 2");
    await waitFor(() => expect(screen.getByRole("button", { name: "Föreslå det som blev över" })).toBeEnabled());
    pressed("Föreslå det som blev över");
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(3));
    expect(groupsAsked(2).sort()).toEqual(["8a", "ma"]);
  });
});
