"use client";

import { useLayoutEffect } from "react";

/**
 * Says to the browser what Radix says to the screen reader while a list is open: the page behind it is out of reach.
 *
 * Radix hides the siblings of an open Select from assistive technology (`aria-hidden`, marked `data-aria-hidden`) and traps the focus in the list, but it leaves the controls
 * behind in the page's tab order, which is what axe's rule aria-hidden-focus calls serious: a hidden element that can take the focus. `inert` is the one word for both, hidden
 * from assistive technology and out of the tab order, and it is taken off again, from the elements this put it on and no others, when the list closes (A11y-1).
 */
export function useInertBehind(open: boolean) {
  // A layout effect, so that what it put inert is free again before Radix gives the focus back to the control that opened the list (a timeout after the list is gone).
  useLayoutEffect(() => {
    if (!open) return;
    const made = new Set<HTMLElement>();
    const apply = () => {
      for (const element of document.querySelectorAll<HTMLElement>('[data-aria-hidden="true"]')) {
        if (element.hasAttribute("inert")) continue;
        element.setAttribute("inert", "");
        made.add(element);
      }
    };
    // Radix hides the others a render after the list has mounted: watched until the list is gone.
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(document.body, { attributes: true, attributeFilter: ["data-aria-hidden"], subtree: true });
    return () => {
      watch.disconnect();
      for (const element of made) element.removeAttribute("inert");
    };
  }, [open]);
}
