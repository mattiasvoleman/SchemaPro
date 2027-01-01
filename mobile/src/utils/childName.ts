/*
 * How a child is named where a guardian chooses among their children, and in what names the chosen one: the first name; the
 * whole name where another of them has the same first name, however it is capitalised; and where the whole name is the same
 * too, the class after it, or a number where the classes do not tell them apart. The web says the same
 * (web/lib/child-name.ts).
 */

export interface NamedChild {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly isActive?: boolean;
  /** The child's home class. Null or absent: none that the list says. */
  readonly className?: string | null;
}

const same = (a: string, b: string): boolean => a.toLocaleLowerCase('sv') === b.toLocaleLowerCase('sv');

/**
 * `among` holds the guardian's children, the child itself included or not. A child who has left is not counted against one who
 * has not, so every list with all the children still at school gives such a child the same name. One list's rows never get the
 * same name: a child who has left is numbered after those who have not.
 */
export function nameAmong(child: NamedChild, among: readonly NamedChild[]): string {
  const sameFirst = among.filter(
    (other) => other.id !== child.id && same(other.firstName, child.firstName) && (other.isActive !== false || child.isActive === false),
  );
  if (sameFirst.length === 0) return child.firstName;
  const whole = `${child.firstName} ${child.lastName}`;
  const namesakes = sameFirst.filter((other) => same(other.lastName, child.lastName));
  if (namesakes.length === 0) return whole;
  const all = [child, ...namesakes];
  const classes = new Set(all.flatMap((one) => (one.className ? [one.className.toLocaleLowerCase('sv')] : [])));
  // Every one in a class of their own: a class that is missing or shared numbers them all, by their ids so it stays the same.
  if (classes.size === all.length) return `${whole}, ${child.className}`;
  const order = all.sort((a, b) => Number(a.isActive === false) - Number(b.isActive === false) || (a.id < b.id ? -1 : 1));
  return `${whole} (${order.findIndex((one) => one.id === child.id) + 1})`;
}

/** The whole name, for the lists of what was sent and the questions about a row of them: with the class or the number of the choices where two share it. */
export function wholeNameAmong(child: NamedChild, among: readonly NamedChild[]): string {
  const name = nameAmong(child, among);
  return name === child.firstName ? `${child.firstName} ${child.lastName}` : name;
}
