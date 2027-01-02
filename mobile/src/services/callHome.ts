import { apiRequest } from './api';
import { dialled } from './schoolContact';

/*
 * Ring hem (src/call-home): the numbers of one pupil's guardians, or the pupil's own where they are of age, for the
 * teacher whose lesson the pupil is on today and for their mentor. Asked for when the button is pressed and kept
 * nowhere: noStore, nothing in the phone's database. The gateway enters each answer in the school's read log.
 *
 * web/lib/call-home.ts says the same on the web.
 */

/**
 * What the link of a person's number dials. A person's number is free text, unlike the school's own, so a link is given
 * only where there is no doubt where the number starts and ends: it starts with 0 or + (as every number of a home does,
 * and not as a list mark, a date or a box number), a "(2)" or "(8-17)" after it is not part of it, a national number
 * has at most 10 digits and a Swedish one written with +46 or 0046 at most 9 after that. Anything else is shown without
 * a link.
 *
 * web/lib/call-home.ts says the same on the web, with the same cases.
 */
export function callable(text: string): string | null {
  // Every dash is a hyphen, and what is not seen is not there: "070 123–45 67" is one number, not "070 123".
  const plain = text.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u00ad\u200b-\u200f]/g, '').replace(/\t/g, ' ');
  const run = /(?:^|(?:^|[^0-9])[./-]|[^0-9./-])((?:\(?\+|\(?0)[0-9 \u00a0\u202f().-]*)/.exec(plain)?.[1];
  if (run === undefined) return null;
  const dials = dialled(run.replace(/([0-9][ \u00a0\u202f.-]*)\((?!0\)).*$/, '$1'));
  const digits = dials.replace('+', '').length;
  const swedish = /^(?:\+|00)46/.exec(dials)?.[0];
  const tooLong = swedish === undefined ? digits > (/^0(?!0)/.test(dials) ? 10 : 15) : dials.length - swedish.length > 9;
  return digits >= 7 && !tooLong ? dials : null;
}

export interface CallHomeGuardian {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly phone: string;
}

export interface CallHome {
  /** A pupil of age: no guardian is listed, and pupilPhone is theirs, if the school has one. */
  readonly ofAge: boolean;
  readonly pupilPhone: string | null;
  readonly guardians: readonly CallHomeGuardian[];
}

const isText = (value: unknown): boolean => typeof value === 'string';

function isCallHome(answer: unknown): answer is CallHome {
  if (typeof answer !== 'object' || answer === null) return false;
  const numbers = answer as Record<string, unknown>;
  return (
    typeof numbers['ofAge'] === 'boolean' &&
    (numbers['pupilPhone'] === null || isText(numbers['pupilPhone'])) &&
    Array.isArray(numbers['guardians']) &&
    numbers['guardians'].every(
      (guardian: unknown) =>
        typeof guardian === 'object' &&
        guardian !== null &&
        ['id', 'firstName', 'lastName', 'phone'].every((key) => isText((guardian as Record<string, unknown>)[key])),
    )
  );
}

export async function fetchCallHome(studentId: string, signal?: AbortSignal): Promise<CallHome> {
  const answer = await apiRequest<unknown>(`/api/v1/call-home/students/${studentId}`, { noStore: true, ...(signal ? { signal } : {}) });
  if (!isCallHome(answer)) throw new Error('The numbers have a form this app does not know.');
  const { ofAge, pupilPhone, guardians } = answer;
  return { ofAge, pupilPhone, guardians };
}

/** A pupil the teacher is mentor of today: a name and a class, and no number. */
export interface Mentee {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly className: string | null;
}

function isMentee(value: unknown): value is Mentee {
  if (typeof value !== 'object' || value === null) return false;
  const pupil = value as Record<string, unknown>;
  return isText(pupil['id']) && isText(pupil['firstName']) && isText(pupil['lastName']) && (pupil['className'] === null || isText(pupil['className']));
}

/** The teacher's mentor class today (Min mentorsklass); empty for one who is nobody's mentor. */
export async function fetchMentees(signal?: AbortSignal): Promise<readonly Mentee[]> {
  const answer = await apiRequest<unknown>('/api/v1/call-home/mentees', { noStore: true, ...(signal ? { signal } : {}) });
  const pupils = (answer as { pupils?: unknown } | null)?.pupils;
  if (!Array.isArray(pupils) || !pupils.every(isMentee)) throw new Error('The mentor class has a form this app does not know.');
  return pupils.map(({ id, firstName, lastName, className }) => ({ id, firstName, lastName, className }));
}
