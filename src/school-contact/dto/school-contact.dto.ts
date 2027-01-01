import { Transform } from 'class-transformer';
import { IsEmail, isEmail, Matches, MaxLength, ValidateBy, ValidateIf } from 'class-validator';

/** A field left empty is a field the school does not show: '' and a row of spaces are null, a word is trimmed. */
const emptyIsNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);

/** The database's own rule ("SchoolContacts_phone_is_a_number"): 5 to 30 characters with at least one digit, ending in a digit or ")". */
export const SCHOOL_PHONE = /^(?=.*[0-9])[0-9+()][0-9+() -]{3,28}[0-9)]$/;

/** The database's own rule ("SchoolContacts_email_is_an_address"). */
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** class-validator's own wording, which the web says in the reader's language at the field (web/lib/validation-problems.ts). */
const NOT_AN_EMAIL = { message: '$property must be an email' };

/** PUT /api/v1/school-contact: the whole answer, so a field the client leaves out is a 400 and not a number wiped. */
export class SchoolContactDto {
  @Transform(emptyIsNull)
  @ValidateIf((dto: SchoolContactDto) => dto.absencePhone !== null)
  @Matches(SCHOOL_PHONE, { message: 'absencePhone must be a telephone number of 5 to 30 digits, spaces, + ( ) or -, or null.' })
  absencePhone!: string | null;

  @Transform(emptyIsNull)
  @ValidateIf((dto: SchoolContactDto) => dto.phone !== null)
  @Matches(SCHOOL_PHONE, { message: 'phone must be a telephone number of 5 to 30 digits, spaces, + ( ) or -, or null.' })
  phone!: string | null;

  @Transform(emptyIsNull)
  @ValidateIf((dto: SchoolContactDto) => dto.email !== null)
  @IsEmail({}, NOT_AN_EMAIL)
  // IsEmail also takes '"a b"@x.se' and an em space, which the database refuses: a 500 without this. One sentence, not two.
  @ValidateBy({ name: 'isSchoolEmail', validator: { validate: (value: unknown) => typeof value !== 'string' || !isEmail(value) || ADDRESS.test(value) } }, NOT_AN_EMAIL)
  @MaxLength(254)
  email!: string | null;
}
