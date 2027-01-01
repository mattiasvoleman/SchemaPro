/** GET and PUT /api/v1/school-contact (src/school-contact): the school's own, never a person's. null where nothing is filled in. */
export interface SchoolContact {
  /** Where absence is reported by telephone. */
  absencePhone: string | null;
  /** The office's number. */
  phone: string | null;
  email: string | null;
}

export type SchoolContactField = keyof SchoolContact;

/** The gateway's rule (src/school-contact/dto), which the contract test holds this to. */
export const SCHOOL_PHONE = /^(?=.*[0-9])[0-9+()][0-9+() -]{3,28}[0-9)]$/;
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The fields as the form holds them: '' where nothing is filled in. */
export type SchoolContactForm = Record<SchoolContactField, string>;

export const contactForm = (contact: SchoolContact): SchoolContactForm => ({
  absencePhone: contact.absencePhone ?? "",
  phone: contact.phone ?? "",
  email: contact.email ?? "",
});

export const contactOf = (form: SchoolContactForm): SchoolContact => ({
  absencePhone: form.absencePhone.trim() || null,
  phone: form.phone.trim() || null,
  email: form.email.trim() || null,
});

/** The fields that hold something that is neither empty nor what the gateway takes. */
export function contactProblems(form: SchoolContactForm): SchoolContactField[] {
  const { absencePhone, phone, email } = contactOf(form);
  const wrong: SchoolContactField[] = [];
  if (absencePhone !== null && !SCHOOL_PHONE.test(absencePhone)) wrong.push("absencePhone");
  if (phone !== null && !SCHOOL_PHONE.test(phone)) wrong.push("phone");
  if (email !== null && (email.length > 254 || !ADDRESS.test(email))) wrong.push("email");
  return wrong;
}

/**
 * What a telephone link dials: the digits and a leading +. Abroad ("+…" or "00…") the trunk zero in parentheses is not dialled
 * ("+46 (0)8", "+46 (08)"); at home it is ("(0)8-…"). "(+46) 8" keeps its +.
 */
export const dialled = (phone: string): string => {
  const marks = phone.replace(/[^0-9+()]/g, "").replace(/^\((\+[0-9]+)\)/, "$1");
  const abroad = /^(\+|00)/.test(marks);
  return (abroad ? marks.replace(/\(0/g, "(") : marks).replace(/(?!^\+)[^0-9]/g, "");
};
