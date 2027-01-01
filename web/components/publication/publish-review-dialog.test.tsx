import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { ApiError, api } from "@/lib/api";
import type { GateItem, PublicationPreview } from "@/lib/publication-types";
import { PublicationBadge } from "./publication-badge";
import { PublishReviewDialog } from "./publish-review-dialog";

/**
 * The review dialog over the real hooks and Swedish messages: what the dry
 * run says reaches the reader, a stopping check leaves nothing to press, a
 * warning turns the button into "Publicera ändå", and a stale preview is
 * said in words and fetched again — never published blind.
 */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } };
});
const get = api.get as unknown as Mock;
const post = api.post as unknown as Mock;
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const YEAR = { id: "y26", startDate: "2026-08-17", endDate: "2027-06-11" };
const gate = (code: GateItem["code"], severity: GateItem["severity"], count = 1, labels: string[] = []): GateItem => ({
  code,
  severity,
  count,
  items: labels.map((label) => ({ label })),
  params: {},
});
const preview = (overrides: Partial<PublicationPreview> = {}): PublicationPreview => ({
  academicYearId: "y26",
  publishMode: "DIRECT",
  validFrom: "2026-10-10",
  validTo: "2027-06-11",
  result: { created: 812, cancelled: 3, skipped: 40, fromDate: "2026-10-10", toDate: "2027-06-11" },
  gates: [],
  refused: false,
  needsAcknowledgement: false,
  digest: "a".repeat(64),
  ...overrides,
});

const server = vi.hoisted(() => ({ mode: "DIRECT", previews: [] as unknown[] }));

function renderDialog(onOpenChange: (open: boolean) => void = () => {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <PublishReviewDialog
          open
          onOpenChange={onOpenChange}
          year={YEAR}
          subjects={[{ id: "s-ma", name: "Matematik" }]}
          groups={[{ id: "g-7a", name: "7A" }]}
          teachers={[{ id: "t-anna", firstName: "Anna", lastName: "Berg" }]}
          rooms={[{ id: "r-12", name: "Sal 12" }]}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("PublishReviewDialog", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    server.mode = "DIRECT";
    get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/publication-settings") return { publishMode: server.mode };
      if (path.startsWith("/api/v1/publications/state")) {
        return {
          academicYearId: "y26",
          publishMode: "DRAFT",
          publicationId: "p",
          added: [
            { id: "l-1", subjectId: "s-ma", studentGroupId: "g-7a", teacherId: "t-anna", coTeacherId: null, roomId: "r-12", dayOfWeek: 2, startTime: "09:00", endTime: "09:50", isParked: false },
          ],
          changed: [],
          removed: [],
          pendingRemovals: 0,
        };
      }
      if (path.startsWith("/api/v1/publications")) {
        return { academicYearId: "y26", today: "2026-10-10", publications: [], segments: [{ publicationId: "p", from: "2026-08-17", to: "2027-06-11" }], validNow: "p" };
      }
      throw new Error(`unexpected GET ${path}`);
    });
  });

  it("states what is valid today and what the calendar would get, and publishes the previewed window", async () => {
    post.mockImplementation(async (path: string) =>
      path === "/api/v1/publications/preview" ? preview() : { result: { created: 812 } },
    );
    const user = userEvent.setup();
    renderDialog();
    expect(await screen.findByText("Publicerat schema som gäller i dag: 2026-08-17 – 2027-06-11.")).toBeInTheDocument();
    expect(await screen.findByText("Kalendern får 812 nya lektioner och 3 inställda. 40 finns redan eller faller på lov.")).toBeInTheDocument();
    expect(screen.getByText("Ingen kontroll har något att invända.")).toBeInTheDocument();
    // The days the board's "Inte i kalendern" counts (G2), said on screen.
    expect(screen.getByText("Förvalt är från i dag till läsårets slut. Samma dagar räknar brädet när det säger hur många lektioner som inte finns i kalendern.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Publicera" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/publications", {
        academicYearId: "y26",
        validFrom: "2026-10-10",
        validTo: "2027-06-11",
        expectedDigest: "a".repeat(64),
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("Publicerat: 812 lektioner skapades i kalendern.");
  });

  it("marks Publicera with the areas of POST /publications, Publicering's and Drift's", async () => {
    post.mockResolvedValue(preview());
    renderDialog();
    expect(await screen.findByRole("button", { name: "Publicera" })).toHaveAttribute("data-writes", "PUBLICERING DRIFT");
    expect(screen.getByRole("button", { name: "Avbryt" })).not.toHaveAttribute("data-writes");
  });

  it("leaves nothing to press when a check stops the publish, and says the severity in words", async () => {
    post.mockResolvedValue(
      preview({
        gates: [gate("PUB_CLASHES", "REFUSE", 2, ["Matematik · 7A, mån 08:00", "Matematik · 7A, tis 08:00"]), gate("PUB_NO_ROOM", "WARN")],
        refused: true,
        needsAcknowledgement: true,
      }),
    );
    renderDialog();
    expect(await screen.findByText("Stoppar:")).toBeInTheDocument();
    expect(screen.getByText("2 krockar i grundschemat.")).toBeInTheDocument();
    expect(screen.getByText("Matematik · 7A, tis 08:00")).toBeInTheDocument();
    expect(screen.getByText("Varnar:")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publicera ändå" })).toBeDisabled();
  });

  it("stays open to show what the publication found that the preview did not, and closes when asked", async () => {
    // A row given attendance between the preview and the write is counted only by the publication (PUB_ROWS_KEPT, g624 F3).
    post.mockImplementation(async (path: string) =>
      path === "/api/v1/publications/preview"
        ? preview({ gates: [gate("PUB_NO_ROOM", "WARN", 1)], needsAcknowledgement: true })
        : { result: { created: 3 }, gates: [gate("PUB_NO_ROOM", "WARN", 1), gate("PUB_ROWS_KEPT", "WARN", 1, ["Matematik · 7A, ons 5 sep 10:00"])] },
    );
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderDialog(onOpenChange);
    await user.click(await screen.findByRole("button", { name: "Publicera ändå" }));
    expect(await screen.findByText("Schemat är publicerat")).toBeInTheDocument();
    expect(screen.getByText("Matematik · 7A, ons 5 sep 10:00")).toBeInTheDocument();
    // For a reader of the screen: the button that was pressed is gone, so focus must not be left on nothing. It stays inside the dialog, which is now named by what it says
    // and described by why it is still there (a screen reader reads both when focus lands on the dialog, and the finding is the list after them).
    const dialog = screen.getByRole("dialog", { name: "Schemat är publicerat" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(dialog).toHaveAccessibleDescription("Det här kom fram vid publiceringen, efter förhandsvisningen.");
    expect(within(dialog).getByRole("list", { name: "Kontroller" })).toHaveTextContent("Matematik · 7A, ons 5 sep 10:00");
    // The one the preview showed already is not said again.
    expect(screen.queryByText(/saknar sal/)).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    // The footer's button (the corner's is a close of its own).
    await user.click(screen.getAllByRole("button", { name: "Stäng" }).at(-1)!);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    // What was said is not said again when the dialog is opened next (it is the same component, kept mounted with its `open` flag): the review is what it shows.
    await waitFor(() => expect(screen.queryByText("Schemat är publicerat")).not.toBeInTheDocument());
    expect(screen.getByText("Publicera schemat")).toBeInTheDocument();
  });

  it("says a check the preview showed too, when the publication found more in it", async () => {
    post.mockImplementation(async (path: string) =>
      path === "/api/v1/publications/preview"
        ? preview({ gates: [gate("PUB_ROWS_KEPT", "INFO", 1, ["Matematik · 7A, ons 5 sep 10:00"])] })
        : { result: { created: 3 }, gates: [gate("PUB_ROWS_KEPT", "INFO", 2, ["Matematik · 7A, ons 5 sep 10:00", "Svenska · 7A, ons 5 sep 13:00"])] },
    );
    const user = userEvent.setup();
    renderDialog();
    expect(await screen.findByText("Kalendern får 812 nya lektioner och 3 inställda. 40 finns redan eller faller på lov.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Publicera" }));
    expect(await screen.findByText("Schemat är publicerat")).toBeInTheDocument();
    expect(screen.getByText("Svenska · 7A, ons 5 sep 13:00")).toBeInTheDocument();
  });

  it("closes at once when the publication found what the preview showed and no more", async () => {
    post.mockImplementation(async (path: string) =>
      path === "/api/v1/publications/preview"
        ? preview({ gates: [gate("PUB_PARKED", "WARN", 3)], needsAcknowledgement: true })
        : { result: { created: 3 }, gates: [gate("PUB_PARKED", "WARN", 3)] },
    );
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderDialog(onOpenChange);
    await user.click(await screen.findByRole("button", { name: "Publicera ändå" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(screen.queryByText("Schemat är publicerat")).not.toBeInTheDocument();
  });

  it("says a stale preview in words and fetches it again instead of publishing", async () => {
    let previews = 0;
    post.mockImplementation(async (path: string) => {
      if (path === "/api/v1/publications/preview") {
        previews += 1;
        return preview({ gates: [gate("PUB_PARKED", "WARN", 3)], needsAcknowledgement: true });
      }
      throw new ApiError(409, "Grundschemat … har ändrats", "PUBLISH_STALE");
    });
    const user = userEvent.setup();
    renderDialog();
    await user.click(await screen.findByRole("button", { name: "Publicera ändå" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("har ändrats sedan provkörningen");
    await waitFor(() => expect(previews).toBe(2));
  });

  it("says a draft's dry run can take a few minutes while it waits, and says nothing of it in Direkt", async () => {
    const sentence = "För ett helt läsår kan det ta några minuter. Låt sidan vara öppen.";
    server.mode = "DRAFT";
    post.mockReturnValue(new Promise(() => {}));
    const draft = renderDialog();
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    draft.unmount();

    server.mode = "DIRECT";
    renderDialog();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
  });

  it("says a draft's publication can take a few minutes while it runs, after the dry run has answered", async () => {
    const sentence = "För ett helt läsår kan det ta några minuter. Låt sidan vara öppen.";
    server.mode = "DRAFT";
    post.mockImplementation(async (path: string) =>
      path === "/api/v1/publications/preview" ? preview({ publishMode: "DRAFT", validFrom: "2026-10-12" }) : new Promise(() => {}),
    );
    const user = userEvent.setup();
    renderDialog();
    const button = await screen.findByRole("button", { name: "Publicera" });
    await waitFor(() => expect(button).toBeEnabled());
    // The dry run has answered: nothing is running, and nothing is said.
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
    await user.click(button);
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("/api/v1/publications", expect.objectContaining({ academicYearId: "y26" }));
  });

  it("shows the draft against the published timetable in utkastläge, by name", async () => {
    server.mode = "DRAFT";
    post.mockResolvedValue(preview({ publishMode: "DRAFT", validFrom: "2026-10-12", draft: { moved: 1, removed: 0, adopted: 4, cancelledByMove: 0, cancelledByBatch: 0 } }));
    renderDialog();
    expect(await screen.findByText("1 nya, 0 ändrade och 0 borttagna lektioner.")).toBeInTheDocument();
    expect(screen.getByText("Matematik · 7A · Tisdag 09:00–09:50 · Anna Berg · Sal 12")).toBeInTheDocument();
    expect(await screen.findByText("Utkastet ändrar 1, tar bort 0 och behåller dagsändringar på 4 lektioner.")).toBeInTheDocument();
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/publications/preview",
        { academicYearId: "y26", validFrom: "2026-10-12", validTo: "2027-06-11" },
        // A dry run the dates have moved past is cancelled, not left holding the lock.
        expect.any(AbortSignal),
      ),
    );
  });
});

describe("PublicationBadge", () => {
  it("stays on the timetable as its reading, and takes no pointer from a profile that does not publish", async () => {
    vi.resetAllMocks();
    get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/publication-settings") return { publishMode: "DRAFT" };
      if (path.startsWith("/api/v1/publications/state")) {
        return { academicYearId: "y26", publishMode: "DRAFT", publicationId: "p", added: [], changed: [], removed: [], pendingRemovals: 0 };
      }
      throw new Error(`unexpected GET ${path}`);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
          <PublicationBadge yearId="y26" revision={0} onReview={() => {}} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("button", { name: "Utkast = publicerat" })).toHaveAttribute(
      "data-writes-inert",
      "PUBLICERING DRIFT",
    );
  });
});
