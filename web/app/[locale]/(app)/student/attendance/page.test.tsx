import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { api } from "@/lib/api";
import type { OwnAttendance } from "@/lib/types";
import StudentAttendancePage from "./page";

/** The pupil's own attendance, drawn from the gateway's one answer (GET /api/v1/attendance/mine). */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn() } };
});
// No table is read from the browser: a client asked for would throw.
vi.mock("@/utils/supabase/client", () => ({
  createClient: () => {
    throw new Error("the page reads no table itself");
  },
}));
const get = api.get as unknown as Mock;

const lesson = (date: string, subject: string) => ({
  date,
  start: "08:00",
  end: "08:45",
  subject,
});

const answer = (over: Partial<OwnAttendance> = {}): OwnAttendance => ({
  purgedBefore: null,
  records: [
    { status: "PRESENT", lesson: lesson("2026-10-20", "Matematik") },
    { status: "LATE", lesson: lesson("2026-10-19", "Svenska") },
    { status: "ABSENT", lesson: null },
    { status: "UNKNOWN", lesson: lesson("2026-10-16", "Engelska") },
  ],
  ...over,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <StudentAttendancePage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => vi.resetAllMocks());

describe("/student/attendance", () => {
  it("lists the marks as they came, with the lesson's day and subject, and a dash where the lesson is not said", async () => {
    get.mockResolvedValue(answer());
    renderPage();
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent("tis 20 okt.");
    // The school's clock as it came: the reader's own zone is not applied to it.
    expect(rows[0]).toHaveTextContent("08:00–08:45");
    expect(rows[0]).toHaveTextContent("Matematik");
    expect(rows[1]).toHaveTextContent("Svenska");
    expect(within(rows[2]!).getAllByText("—")).toHaveLength(3);
    expect(get).toHaveBeenCalledWith("/api/v1/attendance/mine");
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("counts present and late of the marks taken, the unhidden and the hidden alike", async () => {
    get.mockResolvedValue(answer());
    renderPage();
    // PRESENT and LATE of PRESENT, LATE and ABSENT; UNKNOWN is left out.
    expect(await screen.findByText("67 %")).toBeInTheDocument();
    expect(screen.queryByText(/gallrad/)).not.toBeInTheDocument();
  });

  it("says how far the school has purged, over a list and over an empty one", async () => {
    get.mockResolvedValue(answer({ purgedBefore: "2025-10-12" }));
    const { unmount } = renderPage();
    expect(await screen.findByText(/före 12 oktober 2025/)).toBeInTheDocument();
    unmount();
    get.mockResolvedValue(answer({ purgedBefore: "2025-10-12", records: [] }));
    renderPage();
    expect(await screen.findByText(/före 12 oktober 2025/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("says when the read failed", async () => {
    get.mockRejectedValue(new Error("network"));
    renderPage();
    expect(await screen.findByRole("heading", { level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
