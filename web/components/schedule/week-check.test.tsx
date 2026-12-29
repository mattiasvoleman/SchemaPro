import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WeekCheckPanel } from "@/components/schedule/week-check";
import { warnsBeforeRun, type WeekCheckOutcome, type WeekCheckResult } from "@/lib/week-check";

/** Message keys this build has no translation for; the next-intl stub below answers `.has` by it. */
const untranslated = vi.hoisted(() => [] as string[]);

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values ? `${namespace}.${key}(${Object.values(values).join("|")})` : `${namespace}.${key}`;
    return Object.assign(t, { has: (key: string) => !untranslated.includes(key) });
  },
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

afterEach(() => {
  cleanup();
  untranslated.length = 0;
});

const base: WeekCheckResult = {
  verdict: "OK",
  years: [],
  conflicts: null,
  skipped: ["LUNCH_STAGE"],
  elapsedMs: 120,
  checkedBy: "ENGINE",
};
const result = (over: Partial<WeekCheckResult>): WeekCheckOutcome => ({ kind: "result", result: { ...base, ...over } });

const tightRow = {
  category: "REQUIREMENT_DEMAND",
  code: "TIGHT_WEEK_LOAD",
  message: "Year 9 needs at least 2120 of the 2275 minutes (93 %).",
  params: { grades: "9", demandMinutes: 2120, capacityMinutes: 2275, percent: 93 },
  resourceNames: [],
};

const props = (outcome: WeekCheckOutcome | null, over: Partial<Parameters<typeof WeekCheckPanel>[0]> = {}) => ({
  outcome,
  pending: false,
  asking: false,
  onRunAnyway: vi.fn(),
  onCancelRun: vi.fn(),
  ...over,
});

describe("WeekCheckPanel", () => {
  it("draws nothing before a check has been asked for", () => {
    const { container } = render(<WeekCheckPanel {...props(null)} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is busy and says so to assistive technology while a check is on its way", () => {
    render(<WeekCheckPanel {...props(null, { pending: true })} />);

    expect(screen.getByRole("region", { name: "weekCheck.title" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("weekCheck.checking");
  });

  it("says OK as nothing found, never as a timetable that exists, and names what did not run", () => {
    render(<WeekCheckPanel {...props(result({ skipped: ["LUNCH_STAGE"] }))} />);

    expect(screen.getByText("weekCheck.verdict.OK")).toBeInTheDocument();
    expect(screen.getByText("weekCheck.okBody")).toBeInTheDocument();
    expect(screen.getByText("weekCheck.skipped.LUNCH_STAGE")).toBeInTheDocument();
    expect(screen.queryByText(/weekCheck\.skipped\.PLACEMENTS_PROBE/)).toBeNull();
    expect(document.querySelector(".text-success-strong")).not.toBeNull();
  });

  it("does not draw an OK as the all-clear when the week load ran out of time, and says what that leaves open", () => {
    // Measured: åk 9 of the analysis week with some subjects taken out, whose count needs 7 CPU-seconds and is cut
    // at four, answers OK here while the whole count says 90 %.
    render(<WeekCheckPanel {...props(result({ skipped: ["LUNCH_STAGE", "WEEK_LOAD_DEADLINE"] }))} />);

    expect(screen.getByText("weekCheck.okCutTitle")).toBeInTheDocument();
    expect(screen.getByText("weekCheck.okCutBody")).toBeInTheDocument();
    expect(screen.queryByText("weekCheck.verdict.OK")).toBeNull();
    expect(screen.queryByText("weekCheck.okBody")).toBeNull();
    expect(screen.getByText("weekCheck.skipped.WEEK_LOAD_DEADLINE")).toBeInTheDocument();
    expect(document.querySelector(".text-success-strong")).toBeNull();
  });

  it("says a tight year's figure is at least that when the count did not finish, and not otherwise", () => {
    const tight = {
      verdict: "TIGHT" as const,
      years: [{ year: 9, demandMinutes: 2185, capacityMinutes: 2275, percent: 96, over: false }],
      conflicts: { summary: "", summaryCode: "", summaryParams: {}, conflicts: [tightRow] },
    };
    const { unmount } = render(<WeekCheckPanel {...props(result({ ...tight, skipped: ["LUNCH_STAGE", "WEEK_LOAD_DEADLINE"] }))} />);
    expect(screen.getByText("weekCheck.atLeast")).toBeInTheDocument();
    expect(screen.getByText("weekCheck.verdict.TIGHT")).toBeInTheDocument();
    unmount();

    render(<WeekCheckPanel {...props(result({ ...tight, skipped: ["LUNCH_STAGE"] }))} />);
    expect(screen.queryByText("weekCheck.atLeast")).toBeNull();
  });

  it("says a tight year as its share of the frame, with the rows a refused run carries beneath it", () => {
    render(
      <WeekCheckPanel
        {...props(
          result({
            verdict: "TIGHT",
            years: [{ year: 9, demandMinutes: 2120, capacityMinutes: 2275, percent: 93, over: false }],
            conflicts: { summary: "", summaryCode: "", summaryParams: {}, conflicts: [tightRow] },
          }),
        )}
      />,
    );

    expect(screen.getByText("weekCheck.verdict.TIGHT")).toBeInTheDocument();
    expect(screen.getByText("weekCheck.yearTight(9|93|0|0)")).toBeInTheDocument();
    expect(screen.getByText("weekCheck.tightBody")).toBeInTheDocument();
    expect(screen.getByText("engineMessages.TIGHT_WEEK_LOAD(9|2120|2275|93)")).toBeInTheDocument();
    expect(screen.getByText("conflictCategories.REQUIREMENT_DEMAND")).toBeInTheDocument();
    // No headline: a tight week has none, and an empty one must not be drawn. The one muted line is the body.
    expect(document.querySelectorAll("p.text-muted-foreground")).toHaveLength(1);
  });

  it("says the minutes a tight year has to lose as at least, with the note that they are lower limits, and no note where the engine gives none", () => {
    const { rerender } = render(
      <WeekCheckPanel
        {...props(
          result({
            verdict: "TIGHT",
            years: [{ year: 8, demandMinutes: 2010, capacityMinutes: 2350, percent: 85, over: false, freeMinutes: 13, widenMinutes: 15, shortMinutes: 0 }],
            conflicts: { summary: "", summaryCode: "", summaryParams: {}, conflicts: [tightRow] },
          }),
        )}
      />,
    );
    expect(screen.getByText("weekCheck.yearTight(8|85|13|15)")).toBeInTheDocument();
    expect(screen.getByText("weekCheck.yearsBound")).toBeInTheDocument();

    rerender(
      <WeekCheckPanel
        {...props(
          result({
            verdict: "TIGHT",
            years: [{ year: 8, demandMinutes: 2010, capacityMinutes: 2350, percent: 85, over: false }],
            conflicts: { summary: "", summaryCode: "", summaryParams: {}, conflicts: [tightRow] },
          }),
        )}
      />,
    );
    // An engine from before M13 gives no minutes: the line says the share and nothing else, and no note about minutes.
    expect(screen.getByText("weekCheck.yearTight(8|85|0|0)")).toBeInTheDocument();
    expect(screen.queryByText("weekCheck.yearsBound")).toBeNull();
  });

  it("says how many minutes of a year over its frame have no frame time to stand in", () => {
    render(
      <WeekCheckPanel
        {...props(
          result({
            verdict: "IMPOSSIBLE",
            years: [{ year: 9, demandMinutes: 2365, capacityMinutes: 2275, percent: 103, over: true, freeMinutes: 366, widenMinutes: 507, shortMinutes: 90 }],
            conflicts: { summary: "", summaryCode: "", summaryParams: {}, conflicts: [] },
          }),
        )}
      />,
    );
    expect(screen.getByText("weekCheck.yearOver(9|2365|2275|90)")).toBeInTheDocument();
    expect(screen.getByText("weekCheck.yearsBound")).toBeInTheDocument();
  });

  it("says an impossible year as what it needs against what it has, under the refusal's own summary", () => {
    render(
      <WeekCheckPanel
        {...props(
          result({
            verdict: "IMPOSSIBLE",
            years: [{ year: null, demandMinutes: 2365, capacityMinutes: 2275, percent: 103, over: true }],
            conflicts: {
              summary: "English summary.",
              summaryCode: "DEMAND_YEAR_WEEK_SHORT",
              summaryParams: { grades: "any" },
              conflicts: [
                {
                  category: "TEACHER_OVERLAP",
                  code: "TEACHER_SHARED_BY_PARALLEL_GROUPS",
                  message: "A teacher.",
                  params: { groups: 3 },
                  resourceNames: ["Svenska 9a", "Svenska 9b"],
                },
              ],
            },
          }),
        )}
      />,
    );

    expect(screen.getByText("weekCheck.verdict.IMPOSSIBLE")).toBeInTheDocument();
    // "Any" year: the classes of unknown year, as the engine's own sentence says it.
    expect(screen.getByText("weekCheck.yearOver(any|2365|2275|0)")).toBeInTheDocument();
    expect(screen.getByText("weekCheck.impossibleBody")).toBeInTheDocument();
    expect(screen.getByText("engineMessages.DEMAND_YEAR_WEEK_SHORT(any)")).toBeInTheDocument();
    expect(screen.getByText("Svenska 9a, Svenska 9b")).toBeInTheDocument();
  });

  it("falls back to the engine's English for a category and a sentence this build has not translated", () => {
    untranslated.push("TIGHT_WEEK_LOAD", "REQUIREMENT_DEMAND");
    render(
      <WeekCheckPanel
        {...props(
          result({
            verdict: "TIGHT",
            years: [{ year: 9, demandMinutes: 2120, capacityMinutes: 2275, percent: 93, over: false }],
            conflicts: { summary: "", summaryCode: "", summaryParams: {}, conflicts: [tightRow] },
          }),
        )}
      />,
    );

    expect(screen.getByText(tightRow.message)).toBeInTheDocument();
    expect(screen.getByText("REQUIREMENT_DEMAND")).toBeInTheDocument();
  });

  it("says a refusal of the payload in the engine's sentence", () => {
    render(
      <WeekCheckPanel
        {...props({ kind: "refused", code: "LUNCH_HEADCOUNT_EXCEEDS_SEATS", message: "English.", params: { seats: 20 } })}
      />,
    );

    expect(screen.getByText("weekCheck.refusedTitle")).toBeInTheDocument();
    expect(screen.getByText("engineMessages.LUNCH_HEADCOUNT_EXCEEDS_SEATS(20)")).toBeInTheDocument();
  });

  it.each([
    ["ENGINE_OLDER", "weekCheck.unavailableOlder"],
    ["ERROR", "weekCheck.unavailable"],
  ] as const)("says %s in words, and not as an error", (reason, text) => {
    render(<WeekCheckPanel {...props({ kind: "unavailable", reason, message: "m" })} />);

    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("where a teacher of their own is needed", () => {
  const year = {
    year: 9,
    demandMinutes: 2120,
    capacityMinutes: 2275,
    percent: 93,
    over: false,
    ownTeacher: { needed: 1, teachers: [{ posts: [{ id: "a1", name: "Spanska för SpA", needsOwn: false, otherYear: false }, { id: "b2", name: "Spanska för SpB", needsOwn: true, otherYear: false }] }] },
  };

  const draw = (outcome: WeekCheckOutcome, over: Partial<Parameters<typeof WeekCheckPanel>[0]> = {}) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <WeekCheckPanel {...props(outcome, over)} />
      </QueryClientProvider>,
    );

  it("is under the tight year in the answer, with a link to each post of the checked läsår", () => {
    draw({ kind: "result", result: { ...base, verdict: "TIGHT", years: [year] }, academicYearId: "y1" });
    expect(screen.getByText("ownTeachers.summary(9|1)")).toBeInTheDocument();
    expect(document.querySelector('a[href*="post=b2"]')).not.toBeNull();
    expect(document.querySelector('a[href*="year=y1"]')).not.toBeNull();
  });

  it("is outside every status region: the lines are announced and the list is not", () => {
    draw({ kind: "result", result: { ...base, verdict: "TIGHT", years: [year] }, academicYearId: "y1" });
    const regions = screen.getAllByRole("status");
    expect(regions.map((region) => region.textContent).join(" ")).toMatch(/weekCheck\.verdict\.TIGHT.*weekCheck\.yearTight.*weekCheck\.tightBody/);
    for (const region of regions) expect(region.querySelector("a, details")).toBeNull();
    expect(document.querySelector("details")!.closest('[role="status"]')).toBeNull();
  });

  it("is not in the question before a run, which must be answered and not read through", () => {
    draw({ kind: "result", result: { ...base, verdict: "TIGHT", years: [year] } }, { asking: true });
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText(/ownTeachers\./)).toBeNull();
  });
});

describe("the question before a run", () => {
  const tight = result({
    verdict: "TIGHT",
    years: [
      { year: 7, demandMinutes: 2068, capacityMinutes: 2200, percent: 94, over: false },
      { year: 8, demandMinutes: 1980, capacityMinutes: 2200, percent: 90, over: false },
    ],
    conflicts: { summary: "", summaryCode: "", summaryParams: {}, conflicts: [tightRow] },
  });

  it("is not open unless the run asked", () => {
    render(<WeekCheckPanel {...props(tight)} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks about the heaviest year in its title and lists them all", () => {
    render(<WeekCheckPanel {...props(tight, { asking: true })} />);

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("weekCheck.ask.titleTight(7|94)")).toBeInTheDocument();
    expect(within(dialog).getByText("weekCheck.yearTight(7|94|0|0)")).toBeInTheDocument();
    expect(within(dialog).getByText("weekCheck.yearTight(8|90|0|0)")).toBeInTheDocument();
  });

  describe("when the count did not finish", () => {
    const cut = (over: Partial<WeekCheckResult> = {}) =>
      result({
        verdict: "TIGHT",
        years: [{ year: 7, demandMinutes: 2068, capacityMinutes: 2200, percent: 94, over: false }],
        conflicts: { summary: "", summaryCode: "", summaryParams: {}, conflicts: [tightRow] },
        skipped: ["LUNCH_STAGE", "WEEK_LOAD_DEADLINE"],
        ...over,
      });

    it("says in the dialog that the percentages are at least that high, as the answer does, and not otherwise", () => {
      const { unmount } = render(<WeekCheckPanel {...props(cut(), { asking: true })} />);
      expect(within(screen.getByRole("dialog")).getByText("weekCheck.atLeast")).toBeInTheDocument();
      unmount();

      render(<WeekCheckPanel {...props(cut({ skipped: ["LUNCH_STAGE"] }), { asking: true })} />);
      expect(within(screen.getByRole("dialog")).queryByText("weekCheck.atLeast")).toBeNull();
    });

    it("says it for an impossible week's years too, which are listed in the same dialog", () => {
      render(
        <WeekCheckPanel
          {...props(
            cut({ verdict: "IMPOSSIBLE", years: [{ year: 9, demandMinutes: 2365, capacityMinutes: 2275, percent: 103, over: true }] }),
            { asking: true },
          )}
        />,
      );
      expect(within(screen.getByRole("dialog")).getByText("weekCheck.atLeast")).toBeInTheDocument();
    });

    it("says nothing of a figure in a dialog that lists no year, however the count ended", () => {
      render(<WeekCheckPanel {...props(cut({ years: [] }), { asking: true })} />);
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText("weekCheck.ask.titleTightPlain")).toBeInTheDocument();
      expect(within(dialog).queryByText("weekCheck.atLeast")).toBeNull();
    });
  });

  it("asks without a year when a tight answer carries none, rather than naming nobody", () => {
    render(<WeekCheckPanel {...props(result({ verdict: "TIGHT" }), { asking: true })} />);

    expect(within(screen.getByRole("dialog")).getByText("weekCheck.ask.titleTightPlain")).toBeInTheDocument();
  });

  it("is not drawn on a page with no run to ask before, whatever `asking` says", () => {
    render(<WeekCheckPanel outcome={tight} pending={false} asking />);

    expect(screen.getByText("weekCheck.verdict.TIGHT")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is not open while a new check is on its way, whatever the run asked", () => {
    render(<WeekCheckPanel {...props(tight, { asking: true, pending: true })} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("runs on yes and only on yes; no is no run", async () => {
    const onRunAnyway = vi.fn();
    const onCancelRun = vi.fn();
    render(<WeekCheckPanel {...props(tight, { asking: true, onRunAnyway, onCancelRun })} />);
    const dialog = screen.getByRole("dialog");

    await userEvent.setup().click(within(dialog).getByRole("button", { name: "common.cancel" }));
    expect(onCancelRun).toHaveBeenCalledTimes(1);
    expect(onRunAnyway).not.toHaveBeenCalled();

    await userEvent.setup().click(within(dialog).getByRole("button", { name: "weekCheck.ask.confirm" }));
    expect(onRunAnyway).toHaveBeenCalledTimes(1);
  });

  it("is a no when the dialog is dismissed by its own close", async () => {
    const onCancelRun = vi.fn();
    render(<WeekCheckPanel {...props(tight, { asking: true, onCancelRun })} />);

    await userEvent.setup().keyboard("{Escape}");

    expect(onCancelRun).toHaveBeenCalled();
  });

  it("says an impossible week would be refused in seconds, and a payload refusal the same", () => {
    const { unmount } = render(
      <WeekCheckPanel
        {...props(
          result({
            verdict: "IMPOSSIBLE",
            years: [{ year: 9, demandMinutes: 2365, capacityMinutes: 2275, percent: 103, over: true }],
          }),
          { asking: true },
        )}
      />,
    );
    let dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("weekCheck.ask.titleImpossible")).toBeInTheDocument();
    expect(within(dialog).getByText("weekCheck.ask.bodyImpossible")).toBeInTheDocument();
    expect(within(dialog).getByText("weekCheck.yearOver(9|2365|2275|0)")).toBeInTheDocument();
    unmount();

    render(
      <WeekCheckPanel {...props({ kind: "refused", code: "X", message: "m", params: null }, { asking: true })} />,
    );
    dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("weekCheck.ask.titleRefused")).toBeInTheDocument();
  });

  describe("the question what the week would be with teacher choice", () => {
    // `null` for a page that did not say the year (an explicit undefined would take the default).
    const tightEngine = (over: Partial<WeekCheckResult> = {}, academicYearId: string | null = "year-1"): WeekCheckOutcome => ({
      kind: "result",
      result: {
        ...base,
        verdict: "TIGHT",
        years: [{ year: 9, demandMinutes: 2120, capacityMinutes: 2275, percent: 93, over: false }],
        ...over,
      },
      ...(academicYearId === null ? {} : { academicYearId }),
    });
    const draw = (outcome: WeekCheckOutcome) =>
      render(
        <QueryClientProvider client={new QueryClient()}>
          <WeekCheckPanel {...props(outcome)} />
        </QueryClientProvider>,
      );
    const question = () => screen.queryByRole("button", { name: "weekCheckChoice.button" });

    it("is offered under a tight week and an impossible one the engine counted, and asks nothing until pressed", () => {
      draw(tightEngine());
      expect(question()).toBeInTheDocument();
      cleanup();

      draw(tightEngine({ verdict: "IMPOSSIBLE", years: [{ year: 9, demandMinutes: 2365, capacityMinutes: 2275, percent: 103, over: true }] }));
      expect(question()).toBeInTheDocument();
    });

    it("is not offered under an OK week, which has nothing to rescue", () => {
      draw(tightEngine({ verdict: "OK", years: [] }));
      expect(question()).toBeNull();
    });

    it("is not offered when no year has a row to ask about, when the gateway answered itself, or when the page did not say the year", () => {
      draw(tightEngine({ verdict: "IMPOSSIBLE", years: [] }));
      expect(question()).toBeNull();
      cleanup();

      draw(tightEngine({ checkedBy: "GATEWAY" }));
      expect(question()).toBeNull();
      cleanup();

      draw(tightEngine({}, null));
      expect(question()).toBeNull();
    });

    it("is not in the question before a run, which must not wait for it", () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <WeekCheckPanel {...props(tightEngine(), { asking: true })} />
        </QueryClientProvider>,
      );
      expect(within(screen.getByRole("dialog")).queryByRole("button", { name: "weekCheckChoice.button" })).toBeNull();
    });
  });
});

describe("the posts a run would lay in full beside lessons it does not count", () => {
  const lesson = { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", recurrence: "ALL_WEEKS" as const, from: null, to: null };
  const besidePosts: WeekCheckResult["besidePosts"] = [
    {
      groupName: "7A",
      subjectName: "Matematik",
      lessons: [
        { ...lesson, recurrence: "ODD_WEEKS" },
        { ...lesson, dayOfWeek: 4, recurrence: "EVEN_WEEKS", from: "2027-01-11", to: "2027-03-12" },
        { ...lesson, from: "2027-01-11" },
        { ...lesson, to: "2026-12-18" },
        lesson,
      ],
    },
  ];
  const entry = (day: string, weeks: string) => `weekCheck.beside.entry(Matematik|7A|${day}|10:00|11:00|${weeks})`;
  const rows = (within_: HTMLElement) => within(within_).getAllByRole("listitem").map((row) => row.textContent);

  it("names each lesson with its class, subject, day, time and weeks, and says what to do", () => {
    render(<WeekCheckPanel {...props(result({ skipped: [], besidePosts }))} />);
    const region = screen.getByRole("region", { name: "weekCheck.title" });

    expect(within(region).getByText("weekCheck.beside.title(1)")).toBeInTheDocument();
    expect(rows(region)).toEqual([
      entry("days.2", "weekCheck.beside.odd"),
      entry("days.4", "weekCheck.beside.even, weekCheck.beside.span(11 januari 2027|12 mars 2027)"),
      entry("days.2", "weekCheck.beside.from(11 januari 2027)"),
      entry("days.2", "weekCheck.beside.to(18 december 2026)"),
      entry("days.2", "weekCheck.beside.everyWeek"),
    ]);
    expect(within(region).getByText("weekCheck.beside.body")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names the class a shared lesson is filed under, so that the class that does not see it under itself can find it", () => {
    const shared = [{ groupName: "7B", subjectName: "Matematik", lessons: [{ ...lesson, recurrence: "ODD_WEEKS" as const, className: "7A" }] }];
    render(<WeekCheckPanel {...props(result({ skipped: [], besidePosts: shared }))} />);

    expect(rows(screen.getByRole("region", { name: "weekCheck.title" }))).toEqual([
      "weekCheck.beside.sharedEntry(Matematik|7B|days.2|10:00|11:00|weekCheck.beside.odd|7A)",
    ]);
  });

  it("asks about them before a run on a week that can be laid, in their own words and with the same rows", () => {
    render(<WeekCheckPanel {...props(result({ besidePosts }), { asking: true })} />);
    const dialog = screen.getByRole("dialog");

    expect(within(dialog).getByText("weekCheck.ask.titleBeside")).toBeInTheDocument();
    expect(within(dialog).getByText("weekCheck.ask.bodyBeside")).toBeInTheDocument();
    expect(rows(dialog)).toHaveLength(5);
    expect(within(dialog).queryByText(/titleRefused|bodyImpossible/)).toBeNull();
  });

  it("cuts a long list in the question and says how many more, while the page has them all", () => {
    const many = [{ ...besidePosts![0]!, lessons: Array.from({ length: 13 }, () => lesson) }];
    render(<WeekCheckPanel {...props(result({ besidePosts: many }), { asking: true })} />);
    const dialog = screen.getByRole("dialog");

    expect(rows(dialog)).toHaveLength(10);
    expect(within(dialog).getByText("weekCheck.beside.more(3)")).toBeInTheDocument();
    expect(screen.getAllByText(entry("days.2", "weekCheck.beside.everyWeek"), { ignore: false })).toHaveLength(23);
  });

  it("shows them under a tight week's own question too", () => {
    render(<WeekCheckPanel {...props(result({ verdict: "TIGHT", besidePosts }), { asking: true })} />);
    const dialog = screen.getByRole("dialog");

    expect(within(dialog).getByText("weekCheck.ask.titleTightPlain")).toBeInTheDocument();
    expect(within(dialog).getByText("weekCheck.beside.title(1)")).toBeInTheDocument();
  });

  it("announces that posts get too many beside an answer that otherwise finds nothing, and not the list", () => {
    render(<WeekCheckPanel {...props(result({ besidePosts }))} />);
    const regions = screen.getAllByRole("status");

    expect(regions.map((region) => region.textContent)).toContain("weekCheck.beside.title(1)");
    for (const region of regions) expect(region.querySelector("li")).toBeNull();
  });

  it("draws nothing for a week with none", () => {
    render(<WeekCheckPanel {...props(result({ besidePosts: [] }))} />);
    expect(screen.queryByText(/weekCheck\.beside/)).toBeNull();
  });
});

describe("the posts that change teacher from a date ahead", () => {
  const handovers: WeekCheckResult["handovers"] = [{ groupName: "7A", subjectName: "Matematik", from: "2027-01-11" }];
  const entry = "weekCheck.handover.entry(Matematik|7A|11 januari 2027)";

  it("names each with its class, subject and date, and says what a run does with the weeks before", () => {
    render(<WeekCheckPanel {...props(result({ skipped: [], handovers }))} />);
    const region = screen.getByRole("region", { name: "weekCheck.title" });

    expect(within(region).getByText("weekCheck.handover.title(1)")).toBeInTheDocument();
    expect(within(region).getByText(entry)).toBeInTheDocument();
    expect(within(region).getByText("weekCheck.handover.body")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks about them before a run on a week that can be laid", () => {
    render(<WeekCheckPanel {...props(result({ handovers }), { asking: true })} />);
    const dialog = screen.getByRole("dialog");

    expect(within(dialog).getByText("weekCheck.ask.titleHandover")).toBeInTheDocument();
    expect(within(dialog).getByText("weekCheck.ask.bodyHandover")).toBeInTheDocument();
    expect(within(dialog).getByText(entry)).toBeInTheDocument();
  });

  it("keeps the question about too many lessons and shows these under it", () => {
    const besidePosts: WeekCheckResult["besidePosts"] = [
      { groupName: "7B", subjectName: "Engelska", lessons: [{ dayOfWeek: 2, startTime: "10:00", endTime: "11:00", recurrence: "ODD_WEEKS", from: null, to: null }] },
    ];
    render(<WeekCheckPanel {...props(result({ handovers, besidePosts }), { asking: true })} />);
    const dialog = screen.getByRole("dialog");

    expect(within(dialog).getByText("weekCheck.ask.titleBeside")).toBeInTheDocument();
    expect(within(dialog).getByText("weekCheck.handover.title(1)")).toBeInTheDocument();
  });

  it("cuts a long list in the question and says how many more", () => {
    const many = Array.from({ length: 13 }, (_, n) => ({ groupName: `7${n}`, subjectName: "Matematik", from: "2027-01-11" }));
    render(<WeekCheckPanel {...props(result({ handovers: many }), { asking: true })} />);
    const dialog = screen.getByRole("dialog");

    expect(within(dialog).getAllByRole("listitem")).toHaveLength(10);
    expect(within(dialog).getByText("weekCheck.handover.more(3)")).toBeInTheDocument();
  });

  it.each([
    [10, null],
    [11, "weekCheck.handover.more(1)"],
  ])("lists ten and says nothing of more until there are more: %i posts", (count, more) => {
    const many = Array.from({ length: count }, (_, n) => ({ groupName: `7${n}`, subjectName: "Matematik", from: "2027-01-11" }));
    render(<WeekCheckPanel {...props(result({ handovers: many }), { asking: true })} />);
    const dialog = screen.getByRole("dialog");

    expect(within(dialog).getAllByRole("listitem")).toHaveLength(10);
    const said = within(dialog).queryByText(/^weekCheck\.handover\.more/);
    if (more === null) expect(said).toBeNull();
    else expect(said).toHaveTextContent(more);
  });
});

describe("the posts whose class gets more lessons than they give through another class's lesson", () => {
  const overPosts: WeekCheckResult["overPosts"] = [
    {
      groupName: "7B",
      subjectName: "Idrott",
      has: 3,
      gives: 2,
      shared: [{ className: "7A", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" }],
    },
  ];

  it("says which post, how many it has and gives, and with whom the lesson is shared", () => {
    render(<WeekCheckPanel {...props(result({ skipped: [], overPosts }))} />);
    const region = screen.getByRole("region", { name: "weekCheck.title" });

    expect(within(region).getByText("weekCheck.over.title(1)")).toBeInTheDocument();
    expect(within(region).getByRole("listitem").textContent).toBe("weekCheck.over.entry(Idrott|7B|3|2|weekCheck.over.shared(7A|days.1|10:00|11:00))");
    expect(within(region).getByText("weekCheck.over.body")).toBeInTheDocument();
  });

  it("is information only: it neither asks before a run nor makes a clean week one to warn about", () => {
    expect(warnsBeforeRun(result({ overPosts, verdict: "OK" }))).toBe(false);
  });
});

describe("the posts a shared lesson answers without their teachers", () => {
  const otherTeacherPosts: WeekCheckResult["otherTeacherPosts"] = [
    { groupName: "7B", subjectName: "Idrott", lessons: [{ className: "7A", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" }] },
  ];

  it("names the class, the subject and the shared lesson under the class it is filed under, without a teacher", () => {
    render(<WeekCheckPanel {...props(result({ skipped: [], otherTeacherPosts }))} />);
    const region = screen.getByRole("region", { name: "weekCheck.title" });

    expect(within(region).getByText("weekCheck.otherTeacher.title(1)")).toBeInTheDocument();
    expect(within(region).getByRole("listitem").textContent).toBe("weekCheck.otherTeacher.entry(Idrott|7B|weekCheck.over.shared(7A|days.1|10:00|11:00))");
    expect(within(region).getByText("weekCheck.otherTeacher.body")).toBeInTheDocument();
  });

  it("is said and not asked about: a run is not held up by it", () => {
    expect(warnsBeforeRun(result({ otherTeacherPosts, verdict: "OK" }))).toBe(false);
  });
});
