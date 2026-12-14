import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { TemplateKind } from "@/lib/column-fields";
import type { MappingTemplate } from "@/lib/column-mapping";
import { readTable } from "@/lib/column-table";
import { readFixture } from "@/lib/__fixtures__/skola24-read";
import { ColumnMappingPanel, type MappingState } from "./column-mapping-panel";

/**
 * Filer från Skola24 in the one panel (Formatbeskrivare, X3): which description is applied and when, what the panel says of a
 * file read by one, and what it takes away (the header row to choose, the template to save) when the file has no header row.
 */

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => {
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}(${Object.values(values).join("|")})` : key);
    t.has = () => true;
    return t;
  },
}));

function renderPanel(kind: TemplateKind, text: string, templates: MappingTemplate[] = [], compact = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <ColumnMappingPanel kind={kind} table={readTable(text)} templates={templates} onChange={onChange} compact={compact} />
    </QueryClientProvider>,
  );
  const state = () => onChange.mock.calls.at(-1)![0] as MappingState;
  return { onChange, state };
}

const PUPILS = readFixture("elever-klass.tsv");
const PARENTS = readFixture("foraldrar.csv");
const STAFF = readFixture("personal.csv");

const pupilsTemplate = (): MappingTemplate => ({
  id: "t1",
  kind: "students",
  name: "Skolans egen",
  headerRow: null,
  placements: [
    { key: "personnummer", label: "", field: null },
    { key: "efternamn", label: "Efternamn", field: "lastName" },
    { key: "fornamn", label: "Förnamn", field: "firstName" },
    { key: "klass", label: "Klass", field: "className" },
  ],
});

describe("a Skola24 description in the column panel", () => {
  it("is applied by itself on the exact documented headers, and names no gap: a pupils' file with no address is one the import takes", () => {
    const { state } = renderPanel("students", PUPILS);
    expect(screen.getByText(/^format\.recognised\(/)).toBeInTheDocument();
    // Personer utan e-postadress: the address is no field the pupils' import needs, so the file's lack of one is no gap.
    expect(screen.queryByText(/^format\.gap\(/)).not.toBeInTheDocument();
    expect(state().assignment).toEqual([null, "lastName", "firstName", "className"]);
    expect(state().applied.problems).toEqual([]);
    // Skola24's page gives the pupils' columns in no one order, so there is no header row to ask about.
    expect(screen.queryByLabelText("format.header.label")).not.toBeInTheDocument();
  });

  it("says where it comes from: the page, and the date the page carries", () => {
    renderPanel("students", PUPILS);
    expect(screen.getByText("format.source(2026-06-24)")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "format.sourceLink" });
    expect(link).toHaveAttribute("href", "https://www.skola24.com/support/schema/manualer/elevhantering/");
    expect(link).toHaveAttribute("rel", "noreferrer");
  });

  it.each([false, true])("leaves no empty box where a school has no template to say (compact: %s)", (compact) => {
    // A box with nothing in it still has the gap the panel puts between its parts, so the description's notice stood further down than it should.
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <ColumnMappingPanel kind="students" table={readTable(PUPILS)} templates={[]} onChange={() => undefined} compact={compact} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/^format\.recognised\(/)).toBeInTheDocument();
    expect(container.querySelectorAll("div:empty")).toHaveLength(0);
  });

  it("is not applied by itself when a school's own template fits: the template is what the school said", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("students", PUPILS, [pupilsTemplate()]);
    expect(screen.queryByText(/^format\.recognised/)).not.toBeInTheDocument();
    expect(screen.getByText("template.applied(Skolans egen)")).toBeInTheDocument();
    expect(state().assignment).toEqual([null, "lastName", "firstName", "className"]);

    // The user's own choice of the description is applied, template or not, and is said as the user's: read as they chose, not "recognised".
    await user.selectOptions(screen.getByLabelText("format.label"), "skola24-elever-klass");
    expect(screen.getByText(/^format\.read\(/)).toBeInTheDocument();
    expect(screen.queryByText(/^format\.recognised/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^template\.applied/)).not.toBeInTheDocument();
  });

  it("says a file the panel applied by itself as recognised, and the same file read as the user chose as read", async () => {
    const user = userEvent.setup();
    renderPanel("students", PUPILS);
    expect(screen.getByText(/^format\.recognised\(/)).toBeInTheDocument();
    expect(screen.queryByText(/^format\.read/)).not.toBeInTheDocument();

    // Choosing the description the panel had already found is still a choice: the sentence is the user's from then on.
    await user.selectOptions(screen.getByLabelText("format.label"), "skola24-elever-klass");
    expect(screen.getByText(/^format\.read\(/)).toBeInTheDocument();
    expect(screen.queryByText(/^format\.recognised/)).not.toBeInTheDocument();

    // And back to "recognise it": the panel's own again.
    await user.selectOptions(screen.getByLabelText("format.label"), "");
    expect(screen.getByText(/^format\.recognised\(/)).toBeInTheDocument();
    expect(screen.queryByText(/^format\.read/)).not.toBeInTheDocument();
  });

  it("offers a file that is not exact and applies it when the user says so, naming the columns it lacks", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("students", "Personnummer\tEfternamn\tFörnamn\n19000105-0001\tTestsson\tÅsa\n");
    expect(screen.queryByText(/^format\.(recognised|read)/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "format.use" }));
    // Said as read, as the user asked ("Läs den så"), never as recognised: it was offered, and the file does not have the whole description's columns.
    expect(screen.getByText(/^format\.read\(/)).toBeInTheDocument();
    expect(screen.queryByText(/^format\.recognised/)).not.toBeInTheDocument();
    expect(screen.getByText("format.missing(1|Klass)")).toBeInTheDocument();
    expect(state().assignment).toEqual([null, "lastName", "firstName"]);
  });

  describe("beside a school's own template that does not quite fit", () => {
    // A template for the pupils' file that also expects a column ("Mentor") the file does not have: X2 offers it ("Använd ändå"), and does not
    // apply it by itself, so the description is applied by itself on the file's exact headers. Hiding the offer then made the template the
    // school wrote invisible for exactly the file it was written for.
    const almost = (): MappingTemplate => ({
      ...pupilsTemplate(),
      placements: [...pupilsTemplate().placements, { key: "mentor", label: "Mentor", field: "phone" }],
    });
    const same = (): MappingTemplate => ({ ...pupilsTemplate(), id: "t2", name: "Skolans andra" });

    it.each([false, true])("is still offered when the description is applied by itself (compact: %s), and is taken on the user's say", async (compact) => {
      const user = userEvent.setup();
      const { state } = renderPanel("students", PUPILS, [almost()], compact);
      expect(screen.getByText(/^format\.recognised\(/)).toBeInTheDocument();
      expect(screen.getByText("template.offered(Skolans egen|1)")).toBeInTheDocument();
      // The description's own columns are what is placed until the user says otherwise.
      expect(state().assignment).toEqual([null, "lastName", "firstName", "className"]);

      await user.click(screen.getByRole("button", { name: "template.useAnyway" }));
      expect(screen.getByText("template.applied(Skolans egen)")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "template.useAnyway" })).not.toBeInTheDocument();
      expect(screen.queryByText(/^template\.offered/)).not.toBeInTheDocument();
    });

    it("is not offered once the user has chosen the description: that choice is the user's, template or not", async () => {
      const user = userEvent.setup();
      renderPanel("students", PUPILS, [almost()]);
      expect(screen.getByText("template.offered(Skolans egen|1)")).toBeInTheDocument();

      await user.selectOptions(screen.getByLabelText("format.label"), "skola24-elever-klass");
      expect(screen.getByText(/^format\.read\(/)).toBeInTheDocument();
      expect(screen.queryByText(/^template\.offered/)).not.toBeInTheDocument();
    });

    it("is offered again when the user says none of the descriptions, as it was before the description existed", async () => {
      const user = userEvent.setup();
      renderPanel("students", PUPILS, [almost()]);
      await user.selectOptions(screen.getByLabelText("format.label"), "none");
      expect(screen.getByText("template.offered(Skolans egen|1)")).toBeInTheDocument();
    });

    it("names two templates that fit equally, as it does for a file the description does not apply to", () => {
      renderPanel("students", PUPILS, [pupilsTemplate(), same()]);
      expect(screen.getByText("template.ambiguous")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Skolans egen" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Skolans andra" })).toBeInTheDocument();
    });

    // A school's template that places the columns otherwise than the description does: it skips the class column that Skola24 places.
    const otherwise = (): MappingTemplate => ({
      ...almost(),
      placements: almost().placements.map((post) => (post.key === "klass" ? { ...post, field: null } : post)),
    });

    it.each([false, true])("does not say the columns are placed as Skola24 describes once the user has taken the school's template (compact: %s)", async (compact) => {
      const user = userEvent.setup();
      const { state } = renderPanel("students", PUPILS, [otherwise()], compact);
      expect(state().assignment).toEqual([null, "lastName", "firstName", "className"]);
      await user.click(screen.getByRole("button", { name: "template.useAnyway" }));
      expect(screen.getByText("template.applied(Skolans egen)")).toBeInTheDocument();
      // The columns are the template's now, and the panel does not say two things about where they come from.
      expect(state().assignment).toEqual([null, "lastName", "firstName", null]);
      expect(screen.queryByText(/^format\.recognised\(/)).not.toBeInTheDocument();
      expect(screen.getByText(/^format\.recognisedByTemplate\(/)).toBeInTheDocument();
    });
  });

  it("is dropped when the user says none of them, and the columns are as X2 places them", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("students", PUPILS);
    await user.selectOptions(screen.getByLabelText("format.label"), "none");
    expect(screen.queryByText(/^format\.recognised/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^format\.gap/)).not.toBeInTheDocument();
    // The importer's own spellings place every header it knows; the personnummer column is left to X2, which drops it.
    expect(state().assignment).toEqual([undefined, "lastName", "firstName", "className"]);
    expect(state().applied.dropped).toHaveLength(1);
  });

  it("is not in the panel at all for a kind Skola24 has no file for", () => {
    renderPanel("rooms", "namn;kod\nA1;a\n");
    expect(screen.queryByLabelText("format.label")).not.toBeInTheDocument();
  });
});

describe("a file with no header row", () => {
  it("has no header row to choose and no template to save: the description is what recognises it", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("guardians", PARENTS);
    expect(screen.getByRole("button", { name: "format.use" })).toBeInTheDocument();
    // Only offered, so no column is placed, but the first guardian is a person and not the header row: there is none to choose.
    expect(screen.queryByLabelText("headerRow.label")).not.toBeInTheDocument();
    expect(state().block.headerRowNumber).toBe(0);
    expect(state().block.body).toHaveLength(4);
    expect(state().assignment.every((entry) => entry === undefined)).toBe(true);

    await user.click(screen.getByRole("button", { name: "format.use" }));
    expect(state().block.headerRowNumber).toBe(0);
    expect(state().block.body).toHaveLength(4);
    expect(screen.queryByLabelText("headerRow.label")).not.toBeInTheDocument();
    expect(screen.queryByText("save.title")).not.toBeInTheDocument();
    // The description said which column is the mobile number, so it is not dropped as a personnummer: two columns are, not three.
    expect(state().applied.dropped).toHaveLength(2);
    expect(state().assignment).toEqual([null, null, "firstName", "lastName", "email", "phone"]);
  });

  it("reads a file of TF numbers with every row a person, as Skola24's own course files are", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("guardians", readFixture("foraldrar-tf.csv"));
    await user.click(screen.getByRole("button", { name: "format.use" }));
    expect(state().block.headerRowNumber).toBe(0);
    expect(state().block.body).toHaveLength(4);
    expect(state().assignment).toEqual([null, null, "firstName", "lastName", "email"]);
    expect(state().applied.dropped).toHaveLength(2);
    expect(screen.getByText("format.missing(1|Mobilnummer för vårdnadshavare)")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/TF0/);
  });

  it("can be told that it has a header row after all, and is then read on its headers", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("guardians", PARENTS);
    await user.click(screen.getByRole("button", { name: "format.use" }));
    await user.selectOptions(screen.getByLabelText("format.header.label"), "present");
    expect(state().block.headerRowNumber).toBe(1);
    expect(screen.getByLabelText("headerRow.label")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("format.header.label"), "absent");
    expect(state().block.headerRowNumber).toBe(0);
  });
});

describe("the header mode and the tone of a possible mark (g670b L-6, g679 L-4)", () => {
  it("starts again when the header mode is changed: what the user placed or treated was in the other reading's columns", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("guardians", PARENTS);
    await user.click(screen.getByRole("button", { name: "format.use" }));
    await user.selectOptions(screen.getByLabelText("format.header.label"), "present");
    const asRead = state().assignment;
    const field = screen.getAllByRole("combobox", { name: /^columns\.fieldOf\(/ })[0]! as HTMLSelectElement;
    const other = [...field.options].find((option) => option.value !== field.value && option.value !== "")!.value;
    await user.selectOptions(field, other);
    expect(state().assignment).not.toEqual(asRead);

    await user.selectOptions(screen.getByLabelText("format.header.label"), "absent");
    await user.selectOptions(screen.getByLabelText("format.header.label"), "present");
    expect(state().assignment).toEqual(asRead);
  });

  it("says a column that may be a mark as a warning, and a note about the same column as treated in another tone", async () => {
    const user = userEvent.setup();
    renderPanel("teachers", `förnamn;efternamn;e-postadress;Sekretess\nÅsa;Provsson;asa@example.invalid;0\nErik;Exempel;erik@example.invalid;1\n`);
    // The notice's tone is its surface (components/ui/notice.tsx).
    const warned = screen.getByText("suspectedMark(Sekretess|1)").closest("[role]")!;
    expect(warned.className).toContain("bg-warning/10");
    await user.click(screen.getByRole("button", { name: "treatAsMark" }));
    expect(screen.getByText("treatedMark(Sekretess)").closest("[role]")!.className).not.toContain("bg-warning/10");
  });
});

describe("what the description says of a column that is not read", () => {
  it("says why under the column, and stops saying it when the user places the column", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("teachers", STAFF);
    await user.click(screen.getByRole("button", { name: "format.use" }));
    for (const reason of ["school", "department", "confidentialMark", "needsPost"]) {
      expect(screen.getAllByText(`format.unread.${reason}`).length).toBeGreaterThan(0);
    }
    expect(state().assignment[5]).toBeNull();

    // The signature: placed by the user, who then has what the importer says of it.
    await user.selectOptions(screen.getByRole("combobox", { name: "columns.fieldOf(signatur)" }), "signature");
    expect(state().assignment[5]).toBe("signature");
    expect(screen.queryByText("format.unread.needsPost")).not.toBeInTheDocument();
  });

  it("leaves out the row Skola24's own mark names, says so, and reads the rest", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("teachers", STAFF);
    await user.click(screen.getByRole("button", { name: "format.use" }));
    // Not rows of the table the mapping reads at all: no cell of the marked person is in the block, a sample or the mapped rows.
    expect(state().block.rowNumbers).toEqual([1, 2]);
    expect(state().applied.rows).toHaveLength(2);
    expect(JSON.stringify(state().applied.rows)).not.toContain("Maria");
    expect(screen.getByText("held(1|3)")).toBeInTheDocument();
    expect(state().applied.ok).toBe(true);
  });
});

/**
 * g370-L-6 and the review g678-679: a column whose header spells the confidential mark holds its rows back whatever description is chosen, or none, from the first
 * preview, and whatever the cell says that is not no (Ja, X, 01, 1.0, TRUE); a column that only may be one is said, per column, with a way out that holds its rows.
 */
describe("a confidential mark in a file, whichever description it is read by", () => {
  const PLAIN = "förnamn;efternamn;e-postadress;";

  it("holds the rows of a column called sekretessmarkering from the first preview, with no description chosen, and whatever the cell says", () => {
    const { state } = renderPanel(
      "teachers",
      `${PLAIN}Sekretessmarkering\nÅsa;Provsson;asa@example.invalid;0\nErik;Exempel;erik@example.invalid;Ja\nBo;Ek;bo@example.invalid;\nIda;Is;ida@example.invalid;X\n`,
    );
    expect(state().block.rowNumbers).toEqual([2, 4]);
    expect(JSON.stringify(state().applied.rows)).not.toMatch(/Erik|Ida/);
    expect(screen.getByText("held(2|3, 5)")).toBeInTheDocument();
    expect(screen.queryByText(/^suspectedMark\(/)).not.toBeInTheDocument();
  });

  it("holds them in the compact dialog as well", () => {
    const { state } = renderPanel("teachers", `${PLAIN}sekretessmarkering\nÅsa;Provsson;asa@example.invalid;1.0\nErik;Exempel;erik@example.invalid;0\n`, [], true);
    expect(state().block.rowNumbers).toEqual([3]);
    expect(screen.getByText("held(1|2)")).toBeInTheDocument();
  });

  it("holds them in a Skola24 file the user has chosen the description of, and does not say it twice", async () => {
    const user = userEvent.setup();
    const headers = "skolans namn;avdelning;personnummer;förnamn;efternamn;signatur;e-postadress;sekretessmarkering\n";
    const { state } = renderPanel(
      "teachers",
      `${headers}S;A;19000103-0001;Åsa;Provsson;ASP;asa@example.invalid;0\nS;A;19000103-0002;Erik;Exempel;EEX;erik@example.invalid;Ja\nS;A;19000103-0003;Bo;Ek;BEK;bo@example.invalid;01\n`,
    );
    await user.selectOptions(screen.getByLabelText("format.label"), "skola24-personal-csv");
    expect(state().block.rowNumbers).toEqual([2]);
    expect(screen.getByText("held(2|3, 4)")).toBeInTheDocument();
  });

  it("holds the rows of a Skola24 file's own column that the description has not been chosen for, before the user has clicked anything", () => {
    const headers = "skolans namn;avdelning;personnummer;förnamn;efternamn;signatur;e-postadress;sekretessmarkering\n";
    const { state } = renderPanel("teachers", `${headers}S;A;19000103-0001;Åsa;Provsson;ASP;asa@example.invalid;0\nS;A;19000103-0002;Erik;Exempel;EEX;erik@example.invalid;1\n`);
    expect(state().block.rowNumbers).toEqual([2]);
    expect(screen.getByText("held(1|3)")).toBeInTheDocument();
  });

  it("says a column that may be a mark under another name, reads its rows, and holds them when the user says it is one", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel(
      "teachers",
      `${PLAIN}Sekretess\nÅsa;Provsson;asa@example.invalid;0\nErik;Exempel;erik@example.invalid;1\nBo;Ek;bo@example.invalid;\n`,
    );
    // Said, with the column's name and the number of rows that would mark, before anything is chosen; the rows are read, and nothing is held.
    expect(screen.getByText("suspectedMark(Sekretess|1)")).toBeInTheDocument();
    expect(state().block.rowNumbers).toEqual([2, 3, 4]);
    expect(screen.queryByText(/^held\(/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "treatAsMark" }));
    expect(state().block.rowNumbers).toEqual([2, 4]);
    expect(JSON.stringify(state().applied.rows)).not.toContain("Erik");
    expect(screen.getByText("held(1|3)")).toBeInTheDocument();
    expect(screen.getByText("treatedMark(Sekretess)")).toBeInTheDocument();
    expect(screen.queryByText(/^suspectedMark\(/)).not.toBeInTheDocument();

    // And the user can read them again.
    await user.click(screen.getByRole("button", { name: "readAnyway" }));
    expect(state().block.rowNumbers).toEqual([2, 3, 4]);
    expect(screen.getByText("suspectedMark(Sekretess|1)")).toBeInTheDocument();
    expect(screen.queryByText(/^treatedMark\(/)).not.toBeInTheDocument();
  });

  it("says it in the compact dialog too, once for each column with its own count, and the way out holds only that column's rows", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel(
      "teachers",
      `${PLAIN}Skydd1;Skydd2\nÅsa;Provsson;asa@example.invalid;1;1\nErik;Exempel;erik@example.invalid;1;0\nBo;Ek;bo@example.invalid;0;0\n`,
      [],
      true,
    );
    expect(screen.getByText("suspectedMark(Skydd1|2)")).toBeInTheDocument();
    expect(screen.getByText("suspectedMark(Skydd2|1)")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "treatAsMark" })[1]!);
    // Skydd2 is a mark: only Åsa's row goes. Skydd1 is said still, now for the one row that is read.
    expect(state().block.rowNumbers).toEqual([3, 4]);
    expect(screen.getByText("suspectedMark(Skydd1|1)")).toBeInTheDocument();
    expect(screen.queryByText("suspectedMark(Skydd2|1)")).not.toBeInTheDocument();
  });

  it("says a column of Ja and Nej whatever it is called, and nothing of a column of 0 and 1, or one the user has placed", () => {
    renderPanel("teachers", `${PLAIN}Mentor\nÅsa;Provsson;asa@example.invalid;Ja\nErik;Exempel;erik@example.invalid;Nej\n`);
    expect(screen.getByText("suspectedMark(Mentor|1)")).toBeInTheDocument();
  });

  it("says nothing of an Årskurs of 1s, a Heltid of 0 and 1, or a Anmärkning with other text", () => {
    renderPanel(
      "teachers",
      `${PLAIN}Årskurs;Heltid;Anmärkning\nÅsa;Provsson;asa@example.invalid;1;1;Kommer sent\nErik;Exempel;erik@example.invalid;1;0;Ja\n`,
    );
    expect(screen.queryByText(/^suspectedMark\(/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^held\(/)).not.toBeInTheDocument();
  });

  it("says nothing of a column the user has placed in a field of the import", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("teachers", `${PLAIN}Signatur;Skyddad\nÅsa;Provsson;asa@example.invalid;ASP;1\nErik;Exempel;erik@example.invalid;EEX;0\n`);
    expect(screen.getByText("suspectedMark(Skyddad|1)")).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "columns.fieldOf(Skyddad)" }), "signature");
    expect(state().assignment[4]).toBe("signature");
    expect(screen.queryByText(/^suspectedMark\(/)).not.toBeInTheDocument();
  });

  it("starts again when the header row, or the description, is chosen anew: the column the user treated as a mark is another column then", async () => {
    const user = userEvent.setup();
    const { state } = renderPanel("teachers", `${PLAIN}Sekretess\nÅsa;Provsson;asa@example.invalid;0\nErik;Exempel;erik@example.invalid;1\n`);
    await user.click(screen.getByRole("button", { name: "treatAsMark" }));
    expect(state().block.rowNumbers).toEqual([2]);
    await user.selectOptions(screen.getByLabelText("format.label"), "none");
    expect(state().block.rowNumbers).toEqual([2, 3]);
    expect(screen.getByText("suspectedMark(Sekretess|1)")).toBeInTheDocument();
  });
});
