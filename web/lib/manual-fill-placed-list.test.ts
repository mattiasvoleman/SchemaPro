import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Lägg det som går) says what "Visa de N lagda" lists. The list is `placedLine` of the dialog: the lesson, the day and the time, and "utan sal"
 * for a brick laid with no room; the outlines on the board (fillLayer) carry the lesson and the start. Neither names the room the fill chose, which the reader sees once
 * Ta in has written the lessons.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3, Lägg det som går: what the list of the laid says", () => {
  it("names no room in the dialog's list or on the board's outlines, and the manual says so", () => {
    expect(sv.fillDialog.placedLine).toBe("{lesson}: {day} {from}–{to}");
    expect(sv.fillDialog.placedLineNoRoom).toBe("{lesson}: {day} {from}–{to}, utan sal");
    expect(sv.fillLayer.proposed).toBe("{lesson} {from}");
    expect(MANUAL).not.toContain("listar dem med dag, tid och sal");
    expect(MANUAL).toContain("Salarna står varken i listan eller på rutorna");
  });
});
