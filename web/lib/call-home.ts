/*
 * Ring hem: what the gateway answers (src/call-home/), and who may be offered the button. The rule is the gateway's
 * (the pupil's mentor, or a lesson of today's) and the database's (no number for a protected identity, no guardian for a
 * pupil of age); nothing here decides it.
 */

import { dialled } from "./school-contact";

/**
 * What the link of a person's number dials: the first run of digits in the text (digits, spaces, hyphens, dots and
 * parentheses, a plus first), where it holds 5 to 15 digits. A person's number is free text, unlike the school's own, so
 * a text whose first run is not a number is shown without a link.
 *
 * mobile/src/services/callHome.ts says the same in the app, with the same cases.
 */
export function callable(text: string): string | null {
  const run = /(?:\(?\+|\()?[0-9][0-9 \u00a0\u202f().-]*/.exec(text)?.[0];
  if (run === undefined) return null;
  const digits = run.replace(/[^0-9]/g, "").length;
  return digits >= 5 && digits <= 15 ? dialled(run) : null;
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
