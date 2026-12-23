"use client";

import { useLayoutEffect } from "react";

/** How many open lists hold each element this put inert, so that one that closes does not free what another still holds. */
const holds = new WeakMap<HTMLElement, number>();

/**
 * Says to the browser what Radix says to the screen reader while a list is open: the page behind it is out of reach.
 *
 * Radix hides the siblings of an open Select from assistive technology (`aria-hidden`, marked `data-aria-hidden`) and traps the focus in the list, but it leaves the controls
 * behind in the page's tab order, which is what axe's rule aria-hidden-focus calls serious: a hidden element that can take the focus. `inert` is the one word for both, hidden
 * from assistive technology and out of the tab order. It is taken off again, from the elements this put it on and no others, when the last list that holds them closes
 * (A11y-1); an element that was inert already is nobody's here and is left as it is.
 */
export function useInertBehind(open: boolean) {
  // A layout effect, so that what it put inert is free again before Radix gives the focus back to the control that opened the list (a timeout after the list is gone).
  useLayoutEffect(() => {
    if (!open) return;
    const mine = new Set<HTMLElement>();
    const release = (element: HTMLElement) => {
      mine.delete(element);
      const left = (holds.get(element) ?? 1) - 1;
      if (left > 0) holds.set(element, left);
      else {
        holds.delete(element);
        element.removeAttribute("inert");
      }
    };
    const apply = () => {
      // Radix takes its mark off when nothing hides the element any more. What is held without it is let go: a second list, or a dialog, that opened over this one
      // marks this one's own list too, and held on to, the list stayed inert after the other was gone.
      for (const element of mine) if (!element.hasAttribute("data-aria-hidden")) release(element);
      for (const element of document.querySelectorAll<HTMLElement>('[data-aria-hidden="true"]')) {
        if (mine.has(element) || (element.hasAttribute("inert") && !holds.has(element))) continue;
        holds.set(element, (holds.get(element) ?? 0) + 1);
        element.setAttribute("inert", "");
        mine.add(element);
      }
    };
    // Radix hides the others a render after the list has mounted: watched until the list is gone.
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(document.body, { attributes: true, attributeFilter: ["data-aria-hidden"], subtree: true });
    return () => {
      watch.disconnect();
      for (const element of mine) release(element);
    };
  }, [open]);
}
