import { act, renderHook, waitFor } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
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

/** Something to run in the commit of the next render, before the hook's own effects (the watcher of the address is another component, and its effect may come before the page's write in the same commit). */
const inTheCommit = { run: null as null | (() => void) };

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
      useLayoutEffect(() => {
        const run = inTheCommit.run;
        inTheCommit.run = null;
        run?.();
      });
      const { follow } = useTimetableAddress({ view, per, groups, teachers, rooms, beside, colour }, { view: setView, per: setPer, groups: setGroups, teachers: setTeachers, rooms: setRooms, beside: setBeside, colour: setColour }, props.known);
      return { view, per, groups, teachers, rooms, beside, colour, setView, setGroups, setColour, setBeside, follow };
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

  it("writes with no state of its own, so that Next's wrapper of replaceState takes the write in and moves useSearchParams (g653b F1), and keeps the address's hash: a link to a part of the page keeps its part", async () => {
    // Next 16 (app-router.js) wraps replaceState: a call whose state has __NA or _N, which is what history.state is on a page the router drew (g653 patch 01 kept it, and so the router was never told), goes
    // to the browser as it is; any other is the router's to take in, and the entry gets the router's own state. Modelled here as it does it, so that the test sees which kind of call the page makes.
    const routerState = { __NA: true, tree: ["", {}] };
    window.history.replaceState(routerState, "", "/sv/admin/timetable?year=y1#plan");
    const original = window.history.replaceState.bind(window.history);
    const told: string[] = [];
    const spy = vi.spyOn(window.history, "replaceState").mockImplementation((state, unused, url) => {
      const own = state !== null && typeof state === "object" && ("__NA" in state || "_N" in state);
      if (own) return original(state, unused, url);
      told.push(String(url));
      return original(routerState, unused, url);
    });
    try {
      const { result } = page();
      await waitFor(() => expect(result.current.beside).toBeNull());
      act(() => result.current.setView("resources"));
      await waitFor(() => expect(window.location.search).toBe("?year=y1&view=resources"));
      expect(window.location.hash).toBe("#plan");
      // The router was told of the write (it would have been passed over with the state the page had), and the entry is the router's own.
      expect(told).toEqual(["/sv/admin/timetable?year=y1&view=resources#plan"]);
      expect(window.history.state).toEqual(routerState);
    } finally {
      // Restored when an expectation fails too: the model of Next's wrapper must not stay on window.history for the tests after this one.
      spy.mockRestore();
    }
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

describe("a navigation to the page's own route (g653 F3)", () => {
  it("starts over when the address that comes is empty: the menu's row for the page the reader is on goes to the route with no parameters, and the page that is not drawn again takes the defaults, so that a copy of the address opens what is shown", async () => {
    at(`?view=overview&per=teacher&group=${A}&beside=${B}&color=teacher`);
    const { result } = page();
    await waitFor(() => expect(result.current.colour).toBe("teacher"));
    // Next navigates (pushState, the page is not drawn again) and tells the page's watcher, which calls follow.
    window.history.pushState({}, "", "/sv/admin/timetable");
    act(() => result.current.follow());
    await waitFor(() => expect(result.current.colour).toBe("subject"));
    expect(result.current).toMatchObject({ view: null, per: "group", groups: [], teachers: [], rooms: [], beside: null });
    // And it stays so: nothing is written back over the address it took.
    expect(window.location.search).toBe("");
  });

  it("takes the address of any navigation that does not say what the page shows, not only an empty one", async () => {
    at("?color=teacher");
    const { result } = page();
    await waitFor(() => expect(result.current.colour).toBe("teacher"));
    window.history.pushState({}, "", `/sv/admin/timetable?view=resources&room=${C}`);
    act(() => result.current.follow());
    await waitFor(() => expect(result.current.view).toBe("resources"));
    expect(result.current).toMatchObject({ colour: "subject", rooms: [C] });
  });

  it("says nothing of the page's own writes: an address that is the one the page wrote last is the page's, also when the state has moved on and its write has not come yet", async () => {
    at("");
    const { result } = page();
    await waitFor(() => expect(result.current.beside).toBeNull());
    act(() => result.current.setColour("teacher"));
    await waitFor(() => expect(window.location.search).toBe("?color=teacher"));
    // The state moves on, and the watcher (a child, whose effect can come before the page's own write in the same commit) is told of the write that came before it: the address is still the page's own,
    // and the page does not take it back, though what it shows is no longer what the address says.
    inTheCommit.run = () => result.current.follow();
    act(() => result.current.setColour("room"));
    await waitFor(() => expect(window.location.search).toBe("?color=room"));
    expect(result.current.colour).toBe("room");
  });

  it("is told of a parameter the page did not write beside its own (the planning year's) and is not moved by it, since the address still says what the page shows", async () => {
    at(`?color=teacher&group=${A}`);
    const { result } = page();
    await waitFor(() => expect(result.current.colour).toBe("teacher"));
    const groups = result.current.groups;
    window.history.replaceState({}, "", `/sv/admin/timetable?color=teacher&group=${A}&year=y1`);
    act(() => result.current.follow());
    expect(result.current.colour).toBe("teacher");
    // Nothing was set: the page has the same list it had (a list set again is a new one, and a draw of the page).
    expect(result.current.groups).toBe(groups);
    expect(window.location.search).toBe(`?color=teacher&group=${A}&year=y1`);
  });

  it("lets go of an id that the school does not have in the address it takes, as it does in the one it reads", async () => {
    at("");
    const { result } = page({ groups: new Set([A]), teachers: new Set<string>(), rooms: new Set<string>(), lessons: new Set<string>() });
    await waitFor(() => expect(result.current.beside).toBeNull());
    window.history.pushState({}, "", `/sv/admin/timetable?group=${A},${B}&beside=${C}`);
    act(() => result.current.follow());
    await waitFor(() => expect(result.current.groups).toEqual([A]));
    expect(result.current.beside).toBeNull();
  });

  it("lets go of a teacher and a room that the school does not have in the address it takes too, and keeps those it has (g653b: the teachers and the rooms of `take` were held by nothing)", async () => {
    at("");
    const { result } = page({ groups: new Set<string>(), teachers: new Set([A]), rooms: new Set([B]), lessons: new Set<string>() });
    await waitFor(() => expect(result.current.beside).toBeNull());
    window.history.pushState({}, "", `/sv/admin/timetable?teacher=${A},${C}&room=${B},${C}`);
    act(() => result.current.follow());
    await waitFor(() => expect(result.current.teachers).toEqual([A]));
    expect(result.current.rooms).toEqual([B]);
    // and the address that the page then writes is the one without them
    await waitFor(() => expect(window.location.search).toBe(`?teacher=${A}&room=${B}`));
  });
});

it("keeps an address that says nothing as nothing: NO_ADDRESS is what an empty page writes", () => {
  expect(NO_ADDRESS).toMatchObject({ view: null, per: "group", colour: "subject", beside: null });
});
