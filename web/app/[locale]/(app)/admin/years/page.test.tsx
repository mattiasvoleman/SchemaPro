import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { ApiError, api } from "@/lib/api";
import type { AcademicYear, ActivationPreview } from "@/lib/types";
import YearsPage from "./page";

/**
 * /admin/years and its activation dialog, over the real hooks and the real
 * Swedish messages (an untranslated key or an unfilled ICU argument throws).
 *
 * The chain under test is the one a school has between spring and summer:
 * 2025/26 finished, 2026/27 active and rolled, 2027/28 rolled from it with
 * its pupils still waiting. What only these two components decide: which
 * actions each year offers, what the pending column says (read from the
 * activation's own preview), that the dialog names the pupils the gateway
 * sends as ids, that a refusal disables the button, and that the execute
 * carries the preview's hash.
 */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const post = api.post as unknown as Mock;
const del = api.delete as unknown as Mock;
const get = api.get as unknown as Mock;

/** The step after an activation asks who is signed in (Roller i skolan): ending a pupil is Personal's. */
const signedIn = vi.hoisted(() => ({ adminProfile: "FULL" }));
vi.mock("@/components/profile-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/profile-context")>()),
  useProfile: () => ({ profile: signedIn, school: null }),
}));

const state = vi.hoisted(() => ({ years: [] as AcademicYear[] }));
const y25: AcademicYear = { id: "y25", name: "2025/26", startDate: "2025-08-18", endDate: "2026-06-12", isActive: false, predecessorId: null, graduatingGradeLevel: null };
const y26: AcademicYear = { id: "y26", name: "2026/27", startDate: "2026-08-17", endDate: "2027-06-11", isActive: true, predecessorId: "y25", graduatingGradeLevel: 9 };
const y27: AcademicYear = { id: "y27", name: "2027/28", startDate: "2027-08-16", endDate: "2028-06-09", isActive: false, predecessorId: "y26", graduatingGradeLevel: 9 };

vi.mock("@/lib/queries", () => ({
  useAcademicYears: () => ({ data: state.years, isLoading: false, isError: false }),
  useGroups: () => ({
    data: [{ id: "g-8b", academicYearId: "y26", name: "8B", kind: "CLASS", gradeLevel: 8 }],
  }),
  usePeople: () => ({
    data: [
      { id: "p-1", firstName: "Ada", lastName: "Berg", isActive: true },
      { id: "p-2", firstName: "Bea", lastName: "Ek", isActive: true },
      { id: "p-3", firstName: "Cid", lastName: "Falk", isActive: true },
      { id: "p-4", firstName: "Dan", lastName: "Gran", isActive: true },
    ],
  }),
}));
vi.mock("@/i18n/navigation", () => ({
  // The rest of the props too, as next-intl's Link passes them: a data-writes mark among them.
  Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const HASH = "b".repeat(64);
const plan = (overrides: Partial<ActivationPreview> = {}): ActivationPreview => ({
  year: { id: "y27", name: "2027/28", isActive: false },
  currentlyActive: { id: "y26", name: "2026/27" },
  chain: [{ id: "y26", name: "2026/27", endDate: "2027-06-11" }],
  moves: [{ fromGroupId: "g-7a", fromGroupName: "7A", toGroupId: "g27-8a", toGroupName: "8A", count: 2, studentIds: ["p-1", "p-2"] }],
  graduates: { count: 1, studentIds: ["p-3"] },
  unplaced: { count: 1, studentIds: ["p-4"], pupils: [{ studentId: "p-4", fromGroupId: "g-8b", reason: "NO_SUCCESSOR" }] },
  alreadyInYear: 0,
  inLaterYear: 0,
  otherOrNone: 3,
  inactiveUntouched: 1,
  problems: [],
  blocking: false,
  planHash: HASH,
  ...overrides,
});

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale="sv"
        messages={sv}
        timeZone="Europe/Stockholm"
        onError={(error) => {
          throw error;
        }}
      >
        <YearsPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const rowOf = (name: string) => screen.getByText(name, { selector: "div.font-medium" }).closest("tr")!;

describe("YearsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.years = [y25, y26, y27];
  });

  it("shows each year's status, its links, and what the coming year's activation waits for", async () => {
    post.mockResolvedValue(
      plan({
        problems: [{ code: "YEAR_ACTIVATION_TOO_EARLY", blocking: true, params: { year: "2026/27", endDate: "2027-06-11" } }],
        blocking: true,
      }),
    );
    renderPage();
    expect(within(rowOf("2025/26")).getByText("Avslutat")).toBeInTheDocument();
    expect(within(rowOf("2026/27")).getByText("Aktivt")).toBeInTheDocument();
    expect(within(rowOf("2026/27")).getByText("Rullat vidare till 2027/28")).toBeInTheDocument();
    expect(within(rowOf("2027/28")).getByText("Kommande")).toBeInTheDocument();
    expect(within(rowOf("2027/28")).getByText("Rullat från 2026/27")).toBeInTheDocument();

    // Those moving in, apart from those leaving with no class (graduates, unplaced).
    expect(await within(rowOf("2027/28")).findByText("2 elever flyttar hit vid aktiveringen")).toBeInTheDocument();
    expect(
      within(rowOf("2027/28")).getByText("2 elever lämnar sina klasser (går ut eller blir utan klass)"),
    ).toBeInTheDocument();
    expect(within(rowOf("2027/28")).getByText("Kan aktiveras när 2026/27 har slutat (2027-06-11)")).toBeInTheDocument();
    // The coming year, and the active one (rolled from 2025/26, so it may
    // have stragglers); never the finished year.
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledWith("/api/v1/academic-years/y27/activation/preview");
    expect(post).toHaveBeenCalledWith("/api/v1/academic-years/y26/activation/preview");
  });

  it("names the column after the moves it shows, so an active year's dash is not read as no pupils", async () => {
    // Webbgenomgången 2026-10-07: "Elever: —" for the active year with 80 pupils.
    post.mockResolvedValue(plan());
    renderPage();
    expect(screen.getByRole("columnheader", { name: "Elevflytt" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Elever" })).toBeNull();
  });

  it("offers Rulla vidare only where a rollover can start", async () => {
    post.mockResolvedValue(plan());
    renderPage();
    // Already rolled: no second successor.
    expect(within(rowOf("2026/27")).queryByRole("link", { name: /Rulla vidare/ })).toBeNull();
    expect(within(rowOf("2026/27")).queryByRole("button", { name: /Rulla vidare/ })).toBeNull();
    // Rolled but not activated: its own classes are still empty.
    await waitFor(() => expect(within(rowOf("2027/28")).getByRole("button", { name: "Rulla vidare" })).toBeDisabled());
    // Finished years are history.
    expect(within(rowOf("2025/26")).queryByText("Rulla vidare")).toBeNull();
  });

  it("links the year rolled from the active one to generating its schedule, before its activation", async () => {
    post.mockResolvedValue(plan());
    renderPage();
    expect(within(rowOf("2027/28")).getByRole("link", { name: /Generera schema/ })).toHaveAttribute(
      "href",
      "/admin/generate?year=y27",
    );
    // Not the active year (its own page is that), nor a finished one.
    expect(within(rowOf("2026/27")).queryByRole("link", { name: /Generera schema/ })).toBeNull();
    expect(within(rowOf("2025/26")).queryByRole("link", { name: /Generera schema/ })).toBeNull();
    await waitFor(() => expect(post).toHaveBeenCalled());
  });

  it("offers no schedule for a year two steps ahead: the gateway refuses it until its predecessor is active", async () => {
    // Only reachable by an INSERT past the API (ROLLOVER_SOURCE_NOT_ACTIVATED).
    const y28: AcademicYear = { ...y27, id: "y28", name: "2028/29", startDate: "2028-08-14", endDate: "2029-06-08", predecessorId: "y27" };
    state.years = [y25, y26, y27, y28];
    post.mockResolvedValue(plan());
    renderPage();
    expect(within(rowOf("2028/29")).queryByRole("link", { name: /Generera schema/ })).toBeNull();
    expect(within(rowOf("2027/28")).getByRole("link", { name: /Generera schema/ })).toBeInTheDocument();
    await waitFor(() => expect(post).toHaveBeenCalled());
  });

  it("says in the cycle hint that next year's schedule need not wait for the activation", () => {
    renderPage();
    expect(screen.getByText(/Nästa läsårs schema kan genereras direkt, på de klasslistor som aktiveringen ger\./)).toBeInTheDocument();
  });

  it("links the active year to the wizard when it has no successor yet", () => {
    state.years = [{ ...y26, predecessorId: null }];
    renderPage();
    expect(within(rowOf("2026/27")).getByRole("link", { name: /Rulla vidare/ })).toHaveAttribute(
      "href",
      "/admin/years/rollover?from=y26",
    );
    expect(within(rowOf("2026/27")).queryByRole("button", { name: "Aktivera" })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("previews the activation with the pupils named, then activates by the preview's hash", async () => {
    post.mockImplementation(async (path: string) =>
      path.endsWith("/preview") ? plan() : { year: { id: "y27", name: "2027/28", isActive: true }, moved: 2, graduated: 1, unplaced: 1 },
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Aktivera" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("2027/28 blir skolans aktiva läsår i stället för 2026/27, och eleverna flyttar till sina nya klasser.")).toBeInTheDocument();
    expect(await within(dialog).findByText("2 elever")).toBeInTheDocument();
    expect(within(dialog).getByText("Går ut (1)")).toBeInTheDocument();
    // Graduates are a list to open; the unplaced are named at once, with why.
    expect(within(dialog).queryByText("Cid Falk")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Visa namn" }));
    expect(within(dialog).getByText("Cid Falk")).toBeInTheDocument();
    expect(within(dialog).getByText("Dan Gran")).toBeInTheDocument();
    expect(within(dialog).getByText(/8B rullades inte vidare/)).toBeInTheDocument();
    expect(within(dialog).getByText(/3 utan klass eller i ett annat läsår, 1 inaktiva/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Aktivera 2027/28" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/academic-years/y27/activation", { planHash: HASH }),
    );
    expect(toast.success).toHaveBeenCalledWith("2027/28 är aktivt. 2 elever flyttade, 1 gick ut och 1 saknar klass.");
  });

  const graduatedResult = { year: { id: "y27", name: "2027/28", isActive: true }, moved: 2, graduated: 1, unplaced: 1 };
  const activate = async (user: ReturnType<typeof userEvent.setup>) => {
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Aktivera" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("2 elever");
    await user.click(within(dialog).getByRole("button", { name: "Aktivera 2027/28" }));
    return screen.findByRole("dialog", { name: "Avsluta de som gick ut" });
  };

  it("stays open after the activation and ends the graduates with their last school day (D5)", async () => {
    signedIn.adminProfile = "FULL";
    post.mockImplementation(async (path: string, body?: { dryRun?: boolean; ids?: string[] }) => {
      if (path.endsWith("/preview")) return plan();
      if (path === "/api/v1/users/students/bulk-update") return { applied: !body!.dryRun, dryRun: body!.dryRun, done: body!.ids, refused: [] };
      return graduatedResult;
    });
    const user = userEvent.setup();
    const step = await activate(user);

    // The graduates of this activation alone, by the activation's own ids: p-4 was left unplaced.
    expect(await within(step).findByRole("checkbox", { name: "Cid Falk" })).toBeChecked();
    expect(within(step).queryByRole("checkbox", { name: "Dan Gran" })).toBeNull();
    // The step reads no list of its own, so it adds nothing to the läslogg.
    expect(get).not.toHaveBeenCalled();
    // The läsår the activated one was rolled from: its last day is filled in.
    expect(within(step).getByRole("textbox", { name: "Sista skoldag" })).toHaveValue("2027-06-11");
    await user.click(await within(step).findByRole("button", { name: "Avsluta 1 elev" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/users/students/bulk-update", {
        ids: ["p-3"],
        changes: { isActive: false, leftOn: "2027-06-11" },
        onlyStillLeft: true,
        dryRun: false,
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("1 elev är avslutad.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ends them with the last day of the läsår that was active, where the one after it was skipped (D5)", async () => {
    signedIn.adminProfile = "FULL";
    const skipped = plan({
      chain: [
        { id: "y-skipped", name: "2026/27 B", endDate: "2027-08-01" },
        { id: "y26", name: "2026/27", endDate: "2027-06-11" },
      ],
    });
    post.mockImplementation(async (path: string, body?: { dryRun?: boolean; ids?: string[] }) => {
      if (path.endsWith("/preview")) return skipped;
      if (path === "/api/v1/users/students/bulk-update") return { applied: !body!.dryRun, dryRun: body!.dryRun, done: body!.ids, refused: [] };
      return graduatedResult;
    });
    const step = await activate(userEvent.setup());
    expect(await within(step).findByText(/Förifylld med sista dagen i läsåret 2026\/27\./)).toBeInTheDocument();
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/users/students/bulk-update", expect.objectContaining({ changes: { isActive: false, leftOn: "2027-06-11" } })),
    );
  });

  it("closes after an activation that graduated nobody, with no step (D5)", async () => {
    signedIn.adminProfile = "FULL";
    post.mockImplementation(async (path: string) => (path.endsWith("/preview") ? plan() : { ...graduatedResult, graduated: 0 }));
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Aktivera" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("2 elever");
    await user.click(within(dialog).getByRole("button", { name: "Aktivera 2027/28" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("cannot be closed while the graduates are being ended (D5)", async () => {
    signedIn.adminProfile = "FULL";
    post.mockImplementation((path: string, body?: { dryRun?: boolean; ids?: string[] }) => {
      if (path.endsWith("/preview")) return Promise.resolve(plan());
      if (path !== "/api/v1/users/students/bulk-update") return Promise.resolve(graduatedResult);
      if (body!.dryRun) return Promise.resolve({ applied: false, dryRun: true, done: body!.ids, refused: [] });
      return new Promise(() => undefined);
    });
    const user = userEvent.setup();
    const step = await activate(user);
    await user.click(await within(step).findByRole("button", { name: "Avsluta 1 elev" }));
    await waitFor(() => expect(within(step).getByRole("button", { name: "Inte nu" })).toBeDisabled());
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Avsluta de som gick ut" })).toBeInTheDocument();
  });

  it("only says how many graduated to somebody who may not end them (D5)", async () => {
    signedIn.adminProfile = "SCHEMALAGGARE";
    post.mockImplementation(async (path: string) => (path.endsWith("/preview") ? plan() : graduatedResult));
    const user = userEvent.setup();
    const step = await activate(user);

    expect(await within(step).findByText("1 elev gick ut. Den som sköter Personer avslutar eleven.")).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
    expect(within(step).queryByRole("checkbox")).toBeNull();
    await user.click(within(step).getByRole("button", { name: "Inte nu" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("names an active year's stragglers and offers to move them, instead of a dead end", async () => {
    // A pupil on leave at 2026/27's activation is back, still in 2025/26's 7A.
    const stragglers = plan({
      year: { id: "y26", name: "2026/27", isActive: true },
      currentlyActive: { id: "y26", name: "2026/27" },
      chain: [{ id: "y25", name: "2025/26", endDate: "2026-06-12" }],
      moves: [{ fromGroupId: "g25-7a", fromGroupName: "7A", toGroupId: "g26-8a", toGroupName: "8A", count: 1, studentIds: ["p-2"] }],
      graduates: { count: 0, studentIds: [] },
      unplaced: { count: 0, studentIds: [], pupils: [] },
    });
    state.years = [y25, { ...y26 }];
    post.mockImplementation(async (path: string) =>
      path.endsWith("/preview") ? stragglers : { year: { id: "y26", name: "2026/27", isActive: true }, moved: 1, graduated: 0, unplaced: 0 },
    );
    const user = userEvent.setup();
    renderPage();
    expect(await within(rowOf("2026/27")).findByText("1 elev står kvar i förra årets klass")).toBeInTheDocument();
    const rollover = within(rowOf("2026/27")).getByRole("button", { name: "Rulla vidare" });
    expect(rollover).toBeDisabled();
    expect(rollover).toHaveAttribute("title", "Flytta de kvarvarande eleverna innan läsåret rullas vidare");

    await user.click(within(rowOf("2026/27")).getByRole("button", { name: "Flytta kvarvarande elever" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("2026/27 är redan aktivt. Aktiveringen flyttar de elever som ännu inte har flyttats.")).toBeInTheDocument();
    expect(await within(dialog).findByText("Bea Ek")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Flytta eleverna" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/academic-years/y26/activation", { planHash: HASH }),
    );
  });

  it("shows a membership notice without disabling the activation", async () => {
    post.mockResolvedValue(
      plan({ problems: [{ code: "MEMBERSHIPS_OUT_OF_DATE", blocking: false, params: { missing: 2, stale: 1 } }] }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Aktivera" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/2 medlemskap saknas för elever som flyttar in, och 1 medlemskap hör till elever som går ut eller blir utan klass/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Aktivera 2027/28" })).toBeEnabled();
  });

  it("warns that a year made by hand takes the flag but no pupils, and asks for a separate confirmation", async () => {
    const handMade: AcademicYear = { ...y27, predecessorId: null };
    state.years = [y25, { ...y26, predecessorId: null }, handMade];
    post.mockResolvedValue(
      plan({
        chain: [],
        moves: [],
        graduates: { count: 0, studentIds: [] },
        unplaced: { count: 0, studentIds: [], pupils: [] },
        otherOrNone: 412,
        inactiveUntouched: 0,
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Aktivera" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(/2027\/28 blir skolans aktiva läsår i stället för 2026\/27, men inga elever flyttas: 412 elever stannar/),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/och eleverna flyttar till sina nya klasser/)).toBeNull();
    const confirm = within(dialog).getByRole("button", { name: "Aktivera 2027/28" });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByLabelText(/Jag förstår att 412 elever inte flyttas/));
    expect(confirm).toBeEnabled();
  });

  it("will not activate while the old year runs, and says until when", async () => {
    post.mockResolvedValue(
      plan({
        problems: [{ code: "YEAR_ACTIVATION_TOO_EARLY", blocking: true, params: { year: "2026/27", endDate: "2027-06-11" } }],
        blocking: true,
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Aktivera" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/2026\/27 pågår till och med 2027-06-11/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Aktivera 2027/28" })).toBeDisabled();
  });

  it("says nobody moved when the classes changed after the preview", async () => {
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/preview")) return plan();
      throw new ApiError(409, "Elevernas klasser har ändrats …", "ACTIVATION_PREVIEW_STALE");
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Aktivera" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(await within(dialog).findByRole("button", { name: "Aktivera 2027/28" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Elevernas klasser ändrades efter förhandsvisningen. Ingen flyttades — granska igen.",
      ),
    );
  });

  it("refuses to delete a year that holds pupils' classes, in the reader's language", async () => {
    post.mockResolvedValue(plan());
    del.mockRejectedValue(new ApiError(409, "Läsåret har klasser …", "YEAR_HAS_HOME_PUPILS", { pupils: 34, inactive: 1 }));
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Ta bort 2027/28" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ta bort" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "34 elever har sina klasser i läsåret, varav 1 inaktiv. Flytta dem under Personer (markera dem och välj Redigera), eller aktivera ett läsår som tar över dem, innan läsåret tas bort.",
      ),
    );
    expect(del).toHaveBeenCalledWith("/api/v1/academic-years/y27");
  });

  // E5a, läsårets radering: a year goes in ONE statement that takes its lessons and what hangs on them, and the gateway gives it 120 s. The dialog says it can take a while, and a delete that
  // still runs out is all or nothing: the page says the year is still there.
  it("says in the dialog that the delete can take a while, and that nothing is deleted if it takes too long", async () => {
    post.mockResolvedValue(plan());
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Ta bort 2027/28" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Det kan ta en stund om läsåret har många lektioner. Tar det för lång tid tas ingenting bort, och läsåret finns kvar.");
  });

  it("says that nothing was deleted and the year is still there when the delete ran out of time", async () => {
    post.mockResolvedValue(plan());
    del.mockRejectedValue(new ApiError(500, "It took longer than the server allows. Check what was saved before you try again.", "TRANSACTION_TIMED_OUT"));
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Ta bort 2027/28" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ta bort" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Borttagningen tog längre tid än servern tillåter, så ingenting togs bort och läsåret finns kvar. Försök igen om en stund.",
      ),
    );
  });

  it("does not call an activation that ran out of time a deletion: the general sentence, as before", async () => {
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/preview")) return plan();
      throw new ApiError(500, "It took longer than the server allows. Check what was saved before you try again.", "TRANSACTION_TIMED_OUT");
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Aktivera" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(await within(dialog).findByRole("button", { name: "Aktivera 2027/28" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith("Det tog längre tid än servern tillåter. Titta efter vad som hann sparas innan du försöker igen.");
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining("Borttagningen"));
  });

  // Administratör som lärare: the year that holds the only post of an administrator who teaches stays until the
  // mark is taken off or she has a post in another year. The gateway's sentence is Swedish; the page says it in
  // the reader's language, with how many, and never the ids it names.
  it("says why a year cannot go while it holds the only post of administrators who teach, and how many", async () => {
    post.mockResolvedValue(plan());
    del.mockRejectedValue(
      new ApiError(409, "Läsåret har den enda tjänsten för 2 administratörer…", "A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS", {
        administrators: 2,
        userIds: "u-1,u-2",
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Ta bort 2027/28" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ta bort" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Läsåret har den enda tjänsten för 2 administratörer som undervisar. Ta bort markeringen under Personer, eller lägg en tjänst i ett annat läsår, innan läsåret tas bort.",
      ),
    );
  });

  it("says it for one administrator in the singular", async () => {
    post.mockResolvedValue(plan());
    del.mockRejectedValue(
      new ApiError(409, "…", "A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS", { administrators: 1, userIds: "u-1" }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowOf("2027/28")).getByRole("button", { name: "Ta bort 2027/28" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ta bort" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("den enda tjänsten för en administratör som undervisar.")),
    );
  });

  it("offers delete only for a coming year: a finished one takes its calendar and närvaro with it", () => {
    post.mockResolvedValue(plan());
    renderPage();
    expect(within(rowOf("2027/28")).getByRole("button", { name: "Ta bort 2027/28" })).toBeInTheDocument();
    expect(within(rowOf("2025/26")).queryByRole("button", { name: "Ta bort 2025/26" })).toBeNull();
    expect(within(rowOf("2026/27")).queryByRole("button", { name: "Ta bort 2026/27" })).toBeNull();
  });

  it("marks every write a row offers as planering's, and the links to read with nothing (Läsbehörighet)", async () => {
    post.mockResolvedValue(plan());
    const user = userEvent.setup();
    renderPage();
    const coming = rowOf("2027/28");
    await waitFor(() => expect(within(coming).getByRole("button", { name: "Rulla vidare" })).toHaveAttribute("data-writes", "PLANERING"));
    expect(within(coming).getByRole("button", { name: "Aktivera" })).toHaveAttribute("data-writes", "PLANERING");
    expect(within(coming).getByRole("button", { name: "Ta bort 2027/28" }).closest("[data-writes]")).toHaveAttribute(
      "data-writes",
      "PLANERING",
    );
    // Planning next year's schedule is a page to read before it is a write.
    expect(within(coming).getByRole("link", { name: /Generera schema/ })).not.toHaveAttribute("data-writes");

    await user.click(within(coming).getByRole("button", { name: "Aktivera" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("button", { name: "Aktivera 2027/28" })).toHaveAttribute("data-writes", "PLANERING");
  });

  it("marks the link to the rollover wizard as planering's write (Läsbehörighet)", () => {
    state.years = [{ ...y26, predecessorId: null }];
    renderPage();
    expect(within(rowOf("2026/27")).getByRole("link", { name: /Rulla vidare/ })).toHaveAttribute("data-writes", "PLANERING");
  });
});
