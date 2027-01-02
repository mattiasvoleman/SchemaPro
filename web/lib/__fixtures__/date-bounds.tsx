import type * as DateFieldModule from "@/components/ui/date-field";

/**
 * The date field as it is, with the bounds its form gives it written around its box: the box is a text field and carries no
 * `min` or `max` of its own. For `vi.mock("@/components/ui/date-field", …)`.
 */
export async function dateFieldWithBounds(importOriginal: () => Promise<unknown>) {
  const real = (await importOriginal()) as typeof DateFieldModule;
  return {
    ...real,
    DateField: (props: DateFieldModule.DateFieldProps) => (
      <div data-min={props.min ?? ""} data-max={props.max ?? ""}>
        <real.DateField {...props} />
      </div>
    ),
  };
}

/** The bounds of the date field a box stands in, first and last; "" where the form gives none. */
export function boundsOf(box: HTMLElement): [string, string] {
  const field = box.closest("[data-max]")!;
  return [field.getAttribute("data-min")!, field.getAttribute("data-max")!];
}
