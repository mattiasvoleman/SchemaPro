import { describe, expect, it } from "vitest";
import { nameAmong } from "./child-name";

const child = (id: string, firstName: string, lastName: string) => ({ id, firstName, lastName });

describe("the name of a child among a guardian's children", () => {
  const ella = child("1", "Ella", "Nord");
  const bo = child("2", "Bo", "Nord");

  it("is the first name where no other has it", () => {
    expect(nameAmong(ella, [ella, bo])).toBe("Ella");
    expect(nameAmong(ella, [ella])).toBe("Ella");
  });

  it("is the whole name where another has the same first name, for each of them", () => {
    const other = child("3", "Ella", "Berg");
    const all = [ella, bo, other];
    expect(all.map((one) => nameAmong(one, all))).toEqual(["Ella Nord", "Bo", "Ella Berg"]);
  });

  it("takes two spellings that differ in capitals as the same first name", () => {
    const other = child("3", "ELLA", "Berg");
    expect(nameAmong(ella, [ella, other])).toBe("Ella Nord");
  });

  it("does not take a child for their own namesake", () => {
    expect(nameAmong(ella, [ella, { ...ella }])).toBe("Ella");
  });

  it("gives two with the same first and last name the same name: the list has nothing to tell them apart by", () => {
    const twin = child("3", "Ella", "Nord");
    expect([nameAmong(ella, [ella, twin]), nameAmong(twin, [ella, twin])]).toEqual(["Ella Nord", "Ella Nord"]);
  });
});
