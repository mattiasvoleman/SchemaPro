import type { CoverService, NoticeReport } from './cover.service';
import { AbsenceChangeResponse, CoverDecideResponse } from './dto/cover.dto';
import type { AbsenceView } from './teacher-absences.service';

/*
 * The answer classes of src/cover/dto/cover.dto.ts hold both ways to what the services return (g579 L-7). A controller method typed with a class compiles when the
 * service's type is assignable to it, and that is one way only: a field a service answers that the class does not have still compiles, and the OpenAPI document then
 * lacks it, with nothing red. Held here the other way too, so that a field added to `AbsenceView` or to `decide`'s answer fails `npm run typecheck:test` until the class has it.
 */
type Assignable<From, To> = [From] extends [To] ? true : false;
type Decided = Awaited<ReturnType<CoverService['decide']>>;
type AbsenceChanged = AbsenceView & Partial<NoticeReport>;

const classesAgree: [
  Assignable<AbsenceChanged, AbsenceChangeResponse>,
  Assignable<AbsenceChangeResponse, AbsenceChanged>,
  Assignable<Decided, CoverDecideResponse>,
  Assignable<CoverDecideResponse, Decided>,
] = [true, true, true, true];

describe('the answer classes of the cover module', () => {
  it('are the services\' answers and nothing less: one field added on either side does not compile', () => {
    expect(classesAgree).toEqual([true, true, true, true]);
  });
});
