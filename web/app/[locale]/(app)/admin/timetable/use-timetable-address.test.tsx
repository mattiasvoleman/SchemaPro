import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_ADDRESS, type TimetableAddress } from "@/lib/timetable-address";
import { useTimetableAddress, type KnownIds } from "./use-timetable-address";

/*
 * The address and the page (E8 PR 3): what is shown is read from the address once, written back as it changes (replaceState, no new entry in the history), and an id the school no longer has is
 * let go once its lists are in. The planning year's ?year= and any other parameter of the address is left as it is.
 */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const at = (search: string) => window.history.replaceState({}, "", `/sv/admin/timetable${search}`);
afterEach(() => at(""));

function page(known: KnownIds = {}) {
  return renderHook(
    (props: { known: KnownIds }) => {
      const [view, setView] = useState<TimetableAddress["view"]>(null);
      const [per, setPer] = useState<TimetableAddress["per"]>("group");
      const [groups, setGroups] = useState<string[]>([]);
      const [teachers, setTeachers] = useState<string[]>([]);
      const [rooms, setRooms] = useState<string[]>([]);
      const [beside, setBeside] = useState<string | null>(null);
      const [colour, setColour] = useState<TimetableAddress["colour"]>("subject");
      useTimetableAddress({ view, per, groups, teachers, rooms, beside, colour }, { view: setView, per: setPer, groups: setGroups, teachers: setTeachers, rooms: setRooms, beside: setBeside, colour: setColour }, props.known);
      return { view, per, groups, teachers, rooms, beside, colour, setView, setGroups, setColour, setBeside };
    },
    { initialProps: { known } },
  );
}

describe("useTimetableAddress", () => {
  it("opens what the address says: the view, what it is per, the filters, the lesson beside the board and the colour", async () => {
    at(`?view=overview&per=teacher&group=${A},${B}&teacher=${C}&room=${B}&beside=${A}&color=room`);
    const { result } = page();
    await waitFor(() => expect(result.current.view).toBe("overview"));
    expect(result.current).toMatchObject({ per: "teacher", groups: [A, B], teachers: [C], rooms: [B], beside: A, colour: "room" });
  });

  it("opens as the page opens from an address that says nothing, and writes nothing to it", async () => {
    at("?year=y1");
    const { result } = page();
    await waitFor(() => expect(result.current.colour).toBe("subject"));
    expect(result.current.view).toBeNull();
    expect(window.location.search).toBe("?year=y1");
  });

  it("writes what changes to the address, beside the parameters that are not its own, without a new entry in the history", async () => {
    at("?year=y1");
    const length = window.history.length;
    const { result } = page();
    await waitFor(() => expect(result.current.beside).toBeNull());
    act(() => result.current.setView("resources"));
    act(() => result.current.setGroups([A, B]));
    act(() => result.current.setColour("teacher"));
    await waitFor(() => expect(window.location.search).toBe(`?year=y1&view=resources&group=${A},${B}&color=teacher`));
    expect(window.history.length).toBe(length);
    // And back to the defaults: the address is what it was.
    act(() => result.current.setView(null));
    act(() => result.current.setGroups([]));
    act(() => result.current.setColour("subject"));
    await waitFor(() => expect(window.location.search).toBe("?year=y1"));
  });

  it("keeps the history entry's own state and the address's hash when it writes: the router keeps its place there, and a link to a part of the page keeps its part", async () => {
    // Next's router reads its tree out of history.state; an entry written without it cannot be gone back to.
    window.history.replaceState({ __NA: true, tree: ["", {}] }, "", "/sv/admin/timetable?year=y1#plan");
    const { result } = page();
    await waitFor(() => expect(result.current.beside).toBeNull());
    act(() => result.current.setView("resources"));
    await waitFor(() => expect(window.location.search).toBe("?year=y1&view=resources"));
    expect(window.location.hash).toBe("#plan");
    expect(window.history.state).toEqual({ __NA: true, tree: ["", {}] });
  });

  it("does not write the page's own defaults over the address before it has been read", async () => {
    at(`?view=overview&group=${A}`);
    // Every write is seen: none may be of the page's defaults, which would take the address's own away for the moment before the read is in the page (and for good, if the page went in that moment).
    const written: string[] = [];
    const original = window.history.replaceState.bind(window.history);
    const spy = vi.spyOn(window.history, "replaceState").mockImplementation((state, unused, url) => {
      written.push(String(url));
      original(state, unused, url);
    });
    const { result } = page();
    // The first render holds the defaults; the address must still say what it said when the read has been made.
    await waitFor(() => expect(result.current.view).toBe("overview"));
    expect(window.location.search).toBe(`?view=overview&group=${A}`);
    expect(written.filter((url) => !url.includes("view=overview"))).toEqual([]);
    spy.mockRestore();
  });

  it("lets go of an id the school does not have once its lists are in, and not before", async () => {
    at(`?group=${A},${B}&teacher=${C}&room=${A}&beside=${B}`);
    const view = page();
    await waitFor(() => expect(view.result.current.groups).toEqual([A, B]));
    // Lists that have not come: nothing is judged unknown.
    expect(view.result.current).toMatchObject({ teachers: [C], rooms: [A], beside: B });
    view.rerender({ known: { groups: new Set([B]), teachers: new Set<string>(), rooms: new Set([A]), lessons: new Set([A]) } });
    await waitFor(() => expect(view.result.current.groups).toEqual([B]));
    expect(view.result.current).toMatchObject({ teachers: [], rooms: [A], beside: null });
    await waitFor(() => expect(window.location.search).toBe(`?group=${B}&room=${A}`));
  });
});

it("keeps an address that says nothing as nothing: NO_ADDRESS is what an empty page writes", () => {
  expect(NO_ADDRESS).toMatchObject({ view: null, per: "group", colour: "subject", beside: null });
});
