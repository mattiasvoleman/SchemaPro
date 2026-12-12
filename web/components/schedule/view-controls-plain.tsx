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

/**
 * The pickers' names and choices, asked for here and nowhere else, one literal call of t each: the manual's inventory of the board's controls
 * (docs/manual/bradets-kontroller.json, owner "viewControls", read by src/manual-board.spec.ts) finds a key only through a literal call of a translator of its namespace.
 */
export function usePickerTexts() {
  const t = useTranslations("timetable");
  return {
    viewLabel: t("viewLabel"),
    views: [
      ["board", t("viewCombined")],
      ["resources", t("viewResources")],
      ["overview", t("viewOverview")],
      ["list", t("viewList")],
    ] as const,
    perLabel: t("viewPerLabel"),
    pers: [
      ["group", t("viewByGroup")],
      ["teacher", t("viewByTeacher")],
      ["room", t("viewByRoom")],
    ] as const,
    colourLabel: t("colourLabel"),
    colours: [
      ["subject", t("colourSubject")],
      ["teacher", t("colourTeacher")],
      ["room", t("colourRoom")],
    ] as const,
  };
}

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
  const text = usePickerTexts();
  return (
    <>
      <NativeSelect className="w-40" aria-label={text.viewLabel} value={view} onChange={(event) => onView(event.target.value as ViewKind)}>
        {text.views.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </NativeSelect>
      {showPer ? (
        <NativeSelect className="w-32" aria-label={text.perLabel} value={per} onChange={(event) => onPer(event.target.value as OverviewPer)}>
          {text.pers.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      <NativeSelect className="w-36" aria-label={text.colourLabel} value={colour} onChange={(event) => onColour(event.target.value as AddressColour)}>
        {text.colours.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </NativeSelect>
    </>
  );
}
