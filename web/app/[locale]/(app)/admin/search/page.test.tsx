import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import type { SearchView } from "@/lib/school-search";
import SearchPage from "./page";

/**
 * Sök. The page asks when the reader presses Sök, never as they type, with the text in the body; a hit links to the pages the reader's profile opens and to no other.
 */

const state = vi.hoisted(() => ({ adminProfile: "FULL" as string | null, schoolId: "school-1", id: "admin-1" }));

vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ profile: { adminProfile: state.adminProfile, schoolId: state.schoolId, id: state.id } }) }));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace?: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace ? `${namespace}.` : ""}${key}${values ? `(${Object.values(values).join("|")})` : ""}`,
}));

const ALMA = { id: "st-1", role: "STUDENT", firstName: "Alma", lastName: "Berg", isActive: true, teaches: false, classId: "g-7a", className: "7A" } as const;
const view: SearchView = {
  groups: [{ id: "g-7a", name: "7A" }],
  rooms: [{ id: "r-1", name: "Sal 7A" }],
  people: [ALMA, { id: "t-1", role: "TEACHER", firstName: "Karin", lastName: "Ek", isActive: false, teaches: false, classId: null, className: null }],
  more: true,
};

const newMemory = () => new QueryClient({ defaultOptions: { mutations: { retry: false } } });
const renderPage = (memory: QueryClient = newMemory()) =>
  render(
    <QueryClientProvider client={memory}>
      <SearchPage />
    </QueryClientProvider>,
  );

const searchFor = async (text: string) => {
  const user = userEvent.setup();
  await user.type(screen.getByRole("searchbox", { name: "search.label" }), text);
  await user.click(screen.getByRole("button", { name: "search.submit" }));
  return user;
};

const hrefs = (name: string) => within(screen.getByRole("region", { name })).queryAllByRole("link").map((link) => [link.getAttribute("aria-label"), link.getAttribute("href")]);

beforeEach(() => {
  state.adminProfile = "FULL";
  state.schoolId = "school-1";
  state.id = "admin-1";
});
afterEach(() => vi.restoreAllMocks());

describe("Sök", () => {
  it("has the field focused, and asks nothing while it is typed in or with one character", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue(view);
    renderPage();
    expect(screen.getByRole("searchbox", { name: "search.label" })).toHaveFocus();
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "search.label" }), "Alma");
    expect(post).not.toHaveBeenCalled();
  });

  it("does not ask for one character, says why, and lets go of the last hits", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue(view);
    renderPage();
    const user = await searchFor("7a");
    await screen.findByRole("region", { name: "search.people" });
    await user.clear(screen.getByRole("searchbox", { name: "search.label" }));
    await user.type(screen.getByRole("searchbox", { name: "search.label" }), " a ");
    await user.click(screen.getByRole("button", { name: "search.submit" }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("search.short");
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("says each person's role and class, and gives a teaching administrator a timetable and a pupil with no class none", async () => {
    vi.spyOn(api, "post").mockResolvedValue({
      groups: [],
      rooms: [],
      people: [
        { ...ALMA, id: "st-2", classId: null, className: null },
        { id: "ad-1", role: "SCHOOL_ADMIN", firstName: "Rut", lastName: "Ek", isActive: true, teaches: true, classId: null, className: null },
      ],
      more: false,
    });
    renderPage();
    await searchFor("ek");
    const region = await screen.findByRole("region", { name: "search.people" });
    expect(within(region).getByText("roles.STUDENT")).toBeInTheDocument();
    expect(within(region).getByText("roles.SCHOOL_ADMIN")).toBeInTheDocument();
    expect(hrefs("search.people").filter(([label]) => label!.includes("search.timetable"))).toEqual([["search.linkFor(search.timetable|Rut Ek)", "/admin/timetable?view=board&per=teacher&teacher=ad-1"]]);
  });

  it("marks a hit with a protected identity, and no other", async () => {
    vi.spyOn(api, "post").mockResolvedValue({ groups: [], rooms: [], people: [{ ...ALMA, protectedIdentity: true }, { ...ALMA, id: "st-2", firstName: "Bo" }], more: false });
    renderPage();
    await searchFor("berg");
    const rows = within(await screen.findByRole("region", { name: "search.people" })).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("search.protected");
    expect(rows[1]).not.toHaveTextContent("search.protected");
  });

  it.each([
    ["a profile that writes no Drift", "LASARE", true],
    ["a pupil who has left", "FULL", false],
  ])("offers %s no report of absence", async (_case, adminProfile, isActive) => {
    state.adminProfile = adminProfile;
    vi.spyOn(api, "post").mockResolvedValue({ groups: [], rooms: [], people: [{ ...ALMA, isActive }], more: false });
    renderPage();
    await searchFor("alma");
    await screen.findByRole("region", { name: "search.people" });
    expect(hrefs("search.people").filter(([label]) => label!.includes("search.report"))).toEqual([]);
  });

  it("offers no report of absence about an adult", async () => {
    vi.spyOn(api, "post").mockResolvedValue({ groups: [], rooms: [], people: [{ ...ALMA, id: "t-2", role: "TEACHER", classId: null, className: null }], more: false });
    renderPage();
    await searchFor("alma");
    await screen.findByRole("region", { name: "search.people" });
    expect(hrefs("search.people").filter(([label]) => label!.includes("search.report"))).toEqual([]);
  });

  it("asks with the text in the body and none in the address, and links every hit to where it is read", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue(view);
    renderPage();
    await searchFor(" 7a ");
    expect(post).toHaveBeenCalledWith("/api/v1/search", { text: "7a" });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("search.found(4) search.more"));
    expect(hrefs("search.groups")).toEqual([["search.linkFor(search.timetable|7A)", "/admin/timetable?view=board&group=g-7a"]]);
    expect(hrefs("search.rooms")).toEqual([["search.linkFor(search.timetable|Sal 7A)", "/admin/timetable?view=board&per=room&room=r-1"]]);
    expect(hrefs("search.people")).toEqual([
      ["search.linkFor(search.report|Alma Berg)", "/admin/people/pupil?id=st-1&anmal=1"],
      ["search.linkFor(search.timetable|Alma Berg)", "/admin/timetable?view=board&group=g-7a"],
      ["search.linkFor(search.guardians|Alma Berg)", "/admin/people?guardians=st-1"],
      ["search.linkFor(search.inPeople|Alma Berg)", "/admin/people?person=st-1"],
      ["search.linkFor(search.timetable|Karin Ek)", "/admin/timetable?view=board&per=teacher&teacher=t-1"],
      ["search.linkFor(search.inPeople|Karin Ek)", "/admin/people?person=t-1"],
    ]);
    expect(within(screen.getByRole("region", { name: "search.people" })).getByText("search.inactive")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "search.people" })).getByText("7A")).toBeInTheDocument();
  });

  it("offers no timetable to a profile that does not open the page, and offers it to the one that reads it", async () => {
    vi.spyOn(api, "post").mockResolvedValue(view);
    state.adminProfile = "EXPEDITION";
    const { unmount } = renderPage();
    await searchFor("7a");
    await screen.findByRole("region", { name: "search.people" });
    expect(screen.queryByRole("link", { name: /search\.timetable/ })).toBeNull();
    unmount();

    state.adminProfile = "LASARE";
    renderPage();
    await searchFor("7a");
    await screen.findByRole("region", { name: "search.people" });
    expect(screen.getAllByRole("link", { name: /search\.timetable/ })).toHaveLength(4);
  });

  it("takes a hundred characters and no more, and no second press while a search is under way", async () => {
    vi.spyOn(api, "post").mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByRole("searchbox", { name: "search.label" })).toHaveAttribute("maxlength", "100");
    await searchFor("7a");
    expect(screen.getByRole("button", { name: "search.submit" })).toBeDisabled();
  });

  it("says that nothing was found, and that a search could not be done", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValueOnce({ groups: [], rooms: [], people: [], more: false });
    renderPage();
    const user = await searchFor("zz");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("search.none"));
    expect(screen.queryByRole("region")).toBeNull();

    post.mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("button", { name: "search.submit" }));
    expect(await screen.findByText("search.failed")).toBeInTheDocument();
  });

  const field = () => screen.getByRole("searchbox", { name: "search.label" });

  it("shows the last text and hits again when the page is opened again, and asks nothing: nothing of it in the address or the storage", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue(view);
    const stored = vi.spyOn(Storage.prototype, "setItem");
    const memory = newMemory();
    const first = renderPage(memory);
    await searchFor("Berg 7A");
    await screen.findByRole("region", { name: "search.people" });
    first.unmount();

    renderPage(memory);
    expect(field()).toHaveValue("Berg 7A");
    expect(screen.getByRole("region", { name: "search.people" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("search.found(4) search.more");
    expect(post).toHaveBeenCalledTimes(1);
    expect(stored).not.toHaveBeenCalled();
    expect(window.location.href).not.toContain("Berg");
    // Kept however long the reader is away: nothing collects it after five minutes.
    expect(memory.getQueryCache().find({ queryKey: ["school-search", "school-1", "admin-1"] })!.gcTime).toBe(Infinity);
  });

  it.each([
    ["a new memory, which is what a sign-out and a new page load leave", () => newMemory()],
    ["another school", (memory: QueryClient) => ((state.schoolId = "school-2"), memory)],
    ["another login", (memory: QueryClient) => ((state.id = "admin-2"), memory)],
  ])("shows nothing of it with %s", async (_what, next) => {
    vi.spyOn(api, "post").mockResolvedValue(view);
    const memory = newMemory();
    const first = renderPage(memory);
    await searchFor("7a");
    await screen.findByRole("region", { name: "search.people" });
    first.unmount();

    renderPage(next(memory));
    expect(field()).toHaveValue("");
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("lets go of what was kept at a press that asks nothing, and hides the kept hits while another search is under way", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue(view);
    const memory = newMemory();
    const first = renderPage(memory);
    await searchFor("7a");
    await screen.findByRole("region", { name: "search.people" });
    first.unmount();

    post.mockReturnValueOnce(new Promise(() => {}));
    const second = renderPage(memory);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "search.submit" }));
    expect(screen.queryByRole("region")).toBeNull();
    second.unmount();

    const third = renderPage(memory);
    await user.clear(field());
    await user.click(screen.getByRole("button", { name: "search.submit" }));
    expect(screen.queryByRole("region")).toBeNull();
    third.unmount();

    renderPage(memory);
    expect(field()).toHaveValue("");
    expect(screen.queryByRole("region")).toBeNull();
  });
});
