import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import sv from "@/messages/sv.json";
import { OwnAbsence } from "./own-absence";

/**
 * A pupil of age reports their own absence: the form and the list of the guardian's page, about the pupil alone. No one
 * is chosen and no name written, the day is the school's, and only what the gateway says is theirs to take back can be.
 */

const state = vi.hoisted(() => ({ reports: { data: [] as unknown[], isLoading: false, isError: false } }));
const actions = vi.hoisted(() => ({
  report: { mutateAsync: vi.fn(), isPending: false },
  remove: { mutateAsync: vi.fn(), isPending: false },
}));
vi.mock("@/lib/guardian-queries", () => ({
  useAbsenceReports: () => state.reports,
  useAbsenceReportActions: () => actions,
}));
vi.mock("@/lib/retention-queries", () => ({ usePurgedBefore: () => ({ of: () => null }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The calendar is its own spec's (components/ui/date-field.test.tsx); here a field is the bounds the page gives it.
vi.mock("@/components/ui/date-field", () => ({
  DateField: (props: { id: string; label?: string; value: string; min?: string; onChange: (value: string) => void }) => (
    <input id={props.id} aria-label={props.label} value={props.value} data-min={props.min ?? ""} onChange={(event) => props.onChange(event.target.value)} />
  ),
}));

const SCHOOL = { id: "s-1", name: "Solskolan", slug: "sol", timezone: "Europe/Stockholm" };

const report = (overrides: Record<string, unknown> = {}) => ({
  id: "r-1",
  studentId: "p-1",
  reportedById: "p-1",
  date: "2027-03-08",
  startTime: null,
  endTime: null,
  type: "SICK",
  note: null,
  createdAt: "2027-03-01T08:00:00.000Z",
  removable: true,
  ...overrides,
});

const draw = (school: typeof SCHOOL | null = SCHOOL) =>
  render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <OwnAbsence pupilId="p-1" school={school} />
    </NextIntlClientProvider>,
  );
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const send = () => userEvent.click(screen.getByRole("button", { name: "Anmäl frånvaro" }));

beforeEach(() => {
  vi.clearAllMocks();
  // 23:30 in London is the next day at the school.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-03-01T23:30:00.000Z"));
  state.reports = { data: [], isLoading: false, isError: false };
  actions.report.mutateAsync.mockResolvedValue({ id: "r-2", studentId: "p-1", date: "2027-03-02" });
  actions.remove.mutateAsync.mockResolvedValue({ id: "r-1" });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("OwnAbsence", () => {
  it("reports the pupil's own absence from the school's today, with no one to choose", async () => {
    draw();
    expect(screen.queryByLabelText("Barn")).not.toBeInTheDocument();
    expect([field("absence-date").value, field("absence-date").dataset["min"]]).toEqual(["2027-03-02", "2027-03-02"]);
    expect(screen.getByRole("link", { name: "Ansök om ledighet" })).toHaveAttribute("href", "#own-leave-request");
    await send();
    expect(actions.report.mutateAsync).toHaveBeenCalledWith({ studentId: "p-1", date: "2027-03-02", type: "SICK" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Frånvaro anmäld", undefined));
  });

  it("starts on the browser's day while the school has not been read", () => {
    draw(null);
    expect([field("absence-date").value, field("absence-date").dataset["min"]]).toEqual(["2027-03-01", "2027-03-01"]);
  });

  it("lists the reports about the pupil with no name, and takes back only what the gateway says they may", () => {
    state.reports.data = [
      report(),
      // A guardian's report about them: read, not taken back.
      report({ id: "r-3", reportedById: "g-1", date: "2027-03-09", removable: false }),
      report({ id: "r-4", studentId: "p-2", date: "2027-03-10" }),
    ];
    draw();
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining("8 mars 2027"), expect.stringContaining("9 mars 2027")]);
    expect(within(rows[0]!).getByRole("button", { name: "Ta bort anmälan, mån 8 mars 2027" })).toBeEnabled();
    expect(within(rows[1]!).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });

  it("asks before a report is taken back, in the pupil's own words", async () => {
    state.reports.data = [report()];
    draw();
    await userEvent.click(screen.getByRole("button", { name: "Ta bort anmälan, mån 8 mars 2027" }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"));
    expect(dialog).toHaveTextContent("Ta bort anmälan, mån 8 mars 2027?");
    expect(dialog).toHaveTextContent("Skolan och dina lärare ser inte längre anmälan.");
    expect(dialog).not.toHaveTextContent("barnet");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ta bort" }));
    expect(actions.remove.mutateAsync).toHaveBeenCalledWith("r-1");
  });

  it("goes back to today when the gateway says the day has passed, and says to send again", async () => {
    actions.report.mutateAsync.mockRejectedValue(new ApiError(400, "That day has passed.", "ABSENCE_REPORT_PAST"));
    draw();
    fireEvent.change(field("absence-date"), { target: { value: "2027-03-05" } });
    // The page has stood until the next day at the school.
    vi.setSystemTime(new Date("2027-03-05T23:30:00.000Z"));
    await send();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sv.guardian.passedDayReset));
    await waitFor(() => expect(field("absence-date").value).toBe("2027-03-06"));
  });

  it("says the gateway's sentence, and keeps the day, when the reader's clock has not moved with the school's", async () => {
    actions.report.mutateAsync.mockRejectedValue(new ApiError(400, "That day has passed: contact the school to report it.", "ABSENCE_REPORT_PAST"));
    draw();
    fireEvent.change(field("absence-date"), { target: { value: "2027-03-05" } });
    await send();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sv.common.codes.ABSENCE_REPORT_PAST));
    expect(field("absence-date").value).toBe("2027-03-05");
  });

  it("writes comes later and goes home as that, not as midnight and a minute before it", () => {
    state.reports.data = [report({ id: "late", startTime: "00:00:00", endTime: "10:00:00" }), report({ id: "leaves", date: "2027-03-09", startTime: "13:10:00", endTime: "23:59:00" })];
    draw();
    const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
    expect(rows).toEqual([expect.stringContaining("· till 10:00"), expect.stringContaining("· från 13:10")]);
  });
});
