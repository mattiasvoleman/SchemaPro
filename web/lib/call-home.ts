/*
 * Ring hem: what the gateway answers (src/call-home/), and who may be offered the button. The rule is the gateway's
 * (the pupil's mentor, or a lesson of today's) and the database's (no number for a protected identity, no guardian for a
 * pupil of age); nothing here decides it.
 */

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
