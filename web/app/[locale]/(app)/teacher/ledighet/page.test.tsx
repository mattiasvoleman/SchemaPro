import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import sv from "@/messages/sv.json";
import TeacherLeavePage from "./page";

/**
 * /teacher/ledighet, the mentor's inbox: what rektor has delegated, the
 * requests theirs to decide with the facts they decide on, a co-mentor who
 * may decide first, and Bevilja, Avslå and Skicka till rektor. A school that
 * delegates nothing says so instead of an empty list.
 *
 * Ledighetspolicy (K4): the mentor reads only requests whose guardians' consent is
 * complete, so there is nothing to wait for here; they read the family's
 * contact, which they may need to reach, and the flag for a request that came late.
 */

const decide = vi.hoisted(() => vi.fn());
const refer = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({
  inbox: { data: undefined as unknown, isLoading: false, isError: false },
  delegation: { data: undefined as unknown, isLoading: false, isError: false },
}));

vi.mock("@/lib/leave-queries", () => ({
  useLeaveInbox: () => state.inbox,
  useLeaveDelegation: () => state.delegation,
  useLeaveInboxActions: () => ({
    decide: { mutateAsync: decide, isPending: false, variables: undefined },
    refer: { mutateAsync: refer, isPending: false, variables: undefined },
    delegate: { mutateAsync: vi.fn(), isPending: false },
  }),
}));
/** Who is signed in: the teacher Anna, or the same person as an administrator who teaches (Users.teaches). */
const who = vi.hoisted(() => ({ role: "TEACHER" as "TEACHER" | "SCHOOL_ADMIN" }));
vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({ profile: { id: "t-anna", role: who.role, firstName: "Anna", lastName: "Mentor" }, school: null }),
}));
vi.mock("@/lib/retention-queries", () => ({ usePurgedBefore: () => ({ of: () => null }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const DELEGATION = { mentorMaxSchoolDays: 3, reference: null, decidedAt: "2026-08-10T08:00:00.000Z", decidedBy: "Rut Rektor" };
const REQUEST = {
  id: "l-1",
  studentId: "p-ella",
  requestedById: "g-vera",
  startDate: "2027-02-18",
  endDate: "2027-03-02",
  reason: "Resa till mormor",
  status: "PENDING",
  decidedById: null,
  decidedAt: null,
  decisionNote: null,
  createdAt: "2027-02-01T08:00:00.000Z",
  decidedAs: null,
  student: { id: "p-ella", name: "Ella Elev", className: "7A" },
  requestedBy: "Vera Vårdnadshavare",
  decidedByName: null,
  referral: null,
  schoolDays: 2,
  decides: "MENTOR",
  mentors: [
    { id: "t-anna", name: "Anna Mentor" },
    { id: "t-bertil", name: "Bertil Mentor" },
  ],
  decidingMentors: [
    { id: "t-anna", name: "Anna Mentor" },
    { id: "t-bertil", name: "Bertil Mentor" },
  ],
  shortNotice: false,
  contact: null as { name: string; phone: string; relation: string } | null,
  consent: { required: false, state: "NOT_REQUIRED", mine: "NOT_ASKED", asked: null, given: null, waiting: null },
  year: { name: "2026/27", startDate: "2026-08-17", endDate: "2027-06-11", approvedDays: 0, approvedRequests: 0, pendingRequests: 0 },
};

function renderPage() {
  render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <TeacherLeavePage />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  who.role = "TEACHER";
  state.inbox = { data: [REQUEST], isLoading: false, isError: false };
  state.delegation = { data: { current: DELEGATION, history: [DELEGATION] }, isLoading: false, isError: false };
});

/*
 * An administrator who teaches is handed the school's whole list by the
 * gateway (it is rektor's inbox for her). The page keeps what a mentor is shown
 * (read from the real gateway): the pending requests she is among the deciding
 * mentors of, and on the decided tabs the ones she decided herself. A request of
 * her pupil that rektor decides (over the delegation) or decided is not hers, and
 * a teacher's list is the gateway's.
 */
describe("Ledighet for an administrator who teaches", () => {
  const OTHERS = {
    ...REQUEST,
    id: "l-2",
    studentId: "p-oskar",
    student: { id: "p-oskar", name: "Oskar Okänd", className: "9B" },
    mentors: [{ id: "t-cecilia", name: "Cecilia Mentor" }],
    decidingMentors: [{ id: "t-cecilia", name: "Cecilia Mentor" }],
  };
  /** Her own pupil's request, over the delegation: she is a mentor of the pupil, and rektor decides. */
  const OVER_THE_DELEGATION = {
    ...REQUEST,
    id: "l-3",
    studentId: "p-sigrid",
    student: { id: "p-sigrid", name: "Sigrid Senast", className: "7A" },
    decides: "ADMIN",
    decidingMentors: [],
  };
  const decided = (request: typeof REQUEST, status: string, decidedById: string) => ({ ...request, status, decides: null as null, decidingMentors: [], decidedById });

  it("shows only the pending requests she is a deciding mentor of, and none of the rest of the school's", () => {
    who.role = "SCHOOL_ADMIN";
    state.inbox = { data: [OTHERS, REQUEST], isLoading: false, isError: false };
    renderPage();
    const list = screen.getByRole("region", { name: "Väntar på ditt beslut" });
    expect(within(list).getByText("Ella Elev")).toBeInTheDocument();
    expect(within(list).queryByText("Oskar Okänd")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Oskar Okänd/ })).not.toBeInTheDocument();
  });

  it("leaves out a pupil's request she is a mentor of but rektor decides, as a teacher is not handed it", () => {
    who.role = "SCHOOL_ADMIN";
    state.inbox = { data: [OVER_THE_DELEGATION, REQUEST], isLoading: false, isError: false };
    renderPage();
    const list = screen.getByRole("region", { name: "Väntar på ditt beslut" });
    expect(within(list).getByText("Ella Elev")).toBeInTheDocument();
    expect(within(list).queryByText("Sigrid Senast")).not.toBeInTheDocument();
  });

  it.each([["APPROVED", "Beviljad"], ["REJECTED", "Avslagen"]])("shows on the decided tab %s only what she decided herself", async (status, tab) => {
    who.role = "SCHOOL_ADMIN";
    state.inbox = {
      data: [decided(OTHERS, status, "t-cecilia"), decided(REQUEST, status, "t-anna"), decided({ ...REQUEST, id: "l-4", student: { id: "p-vera", name: "Vera Vid", className: "7A" } }, status, "a-rektor")],
      isLoading: false,
      isError: false,
    };
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: tab }));
    expect(screen.getAllByText("Ella Elev").length).toBeGreaterThan(0);
    // Not another mentor's, and not rektor's decision of her own pupil.
    expect(screen.queryByText("Oskar Okänd")).not.toBeInTheDocument();
    expect(screen.queryByText("Vera Vid")).not.toBeInTheDocument();
  });

  it("leaves out a pending request that still waits for a guardian's consent: a teacher's arm asks that it is complete", () => {
    who.role = "SCHOOL_ADMIN";
    const waiting = {
      ...REQUEST,
      id: "l-8",
      student: { id: "p-wilma", name: "Wilma Väntar", className: "7A" },
      consent: { required: true, state: "WAITING", mine: "NOT_ASKED", asked: 2, given: 1, waiting: 1 },
    };
    state.inbox = { data: [waiting, REQUEST], isLoading: false, isError: false };
    renderPage();
    const list = screen.getByRole("region", { name: "Väntar på ditt beslut" });
    expect(within(list).getByText("Ella Elev")).toBeInTheDocument();
    expect(within(list).queryByText("Wilma Väntar")).not.toBeInTheDocument();
  });

  it("shows a pending request whose consent is complete or not asked for", () => {
    who.role = "SCHOOL_ADMIN";
    const given = { ...REQUEST, id: "l-9", student: { id: "p-gunnel", name: "Gunnel Given", className: "7A" }, consent: { required: true, state: "GIVEN", mine: "NOT_ASKED", asked: 2, given: 2, waiting: 0 } };
    state.inbox = { data: [given, REQUEST], isLoading: false, isError: false };
    renderPage();
    const list = screen.getByRole("region", { name: "Väntar på ditt beslut" });
    expect(within(list).getByText("Gunnel Given")).toBeInTheDocument();
    expect(within(list).getByText("Ella Elev")).toBeInTheDocument();
  });

  it.each([["APPROVED", "Beviljad"], ["REJECTED", "Avslagen"]])(
    "leaves out on the decided tab %s a request she decided as administrator for a pupil she is not a mentor of",
    async (status, tab) => {
      // Rektor with the mark decides on /admin/leave when the school delegates nothing: decidedAs ADMIN, decidedById
      // her own id, for a pupil of any class. A teacher mentor's list holds only her decisions as the mentor, and
      // hers on this page are written as the administrator's, so "decided by me" alone would show her the school's.
      who.role = "SCHOOL_ADMIN";
      state.inbox = {
        data: [
          { ...decided(OTHERS, status, "t-anna"), decidedAs: "ADMIN" },
          { ...decided(REQUEST, status, "t-anna"), decidedAs: "ADMIN" },
        ],
        isLoading: false,
        isError: false,
      };
      const user = userEvent.setup();
      renderPage();
      await user.click(screen.getByRole("tab", { name: tab }));
      // Her own pupil's, decided by her as administrator, is hers; Oskar (9B, another mentor's) is not.
      expect(screen.getAllByText("Ella Elev").length).toBeGreaterThan(0);
      expect(screen.queryByText("Oskar Okänd")).not.toBeInTheDocument();
    },
  );

  it("says the inbox is empty, not that rektor decides, when none of the school's requests is hers", () => {
    who.role = "SCHOOL_ADMIN";
    state.inbox = { data: [OTHERS], isLoading: false, isError: false };
    renderPage();
    expect(screen.queryByText("Oskar Okänd")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Väntar på ditt beslut" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Rektor beslutar all ledighet/)).not.toBeInTheDocument();
  });

  describe("a list the gateway cut at its limit (LÅG-5 of the review of #329)", () => {
    // The gateway answers a list with the 200 newest requests of the tab; an administrator is handed the school's
    // and the page narrows it to hers afterwards, so an older request of hers can lie outside the answer.
    const school = (count: number) => Array.from({ length: count }, (_, at) => ({ ...OTHERS, id: `o-${at}` }));

    it("says the list may be cut off when the answer reached the limit, also when none of it is hers", () => {
      who.role = "SCHOOL_ADMIN";
      state.inbox = { data: school(200), isLoading: false, isError: false };
      renderPage();
      expect(screen.getByText("Listan kan vara avskuren")).toBeInTheDocument();
      expect(screen.getByText(/Skolan har minst 200 ansökningar i den här fliken, och sidan hämtar bara de 200 senaste/)).toBeInTheDocument();
      // Her own list is empty, and the page does not take that for "nothing waits for you" without saying why it may be so.
      expect(screen.getByText("Inga ansökningar väntar på dig")).toBeInTheDocument();
    });

    it("says nothing while the answer is shorter than the limit: then it is the whole school's", () => {
      who.role = "SCHOOL_ADMIN";
      state.inbox = { data: school(199), isLoading: false, isError: false };
      renderPage();
      expect(screen.queryByText("Listan kan vara avskuren")).not.toBeInTheDocument();
    });

    it("says nothing to a teacher, whose list the database narrowed before it was cut", () => {
      state.inbox = { data: school(200), isLoading: false, isError: false };
      renderPage();
      expect(screen.queryByText("Listan kan vara avskuren")).not.toBeInTheDocument();
    });
  });

  it("leaves a teacher's list as the gateway gave it: no second filter on the page", () => {
    // The gateway narrowed it already (and a decided tab holds the mentor's own decisions, which may
    // be a pupil she no longer mentors): what it sent is what is shown.
    state.inbox = { data: [OTHERS, REQUEST], isLoading: false, isError: false };
    renderPage();
    const list = screen.getByRole("region", { name: "Väntar på ditt beslut" });
    expect(within(list).getByText("Oskar Okänd")).toBeInTheDocument();
    expect(within(list).getByText("Ella Elev")).toBeInTheDocument();
  });
});

describe("Ledighet, the mentor's inbox", () => {
  it("says what rektor has delegated, and the request with the facts the mentor decides on", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Ledighet" })).toBeInTheDocument();
    expect(screen.getByText("Mentorn beslutar om ledighet på högst 3 skoldagar")).toBeInTheDocument();
    const list = screen.getByRole("region", { name: "Väntar på ditt beslut" });
    // Eleven days over sportlovet, two of them skoldagar; Bertil is the
    // other mentor, and the first decision stands.
    expect(within(list).getByText("2 skoldagar · Även Bertil Mentor kan besluta, och det första beslutet gäller")).toBeInTheDocument();
    expect(within(list).getByText("Ingen annan ledighet i läsåret 2026/27")).toBeInTheDocument();
    expect(within(list).getByText("Resa till mormor")).toBeInTheDocument();
    expect(within(list).getByText(/Ansökt av Vera Vårdnadshavare/)).toBeInTheDocument();
  });

  it("tells the mentor too, before the decision, that no one is told", async () => {
    state.inbox = {
      data: [{ ...REQUEST, requestedById: null, requestedBy: null, decisionNoticeReachesNobody: true }],
      isLoading: false,
      isError: false,
    };
    const user = userEvent.setup();
    renderPage();
    expect(screen.getByRole("button", { name: /^Bevilja Ella Elev/ })).toHaveAccessibleDescription(
      "Ingen får besked om beslutet i Rastra. Meddela hemmet.",
    );
    await user.click(screen.getByRole("button", { name: /^Avslå Ella Elev/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Ingen får besked om beslutet i Rastra.");
    expect(dialog).not.toHaveTextContent("Familjen får beskedet");
  });

  it("names the pupil as the one to tell where the pupil is of age", async () => {
    state.inbox = {
      data: [{ ...REQUEST, decisionNoticeReachesNobody: true, decisionNoticePupilOfAge: true }],
      isLoading: false,
      isError: false,
    };
    const user = userEvent.setup();
    renderPage();
    const told = "Ingen får besked om beslutet i Rastra. Meddela eleven.";
    expect(screen.getByRole("button", { name: /^Bevilja Ella Elev/ })).toHaveAccessibleDescription(told);
    await user.click(screen.getByRole("button", { name: /^Avslå Ella Elev/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(`${told} Ett beslut kan inte ändras efteråt.`);
  });

  it.each([
    [false, false, null],
    [true, false, "Ingen får besked om beslutet i Rastra. Meddela hemmet."],
    [true, true, "Ingen får besked om beslutet i Rastra. Meddela eleven."],
  ])("says with the decision when nobody was told (%s, of age %s)", async (nobody, ofAge, said) => {
    vi.mocked(toast.warning).mockClear();
    decide.mockResolvedValue({ absenceDays: 1, decisionNoticeReachesNobody: nobody, decisionNoticePupilOfAge: ofAge });
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: /^Bevilja Ella Elev/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    if (said === null) expect(toast.warning).not.toHaveBeenCalled();
    else expect(toast.warning).toHaveBeenCalledWith(said, { duration: 20_000 });
  });

  it("approves with the note, and says how many absence days it wrote", async () => {
    decide.mockResolvedValue({ absenceDays: 2 });
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole("textbox", { name: /Kommentar till beslutet/ }), "Trevlig resa");
    await user.click(screen.getByRole("button", { name: /^Bevilja Ella Elev/ }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith({ id: "l-1", status: "APPROVED", note: "Trevlig resa" }));
    expect(toast.success).toHaveBeenCalledWith("Beviljad — 2 frånvarodagar registrerade");
  });

  it("passes a request on to rektor only after asking, and says it went", async () => {
    refer.mockResolvedValue({ id: "l-1", referred: true });
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: /^Skicka till rektor Ella Elev/ }));
    const dialog = await screen.findByRole("dialog", { name: "Skicka ansökan för Ella Elev till rektor?" });
    expect(refer).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/Du ser den inte här efteråt/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Skicka till rektor" }));
    await waitFor(() => expect(refer).toHaveBeenCalledWith("l-1"));
    expect(toast.success).toHaveBeenCalledWith("Ansökan skickad till rektor");
  });

  it.each([
    ["a co-mentor or rektor decided first", new ApiError(409, "Leave request is already decided.", "LEAVE_REQUEST_DECIDED")],
    ["it is out of the mentor's reach", new ApiError(404, "Leave request not found.")],
  ])("says the request is no longer the mentor's when %s, never the gateway's English", async (_why, error) => {
    decide.mockRejectedValue(error);
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: /^Bevilja Ella Elev/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Ansökan är redan beslutad eller inte längre din att besluta. Listan är uppdaterad.",
      ),
    );
  });

  it("says the same of a referral that lost the race", async () => {
    refer.mockRejectedValue(new ApiError(409, "Leave request is already decided.", "LEAVE_REQUEST_DECIDED"));
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: /^Skicka till rektor Ella Elev/ }));
    const dialog = await screen.findByRole("dialog", { name: "Skicka ansökan för Ella Elev till rektor?" });
    await user.click(within(dialog).getByRole("button", { name: "Skicka till rektor" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Ansökan är redan beslutad eller inte längre din att besluta. Listan är uppdaterad.",
      ),
    );
  });

  it("says rektor decides everything at a school that delegates nothing, rather than that nothing waits", () => {
    state.inbox = { data: [], isLoading: false, isError: false };
    state.delegation = { data: { current: null, history: [] }, isLoading: false, isError: false };
    renderPage();
    expect(screen.getByRole("heading", { level: 2, name: "Rektor beslutar om all ledighet" })).toBeInTheDocument();
    expect(screen.queryByText("Inga ansökningar väntar på dig")).not.toBeInTheDocument();
  });

  it("says nothing waits when the school delegates and nothing is the mentor's", () => {
    state.inbox = { data: [], isLoading: false, isError: false };
    renderPage();
    expect(screen.getByRole("heading", { level: 2, name: "Inga ansökningar väntar på dig" })).toBeInTheDocument();
  });

  it("says nothing waits, never that rektor decides everything, while the delegation cannot be read", () => {
    state.inbox = { data: [], isLoading: false, isError: false };
    state.delegation = { data: undefined, isLoading: false, isError: true };
    renderPage();
    expect(screen.getByRole("heading", { level: 2, name: "Inga ansökningar väntar på dig" })).toBeInTheDocument();
    expect(screen.queryByText("Rektor beslutar om all ledighet")).not.toBeInTheDocument();
  });

  it("says the requests could not be read, never that nothing waits", () => {
    state.inbox = { data: undefined, isLoading: false, isError: true };
    renderPage();
    expect(screen.getByRole("heading", { level: 2, name: "Ansökningarna kunde inte hämtas" })).toBeInTheDocument();
    expect(screen.queryByText("Inga ansökningar väntar på dig")).not.toBeInTheDocument();
  });

  it("shows the mentor's own decision with its badge and no buttons", () => {
    state.inbox = {
      data: [
        {
          ...REQUEST,
          status: "APPROVED",
          decides: null,
          decidingMentors: [],
          decidedById: "t-anna",
          decidedAt: "2027-02-02T08:00:00.000Z",
          decisionNote: "Trevlig resa",
          decidedAs: "MENTOR",
          decidedByName: "Anna Mentor",
        },
      ],
      isLoading: false,
      isError: false,
    };
    renderPage();
    expect(screen.getByText("2 skoldagar · Beslutad av mentorn Anna Mentor")).toBeInTheDocument();
    expect(screen.getByText("Kommentar: Trevlig resa")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Bevilja/ })).not.toBeInTheDocument();
  });

  it("says nothing of the pupil's year on the mentor's own decision, whatever the answer carries", () => {
    // The gateway sends no year there (20261101090000): the pupil may have
    // changed class, and later leave is another mentor's. An answer that
    // still carries one, from a gateway before it, is not shown either.
    const decided = {
      ...REQUEST,
      status: "APPROVED",
      decides: null,
      decidingMentors: [],
      decidedById: "t-anna",
      decidedAt: "2027-02-02T08:00:00.000Z",
      decidedAs: "MENTOR",
      decidedByName: "Anna Mentor",
    };
    state.inbox = {
      data: [
        { ...decided, year: { ...REQUEST.year, approvedDays: 4, approvedRequests: 2, pendingRequests: 1 } },
        { ...decided, id: "l-2", year: null },
      ],
      isLoading: false,
      isError: false,
    };
    renderPage();
    expect(screen.getAllByText("2 skoldagar · Beslutad av mentorn Anna Mentor")).toHaveLength(2);
    expect(screen.queryByText(/läsåret 2026\/27|Läsåret 2026\/27/)).not.toBeInTheDocument();
  });
});

describe("Ledighet under the school's policy (Ledighetspolicy)", () => {
  it("adds nothing to a request that carries nothing", () => {
    renderPage();
    const row = screen.getByText("Resa till mormor").closest("li")!;
    expect(row).not.toHaveTextContent(/Kom sent|Kontakt under ledigheten|vårdnadshavare har samtyckt/);
  });

  it("shows the family's contact with the request, as name, relation and phone", () => {
    state.inbox = { data: [{ ...REQUEST, contact: { name: "Maria Ek", phone: "070-123 45 67", relation: "Mormor" } }], isLoading: false, isError: false };
    renderPage();
    expect(screen.getByText("Kontakt under ledigheten: Maria Ek (Mormor), 070-123 45 67")).toBeInTheDocument();
  });

  it("flags a request that came later than the school's minimum", () => {
    state.inbox = { data: [{ ...REQUEST, shortNotice: true }], isLoading: false, isError: false };
    renderPage();
    expect(screen.getByText("Kom sent: ansökan kom närmare första dagen än skolan har bestämt")).toBeInTheDocument();
  });

  it("decides a request whose guardians have all consented, with the count said and no name", async () => {
    decide.mockResolvedValue({ absenceDays: 2 });
    const user = userEvent.setup();
    state.inbox = {
      data: [{ ...REQUEST, consent: { required: true, state: "GIVEN", mine: "NOT_ASKED", asked: 2, given: 2, waiting: 0 } }],
      isLoading: false,
      isError: false,
    };
    renderPage();
    const row = screen.getByText("Resa till mormor").closest("li")!;
    expect(within(row).getByText("2 av 2 vårdnadshavare har samtyckt")).toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: /^Bevilja Ella Elev/ }));
    await waitFor(() => expect(decide).toHaveBeenCalled());
  });

  it("shows the contact and the flag on the mentor's own decided request too", () => {
    state.inbox = {
      data: [
        {
          ...REQUEST,
          status: "APPROVED",
          decides: null,
          decidedAs: "MENTOR",
          decidedByName: "Anna Mentor",
          shortNotice: true,
          contact: { name: "Maria Ek", phone: "070-123 45 67", relation: "Mormor" },
        },
      ],
      isLoading: false,
      isError: false,
    };
    renderPage();
    expect(screen.getByText("Kom sent: ansökan kom närmare första dagen än skolan har bestämt")).toBeInTheDocument();
    expect(screen.getByText("Kontakt under ledigheten: Maria Ek (Mormor), 070-123 45 67")).toBeInTheDocument();
  });
});
