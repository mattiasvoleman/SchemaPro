import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { GuardianChild } from "@/lib/guardian-queries";
import type { LeavePolicy, LeaveRequest, MySchool } from "@/lib/types";
import GuardianPage from "./page";

const NO_POLICY: LeavePolicy = { requireAllGuardians: false, minDaysAhead: null, shortNotice: "REFUSE", contact: "OFF" };
const NO_CONSENT: LeaveRequest["consent"] = { required: false, state: "NOT_REQUIRED", mine: "NOT_ASKED", asked: null, given: null, waiting: null };

/**
 * The guardian's start page and its "Undervisningstid" cards (timplan P4):
 * one card per child of the guardian's own, asked for by that child's id,
 * and none for any other role that opens the page. What a card says is
 * components/teaching-time-card.test.tsx's; which rows exist for the guardian
 * is RLS's (scripts/test/rls-policies.sql, section 26d).
 */

const state = vi.hoisted(() => ({
  role: "GUARDIAN",
  // The gateway's shape (GET /api/v1/family/children): no role, email or phone.
  children: [] as GuardianChild[],
  /** The guardian id each render asked useMyChildren for. */
  childrenAskedFor: [] as (string | null)[],
  reports: [] as Record<string, unknown>[],
  leaves: [] as Record<string, unknown>[],
  requestLeave: vi.fn(),
  refetchLeaves: vi.fn(),
  reportAbsence: vi.fn(),
  /** The children read again; the page asks when the gateway says a day has passed. */
  refetchChildren: vi.fn(),
  /** The read of the children as the query says it: not yet answered, or failed. */
  childrenLoading: false,
  childrenFailed: false,
  /** How often the list of reports was asked for. */
  reportsAsked: 0,
  /** What the school asks of a leave request (Ledighetspolicy); as delivered: nothing. */
  policy: undefined as LeavePolicy | undefined,
  answerConsent: vi.fn(),
  withdraw: vi.fn(),
  /** The names the line over the leave form was given, the children of age. */
  ofAgeSaid: [] as string[],
  /** The login's schools (Flera skolor per inloggning); none: one school. */
  schools: [] as MySchool[],
}));

vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({
    profile: {
      id: "g-1",
      authId: "a-1",
      schoolId: "s-1",
      role: state.role,
      firstName: "Gun",
      lastName: "Förälder",
      email: "gun@example.se",
      studentGroupId: null,
    },
    school: null,
    schools: state.schools,
  }),
}));
vi.mock("@/components/guardian/other-schools", () => ({
  OtherSchools: ({ schools }: { schools: MySchool[] }) => (
    <p>other-schools {schools.map((school) => school.schoolName).join(",")}</p>
  ),
}));
// "Gallrat före": nothing gallrat in these rows.
vi.mock("@/lib/retention-queries", () => ({ usePurgedBefore: () => ({ of: () => null }) }));
vi.mock("@/lib/guardian-queries", () => ({
  useMyChildren: (guardianUserId: string | null) => {
    state.childrenAskedFor.push(guardianUserId);
    return { data: state.children, isLoading: state.childrenLoading, isError: state.childrenFailed, refetch: state.refetchChildren };
  },
  useAbsenceReports: () => {
    state.reportsAsked += 1;
    return { data: state.reports };
  },
  useLeaveRequests: () => ({ data: state.leaves, refetch: state.refetchLeaves }),
  useRereadLeaveRequests: () => (refetch: () => unknown) => refetch(),
  useAbsenceReportActions: () => ({ report: { isPending: false, mutateAsync: state.reportAbsence }, remove: { isPending: false } }),
  useLeaveRequestActions: () => ({ request: { isPending: false, mutateAsync: state.requestLeave } }),
}));
vi.mock("@/lib/leave-policy-queries", () => ({ useLeavePolicy: () => ({ data: state.policy }) }));
vi.mock("@/lib/leave-consent-queries", () => ({
  useAnswerLeaveConsent: () => ({ isPending: false, mutateAsync: state.answerConsent }),
  useWithdrawLeave: () => ({ isPending: false, mutateAsync: state.withdraw }),
}));
vi.mock("@/components/teaching-time-card", () => ({
  TeachingTimeCard: ({ studentId, childName }: { studentId: string; childName?: string }) => (
    <p>teaching-time {studentId} {childName}</p>
  ),
}));
vi.mock("@/components/guardian/child-schedule", () => ({
  ChildSchedule: ({ childList }: { childList: { id: string; firstName: string }[] }) => (
    <p>child-schedule {childList.map((child) => child.id).join(",")}</p>
  ),
}));
// Kommande, its own lazy file with its own test (components/coming/family-coming-card.test.tsx); it asks the gateway itself.
vi.mock("@/components/coming/family-coming-card", () => ({
  FamilyComingCard: ({ childList, ofAgeNames }: { childList: { id: string; name: string }[]; ofAgeNames?: string[] }) => (
    <p data-names={childList.map((child) => child.name).join("|")}>coming {childList.map((child) => child.id).join(",")} of-age {(ofAgeNames ?? []).join(",")}</p>
  ),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The calendar is its own spec's (components/ui/date-field.test.tsx); here a
// field is the bounds the page gives it.
vi.mock("@/components/ui/date-field", () => ({
  DateField: (props: { id: string; label?: string; value: string; min?: string; max?: string; onChange: (value: string) => void }) => (
    <input
      id={props.id}
      aria-label={props.label}
      value={props.value}
      data-min={props.min ?? ""}
      data-max={props.max ?? ""}
      onChange={(event) => props.onChange(event.target.value)}
    />
  ),
}));
// The delete confirmation is a lazy chunk; here it never arrives.
vi.mock("@/components/ui/confirm-dialog", () => {
  throw new Error("Failed to fetch dynamically imported module: /_next/static/chunks/confirm-dialog.js");
});
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => (key: string, values?: { names?: string }) => {
    if (key === "leaveChildrenOfAge") state.ofAgeSaid.push(values?.names ?? "");
    return `${namespace}.${key}`;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  state.schools = [];
  state.reports = [];
  state.childrenAskedFor = [];
  state.leaves = [];
  state.policy = NO_POLICY;
  state.childrenLoading = false;
  state.childrenFailed = false;
  state.reportsAsked = 0;
  state.requestLeave.mockResolvedValue({ id: "l-new", studentId: "c-1", status: "PENDING", consentRequired: false, shortNotice: false });
  state.answerConsent.mockResolvedValue({ id: "l-1", answer: "GIVEN", state: "WAITING" });
  state.withdraw.mockResolvedValue({ id: "l-1", status: "WITHDRAWN" });
  state.role = "GUARDIAN";
  state.children = [
    { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7a" },
    { linkId: "l-2", id: "c-2", firstName: "Bo", lastName: "Elev", isActive: true, studentGroupId: "g-7a" },
  ];
});

describe("what was reported about a child who has left", () => {
  it("stays listed under the child's name, beside a child the forms still offer", async () => {
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: false, studentGroupId: "g-7a" },
      { linkId: "l-2", id: "c-2", firstName: "Bo", lastName: "Elev", isActive: true, studentGroupId: "g-7a" },
    ];
    state.reports = [{ id: "r-1", studentId: "c-1", reportedById: "g-1", date: "2026-10-19", startTime: null, endTime: null, type: "SICK", note: null, removable: false }];
    render(<GuardianPage />);
    await screen.findByText("guardian.reportsTitle");
    expect(screen.getByText("Alva Elev")).toBeInTheDocument();
    const options = [...(document.getElementById("absence-child") as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(["c-2"]);
    // The child who left is the first of the two: what is sent must still be about the one the form shows.
    state.reportAbsence.mockResolvedValue({ id: "r-2" });
    await userEvent.click(screen.getByRole("button", { name: "guardian.reportSubmit" }));
    expect(state.reportAbsence).toHaveBeenCalledWith(expect.objectContaining({ studentId: "c-2" }));
  });

  it("says why a report in another's name cannot be taken back, without saying whose it is", async () => {
    state.children = [{ linkId: "l-2", id: "c-2", firstName: "Bo", lastName: "Elev", isActive: true, studentGroupId: "g-7a" }];
    const row = (id: string, more: object) => ({ id, studentId: "c-2", reportedById: "x", date: "2026-10-19", startTime: null, endTime: null, type: "SICK", note: null, ...more });
    state.reports = [row("r-1", { removable: false, byOther: true }), row("r-2", { removable: false }), row("r-3", { removable: true, byOther: true })];
    render(<GuardianPage />);
    await screen.findByText("guardian.reportsTitle");
    expect(screen.getAllByText("guardian.reportedByOther")).toHaveLength(1);
  });

  it("does not name a child of age who has left in the line over the leave form", async () => {
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: false, studentGroupId: "g-7a", ofAge: true },
      { linkId: "l-2", id: "c-2", firstName: "Bo", lastName: "Elev", isActive: true, studentGroupId: "g-7a" },
    ];
    state.ofAgeSaid = [];
    render(<GuardianPage />);
    await screen.findByText("guardian.leaveTitle");
    expect(screen.queryByText("guardian.leaveChildrenOfAge")).not.toBeInTheDocument();
  });
});

describe("the guardian's leave requests", () => {
  const leave = (id: string, status: string, decidedAs: string | null) => ({
    id,
    studentId: "c-1",
    requestedById: "g-1",
    startDate: "2026-10-19",
    endDate: "2026-10-21",
    reason: `Resa ${id}`,
    status,
    decidedById: null,
    decidedAt: null,
    decisionNote: null,
    decidedAs,
    createdAt: "2026-10-10T08:00:00.000Z",
    shortNotice: false,
    contact: null,
    consent: NO_CONSENT,
  });

  it("says who decided: the mentor or rektor, and nothing while it waits or for an older decision", async () => {
    state.leaves = [
      leave("l-mentor", "APPROVED", "MENTOR"),
      leave("l-rektor", "REJECTED", "ADMIN"),
      leave("l-old", "APPROVED", null),
      leave("l-pending", "PENDING", null),
    ];
    render(<GuardianPage />);
    expect(await screen.findByText("Resa l-mentor")).toBeInTheDocument();
    expect(screen.getAllByText("guardian.decidedByMentor")).toHaveLength(1);
    expect(screen.getAllByText("guardian.decidedByRektor")).toHaveLength(1);
  });

  it.each([
    ["more than a year", new ApiError(400, "A leave request covers at most 366 days.", "LEAVE_REQUEST_TOO_LONG", { days: 366 }), "guardian.leaveTooLong"],
    ["an end before the start", new ApiError(400, "endDate must not be before startDate.", "LEAVE_REQUEST_ENDS_BEFORE_START"), "guardian.leaveEndsBeforeStart"],
  ])("says in the guardian's language what the gateway refused for %s, never its English", async (_what, error, said) => {
    state.requestLeave.mockRejectedValue(error);
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.type(screen.getByRole("textbox", { name: "guardian.reason" }), "Familjeresa");
    await user.click(screen.getByRole("button", { name: /guardian.leaveSubmit/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said));
    expect(toast.error).not.toHaveBeenCalledWith(error.message);
  });

  it.each([
    ["arrived", true, "guardian.leaveArrived"],
    ["notListed", false, "guardian.leaveNotListed"],
  ])("reads the list before it speaks where a request got no answer (%s)", async (_what, listed, said) => {
    state.requestLeave.mockRejectedValue(new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE"));
    state.refetchLeaves.mockImplementation(async () => {
      const sent = state.requestLeave.mock.calls.at(-1)![0] as Record<string, string>;
      return { data: listed ? [{ ...sent, id: "l-new", status: "PENDING" }] : [], isError: false };
    });
    const user = userEvent.setup();
    render(<GuardianPage />);
    const reason = screen.getByRole("textbox", { name: "guardian.reason" });
    await user.type(reason, "Familjeresa");
    await user.click(screen.getByRole("button", { name: /guardian.leaveSubmit/ }));
    await waitFor(() => expect(listed ? toast.success : toast.error).toHaveBeenCalledWith(said));
    expect(reason).toHaveValue(listed ? "" : "Familjeresa");
    expect(state.refetchLeaves).toHaveBeenCalledTimes(1);
  });

  const sendOne = async () => {
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.type(screen.getByRole("textbox", { name: "guardian.reason" }), "Familjeresa");
    await user.click(screen.getByRole("button", { name: /guardian.leaveSubmit/ }));
  };

  it.each([
    ["the list does not have it", { data: [], isError: false }, "guardian.leaveNotListed"],
    ["the list cannot be read either", { data: [], isError: true }, "guardian.leaveNoAnswer"],
  ])("says one thing and no more where %s", async (_what, read, said) => {
    state.requestLeave.mockRejectedValue(new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE"));
    state.refetchLeaves.mockResolvedValue(read);
    await sendOne();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said));
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "guardian.reason" })).toHaveValue("Familjeresa");
  });

  it("keeps the button busy until the list has been read", async () => {
    let answer!: (read: { data: unknown[]; isError: boolean }) => void;
    state.requestLeave.mockRejectedValue(new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE"));
    state.refetchLeaves.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await sendOne();
    expect(await screen.findByRole("button", { name: /guardian.sending/ })).toBeDisabled();
    answer({ data: [], isError: false });
    await waitFor(() => expect(screen.getByRole("button", { name: /guardian.leaveSubmit/ })).toBeEnabled());
  });

  it("offers no last day before the first, or more than a year after it", () => {
    render(<GuardianPage />);
    const start = (document.getElementById("leave-start") as HTMLInputElement).value;
    const end = document.getElementById("leave-end") as HTMLInputElement;
    const year = new Date(Date.parse(`${start}T00:00:00Z`) + 365 * 86_400_000).toISOString().slice(0, 10);
    expect(end.dataset["min"]).toBe(start);
    expect(end.dataset["max"]).toBe(year);
  });
});

/**
 * Ledighetspolicy (K4) on the page: the form asks and explains only what the
 * school's policy says, and the list says only what a request carries. The
 * words of each part are components/guardian/leave-extras.test.tsx's, with the
 * real messages; here the keys stand for them.
 */
describe("the leave form and list under the school's policy (Ledighetspolicy)", () => {
  const FULL = { name: "Maria Ek", phone: "070-123 45 67", relation: "Mormor" };
  const fill = async (user: ReturnType<typeof userEvent.setup>, contact = FULL) => {
    await user.type(await screen.findByRole("textbox", { name: "guardian.leavePolicy.contactName" }), contact.name);
    await user.type(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactPhone" }), contact.phone);
    await user.type(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactRelation" }), contact.relation);
  };
  const submit = () => screen.getByRole("button", { name: /guardian.leaveSubmit/ });

  it("asks and explains nothing more as delivered, and sends exactly the request it always did", async () => {
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.type(screen.getByRole("textbox", { name: "guardian.reason" }), "Familjeresa");
    expect(screen.queryByText(/^guardian\.leavePolicy/)).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /guardian.leavePolicy/ })).not.toBeInTheDocument();
    await user.click(submit());
    await waitFor(() => expect(state.requestLeave).toHaveBeenCalledTimes(1));
    expect(Object.keys(state.requestLeave.mock.calls[0]![0] as object).sort()).toEqual(["endDate", "reason", "startDate", "studentId"]);
    expect(toast.success).toHaveBeenCalledWith("guardian.leaveSubmitted");
  });

  it("explains the minimum, and what a later request meets: refused, or flagged for whoever decides", async () => {
    state.policy = { ...NO_POLICY, minDaysAhead: 14, shortNotice: "REFUSE" };
    const { unmount } = render(<GuardianPage />);
    expect(await screen.findByText(/guardian.leavePolicy.minAhead/)).toHaveTextContent("guardian.leavePolicy.refuse");
    unmount();
    state.policy = { ...NO_POLICY, minDaysAhead: 14, shortNotice: "FLAG" };
    render(<GuardianPage />);
    const line = await screen.findByText(/guardian.leavePolicy.minAhead/);
    expect(line).toHaveTextContent("guardian.leavePolicy.flag");
    expect(line).not.toHaveTextContent("guardian.leavePolicy.refuse");
  });

  it("says that every guardian is asked to consent when the school asks them to", async () => {
    state.policy = { ...NO_POLICY, requireAllGuardians: true };
    render(<GuardianPage />);
    expect(await screen.findByText("guardian.leavePolicy.allGuardians")).toBeInTheDocument();
    expect(screen.queryByText("guardian.leavePolicy.contactLegend")).not.toBeInTheDocument();
  });

  it("holds the request back until a required contact is whole, and then sends it trimmed and clears it", async () => {
    state.policy = { ...NO_POLICY, contact: "REQUIRED" };
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.type(screen.getByRole("textbox", { name: "guardian.reason" }), "Familjeresa");
    expect(await screen.findByText("guardian.leavePolicy.contactLegend")).toBeInTheDocument();
    // Required, said in words, and on each field for assistive technology.
    expect(screen.getByRole("group")).toHaveAccessibleName(/guardian.leavePolicy.contactLegend.*guardian.leavePolicy.contactRequired/);
    expect(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactName" })).toBeRequired();
    expect(submit()).toBeDisabled();

    await user.type(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactName" }), "  Maria Ek ");
    await user.type(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactPhone" }), "070-123 45 67");
    expect(submit()).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactRelation" }), "Mormor");
    expect(submit()).toBeEnabled();

    await user.click(submit());
    await waitFor(() => expect(state.requestLeave).toHaveBeenCalledTimes(1));
    expect(state.requestLeave.mock.calls[0]![0]).toMatchObject({
      reason: "Familjeresa",
      contactName: "Maria Ek",
      contactPhone: "070-123 45 67",
      contactRelation: "Mormor",
    });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactName" })).toHaveValue(""));
  });

  it("lets an optional contact be left out, but not given in part or with a phone number the gateway would refuse", async () => {
    state.policy = { ...NO_POLICY, contact: "OPTIONAL" };
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.type(screen.getByRole("textbox", { name: "guardian.reason" }), "Familjeresa");
    expect((await screen.findByText("guardian.leavePolicy.contactLegend")).closest("legend")).toHaveTextContent("common.optional");
    expect(submit()).toBeEnabled();

    await user.type(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactName" }), "Maria Ek");
    expect(submit()).toBeDisabled();
    // Told once the reader has left the fields, not while the others are still to be typed.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(await screen.findByRole("alert")).toHaveTextContent("guardian.leaveContactIncomplete");

    await user.type(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactPhone" }), "ring mig");
    await user.type(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactRelation" }), "Mormor");
    expect(submit()).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent("guardian.leavePolicy.contactPhoneInvalid");
    await user.clear(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactPhone" }));
    await user.type(screen.getByRole("textbox", { name: "guardian.leavePolicy.contactPhone" }), "070-123 45 67");
    expect(submit()).toBeEnabled();
  });

  it("sends no contact the school does not ask for, even if one was typed before the policy changed", async () => {
    state.policy = { ...NO_POLICY, contact: "OPTIONAL" };
    const user = userEvent.setup();
    const { rerender } = render(<GuardianPage />);
    await fill(user);
    state.policy = NO_POLICY;
    rerender(<GuardianPage />);
    await user.type(screen.getByRole("textbox", { name: "guardian.reason" }), "Familjeresa");
    await user.click(submit());
    await waitFor(() => expect(state.requestLeave).toHaveBeenCalledTimes(1));
    expect(Object.keys(state.requestLeave.mock.calls[0]![0] as object)).not.toContain("contactName");
  });

  it("tells a request that asked for consent from one that did not", async () => {
    state.requestLeave.mockResolvedValue({ id: "l-new", studentId: "c-1", status: "PENDING", consentRequired: true, shortNotice: false });
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.type(screen.getByRole("textbox", { name: "guardian.reason" }), "Familjeresa");
    await user.click(submit());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("guardian.leaveSubmittedConsent"));
  });

  it.each([
    ["too late", new ApiError(400, "The school asks for a leave request at least 14 days before the first day.", "LEAVE_REQUEST_TOO_LATE", { days: 14 }), "guardian.leaveTooLate"],
    ["no contact", new ApiError(400, "The school requires a contact.", "LEAVE_CONTACT_REQUIRED"), "guardian.leaveContactRequired"],
    ["a contact in part", new ApiError(400, "The contact is incomplete.", "LEAVE_CONTACT_INCOMPLETE"), "guardian.leaveContactIncomplete"],
  ])("says in the guardian's language what the gateway refused for %s", async (_what, error, said) => {
    state.requestLeave.mockRejectedValue(error);
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.type(screen.getByRole("textbox", { name: "guardian.reason" }), "Familjeresa");
    await user.click(submit());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said));
    expect(toast.error).not.toHaveBeenCalledWith(error.message);
  });

  // Filed by the child's other guardian by default: what the signed-in guardian filed themselves is theirs to take back (below).
  const asked = (id: string, over: Partial<LeaveRequest>) => ({
    id,
    studentId: "c-1",
    requestedById: "g-2",
    startDate: "2026-10-19",
    endDate: "2026-10-21",
    reason: `Resa ${id}`,
    status: "PENDING",
    decidedById: null,
    decidedAt: null,
    decisionNote: null,
    decidedAs: null,
    createdAt: "2026-10-10T08:00:00.000Z",
    shortNotice: false,
    contact: null,
    consent: NO_CONSENT,
    ...over,
  });

  it("adds nothing to a request that carries nothing, and says what the others carry", async () => {
    state.leaves = [
      asked("l-plain", {}),
      asked("l-waiting", { consent: { ...NO_CONSENT, required: true, state: "WAITING" } }),
      asked("l-contact", { contact: FULL }),
      asked("l-ended", { status: "GUARDIAN_DECLINED", consent: { ...NO_CONSENT, required: true, state: "REFUSED" } }),
    ];
    render(<GuardianPage />);
    expect(await screen.findByText("guardian.consent.waiting")).toBeInTheDocument();
    expect(screen.getByText("guardian.consent.declined")).toBeInTheDocument();
    expect(screen.getByText("guardian.contactTitle")).toBeInTheDocument();
    const plain = screen.getByText("Resa l-plain").closest("li")!;
    expect(plain.querySelectorAll("p")).toHaveLength(2);
    // The ended request has its own status, in words.
    expect(screen.getByText("Resa l-ended").closest("li")).toHaveTextContent("guardian.statusGUARDIAN_DECLINED");
  });

  it("takes a guardian's yes from the list and says it was recorded", async () => {
    state.leaves = [asked("l-ask", { consent: { ...NO_CONSENT, required: true, state: "WAITING", mine: "WAITING" } })];
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.click(await screen.findByRole("button", { name: "guardian.consent.yesNamed" }));
    await waitFor(() => expect(state.answerConsent).toHaveBeenCalledWith({ id: "l-ask", consent: true }));
    expect(toast.success).toHaveBeenCalledWith("guardian.consent.answeredYes");
  });

  it("offers taking back on the requests the signed-in guardian filed that still wait, and on no other", async () => {
    state.leaves = [
      asked("l-mine", { requestedById: "g-1" }),
      asked("l-theirs", {}),
      asked("l-decided", { requestedById: "g-1", status: "APPROVED" }),
      asked("l-taken", { requestedById: "g-1", status: "WITHDRAWN" }),
    ];
    render(<GuardianPage />);
    const mine = (await screen.findByText("Resa l-mine")).closest("li")!;
    expect(within(mine).getByRole("button", { name: "guardian.withdraw.named" })).toBeInTheDocument();
    for (const id of ["l-theirs", "l-decided", "l-taken"]) {
      expect(within(screen.getByText(`Resa ${id}`).closest("li")!).queryByRole("button", { name: "guardian.withdraw.named" })).not.toBeInTheDocument();
    }
    // A request that was taken back says so in words.
    expect(screen.getByText("Resa l-taken").closest("li")).toHaveTextContent("guardian.statusWITHDRAWN");
  });

  it("asks before it takes a request back, and sends the request's own id", async () => {
    state.leaves = [asked("l-mine", { requestedById: "g-1" })];
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.click(await screen.findByRole("button", { name: "guardian.withdraw.named" }));
    expect(state.withdraw).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^guardian\.withdraw\.confirm/ }));
    await waitFor(() => expect(state.withdraw).toHaveBeenCalledWith("l-mine"));
    expect(toast.success).toHaveBeenCalledWith("guardian.withdraw.done");
  });
});

describe("the guardian's Undervisningstid cards", () => {
  it("shows one card per child, each asked for by the child's own id", async () => {
    render(<GuardianPage />);
    expect(await screen.findByText("teaching-time c-1 Alva")).toBeInTheDocument();
    expect(screen.getByText("teaching-time c-2 Bo")).toBeInTheDocument();
  });

  it("asks for none when another role opens the page", async () => {
    state.role = "SCHOOL_ADMIN";
    render(<GuardianPage />);
    expect(await screen.findByText("guardian.reportTitle")).toBeInTheDocument();
    expect(screen.queryByText(/^teaching-time/)).not.toBeInTheDocument();
  });

  it("asks for none for a guardian without children, whose page says so", () => {
    state.children = [];
    render(<GuardianPage />);
    expect(screen.getByText("guardian.noChildrenTitle")).toBeInTheDocument();
    expect(screen.queryByText(/^teaching-time/)).not.toBeInTheDocument();
  });
});

/**
 * The children come from the gateway (GET /api/v1/family/children), which
 * answers a guardian and refuses every other role. Another role that opens
 * the page must not ask, or it would read a refusal as a failed load.
 */
describe("the children read", () => {
  it("is asked as the signed-in guardian", () => {
    render(<GuardianPage />);
    expect(state.childrenAskedFor).not.toHaveLength(0);
    expect(state.childrenAskedFor.every((id) => id === "g-1")).toBe(true);
  });

  it("is not asked when another role opens the page", () => {
    state.role = "SCHOOL_ADMIN";
    render(<GuardianPage />);
    expect(state.childrenAskedFor).not.toHaveLength(0);
    expect(state.childrenAskedFor.every((id) => id === null)).toBe(true);
  });
});

describe("a child of age (K6b)", () => {
  const options = (id: string) => [...(document.getElementById(id) as HTMLSelectElement).options].map((o) => o.value);

  it("is left out of the leave form and of the absence report, with a line in each that says why", async () => {
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7a", ofAge: true },
      { linkId: "l-2", id: "c-2", firstName: "Bo", lastName: "Elev", isActive: true, studentGroupId: "g-7a", ofAge: false },
    ];
    render(<GuardianPage />);
    expect(await screen.findByText("guardian.leaveChildrenOfAge")).toBeInTheDocument();
    expect(screen.getByText("guardian.reportChildrenOfAge")).toBeInTheDocument();
    expect(options("leave-child")).toEqual(["c-2"]);
    expect(options("absence-child")).toEqual(["c-2"]);
  });

  it("leaves neither form where every child is of age", async () => {
    state.children = [{ linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7a", ofAge: true }];
    render(<GuardianPage />);
    expect(await screen.findByText("guardian.leaveChildrenOfAge")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /guardian.leaveSubmit/ })).toBeNull();
    expect(screen.getByText("guardian.reportChildrenOfAge")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /guardian.reportSubmit/ })).toBeNull();
  });
});

/**
 * The "Schema" card (elev- och vårdnadshavarytan): one card for the
 * guardian's own children, lazily loaded, and none for any other role. What it
 * shows is components/guardian/child-schedule.test.tsx's.
 */
describe("the children in the form's two choices", () => {
  const rows = (id: string) => [...(document.getElementById(id) as HTMLSelectElement).options].map((o) => o.textContent);

  it("are named as everywhere, two with the same first and last name never alike, and one who has left is offered in neither", async () => {
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7a", className: "7A" },
      { linkId: "l-2", id: "c-2", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7b", className: "7B" },
      { linkId: "l-3", id: "c-3", firstName: "Alva", lastName: "Elev", isActive: false, studentGroupId: null, className: null },
      { linkId: "l-4", id: "c-4", firstName: "Bo", lastName: "Elev", isActive: true, studentGroupId: "g-7a", className: "7A" },
    ];
    render(<GuardianPage />);
    await screen.findByText("guardian.reportTitle");
    const said = ["Alva Elev, 7A", "Alva Elev, 7B", "Bo"];
    expect(rows("absence-child")).toEqual(said);
    expect(rows("leave-child")).toEqual(said);
  });

  it("names the child offered for leave and the one of age in full where they share the first name", async () => {
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7a" },
      { linkId: "l-2", id: "c-2", firstName: "Alva", lastName: "Nord", isActive: true, studentGroupId: "g-7a", ofAge: true },
    ];
    state.ofAgeSaid = [];
    render(<GuardianPage />);
    await screen.findByText("guardian.reportTitle");
    expect(rows("leave-child")).toEqual(["Alva Elev"]);
    expect(rows("absence-child")).toEqual(["Alva Elev"]);
    expect(state.ofAgeSaid.at(-1)).toBe("Alva Nord");
  });

  it("are told apart in the lists of what was sent too, where two share the first and last name", async () => {
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7a", className: "7A" },
      { linkId: "l-2", id: "c-2", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7b", className: "7B" },
    ];
    state.reports = [
      { id: "r-1", studentId: "c-2", reportedById: "g-1", date: "2099-03-02", startTime: null, endTime: null, type: "SICK", note: null, createdAt: "2099-03-01T08:00:00Z" },
    ];
    state.leaves = [
      { id: "lv-1", studentId: "c-1", requestedById: "g-1", startDate: "2099-03-09", endDate: "2099-03-09", reason: "Resa", status: "PENDING", decidedById: null, decidedAt: null, decisionNote: null, decidedAs: null, createdAt: "2099-03-01T08:00:00Z", shortNotice: false, contact: null, consent: NO_CONSENT },
    ];
    render(<GuardianPage />);
    await screen.findByText("guardian.reportTitle");
    expect(screen.getByText("Alva Elev, 7B", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Alva Elev, 7A", { selector: "span" })).toBeInTheDocument();
  });
});

describe("the guardian's Kommande card", () => {
  it("offers the children not of age and names those who are, leaving out who has left", async () => {
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7a" },
      { linkId: "l-2", id: "c-2", firstName: "Bo", lastName: "Elev", isActive: true, studentGroupId: "g-7a", ofAge: true },
      { linkId: "l-3", id: "c-3", firstName: "Cleo", lastName: "Elev", isActive: false, studentGroupId: "g-7a" },
    ];
    render(<GuardianPage />);
    const card = await screen.findByText("coming c-1 of-age Bo");
    // Below the absence report and what was reported, above the leave form.
    const after = (first: Node, second: Node) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(document.getElementById("absence-reports")!, card)).toBe(true);
    expect(after(card, document.getElementById("leave-request")!)).toBe(true);
  });

  it("names two children with the same first name in full, also one who is of age, and the others by the first name", async () => {
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: true, studentGroupId: "g-7a" },
      { linkId: "l-2", id: "c-2", firstName: "Alva", lastName: "Nord", isActive: true, studentGroupId: "g-7a", ofAge: true },
      { linkId: "l-3", id: "c-3", firstName: "Bo", lastName: "Elev", isActive: true, studentGroupId: "g-7a" },
    ];
    render(<GuardianPage />);
    const card = await screen.findByText("coming c-1,c-3 of-age Alva Nord");
    expect(card).toHaveAttribute("data-names", "Alva Elev|Bo");
    expect(await screen.findByText("teaching-time c-1 Alva Elev")).toBeInTheDocument();
    expect(screen.getByText("teaching-time c-3 Bo")).toBeInTheDocument();
  });

  it("is not there for another role", async () => {
    state.role = "SCHOOL_ADMIN";
    render(<GuardianPage />);
    expect(await screen.findByText("guardian.reportTitle")).toBeInTheDocument();
    expect(screen.queryByText(/^coming /)).not.toBeInTheDocument();
  });
});

describe("the guardian's Schema card", () => {
  it("is given exactly the guardian's own children", async () => {
    render(<GuardianPage />);
    expect(await screen.findByText("child-schedule c-1,c-2")).toBeInTheDocument();
  });

  it("leaves out a child who has left, whose week the gateway never answers, and is not there when every child has", async () => {
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: false, studentGroupId: "g-7a" },
      { linkId: "l-2", id: "c-2", firstName: "Bo", lastName: "Elev", isActive: true, studentGroupId: "g-7a" },
    ];
    const { unmount } = render(<GuardianPage />);
    expect(await screen.findByText("child-schedule c-2")).toBeInTheDocument();
    expect(screen.getByText("guardian.subtitle")).toBeInTheDocument();
    expect(screen.queryByText("guardian.allLeft")).not.toBeInTheDocument();
    unmount();
    state.children = [
      { linkId: "l-1", id: "c-1", firstName: "Alva", lastName: "Elev", isActive: false, studentGroupId: "g-7a" },
    ];
    render(<GuardianPage />);
    // What was reported and applied for stays; nothing new is offered about a child who has left.
    expect(await screen.findByText("guardian.reportsTitle")).toBeInTheDocument();
    expect(screen.getByText("guardian.leavesTitle")).toBeInTheDocument();
    expect(screen.queryByText("guardian.reportTitle")).not.toBeInTheDocument();
    expect(screen.queryByText("guardian.leaveTitle")).not.toBeInTheDocument();
    expect(screen.queryByText(/^child-schedule/)).not.toBeInTheDocument();
    // Where the forms would be the page says why there are none, and the subtitle invites to nothing.
    expect(screen.getByText("guardian.allLeft")).toBeInTheDocument();
    expect(screen.getByText("guardian.subtitleAllLeft")).toBeInTheDocument();
    expect(screen.queryByText("guardian.subtitle")).not.toBeInTheDocument();
  });

  it("is not there for another role or for a guardian without children", async () => {
    state.role = "SCHOOL_ADMIN";
    const { unmount } = render(<GuardianPage />);
    expect(await screen.findByText("guardian.reportTitle")).toBeInTheDocument();
    expect(screen.queryByText(/^child-schedule/)).not.toBeInTheDocument();
    unmount();
    state.role = "GUARDIAN";
    state.children = [];
    render(<GuardianPage />);
    expect(screen.queryByText(/^child-schedule/)).not.toBeInTheDocument();
  });
});

/*
 * "Today" for a report or a leave is the child's school's day as the gateway
 * said it (schoolToday, removable), not the browser's: in New York at 20:00
 * Stockholm is already on tomorrow, in Bangkok at 03:00 still on yesterday.
 * The days below are far from any browser's today, so the page can only have
 * them from the gateway.
 */
describe("the school's day, not the browser's", () => {
  const report = (id: string, date: string, removable?: boolean) => ({
    id, studentId: "c-1", reportedById: "g-1", date, startTime: null, endTime: null, type: "SICK", note: null,
    createdAt: "2026-10-01T08:00:00Z", ...(removable === undefined ? {} : { removable }),
  });

  it("starts the report and the leave on the child's school's today, and offers no day before it", () => {
    state.children = [{ ...state.children[0]!, schoolToday: "2099-03-02" }, state.children[1]!];
    render(<GuardianPage />);
    const day = document.getElementById("absence-date") as HTMLInputElement;
    const start = document.getElementById("leave-start") as HTMLInputElement;
    expect([day.value, day.dataset["min"]]).toEqual(["2099-03-02", "2099-03-02"]);
    expect([start.value, start.dataset["min"]]).toEqual(["2099-03-02", "2099-03-02"]);
    expect((document.getElementById("leave-end") as HTMLInputElement).value).toBe("2099-03-02");
  });

  it("offers a withdrawal exactly where the gateway says one is possible", () => {
    // Every browser calls 2099 future and 2000 past; the gateway says the opposite.
    state.reports = [
      report("r-future", "2099-03-02", false),
      report("r-past", "2000-01-03", true),
      report("r-past-too", "2000-01-04", true),
    ];
    render(<GuardianPage />);
    expect(screen.getAllByRole("button", { name: "guardian.deleteReportNamed" })).toHaveLength(2);
  });

  it("decides by the child's today when an older gateway says nothing", () => {
    state.children = [{ ...state.children[0]!, schoolToday: "2099-03-02" }, state.children[1]!];
    state.reports = [report("r-today", "2099-03-02"), report("r-before", "2099-03-01")];
    render(<GuardianPage />);
    expect(screen.getAllByRole("button", { name: "guardian.deleteReportNamed" })).toHaveLength(1);
  });
});

describe("the guardian's delete confirmation", () => {
  it("says in the reader's language that it could not be opened when its chunk does not arrive", async () => {
    state.reports = [
      { id: "r-1", studentId: "c-1", reportedById: "g-1", date: "2099-03-02", startTime: null, endTime: null, type: "SICK", note: null, createdAt: "2099-03-01T08:00:00Z" },
    ];
    const user = userEvent.setup();
    render(<GuardianPage />);
    await user.click(screen.getByRole("button", { name: "guardian.deleteReportNamed" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("common.confirmLoadFailed"));
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining("dynamically imported module"));
  });
});

describe("a guardian with children at another school (Flera skolor per inloggning)", () => {
  const school = (name: string, extra: Partial<MySchool>): MySchool => ({
    schoolId: `${name}-id`,
    schoolName: name,
    role: "GUARDIAN",
    adminProfile: null,
    closed: null,
    current: false,
    ...extra,
  });

  it("names the other schools where the login is a guardian, not this one or one where it has another role", async () => {
    state.schools = [
      school("Ekbacken", { current: true }),
      school("Granen", {}),
      school("Hagen", { role: "TEACHER" }),
    ];
    render(<GuardianPage />);
    expect(await screen.findByText("other-schools Granen")).toBeInTheDocument();
  });

  it("names them also when this school has no child linked", async () => {
    state.children = [];
    state.schools = [school("Ekbacken", { current: true }), school("Granen", {})];
    render(<GuardianPage />);
    expect(await screen.findByText("other-schools Granen")).toBeInTheDocument();
    expect(screen.getByText("guardian.noChildrenTitle")).toBeInTheDocument();
  });

  it("shows no card for a guardian with one school", () => {
    state.schools = [school("Ekbacken", { current: true })];
    render(<GuardianPage />);
    expect(screen.queryByText(/other-schools/)).toBeNull();
  });
});

describe("a report of several days (A1)", () => {
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  const send = async () => userEvent.click(screen.getByRole("button", { name: "guardian.reportSubmit" }));

  beforeEach(() => {
    state.reportAbsence.mockResolvedValue({ id: "r-1", studentId: "c-1", date: "2099-03-02" });
    state.children = [{ ...state.children[0]!, schoolToday: "2099-03-02" }, state.children[1]!];
  });

  it("is one day until a later last day is chosen, and then sends endDate and no times", async () => {
    render(<GuardianPage />);
    expect([field("absence-until").value, field("absence-until").dataset["min"]]).toEqual(["2099-03-02", "2099-03-02"]);
    await send();
    expect(state.reportAbsence).toHaveBeenLastCalledWith({ studentId: "c-1", date: "2099-03-02", type: "SICK" });

    // The times are chosen first, to show that several days leave them behind.
    await userEvent.click(screen.getByRole("switch"));
    fireEvent.change(field("absence-until"), { target: { value: "2099-03-04" } });
    expect(screen.queryByRole("switch")).toBeNull();
    // The leave form has a "from" of its own: the report's times are asked for by id.
    expect([field("absence-start"), field("absence-end")]).toEqual([null, null]);
    expect(screen.getByText("guardian.severalDays")).toBeInTheDocument();

    state.reportAbsence.mockResolvedValue({ id: "r-1", studentId: "c-1", date: "2099-03-02", dates: ["2099-03-02", "2099-03-04"], alreadyReported: ["2099-03-03"] });
    await send();
    expect(state.reportAbsence).toHaveBeenLastCalledWith({ studentId: "c-1", date: "2099-03-02", endDate: "2099-03-04", type: "SICK" });
    expect(toast.success).toHaveBeenLastCalledWith("guardian.reportedDays", { description: "guardian.alreadyReported" });
    // Back to one day, ready for the next report.
    expect(field("absence-until").value).toBe("2099-03-02");
  });

  it("goes to the school's new today when the gateway says the day has passed, and says to send again", async () => {
    state.reportAbsence.mockRejectedValue(new ApiError(400, "That day has passed.", "ABSENCE_REPORT_PAST"));
    state.refetchChildren.mockImplementation(async () => {
      state.children = [{ ...state.children[0]!, schoolToday: "2099-03-05" }, state.children[1]!];
      return { isSuccess: true };
    });
    const page = render(<GuardianPage />);
    // The day the form held when it was sent: the school has moved past it since the page was drawn.
    fireEvent.change(field("absence-date"), { target: { value: "2099-03-03" } });
    await send();
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith("guardian.passedDayReset"));
    expect(state.refetchChildren).toHaveBeenCalledTimes(1);
    // The query draws the page again with what it read; the mock does not of itself.
    page.rerender(<GuardianPage />);
    expect([field("absence-date").value, field("absence-date").dataset["min"]]).toEqual(["2099-03-05", "2099-03-05"]);
  });

  it("says the gateway's sentence, and keeps the day, when the children cannot be read again", async () => {
    state.reportAbsence.mockRejectedValue(new ApiError(400, "That day has passed.", "ABSENCE_REPORT_PAST"));
    state.refetchChildren.mockResolvedValue({ isSuccess: false });
    render(<GuardianPage />);
    fireEvent.change(field("absence-date"), { target: { value: "2099-03-04" } });
    await send();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error).not.toHaveBeenCalledWith("guardian.passedDayReset");
    expect(field("absence-date").value).toBe("2099-03-04");
  });

  it("reads the children again when the gateway says that the child has come of age, and offers them no more", async () => {
    state.reportAbsence.mockRejectedValue(new ApiError(403, "The pupil is of age and reports their own absence.", "ABSENCE_PUPIL_IS_OF_AGE"));
    state.refetchChildren.mockImplementation(async () => {
      state.children = [{ ...state.children[0]!, ofAge: true }, state.children[1]!];
      return { isSuccess: true };
    });
    const page = render(<GuardianPage />);
    await send();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(state.refetchChildren).toHaveBeenCalledTimes(1);
    page.rerender(<GuardianPage />);
    expect([...(document.getElementById("absence-child") as HTMLSelectElement).options].map((option) => option.value)).toEqual(["c-2"]);
  });

  it("sends the times of a part of one day", async () => {
    render(<GuardianPage />);
    await userEvent.click(screen.getByRole("switch"));
    await send();
    expect(state.reportAbsence).toHaveBeenLastCalledWith({ studentId: "c-1", date: "2099-03-02", startTime: "08:00", endTime: "12:00", type: "SICK" });
  });

  it("follows the first day when it is moved past the last", () => {
    render(<GuardianPage />);
    fireEvent.change(field("absence-until"), { target: { value: "2099-03-04" } });
    fireEvent.change(field("absence-date"), { target: { value: "2099-03-09" } });
    expect(field("absence-until").value).toBe("2099-03-09");
    expect(screen.queryByText("guardian.severalDays")).toBeNull();
  });

  it("forgets a last day the first is moved past, so it does not come back with the first", async () => {
    render(<GuardianPage />);
    fireEvent.change(field("absence-until"), { target: { value: "2099-03-04" } });
    fireEvent.change(field("absence-date"), { target: { value: "2099-03-09" } });
    fireEvent.change(field("absence-date"), { target: { value: "2099-03-02" } });
    expect(field("absence-until").value).toBe("2099-03-02");
    await send();
    expect(state.reportAbsence).toHaveBeenLastCalledWith({ studentId: "c-1", date: "2099-03-02", type: "SICK" });
  });

  it("says the limit with the way to the leave form", () => {
    render(<GuardianPage />);
    expect(screen.getByRole("link", { name: "guardian.spanHintLink" })).toHaveAttribute("href", "#leave-request");
    expect(document.getElementById("leave-request")).not.toBeNull();
  });

  it("does not keep a choice of a child who has come of age since", async () => {
    state.children = [{ ...state.children[0]!, ofAge: false }, { ...state.children[1]!, ofAge: false }];
    const page = render(<GuardianPage />);
    fireEvent.change(field("absence-child"), { target: { value: "c-2" } });
    state.children = [state.children[0]!, { ...state.children[1]!, ofAge: true }];
    page.rerender(<GuardianPage />);
    expect(field("absence-child").value).toBe("c-1");
    // A select shows its first option for a value it does not have, so the DOM alone says nothing: what is sent does.
    fireEvent.click(screen.getByRole("button", { name: /guardian.reportSubmit/ }));
    await waitFor(() => expect(state.reportAbsence).toHaveBeenCalled());
    expect(state.reportAbsence).toHaveBeenLastCalledWith(expect.objectContaining({ studentId: "c-1" }));
  });
});

describe("the report form and the page around it", () => {
  const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;

  it("asks for the reports while the children are still being read", () => {
    state.childrenLoading = true;
    render(<GuardianPage />);
    expect(state.reportsAsked).toBeGreaterThan(0);
  });

  it("keeps what was filled in when a reread of the children fails and then succeeds", () => {
    const page = render(<GuardianPage />);
    fireEvent.change(document.getElementById("absence-child")!, { target: { value: "c-2" } });
    fireEvent.change(document.getElementById("absence-note")!, { target: { value: "magsjuk" } });
    state.childrenFailed = true;
    page.rerender(<GuardianPage />);
    expect(document.getElementById("absence-note")).toBeNull();
    state.childrenFailed = false;
    page.rerender(<GuardianPage />);
    expect([value("absence-child"), value("absence-note")]).toEqual(["c-2", "magsjuk"]);
  });
});
