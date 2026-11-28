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
 */

/** Whether a name has a character a reader can see: not blanks and not the zero-width and other format characters. */
export const hasVisibleName = (name: string): boolean => name.replace(/[\s\p{Cf}͏ᅟᅠ឴឵⠀ㅤﾠ]/gu, "").length > 0;

// Both shapes: the one the gateway names it now, and the one it named it before (`Before restore of "…"`, in English): the versions a school saved by restoring
// before are still in its list, and in the Swedish list they stood as English (g527).
const SAFETY_NAME = /^(?:Före återställning av|Before restore of) "([\s\S]*)"$/;

/** The version's name for the list: the safety version's in the reader's language (`ofRestored` words it), any other name as it was written. */
export function versionLabel(name: string, ofRestored: (restored: string) => string): string {
  const match = SAFETY_NAME.exec(name);
  return match ? ofRestored(match[1]!) : name;
}
