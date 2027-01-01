import { apiRequest } from './api';
import { SecureTokenStore } from './auth/secureTokenStore';

/*
 * How the school is reached (src/school-contact): the numbers and the address the administration has filled in, the
 * school's own and nobody's in person. The app says "ring skolan" above all when there is no network, so the last answer
 * is kept on the phone, for the one signed in, and goes with the sign-out (secureTokenStore).
 *
 * web/lib/school-contact.ts and web/components/school-contact-line.tsx say the same on the web.
 */

/** null where the school has filled nothing in. */
export interface SchoolContact {
  /** Where absence is reported by telephone. */
  readonly absencePhone: string | null;
  /** The office's number. */
  readonly phone: string | null;
  readonly email: string | null;
}

/** One way to reach the school, and the words before it. */
export interface Way {
  readonly label: 'absence' | 'office' | 'phone' | 'email';
  readonly text: string;
  readonly href: string;
}

function isSchoolContact(answer: unknown): answer is SchoolContact {
  if (typeof answer !== 'object' || answer === null) return false;
  const contact = answer as Record<string, unknown>;
  return ['absencePhone', 'phone', 'email'].every((key) => contact[key] === null || typeof contact[key] === 'string');
}

export async function fetchSchoolContact(): Promise<SchoolContact> {
  const answer = await apiRequest<unknown>('/api/v1/school-contact', { noStore: true });
  if (!isSchoolContact(answer)) throw new Error('The school contact has a form this app does not know.');
  const { absencePhone, phone, email } = answer;
  return { absencePhone, phone, email };
}

/** What was last answered to this person on this phone; null when nothing was, or when it was somebody else. */
export async function keptSchoolContact(userId: string): Promise<SchoolContact | null> {
  try {
    const kept = JSON.parse((await SecureTokenStore.getSchoolContact()) ?? 'null') as { userId?: unknown; contact?: unknown } | null;
    return kept?.userId === userId && isSchoolContact(kept.contact) ? kept.contact : null;
  } catch {
    return null;
  }
}

/** Never throws: a phone that cannot keep it shows the answer all the same. */
export async function keepSchoolContact(userId: string, contact: SchoolContact): Promise<void> {
  await SecureTokenStore.saveSchoolContact(JSON.stringify({ userId, contact })).catch(() => undefined);
}

/**
 * What a telephone link dials: the digits and a leading +. Abroad ("+…" or "00…") the trunk zero in parentheses is not
 * dialled ("+46 (0)8", "+46 (08)"); at home it is ("(0)8-…"). "(+46) 8" keeps its +.
 */
export const dialled = (phone: string): string => {
  const marks = phone.replace(/[^0-9+()]/g, '').replace(/^\((\+[0-9]+)\)/, '$1');
  const abroad = /^(\+|00)/.test(marks);
  return (abroad ? marks.replace(/\(0/g, '(') : marks).replace(/(?!^\+)[^0-9]/g, '');
};

const byPhone = (label: Way['label'], phone: string): Way => ({ label, text: phone, href: `tel:${dialled(phone)}` });

/**
 * The ways the school has filled in, in the order they are asked for; one number for both is said once. The number for
 * absence is the pupils': staff are given the office's.
 */
export function waysOf({ absencePhone, phone, email }: SchoolContact, staff: boolean): Way[] {
  const mail: Way[] = email === null ? [] : [{ label: 'email', text: email, href: `mailto:${encodeURIComponent(email).replace('%40', '@')}` }];
  if (staff) return [...(phone === null ? [] : [byPhone('office', phone)]), ...mail];
  if (absencePhone !== null && phone !== null && dialled(absencePhone) === dialled(phone)) return [byPhone('phone', phone), ...mail];
  return [...(absencePhone === null ? [] : [byPhone('absence', absencePhone)]), ...(phone === null ? [] : [byPhone('office', phone)]), ...mail];
}
