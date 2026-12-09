import { describe, expect, it } from "vitest";
import { applyMapping, describeColumns } from "@/lib/column-mapping";
import { readTable } from "@/lib/column-table";
import { readFixture } from "@/lib/__fixtures__/skola24-read";
import { readFormat } from "@/lib/skola24-format";
import { formatById } from "@/lib/skola24-formats";

/**
 * A person with the confidential mark is never read (the user's decision, X3 design §6.1): the row is named by its number in `heldRows`,
 * and no cell of it is in the block, a sample, a mapping or a CSV.
 */
const staff = formatById("skola24-personal-csv")!;
const text = "S;A;19000103-0001;Åsa;Provsson;ASP;asa@example.invalid;\nS;A;19000103-0002;Skyddad;Person;SP;skyddad@example.invalid;1\nS;A;19000103-0003;Erik;Exempel;EEX;erik@example.invalid;\n";

describe("a held row", () => {
  it("is named by its number and is no row of the block", () => {
    const reading = readFormat(readTable(text), staff)!;
    expect(reading.heldRows).toEqual([2]);
    expect(reading.block.rowNumbers).toEqual([1, 3]);
    expect(reading.block.body).toHaveLength(2);
    expect(JSON.stringify(reading.block)).not.toMatch(/Skyddad|skyddad/);
  });

  it("is in no sample the panel shows, no mapped row and no CSV", () => {
    const reading = readFormat(readTable(text), staff)!;
    expect(JSON.stringify(describeColumns(reading.block, "teachers", reading.assignment))).not.toMatch(/Skyddad|skyddad/);
    const applied = applyMapping(reading.block, "teachers", reading.assignment);
    expect(applied.rows).toEqual([
      ["Åsa", "Provsson", "asa@example.invalid"],
      ["Erik", "Exempel", "erik@example.invalid"],
    ]);
    expect(applied.rowNumbers).toEqual([1, 3]);
    expect(applied.csv).not.toMatch(/Skyddad|skyddad/);
  });

  it("is held in a file with headers too, and a held row's overflow cells are not named", () => {
    const headers = "skolans namn;avdelning;personnummer;förnamn;efternamn;signatur;e-postadress;sekretessmarkering\n";
    const reading = readFormat(readTable(`${headers}S;A;19000103-0001;Åsa;Provsson;ASP;a@example.invalid;\nS;A;19000103-0002;Skyddad;Person;SP;s@example.invalid;1;extra\n`), staff)!;
    expect(reading.by).toBe("header");
    expect(reading.heldRows).toEqual([3]);
    expect(reading.block.rowNumbers).toEqual([2]);
    expect(reading.block.overflowRows).toEqual([]);
  });

  it("is the children's file's row with the mark as well, and in a file of TF numbers too", () => {
    const reading = readFormat(readTable(readFixture("barn.csv")), formatById("skola24-barn-csv")!)!;
    expect(reading.heldRows).toEqual([2]);
    expect(JSON.stringify(reading.block)).not.toContain("Mio");
    expect(reading.block.rowNumbers).toEqual([1]);
    const marked = "Testskolan;Avd A;19000103TF01;Åsa;Provsson;ASP;asa@example.invalid;0\r\nTestskolan;Avd B;19000103TF02;Maria;Fiktiv;MFI;maria@example.invalid;1\r\n";
    const tf = readFormat(readTable(marked), staff)!;
    expect(tf.heldRows).toEqual([2]);
    expect(JSON.stringify(tf.block)).not.toContain("Maria");
  });

  it("changes nothing for a file with no mark", () => {
    const reading = readFormat(readTable(readFixture("foraldrar.csv")), formatById("skola24-foraldrar-csv")!)!;
    expect(reading.heldRows).toEqual([]);
    expect(reading.block.rowNumbers).toEqual([1, 2, 3, 4]);
  });
});

/**
 * g370-L-6. Only the page's own header (`sekretessmarkering`) holds a row back, and only a cell that is exactly 1 (the user's decision 13, X3 design
 * §6.1: nothing else is guessed to mean it). A school's file that calls the column something else has its rows READ; the reading says that such a
 * column is there, so that the user decides, and does not hold the rows back.
 */
describe("a column that may be a confidential mark under another name", () => {
  const headers = (last: string) => `skolans namn;avdelning;personnummer;förnamn;efternamn;signatur;e-postadress;${last}\n`;
  const rows = (cells: [string, string, string]) =>
    `S;A;19000103-0001;Åsa;Provsson;ASP;a@example.invalid;${cells[0]}\nS;A;19000103-0002;Erik;Exempel;EEX;e@example.invalid;${cells[1]}\nS;A;19000103-0003;Bo;Ek;BEK;b@example.invalid;${cells[2]}\n`;

  it.each(["Sekretess", "Skyddad identitet", "Sekretessmarkerad", "Skyddade personuppgifter"])("is said when it is called %s and holds only 0, 1 and empty with a 1", (name) => {
    const reading = readFormat(readTable(headers(name) + rows(["0", "1", ""])), staff)!;
    expect(reading.heldRows).toEqual([]);
    expect(reading.block.rowNumbers).toEqual([2, 3, 4]);
    expect(reading.suspectedMarks).toEqual([{ index: 7, label: name, rows: 1 }]);
    expect(reading.columns[7]!.verdict).toEqual({ status: "unknown", suspectedMark: 1 });
  });

  it("counts the rows with a 1, the cell being exactly that after its blanks", () => {
    const reading = readFormat(readTable(headers("Sekretess") + rows([" 1 ", "1", "1"])), staff)!;
    expect(reading.suspectedMarks).toEqual([{ index: 7, label: "Sekretess", rows: 3 }]);
  });

  it.each([
    ["a cell that is anything else, Ja", ["0", "Ja", ""]],
    ["a cell that is 01", ["0", "01", ""]],
    ["a cell that is 2", ["0", "2", ""]],
    ["only 0 and empty", ["0", "0", ""]],
    ["nothing at all", ["", "", ""]],
  ] as const)("is not said for a column with %s", (_what, cells) => {
    const reading = readFormat(readTable(headers("Sekretess") + rows([...cells])), staff)!;
    expect(reading.suspectedMarks).toEqual([]);
    expect(reading.columns[7]!.verdict).toEqual({ status: "unknown" });
  });

  it("is not said for the page's own column, which holds the row back instead, nor for a documented column", () => {
    const reading = readFormat(readTable(headers("sekretessmarkering") + rows(["0", "1", ""])), staff)!;
    expect(reading.heldRows).toEqual([3]);
    expect(reading.suspectedMarks).toEqual([]);
    expect(reading.columns[7]!.verdict.status).not.toBe("unknown");
  });

  it("is not said for a column of personnummer, which is dropped, nor a file without an extra column", () => {
    const marked = readFormat(readTable(readFixture("personal.csv")), staff)!;
    expect(marked.suspectedMarks).toEqual([]);
    expect(readFormat(readTable(text), staff)!.suspectedMarks).toEqual([]);
  });
});
