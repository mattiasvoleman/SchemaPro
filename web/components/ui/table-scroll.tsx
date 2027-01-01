"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * The box a table scrolls sideways in, and a tab stop while it does.
 *
 * A table wider than the screen (a phone, or a wide matrix) scrolls inside
 * this box, and only a mouse or a finger could scroll it: nothing in a table
 * of text takes focus, so the keyboard had no way in (WCAG 2.1.1, axe
 * scrollable-region-focusable). Focused, the arrow keys scroll it. A table
 * that fits gets no extra tab stop.
 *
 * With a `label` the box is also a named region, which a screen reader finds
 * whether or not it scrolls.
 */
export function TableScroll({ children, label, className }: { children: React.ReactNode; label?: string; className?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = React.useState(false);

  React.useEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      setScrolls(box.scrollWidth > box.clientWidth + 1);
      // A column pinned to the left edge lies over what scrolls under it: with the padding, a field that takes focus is scrolled clear of it (WCAG 2.4.11).
      const pinned = box.querySelector<HTMLElement>("thead th.sticky.left-0");
      box.style.scrollPaddingLeft = pinned ? `${pinned.offsetWidth}px` : "";
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    // The table inside grows with its rows, which the box's own size misses.
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      role={label ? "region" : undefined}
      aria-label={label}
      tabIndex={scrolls ? 0 : undefined}
      className={cn("relative w-full overflow-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
    >
      {children}
    </div>
  );
}
