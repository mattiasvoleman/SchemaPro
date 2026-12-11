import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LeaveRowExtras } from "@/components/guardian/leave-extras";
import type { LeaveInboxRequest } from "@/lib/leave-queries";
import type { LeaveRequest } from "@/lib/types";
import sv from "@/messages/sv.json";
import { SchoolDecisionButton } from "./school-decision-button";

/**
 * Who prints a decision (K6b): the school's own button asks the marks of the pupil it is about (a pupil the school has marked as
 * having a protected identity is not printed from there), and a family's button asks nothing: a guardian may not read the marks,
 * and prints the decision about their own child.
 */

const marks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/protected-people", () => ({ readMarks: marks.read }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/leave-consent-queries", () => ({
  useAnswerLeaveConsent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useWithdrawLeave: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const print = vi.fn();
const intl = (children: React.ReactNode) => (
  <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
    {children}
  </NextIntlClientProvider>
);

const inbox = {
  id: "l-1",
  studentId: "pupil-1",
  requestedById: "g-1",
  startDate: "2026-10-19",
  endDate: "2026-10-21",
  reason: "Resa",
  status: "APPROVED",
  decidedById: "u-1",
  decidedAt: "2026-10-11T08:00:00.000Z",
  decisionNote: null,
  createdAt: "2026-10-10T08:00:00.000Z",
  decidedAs: "ADMIN",
  student: { id: "pupil-1", name: "Ada Berg", className: "7A" },
  requestedBy: "Gun Berg",
  decidedByName: "Rut Rektor",
  schoolDays: 3,
} as unknown as LeaveInboxRequest;

const family = {
  id: "l-1",
  studentId: "pupil-1",
  requestedById: "g-1",
  startDate: "2026-10-19",
  endDate: "2026-10-21",
  reason: "Resa",
  status: "APPROVED",
  decidedById: null,
  decidedAt: "2026-10-11T08:00:00.000Z",
  decisionNote: null,
  decidedAs: "ADMIN",
  createdAt: "2026-10-10T08:00:00.000Z",
  shortNotice: false,
  contact: null,
  consent: { required: false, state: "NOT_REQUIRED", mine: null },
} as unknown as LeaveRequest;

beforeEach(() => {
  vi.clearAllMocks();
  marks.read.mockResolvedValue(new Set<string>());
  vi.stubGlobal("print", print);
});
afterEach(() => {
  document.documentElement.classList.remove("printing-sheet");
  vi.unstubAllGlobals();
});

describe("who prints a decision", () => {
  it("does not print for the school the decision about a pupil the school has marked as protected", async () => {
    marks.read.mockResolvedValue(new Set(["pupil-1"]));
    render(intl(<SchoolDecisionButton request={inbox} school="Solskolan" period="19–21 okt" />));
    await userEvent.click(screen.getByRole("button", { name: /^Spara beslutet för Ada Berg/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Eleven har skyddad identitet. Beslutet skrivs inte ut härifrån."));
    expect(print).not.toHaveBeenCalled();
  });

  it("prints for the school the decision about a pupil it has not marked, after asking the marks about that pupil", async () => {
    render(intl(<SchoolDecisionButton request={inbox} school="Solskolan" period="19–21 okt" />));
    await userEvent.click(screen.getByRole("button", { name: /^Spara beslutet för Ada Berg/ }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(marks.read).toHaveBeenCalledTimes(1);
  });

  it("prints for a family the decision about their child without asking the marks, which a guardian may not read", async () => {
    render(intl(<LeaveRowExtras leave={family} name="Ada Berg" span="19–21 okt" school="Solskolan" />));
    await userEvent.click(screen.getByRole("button", { name: /^Spara beslutet för Ada Berg/ }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(marks.read).not.toHaveBeenCalled();
  });
});
