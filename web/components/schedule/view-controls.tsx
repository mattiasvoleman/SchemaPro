"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { OverviewPer } from "@/components/schedule/overview/overview-model";
import type { AddressColour } from "@/lib/timetable-address";
import type { ViewKind } from "@/app/[locale]/(app)/admin/timetable/timetable-helpers";
import { usePickerTexts, type ViewControlsProps } from "./view-controls-plain";

/*
 * The board's three pickers: the view, what an overview is per, and the colouring (B1). Radix Selects, in a module of their own that the timetable page fetches at
 * its first render and does not carry in its first load (timetable-lazy.ts): Radix Select is ~7.5 KB gzipped of the page's own JavaScript, and the page was 690 B
 * from its budget. Named like the filter pickers beside them, inside rather than above: a visible label over one control of six would push the grid down for every
 * school, every day. What stands in their place until they arrive, and if they do not, is view-controls-plain.tsx.
 */
export function ViewControls({ view, onView, showPer, per, onPer, colour, onColour }: ViewControlsProps) {
  const text = usePickerTexts();
  return (
    <>
      <Select value={view} onValueChange={(value) => onView(value as ViewKind)}>
        <SelectTrigger className="w-40" aria-label={text.viewLabel}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {text.views.map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {showPer ? (
        <Select value={per} onValueChange={(value) => onPer(value as OverviewPer)}>
          <SelectTrigger className="w-32" aria-label={text.perLabel}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {text.pers.map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <Select value={colour} onValueChange={(value) => onColour(value as AddressColour)}>
        <SelectTrigger className="w-36" aria-label={text.colourLabel}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {text.colours.map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}
