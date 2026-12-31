/*
 * How a child is named where a guardian chooses among their children, and in what names the chosen one: the first name, and the
 * whole name where another of them has the same first name, however it is capitalised. Two with the same first and last name get
 * the same name: nothing in the list of children tells them apart. The web's page says the same (web/lib/child-name.ts).
 */

/** `among` is every child of the list the screen offers or tells of, the child itself included. */
export function nameAmong(
  child: { readonly id: string; readonly firstName: string; readonly lastName: string },
  among: ReadonlyArray<{ readonly id: string; readonly firstName: string }>,
): string {
  const first = child.firstName.toLocaleLowerCase('sv');
  return among.some((other) => other.id !== child.id && other.firstName.toLocaleLowerCase('sv') === first)
    ? `${child.firstName} ${child.lastName}`
    : child.firstName;
}
