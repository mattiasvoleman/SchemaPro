import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { ApiError, api } from "@/lib/api";
import type { RetentionKind, RetentionOverview } from "@/lib/retention-types";
import { RETENTION_DATA_TYPES } from "@/lib/retention-types";
import DataProtectionPage from "./page";

/**
 * /admin/dataskydd over the real hooks and the real Swedish messages (an
 * untranslated key or an unfilled ICU argument throws), with the gateway
 * answering by path. What only this page decides: that every kind starts
 * "Ej beslutat" and says nothing will go, what a period would take before
 * it is saved, that a choice which takes something is said to be
 * irreversible and saved with the destructive button, one decision per
 * kind with months only for a period, a refusal's sentence, and the runs as
 * counts.
 */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const get = api.get as unknown as Mock;
const post = api.post as unknown as Mock;
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
// Hela skolans data asks who the signed-in administrator is (school-export-card.test.tsx has its own cases).
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ profile: { adminProfile: "FULL" } }) }));

const undecided = (): RetentionKind[] =>
  RETENTION_DATA_TYPES.map((dataType) => ({ dataType, current: null, waitsUntil: null, preview: null, purgedBefore: null }));

const overview = (patch: Partial<RetentionOverview> = {}): RetentionOverview => ({
  timezone: "Europe/Stockholm",
  nightlyHour: 3,
  kinds: undecided(),
  runs: [],
  history: [],
  fixedCleanings: { runsToday: true, decision: null, pausedFrom: "2027-01-01" },
  ...patch,
});

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <DataProtectionPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const row = (name: string) => screen.getByRole("button", { name: `Ändra gallringsperioden för ${name}` }).closest("li")!;

describe("/admin/dataskydd", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/retention") return overview();
      // The read log's picker (access-log-card.test.tsx has its own cases).
      if (path === "/api/v1/users") return [];
      if (path === "/api/v1/school-exports") return [];
      if (path.startsWith("/api/v1/retention/preview")) {
        const months = Number(new URLSearchParams(path.split("?")[1]).get("months"));
        return { cutoff: months === 12 ? "2025-10-21" : "2026-04-21", due: months === 12 ? 1234 : 0, held: 0 };
      }
      throw new Error(`unexpected GET ${path}`);
    });
  });

  it("starts every kind at Ej beslutat, and says a purge cannot be undone before anything else", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { level: 1, name: "Dataskydd och gallring" })).toBeInTheDocument();
    expect(screen.getByText("En gallring går inte att ångra i Rastra Schema")).toBeInTheDocument();
    expect(screen.getByText(/Rastra Schema gör ännu inga arkivuttag/)).toBeInTheDocument();
    await screen.findByRole("button", { name: "Ändra gallringsperioden för Närvaro" });
    for (const name of ["Närvaro", "Frånvaroanmälningar", "Ledighetsansökningar", "Notiser", "Ändringsloggar", "Frånvaroorsaker", "Läslogg", "Vikarieförfrågningar", "Slutade personer"]) {
      expect(within(row(name)).getByText("Ej beslutat")).toBeInTheDocument();
    }
    // Vikariefrågan: what is purged and what stays, and that an open question never goes.
    const requests = within(row("Vikarieförfrågningar"));
    expect(requests.getByText(/vem som tillfrågades och svarade/)).toBeInTheDocument();
    // The decision on attendance is taken here, so it is said here that the month sums of Frånvarostatistik (no pupil in
    // them, five or more behind each) are kept for three läsår whatever is decided: they are not purged with the marks.
    const attendance = within(row("Närvaro"));
    expect(attendance.getByText(/Månadssummor av frånvaro per klass och för skolan, utan enskilda elever och med minst fem elever bakom varje siffra, sparas i tre läsår oavsett detta beslut/)).toBeInTheDocument();
    expect(requests.getByText(/En fråga som står öppen gallras aldrig/)).toBeInTheDocument();
    expect(requests.getByText(/Vikariebesluten och vikariepassen finns kvar/)).toBeInTheDocument();
    expect(screen.getByText("Ingen gallring har körts än.")).toBeInTheDocument();
    expect(screen.getByText("Inga beslut än. Allt sparas tills ett beslut finns.")).toBeInTheDocument();
  });

  it("counts what a period would take before it is saved, warns that it cannot be restored, and saves one decision", async () => {
    const decided: RetentionOverview = overview({
      kinds: undecided().map((kind) =>
        kind.dataType === "ATTENDANCE"
          ? {
              ...kind,
              current: { dataType: "ATTENDANCE", decision: "PURGE_AFTER", months: 12, reference: "DHP 4.1", decidedAt: "2026-10-21T09:00:00Z", decidedBy: "Ada Rektor" },
              waitsUntil: "2026-10-23",
              preview: { cutoff: "2025-10-21", due: 1234, held: 0 },
            }
          : kind,
      ),
    });
    post.mockResolvedValue(decided);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Ändra gallringsperioden för Närvaro" }));
    const dialog = await screen.findByRole("dialog", { name: "Närvaro: hur länge sparas det?" });
    expect(within(dialog).getByText("Inget gallras så länge inget är beslutat.")).toBeInTheDocument();
    // Nothing chosen yet is nothing to save.
    expect(within(dialog).getByRole("button", { name: "Spara beslut" })).toBeDisabled();

    await user.selectOptions(within(dialog).getByLabelText("Beslut"), "12");
    expect(await within(dialog).findByText(/I dag är 1\s234 poster daterade före 21 oktober 2025/)).toBeInTheDocument();
    expect(within(dialog).getByText("Det som gallras kan inte återställas")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/Referens i dokumenthanteringsplanen/), "DHP 4.1");
    await user.click(within(dialog).getByRole("button", { name: "Spara beslut" }));

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith("/api/v1/retention/decisions", { dataType: "ATTENDANCE", decision: "PURGE_AFTER", months: 12, reference: "DHP 4.1" });
    expect(toast.success).toHaveBeenCalledWith("Beslutet är sparat.");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // The page as the gateway answered: the period, who and when, the night it starts, what it takes.
    const attendance = row("Närvaro");
    expect(within(attendance).getByText("Gallras efter 1 år")).toBeInTheDocument();
    expect(within(attendance).getByText(/Beslutat 21 oktober 2026 kl\. 11:00 av Ada Rektor · Referens: DHP 4\.1/)).toBeInTheDocument();
    expect(within(attendance).getByText("Börjar gälla natten mot 23 oktober 2026. Fram till dess gäller det tidigare beslutet.")).toBeInTheDocument();
    expect(within(attendance).getByText(/1\s234 poster är daterade före 21 oktober 2025 och gallras vid nästa körning/)).toBeInTheDocument();
  });

  it("saves Bevaras without months and with the ordinary button, and shows a refusal where it was pressed", async () => {
    post.mockRejectedValueOnce(new ApiError(403, "no", "RETENTION_PREVIEW_IS_THE_ADMINS"));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Ändra gallringsperioden för Slutade personer" }));
    const dialog = await screen.findByRole("dialog");
    await user.selectOptions(within(dialog).getByLabelText("Beslut"), "KEEP");
    expect(within(dialog).getByText("Inget gallras. Beslutet sparas i historiken.")).toBeInTheDocument();
    expect(within(dialog).queryByText("Det som gallras kan inte återställas")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Spara beslut" }));
    expect(post).toHaveBeenCalledWith("/api/v1/retention/decisions", { dataType: "DEPARTED_PEOPLE", decision: "KEEP" });
    expect(await within(dialog).findByText("Bara skolans administratör ser och bestämmer gallringen.")).toBeInTheDocument();
    // The people's choices are written as pseudonymisation.
    expect(within(dialog).getByRole("option", { name: "Pseudonymiseras efter 1 år" })).toBeInTheDocument();
  });

  it("says everything pseudonymising a person does, on the page and beside the count, own notices whatever Notiser says", async () => {
    const effects = [
      "Namn, e-post, telefon och SS12000-id ersätts.",
      "Inloggningen tas bort.",
      "Alla personens egna notiser tas bort, oavsett beslutet för Notiser. Notiser till andra som nämner personen följer det beslutet.",
      "Kopplingar mellan personen och vårdnadshavare eller elever tas bort.",
      "Personens enheter för push och val av e-post och push tas bort.",
      "Signatur och anteckning tas bort från personens tjänster. Tjänsterna finns kvar, och tidigare versioner behåller signaturen tills Ändringsloggar gallrar läsåret.",
    ];
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("button", { name: "Ändra gallringsperioden för Slutade personer" });
    const people = row("Slutade personer");
    expect(within(people).getByText(/väntar till och med den 30 november det läsåret/)).toBeInTheDocument();
    const list = within(people).getByRole("list", { name: "När en person pseudonymiseras:" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual(effects);
    // Only the people say it: no other kind's row has the list.
    expect(within(row("Notiser")).queryByRole("list")).not.toBeInTheDocument();

    await user.click(within(people).getByRole("button", { name: "Ändra gallringsperioden för Slutade personer" }));
    const dialog = await screen.findByRole("dialog");
    // Bevaras pseudonymises nobody, so says nothing of it.
    await user.selectOptions(within(dialog).getByLabelText("Beslut"), "KEEP");
    expect(within(dialog).queryByRole("list")).not.toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText("Beslut"), "12");
    expect(
      await within(dialog).findByText(/1\s234 personer avaktiverades före 21 oktober 2025 och pseudonymiseras när perioden börjar gälla, som listan beskriver\./),
    ).toBeInTheDocument();
    const beside = within(dialog).getByRole("list", { name: "När en person pseudonymiseras:" });
    expect(within(beside).getAllByRole("listitem").map((item) => item.textContent)).toEqual(effects);
  });

  it("says what a human has to put right: a parked login and rows the database refuses", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/retention")
        return overview({
          runs: [
            {
              startedAt: "2026-10-21T01:05:00Z",
              finishedAt: "2026-10-21T01:06:00Z",
              status: "DONE",
              periods: { ATTENDANCE: 12, DEPARTED_PEOPLE: 12 },
              cutoffs: { ATTENDANCE: "2025-10-21", DEPARTED_PEOPLE: "2025-10-21" },
              counts: { ATTENDANCE: 10, DEPARTED_PEOPLE: 2 },
              // Not complete: two for rows the database refuses, one for the night's cap alone.
              complete: { ATTENDANCE: false, NOTIFICATIONS: false, CHANGE_LOGS: false, DEPARTED_PEOPLE: true },
              waiting: { DEPARTED_PEOPLE_LOGIN_PARKED: 2, ATTENDANCE_REFUSED: 1, CHANGE_LOGS_REFUSED: 3 },
            },
          ],
        });
      if (path === "/api/v1/school-exports") return [];
      throw new Error(`unexpected GET ${path}`);
    });
    renderPage();
    const table = await screen.findByRole("table", { name: "Senaste gallringar" });
    const cells = within(table).getAllByRole("cell").map((cell) => cell.textContent ?? "");
    expect(cells[3]).toBe(
      "2 inloggningar är parkerade: leverantören har inte tagit bort dem på sju nätter, och någon behöver rätta det hos leverantören. De frågas bara var fjortonde natt · Närvaro: 1 rad går inte att ta bort automatiskt och behöver ses över; resten av slaget fortsätter nästa natt · Ändringsloggar: 3 rader går inte att ta bort automatiskt och behöver ses över; resten av slaget fortsätter nästa natt · Notiser fortsätter nästa natt",
    );
  });

  it("lists a night's run as counts, with what waits and what continues", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/retention")
        return overview({
          runs: [
            {
              startedAt: "2026-10-21T01:05:00Z",
              finishedAt: "2026-10-21T01:06:00Z",
              status: "DONE",
              periods: { ATTENDANCE: 12, DEPARTED_PEOPLE: 12 },
              cutoffs: { ATTENDANCE: "2025-10-21", DEPARTED_PEOPLE: "2025-10-21" },
              counts: { ATTENDANCE: 100000, DEPARTED_PEOPLE: 2 },
              complete: { ATTENDANCE: false, DEPARTED_PEOPLE: true },
              waiting: { DEPARTED_PEOPLE_SCB: 1, DEPARTED_PEOPLE_LOGIN: 1 },
            },
          ],
        });
      if (path === "/api/v1/school-exports") return [];
      throw new Error(`unexpected GET ${path}`);
    });
    renderPage();
    const table = await screen.findByRole("table", { name: "Senaste gallringar" });
    const cells = within(table).getAllByRole("cell").map((cell) => cell.textContent ?? "");
    expect(cells).toHaveLength(4);
    expect(cells[0]).toBe("21 oktober 2026 kl. 03:05");
    expect(cells[1]).toBe("Klar");
    expect(cells[2]).toMatch(/^Närvaro 100\s000 · Slutade personer 2$/);
    expect(cells[3]).toBe(
      "1 lärare väntar på SCB-filen · 1 inloggning kunde inte tas bort och försöks igen nästa natt · Närvaro fortsätter nästa natt",
    );
  });

  it("says the settings could not be read, and changes nothing", async () => {
    get.mockRejectedValue(new ApiError(500, "boom"));
    renderPage();
    expect(await screen.findByText("Gallringsinställningarna kunde inte läsas")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Ändra gallringsperioden/ })).not.toBeInTheDocument();
  });
});

describe("/admin/dataskydd: de fasta städningarna (P3b)", () => {
  const paused = overview({
    fixedCleanings: {
      runsToday: false,
      decision: { runs: false, reference: "Dnr 12, punkt 4", decidedAt: "2026-12-20T09:00:00.000Z" },
      pausedFrom: "2027-01-01",
    },
  });

  beforeEach(() => {
    vi.resetAllMocks();
    get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/retention") return overview();
      if (path === "/api/v1/users") return [];
      if (path === "/api/v1/school-exports") return [];
      throw new Error(`unexpected GET ${path}`);
    });
  });

  it("names the three cleanings and what goes on regardless, and says that a school with no decision is paused from 2027-01-01", async () => {
    renderPage();
    const card = (await screen.findByRole("heading", { name: "Fasta städningar" })).closest("section")!;
    expect(within(card).getByText(/Frånvarostatistiken per klass och månad/)).toBeInTheDocument();
    expect(within(card).getByText(/Beställningsraden för en kopia av skolans data/)).toBeInTheDocument();
    expect(within(card).getByText(/Listan över lärare som påmints om rapportering, efter 60 dagar/)).toBeInTheDocument();
    expect(within(card).getByText(/exportfilens delar efter 72 timmar/)).toBeInTheDocument();
    expect(within(card).getByText("De tre städningarna körs.")).toBeInTheDocument();
    expect(within(card).getByText(/Skolan har inte bestämt något\. De körs fram till 1 januari 2027 och är pausade/)).toBeInTheDocument();
  });

  it("shows the database's answer and the decision, with its reference, when the school has paused them", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/retention") return paused;
      if (path === "/api/v1/users") return [];
      if (path === "/api/v1/school-exports") return [];
      throw new Error(`unexpected GET ${path}`);
    });
    renderPage();
    const card = (await screen.findByRole("heading", { name: "Fasta städningar" })).closest("section")!;
    expect(within(card).getByText("De tre städningarna är pausade. Inget av det de rör tas bort.")).toBeInTheDocument();
    expect(within(card).getByText(/Beslutat 20 december 2026/)).toBeInTheDocument();
    expect(within(card).getByText(/Referens: Dnr 12, punkt 4/)).toBeInTheDocument();
  });

  it("tells a school that has not decided, after the date, that they were paused for it", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/retention") return overview({ fixedCleanings: { runsToday: false, decision: null, pausedFrom: "2027-01-01" } });
      if (path === "/api/v1/users") return [];
      if (path === "/api/v1/school-exports") return [];
      throw new Error(`unexpected GET ${path}`);
    });
    renderPage();
    const card = (await screen.findByRole("heading", { name: "Fasta städningar" })).closest("section")!;
    expect(within(card).getByText(/De pausades automatiskt från och med 1 januari 2027/)).toBeInTheDocument();
  });

  it("saves a decision to pause with its reference, and shows the answer it gets back; turning them on warns that it cannot be undone", async () => {
    const user = userEvent.setup();
    post.mockResolvedValue(paused);
    renderPage();
    const card = (await screen.findByRole("heading", { name: "Fasta städningar" })).closest("section")!;
    await user.click(within(card).getByRole("button", { name: "Ändra beslutet om de fasta städningarna" }));
    const dialog = await screen.findByRole("dialog", { name: "De fasta städningarna" });
    // The school has not decided and they run today: the dialog starts at what is in force, and saving it unchanged is still a decision.
    expect(within(dialog).getByRole("combobox", { name: "Städningarna" })).toHaveValue("RUN");
    expect(within(dialog).getByText("Det som städas går inte att få tillbaka")).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "Städningarna" }), "PAUSE");
    expect(within(dialog).queryByText("Det som städas går inte att få tillbaka")).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/Referens i dokumenthanteringsplanen/), "  Dnr 12, punkt 4  ");
    await user.click(within(dialog).getByRole("button", { name: "Spara beslut" }));

    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/retention/fixed-cleanings", { runs: false, reference: "Dnr 12, punkt 4" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "De fasta städningarna" })).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("Beslutet om de fasta städningarna är sparat.");
    expect(await within(card).findByText("De tre städningarna är pausade. Inget av det de rör tas bort.")).toBeInTheDocument();
  });

  it("sends no reference when the field is empty, and says a refusal in the catalogue's sentence", async () => {
    const user = userEvent.setup();
    post.mockRejectedValue(new ApiError(403, "no", "RETENTION_PREVIEW_IS_THE_ADMINS"));
    renderPage();
    const card = (await screen.findByRole("heading", { name: "Fasta städningar" })).closest("section")!;
    await user.click(within(card).getByRole("button", { name: "Ändra beslutet om de fasta städningarna" }));
    const dialog = await screen.findByRole("dialog", { name: "De fasta städningarna" });
    await user.click(within(dialog).getByRole("button", { name: "Spara beslut" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/retention/fixed-cleanings", { runs: true }));
    expect(await within(dialog).findByText("Bara skolans administratör ser och bestämmer gallringen.")).toBeInTheDocument();
  });
});
