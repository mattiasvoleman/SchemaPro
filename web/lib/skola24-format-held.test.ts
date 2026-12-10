import { describe, expect, it } from "vitest";
import { applyMapping, chooseHeaderRow, describeColumns } from "@/lib/column-mapping";
import { readTable } from "@/lib/column-table";
import { readFixture } from "@/lib/__fixtures__/skola24-read";
import { isMark, markColumnsOf, readFormat, rowsMarkedIn, suspectedMarksOf } from "@/lib/skola24-format";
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
 * g370-L-6 and the review g678-679. A confidential mark is a cell that does not say no, in a column the page calls `sekretessmarkering` or whose header is another
 * spelling of it, whatever description is chosen. The spelling of the value is the source system's (`Ja`, `X`, `01`, `1.0`, `TRUE`), and a protected person is not read because
 * the cell was not the number 1. A column that only MAY be a mark is said (suspectedMarksOf): the user decides, and a column she says is one holds its rows.
 */
describe("what marks a row", () => {
  it.each(["1", " 1 ", "01", "1.0", "1,0", "Ja", "ja", "J", "X", "x", "TRUE", "true", "Yes", "2", "Skyddad identitet"])("%j marks", (cell) => {
    expect(isMark(cell)).toBe(true);
  });

  it.each(["", "   ", "0", "00", "0.0", "0,0", "Nej", "nej", "N", "FALSE", "false", "no", "-", "–", "—", "f", "F", "ingen", "Ingen"])("%j does not", (cell) => {
    expect(isMark(cell)).toBe(false);
  });

  it("does not mark a cell that is not there", () => {
    expect(isMark(undefined)).toBe(false);
    expect(isMark(null)).toBe(false);
  });
});

describe("a column whose header is a spelling of the confidential mark holds its rows back", () => {
  const headers = (last: string) => `skolans namn;avdelning;personnummer;förnamn;efternamn;signatur;e-postadress;${last}\n`;
  const rows = (cells: [string, string, string]) =>
    `S;A;19000103-0001;Åsa;Provsson;ASP;a@example.invalid;${cells[0]}\nS;A;19000103-0002;Erik;Exempel;EEX;e@example.invalid;${cells[1]}\nS;A;19000103-0003;Bo;Ek;BEK;b@example.invalid;${cells[2]}\n`;

  it.each([
    "sekretessmarkering",
    "SEKRETESSMARKERING",
    " Sekretess markering ",
    "Sekretess-markering",
    "Sekretess_markering",
    "sekretessmarkering:",
    "Sekretessmarkerad",
    "Sekretessmarkerade",
    "Sekretessmarkerat",
    "Sekretessmarkeringen",
    "Skyddad identitet",
    "Skyddade identiteter",
    "Skyddad personuppgift",
    "Skyddade personuppgifter",
    // A spelling with an addition holds too (g670b): the addition says how the column is written, not that it is something else.
    "Sekretessmarkering (1=ja)",
    "Sekretessmarkering (J/N)",
    "Sekretessmarkering elev",
    "Elevens sekretessmarkering",
    "Sekretessmarkerad person",
    "Skyddad identitet (J/N)",
    "Den skyddade identiteten",
    "Sekretessmarkering/Skyddad identitet",
  ])("holds the row with a mark when it is called %j, in a file of the page's form read as the page's", (name) => {
    const reading = readFormat(readTable(headers(name) + rows(["0", "1", ""])), staff)!;
    expect(reading.heldRows).toEqual([3]);
    expect(reading.block.rowNumbers).toEqual([2, 4]);
    expect(JSON.stringify(reading.block)).not.toContain("Erik");
  });

  it.each(["1", "01", "1.0", "1,0", "Ja", "ja", "J", "X", "TRUE", "true"])("holds the row of a person marked %j, and not one marked 0, Nej or nothing", (mark) => {
    const reading = readFormat(readTable(headers("sekretessmarkering") + rows(["0", mark, "Nej"])), staff)!;
    expect(reading.heldRows).toEqual([3]);
    expect(reading.block.rowNumbers).toEqual([2, 4]);
  });

  it.each(["Sekretess", "Skyddad", "Skyddsombud", "Hemlig", "Fingerad identitet", "Spärr", "Markering"])(
    "holds nothing for a header that only has a word of it, %j: that one is asked about",
    (name) => {
      const block = chooseHeaderRow(readTable(`Namn;${name}\nÅsa;1\n`), 1)!;
      expect(markColumnsOf(block)).toEqual([]);
    },
  );

  it("holds nothing in a column of 0, Nej and nothing", () => {
    const reading = readFormat(readTable(headers("sekretessmarkering") + rows(["0", "Nej", ""])), staff)!;
    expect(reading.heldRows).toEqual([]);
    expect(reading.block.rowNumbers).toEqual([2, 3, 4]);
  });

  it("holds the rows of two such columns, once each", () => {
    const text = headers("sekretessmarkering").replace("\n", ";Skyddad identitet\n") + "S;A;19000103-0001;Åsa;Provsson;ASP;a@example.invalid;1;1\nS;A;19000103-0002;Erik;Exempel;EEX;e@example.invalid;0;Ja\nS;A;19000103-0003;Bo;Ek;BEK;b@example.invalid;0;0\n";
    const reading = readFormat(readTable(text), staff)!;
    expect(reading.heldRows).toEqual([2, 3]);
    expect(reading.block.rowNumbers).toEqual([4]);
  });

  it("is found in a block that no description reads, by the spelling and by the user's say", () => {
    const block = chooseHeaderRow(readTable("Namn;Skydd;Sekretessmarkering\nÅsa;Ja;0\nErik;0;X\nBo;;\n"), 1)!;
    expect(markColumnsOf(block)).toEqual([2]);
    expect(rowsMarkedIn(block, markColumnsOf(block))).toEqual([3]);
    expect(markColumnsOf(block, new Set([1]))).toEqual([1, 2]);
    expect(rowsMarkedIn(block, markColumnsOf(block, new Set([1])))).toEqual([2, 3]);
    expect(rowsMarkedIn(block, [])).toEqual([]);
  });
});

describe("a column that may be a confidential mark under another name", () => {
  const block = (text: string) => chooseHeaderRow(readTable(text), 1)!;
  const none = () => false;

  it.each(["Sekretess", "Skyddad", "Sekr", "Sekretess (1=ja)", "Skyddsombud", "Hemlig", "Hemligt", "Fingerad identitet", "Fingerade personuppgifter", "Spärr", "Adresspärr"])(
    "is said when its header is %j and a cell would mark, with the rows that do",
    (name) => {
      // 0 and 1 alone, with no yes in words: it is the header's word that says it.
      expect(suspectedMarksOf(block(`Namn;${name}\nÅsa;0\nErik;1\nBo;\nIda;1\n`), none)).toEqual([{ index: 1, rows: 2 }]);
    },
  );

  it("is not said for a header of those words with nothing in it that would mark", () => {
    expect(suspectedMarksOf(block("Namn;Sekretess\nÅsa;0\nErik;\nBo;Nej\n"), none)).toEqual([]);
  });

  it.each([
    ["Ja and Nej", "Ja", "Nej"],
    ["X and nothing", "X", ""],
    ["TRUE and FALSE", "TRUE", "FALSE"],
    ["j and n", "j", "n"],
  ])("is said for a column of %s whatever it is called, with the rows that say yes", (_what, yes, no) => {
    expect(suspectedMarksOf(block(`Namn;Mentor\nÅsa;${yes}\nErik;${no}\nBo;${yes}\n`), none)).toEqual([{ index: 1, rows: 2 }]);
  });

  it("is said for a column of Ja, 1 and 0 whatever it is called: a 1 is a yes beside a Ja", () => {
    expect(suspectedMarksOf(block("Namn;Mentor\nÅsa;Ja\nErik;1\nBo;0\n"), none)).toEqual([{ index: 1, rows: 2 }]);
  });

  it("is NOT said for a column of 0 and 1 that is called something else: a Årskurs with only 1 is no mark", () => {
    expect(suspectedMarksOf(block("Namn;Årskurs\nÅsa;1\nErik;1\n"), none)).toEqual([]);
    expect(suspectedMarksOf(block("Namn;Heltid\nÅsa;1\nErik;0\nBo;\n"), none)).toEqual([]);
    expect(suspectedMarksOf(block("Namn;Antal\nÅsa;01\nErik;1.0\n"), none)).toEqual([]);
  });

  it("is not said for a column with other values than yes and no, called something else", () => {
    expect(suspectedMarksOf(block("Namn;Anmärkning\nÅsa;1\nErik;Ja\nBo;Kommer sent\n"), none)).toEqual([]);
  });

  it("is said once for each column, with that column's own count: two columns may mark the same row", () => {
    const found = suspectedMarksOf(block("Namn;Skydd1;Skydd2\nÅsa;1;1\nErik;1;0\n"), none);
    expect(found).toEqual([
      { index: 1, rows: 2 },
      { index: 2, rows: 1 },
    ]);
  });

  it("leaves out the columns that are ignored: placed, or already a mark", () => {
    const text = "Namn;Skydd1;Skydd2\nÅsa;1;1\nErik;1;0\n";
    expect(suspectedMarksOf(block(text), (index) => index === 1)).toEqual([{ index: 2, rows: 1 }]);
    expect(suspectedMarksOf(block(text), (index) => index >= 1)).toEqual([]);
  });

  it("counts only the rows of the block it is given", () => {
    const reading = readFormat(
      readTable("skolans namn;avdelning;personnummer;förnamn;efternamn;signatur;e-postadress;sekretessmarkering;Skyddad\nS;A;19000103-0001;Åsa;Provsson;ASP;a@example.invalid;1;1\nS;A;19000103-0002;Erik;Exempel;EEX;e@example.invalid;0;1\n"),
      staff,
    )!;
    // Row 2 is held and not read; the one row that is read has a 1 under Skyddad.
    expect(reading.heldRows).toEqual([2]);
    expect(suspectedMarksOf(reading.block, (index) => markColumnsOf(reading.block).includes(index))).toEqual([{ index: 8, rows: 1 }]);
  });
});
