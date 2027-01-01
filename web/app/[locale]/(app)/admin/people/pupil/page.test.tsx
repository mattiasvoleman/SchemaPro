import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
      { id: "year-1", name: "2026/2027", isActive: true, startDate: "2026-08-17", predecessorId: null },
      { id: "year-2", name: "2027/2028", isActive: false, startDate: "2027-08-16", predecessorId: "year-1" },
    ],
  }),
}));

const ID = "d0000000-0000-4000-8000-000000000001";

const EVERY_ROW: RemainingRow[] = [
  { code: "NO_CLASS", area: "PERSONAL" },
  { code: "NO_GUARDIAN", area: "PERSONAL" },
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
    groupYearId: "year-1",
    guardians: [{ linkId: "link-1", guardianId: "gu-1", firstName: "Gun", lastName: "Ek", email: "gun@example.com", invitedAt: null, isActive: true }],
    halves: [
      { id: "g-7a-a", name: "7A halva A" },
      { id: "g-7a-b", name: "7A halva B" },
    ],
    halfId: null,
    groups: [{ id: "g-ma", name: "Ma71" }],
    divisions: [{ key: "block:b1", groups: [{ id: "g-fr", name: "Franska 7" }, { id: "g-sp", name: "Spanska 7" }], member: false }],
    consents: [{ listId: "l-1", title: "Fotografering" }],
    remaining: EVERY_ROW,
    ...over,
  };
}

const guardian = (id: string, firstName: string, email: string | null, role = "GUARDIAN") => ({ id, role, firstName, lastName: "Berg", email, isActive: true });

beforeEach(() => {
  state.profile = "REKTOR";
  state.onboarding = pupilOf();
  state.register = [guardian("gu-2", "Bo", "bo@example.com"), guardian("t-1", "Tor", "tor@example.com", "TEACHER")];
  vi.clearAllMocks();
  get.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/pupil-onboarding/")) {
      if (state.onboarding === null) throw new ApiError(404, "Det finns ingen sådan elev.");
      return structuredClone(state.onboarding);
    }
    if (path.startsWith("/api/v1/person-protections/")) return { userId: ID, sources: [], linked: false, events: [] };
    if (path === "/api/v1/users") return structuredClone(state.register);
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

const region = (name: string) => screen.getByRole("region", { name });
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
    expect(within(region("Halva och grupper")).getByText("Ma71")).toBeInTheDocument();
    if (!WRITES[profile]!.includes("PERSONAL")) {
      expect(within(region("Uppgifter och klass")).getByText("elsa@example.com")).toBeInTheDocument();
      expect(within(region("Uppgifter och klass")).getByText(/^Det ändrar rektor, en fullständig administratör eller expeditionen\.$/)).toBeInTheDocument();
      expect(within(region("Inbjudan")).getByText(/^Inbjudan skickar /)).toBeInTheDocument();
    }
    if (!WRITES[profile]!.includes("PLANERING")) {
      expect(within(region("Halva och grupper")).getByText(/^Det ändrar rektor, en fullständig administratör eller en schemaläggare\.$/)).toBeInTheDocument();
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

  it("is saved as a change of the person, without the address left alone", async () => {
    state.onboarding = pupilOf({ pupil: { ...pupilOf().pupil, invitedAt: "2026-09-01T08:00:00.000Z" } });
    open();
    await loaded();
    await userEvent.type(screen.getByLabelText(/^Telefon/), "070");
    await userEvent.click(screen.getByRole("button", { name: "Spara uppgifter" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith(`/api/v1/users/${ID}`, { firstName: "Elsa", lastName: "Ek", phone: "070", studentGroupId: "g-7a" }));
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

  it("asks nothing of a class that is not divided", async () => {
    state.onboarding = pupilOf({ divisions: [{ key: "block:b1", groups: [{ id: "g-sp", name: "Spanska 7" }], member: true }] });
    open();
    await loaded();
    expect(screen.queryByText(/^Klassen är delad i .*\.$/)).toBeNull();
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
