/*
 * THE NAMES OF VERSIONS (E9).
 *
 * `hasVisibleName`: a name the reader can see. `trim()` takes blanks and nothing else, so a name of zero-width characters (U+200B, U+200D, U+FEFF) passed
 * it and became a row nobody could tell from the next. The gateway refuses such a name (src/calendar/schedule-version-name.ts, g518 L-7); the field
 * says it first, by not letting the button be pressed. Blanks and the format characters (Unicode Cf) do not count.
 *
 * `versionLabel`: the name of the version a restore saves of what it replaces is data in the database, `Före återställning av "Före vårjusteringar"`,
 * in Swedish like every name the system gives (src/calendar/schedule-versions.service.ts, safetyVersionName). The list says it in the reader's language:
 * the shape is read back here, and a name that is not that shape is the name the school gave and is shown as it is.
 *
 * The version a Ta in of Lägg det som går saves before it is named the same way (`fillVersionName`): "Före påfyllning: 7A", "…: årskurs 7", "…: hela skolan", and
 * "Före påfyllning" when the page cannot say what was asked (the gateway's own name). The page writes it in Swedish whatever language the writer reads, since it is data
 * in the database that a colleague on another language reads too, and the list says it in the reader's language (g529 L-10). Before that the page wrote it in the
 * writer's language ("Before fill: 7A"), so both shapes are read back.
 */

/** Whether a name has a character a reader can see: not blanks and not the zero-width and other format characters. */
export const hasVisibleName = (name: string): boolean => name.replace(/[\s\p{Cf}͏ᅟᅠ឴឵⠀ㅤﾠ]/gu, "").length > 0;

// Both shapes: the one the gateway names it now, and the one it named it before (`Before restore of "…"`, in English): the versions a school saved by restoring
// before are still in its list, and in the Swedish list they stood as English (g527).
const SAFETY_NAME = /^(?:Före återställning av|Before restore of) "([\s\S]*)"$/;

/**
 * The version's name for the list: the safety version's and the fill's in the reader's language (`ofRestored` and `ofFill` word them), any other name as it was
 * written. `ofFill` is left out where only the safety version is asked about.
 */
export function versionLabel(name: string, ofRestored: (restored: string) => string, ofFill?: (what: FillWhat) => string): string {
  const match = SAFETY_NAME.exec(name);
  // What the restore saved a version of is named in the reader's words too: every Ångra of a Ta in saves `Före återställning av "Före påfyllning: 7A"`, and the name inside is the
  // system's own as much as the one around it (a name the school gave is left as written, as it matches neither shape).
  if (match) return ofRestored(versionLabel(match[1]!, ofRestored, ofFill));
  const fill = ofFill ? fillWhatOf(name) : null;
  return fill ? ofFill!(fill) : name;
}

/** What a Ta in of Lägg det som går was asked for, as the version saved before it names it. */
export type FillWhat = { kind: "CLASS"; name: string } | { kind: "GRADE"; grade: number; round?: number } | { kind: "SCHOOL" } | { kind: "PLAIN" };

/** The name of the version saved before a Ta in: Swedish, like every name the system gives. null when there is nothing a reader can see to name it by. */
export function fillVersionName(what: Exclude<FillWhat, { kind: "PLAIN" }>): string | null {
  switch (what.kind) {
    case "CLASS":
      return hasVisibleName(what.name) ? `Före påfyllning: ${what.name}` : null;
    case "GRADE":
      // A year in more rounds than one: the round tells two of them apart in the list.
      return `Före påfyllning: årskurs ${what.grade}${what.round === undefined ? "" : `, omgång ${what.round}`}`;
    case "SCHOOL":
      return "Före påfyllning: hela skolan";
  }
}

// "Före påfyllning" with what was asked after a colon, in the shape the page writes it now and the English one it wrote before.
const FILL_NAME = /^(?:Före påfyllning|Before fill)(?:: ([\s\S]*))?$/;

/** What a version name says a Ta in was asked for, or null when the name is not one the fill made. */
export function fillWhatOf(name: string): FillWhat | null {
  const match = FILL_NAME.exec(name);
  if (!match) return null;
  const asked = match[1];
  if (asked === undefined || asked === "") return { kind: "PLAIN" };
  if (asked === "hela skolan" || asked === "the whole school") return { kind: "SCHOOL" };
  const grade = /^(?:årskurs|year) (\d+)(?:, omgång (\d+))?$/.exec(asked);
  if (!grade) return { kind: "CLASS", name: asked };
  return { kind: "GRADE", grade: Number(grade[1]), ...(grade[2] === undefined ? {} : { round: Number(grade[2]) }) };
}
