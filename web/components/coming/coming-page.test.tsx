import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { ApiError, api } from "@/lib/api";
import type { ComingItem, ComingList } from "@/lib/coming";
import { ComingPage } from "./coming-page";

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => {};

/**
 * Kommande: the gateway's list by week, what may be changed is its `mayEdit` and what may be removed its `mayRemove`, and the form sends what was typed. The week's warning is
 * asked while the form is filled in and stops nothing.
 */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});
const get = api.get as unknown as Mock;
const post = api.post as unknown as Mock;
const put = api.put as unknown as Mock;
const remove = api.delete as unknown as Mock;
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const school = vi.hoisted(() => ({ timezone: "Europe/Stockholm" }));
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ school, profile: null }), useReadOnly: () => false }));
vi.mock("@/lib/queries", () => {
  const year = { id: "y-now", isActive: true, startDate: "2026-08-17", endDate: "2027-06-11" };
  return {
    useActiveYear: () => ({ activeYear: year, data: [year] }),
    useGroups: () => ({ data: [{ id: "g-7a", name: "7A", kind: "CLASS", academicYearId: "y-now" }] }),
    useSubjects: () => ({ data: [{ id: "s-ma", name: "Matematik" }] }),
  };
});

const item = (over: Partial<ComingItem> = {}): ComingItem => ({
  type: "EXAM",
  id: "t-1",
  date: "2026-10-22",
  groupIds: ["g-7a"],
  groups: ["7A"],
  subjectId: "s-ma",
  subject: "Matematik",
  subjectColor: null,
  title: "Bråk",
  details: "Kapitel 4",
  start: null,
  end: null,
  cancelled: false,
  mayEdit: true,
  mayRemove: false,
  writtenBy: "Anna Lind",
  updatedAt: "2026-10-01T08:00:00.000Z",
  ...over,
});

const LIST: ComingList = {
  today: "2026-10-20",
  from: "2026-10-20",
  to: "2026-11-16",
  weeklyLimit: 3,
  items: [
    item(),
    item({ type: "HOMEWORK", id: "l-1", date: "2026-10-27", title: null, details: "Uppgift 4.1", mayEdit: false, updatedAt: null }),
    item({ type: "PLANNED_EXAM", id: "e-1", date: "2026-10-28", title: "Delprov", details: null, start: "08:30", end: "10:00", mayEdit: false, writtenBy: null, updatedAt: null }),
  ],
};

function renderPage(audience: "teacher" | "admin" = "teacher") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <ComingPage audience={audience} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** The row's button, whose name ends with the day. */
const CHANGE = /^Ändra Bråk, 7A, /;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-20T08:00:00.000Z"));
  school.timezone = "Europe/Stockholm";
  get.mockImplementation((path: string) =>
    Promise.resolve(path.startsWith("/api/v1/coming/warning") ? { warning: null, noLesson: false, plannedExams: [] } : LIST),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the Kommande page", () => {
  it("lists by week, and offers a change only where the gateway says the reader may", async () => {
    renderPage();
    const first = await screen.findByRole("region", { name: "Vecka 43" });
    expect(get).toHaveBeenCalledWith("/api/v1/coming");
    expect(within(first).getByText("Bråk")).toBeInTheDocument();
    // The day is part of the name: two tasks of the same title and group are told apart.
    expect(within(first).getByRole("button", { name: /^Ändra Bråk, 7A, tors 22 okt/ })).toBeInTheDocument();
    const second = screen.getByRole("region", { name: "Vecka 44" });
    expect(within(second).getByText("Uppgift 4.1")).toBeInTheDocument();
    expect(within(second).getByText("08:30–10:00")).toBeInTheDocument();
    expect(within(second).queryByRole("button")).not.toBeInTheDocument();
  });

  it("narrows to what the teacher can change", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("checkbox", { name: "Bara det jag kan ändra" }));
    expect(screen.getByText("Bråk")).toBeInTheDocument();
    expect(screen.queryByText("Uppgift 4.1")).not.toBeInTheDocument();
  });

  it("has no such box for the administrator", async () => {
    renderPage("admin");
    await screen.findByRole("region", { name: "Vecka 43" });
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("asks for four weeks more", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Visa fyra veckor till" }));
    expect(get).toHaveBeenCalledWith("/api/v1/coming?from=2026-10-20&to=2026-12-14");
  });

  it("sends a new hand-in with what was chosen and typed, and says nothing is missing until it is tried", async () => {
    post.mockResolvedValue({ task: {}, warning: null, noLesson: false, plannedExams: [] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Lägg in" }));
    const dialog = await screen.findByRole("dialog", { name: "Lägg in prov eller inlämning" });
    expect(within(dialog).queryByText("Skriv en rubrik")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Lägg in" }));
    expect(within(dialog).getByText("Skriv en rubrik")).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "Klass eller grupp" }), "g-7a");
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "Ämne" }), "s-ma");
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "Slag" }), "HAND_IN");
    await user.type(within(dialog).getByRole("textbox", { name: "Datum" }), "2026-10-29");
    await user.type(within(dialog).getByRole("textbox", { name: "Rubrik" }), "  Rapport ");
    await user.click(within(dialog).getByRole("button", { name: "Lägg in" }));
    expect(post).toHaveBeenCalledWith("/api/v1/coming/tasks", {
      kind: "HAND_IN",
      title: "Rapport",
      details: null,
      dueDate: "2026-10-29",
      groupId: "g-7a",
      subjectId: "s-ma",
    });
    expect(toast.success).toHaveBeenCalledWith("Inlagt");
  });

  it("shows the week's warning in the form, without names, and still saves", async () => {
    get.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith("/api/v1/coming/warning")
          ? {
              warning: {
                limit: 1,
                week: { from: "2026-10-19", to: "2026-10-25", isoWeek: "2026-W43" },
                pupils: 5,
                most: 2,
                items: [{ date: "2026-10-22", kind: "EXAM", subject: "Matematik", group: "7A", title: "Bråk" }],
              },
              noLesson: true,
              plannedExams: [{ name: "Matteprov", start: "08:00", end: "09:00" }],
            }
          : LIST,
      ),
    );
    put.mockResolvedValue({ task: {}, warning: null, noLesson: false, plannedExams: [] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    const dialog = await screen.findByRole("dialog", { name: "Ändra prov eller inlämning" });
    expect(await within(dialog).findByText("5 elever får upp till 2 prov eller inlämningar vecka 43")).toBeInTheDocument();
    expect(within(dialog).getByText("Gruppen har ingen lektion i ämnet den dagen. Det går ändå att lägga in.")).toBeInTheDocument();
    expect(within(dialog).getByText(/^Schemat har redan ett prov för gruppen i ämnet den dagen: Matteprov 08:00–09:00\./)).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("/api/v1/coming/warning?groupId=g-7a&subjectId=s-ma&date=2026-10-22&taskId=t-1");
    await user.click(within(dialog).getByRole("button", { name: "Spara" }));
    expect(put).toHaveBeenCalledWith("/api/v1/coming/tasks/t-1", {
      kind: "EXAM",
      title: "Bråk",
      details: "Kapitel 4",
      dueDate: "2026-10-22",
      cancelled: false,
      basis: "2026-10-01T08:00:00.000Z",
    });
  });

  it("says in the form, before it is saved, that the group and subject are not the reader's", async () => {
    get.mockImplementation((path: string) =>
      Promise.resolve(path.startsWith("/api/v1/coming/warning") ? { warning: null, noLesson: false, plannedExams: [], mayWrite: false } : LIST),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    expect(await within(await screen.findByRole("dialog")).findByText(/^Du kan inte lägga in det här för gruppen i ämnet\./)).toBeInTheDocument();
  });

  it("calls a task off after its first day, and offers no removal", async () => {
    put.mockResolvedValue({ task: {}, warning: null, noLesson: false, plannedExams: [] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Ta bort" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Markera som utgången" }));
    expect(put).toHaveBeenCalledWith("/api/v1/coming/tasks/t-1", expect.objectContaining({ cancelled: true }));
    expect(toast.success).toHaveBeenCalledWith("Markerad som utgången");
  });

  it("removes a task made today, after asking", async () => {
    get.mockResolvedValue({ ...LIST, items: [item({ mayRemove: true })] });
    remove.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ta bort" }));
    const confirm = await screen.findByRole("dialog", { name: "Ta bort uppgiften?" });
    expect(remove).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Ta bort" }));
    expect(remove).toHaveBeenCalledWith("/api/v1/coming/tasks/t-1");
    expect(toast.success).toHaveBeenCalledWith("Borttaget");
  });

  it("meets a change someone else made with a notice, and overwrites nothing", async () => {
    put.mockRejectedValue(new ApiError(409, "…", "COMING_TASK_STALE"));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Spara" }));
    expect(await within(dialog).findByText("Någon annan har ändrat uppgiften sedan du öppnade den")).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("offers a new task behind drift, which a reader does not have", async () => {
    renderPage();
    expect(await screen.findByRole("button", { name: "Lägg in" })).toHaveAttribute("data-writes", "DRIFT");
  });

  it("says a lone pupil's count without up to", async () => {
    get.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith("/api/v1/coming/warning")
          ? { warning: { limit: 1, week: { from: "2026-10-19", to: "2026-10-25", isoWeek: "2026-W43" }, pupils: 1, most: 3, items: [] }, noLesson: false, plannedExams: [] }
          : LIST,
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    expect(await within(await screen.findByRole("dialog")).findByText("1 elev får 3 prov eller inlämningar vecka 43")).toBeInTheDocument();
  });

  it("takes no day before the school's today for a new task, typed or not", async () => {
    // Noon in Sweden is already the 21st in Auckland.
    school.timezone = "Pacific/Auckland";
    vi.setSystemTime(new Date("2026-10-20T12:00:00.000Z"));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Lägg in" }));
    const dialog = await screen.findByRole("dialog");
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "Klass eller grupp" }), "g-7a");
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "Ämne" }), "s-ma");
    await user.type(within(dialog).getByRole("textbox", { name: "Rubrik" }), "Glosor");
    await user.type(within(dialog).getByRole("textbox", { name: "Datum" }), "2026-10-20");
    expect(within(dialog).getByText("Datumet kan inte vara före i dag.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Lägg in" }));
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps a past task's own day: it can still be renamed", async () => {
    vi.setSystemTime(new Date("2026-11-02T08:00:00.000Z"));
    put.mockResolvedValue({ task: {}, warning: null, noLesson: false, plannedExams: [] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Rubrik" }), " 2");
    expect(within(dialog).queryByText("Datumet kan inte vara före i dag.")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Spara" }));
    expect(put).toHaveBeenCalledWith("/api/v1/coming/tasks/t-1", expect.objectContaining({ title: "Bråk 2", dueDate: "2026-10-22" }));
  });

  it("says on the button that calling a task off also saves what was changed", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Markera som utgången" })).toBeInTheDocument();
    await user.type(within(dialog).getByRole("textbox", { name: "Rubrik" }), " 2");
    expect(within(dialog).getByRole("button", { name: "Spara och markera som utgången" })).toBeInTheDocument();
  });

  it("warns about the week also while a task is called off, before it is put back", async () => {
    get.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith("/api/v1/coming/warning")
          ? { warning: { limit: 1, week: { from: "2026-10-19", to: "2026-10-25", isoWeek: "2026-W43" }, pupils: 4, most: 2, items: [] }, noLesson: false, plannedExams: [] }
          : { ...LIST, items: [item({ cancelled: true })] },
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Ta tillbaka" })).toBeInTheDocument();
    expect(await within(dialog).findByText("4 elever får upp till 2 prov eller inlämningar vecka 43")).toBeInTheDocument();
  });

  it("tells the writer of an overtaken change to copy it first, in a region that was there before", async () => {
    put.mockRejectedValue(new ApiError(409, "…", "COMING_TASK_STALE"));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    const dialog = await screen.findByRole("dialog");
    const regions = within(dialog).getAllByRole("status");
    await user.click(within(dialog).getByRole("button", { name: "Spara" }));
    const hint = await within(dialog).findByText("Kopiera det du har skrivit, stäng sedan och öppna uppgiften igen. Så skrivs inget över.");
    expect(regions.some((region) => region.contains(hint))).toBe(true);
  });

  it("closes a saved task only when the list is read again, so that it is opened on what stands", async () => {
    put.mockResolvedValue({ task: {}, warning: null, noLesson: false, plannedExams: [] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: CHANGE }));
    const dialog = await screen.findByRole("dialog");
    let answer: (list: ComingList) => void = () => {};
    get.mockImplementation((path: string) =>
      path.startsWith("/api/v1/coming/warning")
        ? Promise.resolve({ warning: null, noLesson: false, plannedExams: [] })
        : new Promise<ComingList>((resolve) => {
            answer = resolve;
          }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Spara" }));
    await vi.waitFor(() => expect(put).toHaveBeenCalled());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    answer(LIST);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("Sparat");
  });
});
