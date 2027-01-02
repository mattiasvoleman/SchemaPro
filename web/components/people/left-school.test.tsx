import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { api } from "@/lib/api";
import { LeftAfterActivation, LeftSchoolSelection } from "./left-school";

/**
 * Who left school and is still active, on Personer: a button per läsår from the counts (no names read until one is
 * pressed), the day filled in with the läsår's last, the dry run that names whom the day cannot be set for, and the
 * batches of 500 the ending is made in.
 */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const get = api.get as unknown as Mock;
const post = api.post as unknown as Mock;

const state = vi.hoisted(() => ({ people: [] as { id: string; firstName: string; lastName: string }[] }));
vi.mock("@/lib/queries", () => ({ usePeople: () => ({ data: state.people }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
// The step after an activation asks who is signed in: ending a pupil is Personal's.
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ profile: { adminProfile: "FULL" }, school: null }) }));

const LIST = "/api/v1/users/students/left-school";
const UPDATE = "/api/v1/users/students/bulk-update";
const END = "2026-06-12";

interface Body {
  ids: string[];
  changes: { isActive: boolean; leftOn: string };
  dryRun: boolean;
}

/** The read the gateway answers, as `ids` of one läsår. */
const serve = (ids: string[], registerIds: string[] = []) => {
  state.people = ids.map((id, index) => ({ id, firstName: `Elev${String(index).padStart(3, "0")}`, lastName: "Berg" }));
  get.mockImplementation(async (path: string) => {
    const year = { academicYearId: "y25", name: "2025/26", endDate: END };
    if (path === `${LIST}/counts`) return { years: ids.length ? [{ ...year, count: ids.length }] : [] };
    return { years: ids.length ? [{ ...year, studentIds: ids, registerIds }] : [] };
  });
};

const writesAll = async (_path: string, body: Body) => ({ applied: !body.dryRun, dryRun: body.dryRun, done: body.ids, refused: [] });

const renderSelection = (element = <LeftSchoolSelection />) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider
        locale="sv"
        messages={sv}
        timeZone="Europe/Stockholm"
        onError={(error) => {
          throw error;
        }}
      >
        {element}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );

const open = async (user: ReturnType<typeof userEvent.setup>) => {
  renderSelection();
  await user.click(await screen.findByRole("button", { name: /^Gick ut 2025\/26/ }));
  return screen.findByRole("dialog");
};

describe("LeftSchoolSelection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    post.mockImplementation(writesAll);
  });

  it("shows nothing where nobody is left to end", async () => {
    serve([]);
    const { container } = renderSelection();
    await waitFor(() => expect(get).toHaveBeenCalledWith(`${LIST}/counts`));
    expect(container.textContent).toBe("");
  });

  it("reads counts for the button, and the pupils only once it is pressed", async () => {
    serve(["a", "b"]);
    const user = userEvent.setup();
    renderSelection();
    expect(await screen.findByRole("button", { name: "Gick ut 2025/26 (2)" })).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(`${LIST}/counts`);

    await user.click(screen.getByRole("button", { name: "Gick ut 2025/26 (2)" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("checkbox", { name: "Elev000 Berg" })).toBeChecked();
    expect(get).toHaveBeenCalledWith(LIST);
  });

  it("fills in the läsår's last day, asks a dry run, and unticks whom the day cannot be set for", async () => {
    serve(["a", "b"], ["b"]);
    post.mockImplementation(async (path: string, body: Body) =>
      body.dryRun
        ? {
            applied: false,
            dryRun: true,
            done: ["b"],
            refused: [{ id: "a", code: "USER_LEFT_ON_BEFORE_START", message: "x", params: { added: "2026-07-01" } }],
          }
        : writesAll(path, body),
    );
    const user = userEvent.setup();
    const dialog = await open(user);

    const refused = await within(dialog).findByRole("checkbox", { name: "Elev000 Berg" });
    await waitFor(() => expect(refused).toBeDisabled());
    expect(refused).not.toBeChecked();
    expect(refused).toHaveAccessibleDescription(/Lades till i Rastra 2026-07-01, efter den valda dagen\./);
    expect(within(dialog).getByRole("status")).toHaveTextContent("1 elev kan inte avslutas med den dagen.");
    expect(within(dialog).getByText(/Vårdnadshavarnas konton ändras inte/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Elever från elevregistret/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith(UPDATE, { ids: ["a", "b"], changes: { isActive: false, leftOn: END }, dryRun: true });

    await user.click(within(dialog).getByRole("button", { name: "Avsluta 1 elev" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(UPDATE, { ids: ["b"], changes: { isActive: false, leftOn: END }, dryRun: false }),
    );
    expect(toast.success).toHaveBeenCalledWith("1 elev är avslutad.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("leaves a pupil unticked who is unticked, and asks again when the day changes", async () => {
    serve(["a", "b"]);
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.click(await within(dialog).findByRole("checkbox", { name: "Elev001 Berg" }));
    await within(dialog).findByRole("button", { name: "Avsluta 1 elev" });

    const day = within(dialog).getByRole("textbox", { name: "Sista skoldag" });
    await user.clear(day);
    expect(within(dialog).getByRole("status")).toHaveTextContent("Fyll i en dag");
    expect(within(dialog).getByRole("button", { name: /^Avsluta/ })).toBeDisabled();

    await user.type(day, "2026-06-05");
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(UPDATE, { ids: ["a", "b"], changes: { isActive: false, leftOn: "2026-06-05" }, dryRun: true }),
    );
    await user.click(await within(dialog).findByRole("button", { name: "Avsluta 1 elev" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(UPDATE, { ids: ["a"], changes: { isActive: false, leftOn: "2026-06-05" }, dryRun: false }),
    );
  });

  it("dry-runs every batch of 500 first, and says how far it came when a batch is refused", async () => {
    const ids = Array.from({ length: 501 }, (_, index) => `p${String(index).padStart(3, "0")}`);
    serve(ids);
    const calls: Body[] = [];
    post.mockImplementation(async (path: string, body: Body) => {
      calls.push(body);
      if (body.dryRun) return writesAll(path, body);
      if (body.ids.length === 500) return writesAll(path, body);
      return {
        applied: false,
        dryRun: false,
        done: [],
        refused: [{ id: "p500", code: "USER_LEFT_ON_BEFORE_RETURN", message: "x", params: { returned: "2026-08-01" } }],
      };
    });
    const user = userEvent.setup();
    const dialog = await open(user);

    await user.click(await within(dialog).findByRole("button", { name: "Avsluta 501 elever" }));

    await waitFor(() => expect(within(dialog).getByText(/500 av 501 avslutades/)).toBeInTheDocument());
    expect(within(dialog).getByText(/Aktiverades igen 2026-08-01/)).toBeInTheDocument();
    expect(calls.slice(0, 2).map((call) => [call.ids.length, call.dryRun])).toEqual([[500, true], [1, true]]);
    expect(calls.filter((call) => !call.dryRun).map((call) => call.ids.length)).toEqual([500, 1]);
    expect(toast.success).not.toHaveBeenCalled();
  });
});

/** The next läsår can be activated before this one has had its last day: nobody is ended while they still go to school. */
describe("a läsår that has not had its last day", () => {
  const at = (day: string) => vi.setSystemTime(new Date(`${day}T10:00:00Z`));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    post.mockImplementation(writesAll);
  });
  afterEach(() => vi.useRealTimers());

  it("has no button on Personer until the day, and one on it", async () => {
    state.people = [];
    get.mockResolvedValue({
      years: [
        { academicYearId: "y25", name: "2025/26", endDate: "2026-06-13", count: 2 },
        { academicYearId: "y24", name: "2024/25", endDate: END, count: 1 },
      ],
    });
    at(END);
    renderSelection();
    expect(await screen.findByRole("button", { name: "Gick ut 2024/25 (1)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /2025\/26/ })).toBeNull();
  });

  it("ends the pupils of one that ends today", async () => {
    serve(["a"]);
    at(END);
    renderSelection(<LeftAfterActivation studentIds={["a"]} onDone={vi.fn()} />);
    expect(await screen.findByRole("checkbox", { name: "Elev000 Berg" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Sista skoldag" })).toHaveValue(END);
    expect(await screen.findByRole("button", { name: "Avsluta 1 elev" })).toBeEnabled();
  });

  it("says the day and nothing else of one that ends tomorrow", async () => {
    serve(["a"]);
    at("2026-06-11");
    renderSelection(<LeftAfterActivation studentIds={["a"]} onDone={vi.fn()} />);
    expect(
      await screen.findByText("Läsåret 2025/26 slutar 2026-06-12. Från och med den dagen avslutas eleverna under Personer."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});
