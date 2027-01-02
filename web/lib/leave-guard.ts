/*
 * Asks before the reader leaves a page that holds something nobody else has: the one state Förlägg i veckan keeps only in the
 * browser, the first half of a pair (lib/placement-pair.ts).
 *
 * Fetched when a half is first held, not with the page (the route has no bytes to spare), and a function and not a hook for that reason: the
 * page starts it from an effect and calls what it returns when the half is gone.
 *
 * Closing the tab, reloading and typing another address are the browser's own question (`beforeunload`: it shows its own
 * words, which a page cannot set). A link inside the app is not a page unload, so it is asked here, with `message`, and so
 * is a control that takes the reader off the page without being one: the language menu's choices, a notice with a page to
 * go to and Logga ut say that they do with `data-leaves`, which is all the app shell has to do with this.
 * The browser's Back button is not asked at all: a page cannot stop it without rewriting the history, and what is lost is a
 * half that was laid a moment ago and was never saved. That is the decision, and it is written in the handbook.
 */
export function guardLeaving(message: string): () => void {
  const beforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    // Older engines show the prompt only when the event has a return value.
    event.returnValue = "";
  };
  const click = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const control = target?.closest("[data-leaves]");
    if (control) {
      // The choice already made in a menu, the language shown, leads to where the reader is.
      if (control.getAttribute("aria-checked") === "true") return;
    } else {
      // A link pressed with a key held opens elsewhere and the page stays. A control does what it does whatever is held.
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = target?.closest("a[href]");
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank" || link.hasAttribute("download")) return;
      const to = new URL(link.href, window.location.href);
      // Another origin is a real unload, and the browser asks; the same address is not leaving.
      if (to.origin !== window.location.origin || (to.pathname === window.location.pathname && to.search === window.location.search)) return;
    }
    if (!window.confirm(message)) {
      event.preventDefault();
      // The capture phase of the document comes before React's own listener: what the press would start never does.
      event.stopPropagation();
    }
  };
  window.addEventListener("beforeunload", beforeUnload);
  document.addEventListener("click", click, true);
  return () => {
    window.removeEventListener("beforeunload", beforeUnload);
    document.removeEventListener("click", click, true);
  };
}
