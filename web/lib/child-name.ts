/*
 * How a child is named where a guardian chooses among their children, and in what names the chosen one: the first name, and the
 * whole name where another of them has the same first name, however it is capitalised. Two with the same first and last name get
 * the same name: nothing in the list of children tells them apart.
 */

export interface NamedChild {
  id: string;
  firstName: string;
  lastName: string;
}

/** `among` is every child offered or told of on the page, the child itself included. */
export function nameAmong(child: NamedChild, among: ReadonlyArray<{ id: string; firstName: string }>): string {
  const first = child.firstName.toLocaleLowerCase("sv");
  return among.some((other) => other.id !== child.id && other.firstName.toLocaleLowerCase("sv") === first)
    ? `${child.firstName} ${child.lastName}`
    : child.firstName;
}
