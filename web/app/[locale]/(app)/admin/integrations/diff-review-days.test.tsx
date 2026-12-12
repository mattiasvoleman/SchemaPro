import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import { DiffReviewDialog } from "./diff-review-dialog";
import type { SyncChange, SyncRun } from "./ss12000-types";

/*
 * The register's days of age in the review (K6b): a school gets one per pupil at its first full sync, so they are one row with a
 * count, whose box chooses them all, and the rows themselves are shown on demand. A day set by hand stands on its own.
 */

const state = vi.hoisted(() => ({ changes: [] as unknown[], apply: vi.fn() }));
vi.mock("./use-ss12000-sync", () => ({
  useRunChanges: () => ({ data: { changes: state.changes, truncated: false }, isSuccess: true, isError: false }),
  useApplyRun: () => ({ mutate: state.apply, isPending: false }),
  useDiscardRun: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/queries", () => ({ usePeople: () => ({ data: [] }) }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a> }));

const change = (i: number, patch: Partial<SyncChange> = {}): SyncChange =>
  ({
    id: `c-${i}`,
    entity: "PERSON",
    op: "UPDATE",
    externalId: `e-${i}`,
    localId: `l-${i}`,
    before: { adultFrom: null },
    after: { adultFrom: "2028-05-17" },
    conflictCode: null,
    selected: true,
    autoApplicable: true,
    applied: false,
    protectedIdentity: false,
    ...patch,
  }) as SyncChange;

const run = { id: "r-1", status: "DIFF_READY", trigger: "MANUAL", mode: "FULL", startedAt: "2026-12-11T08:00:00.000Z", basisHash: "h", counts: {} } as unknown as SyncRun;

const draw = () =>
  render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <DiffReviewDialog run={run} fullEveryDays={7} onClose={() => {}} />
    </NextIntlClientProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  state.changes = [
    ...[1, 2, 3, 4, 5, 6].map((i) => change(i)),
    change(7, { conflictCode: "PERSON_ADULT_DATE_SET_BY_HAND", before: { adultFrom: "2027-01-01" }, selected: false, autoApplicable: false }),
  ];
});

describe("the register's days in the review", () => {
  it("are one row with their count, beside the day set by hand, and are listed on demand", async () => {
    const user = userEvent.setup();
    draw();
    expect(screen.getByText("6 elever får dagen då de blir myndiga ur registret")).toBeInTheDocument();
    // Only the one set by hand stands on its own until the others are asked for.
    expect(screen.getAllByText(/Myndig från/)).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Visa eleverna" }));
    expect(screen.getAllByText(/Myndig från/)).toHaveLength(7);
    await user.click(screen.getByRole("button", { name: "Dölj eleverna" }));
    expect(screen.getAllByText(/Myndig från/)).toHaveLength(1);
  });

  it("are chosen and left out together by the row's box, and the hand-set one is not touched by it", async () => {
    const user = userEvent.setup();
    draw();
    const box = screen.getByRole("checkbox", { name: /6 elever får dagen/ });
    expect(box).toBeChecked();
    await user.click(box);
    expect(screen.getByText("0 av 6 valda")).toBeInTheDocument();
    await user.click(box);
    expect(screen.getByText("6 av 6 valda")).toBeInTheDocument();
  });

  it("are listed one by one when there are few", () => {
    state.changes = [1, 2, 3].map((i) => change(i));
    draw();
    expect(screen.queryByText(/elever får dagen/)).toBeNull();
    expect(screen.getAllByText(/Myndig från/)).toHaveLength(3);
  });
});
