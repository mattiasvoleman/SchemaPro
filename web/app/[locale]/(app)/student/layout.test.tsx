import { Children, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SchoolContactLine } from "@/components/school-contact-line";
import StudentLayout from "./layout";

/** The pupil's pages are a pupil's: anyone else goes to their own start page. */

const state = vi.hoisted(() => ({ role: "STUDENT" as string | null, redirects: [] as unknown[] }));

vi.mock("@/i18n/navigation", () => ({
  redirect: (to: unknown) => {
    state.redirects.push(to);
  },
}));
vi.mock("@/lib/auth", () => ({
  getSession: async () => (state.role === null ? null : { profile: { role: state.role } }),
  homePathForRole: (role: string) => `/home-of-${role}`,
}));

const render = () => StudentLayout({ children: "the page", params: Promise.resolve({ locale: "sv" }) });

beforeEach(() => {
  state.role = "STUDENT";
  state.redirects = [];
});

describe("the pupil's area", () => {
  it("is drawn for a pupil, with how the school is reached last", async () => {
    const drawn = (await render()) as ReactElement<{ children: React.ReactNode }>;
    const parts = Children.toArray(drawn.props.children);
    expect(parts[0]).toBe("the page");
    expect((parts.at(-1) as ReactElement).type).toBe(SchoolContactLine);
    expect(state.redirects).toEqual([]);
  });

  it.each(["GUARDIAN", "TEACHER", "SCHOOL_ADMIN"])("sends a %s to their own start page", async (role) => {
    state.role = role;
    await expect(render()).resolves.toBeNull();
    expect(state.redirects).toEqual([{ href: `/home-of-${role}`, locale: "sv" }]);
  });

  it("leaves a visitor with no session to the layout above, which sends them to sign in", async () => {
    state.role = null;
    await expect(render()).resolves.not.toBeNull();
    expect(state.redirects).toEqual([]);
  });
});
