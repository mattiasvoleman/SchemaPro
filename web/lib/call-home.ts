/*
 * Ring hem: what the gateway answers (src/call-home/), and who may be offered the button. The rule is the gateway's
 * (the pupil's mentor, or a lesson of today's) and the database's (no number for a protected identity, no guardian for a
 * pupil of age); nothing here decides it.
 */

import { dialled } from "./school-contact";

/**
 * What the link of a person's number dials. A person's number is free text, unlike the school's own, so a link is given
 * only where there is no doubt where the number starts and ends: it starts with 0 or + (as every number of a home does,
 * and not as a list mark, a date or a box number), a "(2)" or "(8-17)" after it is not part of it, a national number
 * has at most 10 digits and a Swedish one written with +46 or 0046 at most 9 after that. Anything else is shown without
 * a link.
 *
 * mobile/src/services/callHome.ts says the same in the app, with the same cases.
 */
export function callable(text: string): string | null {
  // Every dash is a hyphen, and what is not seen is not there: "070 123–45 67" is one number, not "070 123".
  const plain = text.replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u00ad\u200b-\u200f]/g, "").replace(/\t/g, " ");
  const run = /(?:^|(?:^|[^0-9])[./-]|[^0-9./-])((?:\(?\+|\(?0)[0-9 \u00a0\u202f().-]*)/.exec(plain)?.[1];
  if (run === undefined) return null;
  const dials = dialled(run.replace(/([0-9][ \u00a0\u202f.-]*)\((?!0\)).*$/, "$1"));
  const digits = dials.replace("+", "").length;
  const swedish = /^(?:\+|00)46/.exec(dials)?.[0];
  const tooLong = swedish === undefined ? digits > (/^0(?!0)/.test(dials) ? 10 : 15) : dials.length - swedish.length > 9;
  return digits >= 7 && !tooLong ? dials : null;
}

export interface CallHomeGuardian {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
}

export interface CallHomeView {
  ofAge: boolean;
  /** The pupil's own number, given for a pupil of age alone. */
  pupilPhone: string | null;
  guardians: CallHomeGuardian[];
}

export interface Mentee {
  id: string;
  firstName: string;
  lastName: string;
  className: string | null;
}
