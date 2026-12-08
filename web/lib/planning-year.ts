"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAcademicYears } from "@/lib/queries";
import { isProjectable, planningChoices, YEAR_ROSTERS_KEY } from "@/lib/projected-rosters";
import type { AcademicYear, YearRosters } from "@/lib/types";

/*
 * The year a planning page works on (/admin/generate, /admin/timetable), and
 * that year's förberäknade klasslistor — see lib/projected-rosters.ts.
 *
 * Beside lib/queries.ts rather than in it: that module is in every route's
 * chunk graph, and these hooks are three pages'.
 */

/**
 * GET /academic-years/:id/rosters for a year the gateway projects, and no
 * request at all for any other — the active year above all, whose rows are
 * its rosters. Not retried: a 409 or a 404 is an answer.
 */
export function useYearRosters(year: AcademicYear | null, active: AcademicYear | null) {
  const projectable = isProjectable(year, active);
  return useQuery({
    queryKey: [...YEAR_ROSTERS_KEY, projectable ? year!.id : null],
    enabled: projectable,
    retry: false,
    queryFn: () => api.get<YearRosters>(`/api/v1/academic-years/${year!.id}/rosters`),
  });
}

export interface PlanningYear {
  /**
   * The year on screen: the one chosen, else ?year=, else the active year.
   * Null on the first render, before ?year= has been read, so no year-keyed
   * read starts for a year the link is about to replace.
   */
  year: AcademicYear | null;
  active: AcademicYear | null;
  /** Next year while it is not activated; null when there is none to plan. */
  successor: AcademicYear | null;
  /**
   * Work on this year from now on. Also written to the address (?year=, left
   * out for the active year, which is where every page starts), so that a
   * reload, the browser's back button and a link copied from the page come
   * back to the year that was counted for.
   */
  choose: (yearId: string) => void;
  /**
   * Put the year back into the address after a navigation the page did not
   * write (the menu's row for the page the reader is on goes to the route with
   * no parameters, and an address with none is "the active year"): a page that
   * went on showing next year, and a link copied from it that opens this year
   * (g653b F2, g657 F3). Only when the year on screen is not the active one,
   * and only when the address names no year, so that an address that does
   * (another year's link) is not overwritten here. Stable: it reads a ref, so
   * the callback the page builds from it keeps its identity too. (The effect of
   * the component that is told of the address calls the `onChange` of the render
   * in which the address changed, not the first one it was given; the year it
   * must act on is the one `choose` set, which is why it reads a ref and not
   * the render's `year`.)
   */
  keepInAddress: () => void;
  /** The server's overlay for `year`; null for the active year, or until it arrives. */
  rosters: YearRosters | null;
  /** The overlay was asked for and did not come: the page must say so. */
  rostersFailed: boolean;
}

/**
 * `?year=` of the address set to `yearId`, or removed for null, with every
 * other parameter and the hash left as they are. replaceState and not push: a
 * choice between two years is not a place to go back to, and not the router,
 * whose navigation would render the route again for a value this hook already
 * holds. A page without a window (the server's render) has no address to write.
 *
 * Written with no state of its own (g653b F1, as the Grundschema page writes
 * its own parameters): Next 16 wraps replaceState, and a state that carries
 * its __NA or _N (what history.state is on a page the router drew) goes to the
 * browser as it stands, so that the router is never told of the new address; a
 * call with none is taken in by the router, which gives the entry its own state
 * and moves useSearchParams. A router that was not told answers router.refresh()
 * with the address it last knew, over the year (g653b F6).
 */
export function writeYearToAddress(yearId: string | null): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  // The rollover's offer (?year=<the new year>&start=PREVIOUS_YEAR, StartFromCard) belongs to the year the link names: left behind beside
  // another year, or beside none (the active year), a reload would offer last year's schedule as the start for a year it was not made for.
  if (url.searchParams.get("year") !== yearId) url.searchParams.delete("start");
  if (yearId === null) url.searchParams.delete("year");
  else url.searchParams.set("year", yearId);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

export function usePlanningYear(): PlanningYear {
  const { data: years } = useAcademicYears();
  const [chosenId, setChosenId] = useState<string | null>(null);
  // ?year= from the Läsår page's link, read once after mount — as the
  // requirements page reads it, and not with useSearchParams, which would opt
  // the route out of static rendering. Until it has been read there is no
  // year at all: resolving to the active year first would start its
  // timplan, history and grundschema reads (and paint them for a frame) only
  // for the link to replace them a render later.
  const [linked, setLinked] = useState<{ id: string | null } | null>(null);
  useEffect(() => setLinked({ id: new URLSearchParams(window.location.search).get("year") }), []);
  const { active, successor } = useMemo(() => planningChoices(years), [years]);
  const pick = (id: string | null) =>
    id === null ? null : ([active, successor].find((year) => year?.id === id) ?? null);
  const year = linked === null ? null : (pick(chosenId) ?? pick(linked.id) ?? active);
  const rosters = useYearRosters(year, active);
  // The year the page works on and the active one, for keepInAddress, which is stable. `choose` sets the year at once: the address it writes is told to the router in a transition that comes after the
  // render of the choice, but the year is what the choice made it from the moment it was made.
  const holding = useRef<{ yearId: string | null; activeId: string | null }>({ yearId: null, activeId: null });
  holding.current = { yearId: year?.id ?? null, activeId: active?.id ?? null };
  const choose = useCallback(
    (yearId: string) => {
      setChosenId(yearId);
      holding.current = { ...holding.current, yearId };
      writeYearToAddress(yearId === active?.id ? null : yearId);
    },
    [active?.id],
  );
  const keepInAddress = useCallback(() => {
    const { yearId, activeId } = holding.current;
    if (yearId === null || activeId === null || yearId === activeId) return;
    if (new URLSearchParams(window.location.search).has("year")) return;
    writeYearToAddress(yearId);
  }, []);
  return {
    year,
    active,
    successor,
    choose,
    keepInAddress,
    rosters: rosters.data ?? null,
    rostersFailed: rosters.isError,
  };
}
