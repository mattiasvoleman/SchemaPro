import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import sv from "@/messages/sv.json";
import { AdultPupilLeave } from "./adult-leave";

/**
 * A pupil of age applies for their own leave (K6b): the request is about the pupil alone, the school's consent
 * sentence is not said (no guardian is asked), the list is the pupil's own, and a mark taken away since the page was
 * loaded is told in words.
 */

const state = vi.hoisted(() => ({
  leaves: { data: [] as unknown[], isLoading: false, isError: false },
  refetch: vi.fn(),
  policy: { data: undefined as unknown },
}));
const request = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }));
vi.mock("@/lib/guardian-queries", () => ({
  useLeaveRequests: () => ({ ...state.leaves, refetch: state.refetch }),
  useRereadLeaveRequests: () => (refetch: () => unknown) => refetch(),
  useLeaveRequestActions: () => ({ request }),
}));
vi.mock("@/lib/leave-policy-queries", () => ({ useLeavePolicy: () => state.policy }));
vi.mock("@/lib/leave-consent-queries", () => ({
  useAnswerLeaveConsent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useWithdrawLeave: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/retention-queries", () => ({ usePurgedBefore: () => ({ of: () => null }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const SCHOOL = { id: "s-1", name: "Solskolan", slug: "sol", timezone: "Europe/Stockholm" };
const POLICY = { requireAllGuardians: true, minDaysAhead: null, shortNotice: "REFUSE", contact: "OFF" };

const leave = (overrides: Record<string, unknown> = {}) => ({
  id: "l-1",
  studentId: "p-1",
  requestedById: "p-1",
  startDate: "2027-03-08",
  endDate: "2027-03-09",
  reason: "Körkortsprov",
  status: "PENDING",
  decidedById: null,
  decidedAt: null,
  decisionNote: null,
  decidedAs: null,
  createdAt: "2027-02-01T08:00:00.000Z",
  shortNotice: false,
  contact: null,
  consent: { required: false, state: "NOT_REQUIRED", mine: "NOT_ASKED", asked: null, given: null, waiting: null },
  ...overrides,
});

const draw = () =>
  render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <AdultPupilLeave pupilId="p-1" name="Alva Elev" school={SCHOOL} />
    </NextIntlClientProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  request.mutateAsync.mockResolvedValue({ id: "l-2" });
  state.leaves = { data: [], isLoading: false, isError: false };
  state.policy = { data: POLICY };
});

describe("AdultPupilLeave", () => {
  it("says who decides and that no guardian is asked, whatever the school asks of a family's form", () => {
    draw();
    expect(screen.getByText(/Du är myndig och ansöker själv/)).toBeInTheDocument();
    expect(screen.queryByText(/ber alla vårdnadshavare samtycka/)).not.toBeInTheDocument();
  });

  it("sends the request about the signed-in pupil, and empties the form", async () => {
    draw();
    await userEvent.type(screen.getByRole("textbox", { name: "Anledning" }), "Körkortsprov");
    await userEvent.click(screen.getByRole("button", { name: "Skicka ansökan" }));
    await waitFor(() => expect(request.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ studentId: "p-1", reason: "Körkortsprov" })));
    expect(toast.success).toHaveBeenCalledWith("Ledighetsansökan skickad");
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Anledning" })).toHaveValue(""));
  });

  it("says in words that the school does not have the pupil as of age", async () => {
    request.mutateAsync.mockRejectedValue(new ApiError(403, "Only a pupil the school has marked as of age files their own leave request.", "LEAVE_PUPIL_NOT_OF_AGE"));
    draw();
    await userEvent.type(screen.getByRole("textbox", { name: "Anledning" }), "Körkortsprov");
    await userEvent.click(screen.getByRole("button", { name: "Skicka ansökan" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Skolan har inte dig som myndig. Fråga skolan."));
  });

  const lost = () => new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE");
  const send = async (reason = "Körkortsprov") => {
    await userEvent.type(screen.getByRole("textbox", { name: "Anledning" }), reason);
    await userEvent.click(screen.getByRole("button", { name: "Skicka ansökan" }));
  };
  /** The list as it reads after the send: the request as it was sent, with the days the form stood on. */
  const listedAfterSend = () =>
    state.refetch.mockImplementation(async () => {
      const sent = request.mutateAsync.mock.calls.at(-1)![0] as Record<string, string>;
      return { data: [leave({ startDate: sent.startDate, endDate: sent.endDate, reason: sent.reason })], isError: false };
    });

  it("says a request whose answer was lost arrived where the list has it, and empties the form", async () => {
    request.mutateAsync.mockRejectedValue(lost());
    listedAfterSend();
    draw();
    await send();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Inget svar kom, men ansökan finns i listan. Den har kommit fram."));
    expect(screen.getByRole("textbox", { name: "Anledning" })).toHaveValue("");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ["the list does not have it", { data: [], isError: false }, "Inget svar kom, och ansökan finns inte i listan. Försök igen."],
    ["the list cannot be read either", { data: [], isError: true }, "Inget svar kom. Kontrollera anslutningen och se om ansökan finns i listan innan du skickar igen."],
  ])("keeps what was written and says so where %s", async (_what, read, said) => {
    request.mutateAsync.mockRejectedValue(lost());
    state.refetch.mockResolvedValue(read);
    draw();
    await send();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said));
    expect(screen.getByRole("textbox", { name: "Anledning" })).toHaveValue("Körkortsprov");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the button busy until the list has been read", async () => {
    let answer!: (read: { data: unknown[]; isError: boolean }) => void;
    request.mutateAsync.mockRejectedValue(lost());
    state.refetch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    draw();
    await send();
    const busy = await screen.findByRole("button", { name: /Skickar/ });
    expect(busy).toBeDisabled();
    answer({ data: [], isError: false });
    await waitFor(() => expect(screen.getByRole("button", { name: "Skicka ansökan" })).toBeEnabled());
  });

  it("does not say that every guardian consented, on a row a guardian filed before the day", () => {
    state.leaves = {
      data: [leave({ requestedById: "g-1", consent: { required: true, state: "GIVEN", mine: "NOT_ASKED", asked: 2, given: 2, waiting: 0 } })],
      isLoading: false,
      isError: false,
    };
    draw();
    expect(screen.getByText("Körkortsprov")).toBeInTheDocument();
    expect(screen.queryByText(sv.guardian.consent.allGiven)).not.toBeInTheDocument();
  });

  it("lists the pupil's own requests with the way to take one back, and nobody else's", () => {
    state.leaves = {
      data: [leave(), leave({ id: "l-9", studentId: "p-2", reason: "Någon annans" })],
      isLoading: false,
      isError: false,
    };
    draw();
    expect(screen.getByText("Körkortsprov")).toBeInTheDocument();
    expect(screen.queryByText("Någon annans")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Dra tillbaka ledighetsansökan för Alva Elev/ })).toBeInTheDocument();
  });

  it("offers a decided request's decision to save", () => {
    state.leaves = { data: [leave({ status: "APPROVED", decidedAs: "ADMIN", decidedAt: "2027-02-02T08:00:00.000Z" })], isLoading: false, isError: false };
    draw();
    expect(screen.getByText("Beslutad av rektor")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Spara beslutet för Alva Elev/ })).toBeInTheDocument();
  });

  it("says the list could not be read rather than that there is nothing", () => {
    state.leaves = { data: undefined as never, isLoading: false, isError: true };
    draw();
    expect(screen.getByText("Ansökningarna kunde inte hämtas")).toBeInTheDocument();
    expect(screen.queryByText("Inga ledighetsansökningar ännu.")).not.toBeInTheDocument();
  });
});
