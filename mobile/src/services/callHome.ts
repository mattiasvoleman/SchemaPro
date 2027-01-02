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
 * What the link of a person's number dials: the first run of digits in the text (digits, spaces, hyphens, dots and
 * parentheses, a plus first), where it holds 5 to 15 digits. A person's number is free text, unlike the school's own, so
 * a text whose first run is not a number is shown without a link.
 *
 * web/lib/call-home.ts says the same on the web, with the same cases.
 */
export function callable(text: string): string | null {
  const run = /(?:\(?\+|\()?[0-9][0-9 \u00a0\u202f().-]*/.exec(text)?.[0];
  if (run === undefined) return null;
  const digits = run.replace(/[^0-9]/g, '').length;
  return digits >= 5 && digits <= 15 ? dialled(run) : null;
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
