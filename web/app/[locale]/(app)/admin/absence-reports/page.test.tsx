import { render, screen, waitFor, within } from "@testing-library/react";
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
  (path.startsWith(SIBLINGS) ? (families[path.slice(SIBLINGS.length)] ?? { ofAge: false, siblings: [] }) : listed) as never;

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
      "Dan Ekguardian.fullDayguardian.typeSICKabsenceDesk.byLEAVE",
    ]);
    // A granted leave is the leave decision's to take back.
    expect(within(rows[1]!).queryByRole("button")).toBeNull();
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

  it("suggests the siblings after a save, with the same day, times and type and without the note", async () => {
    const bo = { id: "st-Bo", firstName: "Bo", lastName: "Ek", className: "3B" };
    const ida = { id: "st-Ida", firstName: "Ida", lastName: "Ek", className: null };
    families = { "st-Alva": { ofAge: false, siblings: [bo, ida] }, "st-Bo": { ofAge: false, siblings: [{ id: "st-Alva", firstName: "Alva", lastName: "Ek", className: "7B" }] } };
    const post = vi.spyOn(api, "post").mockImplementation(async (path: string, body?: unknown) => {
      if (path !== "/api/v1/search") return {} as never;
      return ((body as { text: string }).text === "Zed" ? { ...HITS, people: [] } : HITS) as never;
    });
    renderPage();
    const { user, box, save } = await findPupil();
    await user.selectOptions(within(box).getByRole("combobox", { name: "guardian.absenceType" }), "APPOINTMENT");
    await user.selectOptions(within(box).getByRole("combobox", { name: "absenceDesk.part" }), "LATE");
    await user.type(within(box).getByRole("textbox", { name: /guardian\.note/ }), "Tandläkare");
    await user.click(save);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.sameGuardian(Bo Ek, 3B; Ida Ek, absenceDesk.noClass)"));

    await user.click(within(box).getByRole("button", { name: "absenceDesk.reportAlso(Bo Ek)" }));
    expect(within(box).queryByRole("button", { name: /absenceDesk\.reportAlso/ })).toBeNull();
    await waitFor(() => expect(save).toHaveFocus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/api/v1/absence-reports", { studentId: "st-Bo", date: today, startTime: "00:00", endTime: "10:00", type: "APPOINTMENT" }));
    // Ida is no sibling of Bo's and is still offered; Alva, who is, is already reported.
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("absenceDesk.sameGuardian(Ida Ek, absenceDesk.noClass)"));
    expect(within(box).getAllByRole("button", { name: /absenceDesk\.reportAlso/ })).toHaveLength(1);

    // A new call starts over, also where it finds nobody.
    await user.type(within(box).getByRole("searchbox", { name: "absenceDesk.pupil" }), "Zed{Enter}");
    expect(await within(box).findByText("absenceDesk.noPupil")).toBeInTheDocument();
    expect(within(box).queryByRole("button", { name: /absenceDesk\.reportAlso/ })).toBeNull();
    expect(within(box).getByRole("status").textContent).not.toContain("absenceDesk.sameGuardian");
  });

  it("says that a chosen pupil is of age", async () => {
    families = { "st-Alva": { ofAge: true, siblings: [] } };
    vi.spyOn(api, "post").mockResolvedValue(HITS as never);
    renderPage();
    const { box } = await findPupil();
    expect(await within(box).findByText("absenceDesk.ofAge")).toBeInTheDocument();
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
    await user.click(within(box).getByRole("button", { name: "common.save" }));
    const sure = await screen.findByRole("dialog", { name: "absenceDesk.sureTitle" });
    expect(sure.textContent).toContain("absenceDesk.guardianNotTold");
    expect(calls).toEqual([]);
    await user.click(within(sure).getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("absenceDesk.saved(Alva Ek) absenceDesk.oldRemains"));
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
    await user.type(within(box).getByRole("textbox", { name: /guardian\.note/ }), "Feber");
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
});
