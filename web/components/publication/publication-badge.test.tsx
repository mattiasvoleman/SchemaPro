import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { api } from "@/lib/api";
import { AFTER_PUBLISH, PUBLICATION_KEYS } from "@/lib/publication-keys";
import { PublicationBadge } from "./publication-badge";

/**
 * The board in Direkt says how many lessons are not in the calendar (G2):
 * nothing where all are, the number where some are not, with what it covers
 * said to a screen reader too, and asked no oftener than every 30 seconds
 * while the board is edited.
 */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } };
});
const get = api.get as unknown as Mock;
const profile = vi.hoisted(() => ({ readOnly: false }));
vi.mock("@/components/profile-context", () => ({ useReadOnly: () => profile.readOnly }));

const server = { mode: "DIRECT", created: 12 };
const PENDING = "/api/v1/publications/pending-lessons?academicYearId=y26";
const asked = () => get.mock.calls.filter(([path]) => path === PENDING).length;

function renderBadge(revision = 1, onReview: () => void = () => {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (read: number) => (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <div data-testid="place">
          <PublicationBadge yearId="y26" revision={read} onReview={onReview} />
        </div>
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  const view = render(tree(revision));
  return { client, rereadBoard: (read: number) => view.rerender(tree(read)) };
}

beforeEach(() => {
  vi.resetAllMocks();
  profile.readOnly = false;
  server.mode = "DIRECT";
  server.created = 12;
  get.mockImplementation(async (path: string) => {
    if (path === "/api/v1/publication-settings") return { publishMode: server.mode };
    if (path === PENDING) return { academicYearId: "y26", publishMode: server.mode, created: server.created };
    if (path.startsWith("/api/v1/publications/state")) {
      return { academicYearId: "y26", publishMode: "DRAFT", publicationId: "p", added: [], changed: [], removed: [], pendingRemovals: 0 };
    }
    throw new Error(`unexpected GET ${path}`);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the board's word in Direkt", () => {
  it("says how many lessons are not in the calendar, to a screen reader also until when, and opens the review", async () => {
    const onReview = vi.fn();
    renderBadge(1, onReview);
    const badge = await screen.findByRole("button", { name: "Inte i kalendern: 12 lektioner" });
    expect(badge).toHaveAccessibleDescription("Räknat från i dag till läsårets slut.");
    expect(badge).toHaveAttribute("data-writes-inert", "PUBLICERING DRIFT");
    await userEvent.setup().click(badge);
    expect(onReview).toHaveBeenCalledOnce();
  });

  it("says one lesson as one", async () => {
    server.created = 1;
    renderBadge();
    expect(await screen.findByRole("button", { name: "Inte i kalendern: 1 lektion" })).toBeInTheDocument();
  });

  it("draws nothing where every lesson is in the calendar", async () => {
    server.created = 0;
    renderBadge();
    await vi.waitFor(() => expect(asked()).toBe(1));
    await act(async () => {});
    expect(screen.getByTestId("place")).toBeEmptyDOMElement();
  });

  it("gives a reader the number and what it covers, and nothing to press", async () => {
    profile.readOnly = true;
    renderBadge();
    expect(await screen.findByText("Inte i kalendern: 12 lektioner")).toBeInTheDocument();
    expect(screen.getByText("Räknat från i dag till läsårets slut.")).toHaveClass("sr-only");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("is not asked before the board's lessons are read, nor by a school in utkast", async () => {
    const { client, rereadBoard } = renderBadge(0);
    // The mode is known to be Direkt, and still nothing is asked until the board has its lessons.
    await vi.waitFor(() => expect(client.getQueryData(PUBLICATION_KEYS.settings)).toEqual({ publishMode: "DIRECT" }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(asked()).toBe(0);
    rereadBoard(Date.now());
    await vi.waitFor(() => expect(asked()).toBe(1));
    cleanup();
    get.mockClear();

    server.mode = "DRAFT";
    renderBadge(1);
    expect(await screen.findByRole("button", { name: "Utkast = publicerat" })).toBeInTheDocument();
    expect(asked()).toBe(0);
  });

  it("asks again after the board is read anew, no oftener than every 30 seconds, and keeps the number meanwhile", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rereadBoard } = renderBadge(Date.now());
    await screen.findByRole("button", { name: "Inte i kalendern: 12 lektioner" });
    expect(asked()).toBe(1);

    server.created = 13;
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    rereadBoard(Date.now());
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    rereadBoard(Date.now());
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    // 25 seconds after the first question.
    expect(asked()).toBe(1);
    expect(screen.getByRole("button", { name: "Inte i kalendern: 12 lektioner" })).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(asked()).toBe(2);
    expect(await screen.findByRole("button", { name: "Inte i kalendern: 13 lektioner" })).toBeInTheDocument();

    // Read, nothing since: nothing more to ask.
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(asked()).toBe(2);
  });

  it("asks again for an edit made while a question was out: its answer does not cover it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let answer!: (value: unknown) => void;
    const usual = get.getMockImplementation()!;
    let held = true;
    get.mockImplementation(async (path: string) => {
      if (path !== PENDING || !held) return usual(path);
      held = false;
      return new Promise((resolve) => {
        answer = resolve;
      });
    });
    const { rereadBoard } = renderBadge(Date.now());
    await vi.waitFor(() => expect(asked()).toBe(1));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    // The board is read anew while the first question is out, and then it is answered with the figure from before.
    rereadBoard(Date.now());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    server.created = 13;
    await act(async () => answer({ academicYearId: "y26", publishMode: "DIRECT", created: 12 }));
    await screen.findByRole("button", { name: "Inte i kalendern: 12 lektioner" });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(asked()).toBe(2);
    expect(await screen.findByRole("button", { name: "Inte i kalendern: 13 lektioner" })).toBeInTheDocument();
  });

  it("puts a question that failed again after 30 seconds, and no more once one is answered", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const usual = get.getMockImplementation()!;
    let fails = true;
    get.mockImplementation(async (path: string) => {
      if (path !== PENDING || !fails) return usual(path);
      fails = false;
      throw new Error("no");
    });
    renderBadge(Date.now());
    await vi.waitFor(() => expect(asked()).toBe(1));
    await act(() => vi.advanceTimersByTimeAsync(25_000));
    expect(asked()).toBe(1);
    expect(screen.getByTestId("place")).toBeEmptyDOMElement();
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(await screen.findByRole("button", { name: "Inte i kalendern: 12 lektioner" })).toBeInTheDocument();
    expect(asked()).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(asked()).toBe(2);
  });

  it("asks at once after a publication", async () => {
    const { client } = renderBadge();
    await screen.findByRole("button", { name: "Inte i kalendern: 12 lektioner" });
    expect(AFTER_PUBLISH).toContainEqual(PUBLICATION_KEYS.pendingLessons);
    server.created = 0;
    await act(() => client.invalidateQueries({ queryKey: PUBLICATION_KEYS.pendingLessons }));
    await vi.waitFor(() => expect(screen.getByTestId("place")).toBeEmptyDOMElement());
    expect(asked()).toBe(2);
  });
});
