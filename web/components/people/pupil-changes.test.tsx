import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PupilChange } from "@/lib/pupil-change-queries";
import { PupilChanges } from "./pupil-changes";

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values && Object.keys(values).length > 0 ? `${key}(${Object.values(values).join("|")})` : key,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const state = vi.hoisted(() => ({ data: [] as unknown[], isError: false }));
const writes = vi.hoisted(() => ({ remove: vi.fn(), applyNow: vi.fn() }));
vi.mock("@/lib/pupil-change-queries", () => ({
  usePupilChanges: () => ({ data: state.isError ? undefined : state.data, isLoading: false, isError: state.isError }),
  usePupilChangeWrites: () => ({
    remove: { mutateAsync: writes.remove, isPending: false },
    applyNow: { mutateAsync: writes.applyNow, isPending: false },
  }),
}));

const change = (over: Partial<PupilChange>): PupilChange => ({
  id: "c-1",
  kind: "MOVE",
  date: "2099-03-15",
  studentGroup: { id: "g-7b", name: "7B" },
  refusedCode: null,
  ...over,
});

const show = (rows: PupilChange[], writesPeople = true) => {
  state.data = rows;
  render(<PupilChanges studentId="st-1" name="Alma Berg" writes={writesPeople} />);
};

describe("Kommande ändringar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.isError = false;
    writes.remove.mockResolvedValue(undefined);
    writes.applyNow.mockResolvedValue([]);
  });

  it("says each waiting change with its day, and what a rule answered when the day came", () => {
    show([
      change({}),
      change({ id: "c-2", kind: "END", studentGroup: null, refusedCode: "PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL" }),
      change({ id: "c-3", studentGroup: null }),
    ]);

    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("moves(7B|");
    expect(rows[1]).toHaveTextContent("ends(");
    expect(rows[1]).toHaveTextContent("refused(PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL)");
    // A plan whose class is deleted names none.
    expect(rows[2]).toHaveTextContent("classGone(");
    expect(rows[0]).not.toHaveTextContent("refused");
  });

  it("says there is nothing waiting, and when the list could not be read", () => {
    show([]);
    expect(screen.getByText("none")).toBeInTheDocument();
  });

  it("says when the list could not be read, and not that there is nothing", () => {
    state.isError = true;
    show([]);
    expect(screen.getByText("loadFailed")).toBeInTheDocument();
    expect(screen.queryByText("none")).toBeNull();
  });

  it("removes a plan at once, and makes one now only after asking", async () => {
    const user = userEvent.setup();
    show([change({})]);

    await user.click(screen.getByRole("button", { name: /^removeNamed/ }));
    expect(writes.remove).toHaveBeenCalledWith({ studentId: "st-1", changeId: "c-1" });
    expect(toast.success).toHaveBeenCalledWith("removed");

    await user.click(screen.getByRole("button", { name: /^applyNamed/ }));
    expect(writes.applyNow).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("confirmMove(Alma Berg|7B)");
    await user.click(within(dialog).getByRole("button", { name: "apply" }));
    expect(writes.applyNow).toHaveBeenCalledWith({ studentId: "st-1", changeId: "c-1" });
    expect(toast.success).toHaveBeenCalledWith("applied");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says why a change could not be made now", async () => {
    const user = userEvent.setup();
    writes.applyNow.mockRejectedValue(new Error("The class no longer exists."));
    show([change({ kind: "END", studentGroup: null })]);

    await user.click(screen.getByRole("button", { name: /^applyNamed/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("confirmEnd(Alma Berg)");
    await user.click(within(dialog).getByRole("button", { name: "apply" }));

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers a reader who may not write people nothing to press", () => {
    show([change({})], false);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("listitem")).toHaveTextContent("moves(7B|");
  });
});
