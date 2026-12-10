/**
 * For the probes whose läsår must not have ended, or whose published rows must be ahead of the real day. A date is written as in the läsår 2026/27 and moved by whole
 * läsår of 52 weeks, to the first one that opens a week or more after today: the weekdays and the distances stay, whatever day the probe runs.
 *
 * What the code under test asks of today: a batch change moves only the rows that are ahead (propagate-template.ts, `startsAt > now`), a switch to Utkast takes only the
 * läsår that have not ended, and a publication of no window runs from today.
 */
const LASAR = 52 * 7 * 86_400_000;
const SHIFT = Math.ceil((Date.now() + 7 * 86_400_000 - Date.parse('2026-08-15')) / LASAR) * LASAR;

export const ahead = (written: string): string => new Date(Date.parse(written) + SHIFT).toISOString().slice(0, 10);

/** The läsår probe-domaren's `plant` writes when a world names none (2026-08-15 to 2027-06-11), moved ahead. */
export const YEAR_AHEAD = { from: ahead('2026-08-15'), to: ahead('2027-06-11') };
