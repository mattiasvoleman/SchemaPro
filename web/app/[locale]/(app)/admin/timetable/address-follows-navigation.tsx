"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Told of every change of the address, the page's own writes (replaceState) and a navigation of the router alike, and says so (g653 F3): `onChange` is what decides whether the change was the page's. It is
 * its own component, drawn inside a Suspense boundary of its own that shows nothing, so that useSearchParams, which opts a route out of static rendering, does that for this component and not for the
 * page. The first answer is not a change.
 */
export function AddressFollowsNavigation({ onChange }: { onChange: () => void }) {
  const search = useSearchParams();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    onChange();
    // `onChange` is stable (a callback of the page's address hook); the effect is for the search.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  return null;
}
