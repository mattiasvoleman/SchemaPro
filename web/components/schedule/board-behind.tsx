"use client";

import { Fragment, type ReactNode } from "react";
import { fillBehind } from "./fill-behind";
import { placedBehind } from "./placed-behind";
import { swapBehind } from "./swap-behind";
import type { GridLanes } from "@/lib/card-lanes";

/*
 * THE BOARD'S ONE `behind` SLOT, FOR MORE THAN ONE LAYER. The grid takes a single function (`behind(day, scale)`), and every proposal the board
 * can draw (Byt and Gör plats now, Lägg det som går next, each with a store of its own) is a layer: a function of the same shape that draws nothing
 * until its store holds something. This puts them in the one the page hands the grid, each in its own keyed fragment, in the order given (the last
 * is drawn over the others). A new layer is one more argument below, and the page does not change: the page's line is the register's, and
 * /admin/timetable is at its budget.
 */
export type BehindScale = { startMinutes: number; pxPerMinute: number };
export type BehindLayer = (day: number, scale: BehindScale) => ReactNode;

export const behindOf =
  (...layers: BehindLayer[]): BehindLayer =>
  (day, scale) =>
    layers.map((layer, index) => <Fragment key={index}>{layer(day, scale)}</Fragment>);

/** The proposals' layers. Lägg det som går (E7a) adds its own here: `behindOf(swapBehind, fillBehind)`. */
const proposals = behindOf(swapBehind, fillBehind);

/*
 * The layers of the grundschema's board. The förläggningar's cards (L2e) are no proposal and stand outside `behindOf`: they are drawn in the lanes the grid laid them in (`lanes`, of its `occupants`),
 * first, so that a proposal is drawn over them.
 */
export const boardBehind = (day: number, scale: BehindScale, lanes?: GridLanes) => (
  <>
    {placedBehind(day, scale, lanes)}
    {proposals(day, scale)}
  </>
);

/** The layers of one board of the views by class, teacher and room: `view` and `id` say which, and a proposal draws what is that board's (the cards' lanes are that board's already). */
export const groupedBehind = (day: number, scale: BehindScale, view: "none" | "teacher" | "room" | "group", id: string, lanes?: GridLanes) => (
  <>
    {placedBehind(day, scale, lanes)}
    {fillBehind(day, scale, view, id)}
  </>
);
