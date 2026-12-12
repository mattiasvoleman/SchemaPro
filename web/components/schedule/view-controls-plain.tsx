"use client";

import { useTranslations } from "next-intl";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import type { OverviewPer } from "@/components/schedule/overview/overview-model";
import type { AddressColour } from "@/lib/timetable-address";
import type { ViewKind } from "@/app/[locale]/(app)/admin/timetable/timetable-helpers";

/*
 * The three pickers of the board's toolbar (the view, what an overview is per, the colouring), in the part of them the page's first load carries (B1).
 *
 * They are Radix Selects (view-controls.tsx), and Radix Select is ~7.5 KB gzipped of the route's own JavaScript that nothing on the first paint needs: a picker is
 * used when the reader chooses, and the fetch begins at the first render all the same. So the page draws the places they will stand in until the chunk has arrived
 * (a skeleton of each, in its width, so that the toolbar does not move), and, if the chunk never arrives, the same three as native selects: a failed fetch takes
 * the pickers' look away and not the page's views. The choices are named here, once, for both.
 */

export const VIEW_CHOICES = [
  ["board", "viewCombined"],
  ["resources", "viewResources"],
  ["overview", "viewOverview"],
  ["list", "viewList"],
] as const;
export const PER_CHOICES = [
  ["group", "viewByGroup"],
  ["teacher", "viewByTeacher"],
  ["room", "viewByRoom"],
] as const;
export const COLOUR_CHOICES = [
  ["subject", "colourSubject"],
  ["teacher", "colourTeacher"],
  ["room", "colourRoom"],
] as const;

export interface ViewControlsProps {
  view: ViewKind;
  onView: (view: ViewKind) => void;
  /** The per-picker belongs to the overview and the resources view, and to nothing else. */
  showPer: boolean;
  per: OverviewPer;
  onPer: (per: OverviewPer) => void;
  colour: AddressColour;
  onColour: (colour: AddressColour) => void;
}

/** Where the pickers will stand, in their widths, until their code has arrived. */
export function ViewControlsSkeleton({ showPer }: { showPer: boolean }) {
  return (
    <>
      <Skeleton className="h-9 w-40" aria-hidden="true" />
      {showPer ? <Skeleton className="h-9 w-32" aria-hidden="true" /> : null}
      <Skeleton className="h-9 w-36" aria-hidden="true" />
    </>
  );
}

/** The pickers as native selects: what stands there if the Radix ones never arrive. */
export function ViewControlsNative({ view, onView, showPer, per, onPer, colour, onColour }: ViewControlsProps) {
  const t = useTranslations("timetable");
  return (
    <>
      <NativeSelect className="w-40" aria-label={t("viewLabel")} value={view} onChange={(event) => onView(event.target.value as ViewKind)}>
        {VIEW_CHOICES.map(([value, key]) => (
          <option key={value} value={value}>
            {t(key)}
          </option>
        ))}
      </NativeSelect>
      {showPer ? (
        <NativeSelect className="w-32" aria-label={t("viewPerLabel")} value={per} onChange={(event) => onPer(event.target.value as OverviewPer)}>
          {PER_CHOICES.map(([value, key]) => (
            <option key={value} value={value}>
              {t(key)}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      <NativeSelect className="w-36" aria-label={t("colourLabel")} value={colour} onChange={(event) => onColour(event.target.value as AddressColour)}>
        {COLOUR_CHOICES.map(([value, key]) => (
          <option key={value} value={value}>
            {t(key)}
          </option>
        ))}
      </NativeSelect>
    </>
  );
}
