import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/lib/api";
import { NETWORK_FAILURE } from "@/lib/network-failure";
import { schoolToday } from "@/lib/scope-assessment-form";
import type { DeskFamily } from "@/lib/absence-desk";
import type { AbsenceReport } from "@/lib/types";
import AbsenceReportsPage from "./page";

/** *Frånvaroanmälda*: the day's reports by class, and the box that writes one while the guardian is on the line. */

const state = vi.hoisted(() => ({ adminProfile: "FULL" as string }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("sonner", () => ({ toast: toasts }));
vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({ profile: { id: "admin-1", adminProfile: state.adminProfile, schoolId: "school-1" }, school: { timezone: "Europe/Stockholm" } }),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace?: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace ? `${namespace}.` : ""}${key}${values ? `(${Object.values(values).join("|")})` : ""}`,
}));

const today = schoolToday("Europe/Stockholm");

const report = (id: string, first: string, className: string | null, more: Partial<AbsenceReport> = {}): AbsenceReport => ({
  id,
  studentId: `st-${first}`,
  reportedById: "g-1",
  date: today,
  startTime: null,
  endTime: null,
  type: "SICK",
  note: null,
  createdAt: `${today}T05:00:00.000Z`,
  removable: true,
  pupil: { firstName: first, lastName: "Ek", className, protectedIdentity: false },
  reporter: { kind: "GUARDIAN", name: null },
  ...more,
});

const HITS = {
  groups: [],
  rooms: [],
  more: false,
  people: [
    { id: "st-Alva", role: "STUDENT", firstName: "Alva", lastName: "Ek", isActive: true, teaches: false, classId: "g", className: "7B" },
    { id: "t-1", role: "TEACHER", firstName: "Alva", lastName: "Lind", isActive: true, teaches: false, classId: null, className: null },
    { id: "st-old", role: "STUDENT", firstName: "Alva", lastName: "Forr", isActive: false, teaches: false, classId: null, className: null },
  ],
};

let listed: AbsenceReport[];
/** What GET /api/v1/guardian-links/siblings answers about each pupil; nobody has a sibling unless a test says so. */
let families: Record<string, DeskFamily>;
const SIBLINGS = "/api/v1/guardian-links/siblings?studentId=";
const answerGet = async (path: string) =>
  (path.startsWith(SIBLINGS) ? (families[path.slice(SIBLINGS.length)] ?? { siblings: [] }) : listed) as never;

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <AbsenceReportsPage />
    </QueryClientProvider>,
  );

/** Opens the box and finds the one pupil the text names. */
const findPupil = async () => {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "absenceDesk.report" }));
  const box = await screen.findByRole("dialog");
  await user.type(within(box).getByRole("searchbox", { name: "absenceDesk.pupil" }), "Alva{Enter}");
  const save = within(box).getByRole("button", { name: "common.save" });
  await waitFor(() => expect(save).toHaveFocus());
  return { user, box, save };
};

beforeEach(() => {
  state.adminProfile = "FULL";
  listed = [];
  families = {};
  toasts.success.mockClear();
  toasts.error.mockClear();
  vi.spyOn(api, "get").mockImplementation(answerGet);
  // The box offers times from the clock (timesFor): a quarter past eight here, whenever the tests run.
  vi.spyOn(Date.prototype, "toTimeString").mockReturnValue("08:15:00 GMT+0100");
});
afterEach(() => vi.restoreAllMocks());

describe("Frånvaroanmälda", () => {
  it("lists the day's reports by class and name, who made each, and the pupils without a class last", async () => {
    listed = [
      report("1", "Bo", null),
      report("2", "Cleo", "10A", { reporter: { kind: "SCHOOL", name: "Eva Berg" } }),
      report("3", "Dan", "7B", { reporter: { kind: "LEAVE", name: null } }),
      report("4", "Alva", "7B", { pupil: { firstName: "Alva", lastName: "Ek", className: "7B", protectedIdentity: true }, startTime: "00:00:00", endTime: "10:00:00" }),
    ];
    renderPage();
    await screen.findByRole("region", { name: "7B" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["7B", "10A", "absenceDesk.noClass"]);
    const rows = within(screen.getByRole("region", { name: "7B" })).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Alva EkabsenceDesk\.protectedabsenceDesk\.until\(10:00\)guardian\.typeSICKabsenceDesk\.byGUARDIAN/),
      expect.stringMatching(/^Dan Ekguardian\.fullDayguardian\.typeSICKabsenceDesk\.byLEAVE/),
    ]);
    // A day of a granted leave can be taken off, not changed: the leave is what was decided.
    expect(within(rows[1]!).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["absenceDesk.removeFor(Dan Ek)"]);
    expect(screen.getByRole("region", { name: "10A" }).textContent).toContain("absenceDesk.bySchool(Eva Berg)");
    expect(screen.getByRole("status").textContent).toContain("absenceDesk.count(4|");
    expect(api.get).toHaveBeenCalledWith(`/api/v1/absence-reports?date=${today}`);
  });

  it("offers no button on a report the gateway will not take back", async () => {
    listed = [report("1", "Alva", "7B", { removable: false, reporter: { kind: "SCHOOL", name: "Eva Berg" } })];
    renderPage();
    const row = await screen.findByRole("region", { name: "7B" });
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("chooses nobody where the search holds more than it showed", async () => {
    vi.spyOn(api, "post").mockResolvedValue({ ...HITS, more: true } as never);
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "absenceDesk.report" }));
    const box = await screen.findByRole("dialog");
    await user.type(within(box).getByRole("searchbox", { name: "absenceDesk.pupil" }), "Alva{Enter}");
    expect(await within(box).findByRole("button", { name: /Alva Ek/ })).toBeInTheDocument();
    expect(within(box).getByRole("button", { name: "common.save" })).toHaveAttribute("aria-disabled", "true");
  });

  it("says of a pupil with a protected identity that it is so, among the hits and once chosen", async () => {
    const hits = { ...HITS, people: [{ ...HITS.people[0]!, protectedIdentity: true }, { ...HITS.people[0]!, id: "st-Bo", firstName: "Bo" }] };
    const post = vi.spyOn(api, "post").mockResolvedValue(hits as never);
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "absenceDesk.report" }));
    const box = await screen.findByRole("dialog");
    await user.type(within(box).getByRole("searchbox", { name: "absenceDesk.pupil" }), "Alva{Enter}");
    const marked = await within(box).findByRole("button", { name: /Alva Ek/ });
    expect(marked).toHaveTextContent("absenceDesk.protected");
    expect(within(box).getByRole("button", { name: /Bo Ek/ })).not.toHaveTextContent("absenceDesk.protected");
    await user.click(marked);
    expect(within(box).getByText("absenceDesk.protected")).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("says it of the pupil whose report is changed", async () => {
    listed = [report("1", "Alva", "7B", { pupil: { firstName: "Alva", lastName: "Ek", className: "7B", protectedIdentity: true } })];
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "absenceDesk.changeFor(Alva Ek)" }));
    expect(within(await screen.findByRole("dialog")).getByText("absenceDesk.protected")).toBeInTheDocument();
  });

  it("keeps the focus on save while the report is sent and when it fails, and sends it once", async () => {
    let fail!: (reason: unknown) => void;
    const post = vi
      .spyOn(api, "post")
      .mockImplementation((path: string) => (path === "/api/v1/search" ? Promise.resolve(HITS as never) : new Promise((_resolve, reject) => (fail = reject))));
    renderPage();
    const { user, save } = await findPupil();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(save).toHaveAttribute("aria-disabled", "true"));
    expect(save).toHaveFocus();
    await user.keyboard("{Enter}");
    fail(new ApiError(409, "no", "ABSENCE_ALREADY_REPORTED"));
    await waitFor(() => expect(save).not.toHaveAttribute("aria-disabled"));
    expect(save).toHaveFocus();
    expect(post.mock.calls.filter(([path]) => path === "/api/v1/absence-reports")).toHaveLength(1);
  });

  it("does not say that no pupil has the name where the search left matches out", async () => {
    vi.spyOn(api, "post").mockResolvedValue({ ...HITS, more: true, people: [HITS.people[1]] } as never);
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "absenceDesk.report" }));
    const box = await screen.findByRole("dialog");
    await user.type(within(box).getByRole("searchbox", { name: "absenceDesk.pupil" }), "Alva{Enter}");
    expect(await within(box).findByText("absenceDesk.moreHits")).toBeInTheDocument();
    expect(within(box).queryByText("absenceDesk.noPupil")).toBeNull();
  });

  it("offers a read-only profile no button", async () => {
    state.adminProfile = "LASARE";
    listed = [report("1", "Alva", "7B")];
    renderPage();
    await screen.findByRole("region", { name: "7B" });
    expect(screen.queryAllByRole("button", { name: /absenceDesk\.(report|changeFor|removeFor)/ })).toEqual([]);
  });

  it("writes a report with a name, Enter and Enter, says the saved marks, and stays open for the next call", async () => {
    const post = vi.spyOn(api, "post").mockImplementation(async (path: string) => (path === "/api/v1/search" ? HITS : { registeredAbsent: 2 }) as never);
    renderPage();
    const { user, box } = await findPupil();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved(Alva Ek)"));
    expect(post).toHaveBeenLastCalledWith("/api/v1/absence-reports", { studentId: "st-Alva", date: today, type: "SICK" });
    expect(within(box).getByRole("status").textContent).toContain("absenceDesk.registeredAbsent(2)");
    expect(within(box).getByRole("searchbox", { name: "absenceDesk.pupil" })).toHaveFocus();
    expect(within(box).getByRole("searchbox", { name: "absenceDesk.pupil" })).toHaveValue("");
    expect(within(box).getByRole("button", { name: "common.save" })).toHaveAttribute("aria-disabled", "true");
  });

  /** What the box has asked about siblings. */
  const askedSiblings = () => vi.mocked(api.get).mock.calls.filter(([path]) => String(path).startsWith(SIBLINGS));

  it("suggests the siblings after a save, with the same day, times and type and without the note", async () => {
    const bo = { id: "st-Bo", firstName: "Bo", lastName: "Ek", className: "3B", guardians: ["Anna Ek"] };
    const ida = { id: "st-Ida", firstName: "Ida", lastName: "Ek", className: null, guardians: ["Anna Ek", "Per Ek"] };
    families = { "st-Alva": { siblings: [bo, ida] }, "st-Bo": { siblings: [{ id: "st-Alva", firstName: "Alva", lastName: "Ek", className: "7B", guardians: ["Anna Ek"] }] } };
    const post = vi.spyOn(api, "post").mockImplementation(async (path: string, body?: unknown) => {
      if (path !== "/api/v1/search") return {} as never;
      return ((body as { text: string }).text === "Zed" ? { ...HITS, people: [] } : HITS) as never;
    });
    renderPage();
    const { user, box, save } = await findPupil();
    await user.selectOptions(within(box).getByRole("combobox", { name: "guardian.absenceType" }), "APPOINTMENT");
    await user.selectOptions(within(box).getByRole("combobox", { name: "absenceDesk.part" }), "LATE");
    await user.type(within(box).getByRole("textbox", { name: /guardian\.note/ }), "Tandläkare");
    // Nothing is read about anyone's siblings for a call that has not been written.
    expect(askedSiblings()).toEqual([]);
    await user.click(save);
    // Each is named with the guardians it shares, so that whoever answers sees whether that is who is calling.
    await waitFor(() =>
      expect(within(box).getByRole("status").textContent).toContain(
        "absenceDesk.sameGuardian(absenceDesk.sibling(Bo Ek|3B|Anna Ek); absenceDesk.sibling(Ida Ek|absenceDesk.noClass|Anna Ek, Per Ek))",
      ),
    );

    await user.click(within(box).getByRole("button", { name: "absenceDesk.reportAlso(Bo Ek)" }));
    expect(suggested(box)).toEqual(["absenceDesk.reportAlso(Ida Ek)"]);
    await waitFor(() => expect(save).toHaveFocus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/api/v1/absence-reports", { studentId: "st-Bo", date: today, startTime: "00:00", endTime: "10:00", type: "APPOINTMENT" }));
    // Ida is no sibling of Bo's and is still offered; Alva, who is, is already reported.
    await waitFor(() =>
      expect(within(box).getByRole("status").textContent).toContain("absenceDesk.sameGuardian(absenceDesk.sibling(Ida Ek|absenceDesk.noClass|Anna Ek, Per Ek))"),
    );
    expect(suggested(box)).toHaveLength(1);

    // A new call starts over, also where it finds nobody.
    await user.type(within(box).getByRole("searchbox", { name: "absenceDesk.pupil" }), "Zed{Enter}");
    expect(await within(box).findByText("absenceDesk.noPupil")).toBeInTheDocument();
    expect(suggested(box)).toEqual([]);
    expect(within(box).getByRole("status").textContent).not.toContain("absenceDesk.sameGuardian");
  });

  it("fills the form anew with what was just saved when another sibling is taken instead", async () => {
    families = { "st-Alva": { siblings: [BO, IDA] } };
    const post = savesAll();
    renderPage();
    const { user, box, save } = await findPupil();
    await user.selectOptions(within(box).getByRole("combobox", { name: "guardian.absenceType" }), "APPOINTMENT");
    await user.click(save);
    await waitFor(() => expect(suggested(box)).toHaveLength(2));

    await user.click(within(box).getByRole("button", { name: "absenceDesk.reportAlso(Bo Ek)" }));
    await user.selectOptions(within(box).getByRole("combobox", { name: "guardian.absenceType" }), "OTHER");
    await user.type(within(box).getByRole("textbox", { name: /guardian\.note/ }), "Gäller Bo");
    await user.click(within(box).getByRole("button", { name: "absenceDesk.reportAlso(Ida Ek)" }));
    expect(suggested(box)).toEqual(["absenceDesk.reportAlso(Bo Ek)"]);
    expect(within(box).getByRole("combobox", { name: "guardian.absenceType" })).toHaveValue("APPOINTMENT");
    expect(within(box).getByRole("textbox", { name: /guardian\.note/ })).toHaveValue("");
    await user.click(save);
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/api/v1/absence-reports", expect.objectContaining({ studentId: "st-Ida", type: "APPOINTMENT" })));
  });

  it("takes no other pupil while a report is on its way", async () => {
    families = { "st-Alva": { siblings: [BO, IDA] } };
    let arrive!: () => void;
    const held = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    let sent = 0;
    const post = vi.spyOn(api, "post").mockImplementation(async (path: string) => {
      if (path === "/api/v1/search") return HITS as never;
      sent += 1;
      if (sent > 1) await held;
      return {} as never;
    });
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    await waitFor(() => expect(suggested(box)).toHaveLength(2));
    await user.click(within(box).getByRole("button", { name: "absenceDesk.reportAlso(Bo Ek)" }));
    await user.click(save);
    const other = within(box).getByRole("button", { name: "absenceDesk.reportAlso(Ida Ek)" });
    expect(other).toHaveAttribute("aria-disabled", "true");
    await user.click(other);
    expect(suggested(box)).toEqual(["absenceDesk.reportAlso(Ida Ek)"]);
    arrive();
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved(Bo Ek)"));
    expect(post).toHaveBeenLastCalledWith("/api/v1/absence-reports", expect.objectContaining({ studentId: "st-Bo" }));
  });

  it("still takes the answer about the last save where a sibling is taken before it comes", async () => {
    families = { "st-Alva": { siblings: [BO, IDA] } };
    let answer!: () => void;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    vi.spyOn(api, "get").mockImplementation(async (path: string) => {
      if (path !== `${SIBLINGS}st-Bo`) return answerGet(path);
      await held;
      return { siblings: [{ id: "st-Cy", firstName: "Cy", lastName: "Ek", className: null, guardians: ["Per Ek"] }] } as never;
    });
    savesAll();
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    await waitFor(() => expect(suggested(box)).toHaveLength(2));
    await user.click(within(box).getByRole("button", { name: "absenceDesk.reportAlso(Bo Ek)" }));
    await user.click(save);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved(Bo Ek)"));
    await user.click(within(box).getByRole("button", { name: "absenceDesk.reportAlso(Ida Ek)" }));
    answer();
    await waitFor(() => expect(suggested(box)).toEqual(["absenceDesk.reportAlso(Cy Ek)"]));
  });

  it("reads nothing about siblings for a pupil who is only chosen, nor for a report that is changed", async () => {
    listed = [report("1", "Alva", "7B")];
    vi.spyOn(api, "post").mockResolvedValue(HITS as never);
    renderPage();
    const { user } = await findPupil();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(await screen.findByRole("button", { name: "absenceDesk.changeFor(Alva Ek)" }));
    await screen.findByRole("dialog");
    await settled();
    expect(askedSiblings()).toEqual([]);
  });

  const BO = { id: "st-Bo", firstName: "Bo", lastName: "Ek", className: "3B", guardians: ["Anna Ek"] };
  const IDA = { id: "st-Ida", firstName: "Ida", lastName: "Ek", className: null, guardians: ["Anna Ek"] };
  const suggested = (box: HTMLElement) => within(box).queryAllByRole("button", { name: /absenceDesk\.reportAlso/ }).map((button) => button.textContent);
  const settled = () => new Promise((resolve) => setTimeout(resolve, 50));
  const savesAll = () =>
    vi.spyOn(api, "post").mockImplementation(async (path: string, body?: unknown) => {
      if (path !== "/api/v1/search") return {} as never;
      return ((body as { text: string }).text === "Zed" ? { ...HITS, people: [] } : HITS) as never;
    });
  /** The siblings are answered when the test says so. */
  const heldSiblings = () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(api, "get").mockImplementation(async (path: string) => {
      if (!path.startsWith(SIBLINGS)) return listed as never;
      await held;
      return { siblings: [BO] } as never;
    });
    return release;
  };

  it("drops a late answer about the last call once the next is begun", async () => {
    const release = heldSiblings();
    savesAll();
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved"));
    await user.type(within(box).getByRole("searchbox", { name: "absenceDesk.pupil" }), "Zed{Enter}");
    await within(box).findByText("absenceDesk.noPupil");
    release();
    await settled();
    expect(suggested(box)).toEqual([]);
  });

  it("drops a late answer about an opening that is closed", async () => {
    const release = heldSiblings();
    savesAll();
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "absenceDesk.report" }));
    const again = await screen.findByRole("dialog");
    release();
    await settled();
    expect(suggested(again)).toEqual([]);
  });

  it("opens anew without the siblings of the last opening", async () => {
    families = { "st-Alva": { siblings: [BO] } };
    savesAll();
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    await waitFor(() => expect(suggested(box)).toHaveLength(1));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "absenceDesk.report" }));
    const again = await screen.findByRole("dialog");
    await settled();
    expect(suggested(again)).toEqual([]);
  });

  it("may suggest in a new opening whoever was reported in the last", async () => {
    families = { "st-Alva": { siblings: [] } };
    savesAll();
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The second call is about a sibling of the first, who has one to suggest: the pupil of the first.
    vi.spyOn(api, "post").mockImplementation(async (path: string) =>
      (path === "/api/v1/search" ? { ...HITS, people: [{ ...HITS.people[0], id: "st-Bo", firstName: "Bo" }] } : {}) as never,
    );
    families = { "st-Bo": { siblings: [{ id: "st-Alva", firstName: "Alva", lastName: "Ek", className: "7B", guardians: ["Anna Ek"] }] } };
    const second = await findPupil();
    await second.user.click(second.save);
    await waitFor(() => expect(suggested(second.box)).toEqual(["absenceDesk.reportAlso(Alva Ek)"]));
  });

  it("offers nobody just reported, also where their own siblings cannot be read", async () => {
    families = { "st-Alva": { siblings: [BO, IDA] } };
    vi.spyOn(api, "get").mockImplementation(async (path: string) => {
      if (path === `${SIBLINGS}st-Bo`) throw new ApiError(500, "Fel");
      return answerGet(path);
    });
    savesAll();
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    await waitFor(() => expect(suggested(box)).toHaveLength(2));
    await user.click(within(box).getByRole("button", { name: "absenceDesk.reportAlso(Bo Ek)" }));
    await waitFor(() => expect(save).toHaveFocus());
    await user.click(save);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved(Bo Ek)"));
    await settled();
    expect(suggested(box)).toEqual(["absenceDesk.reportAlso(Ida Ek)"]);
  });

  it("says that a chosen pupil is of age, as the search answered", async () => {
    vi.spyOn(api, "post").mockResolvedValue({ ...HITS, people: [{ ...HITS.people[0]!, ofAge: true }] } as never);
    renderPage();
    const { box } = await findPupil();
    expect(within(box).getByText("absenceDesk.ofAge")).toBeInTheDocument();
    expect(askedSiblings()).toEqual([]);
  });

  it("writes the report as ever where the siblings cannot be read", async () => {
    vi.spyOn(api, "get").mockImplementation(async (path: string) => {
      if (path.startsWith(SIBLINGS)) throw new ApiError(404, "Cannot GET");
      return listed as never;
    });
    vi.spyOn(api, "post").mockImplementation(async (path: string) => (path === "/api/v1/search" ? HITS : {}) as never);
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved(Alva Ek)"));
    expect(within(box).queryByRole("button", { name: /absenceDesk\.reportAlso/ })).toBeNull();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each([
    ["the button above the list", "absenceDesk.report"],
    ["a row's Ändra", "absenceDesk.changeFor(Alva Ek)"],
  ])("hands the focus back to %s when the box is closed", async (_case, name) => {
    listed = [report("1", "Alva", "7B")];
    renderPage();
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name });
    await user.click(button);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("asks before it writes a day that has passed", async () => {
    const post = vi.spyOn(api, "post").mockImplementation(async (path: string) => (path === "/api/v1/search" ? HITS : {}) as never);
    renderPage();
    const { user, box, save } = await findPupil();
    const date = within(box).getByRole("textbox", { name: "guardian.date" });
    await user.clear(date);
    await user.type(date, "2020-03-02");
    await user.tab();
    await user.click(save);
    const sure = await screen.findByRole("dialog", { name: "absenceDesk.sureTitle" });
    expect(sure.textContent).toContain("absenceDesk.pastDay");
    expect(post).toHaveBeenCalledTimes(1);
    await user.click(within(sure).getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/api/v1/absence-reports", { studentId: "st-Alva", date: "2020-03-02", type: "SICK" }));
  });

  it.each([
    ["is listed: it arrived", true],
    ["is not listed: it is said, and nothing is sent again", false],
  ])("reads the list where the answer was lost, and the report %s", async (_case, arrived) => {
    const post = vi.spyOn(api, "post").mockImplementation(async (path: string) => {
      if (path === "/api/v1/search") return HITS as never;
      if (arrived) listed = [report("9", "Alva", "7B", { reportedById: "admin-1" })];
      throw new ApiError(0, "offline", NETWORK_FAILURE);
    });
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    if (arrived) await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved(Alva Ek)"));
    else await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("absenceDesk.lostNotListed"));
    expect(post).toHaveBeenCalledTimes(2);
    expect(api.get).toHaveBeenCalledWith(`/api/v1/absence-reports?date=${today}&studentId=st-Alva`);
  });

  it("changes a guardian's report after asking: the new one first, then the old one off", async () => {
    listed = [report("old", "Alva", "7B")];
    const calls: string[] = [];
    vi.spyOn(api, "post").mockImplementation(async (path: string, body?: unknown) => {
      calls.push(`POST ${path} ${JSON.stringify(body)}`);
      return {} as never;
    });
    vi.spyOn(api, "delete").mockImplementation(async (path: string) => {
      calls.push(`DELETE ${path}`);
      throw new ApiError(500, "boom");
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "absenceDesk.changeFor(Alva Ek)" }));
    const box = await screen.findByRole("dialog");
    await user.selectOptions(within(box).getByRole("combobox", { name: "absenceDesk.part" }), "LATE");
    fireEvent.change(within(box).getByLabelText("guardian.to"), { target: { value: "10:00" } });
    await user.click(within(box).getByRole("button", { name: "common.save" }));
    const sure = await screen.findByRole("dialog", { name: "absenceDesk.sureTitle" });
    expect(sure.textContent).toContain("absenceDesk.guardianNotTold");
    expect(calls).toEqual([]);
    await user.click(within(sure).getByRole("button", { name: "common.save" }));
    // Said as a failure: two reports stand where there should be one.
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("absenceDesk.saved(Alva Ek) absenceDesk.oldRemains"));
    expect(toasts.success).not.toHaveBeenCalled();
    expect(calls).toEqual([
      `POST /api/v1/absence-reports {"studentId":"st-Alva","date":"${today}","startTime":"00:00","endTime":"10:00","type":"SICK"}`,
      "DELETE /api/v1/absence-reports/old",
    ]);
  });

  it("keeps the old report where the new one got no answer, though the old one reads the same", async () => {
    listed = [report("old", "Alva", "7B", { reportedById: "admin-1", reporter: { kind: "SCHOOL", name: "Eva Berg" } })];
    vi.spyOn(api, "post").mockRejectedValue(new ApiError(0, "offline", NETWORK_FAILURE));
    const remove = vi.spyOn(api, "delete").mockResolvedValue({} as never);
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "absenceDesk.changeFor(Alva Ek)" }));
    const box = await screen.findByRole("dialog");
    await user.click(within(box).getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("absenceDesk.lostNotListed"));
    expect(remove).not.toHaveBeenCalled();
  });

  it("says before a guardian's report is removed that the guardian is not told", async () => {
    listed = [report("old", "Alva", "7B")];
    const remove = vi.spyOn(api, "delete").mockResolvedValue({} as never);
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "absenceDesk.removeFor(Alva Ek)" }));
    const sure = await screen.findByRole("dialog");
    expect(sure.textContent).toContain("absenceDesk.guardianNotTold");
    await user.click(within(sure).getByRole("button", { name: "common.delete" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("/api/v1/absence-reports/old"));
  });

  it.each([
    ["a granted leave's day", { kind: "LEAVE" as const, name: null }, "absenceDesk.removeLeaveBody"],
    ["a pupil's own report", { kind: "PUPIL" as const, name: null }, "absenceDesk.pupilNotTold"],
    ["the school's own", { kind: "SCHOOL" as const, name: "Eva Berg" }, "absenceDesk.removeBody"],
  ])("asks about %s in its own words, and names a protected identity", async (_case, reporter, body) => {
    listed = [report("old", "Alva", "7B", { reporter, pupil: { firstName: "Alva", lastName: "Ek", className: "7B", protectedIdentity: true } })];
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "absenceDesk.removeFor(Alva Ek)" }));
    const sure = await screen.findByRole("dialog", { name: "absenceDesk.removeTitle(absenceDesk.protectedName(Alva Ek))" });
    expect(sure.textContent).toContain(body);
  });

  it("puts focus on the report button when the removed row takes its own with it", async () => {
    listed = [report("old", "Alva", "7B")];
    vi.spyOn(api, "delete").mockImplementation(async () => {
      listed = [];
      return {} as never;
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "absenceDesk.removeFor(Alva Ek)" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "common.delete" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "7B" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "absenceDesk.report" })).toHaveFocus());
  });

  it("counts a report that somebody else removed first as removed, and reads the list again", async () => {
    listed = [report("old", "Alva", "7B")];
    vi.spyOn(api, "delete").mockImplementation(async () => {
      listed = [];
      throw new ApiError(404, "gone", "ABSENCE_REPORT_NOT_FOUND");
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "absenceDesk.removeFor(Alva Ek)" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "common.delete" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("absenceDesk.gone"));
    expect(toasts.error).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("region", { name: "7B" })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says after a change that somebody else had been first, and hands focus back to the report button", async () => {
    listed = [report("old", "Alva", "7B", { reporter: { kind: "SCHOOL", name: "Eva Berg" } })];
    vi.spyOn(api, "post").mockImplementation(async () => {
      listed = [report("new", "Bo", "7B")];
      return {} as never;
    });
    vi.spyOn(api, "delete").mockRejectedValue(new ApiError(404, "gone", "ABSENCE_REPORT_NOT_FOUND"));
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "absenceDesk.changeFor(Alva Ek)" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("absenceDesk.saved(Alva Ek) absenceDesk.oldGone"));
    expect(toasts.error).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "absenceDesk.report" })).toHaveFocus());
  });

  it("searches among the pupils, and says of the chosen one what is reported already those days", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue(HITS as never);
    listed = [
      report("1", "Alva", "7B"),
      report("2", "Alva", "7B", { startTime: "13:10:00", endTime: "23:59:00", type: "APPOINTMENT", reporter: { kind: "SCHOOL", name: "Eva Berg" } }),
    ];
    renderPage();
    const { box, save } = await findPupil();
    expect(post).toHaveBeenCalledWith("/api/v1/search", { text: "Alva", only: "PUPILS" });
    expect(await within(box).findByText("absenceDesk.already(absenceDesk.alreadyWholeDay, guardian.typesick, absenceDesk.alreadyByGUARDIAN())")).toBeInTheDocument();
    expect(within(box).getByText("absenceDesk.already(absenceDesk.from(13:10), guardian.typeappointment, absenceDesk.alreadyBySCHOOL(Eva Berg))")).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith(`/api/v1/absence-reports?date=${today}&studentId=st-Alva`);
    // It stops nothing, and Save says for whom.
    expect(save).not.toHaveAttribute("aria-disabled");
    expect(save).toHaveAttribute("aria-describedby", "desk-chosen");
    expect(document.getElementById("desk-chosen")?.textContent).toContain("Alva Ek");
  });

  it("names no report of another day, each with its day where the report is for several", async () => {
    vi.spyOn(api, "post").mockResolvedValue(HITS as never);
    const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    listed = [
      report("before", "Alva", "7B", { date: day(-1), type: "OTHER" }),
      report("within", "Alva", "7B", { date: day(1), type: "APPOINTMENT" }),
      report("after", "Alva", "7B", { date: day(5), type: "OTHER" }),
    ];
    renderPage();
    const { user, box } = await findPupil();
    const until = within(box).getByRole("textbox", { name: "guardian.until" });
    await user.clear(until);
    await user.type(until, day(2));
    await user.tab();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/v1/absence-reports?studentId=st-Alva"));
    const lines = await within(box).findAllByText(/^absenceDesk\.already\(/);
    expect(lines.map((line) => line.textContent)).toEqual([expect.stringMatching(/guardian\.typeappointment/)]);
    // The day is said first: which of the days it is.
    expect(lines[0]!.textContent).not.toMatch(/^absenceDesk\.already\(absenceDesk\./);
  });

  it("does not name the report that is changed as reported already, and says before changing a pupil's own that they are not told", async () => {
    listed = [report("old", "Alva", "7B", { reporter: { kind: "PUPIL", name: null } })];
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "absenceDesk.changeFor(Alva Ek)" }));
    const box = await screen.findByRole("dialog");
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(`/api/v1/absence-reports?date=${today}&studentId=st-Alva`));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(within(box).queryByText(/^absenceDesk\.already\(/)).toBeNull();
    await user.click(within(box).getByRole("button", { name: "common.save" }));
    expect((await screen.findByRole("dialog", { name: "absenceDesk.sureTitle" })).textContent).toContain("absenceDesk.pupilNotTold");
  });

  it("starts each part of the day at its own times", async () => {
    vi.spyOn(api, "post").mockResolvedValue(HITS as never);
    renderPage();
    const { user, box } = await findPupil();
    const part = within(box).getByRole("combobox", { name: "absenceDesk.part" });
    await user.selectOptions(part, "BETWEEN");
    expect(within(box).getByLabelText("guardian.from")).toHaveValue("08:15");
    expect(within(box).getByLabelText("guardian.to")).toHaveValue("09:15");
    await user.selectOptions(part, "LATE");
    expect(within(box).getByLabelText("guardian.to")).toHaveValue("10:00");
  });

  it("keeps the pupil while their report is on its way, and greys Save", async () => {
    let answer: (value: unknown) => void = () => {};
    const post = vi.spyOn(api, "post").mockImplementation((path: string) =>
      path === "/api/v1/search" ? (Promise.resolve(HITS) as never) : (new Promise((resolve) => (answer = resolve)) as never),
    );
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    expect(save).toHaveAttribute("aria-disabled", "true");
    const search = within(box).getByRole("searchbox", { name: "absenceDesk.pupil" });
    expect(search).toHaveAttribute("readonly");
    await user.type(search, "{Enter}");
    await user.click(save);
    expect(post).toHaveBeenCalledTimes(2);
    const reads = vi.mocked(api.get).mock.calls.filter(([path]) => path === `/api/v1/absence-reports?date=${today}`).length;
    answer({});
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved(Alva Ek)"));
    expect(search).not.toHaveAttribute("readonly");
    // The day's list is read again, so that the new report stands in it.
    await waitFor(() => expect(vi.mocked(api.get).mock.calls.filter(([path]) => path === `/api/v1/absence-reports?date=${today}`).length).toBeGreaterThan(reads));
  });

  it("says in a toast what came of a report whose box was closed while it was on its way", async () => {
    let answer: (value: unknown) => void = () => {};
    vi.spyOn(api, "post").mockImplementation((path: string) =>
      path === "/api/v1/search" ? (Promise.resolve(HITS) as never) : (new Promise((resolve) => (answer = resolve)) as never),
    );
    renderPage();
    const { user, save } = await findPupil();
    await user.click(save);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    answer({ registeredAbsent: 1 });
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("absenceDesk.saved(Alva Ek) absenceDesk.registeredAbsent(1)"));
  });

  it("names a protected identity in the line after the save", async () => {
    vi.spyOn(api, "post").mockImplementation(
      async (path: string) => (path === "/api/v1/search" ? { ...HITS, people: [{ ...HITS.people[0]!, protectedIdentity: true }] } : {}) as never,
    );
    renderPage();
    const { user, box, save } = await findPupil();
    await user.click(save);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.saved(absenceDesk.protectedName(Alva Ek))"));
  });

  it("says why times that do not hold together cannot be saved", async () => {
    vi.spyOn(api, "post").mockResolvedValue(HITS as never);
    renderPage();
    const { user, box, save } = await findPupil();
    await user.selectOptions(within(box).getByRole("combobox", { name: "absenceDesk.part" }), "BETWEEN");
    fireEvent.change(within(box).getByLabelText("guardian.from"), { target: { value: "11:00" } });
    fireEvent.change(within(box).getByLabelText("guardian.to"), { target: { value: "09:00" } });
    expect(within(box).getByText("absenceDesk.timesWrong")).toBeInTheDocument();
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveAttribute("aria-describedby", "desk-chosen desk-times");
    fireEvent.change(within(box).getByLabelText("guardian.to"), { target: { value: "" } });
    expect(within(box).getByText("absenceDesk.timesMissing")).toBeInTheDocument();
  });

  it("counts at least where the list is as long as it may be, and no number where it could not be read again", async () => {
    listed = Array.from({ length: 1000 }, (_, n) => report(`r-${n}`, `E${n}`, "7B"));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AbsenceReportsPage />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("absenceDesk.countAtLeast(1000|"), { timeout: 10_000 });
    expect(screen.getByRole("status").textContent).toContain("absenceDesk.capped(1000)");
    vi.mocked(api.get).mockRejectedValue(new ApiError(500, "boom"));
    await client.refetchQueries();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(""));
    expect(screen.getByText("absenceDesk.failed")).toBeInTheDocument();
  }, 30_000);
});
