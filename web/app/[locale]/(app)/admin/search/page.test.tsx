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

const state = vi.hoisted(() => ({ adminProfile: "FULL" as string | null }));

vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ profile: { adminProfile: state.adminProfile } }) }));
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

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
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

  it("does not ask for one character", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue(view);
    renderPage();
    await searchFor(" a ");
    expect(post).not.toHaveBeenCalled();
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
      ["search.linkFor(search.timetable|Alma Berg)", "/admin/timetable?view=board&group=g-7a"],
      ["search.linkFor(search.guardians|Alma Berg)", "/admin/people?guardians=st-1"],
      ["search.linkFor(search.inPeople|Alma Berg)", "/admin/people?person=st-1"],
      ["search.linkFor(search.timetable|Karin Ek)", "/admin/timetable?view=board&per=teacher&teacher=t-1"],
      ["search.linkFor(search.inPeople|Karin Ek)", "/admin/people?person=t-1"],
    ]);
    expect(within(screen.getByRole("region", { name: "search.people" })).getByText("search.inactive")).toBeInTheDocument();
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
});
