import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { PupilOnboarding, RemainingRow } from "@/lib/pupil-onboarding";
import sv from "@/messages/sv.json";
import PupilPage from "./page";

/*
 * Ny elev: the real page over a gateway held in memory. The rows of Kvar att göra are the gateway's (src/users/
 * pupil-onboarding.spec.ts holds when each is there); what the page owes them is tested here, per row and per profile: the
 * way to where it is done or who does it, and that it goes when somebody else has done it.
 */

const state = vi.hoisted(() => ({
  profile: undefined as string | undefined,
  /** What GET /api/v1/pupil-onboarding answers; null is a 404. */
  onboarding: null as unknown,
  /** What it answers when a läsår is named: a year with no entry is a 404. */
  byYear: {} as Record<string, unknown>,
  register: [] as unknown[],
}));

const { get, post, put, patch, del } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/api")>();
  return { ...real, api: { ...real.api, get, post, put, patch, delete: del } };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({ profile: state.profile === undefined ? {} : { adminProfile: state.profile }, school: { timezone: "Europe/Stockholm" } }),
}));

const GROUPS = [
  { id: "g-7a", academicYearId: "year-1", name: "7A", kind: "CLASS", halfOfId: null },
  { id: "g-7a-a", academicYearId: "year-1", name: "7A halva A", kind: "TEACHING_GROUP", halfOfId: "g-7a" },
  { id: "g-7a-b", academicYearId: "year-1", name: "7A halva B", kind: "TEACHING_GROUP", halfOfId: "g-7a" },
  { id: "g-sp", academicYearId: "year-1", name: "Spanska 7", kind: "TEACHING_GROUP", halfOfId: null },
  { id: "g-fr", academicYearId: "year-1", name: "Franska 7", kind: "TEACHING_GROUP", halfOfId: null },
  { id: "g-ma", academicYearId: "year-1", name: "Ma71", kind: "TEACHING_GROUP", halfOfId: null },
  { id: "g-next", academicYearId: "year-2", name: "8A", kind: "CLASS", halfOfId: null },
];

vi.mock("@/lib/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/queries")>()),
  useGroups: () => ({ data: GROUPS }),
  useAcademicYears: () => ({
    data: [
      { id: "year-1", name: "2026/2027", isActive: true, startDate: "2026-08-17", endDate: "2100-06-11", predecessorId: null },
      { id: "year-2", name: "2027/2028", isActive: false, startDate: "2027-08-16", predecessorId: "year-1" },
    ],
  }),
}));

const ID = "d0000000-0000-4000-8000-000000000001";

const EVERY_ROW: RemainingRow[] = [
  { code: "NO_CLASS", area: "PERSONAL" },
  { code: "NO_GUARDIAN", area: "PERSONAL", ended: false },
  { code: "NO_HALF", area: "PLANERING", groups: ["7A halva A", "7A halva B"] },
  { code: "PARALLEL_GROUP", area: "PLANERING", key: "block:b1", groups: ["Franska 7", "Spanska 7"] },
  { code: "PUPIL_NOT_INVITED", area: "PERSONAL" },
  { code: "GUARDIAN_NOT_INVITED", area: "PERSONAL", guardianId: "gu-1", name: "Gun Ek" },
  { code: "CONSENT_NOT_ASKED", area: "DRIFT", listId: "l-1", title: "Fotografering" },
];

/** Each row in words, and who does it. */
const ROWS: [string, "PERSONAL" | "PLANERING" | "DRIFT"][] = [
  ["Eleven har ingen klass", "PERSONAL"],
  ["Ingen vårdnadshavare är kopplad", "PERSONAL"],
  ["Ingen halva är vald (7A halva A och 7A halva B)", "PLANERING"],
  ["Klassen är delad i Franska 7 och Spanska 7. Hen går inte i någon av dem", "PLANERING"],
  ["Eleven är inte inbjuden", "PERSONAL"],
  ["Gun Ek är inte inbjuden", "PERSONAL"],
  ["Inget svar och ingen förfrågan om samtycket Fotografering", "DRIFT"],
];

const WRITES: Record<string, string[]> = {
  REKTOR: ["PERSONAL", "PLANERING", "DRIFT"],
  EXPEDITION: ["PERSONAL", "DRIFT"],
  SCHEMALAGGARE: ["PLANERING", "DRIFT"],
  LASARE: [],
};

function pupilOf(over: Partial<PupilOnboarding> = {}): PupilOnboarding {
  return {
    pupil: { id: ID, firstName: "Elsa", lastName: "Ek", email: "elsa@example.com", phone: null, isActive: true, invitedAt: null, adultFrom: null, ofAge: null },
    placement: { classId: "g-7a", className: "7A", academicYearId: "year-1", academicYearName: "2026/2027", isActive: true, starts: null },
    year: { id: "year-1", name: "2026/2027", isActive: true },
    years: [{ id: "year-1", name: "2026/2027", isActive: true }],
    yearClass: { id: "g-7a", name: "7A" },
    classListsRefused: false,
    guardians: [{ linkId: "link-1", guardianId: "gu-1", firstName: "Gun", lastName: "Ek", email: "gun@example.com", phone: null, invitedAt: null, isActive: true }],
    halves: [
      { id: "g-7a-a", name: "7A halva A" },
      { id: "g-7a-b", name: "7A halva B" },
    ],
    halfId: null,
    groups: [{ id: "g-ma", name: "Ma71" }],
    divisions: [{ key: "block:b1", groups: [{ id: "g-fr", name: "Franska 7" }, { id: "g-sp", name: "Spanska 7" }], member: false, asked: true }],
    consents: [{ listId: "l-1", title: "Fotografering" }],
    remaining: EVERY_ROW,
    ...over,
  };
}

const guardian = (id: string, firstName: string, email: string | null, role = "GUARDIAN") => ({ id, role, firstName, lastName: "Berg", email, isActive: true });

beforeEach(() => {
  state.profile = "REKTOR";
  state.onboarding = pupilOf();
  state.byYear = {};
  state.register = [guardian("gu-2", "Bo", "bo@example.com"), guardian("t-1", "Tor", "tor@example.com", "TEACHER")];
  vi.clearAllMocks();
  get.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/pupil-onboarding/")) {
      const year = new URL(path, "http://gateway").searchParams.get("academicYearId");
      const answer = year === null ? state.onboarding : (state.byYear[year] ?? null);
      if (answer === null) throw new ApiError(404, "Det finns ingen sådan elev.");
      return structuredClone(answer);
    }
    if (path.startsWith("/api/v1/person-protections/")) return { userId: ID, sources: [], linked: false, events: [] };
    if (path === "/api/v1/users") return structuredClone(state.register);
    // Elevens dag (components/onboarding/day-section.test.tsx): an empty day here.
    if (path.startsWith("/api/v1/attendance/pupils/")) return { lessons: [] };
    if (path.startsWith("/api/v1/family/schedule?")) return { week: { from: "", to: "", isoWeek: "" }, timezone: "Europe/Stockholm", lessons: [] };
    if (path.startsWith("/api/v1/absence-reports?")) return [];
    throw new Error(`no such read: ${path}`);
  });
  post.mockResolvedValue({ id: "new-1", emailSent: true });
  put.mockResolvedValue({ member: true });
  patch.mockResolvedValue({});
  del.mockResolvedValue({ member: false });
});

function open(address = `/sv/admin/people/pupil?id=${ID}`) {
  window.history.pushState({}, "", address);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <QueryClientProvider client={client}>
        <PupilPage />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const region = (name: string | RegExp) => screen.getByRole("region", { name });
const GROUPS_REGION = /^Halva och grupper/;
const loaded = () => screen.findByRole("region", { name: "Kvar att göra" });
const readsOf = (prefix: string) => get.mock.calls.filter(([path]) => String(path).startsWith(prefix)).length;

describe("Kvar att göra, per row and per profile", () => {
  it.each(Object.keys(WRITES))("gives %s the way to what they do, and says who does the rest", async (profile) => {
    state.profile = profile;
    open();
    const remaining = await loaded();
    const items = within(remaining).getAllByRole("listitem");
    expect(items).toHaveLength(ROWS.length);
    ROWS.forEach(([words, area], index) => {
      const item = within(items[index]!);
      expect(item.getByText(words)).toBeInTheDocument();
      const way = item.queryByRole(area === "DRIFT" ? "link" : "button");
      if (WRITES[profile]!.includes(area)) {
        expect(way).toBeInTheDocument();
        expect(item.queryByText(/^Det gör /)).toBeNull();
      } else {
        expect(way).toBeNull();
        expect(item.getByText(/^Det gör /)).toBeInTheDocument();
      }
    });
  });

  it("names the writers of an area somebody does not write", async () => {
    state.profile = "EXPEDITION";
    state.onboarding = pupilOf({ remaining: [EVERY_ROW[2]!] });
    open();
    expect(within(await loaded()).getByText("Det gör rektor, en fullständig administratör eller en schemaläggare")).toBeInTheDocument();
  });

  it("goes to the section a row is done in, with the focus", async () => {
    open();
    const remaining = await loaded();
    await userEvent.click(within(remaining).getByRole("button", { name: "Gå dit: Ingen vårdnadshavare är kopplad" }));
    expect(region("Vårdnadshavare")).toHaveFocus();
  });

  it("drops a row somebody else has done when the page is looked at again, and says so", async () => {
    open();
    await loaded();
    state.onboarding = pupilOf({ remaining: EVERY_ROW.filter((row) => row.code !== "NO_GUARDIAN") });
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(within(region("Kvar att göra")).queryByText("Ingen vårdnadshavare är kopplad", { selector: "li span" })).toBeNull());
    expect(within(region("Kvar att göra")).getByRole("status")).toHaveTextContent("Klart: Ingen vårdnadshavare är kopplad. 6 saker kvar");
  });

  it("says there is nothing left", async () => {
    state.onboarding = pupilOf({ remaining: [] });
    open();
    expect(within(await loaded()).getByText("Inget kvar att göra för Elsa.")).toBeInTheDocument();
  });
});

describe("the sections, per profile", () => {
  const WRITE_BUTTONS = {
    PERSONAL: ["Spara uppgifter", "Ny vårdnadshavare", "Koppla bort Gun Ek", "Skicka inbjudan till Elsa Ek"],
    PLANERING: ["Spara halva", "Ta ur Ma71", "Lägg i Franska 7"],
  };

  it.each(Object.keys(WRITES))("offers %s the buttons of their own areas and shows the rest as text", async (profile) => {
    state.profile = profile;
    open();
    await loaded();
    for (const [area, names] of Object.entries(WRITE_BUTTONS)) {
      for (const name of names) {
        const button = screen.queryByRole("button", { name });
        if (WRITES[profile]!.includes(area)) expect(button, `${profile}: ${name}`).toBeInTheDocument();
        else expect(button, `${profile}: ${name}`).toBeNull();
      }
    }
    // What is not theirs is still read.
    expect(within(region("Vårdnadshavare")).getByText(/gun@example\.com/)).toBeInTheDocument();
    expect(within(region(GROUPS_REGION)).getByText("Ma71")).toBeInTheDocument();
    if (!WRITES[profile]!.includes("PERSONAL")) {
      expect(within(region("Uppgifter och klass")).getByText("elsa@example.com")).toBeInTheDocument();
      expect(within(region("Uppgifter och klass")).getByText(/^Det ändrar rektor, en fullständig administratör eller expeditionen\.$/)).toBeInTheDocument();
      expect(within(region("Inbjudan")).getByText(/^Inbjudan skickar /)).toBeInTheDocument();
    }
    if (!WRITES[profile]!.includes("PLANERING")) {
      expect(within(region(GROUPS_REGION)).getByText(/^Det ändrar rektor, en fullständig administratör eller en schemaläggare\.$/)).toBeInTheDocument();
      expect(screen.queryByRole("radio")).toBeNull();
    }
  });
});

describe("a new pupil", () => {
  it("is made with no invitation, and the page goes on with that pupil and what is left", async () => {
    open("/sv/admin/people/pupil");
    await userEvent.type(await screen.findByLabelText("Förnamn"), "Elsa");
    await userEvent.type(screen.getByLabelText("Efternamn"), "Ek");
    state.onboarding = pupilOf();
    await userEvent.click(screen.getByRole("button", { name: "Lägg upp eleven" }));

    await loaded();
    expect(post).toHaveBeenCalledWith("/api/v1/users", {
      role: "STUDENT",
      firstName: "Elsa",
      lastName: "Ek",
      email: null,
      phone: null,
      studentGroupId: null,
      sendInvitation: false,
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("?id=new-1");
    await waitFor(() => expect(region("Kvar att göra")).toHaveFocus());
  });

  it("is not offered to somebody who does not add people, who is told who does", async () => {
    state.profile = "SCHEMALAGGARE";
    open("/sv/admin/people/pupil");
    expect(await screen.findByText("Nya elever läggs upp av rektor, en fullständig administratör eller expeditionen.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Lägg upp eleven" })).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });
});

describe("a first day ahead", () => {
  const day = () => screen.getByRole("textbox", { name: /^Startdag/ });

  it("makes a new pupil in no class and plans the start in the class chosen", async () => {
    open("/sv/admin/people/pupil");
    await userEvent.type(await screen.findByLabelText("Förnamn"), "Elsa");
    await userEvent.type(screen.getByLabelText("Efternamn"), "Ek");
    expect(screen.queryByRole("radio", { name: "Ett datum" })).toBeNull();
    await userEvent.click(screen.getByRole("combobox", { name: /^Klass/ }));
    await userEvent.click(await screen.findByRole("option", { name: "7A" }));
    await userEvent.click(screen.getByRole("radio", { name: "Ett datum" }));
    const create = screen.getByRole("button", { name: "Lägg upp eleven" });
    expect(create).toBeDisabled();
    await userEvent.type(day(), "2099-03-15");
    // The button's words follow the choice.
    expect(create).toHaveAccessibleName("Lägg upp eleven och planera starten");
    state.onboarding = pupilOf({ placement: null, start: { date: "2099-03-15", classId: "g-7a", className: "7A" } });
    await userEvent.click(create);

    await loaded();
    expect(post).toHaveBeenCalledWith("/api/v1/users", expect.objectContaining({ studentGroupId: null }));
    expect(put).toHaveBeenCalledWith("/api/v1/users/new-1/changes", { kind: "START", date: "2099-03-15", studentGroupId: "g-7a" });
    expect(window.location.search).toBe("?id=new-1");
  });

  it("says the planned start, and that a class chosen to hold at once takes it away", async () => {
    state.onboarding = pupilOf({ placement: null, start: { date: "2099-03-15", classId: "g-7a", className: "7A" } });
    open();
    await loaded();
    expect(screen.getByText("Börjar i 7A den 15 mars 2099.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("combobox", { name: /^Klass/ }));
    await userEvent.click(await screen.findByRole("option", { name: "7A" }));
    expect(screen.getByRole("radio", { name: "Direkt" })).toBeChecked();
    expect(screen.getByText(/^Den planerade starten i 7A den .+ tas bort\.$/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Spara uppgifter" }));
    await waitFor(() => expect(patch.mock.calls).toEqual([[`/api/v1/users/${ID}`, { studentGroupId: "g-7a" }]]));
    expect(put).not.toHaveBeenCalled();
  });

  it("says of a first day that has passed that the pupil should have started", async () => {
    state.onboarding = pupilOf({ placement: null, start: { date: "2020-03-16", classId: "g-7a", className: "7A", overdue: true } });
    open();
    await loaded();
    expect(screen.getByText("Skulle ha börjat i 7A den 16 mars 2020.")).toBeInTheDocument();
  });

  it("refuses a typed day that has passed before the pupil is made", async () => {
    open("/sv/admin/people/pupil");
    await userEvent.type(await screen.findByLabelText("Förnamn"), "Elsa");
    await userEvent.type(screen.getByLabelText("Efternamn"), "Ek");
    await userEvent.click(screen.getByRole("combobox", { name: /^Klass/ }));
    await userEvent.click(await screen.findByRole("option", { name: "7A" }));
    await userEvent.click(screen.getByRole("radio", { name: "Ett datum" }));
    await userEvent.type(day(), "2020-03-15");
    expect(screen.getByText("Välj en dag från i morgon till och med läsårets sista dag.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lägg upp eleven och planera starten" })).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
  });

  it("offers no teaching group before the first day", async () => {
    state.onboarding = pupilOf({ placement: null, start: { date: "2099-03-15", classId: "g-7a", className: "7A" }, halves: [], groups: [], divisions: [] });
    open();
    await loaded();
    const groups = within(region(GROUPS_REGION));
    expect(groups.getByText("Undervisningsgrupper väljs från startdagen.")).toBeInTheDocument();
    expect(groups.queryByText("Eleven går inte i någon undervisningsgrupp.")).toBeNull();
    expect(groups.queryByRole("combobox")).toBeNull();
  });

  it("offers teaching groups again once the first day has passed unmade", async () => {
    state.onboarding = pupilOf({ placement: null, start: { date: "2020-03-16", classId: "g-7a", className: "7A", overdue: true }, halves: [], groups: [], divisions: [] });
    open();
    await loaded();
    const groups = within(region(GROUPS_REGION));
    expect(groups.queryByText("Undervisningsgrupper väljs från startdagen.")).toBeNull();
    expect(groups.getByText("Eleven går inte i någon undervisningsgrupp.")).toBeInTheDocument();
    expect(groups.getByRole("combobox")).toBeInTheDocument();
  });

  it("offers no first day for a class of the next läsår", async () => {
    state.onboarding = pupilOf({ placement: null });
    open();
    await loaded();
    await userEvent.click(screen.getByRole("combobox", { name: /^Klass/ }));
    await userEvent.click(await screen.findByRole("option", { name: /8A/ }));
    expect(screen.queryByRole("radio", { name: "Ett datum" })).toBeNull();
  });

  it("lists a group the register has put somebody in before their first day, with the way out of it", async () => {
    state.onboarding = pupilOf({ placement: null, start: { date: "2099-03-15", classId: "g-7a", className: "7A" }, halves: [], divisions: [] });
    open();
    await loaded();
    expect(within(region(GROUPS_REGION)).getByRole("button", { name: "Ta ur Ma71" })).toBeInTheDocument();
  });

  it("plans the start of a pupil in no class without changing the class now", async () => {
    state.onboarding = pupilOf({ placement: null });
    open();
    await loaded();
    await userEvent.click(screen.getByRole("combobox", { name: /^Klass/ }));
    await userEvent.click(await screen.findByRole("option", { name: "7A" }));
    await userEvent.click(screen.getByRole("radio", { name: "Ett datum" }));
    await userEvent.type(day(), "2099-03-15");
    await userEvent.click(screen.getByRole("button", { name: "Spara och planera starten" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith(`/api/v1/users/${ID}/changes`, { kind: "START", date: "2099-03-15", studentGroupId: "g-7a" }));
    expect(patch).not.toHaveBeenCalled();
  });
});

describe("the class", () => {
  it("says the pupil is in its lists at once, or from the year's first day", async () => {
    open();
    await loaded();
    expect(within(region("Uppgifter och klass")).getByText("Eleven står i klassens listor direkt.")).toBeInTheDocument();
  });

  it("says when a class of next year starts, and what that means for the invitation", async () => {
    state.onboarding = pupilOf({
      placement: { classId: "g-next", className: "8A", academicYearId: "year-2", academicYearName: "2027/2028", isActive: false, starts: "2027-08-16" },
    });
    open();
    await loaded();
    expect(screen.getByText("Eleven står i klassens listor från läsårets första dag, 16 augusti 2027.")).toBeInTheDocument();
    expect(within(region("Inbjudan")).getByText(/^Eleven börjar i 2027\/2028\./)).toBeInTheDocument();
  });

  it("is saved with the changed fields alone", async () => {
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, invitedAt: "2026-09-01T08:00:00.000Z" } });
    open();
    await loaded();
    const save = screen.getByRole("button", { name: "Spara uppgifter" });
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/^Telefon/), "070");
    await userEvent.click(save);
    await waitFor(() => expect(patch.mock.calls).toEqual([[`/api/v1/users/${ID}`, { phone: "070" }]]));
  });

  // 7B is not among the classes the page has read: the class chooser must not answer for the reader then.
  it("does not move a pupil back who somebody else moved while a field was typed", async () => {
    open();
    await loaded();
    await userEvent.type(screen.getByLabelText(/^Telefon/), "070");
    state.onboarding = pupilOf({ placement: { ...pupilOf().placement!, classId: "g-7b", className: "7B" } });
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(readsOf("/api/v1/pupil-onboarding/")).toBe(2));
    await userEvent.click(screen.getByRole("button", { name: "Spara uppgifter" }));
    await waitFor(() => expect(patch.mock.calls).toEqual([[`/api/v1/users/${ID}`, { phone: "070" }]]));
  });

  it("says that an address is not taken away here, and saves nothing", async () => {
    open();
    await loaded();
    await userEvent.clear(screen.getByLabelText(/^E-post/));
    await userEvent.type(screen.getByLabelText(/^Telefon/), "070");
    expect(screen.getByText("Adressen kan bytas men inte tas bort här.")).toBeInTheDocument();
    expect(screen.getByLabelText(/^E-post/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Spara uppgifter" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/^E-post/), "ny@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Spara uppgifter" }));
    await waitFor(() => expect(patch.mock.calls).toEqual([[`/api/v1/users/${ID}`, { phone: "070", email: "ny@example.com" }]]));
  });

  it.each([
    ["a detail", async () => userEvent.type(within(region("Uppgifter och klass")).getByLabelText(/^Telefon/), "070")],
    [
      "a new guardian",
      async () => {
        await userEvent.click(screen.getByRole("button", { name: "Ny vårdnadshavare" }));
        await userEvent.type(within(screen.getByRole("form", { name: "Ny vårdnadshavare" })).getByLabelText("Förnamn"), "Bo");
      },
    ],
  ])("asks before the page is left with only %s typed", async (_what, type) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    onTestFinished(() => confirm.mockRestore());
    open();
    await loaded();
    await type();
    await userEvent.click(screen.getByRole("link", { name: "Till Personer" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it.each(["the detail", "the new guardian"])("keeps asking when %s of two typed forms is emptied again", async (emptied) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    onTestFinished(() => confirm.mockRestore());
    open();
    await loaded();
    const phone = within(region("Uppgifter och klass")).getByLabelText(/^Telefon/);
    await userEvent.type(phone, "070");
    await userEvent.click(screen.getByRole("button", { name: "Ny vårdnadshavare" }));
    const name = within(screen.getByRole("form", { name: "Ny vårdnadshavare" })).getByLabelText("Förnamn");
    await userEvent.type(name, "Bo");
    await userEvent.clear(emptied === "the detail" ? phone : name);
    await userEvent.click(screen.getByRole("link", { name: "Till Personer" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("asks once before the page is left with something typed, and not when nothing is", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    // A listener of the test's own, so that jsdom is not asked to navigate when the page lets the click through.
    const stay = (event: Event) => event.preventDefault();
    document.body.addEventListener("click", stay);
    onTestFinished(() => {
      document.body.removeEventListener("click", stay);
      confirm.mockRestore();
    });
    const view = open();
    await loaded();
    const back = () => userEvent.click(screen.getByRole("link", { name: "Till Personer" }));
    // Only the link itself is clicked through `stay`: a submit or a toggle is not, so it is taken away in between.
    await back();
    expect(confirm).not.toHaveBeenCalled();
    document.body.removeEventListener("click", stay);

    const phone = () => within(region("Uppgifter och klass")).getByLabelText(/^Telefon/);
    await userEvent.type(phone(), "070");
    await userEvent.click(screen.getByRole("button", { name: "Ny vårdnadshavare" }));
    const form = () => within(screen.getByRole("form", { name: "Ny vårdnadshavare" }));
    await userEvent.type(form().getByLabelText("Förnamn"), "Bo");
    document.body.addEventListener("click", stay);
    await back();
    expect(confirm.mock.calls).toEqual([["Det du har skrivit är inte sparat. Lämna sidan ändå?"]]);
    document.body.removeEventListener("click", stay);

    await userEvent.clear(phone());
    await userEvent.click(form().getByRole("button", { name: "Avbryt" }));
    document.body.addEventListener("click", stay);
    await back();
    expect(confirm).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});

describe("guardians", () => {
  it("reads the register only once somebody searches, and links one of those found", async () => {
    open();
    await loaded();
    expect(get).not.toHaveBeenCalledWith("/api/v1/users");
    const search = screen.getByLabelText("Sök bland vårdnadshavarna på namn eller adress");
    await userEvent.type(search, "b");
    expect(readsOf("/api/v1/users")).toBe(0);
    await userEvent.type(search, "o");
    await userEvent.click(await screen.findByRole("button", { name: "Koppla Bo Berg" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/guardian-links", { guardianId: "gu-2", studentId: ID }));
    // The pupil is read again after the save.
    await waitFor(() => expect(readsOf("/api/v1/pupil-onboarding/")).toBe(2));
  });

  it("gives the focus back to Koppla bort when the question is left, and to the section when the guardian is gone", async () => {
    open();
    await loaded();
    const unlink = screen.getByRole("button", { name: "Koppla bort Gun Ek" });
    await userEvent.click(unlink);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(unlink).toHaveFocus());
    await userEvent.click(unlink);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Avbryt" }));
    await waitFor(() => expect(unlink).toHaveFocus());
    expect(del).not.toHaveBeenCalled();

    await userEvent.click(unlink);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Koppla bort" }));
    await waitFor(() => expect(region("Vårdnadshavare")).toHaveFocus());
    expect(del).toHaveBeenCalledTimes(1);
  });

  it("offers to link the guardian who has the address, instead of making a second person", async () => {
    open();
    await loaded();
    await userEvent.click(screen.getByRole("button", { name: "Ny vårdnadshavare" }));
    const form = screen.getByRole("form", { name: "Ny vårdnadshavare" });
    await userEvent.type(within(form).getByLabelText("Förnamn"), "Bo");
    await userEvent.type(within(form).getByLabelText("Efternamn"), "Berg");
    await userEvent.type(within(form).getByLabelText(/^E-post/), "BO@example.com");
    await userEvent.click(within(form).getByRole("button", { name: "Lägg upp och koppla" }));
    expect(await within(form).findByText("Adressen finns redan hos Bo Berg")).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    await userEvent.click(within(form).getByRole("button", { name: "Koppla Bo Berg" }));
    await waitFor(() => expect(post.mock.calls).toEqual([["/api/v1/guardian-links", { guardianId: "gu-2", studentId: ID }]]));
  });

  it("says whose an address is that belongs to somebody who cannot be linked", async () => {
    open();
    await loaded();
    await userEvent.click(screen.getByRole("button", { name: "Ny vårdnadshavare" }));
    const form = screen.getByRole("form", { name: "Ny vårdnadshavare" });
    await userEvent.type(within(form).getByLabelText("Förnamn"), "Tor");
    await userEvent.type(within(form).getByLabelText("Efternamn"), "Berg");
    await userEvent.type(within(form).getByLabelText(/^E-post/), "tor@example.com");
    await userEvent.click(within(form).getByRole("button", { name: "Lägg upp och koppla" }));
    expect(await within(form).findByText(/^Adressen finns redan hos Tor Berg \(Lärare\)\./)).toBeInTheDocument();
    expect(within(form).queryByRole("button", { name: /^Koppla / })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("makes a new guardian and links them", async () => {
    open();
    await loaded();
    await userEvent.click(screen.getByRole("button", { name: "Ny vårdnadshavare" }));
    const form = screen.getByRole("form", { name: "Ny vårdnadshavare" });
    await userEvent.type(within(form).getByLabelText("Förnamn"), "Nora");
    await userEvent.type(within(form).getByLabelText("Efternamn"), "Ek");
    await userEvent.click(within(form).getByRole("button", { name: "Lägg upp och koppla" }));
    await waitFor(() =>
      expect(post.mock.calls).toEqual([
        ["/api/v1/users", { role: "GUARDIAN", firstName: "Nora", lastName: "Ek", email: null, phone: null, sendInvitation: false }],
        ["/api/v1/guardian-links", { guardianId: "new-1", studentId: ID }],
      ]),
    );
  });

  it("offers no link to somebody who has left, and says where the person is", async () => {
    state.register = [{ ...guardian("gu-2", "Bo", "bo@example.com"), isActive: false }];
    open();
    await loaded();
    await userEvent.click(screen.getByRole("button", { name: "Ny vårdnadshavare" }));
    const form = screen.getByRole("form", { name: "Ny vårdnadshavare" });
    await userEvent.type(within(form).getByLabelText("Förnamn"), "Bo");
    await userEvent.type(within(form).getByLabelText("Efternamn"), "Berg");
    await userEvent.type(within(form).getByLabelText(/^E-post/), "bo@example.com");
    await userEvent.click(within(form).getByRole("button", { name: "Lägg upp och koppla" }));
    expect(await within(form).findByText("Adressen finns hos Bo Berg, som är avslutad i registret")).toBeInTheDocument();
    expect(within(form).getByRole("link", { name: "Till Personer" })).toHaveAttribute("href", expect.stringContaining("/admin/people"));
    expect(within(form).queryByRole("button", { name: /^Koppla / })).toBeNull();
    // Said in the region that was there before it.
    expect(within(region("Vårdnadshavare")).getByRole("status")).toHaveTextContent("Adressen finns hos Bo Berg, som är avslutad i registret");
    expect(post).not.toHaveBeenCalled();
  });

  it("says how many the search found, in a region that is in the page before it", async () => {
    open();
    await loaded();
    const said = within(region("Vårdnadshavare")).getByRole("status");
    expect(said).toBeEmptyDOMElement();
    const search = screen.getByLabelText("Sök bland vårdnadshavarna på namn eller adress");
    await userEvent.type(search, "bo");
    await waitFor(() => expect(said).toHaveTextContent("1 träff"));
    await userEvent.type(search, "xx");
    await waitFor(() => expect(said).toHaveTextContent("Ingen vårdnadshavare matchar. Lägg upp en ny."));
  });

  it("says of a pupil of age that no guardian is needed", async () => {
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, ofAge: true } });
    open();
    await loaded();
    expect(screen.getByText("Elsa är myndig. Vårdnadshavare behövs inte. Samtycken lämnar Elsa själv, och svaret antecknas i Checklistor.")).toBeInTheDocument();
  });
});

describe("half and groups", () => {
  const member = (group: string) => `/api/v1/student-groups/${group}/members/${ID}`;

  it("puts the pupil in one group at a time, never a whole list", async () => {
    open();
    await loaded();
    await userEvent.click(screen.getByRole("button", { name: "Lägg i Spanska 7" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith(member("g-sp")));
    await userEvent.click(screen.getByRole("button", { name: "Ta ur Ma71" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith(member("g-ma")));
    await userEvent.click(screen.getByRole("radio", { name: "7A halva B" }));
    await userEvent.click(screen.getByRole("button", { name: "Spara halva" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith(member("g-7a-b")));
    expect(patch).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("takes the pupil out of the half they are in when none is chosen", async () => {
    state.onboarding = pupilOf({ halfId: "g-7a-a" });
    open();
    await loaded();
    await userEvent.click(screen.getByRole("radio", { name: "Ingen halva" }));
    await userEvent.click(screen.getByRole("button", { name: "Spara halva" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith(member("g-7a-a")));
  });

  it("asks nothing of a class that is not divided, or of a pupil who is in one of the groups", async () => {
    state.onboarding = pupilOf({ divisions: [] });
    const first = open();
    await loaded();
    expect(within(region(GROUPS_REGION)).queryByText(/^Klassen är delad i /)).toBeNull();
    first.unmount();

    state.onboarding = pupilOf({ divisions: [{ ...pupilOf().divisions[0]!, member: true }] });
    open();
    await loaded();
    expect(within(region(GROUPS_REGION)).queryByText(/^Klassen är delad i /)).toBeNull();
  });

  it("only says how a class is divided when too many are outside the groups for a question", async () => {
    state.onboarding = pupilOf({ divisions: [{ ...pupilOf().divisions[0]!, asked: false }], remaining: [] });
    open();
    await loaded();
    const groups = within(region(GROUPS_REGION));
    expect(groups.getByText("Klassen är delad i Franska 7 och Spanska 7.")).toBeInTheDocument();
    expect(groups.queryByRole("button", { name: /^Lägg i / })).toBeNull();
  });
});

describe("the läsår", () => {
  const NEXT = () =>
    pupilOf({
      year: { id: "year-2", name: "2027/2028", isActive: false },
      years: [
        { id: "year-1", name: "2026/2027", isActive: true },
        { id: "year-2", name: "2027/2028", isActive: false },
      ],
      yearClass: { id: "g-next", name: "8A" },
      halves: [
        { id: "g-8a-a", name: "8A halva A" },
        { id: "g-8a-b", name: "8A halva B" },
      ],
      groups: [],
      divisions: [],
      remaining: [{ code: "NO_HALF", area: "PLANERING", groups: ["8A halva A", "8A halva B"] }],
    });
  const THIS = () => pupilOf({ years: NEXT().years });
  const readYear = (year: string) => get.mock.calls.filter(([path]) => path === `/api/v1/pupil-onboarding/${ID}?academicYearId=${year}`).length;

  it("is the one the link names: its class, its halves and its name in what is left", async () => {
    state.byYear = { "year-2": NEXT() };
    open(`/sv/admin/people/pupil?id=${ID}&lasar=year-2`);
    await loaded();
    expect(readYear("year-2")).toBe(1);
    const groups = within(region("Halva och grupper, läsåret 2027/2028"));
    expect(groups.getByText("Går i 7A i år. Läsåret 2027/2028: 8A.")).toBeInTheDocument();
    expect(groups.getByText("Halva i 8A")).toBeInTheDocument();
    expect(within(region("Kvar att göra")).getByText("Ingen halva är vald (8A halva A och 8A halva B) (läsåret 2027/2028)")).toBeInTheDocument();
    await userEvent.click(groups.getByRole("radio", { name: "8A halva A" }));
    await userEvent.click(groups.getByRole("button", { name: "Spara halva" }));
    await waitFor(() => expect(put.mock.calls).toEqual([[`/api/v1/student-groups/g-8a-a/members/${ID}`]]));
  });

  it("calls no class of another year this year’s", async () => {
    const earlier = { classId: "g-6a", className: "6A", academicYearId: "year-0", academicYearName: "2025/2026", isActive: false, starts: null };
    state.byYear = { "year-2": pupilOf({ ...NEXT(), placement: earlier, yearClass: null, halves: [], remaining: [] }) };
    open(`/sv/admin/people/pupil?id=${ID}&lasar=year-2`);
    await loaded();
    expect(within(region("Halva och grupper, läsåret 2027/2028")).queryByText(/i år/)).toBeNull();
  });

  it("says that a pupil placed next year has no class in the year shown", async () => {
    const placed = { classId: "g-next", className: "8A", academicYearId: "year-2", academicYearName: "2027/2028", isActive: false, starts: "2027-08-16" };
    state.onboarding = pupilOf({ ...THIS(), placement: placed, yearClass: null, halves: [], remaining: [] });
    open();
    await loaded();
    const groups = within(region("Halva och grupper, läsåret 2026/2027"));
    expect(groups.getByText("Läsåret 2026/2027: ingen klass.")).toBeInTheDocument();
    expect(groups.queryByText(/i år/)).toBeNull();
  });

  it("does not say it of a pupil who has a class there", async () => {
    state.onboarding = THIS();
    open();
    await loaded();
    expect(within(region("Halva och grupper, läsåret 2026/2027")).queryByText(/ingen klass/)).toBeNull();
  });

  it("is switched on the page, into the address, with nothing said to be done", async () => {
    state.onboarding = THIS();
    state.byYear = { "year-2": NEXT() };
    open();
    await loaded();
    await userEvent.click(within(region("Halva och grupper, läsåret 2026/2027")).getByRole("button", { name: "2027/2028" }));
    const groups = await screen.findByRole("region", { name: "Halva och grupper, läsåret 2027/2028" });
    expect(window.location.search).toBe(`?id=${ID}&lasar=year-2`);
    expect(within(groups).getByRole("button", { name: "2027/2028" })).toHaveAttribute("aria-pressed", "true");
    // Where the press was: the section is not drawn anew under it.
    expect(within(groups).getByRole("button", { name: "2027/2028" })).toHaveFocus();
    expect(within(region("Kvar att göra")).getByRole("status")).toBeEmptyDOMElement();
  });

  it("carries no half chosen in one year into another, and offers the shown year's groups alone", async () => {
    state.onboarding = THIS();
    state.byYear = { "year-2": NEXT() };
    open();
    await loaded();
    const before = within(region("Halva och grupper, läsåret 2026/2027"));
    await userEvent.click(before.getByRole("radio", { name: "7A halva B" }));
    await userEvent.click(before.getByRole("button", { name: "2027/2028" }));
    const groups = within(await screen.findByRole("region", { name: "Halva och grupper, läsåret 2027/2028" }));
    expect(groups.getByRole("radio", { name: "Ingen halva" })).toBeChecked();
    expect(groups.getByRole("button", { name: "Spara halva" })).toBeDisabled();
    // The register holds no teaching group of the next year: nothing of this year is offered there.
    expect(groups.queryByRole("combobox")).toBeNull();
  });

  it("is left out of the address when the page cannot show it", async () => {
    open(`/sv/admin/people/pupil?id=${ID}&lasar=year-0`);
    await loaded();
    expect(window.location.search).toBe(`?id=${ID}`);
    expect(screen.queryByText("Ingen elev finns på den adressen")).toBeNull();
    expect(region("Halva och grupper, läsåret 2026/2027")).toBeInTheDocument();
  });

  it("says when its class lists cannot be counted yet, and leaves the rest of the page", async () => {
    state.byYear = { "year-2": pupilOf({ ...NEXT(), yearClass: null, halves: [], classListsRefused: true, remaining: [] }) };
    open(`/sv/admin/people/pupil?id=${ID}&lasar=year-2`);
    await loaded();
    const groups = within(region("Halva och grupper, läsåret 2027/2028"));
    expect(groups.getByText("Klasslistorna för läsåret 2027/2028 går inte att räkna ännu, eftersom året före inte är aktiverat.")).toBeInTheDocument();
    expect(groups.getByText("Går i 7A i år.")).toBeInTheDocument();
    // Nothing is known of the class there, which is not the same as none.
    expect(groups.queryByText(/ingen klass/)).toBeNull();
    expect(region("Vårdnadshavare")).toBeInTheDocument();
  });
});

describe("the rows that name somebody who has left, or somebody of age", () => {
  it("say that only guardians who have left are linked, and that a consent is not written down", async () => {
    state.onboarding = pupilOf({
      remaining: [
        { code: "NO_GUARDIAN", area: "PERSONAL", ended: true },
        { code: "CONSENT_NOT_RECORDED", area: "DRIFT", listId: "l-1", title: "Fotografering" },
      ],
    });
    open();
    const remaining = within(await loaded());
    expect(remaining.getByText("Bara avslutade vårdnadshavare är kopplade")).toBeInTheDocument();
    expect(remaining.getByText("Samtycket Fotografering är inte antecknat")).toBeInTheDocument();
    expect(remaining.getByRole("link", { name: "Öppna Checklistor" })).toBeInTheDocument();
  });
});

describe("the invitation", () => {
  it("is sent to nobody until somebody presses", async () => {
    open();
    await loaded();
    expect(post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Skicka inbjudan till Gun Ek" }));
    await waitFor(() => expect(post.mock.calls).toEqual([["/api/v1/users/gu-1/invite", {}]]));
  });

  it("offers nobody without an address, and says so", async () => {
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, email: null } });
    open();
    await loaded();
    const invitations = within(region("Inbjudan"));
    expect(invitations.queryByRole("button", { name: /Elsa Ek/ })).toBeNull();
    expect(invitations.getByText(/Ingen adress, så ingen inbjudan kan skickas/)).toBeInTheDocument();
  });
});

describe("a pupil the page has nothing to do for", () => {
  it("who has left: says so, with no section to fill in", async () => {
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, isActive: false }, remaining: [] });
    open();
    expect(await screen.findByText("Eleven är avslutad")).toBeInTheDocument();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("who is not there: says so", async () => {
    state.onboarding = null;
    open();
    expect(await screen.findByText("Ingen elev finns på den adressen")).toBeInTheDocument();
  });
});

// Granskningen av E2: det sidans prov inte ser (mutanterna W2, W3, W12, W13 och W14 överlevde).
describe("skyddad identitet på elevsidan, per profil", () => {
  const marked = () => {
    const before = get.getMockImplementation()!;
    get.mockImplementation(async (path: string) =>
      path.startsWith("/api/v1/person-protections/") ? { userId: ID, sources: ["MANUAL"], linked: false, events: [] } : before(path),
    );
  };

  it.each([
    ["REKTOR", true, true],
    ["EXPEDITION", true, false],
    ["SCHEMALAGGARE", false, false],
    ["LASARE", false, false],
  ])("%s: markera %s, ta bort %s", async (profile, sets, removes) => {
    state.profile = profile;
    const first = open();
    await loaded();
    await screen.findByText("Inte markerad.");
    expect(screen.queryByRole("button", { name: "Markera skyddad identitet" }) !== null).toBe(sets);
    first.unmount();

    marked();
    open();
    await loaded();
    await screen.findByText("Markerad för hand.");
    expect(screen.queryByRole("button", { name: /^Ta bort mark/ }) !== null).toBe(removes);
  });
});

describe("vilka sidan erbjuder och bjuder in", () => {
  it("offers only active guardians in the search", async () => {
    state.register = [
      guardian("gu-2", "Bo", "bo@example.com"),
      { ...guardian("gu-3", "Bodil", "bodil@example.com"), isActive: false },
      guardian("t-1", "Boris", "boris@example.com", "TEACHER"),
      guardian("s-1", "Bosse", "bosse@example.com", "STUDENT"),
    ];
    open();
    await loaded();
    await userEvent.type(screen.getByLabelText("Sök bland vårdnadshavarna på namn eller adress"), "bo");
    await screen.findByRole("button", { name: "Koppla Bo Berg" });
    for (const name of ["Bodil", "Boris", "Bosse"]) expect(screen.queryByRole("button", { name: `Koppla ${name} Berg` })).toBeNull();
  });

  it("invites no guardian who has left", async () => {
    state.onboarding = pupilOf({ guardians: [{ ...pupilOf().guardians[0]!, isActive: false }] });
    open();
    await loaded();
    expect(screen.queryByRole("button", { name: "Skicka inbjudan till Gun Ek" })).toBeNull();
  });
});

describe("the focus after the question Koppla bort", () => {
  const button = (name: string) => screen.getByRole("button", { name: `Koppla bort ${name}` });
  const dialog = () => within(screen.getByRole("dialog"));

  it("a refused unlink keeps the question, and Escape then gives the focus back to the button", async () => {
    del.mockRejectedValueOnce(new ApiError(409, "Nej."));
    open();
    await loaded();
    const unlink = button("Gun Ek");
    await userEvent.click(unlink);
    const confirm = dialog().getByRole("button", { name: "Koppla bort" });
    await userEvent.click(confirm);
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(unlink).toHaveFocus());
  });

  it("Escape and Avbryt do nothing while the request is on its way, and the section takes the focus when it lands", async () => {
    let land: (value: unknown) => void = () => undefined;
    del.mockImplementationOnce(() => new Promise((resolve) => (land = resolve)));
    open();
    await loaded();
    await userEvent.click(button("Gun Ek"));
    await userEvent.click(dialog().getByRole("button", { name: "Koppla bort" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(dialog().getByRole("button", { name: "Avbryt" })).toBeDisabled();
    expect(dialog().getByRole("button", { name: /^Stäng$/ })).toBeDisabled();
    await act(async () => land({ member: false }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(region("Vårdnadshavare")).toHaveFocus());
  });

  it("sets out a guardian's number to call from, and the mark instead for one with a protected identity", async () => {
    const gun = pupilOf().guardians[0]!;
    state.onboarding = pupilOf({
      guardians: [
        { ...gun, phone: "070-111 11 11" },
        { ...gun, linkId: "link-2", guardianId: "gu-9", firstName: "Per", email: "per@example.com", protectedIdentity: true },
      ],
    });
    open();
    await loaded();
    const section = within(region("Vårdnadshavare"));
    expect(section.getByRole("link", { name: "070-111 11 11" })).toHaveAttribute("href", "tel:0701111111");
    expect(section.getAllByRole("link", { name: /^070/ })).toHaveLength(1);
    expect(section.getByText("Skyddad identitet")).toBeInTheDocument();
  });

  it("links the first number of a guardian's text alone, and nothing where the text holds none", async () => {
    const gun = pupilOf().guardians[0]!;
    state.onboarding = pupilOf({
      guardians: [
        { ...gun, phone: "070-123 45 67 ankn. 12" },
        { ...gun, linkId: "link-2", guardianId: "gu-9", firstName: "Per", email: "per@example.com", phone: "2 barn hemma" },
      ],
    });
    open();
    await loaded();
    const section = within(region("Vårdnadshavare"));
    expect(section.getByRole("link", { name: "070-123 45 67 ankn. 12" })).toHaveAttribute("href", "tel:0701234567");
    expect(section.getByText("2 barn hemma")).toBeInTheDocument();
    expect(section.queryByRole("link", { name: "2 barn hemma" })).toBeNull();
  });

  it("the next guardian's question, after one is unlinked, gives the focus back to its own button", async () => {
    const gun = pupilOf().guardians[0]!;
    state.onboarding = pupilOf({ guardians: [gun, { ...gun, linkId: "link-2", guardianId: "gu-9", firstName: "Per", email: "per@example.com" }] });
    del.mockImplementationOnce(async () => {
      state.onboarding = pupilOf({ guardians: [{ ...gun, linkId: "link-2", guardianId: "gu-9", firstName: "Per", email: "per@example.com" }] });
      return { member: false };
    });
    open();
    await loaded();
    await userEvent.click(button("Gun Ek"));
    await userEvent.click(dialog().getByRole("button", { name: "Koppla bort" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Koppla bort Gun Ek" })).toBeNull());
    await waitFor(() => expect(region("Vårdnadshavare")).toHaveFocus());
    const per = button("Per Ek");
    await userEvent.click(per);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(per).toHaveFocus());
  });

  it("the section takes the focus as the question closes, without waiting for the page to be read again", async () => {
    open();
    await loaded();
    await userEvent.click(button("Gun Ek"));
    get.mockImplementation(() => new Promise(() => undefined));
    await userEvent.click(dialog().getByRole("button", { name: "Koppla bort" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(region("Vårdnadshavare")).toHaveFocus());
  });
});

describe("a call about the pupil", () => {
  const dialog = () => screen.findByRole("dialog", { name: "Anmäl frånvaro" });

  beforeEach(() => {
    const read = get.getMockImplementation()!;
    get.mockImplementation(async (path: string) => (path.startsWith("/api/v1/guardian-links/siblings") ? { siblings: [] } : read(path)));
  });

  it("opens the box on that pupil, who Enter then reports", async () => {
    post.mockResolvedValue({});
    open();
    await loaded();
    const dayReads = () => readsOf("/api/v1/attendance/pupils/");
    await waitFor(() => expect(dayReads()).toBe(1));
    await userEvent.click(screen.getByRole("button", { name: "Anmäl frånvaro" }));
    const box = await dialog();
    expect(within(box).getByText("Elsa Ek")).toBeInTheDocument();
    expect(within(box).getByText("7A")).toBeInTheDocument();
    await waitFor(() => expect(within(box).getByRole("button", { name: "Spara" })).toHaveFocus());
    expect(within(box).queryByText("Myndig")).toBeNull();
    // Siblings are asked about once the report is written, not for a box that is only opened.
    expect(get).not.toHaveBeenCalledWith(`/api/v1/guardian-links/siblings?studentId=${ID}`);
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/absence-reports", expect.objectContaining({ studentId: ID, type: "SICK" })));
    await waitFor(() => expect(get).toHaveBeenCalledWith(`/api/v1/guardian-links/siblings?studentId=${ID}`));
    // Which lessons the report covers is read again.
    await waitFor(() => expect(dayReads()).toBe(2));
  });

  it("says in the box that a pupil of age is one, as the page's own read says", async () => {
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, ofAge: true } });
    open(`/sv/admin/people/pupil?id=${ID}&anmal=1`);
    expect(within(await dialog()).getByText("Myndig")).toBeInTheDocument();
  });

  it("hands the focus back to its button when the box is closed", async () => {
    open();
    await loaded();
    const button = screen.getByRole("button", { name: "Anmäl frånvaro" });
    await userEvent.click(button);
    await dialog();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("opens it at once for a hit in Sök, and takes the ask off the address", async () => {
    open(`/sv/admin/people/pupil?id=${ID}&anmal=1`);
    expect(await dialog()).toBeInTheDocument();
    expect(window.location.search).toBe(`?id=${ID}`);
    // Closed, it does not come back by itself.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each([
    ["a profile that writes no Drift", "LASARE", true],
    ["a pupil who has left", "REKTOR", false],
  ])("offers %s no box, asked for or not", async (_case, profile, isActive) => {
    state.profile = profile;
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, isActive } });
    open(`/sv/admin/people/pupil?id=${ID}&anmal=1`);
    await screen.findByRole("heading", { level: 1, name: "Elsa Ek" });
    await waitFor(() => expect(window.location.search).toBe(`?id=${ID}`));
    expect(screen.queryByRole("button", { name: "Anmäl frånvaro" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not open it again when the pupil is read anew", async () => {
    open(`/sv/admin/people/pupil?id=${ID}&anmal=1`);
    await dialog();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, firstName: "Ella" } });
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await screen.findByRole("heading", { level: 1, name: "Ella Ek" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says in the box and after the save that the pupil has a protected identity", async () => {
    post.mockResolvedValue({});
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, protectedIdentity: true } });
    open(`/sv/admin/people/pupil?id=${ID}&anmal=1`);
    const box = await dialog();
    expect(within(box).getByText("Skyddad identitet")).toBeInTheDocument();
    await userEvent.click(within(box).getByRole("button", { name: "Spara" }));
    await waitFor(() => expect(within(box).getByRole("status").textContent).toContain("skyddad identitet"));
  });

  it("says by the name that a pupil has a protected identity, and nothing where they have none", async () => {
    open();
    await loaded();
    expect(screen.queryByText("Skyddad identitet", { selector: "h1 ~ div *" })).toBeNull();
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, protectedIdentity: true } });
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText("Skyddad identitet", { selector: "h1 ~ div *" })).toBeInTheDocument();
  });
});
