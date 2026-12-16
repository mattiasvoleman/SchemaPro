import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import { FillHead, markedBricks } from "./fill-head";
import { TrayPanel } from "./tray";
import sv from "@/messages/sv.json";

/*
 * ALLA BRICKOR (E5b, resten): the bricks of Att lägga can be marked, one at a time, all that are shown, or with Ctrl+A in the panel, and Lägg det som går then
 * asks about those and no others (scope BRICKS). The button in the toolbar is the one that asks, since the Ångra of a Ta in outlives the panel.
 */

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const brick = (over: Partial<TrayBrick> = {}): TrayBrick => ({
  postId: "p1", nth: 1, partKey: "0123456789abcdef", lessonId: null, studentGroupId: "g1", subjectId: "s1", teacherId: "t1", coTeacherId: null, minutes: 60,
  recurrence: "ALL_WEEKS", startDate: null, endDate: null, blockId: null, cannotPlace: null, possibleTimes: null, ...over,
});
const TRAY: BoardTray = {
  academicYearId: "y1",
  bricks: [
    brick(),
    brick({ nth: 2 }),
    brick({ postId: "p2", studentGroupId: "g2", subjectId: "s2", teacherId: "t2", minutes: 45, lessonId: "l9" }),
    brick({ postId: "p3", studentGroupId: "g2", subjectId: "s2", teacherId: null, cannotPlace: "NO_TEACHER" }),
    brick({ postId: "p4", subjectId: "s2", blockId: "b1", cannotPlace: "BLOCK" }),
  ],
  tally: { lessons: 40, laid: 35, placedByRow: 0, left: 5 },
  groups: [{ studentGroupId: "g2", left: 2 }, { studentGroupId: "g1", left: 3 }],
};
const groups = new Map([["g1", { name: "7A", gradeLevel: 7 }], ["g2", { name: "7B", gradeLevel: 7 }]]);
const subjects = new Map([["s1", { name: "Matematik" }], ["s2", { name: "Svenska" }]]);
const teachers = new Map([["t1", { firstName: "Anna", lastName: "Ek" }], ["t2", { firstName: "Bo", lastName: "Lind" }]]);
const PROPOSAL = { academicYearId: "y1", answeredBy: "FILL", basis: "b".repeat(32), asked: 1, placed: [], left: [], moved: [], truncated: false };

let tray: BoardTray;

function gateway() {
  get.mockImplementation(async () => tray);
  post.mockImplementation(async (path: string) => {
    if (path === "/api/v1/board-fill/propose") return PROPOSAL;
    throw new Error(`no route ${path}`);
  });
}

function page({ panel = true, writable = true }: { panel?: boolean; writable?: boolean } = {}, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const ui = (open: boolean) => (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <FillHead yearId="y1" revision={1} groupById={groups} subjectById={subjects} writable={writable} />
        {open ? <TrayPanel yearId="y1" revision={1} groupById={groups} subjectById={subjects} teacherById={teachers} writable={writable} onSwapped={vi.fn()} onClose={vi.fn()} /> : null}
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  const view = render(ui(panel));
  return { showPanel: (open: boolean) => view.rerender(ui(open)) };
}

const loaded = () => screen.findByRole("checkbox", { name: "Markera alla (3)" });
const box = (name: string) => screen.getAllByRole("checkbox", { name })[0]!;
const proposed = () => post.mock.calls.filter((call) => call[0] === "/api/v1/board-fill/propose").map((call) => call[1] as Record<string, unknown>);
const ref = (over: Record<string, unknown> = {}) => ({ postId: "p1", teacherId: "t1", minutes: 60, nth: 1, ...over });

beforeEach(() => {
  tray = TRAY;
  get.mockReset();
  post.mockReset();
  gateway();
  markedBricks.set("", []);
});
afterEach(cleanup);

describe("marking bricks in Att lägga", () => {
  it("gives a box to every brick a proposal could lay, none to a block's brick or one with no teacher, and says how many are marked", async () => {
    page();
    await loaded();
    expect(screen.getAllByRole("checkbox", { name: "Markera Matematik 7A, Anna Ek, 60 min" })).toHaveLength(2);
    expect(screen.getAllByRole("checkbox", { name: "Markera Svenska 7B, Bo Lind, 45 min" })).toHaveLength(1);
    expect(screen.queryByRole("checkbox", { name: "Markera Svenska 7A" })).toBeNull();
    expect(screen.queryByRole("button", { name: /för de markerade/ })).toBeNull();
    fireEvent.click(box("Markera Matematik 7A, Anna Ek, 60 min"));
    expect(screen.getByText("1 bricka markerad")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Markera alla (3)" })).toBePartiallyChecked();
    expect(screen.getByRole("button", { name: "Lägg det som går för de markerade (1)" })).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(box("Markera Matematik 7A, Anna Ek, 60 min"));
    expect(screen.queryByText(/markerad/)).toBeNull();
  });

  it("marks all that are shown with the box, and unmarks them with it", async () => {
    page();
    const all = await loaded();
    fireEvent.click(all);
    expect(screen.getByText("3 brickor markerade")).toBeInTheDocument();
    expect(all).toBeChecked();
    expect(all).not.toBePartiallyChecked();
    fireEvent.click(all);
    expect(screen.queryByText(/markerade/)).toBeNull();
  });

  it("marks all with Ctrl+A and with Cmd+A in the panel, which the browser's own select-all does not then take; not with Shift or Alt, nor in a field of a lay's form", async () => {
    page();
    await loaded();
    const heading = screen.getByRole("heading", { name: "Att lägga" });
    expect(fireEvent.keyDown(heading, { key: "a", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(heading, { key: "a", ctrlKey: true, altKey: true })).toBe(true);
    expect(fireEvent.keyDown(heading, { key: "a" })).toBe(true);
    expect(screen.queryByText(/markerade/)).toBeNull();
    expect(fireEvent.keyDown(heading, { key: "a", ctrlKey: true })).toBe(false);
    expect(screen.getByText("3 brickor markerade")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Markera alla (3)" }));
    fireEvent.keyDown(box("Markera Matematik 7A, Anna Ek, 60 min"), { key: "A", metaKey: true });
    expect(screen.getByText("3 brickor markerade")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Markera alla (3)" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Lägg Matematik 7A, Anna Ek, 60 min" })[0]!);
    const field = screen.getByLabelText(/^(Börjar|Start)/);
    expect(fireEvent.keyDown(field, { key: "a", ctrlKey: true })).toBe(true);
    expect(screen.queryByText(/markerade/)).toBeNull();
  });

  it("lets the marks go when another class is chosen, and marks only the class that is shown", async () => {
    page();
    fireEvent.click(await loaded());
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "g1" } });
    expect(screen.queryByText(/markerade/)).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Markera alla (2)" }));
    expect(screen.getByText("2 brickor markerade")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    expect(screen.queryByText(/markerade/)).toBeNull();
  });

  it("offers a reader of the grundschema no box and no button", async () => {
    page({ writable: false });
    await screen.findByRole("list", { name: "5 brickor" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(fireEvent.keyDown(screen.getByRole("heading", { name: "Att lägga" }), { key: "a", ctrlKey: true })).toBe(true);
  });
});

describe("Lägg det som går about the marked bricks", () => {
  it("is asked from the panel for just the marked bricks, which the dialog shows as its own scope", async () => {
    page();
    await loaded();
    fireEvent.click(box("Markera Matematik 7A, Anna Ek, 60 min"));
    fireEvent.click(box("Markera Svenska 7B, Bo Lind, 45 min"));
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går för de markerade (2)" }));
    expect(await screen.findByRole("radio", { name: "De markerade brickorna (2)" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await waitFor(() => expect(proposed()).toHaveLength(1));
    expect(proposed()[0]).toEqual({ academicYearId: "y1", scope: "BRICKS", bricks: [ref(), ref({ postId: "p2", teacherId: "t2", minutes: 45 })] });
  });

  it("opens on the marked bricks from the toolbar's button too, and the other scopes can still be chosen", async () => {
    page();
    await loaded();
    fireEvent.click(box("Markera Matematik 7A, Anna Ek, 60 min"));
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    expect(await screen.findByRole("radio", { name: "De markerade brickorna (1)" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "En klass" }));
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await waitFor(() => expect(proposed()).toHaveLength(1));
    expect(proposed()[0]).toMatchObject({ scope: "CLASS" });
    expect(proposed()[0]).not.toHaveProperty("bricks");
  });

  it("opens anew on the marked bricks when the panel asks while the dialog is open on another scope", async () => {
    page();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    expect(await screen.findByRole("radio", { name: "En klass" })).toBeChecked();
    fireEvent.click(box("Markera Matematik 7A, Anna Ek, 60 min"));
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går för de markerade (1)" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "De markerade brickorna (1)" })).toBeChecked());
  });

  it("has nothing marked once the panel is closed", async () => {
    const { showPanel } = page();
    await loaded();
    fireEvent.click(box("Markera Matematik 7A, Anna Ek, 60 min"));
    showPanel(false);
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    expect(await screen.findByRole("radio", { name: "En klass" })).toBeChecked();
    expect(screen.queryByRole("radio", { name: /markerade/ })).toBeNull();
  });

  it("does not ask about a marked brick that is no longer one: with none left of them, the class's question stands", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    page({}, client);
    await loaded();
    fireEvent.click(box("Markera Matematik 7A, Anna Ek, 60 min"));
    fireEvent.click(box("Markera Svenska 7B, Bo Lind, 45 min"));
    // A colleague has laid the first: the tray is read again without it.
    tray = { ...TRAY, bricks: TRAY.bricks.slice(1) };
    await client.invalidateQueries();
    await screen.findByRole("button", { name: "Lägg det som går för de markerade (1)" });
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går för de markerade (1)" }));
    expect(await screen.findByRole("radio", { name: "De markerade brickorna (1)" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await waitFor(() => expect(proposed()).toHaveLength(1));
    expect(proposed()[0]!["bricks"]).toEqual([ref({ postId: "p2", teacherId: "t2", minutes: 45 })]);
    // And the second: no marked brick is left, the scope of the marked ones is gone from the dialog, and the next question is the class's.
    tray = { ...TRAY, bricks: [brick({ nth: 2 })] };
    await client.invalidateQueries();
    await waitFor(() => expect(screen.queryByRole("radio", { name: /markerade/ })).toBeNull());
    expect(screen.getByRole("radio", { name: "En klass" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå/ }));
    await waitFor(() => expect(proposed()).toHaveLength(2));
    expect(proposed()[1]).toMatchObject({ scope: "CLASS" });
  });

  it("does not carry a mark to the next brick of the part when the marked one is laid and the bricks left are numbered again from one (g683 F11)", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    page({}, client);
    await loaded();
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Markera Matematik 7A, Anna Ek, 60 min" })[0]!);
    expect(screen.getByText("1 bricka markerad")).toBeInTheDocument();
    // The marked brick is laid by hand: the part has a new key, and its one brick left is the first again.
    tray = { ...TRAY, bricks: [brick({ nth: 1, partKey: "fedcba9876543210" }), ...TRAY.bricks.slice(2)] };
    await client.invalidateQueries();
    await waitFor(() => expect(screen.queryByText(/bricka markerad/)).toBeNull());
    expect(screen.queryByRole("button", { name: /för de markerade/ })).toBeNull();
  });

  it("lets every mark of a part go when one brick of the part is laid, not only the one laid: the part's key is a new one and the bricks left are numbered again (g683 F11, g722 F6)", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const three = [brick({ nth: 1 }), brick({ nth: 2 }), brick({ nth: 3 })];
    tray = { ...TRAY, bricks: [...three, ...TRAY.bricks.slice(2)] };
    page({}, client);
    await screen.findByRole("checkbox", { name: "Markera alla (4)" });
    const boxes = screen.getAllByRole("checkbox", { name: "Markera Matematik 7A, Anna Ek, 60 min" });
    fireEvent.click(boxes[0]!);
    fireEvent.click(boxes[1]!);
    expect(screen.getByText("2 brickor markerade")).toBeInTheDocument();
    // One of them is laid by hand: the part has a new key, and its two bricks left are numbered from one. Neither carries a mark over.
    tray = { ...TRAY, bricks: [brick({ nth: 1, partKey: "fedcba9876543210" }), brick({ nth: 2, partKey: "fedcba9876543210" }), ...TRAY.bricks.slice(2)] };
    await client.invalidateQueries();
    await waitFor(() => expect(screen.queryByText(/brickor markerade/)).toBeNull());
    expect(screen.queryByText(/bricka markerad/)).toBeNull();
  });

  it("asks about exactly as many marked bricks as a proposal holds (g683)", async () => {
    tray = { ...TRAY, bricks: Array.from({ length: 160 }, (_, i) => brick({ nth: i + 1 })), tally: { ...TRAY.tally, left: 160 }, groups: [{ studentGroupId: "g1", left: 160 }] };
    page();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Markera alla (160)" }));
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går för de markerade (160)" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/ett förslag rymmer högst 160/)).toBeNull();
    // The dialog reads the tray itself, with each group's years (E15b): its button is there when that answer is.
    fireEvent.click(await within(dialog).findByRole("button", { name: /^Föreslå$/ }));
    await waitFor(() => expect(proposed()).toHaveLength(1));
    expect(proposed()[0]!["bricks"] as unknown[]).toHaveLength(160);
  });

  it("does not ask about more marked bricks than a proposal holds, and says why", async () => {
    tray = { ...TRAY, bricks: Array.from({ length: 161 }, (_, i) => brick({ nth: i + 1 })), tally: { ...TRAY.tally, left: 161 }, groups: [{ studentGroupId: "g1", left: 161 }] };
    page();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Markera alla (161)" }));
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går för de markerade (161)" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Du har markerat 161 brickor, och ett förslag rymmer högst 160. Avmarkera några, eller ta en klass eller en årskurs i taget.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /^Föreslå$/ })).toBeDisabled();
    expect(proposed()).toHaveLength(0);
    // 161 bricks drawn in jsdom take 3.7 s on a Mac at a load of 19, so a heavier load passes Vitest's 5 s: the time is the draw's, not a wait for something (K3).
  }, 30_000);
});
